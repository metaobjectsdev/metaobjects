// The CLI's SQLite driver on Node when `@libsql/kysely-libsql` is not installed.
//
// Bun has no `node:sqlite`, and in this workspace libsql always resolves, so neither half can be seen
// in-process. Each test bundles the source for Node into a directory with no `node_modules` above it
// and runs that under `node`: there the import of the driver fails exactly as it does for an adopter.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { isLibsqlNotInstalled } from "../../src/lib/kysely.js";
import { isLocalSqliteUrl, localSqlitePath } from "../../src/lib/node-sqlite-dialect.js";

const CLI = resolve(import.meta.dirname, "../..");
const FIXTURE = resolve(import.meta.dirname, "../fixtures/trainer-website-meta");

let dir: string;

async function bundle(entry: string, name: string): Promise<void> {
  const built = await Bun.build({
    entrypoints: [entry],
    outdir: dir,
    naming: name,
    target: "node",
    conditions: ["bun"],
    external: ["@libsql/kysely-libsql", "pg", "@biomejs/*"],
  });
  if (!built.success) throw new Error(built.logs.join("\n"));
}

function node(args: string[], cwd = dir): { exit: number; out: string } {
  const p = Bun.spawnSync(["node", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  return { exit: p.exitCode ?? -1, out: `${p.stdout}\n${p.stderr}` };
}

/** Run `body` under node with `k` = buildKyselyFromUrl(url) and Kysely's `sql`; returns what it prints as JSON. */
function withDriver(url: string, body: string, cwd = dir): unknown {
  const script = join(cwd, "probe.mjs");
  writeFileSync(script, `import { buildKyselyFromUrl, sql } from "./kysely.mjs";
const k = await buildKyselyFromUrl(${JSON.stringify(url)}, "sqlite");
const db = k.db;
const show = (v) => console.log(JSON.stringify(v, (_, x) => typeof x === "bigint" ? x + "n" : x));
${body}
await k.close();
`);
  const p = Bun.spawnSync(["node", script], { cwd, stdout: "pipe", stderr: "pipe" });
  if (p.exitCode !== 0) throw new Error(p.stderr.toString());
  return JSON.parse(p.stdout.toString());
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "node-sqlite-driver-"));
  const entry = join(dir, "entry.ts");
  writeFileSync(entry, `export { buildKyselyFromUrl } from ${JSON.stringify(join(CLI, "src/lib/kysely.ts"))};
export { sql } from ${JSON.stringify(Bun.resolveSync("kysely", CLI))};
`);
  await bundle(entry, "kysely.mjs");
  await bundle(join(CLI, "bin/meta.ts"), "meta.mjs");
}, 60_000);

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("node:sqlite driver", () => {
  test("round-trips bigint, blob, boolean and null, and reports counts", () => {
    expect(withDriver(":memory:", `
await sql\`create table t (id integer primary key, big integer, bytes blob, flag integer, note text)\`.execute(db);
const ins = await db.insertInto("t").values({ big: 9007199254740993n, bytes: new Uint8Array([1, 255]), flag: true, note: null }).executeTakeFirst();
const row = await db.selectFrom("t").selectAll().executeTakeFirst();
const back = await db.insertInto("t").values({ big: 5 }).returning(["id", "big"]).execute();
const upd = await db.updateTable("t").set({ note: "x" }).executeTakeFirst();
show({ insertId: ins.insertId, row: { ...row, bytes: [...row.bytes] }, back, updated: upd.numUpdatedRows });
`)).toEqual({
      insertId: "1n",
      row: { id: 1, big: "9007199254740993n", bytes: [1, 255], flag: 1, note: null },
      back: [{ id: 2, big: 5 }],
      updated: "2n",
    });
  });

  test("enforces foreign keys, and a failed transaction leaves nothing behind", () => {
    expect(withDriver(":memory:", `
await sql\`create table a (id integer primary key)\`.execute(db);
await sql\`create table b (id integer primary key, a_id integer not null references a(id))\`.execute(db);
let refused = "";
try {
  await db.transaction().execute(async (trx) => {
    await trx.insertInto("a").values({ id: 1 }).execute();
    await trx.insertInto("b").values({ id: 1, a_id: 99 }).execute();
  });
} catch (e) { refused = e.message; }
const after = await db.selectFrom("a").selectAll().execute();
await db.transaction().execute((trx) => trx.insertInto("a").values({ id: 2 }).execute());
show({ refused, after, committed: await db.selectFrom("a").selectAll().execute() });
`)).toEqual({ refused: "FOREIGN KEY constraint failed", after: [], committed: [{ id: 2 }] });
  });

  test("meta migrate --db applies and rebuilds, and meta verify --db sees the drift between", () => {
    const repo = join(dir, "project");
    cpSync(FIXTURE, repo, { recursive: true });
    const url = `file:${join(repo, "local.db")}`;
    const meta = (...args: string[]) => node([join(dir, "meta.mjs"), ...args], repo);
    const migrate = (slug: string, ...args: string[]) =>
      meta("migrate", "--from-db", "--db", url, "--dialect", "sqlite", "--slug", slug, "--apply", ...args);
    const verify = () => meta("verify", "--db", url, "--dialect", "sqlite");

    expect(migrate("initial")).toMatchObject({ exit: 0 });
    expect(verify()).toMatchObject({ exit: 0 });

    // Dropping NOT NULL rebuilds `users` while a `posts` row references it, which needs foreign keys
    // off outside the transaction and checked again after it.
    withDriver(url, `
await sql\`insert into users (id, email) values (1, 'a@example.com')\`.execute(db);
await sql\`insert into posts (id, user_id, title) values (1, 1, 'hello')\`.execute(db);
show(null);`);
    const metaPath = join(repo, "metaobjects", "myapp.json");
    writeFileSync(metaPath, readFileSync(metaPath, "utf8").replace('{\n                    "validator.required": {}\n                  }', ""));
    expect(verify().exit).toBe(1);
    expect(migrate("optional-email")).toMatchObject({ exit: 0 });
    const migrations = join(repo, ".metaobjects/migrations");
    const rebuild = readdirSync(migrations).find((d) => d.endsWith("-optional-email"))!;
    expect(readFileSync(join(migrations, rebuild, "up.sql"), "utf8")).toContain("PRAGMA foreign_keys");
    expect(verify()).toMatchObject({ exit: 0 });
    expect(withDriver(url, `show((await sql\`select p.title, u.email from posts p join users u on u.id = p.user_id\`.execute(db)).rows);`))
      .toEqual([{ title: "hello", email: "a@example.com" }]);
  }, 60_000);

  test("an installed libsql still wins", () => {
    const app = join(dir, "with-libsql");
    const pkg = join(app, "node_modules/@libsql/kysely-libsql");
    mkdirSync(pkg, { recursive: true });
    cpSync(join(dir, "kysely.mjs"), join(app, "kysely.mjs"));
    writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "@libsql/kysely-libsql", type: "module", main: "index.js" }));
    writeFileSync(join(pkg, "index.js"), `export class LibsqlDialect { constructor(o) { throw new Error("libsql got " + o.url); } }`);
    expect(() => withDriver("file:./x.db", "", app)).toThrow("libsql got file:./x.db");
  });

  test("a remote URL, and a Node without node:sqlite, keep the missing-driver error", () => {
    expect(() => withDriver("libsql://db.example.com", "")).toThrow("requires '@libsql/kysely-libsql'");
    const script = join(dir, "old-node.mjs");
    writeFileSync(script, `import { buildKyselyFromUrl } from "./kysely.mjs";
await buildKyselyFromUrl(process.argv[2], "sqlite").catch((e) => console.log(e.message));`);
    const local = node(["--no-experimental-sqlite", script, "file:./x.db"]).out;
    expect(local).toContain("requires '@libsql/kysely-libsql'");
    expect(local).toContain("Node 22.13 or later");
    expect(node([script, "libsql://db.example.com"]).out).not.toContain("Node 22.13");
  });
});

describe("local SQLite URLs", () => {
  test("only file: and :memory: are local", () => {
    expect([":memory:", "file:./a.db", "libsql://h", "https://h"].map(isLocalSqliteUrl)).toEqual([true, true, false, false]);
  });

  test("the path is read as libsql reads it", () => {
    expect(localSqlitePath("file:./a%20b.db")).toBe("./a b.db");
    expect(localSqlitePath("file:///data/a.db")).toBe("/data/a.db");
    expect(localSqlitePath("file://localhost/data/a.db")).toBe("/data/a.db");
    expect(localSqlitePath("file:///C:/data/a.db")).toBe("C:/data/a.db");
    expect(localSqlitePath("file::memory:")).toBe(":memory:");
    expect(() => localSqlitePath("file:a.db?mode=ro")).toThrow("?mode=ro");
  });

  test("a libsql that is installed but broken is not treated as absent", () => {
    const err = (message: string) => Object.assign(new Error(message), { code: "ERR_MODULE_NOT_FOUND" });
    expect(isLibsqlNotInstalled(err("Cannot find package '@libsql/kysely-libsql' imported from /app/x.js"))).toBe(true);
    expect(isLibsqlNotInstalled(err("Cannot find package '@libsql/client' imported from /app/node_modules/@libsql/kysely-libsql/x.js"))).toBe(false);
  });
});

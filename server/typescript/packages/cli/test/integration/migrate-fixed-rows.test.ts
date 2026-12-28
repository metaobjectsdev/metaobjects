// The fixed rows in `rows/` through the commands a person runs: `meta migrate` writes and loads
// them, `meta verify --db` checks them. What the script says and does for each kind of row is
// tested in integration-tests/test/fixed-rows.test.ts.
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { sql } from "kysely";
import { run } from "../../src/index.js";
import { migrateCommand } from "../../src/commands/migrate.js";
import { verifyCommand } from "../../src/commands/verify.js";
import { buildKyselyFromUrl } from "../../src/lib/kysely.js";

// Postgres is skipped when MIGRATE_TS_PG_URL is not set. It works in a database of its own.
const ADMIN_URL = process.env.MIGRATE_TS_PG_URL;
const PG_DATABASE = "mo_fixed_rows_cli";
const PG_URL = ADMIN_URL ? Object.assign(new URL(ADMIN_URL), { pathname: `/${PG_DATABASE}` }).href : undefined;
const TIMEOUT = 60_000;
const roots: string[] = [];

async function queryAt(url: string, text: string): Promise<Record<string, unknown>[]> {
  const k = await buildKyselyFromUrl(url);
  try { return (await sql.raw<Record<string, unknown>>(text).execute(k.db)).rows; } finally { await k.close(); }
}
beforeAll(async () => {
  if (ADMIN_URL === undefined) return;
  await queryAt(ADMIN_URL, `DROP DATABASE IF EXISTS ${PG_DATABASE}`);
  await queryAt(ADMIN_URL, `CREATE DATABASE ${PG_DATABASE}`);
});
afterAll(async () => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
  if (ADMIN_URL !== undefined) await queryAt(ADMIN_URL, `DROP DATABASE IF EXISTS ${PG_DATABASE}`);
});

const MODEL = (extra = "") => `metadata.root:
  package: shop
  children:
    - object.entity:
        name: OrderStatus
        children:
          - source.rdb: { table: order_status }
          - field.long: { name: id }
          - field.string: { name: code, maxLength: 20, required: true }
          - field.string: { name: label, maxLength: 80, required: true }
${extra}          - identity.primary: { name: pk, fields: [id], generation: increment }
          - identity.secondary: { name: byCode, fields: [code] }
`;
const NOTE = "          - field.string: { name: note, maxLength: 80 }\n";
const V1 = "shop::OrderStatus:\n  rows:\n    - { code: open, label: Open }\n    - { code: lost, label: Lost }\n";
const V2 = "shop::OrderStatus:\n  rows:\n    - { code: open, label: It's open }\n  delete:\n    - { code: lost }\n";
const LOST_LEFT = "shop::OrderStatus:\n  rows:\n    - { code: open, label: Open }\n";

interface Result { code: number; out: string }

/** Runs a command and returns its exit code and everything it printed. */
async function captured(command: () => Promise<number>): Promise<Result> {
  const out: string[] = [];
  const spies = (["log", "warn", "error"] as const).map((m) =>
    spyOn(console, m).mockImplementation((...a: unknown[]) => { out.push(a.map(String).join(" ")); }));
  const write = spyOn(process.stdout, "write").mockImplementation((s) => { out.push(String(s)); return true; });
  try { return { code: await command(), out: out.join("\n") }; } finally { for (const s of [...spies, write]) s.mockRestore(); }
}

function project(files: Record<string, string>): { root: string; put(file: string, text: string): void } {
  const root = mkdtempSync(join(process.env["DEV_SCRATCH"] ?? tmpdir(), "mo-fixed-rows-"));
  roots.push(root);
  const put = (file: string, text: string): void => {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  };
  for (const [file, text] of Object.entries(files)) put(file, text);
  return { root, put };
}

const upFiles = (dir: string): string[] =>
  existsSync(dir) ? readdirSync(dir, { recursive: true }).map(String).filter((f) => /(^|\/)(up\.sql|V[^/]*\.sql)$/.test(f)).sort() : [];

function suite(dialect: "sqlite" | "postgres"): void {
  const url = (root: string): string => (dialect === "postgres" ? PG_URL! : `file:${join(root, "shop.db")}`);

  async function shop(files: Record<string, string>) {
    const p = project({ "metaobjects/meta.shop.yaml": MODEL(), ...files });
    const db = url(p.root);
    if (dialect === "postgres") await queryAt(db, "DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public; DROP SCHEMA IF EXISTS metaobjects CASCADE");
    const migrations = join(p.root, ".metaobjects/migrations");
    const meta = (...args: string[]): Promise<Result> => captured(() => run([...args, "--cwd", p.root]));
    let slug = 0;
    return {
      ...p, meta, migrations,
      rows: async () => (await queryAt(db, "SELECT code, label FROM order_status ORDER BY code")).map((r) => `${r["code"]}|${r["label"]}`),
      exec: (text: string) => queryAt(db, text),
      /** Runs a file of statements the way another tool does. */
      script: async (text: string) => {
        if (dialect === "postgres") return void await queryAt(db, text);
        const file = new Database(join(p.root, "shop.db"));
        try { file.transaction(() => file.exec(text))(); } finally { file.close(); }
      },
      record: () => JSON.parse(readFileSync(join(migrations, `.schema.${dialect}.json`), "utf8")).snapshot.rows,
      create: () => meta("migrate", "--from-db", "--db", db, "--slug", "m0", "--apply"),
      live: (...args: string[]) => meta("migrate", "--from-db", "--db", db, "--slug", `m${++slug}`, ...args),
      offline: (...args: string[]) => meta("migrate", "--dialect", dialect, "--slug", `m${++slug}`, ...args),
      apply: () => meta("migrate", "apply-pending", "--db", db),
      verify: () => meta("verify", "--db", db),
    };
  }

  test("a new database gets the tables and the rows in one migration, and a changed file makes the next", async () => {
    const s = await shop({ "rows/OrderStatus.yaml": V1 });
    const first = await s.create();
    expect(first.out).toContain("1 load-rows");
    expect(first.code).toBe(0);
    expect(await s.rows()).toEqual(["lost|Lost", "open|Open"]);
    expect(upFiles(s.migrations)).toHaveLength(1);
    expect(s.record()["shop::OrderStatus"].rows).toHaveLength(2);
    const ok = await s.verify();
    expect(ok.out).toContain("OrderStatus: 2 rows match");
    expect(ok.code).toBe(0);

    expect((await s.offline()).out).toContain("no changes");
    expect(upFiles(s.migrations)).toHaveLength(1);

    // Rows and a schema change ride in one file, the schema first.
    s.put("metaobjects/meta.shop.yaml", MODEL(NOTE));
    s.put("rows/OrderStatus.yaml", V2);
    const next = await s.offline();
    expect(next.code).toBe(0);
    const [, second] = upFiles(s.migrations);
    const up = readFileSync(join(s.migrations, second!), "utf8");
    expect(up.indexOf("note")).toBeGreaterThan(-1);
    expect(up.indexOf("note")).toBeLessThan(up.indexOf("It''s open"));
    const behind = await s.verify();
    expect(behind.code).toBe(1);
    expect(behind.out).toContain("OrderStatus open: label is not \"It's open\"");
    expect(behind.out).toContain("OrderStatus lost: must be deleted, but is still there");
    expect((await s.apply()).code).toBe(0);
    expect(await s.rows()).toEqual(["open|It's open"]);
    expect((await s.verify()).code).toBe(0);
    expect((await s.offline()).out).toContain("no changes");
  }, TIMEOUT);

  test("a row that left the file stops the run and nothing is written", async () => {
    const s = await shop({ "rows/OrderStatus.yaml": V1 });
    await s.create();
    const record = s.record();
    s.put("rows/OrderStatus.yaml", LOST_LEFT);
    for (const stopped of [await s.offline(), await s.live()]) {
      expect(stopped.code).toBe(1);
      expect(stopped.out).toContain("OrderStatus: the row lost was in this file before and is now in neither list.");
      expect(stopped.out).toContain("    - { code: lost }");
    }
    // Taking the whole file away is the same mistake.
    rmSync(join(s.root, "rows"), { recursive: true });
    expect((await s.offline()).out).toContain("the row lost was in this file before");
    expect(upFiles(s.migrations)).toHaveLength(1);
    expect(s.record()).toEqual(record);
  }, TIMEOUT);

  test("a dry run shows the script and writes nothing", async () => {
    const s = await shop({ "rows/OrderStatus.yaml": V1 });
    await s.create();
    s.put("rows/OrderStatus.yaml", V2);
    const record = s.record();
    for (const shown of [await s.offline("--dry-run"), await s.live("--dry-run")]) {
      expect(shown.out).toContain("It''s open");
      expect(shown.code).toBe(0);
    }
    expect(upFiles(s.migrations)).toHaveLength(1);
    expect(s.record()).toEqual(record);
  }, TIMEOUT);

  test("a project that hands its scripts to Flyway gets the rows as a Flyway file", async () => {
    const s = await shop({ "rows/OrderStatus.yaml": V1 });
    await s.create();
    s.put("rows/OrderStatus.yaml", V2);
    // The project chooses the folder, so its snapshot moves there with the scripts.
    const flyway = join(s.root, "flyway");
    mkdirSync(flyway);
    writeFileSync(join(flyway, `.schema.${dialect}.json`), readFileSync(join(s.migrations, `.schema.${dialect}.json`)));
    const written = await s.offline("--migration-format", "flyway", "--out-dir", flyway);
    expect(written.code).toBe(0);
    const [file] = upFiles(flyway);
    expect(file).toMatch(/^V1__/);
    await s.script(readFileSync(join(flyway, file!), "utf8"));
    expect(await s.rows()).toEqual(["open|It's open"]);
  }, TIMEOUT);

  test("--from-db writes rows again that were changed in the database, and leaves the rest", async () => {
    const s = await shop({ "rows/OrderStatus.yaml": V1 });
    await s.create();
    expect((await s.live()).out).toContain("no schema changes");
    await s.exec("UPDATE order_status SET label = 'x' WHERE code = 'open'");
    expect((await s.offline()).out).toContain("no changes");
    expect((await s.live("--apply")).code).toBe(0);
    expect(await s.rows()).toEqual(["lost|Lost", "open|Open"]);
  }, TIMEOUT);

  test("rows for a database that no migration built wait for a baseline, which keeps the record", async () => {
    const s = await shop({});
    await s.create();
    rmSync(s.migrations, { recursive: true });
    s.put("rows/OrderStatus.yaml", V1);
    const stopped = await s.live();
    expect(stopped.code).toBe(2);
    expect(stopped.out).toContain("meta migrate baseline --from-db");
    const baseline = () => s.meta("migrate", "baseline", "--from-db", "--db", url(s.root), "--dialect", dialect);
    expect((await baseline()).code).toBe(0);
    expect(s.record()).toBeUndefined();
    expect((await s.offline()).code).toBe(0);
    const record = s.record();
    expect(record["shop::OrderStatus"].rows).toHaveLength(2);
    expect((await baseline()).code).toBe(0);
    expect(s.record()).toEqual(record);
  }, TIMEOUT);

  test("a file that does not fit the model stops both commands, and names the file, the row and the field", async () => {
    const s = await shop({});
    await s.create();
    s.put("rows/OrderStatus.yaml", "shop::OrderStatus:\n  rows:\n    - { code: open, lable: Open }\n");
    s.put("rows/broken.json", "{");
    for (const stopped of [await s.offline(), await s.verify()]) {
      expect(stopped.code).toBe(1);
      expect(stopped.out).toContain("rows/broken.json");
    }
    rmSync(join(s.root, "rows/broken.json"));
    for (const stopped of [await s.offline(), await s.live(), await s.verify()]) {
      expect(stopped.code).toBe(1);
      expect(stopped.out).toMatch(/rows\/OrderStatus\.yaml[\s\S]*lable/);
    }
    expect(upFiles(s.migrations)).toHaveLength(1);
  }, TIMEOUT);
}

describe("fixed rows through the commands, on SQLite", () => suite("sqlite"));
describe.skipIf(PG_URL === undefined)("fixed rows through the commands, on Postgres", () => suite("postgres"));

test("a MySQL address is refused with the reason", async () => {
  const p = project({ "metaobjects/meta.shop.yaml": MODEL(), "rows/OrderStatus.yaml": V1 });
  for (const args of [["--dialect", "mysql"], ["--db", "mysql://localhost/shop"]]) {
    const r = await captured(() => run(["migrate", ...args, "--slug", "x", "--cwd", p.root]));
    expect(r.code).toBe(2);
    expect(r.out).toContain("load on Postgres, SQLite and D1 only");
  }
});

test("D1 gets a Wrangler migration, and keeps its record beside the migrations", async () => {
  const p = project({
    "metaobjects/meta.shop.yaml": MODEL(),
    "rows/OrderStatus.yaml": V1,
    "wrangler.toml": `name = "shop"\n[[d1_databases]]\nbinding = "DB"\ndatabase_name = "shop"\ndatabase_id = "x"\n`,
  });
  const db = new Database(":memory:");
  const wrangler = async (args: string[]) => {
    const command = args[args.indexOf("--command") + 1]!;
    return { stdout: JSON.stringify([{ success: true, results: db.query(command).all() }]), stderr: "" };
  };
  const migrations = join(p.root, "migrations");
  const files = () => readdirSync(migrations).filter((f) => f.endsWith(".sql")).sort();
  const applyLast = () => { db.transaction(() => { db.exec(readFileSync(join(migrations, files().at(-1)!), "utf8")); })(); };
  let slug = 0;
  const migrate = (...args: string[]) => captured(() => migrateCommand(["--dialect", "d1", "--slug", `d1-${++slug}`, ...args], p.root, wrangler));
  const verify = () => captured(() => verifyCommand(["--dialect", "d1"], p.root, wrangler));
  const rows = () => db.query("SELECT code, label FROM order_status ORDER BY code").all();

  expect((await migrate()).code).toBe(0);
  applyLast();
  expect(rows()).toEqual([{ code: "lost", label: "Lost" }, { code: "open", label: "Open" }]);
  const record = readFileSync(join(migrations, ".rows.d1.json"), "utf8");
  expect((await verify()).out).toContain("OrderStatus: 2 rows match");
  expect((await migrate()).out).toContain("no schema changes");
  expect(files()).toHaveLength(1);

  p.put("rows/OrderStatus.yaml", LOST_LEFT);
  const stopped = await migrate();
  expect(stopped.code).toBe(1);
  expect(stopped.out).toContain("    - { code: lost }");
  expect(readFileSync(join(migrations, ".rows.d1.json"), "utf8")).toBe(record);

  p.put("rows/OrderStatus.yaml", V2);
  expect((await migrate()).code).toBe(0);
  const behind = await verify();
  expect(behind.code).toBe(1);
  expect(behind.out).toContain("OrderStatus lost: must be deleted, but is still there");
  applyLast();
  expect(rows()).toEqual([{ code: "open", label: "It's open" }]);
  expect((await verify()).code).toBe(0);
  expect(files()).toHaveLength(2);
}, TIMEOUT);

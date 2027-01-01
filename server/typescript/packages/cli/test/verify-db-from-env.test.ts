/**
 * `meta verify --db-from-env` — the database check takes its address from `DATABASE_URL`.
 *
 * `meta verify --db <url>` takes the address, with its password, on the command line, so the
 * password shows in the process list. `meta migrate` already reads `DATABASE_URL`; verify reads
 * it only when `--db-from-env` asks. The environment is resolved ONCE in the parser: the same
 * address feeds the `--uuid-values` check, `anyExplicit` and the `db` the command uses, so
 * `src/commands/verify.ts` needed no change. A `meta verify` that was not asked for a database
 * checks none just because `DATABASE_URL` is set, and none of the refusals prints the address.
 */
import { describe, test, expect, afterAll, afterEach } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { verifyCommand } from "../src/commands/verify.js";
import { schemaCommand } from "../src/commands/schema.js";
import { parseVerifyArgs } from "../src/lib/args.js";

const dirs: string[] = [];
afterAll(async () => { for (const d of dirs) await rm(d, { recursive: true, force: true }); });

/** The password a made-up URL carries; it must never appear in any output. */
const SECRET = "s3cr3t-not-a-real-password";
const SECRET_URL = `postgres://meta:${SECRET}@db.invalid:5432/app`;

const ORIGINAL_DATABASE_URL = process.env.DATABASE_URL;
afterEach(() => {
  if (ORIGINAL_DATABASE_URL === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = ORIGINAL_DATABASE_URL;
});

const MODEL = { "metadata.root": { package: "acme", children: [
  { "object.entity": { name: "Member", children: [
    { "source.rdb": { "@table": "members" } },
    { "field.uuid": { name: "id" } },
    { "field.string": { name: "name" } },
    { "identity.primary": { name: "pk", "@fields": ["id"] } },
  ] } },
] } };

async function project(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "verify-db-from-env-"));
  dirs.push(root);
  await mkdir(join(root, "metaobjects"), { recursive: true });
  await writeFile(join(root, "metaobjects", "meta.acme.json"), JSON.stringify(MODEL), "utf8");
  await mkdir(join(root, ".metaobjects"), { recursive: true });
  await writeFile(join(root, ".metaobjects", "config.json"), JSON.stringify({ schema_version: 1 }), "utf8");
  return root;
}

async function capture(fn: () => Promise<number>): Promise<{ code: number; out: string }> {
  const lines: string[] = [];
  const log = console.log;
  const err = console.error;
  const write = process.stdout.write.bind(process.stdout);
  console.log = (...a: unknown[]) => { lines.push(a.map(String).join(" ")); };
  console.error = (...a: unknown[]) => { lines.push(a.map(String).join(" ")); };
  process.stdout.write = ((chunk: string | Uint8Array) => { lines.push(String(chunk)); return true; }) as typeof process.stdout.write;
  try {
    const code = await fn();
    return { code, out: lines.join("\n") };
  } finally {
    console.log = log;
    console.error = err;
    process.stdout.write = write;
  }
}

/** A SQLite file holding the schema `meta schema --dialect sqlite` expects for the model. */
async function inStepDb(root: string, name = "app.db"): Promise<string> {
  const file = join(root, name);
  expect(await schemaCommand(["--dialect", "sqlite", "--out", "expected.sql"], root)).toBe(0);
  const db = new Database(file);
  db.exec(await readFile(join(root, "expected.sql"), "utf8"));
  db.close();
  return file;
}

describe("meta verify --db-from-env — the parser resolves ONE address", () => {
  test("DATABASE_URL set but no --db-from-env: the environment is not read", () => {
    process.env.DATABASE_URL = SECRET_URL;
    const f = parseVerifyArgs([]);
    expect(f.db).toBeUndefined();
    expect(f.anyExplicit).toBe(false);
  });

  test("--db-from-env takes DATABASE_URL, and it is an explicit subverb like --db", () => {
    process.env.DATABASE_URL = SECRET_URL;
    const f = parseVerifyArgs(["--db-from-env"]);
    expect(f.db).toBe(SECRET_URL);
    expect(f.anyExplicit).toBe(true);
  });

  test("--db wins its own slot: --db with --db-from-env is refused", () => {
    process.env.DATABASE_URL = SECRET_URL;
    expect(() => parseVerifyArgs(["--db", "file:x.db", "--db-from-env"]))
      .toThrow(/--db and --db-from-env ask for the database address from two places/);
  });

  test("--db-from-env with --dialect d1 is refused: wrangler.toml owns the connection", () => {
    process.env.DATABASE_URL = SECRET_URL;
    expect(() => parseVerifyArgs(["--db-from-env", "--dialect", "d1"]))
      .toThrow(/--db-from-env does not apply to dialect 'd1'/);
  });

  test("--db-from-env while DATABASE_URL is unset, or empty, is refused", () => {
    delete process.env.DATABASE_URL;
    expect(() => parseVerifyArgs(["--db-from-env"]))
      .toThrow(/--db-from-env needs DATABASE_URL, which is unset or empty/);
    process.env.DATABASE_URL = "";
    expect(() => parseVerifyArgs(["--db-from-env"]))
      .toThrow(/--db-from-env needs DATABASE_URL, which is unset or empty/);
  });

  test("the --uuid-values refusal names --db-from-env beside --db", () => {
    delete process.env.DATABASE_URL;
    expect(() => parseVerifyArgs(["--uuid-values"]))
      .toThrow(/--db-from-env \(DATABASE_URL\)/);
  });
});

describe("meta verify --db-from-env — the refusals never print the address", () => {
  test("--db with --db-from-env: exit 2, says which two, no password", async () => {
    const root = await project();
    process.env.DATABASE_URL = SECRET_URL;
    const { code, out } = await capture(() => verifyCommand(["--db", "file:x.db", "--db-from-env"], root));
    expect(code).toBe(2);
    expect(out).toContain("--db and --db-from-env");
    expect(out).not.toContain(SECRET);
    expect(out).not.toContain("db.invalid");
  });

  test("--db-from-env with --dialect d1: exit 2, says what to run instead, no password", async () => {
    const root = await project();
    process.env.DATABASE_URL = SECRET_URL;
    const { code, out } = await capture(() => verifyCommand(["--db-from-env", "--dialect", "d1"], root));
    expect(code).toBe(2);
    expect(out).toContain("--db-from-env does not apply to dialect 'd1'");
    expect(out).not.toContain(SECRET);
    expect(out).not.toContain("db.invalid");
  });

  test("--db-from-env with DATABASE_URL unset or empty: exit 2, says how to set it, no password", async () => {
    const root = await project();
    delete process.env.DATABASE_URL;
    const unset = await capture(() => verifyCommand(["--db-from-env"], root));
    expect(unset.code).toBe(2);
    expect(unset.out).toContain("--db-from-env needs DATABASE_URL");
    expect(unset.out).not.toContain(SECRET);

    process.env.DATABASE_URL = "";
    const empty = await capture(() => verifyCommand(["--db-from-env"], root));
    expect(empty.code).toBe(2);
    expect(empty.out).toContain("--db-from-env needs DATABASE_URL");
    expect(empty.out).not.toContain(SECRET);
  });
});

describe("meta verify --db-from-env — the check itself", () => {
  test("DATABASE_URL set and a plain meta verify: no database is checked", async () => {
    const root = await project();
    // An address nothing could connect to: if the plain run read the environment, the
    // schema gate would fail to introspect instead of not running at all.
    process.env.DATABASE_URL = SECRET_URL;
    const { code, out } = await capture(() => verifyCommand([], root));
    expect(code).toBe(0);
    // The schema gate is named as NOT RUN even with DATABASE_URL set: the plain run
    // never asked for a database.
    expect(out).toContain("not run: schema");
    expect(out).not.toContain("failed to introspect");
    expect(out).not.toContain(SECRET);
  });

  test("--db-from-env with a file: SQLite address gives the same result as --db, in step and out of step", async () => {
    const root = await project();
    const inStep = await inStepDb(root);
    const url = `file:${inStep}`;
    process.env.DATABASE_URL = url;
    const viaEnv = await capture(() => verifyCommand(["--db-from-env"], root));
    const viaFlag = await capture(() => verifyCommand(["--db", url], root));
    expect(viaFlag.code).toBe(0);
    expect(viaEnv.code).toBe(viaFlag.code);
    expect(viaEnv.out).toBe(viaFlag.out);

    // Out of step: a column the model does not declare is drift, named the same either way.
    const outOfStep = await inStepDb(root, "drift.db");
    const db = new Database(outOfStep);
    db.run("ALTER TABLE members ADD COLUMN extra TEXT");
    db.close();
    process.env.DATABASE_URL = `file:${outOfStep}`;
    const driftEnv = await capture(() => verifyCommand(["--db-from-env"], root));
    const driftFlag = await capture(() => verifyCommand(["--db", `file:${outOfStep}`], root));
    expect(driftFlag.code).toBe(1);
    expect(driftEnv.code).toBe(driftFlag.code);
    expect(driftEnv.out).toBe(driftFlag.out);
    expect(driftEnv.out).toContain("extra");
  });

  test("...and the same with --uuid-values: the scan reads the environment address", async () => {
    const root = await project();
    const file = join(root, "scan.db");
    const db = new Database(file);
    db.run("CREATE TABLE members (id TEXT PRIMARY KEY, name TEXT)");
    db.run("INSERT INTO members (id, name) VALUES ('mbr1', 'x')");
    db.close();
    const url = `file:${file}`;
    process.env.DATABASE_URL = url;
    const viaEnv = await capture(() => verifyCommand(["--uuid-values", "--db-from-env"], root));
    const viaFlag = await capture(() => verifyCommand(["--uuid-values", "--db", url], root));
    expect(viaFlag.code).toBe(1);
    expect(viaFlag.out).toContain('members.id (Member.id): 1 value(s) not a canonical uuid, e.g. "mbr1"');
    expect(viaEnv.code).toBe(viaFlag.code);
    expect(viaEnv.out).toBe(viaFlag.out);
  });
});

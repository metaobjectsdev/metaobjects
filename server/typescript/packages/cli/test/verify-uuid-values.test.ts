/**
 * `meta verify --uuid-values` — the read-only pre-upgrade scan of stored `field.uuid` values.
 *
 * 1.3.0 refuses a create or update whose `field.uuid` value is not the 8-4-4-4-12 shape. SQLite
 * and D1 store a uuid as text and accepted anything, so a database can already hold ids such as
 * "mbr1" that no client can write again after the upgrade. The scan lists them, per column, and
 * exits 1; it never writes. On Postgres a native uuid column is reported as guaranteed, not read.
 */
import { describe, test, expect, afterAll } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { verifyCommand } from "../src/commands/verify.js";
import { uuidColumnsOf, uuidValuesReport } from "../src/lib/uuid-values-check.js";
import { parseVerifyArgs } from "../src/lib/args.js";
import { loadMemory } from "@metaobjectsdev/sdk";

const dirs: string[] = [];
afterAll(async () => { for (const d of dirs) await rm(d, { recursive: true, force: true }); });

const CANONICAL_A = "3f2b8c1e-9d4a-4b7e-8c21-5a6f0e9d1b23";
const CANONICAL_B = "00000000-0000-0000-0000-000000000001";

/** Member (uuid key), Claim (uuid key, uuid FK, uuid list, a string column the scan must ignore). */
const MODEL = { "metadata.root": { package: "acme", children: [
  { "object.entity": { name: "Member", children: [
    { "source.rdb": { "@table": "members" } },
    { "field.uuid": { name: "id" } },
    { "field.string": { name: "name" } },
    { "identity.primary": { name: "pk", "@fields": ["id"] } },
  ] } },
  { "object.entity": { name: "Claim", children: [
    { "source.rdb": { "@table": "claims" } },
    { "field.uuid": { name: "id" } },
    { "field.uuid": { name: "memberId" } },
    { "field.uuid": { name: "witnessIds", isArray: true } },
    { "field.string": { name: "legacyRef", "@dbColumnType": "uuid" } },
    { "identity.primary": { name: "pk", "@fields": ["id"] } },
    { "identity.reference": { name: "ref_member", "@fields": ["memberId"], "@references": "Member" } },
  ] } },
] } };

async function project(model: unknown = MODEL): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "verify-uuid-values-"));
  dirs.push(root);
  await mkdir(join(root, "metaobjects"), { recursive: true });
  await writeFile(join(root, "metaobjects", "meta.acme.json"), JSON.stringify(model), "utf8");
  await mkdir(join(root, ".metaobjects"), { recursive: true });
  await writeFile(join(root, ".metaobjects", "config.json"), JSON.stringify({ schema_version: 1 }), "utf8");
  return root;
}

/** A SQLite file shaped like the model's tables, holding the given rows. */
function sqliteDb(path: string, members: string[], claims: [string, string, string | null, string | null][]): void {
  const db = new Database(path);
  db.run("CREATE TABLE members (id TEXT PRIMARY KEY, name TEXT)");
  db.run("CREATE TABLE claims (id TEXT PRIMARY KEY, member_id TEXT, witness_ids TEXT, legacy_ref TEXT)");
  for (const id of members) db.run("INSERT INTO members (id, name) VALUES (?, 'x')", [id]);
  for (const row of claims) db.run("INSERT INTO claims (id, member_id, witness_ids, legacy_ref) VALUES (?, ?, ?, ?)", row);
  db.close();
}

async function capture(fn: () => Promise<number>): Promise<{ code: number; out: string; stdout: string }> {
  const lines: string[] = [];
  const stdout: string[] = [];
  const log = console.log;
  const err = console.error;
  const write = process.stdout.write.bind(process.stdout);
  console.log = (...a: unknown[]) => { const s = a.map(String).join(" "); lines.push(s); stdout.push(s); };
  console.error = (...a: unknown[]) => { lines.push(a.map(String).join(" ")); };
  process.stdout.write = ((chunk: string | Uint8Array) => { stdout.push(String(chunk)); return true; }) as typeof process.stdout.write;
  try {
    const code = await fn();
    return { code, out: lines.join("\n"), stdout: stdout.join("") };
  } finally {
    console.log = log;
    console.error = err;
    process.stdout.write = write;
  }
}

describe("meta verify --uuid-values — which columns it reads", () => {
  test("every field.uuid column: keys, foreign keys and lists; never a field.string, even one stored as uuid", async () => {
    const root = await project();
    const loaded = await loadMemory(root);
    const cols = uuidColumnsOf(loaded, {});
    expect(cols.map((c) => `${c.table}.${c.column}${c.isArray ? "[]" : ""} ${c.fields.join(",")}`)).toEqual([
      "claims.id Claim.id",
      "claims.member_id Claim.memberId",
      "claims.witness_ids[] Claim.witnessIds",
      "members.id Member.id",
    ]);
  });

  test("a TPH subtype's uuid field is read in its base's table, and an inherited one where the extender stores it", async () => {
    const root = await project({ "metadata.root": { package: "acme", children: [
      { "object.entity": { name: "Keyed", abstract: true, children: [
        { "field.uuid": { name: "id" } },
        { "identity.primary": { name: "pk", "@fields": ["id"] } },
      ] } },
      { "object.entity": { name: "Party", extends: "Keyed", "@discriminator": "kind", children: [
        { "source.rdb": { "@table": "parties" } },
        { "field.string": { name: "kind" } },
      ] } },
      { "object.entity": { name: "Person", extends: "Party", "@discriminatorValue": "person", children: [
        { "field.uuid": { name: "householdId" } },
      ] } },
    ] } });
    const loaded = await loadMemory(root);
    const cols = uuidColumnsOf(loaded, {});
    expect(cols.map((c) => `${c.table}.${c.column} ${c.fields.join(",")}`)).toEqual([
      "parties.household_id Person.householdId",
      "parties.id Party.id,Person.id",
    ]);
  });

  test("--uuid-values without a database is refused at parse time", () => {
    expect(() => parseVerifyArgs(["--uuid-values"])).toThrow(/--uuid-values reads a database/);
    expect(parseVerifyArgs(["--uuid-values", "--dialect", "d1"]).uuidValues).toBe(true);
  });

  test("the report: nothing to scan, all canonical, and findings", () => {
    expect(uuidValuesReport([], "file:x").failed).toBe(false);
    const clean = uuidValuesReport([{ table: "t", column: "id", fields: ["T.id"], status: "scanned", nonCanonical: 0, samples: [] }], "file:x");
    expect(clean.failed).toBe(false);
    const bad = uuidValuesReport([{ table: "t", column: "id", fields: ["T.id"], status: "scanned", nonCanonical: 2, samples: ["a", "b"] }], "file:x");
    expect(bad.failed).toBe(true);
    expect(bad.lines.join("\n")).toContain(`t.id (T.id): 2 value(s) not a canonical uuid, e.g. "a", "b"`);
  });
});

describe("meta verify --uuid-values — SQLite", () => {
  test("non-canonical keys, foreign keys and list elements are counted and quoted; exit 1", async () => {
    const root = await project();
    const file = join(root, "app.db");
    sqliteDb(file, ["mbr1", CANONICAL_A], [
      [CANONICAL_B, "mbr1", JSON.stringify([CANONICAL_A, "w-1"]), "not-checked"],
      ["clm2", CANONICAL_A, "not json", null],
      [CANONICAL_A.toUpperCase().replace("3F", "4F"), CANONICAL_A, null, null],
    ]);
    const { code, out } = await capture(() => verifyCommand(["--uuid-values", "--db", `file:${file}`], root));

    expect(code).toBe(1);
    expect(out).toContain(`members.id (Member.id): 1 value(s) not a canonical uuid, e.g. "mbr1"`);
    expect(out).toContain(`claims.member_id (Claim.memberId): 1 value(s) not a canonical uuid, e.g. "mbr1"`);
    expect(out).toContain(`claims.id (Claim.id): 1 value(s) not a canonical uuid, e.g. "clm2"`);
    // One bad element of a well-formed list, and one stored value that is not a JSON list at all.
    expect(out).toContain(`claims.witness_ids (Claim.witnessIds): 2 value(s) not a canonical uuid, e.g. "not json", "w-1"`);
    expect(out).not.toContain("legacy_ref");
    expect(out).toContain("5 stored value(s) in 4 column(s) are not canonical");
    // `--db` served the scan alone: the hand-made tables differ from the expected schema,
    // and the schema gate was not run to say so.
    expect(out).not.toContain("schema drift");
  });

  test("a database holding only canonical uuids (either case) passes; the database is unchanged", async () => {
    const root = await project();
    const file = join(root, "clean.db");
    sqliteDb(file, [CANONICAL_A, CANONICAL_A.toUpperCase().replace("3F", "5F")], [
      [CANONICAL_B, CANONICAL_A, JSON.stringify([CANONICAL_B]), "anything"],
    ]);
    const { code, out } = await capture(() => verifyCommand(["--uuid-values", "--db", `file:${file}`], root));
    expect(code).toBe(0);
    expect(out).toContain("every stored field.uuid value is canonical");
    const db = new Database(file, { readonly: true });
    expect((db.query("SELECT COUNT(*) AS n FROM members").get() as { n: number }).n).toBe(2);
    db.close();
  });

  test("--format json carries one row per column and the gate verdict", async () => {
    const root = await project();
    const file = join(root, "json.db");
    sqliteDb(file, ["mbr1"], []);
    const { code, stdout } = await capture(() => verifyCommand(["--uuid-values", "--db", `file:${file}`], root, undefined, "json"));
    expect(code).toBe(1);
    const payload = JSON.parse(stdout) as {
      verify: { gate: string; ran: boolean; ok: boolean }[];
      uuidValues: { table: string; column: string; status: string; nonCanonical: number; samples: string[] }[];
      help: string[];
    };
    expect(payload.verify).toContainEqual({ gate: "uuid-values", ran: true, ok: false });
    expect(payload.verify.find((g) => g.gate === "schema")?.ran).toBe(false);
    expect(payload.uuidValues.find((r) => r.table === "members")).toMatchObject({ status: "scanned", nonCanonical: 1, samples: ["mbr1"] });
    expect(payload.help.some((h) => h.includes("uuidValues[]"))).toBe(true);
  });

  test("a column missing from the database is named, not read, and does not fail the scan", async () => {
    const root = await project();
    const file = join(root, "partial.db");
    const db = new Database(file);
    db.run("CREATE TABLE members (id TEXT PRIMARY KEY, name TEXT)");
    db.close();
    const { code, out } = await capture(() => verifyCommand(["--uuid-values", "--db", `file:${file}`], root));
    expect(code).toBe(0);
    expect(out).toContain("claims.member_id (Claim.memberId): column not in the database");
  });
});

describe("meta verify --uuid-values — D1", () => {
  const WRANGLER_TOML = [
    `name = "test-app"`,
    `[[d1_databases]]`,
    `binding = "DB"`,
    `database_name = "test-db"`,
    `database_id = "test-id"`,
  ].join("\n");

  test("reads through wrangler with the SQLite queries, and fails on what it finds", async () => {
    const root = await project();
    await writeFile(join(root, "wrangler.toml"), WRANGLER_TOML, "utf8");
    const seen: string[] = [];
    const runner = async (args: string[]): Promise<{ stdout: string; stderr: string }> => {
      const q = args[args.indexOf("--command") + 1] ?? "";
      seen.push(q);
      const results =
        q.includes("pragma_table_info") ? [{ ok: 1 }]
        : q.startsWith("SELECT COUNT(*)") ? [{ n: q.includes(`"members"`) ? 2 : 0 }]
        : q.startsWith("SELECT DISTINCT") ? [{ v: "mbr1" }, { v: "mbr2" }]
        : [];
      return { stdout: JSON.stringify([{ success: true, results }]), stderr: "" };
    };
    const { code, out } = await capture(() => verifyCommand(["--uuid-values", "--dialect", "d1"], root, runner));
    expect(code).toBe(1);
    expect(out).toContain(`members.id (Member.id): 2 value(s) not a canonical uuid, e.g. "mbr1", "mbr2"`);
    expect(out).toContain("d1:DB (local)");
    // Read-only: every statement it sent is a SELECT.
    expect(seen.length).toBeGreaterThan(0);
    for (const q of seen) expect(q.trimStart().startsWith("SELECT")).toBe(true);
  });
});

describe("meta verify --uuid-values — Postgres (env-gated: MIGRATE_TS_PG_URL)", () => {
  test("a native uuid column is guaranteed and not read; a text column is scanned", async () => {
    const pgUrl = process.env.MIGRATE_TS_PG_URL;
    if (pgUrl === undefined || pgUrl.length === 0) return;
    const admin = new pg.Client({ connectionString: pgUrl });
    await admin.connect();
    const name = `mt_uuidv_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
    await admin.query(`CREATE DATABASE ${name}`);
    try {
      const url = new URL(pgUrl);
      url.pathname = `/${name}`;
      const c = new pg.Client({ connectionString: url.toString() });
      await c.connect();
      try {
        // members.id native uuid; claims stored as text, as an older hand-made schema might.
        await c.query("CREATE TABLE members (id uuid PRIMARY KEY, name text)");
        await c.query("CREATE TABLE claims (id uuid PRIMARY KEY, member_id text, witness_ids uuid[], legacy_ref uuid)");
        await c.query(`INSERT INTO members VALUES ('${CANONICAL_A}', 'x')`);
        await c.query(`INSERT INTO claims VALUES ('${CANONICAL_B}', 'mbr1', ARRAY['${CANONICAL_A}']::uuid[], NULL)`);
      } finally {
        await c.end();
      }
      const root = await project();
      const { code, out } = await capture(() => verifyCommand(["--uuid-values", "--db", url.toString()], root));
      expect(code).toBe(1);
      expect(out).toContain("members.id (Member.id): native uuid column");
      expect(out).toContain("claims.witness_ids (Claim.witnessIds): native uuid column");
      expect(out).toContain(`claims.member_id (Claim.memberId): 1 value(s) not a canonical uuid, e.g. "mbr1"`);
    } finally {
      await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await admin.end();
    }
  });
});

/**
 * Real-engine regression gate: in ONE migration, adding a unique index on a parent
 * table AND adding a foreign key on a child table that references that unique index
 * must apply cleanly on Cloudflare D1 (real SQLite file, one implicit transaction with
 * `PRAGMA foreign_keys = ON`), on plain SQLite, and in the right order on Postgres.
 *
 * Covers:
 *   1. D1 non-cascade rebuild (leaf child gains columns + composite FK onto parent's
 *      new unique index in one migration) — populated AND empty child tables.
 *   2. D1 cascade rebuild (referenced child gains composite FK onto a non-affected
 *      parent's new unique index in one migration).
 *   3. D1 cascade rebuild where BOTH parent and child are rebuilt, and parent gains
 *      a new unique index referenced by child's new FK in one migration.
 *   4. Plain SQLite (`dialect: "sqlite"`) with `PRAGMA foreign_keys = ON`.
 *   5. Postgres (`dialect: "postgres"`) DDL ordering (`CREATE UNIQUE INDEX` before
 *      `ADD CONSTRAINT ... FOREIGN KEY`).
 *   6. An index NAME that moves between tables (SQLite keeps index names per database):
 *      applied and rolled back over a generated matrix of rebuilds and relations.
 */
import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Kysely } from "kysely";
import { LibsqlDialect, libsql } from "@libsql/kysely-libsql";
import { MetaDataLoader, InMemoryStringSource } from "@metaobjectsdev/metadata";
import { buildExpectedSchema } from "../../src/expected-schema.js";
import { introspectSqlite } from "../../src/introspect/sqlite.js";
import { diff, type DiffArgs } from "../../src/diff/index.js";
import { emit } from "../../src/emit/index.js";
import { applyPending, rollbackTo } from "../../src/apply/apply.js";
import { splitSqlStatements } from "../../src/sql/split-statements.js";
import type { Change, Dialect, EmitResult, SchemaSnapshot } from "../../src/types.js";

const ID_PK = { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } };
const ENUM_KIND = { "field.enum": { name: "kind", "@values": ["A", "B"] } };

let tmpDir: string;
let dbPath: string;

beforeEach(() => {
  tmpDir = mkdtempSync(join(tmpdir(), "d1-unique-fk-order-"));
  dbPath = join(tmpDir, "t.db");
});
afterEach(() => {
  rmSync(tmpDir, { recursive: true, force: true });
});

function entity(name: string, table: string, children: unknown[]): unknown {
  return { "object.entity": { name, children: [{ "source.rdb": { "@table": table } }, ...children] } };
}

function rootMeta(children: unknown[]): string {
  return JSON.stringify({ "metadata.root": { package: "acme", children } });
}

async function build(meta: string, dialect: Dialect): Promise<SchemaSnapshot> {
  const { root, errors } = await new MetaDataLoader().load([new InMemoryStringSource(meta)]);
  expect(errors).toEqual([]);
  return buildExpectedSchema(root, { dialect });
}

async function introspectDb(): Promise<SchemaSnapshot> {
  const k = new Kysely<Record<string, unknown>>({ dialect: new LibsqlDialect({ url: `file:${dbPath}` }) });
  try {
    return await introspectSqlite(k);
  } finally {
    await k.destroy();
  }
}

async function execEach(stmts: string[]): Promise<void> {
  const client = libsql.createClient({ url: `file:${dbPath}` });
  try {
    for (const s of stmts) await client.execute(s);
  } finally {
    client.close();
  }
}

/** Apply inside ONE write transaction with foreign_keys ON (models Cloudflare D1). */
async function applyD1ImplicitTxn(sqlText: string): Promise<{ ok: boolean; error?: string }> {
  const stmts = splitSqlStatements(sqlText, { dialect: "d1" });
  const client = libsql.createClient({ url: `file:${dbPath}` });
  await client.execute("PRAGMA foreign_keys = ON");
  const tx = await client.transaction("write");
  try {
    for (const s of stmts) await tx.execute(s);
    await tx.commit();
    return { ok: true };
  } catch (e) {
    try { await tx.rollback(); } catch { /* ignore */ }
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  } finally {
    client.close();
  }
}

/** Apply plain SQLite statements sequentially on one connection with foreign_keys ON. */
async function applySqliteConnection(sqlText: string): Promise<{ ok: boolean; error?: string }> {
  const stmts = splitSqlStatements(sqlText, { dialect: "sqlite" });
  const client = libsql.createClient({ url: `file:${dbPath}` });
  await client.execute("PRAGMA foreign_keys = ON");
  try {
    for (const s of stmts) {
      const rs = await client.execute(s);
      if (/^PRAGMA\s+foreign_key_check\b/i.test(s) && rs.rows.length > 0) {
        return { ok: false, error: `foreign_key_check returned ${rs.rows.length} violation(s)` };
      }
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  } finally {
    client.close();
  }
}

async function insertIsRejected(stmt: string): Promise<boolean> {
  const client = libsql.createClient({ url: `file:${dbPath}` });
  await client.execute("PRAGMA foreign_keys = ON");
  try {
    await client.execute(stmt);
    return false;
  } catch {
    return true;
  } finally {
    client.close();
  }
}

async function queryRows(sqlText: string): Promise<Array<Record<string, unknown>>> {
  const client = libsql.createClient({ url: `file:${dbPath}` });
  try {
    const rs = await client.execute(sqlText);
    return rs.rows as unknown as Array<Record<string, unknown>>;
  } finally {
    client.close();
  }
}

async function applyV1(v1Meta: string, dialect: "d1" | "sqlite"): Promise<void> {
  const expected1 = await build(v1Meta, dialect);
  const actual0 = await introspectDb();
  const d0 = await diff({ expected: expected1, actual: actual0, dialect });
  expect(d0.blocked).toEqual([]);
  const em0 = emit(d0.changes, {
    dialect,
    expectedSchema: expected1,
    ...(actual0.meta ? { actualMeta: actual0.meta } : {}),
  });
  await execEach(splitSqlStatements(em0.up, { dialect }));
}

async function reDiff(expected: SchemaSnapshot, dialect: "d1" | "sqlite"): Promise<Change[]> {
  const d = await diff({ expected, actual: await introspectDb(), dialect });
  return d.changes;
}

const FIRST = "20260101000000-first";
const MOVE = "20260102000000-move";

/** Run a migration's up or down as its dialect runs it: D1 one file per transaction, SQLite through the runner. */
async function run(em: EmitResult, dialect: "d1" | "sqlite", direction: "up" | "down"): Promise<void> {
  if (dialect === "d1") {
    expect(await applyD1ImplicitTxn(em[direction])).toEqual({ ok: true });
    return;
  }
  const dir = join(tmpDir, "migrations");
  for (const [name, up, down] of [[FIRST, "SELECT 1;", "SELECT 1;"], [MOVE, em.up, em.down]] as const) {
    mkdirSync(join(dir, name), { recursive: true });
    writeFileSync(join(dir, name, "up.sql"), up);
    writeFileSync(join(dir, name, "down.sql"), down);
  }
  const k = new Kysely<Record<string, unknown>>({ dialect: new LibsqlDialect({ url: `file:${dbPath}` }) });
  try {
    if (direction === "up") await applyPending(k, dir, { dryRun: false });
    else await rollbackTo(k, dir, FIRST);
  } finally {
    await k.destroy();
  }
}

/** Diff to `v2`, apply, check schema and rows, roll back, check again. Tables in `rows` keep every row. */
async function applyAndRollBack(
  v1: string,
  v2: string,
  dialect: "d1" | "sqlite",
  rows: Readonly<Record<string, string>>,
  renames: NonNullable<DiffArgs["renames"]> = [],
): Promise<EmitResult> {
  const readRows = async () => {
    const out: Record<string, unknown> = {};
    for (const [table, columns] of Object.entries(rows)) {
      out[table] = (await queryRows(`SELECT ${columns} FROM ${table} ORDER BY id`)).map((row) => ({ ...row }));
    }
    return out;
  };
  const seeded = await readRows();
  const before = await build(v1, dialect);
  const after = await build(v2, dialect);
  const actual = await introspectDb();
  const d = await diff({
    expected: after, actual, dialect, renames, allow: { dropIndex: true, dropColumn: true, dropTable: true, dropFk: true, dropCheck: true },
  });
  expect(d.blocked).toEqual([]);
  const em = emit(d.changes, {
    dialect,
    expectedSchema: after,
    actualSchema: actual,
    ...(actual.meta ? { actualMeta: actual.meta } : {}),
  });

  await run(em, dialect, "up");
  expect(await reDiff(after, dialect)).toEqual([]);
  expect(await readRows()).toEqual(seeded);
  expect(await queryRows("PRAGMA foreign_key_check")).toEqual([]);

  await run(em, dialect, "down");
  expect(await reDiff(before, dialect)).toEqual([]);
  expect(await readRows()).toEqual(seeded);
  expect(await queryRows("PRAGMA foreign_key_check")).toEqual([]);
  return em;
}

describe("unique index before foreign key rebuild — D1, SQLite, and Postgres", () => {
  test("D1 (non-cascade rebuild, populated child): parent new unique index runs before child rebuild", async () => {
    const org = entity("Organisation", "organisations", [
      { "field.long": { name: "id" } },
      ID_PK,
    ]);
    const estateV = (withUnique: boolean) =>
      entity("Estate", "estates", [
        { "field.long": { name: "id" } },
        { "field.long": { name: "orgId", "@required": true } },
        ID_PK,
        { "identity.reference": { name: "fk_org", "@fields": ["orgId"], "@references": "Organisation" } },
        ...(withUnique
          ? [{ "identity.secondary": { name: "ux_estates_org_id", "@fields": ["orgId", "id"] } }]
          : []),
      ]);
    const pushV = (withEstateFk: boolean) =>
      entity("Push", "pushes", [
        { "field.long": { name: "id" } },
        { "field.long": { name: "orgId", "@required": true } },
        { "field.long": { name: "estateId", "@required": true } },
        ...(withEstateFk ? [{ "field.string": { name: "source" } }] : []),
        ID_PK,
        { "identity.reference": { name: "fk_org", "@fields": ["orgId"], "@references": "Organisation" } },
        ...(withEstateFk
          ? [{
              "identity.reference": {
                name: "fk_estate",
                "@fields": ["orgId", "estateId"],
                "@references": "Estate.orgId,id",
                "@constraintName": "pushes_org_estate_fk",
              },
            }]
          : []),
      ]);

    const v1 = rootMeta([org, estateV(false), pushV(false)]);
    const v2 = rootMeta([org, estateV(true), pushV(true)]);

    await applyV1(v1, "d1");
    await execEach([
      "INSERT INTO organisations (id) VALUES (1), (2)",
      "INSERT INTO estates (id, org_id) VALUES (10, 1), (20, 2)",
      "INSERT INTO pushes (id, org_id, estate_id) VALUES (100, 1, 10)",
    ]);

    const expected2 = await build(v2, "d1");
    const actual = await introspectDb();
    const d = await diff({ expected: expected2, actual, dialect: "d1" });
    expect(d.blocked).toEqual([]);
    const em = emit(d.changes, {
      dialect: "d1",
      expectedSchema: expected2,
      actualSchema: actual,
      ...(actual.meta ? { actualMeta: actual.meta } : {}),
    });

    const res = await applyD1ImplicitTxn(em.up);
    expect(res).toEqual({ ok: true });

    // Seeded row survived intact.
    const rows = await queryRows("SELECT id, org_id, estate_id FROM pushes ORDER BY id");
    expect(rows.length).toBe(1);
    expect(Number(rows[0]!.org_id)).toBe(1);
    expect(Number(rows[0]!.estate_id)).toBe(10);

    // Composite FK is enforced: matching (org, estate) succeeds; cross-org pair is rejected.
    expect(await insertIsRejected("INSERT INTO pushes (id, org_id, estate_id) VALUES (101, 2, 20)")).toBe(false);
    expect(await insertIsRejected("INSERT INTO pushes (id, org_id, estate_id) VALUES (102, 1, 20)")).toBe(true);

    // Converges cleanly.
    expect(await reDiff(expected2, "d1")).toEqual([]);
  });

  test("D1 (cascade rebuild, non-affected parent): parent new unique index runs before child cascade rebuild", async () => {
    const org = entity("Organisation", "organisations", [
      { "field.long": { name: "id" } },
      ID_PK,
    ]);
    const estateV = (withUnique: boolean) =>
      entity("Estate", "estates", [
        { "field.long": { name: "id" } },
        { "field.long": { name: "orgId", "@required": true } },
        ID_PK,
        { "identity.reference": { name: "fk_org", "@fields": ["orgId"], "@references": "Organisation" } },
        ...(withUnique
          ? [{ "identity.secondary": { name: "ux_estates_org_id", "@fields": ["orgId", "id"] } }]
          : []),
      ]);
    const pushV = (withEstateFk: boolean) =>
      entity("Push", "pushes", [
        { "field.long": { name: "id" } },
        { "field.long": { name: "orgId", "@required": true } },
        { "field.long": { name: "estateId", "@required": true } },
        ...(withEstateFk ? [{ "field.string": { name: "source" } }] : []),
        ID_PK,
        { "identity.reference": { name: "fk_org", "@fields": ["orgId"], "@references": "Organisation" } },
        ...(withEstateFk
          ? [{
              "identity.reference": {
                name: "fk_estate",
                "@fields": ["orgId", "estateId"],
                "@references": "Estate.orgId,id",
                "@constraintName": "pushes_org_estate_fk",
              },
            }]
          : []),
      ]);
    // Grandchild referencing Push forces Push into the D1 FK-cascade rebuild path,
    // while Estate is NOT rebuilt (only gains a unique index, so Estate is in `rest`).
    const pushItem = entity("PushItem", "push_items", [
      { "field.long": { name: "id" } },
      { "field.long": { name: "pushId", "@required": true } },
      ID_PK,
      { "identity.reference": { name: "fk_push", "@fields": ["pushId"], "@references": "Push" } },
    ]);

    const v1 = rootMeta([org, estateV(false), pushV(false), pushItem]);
    const v2 = rootMeta([org, estateV(true), pushV(true), pushItem]);

    await applyV1(v1, "d1");
    await execEach([
      "INSERT INTO organisations (id) VALUES (1), (2)",
      "INSERT INTO estates (id, org_id) VALUES (10, 1), (20, 2)",
      "INSERT INTO pushes (id, org_id, estate_id) VALUES (100, 1, 10)",
      "INSERT INTO push_items (id, push_id) VALUES (1000, 100)",
    ]);

    const expected2 = await build(v2, "d1");
    const actual = await introspectDb();
    const d = await diff({ expected: expected2, actual, dialect: "d1" });
    expect(d.blocked).toEqual([]);
    const em = emit(d.changes, {
      dialect: "d1",
      expectedSchema: expected2,
      actualSchema: actual,
      ...(actual.meta ? { actualMeta: actual.meta } : {}),
    });

    const res = await applyD1ImplicitTxn(em.up);
    expect(res).toEqual({ ok: true });

    expect((await queryRows("SELECT id FROM pushes")).length).toBe(1);
    expect((await queryRows("SELECT id FROM push_items")).length).toBe(1);
    expect(await insertIsRejected("INSERT INTO pushes (id, org_id, estate_id) VALUES (101, 1, 20)")).toBe(true);
    expect(await insertIsRejected("INSERT INTO push_items (id, push_id) VALUES (1001, 999)")).toBe(true);
    expect(await reDiff(expected2, "d1")).toEqual([]);
  });

  test("D1 (cascade rebuild, BOTH parent and child rebuilt): parent's new unique index exists before child copy", async () => {
    const org = entity("Organisation", "organisations", [
      { "field.long": { name: "id" } },
      ID_PK,
    ]);
    // Parent ALSO triggers a rebuild (adds nullable enum CHECK) AND gains the unique index.
    const estateV = (v2: boolean) =>
      entity("Estate", "estates", [
        { "field.long": { name: "id" } },
        { "field.long": { name: "orgId", "@required": true } },
        ...(v2 ? [ENUM_KIND] : []),
        ID_PK,
        { "identity.reference": { name: "fk_org", "@fields": ["orgId"], "@references": "Organisation" } },
        ...(v2
          ? [{ "identity.secondary": { name: "ux_estates_org_id", "@fields": ["orgId", "id"] } }]
          : []),
      ]);
    const pushV = (v2: boolean) =>
      entity("Push", "pushes", [
        { "field.long": { name: "id" } },
        { "field.long": { name: "orgId", "@required": true } },
        { "field.long": { name: "estateId", "@required": true } },
        ID_PK,
        { "identity.reference": { name: "fk_org", "@fields": ["orgId"], "@references": "Organisation" } },
        ...(v2
          ? [{
              "identity.reference": {
                name: "fk_estate",
                "@fields": ["orgId", "estateId"],
                "@references": "Estate.orgId,id",
                "@constraintName": "pushes_org_estate_fk",
              },
            }]
          : []),
      ]);

    await applyV1(rootMeta([org, estateV(false), pushV(false)]), "d1");
    await execEach([
      "INSERT INTO organisations (id) VALUES (1), (2)",
      "INSERT INTO estates (id, org_id) VALUES (10, 1), (20, 2)",
      "INSERT INTO pushes (id, org_id, estate_id) VALUES (100, 1, 10)",
    ]);

    const expected2 = await build(rootMeta([org, estateV(true), pushV(true)]), "d1");
    const actual = await introspectDb();
    const d = await diff({ expected: expected2, actual, dialect: "d1" });
    expect(d.blocked).toEqual([]);
    const em = emit(d.changes, {
      dialect: "d1",
      expectedSchema: expected2,
      actualSchema: actual,
      ...(actual.meta ? { actualMeta: actual.meta } : {}),
    });

    const res = await applyD1ImplicitTxn(em.up);
    expect(res).toEqual({ ok: true });

    expect((await queryRows("SELECT id FROM pushes")).length).toBe(1);
    expect(await insertIsRejected("INSERT INTO pushes (id, org_id, estate_id) VALUES (101, 1, 20)")).toBe(true);
    expect(await reDiff(expected2, "d1")).toEqual([]);
  });

  test("plain SQLite: parent new unique index runs before child rebuild (foreign_key_check passes)", async () => {
    const org = entity("Organisation", "organisations", [
      { "field.long": { name: "id" } },
      ID_PK,
    ]);
    const estateV = (withUnique: boolean) =>
      entity("Estate", "estates", [
        { "field.long": { name: "id" } },
        { "field.long": { name: "orgId", "@required": true } },
        ID_PK,
        { "identity.reference": { name: "fk_org", "@fields": ["orgId"], "@references": "Organisation" } },
        ...(withUnique
          ? [{ "identity.secondary": { name: "ux_estates_org_id", "@fields": ["orgId", "id"] } }]
          : []),
      ]);
    const pushV = (withEstateFk: boolean) =>
      entity("Push", "pushes", [
        { "field.long": { name: "id" } },
        { "field.long": { name: "orgId", "@required": true } },
        { "field.long": { name: "estateId", "@required": true } },
        ...(withEstateFk ? [{ "field.string": { name: "source" } }] : []),
        ID_PK,
        { "identity.reference": { name: "fk_org", "@fields": ["orgId"], "@references": "Organisation" } },
        ...(withEstateFk
          ? [{
              "identity.reference": {
                name: "fk_estate",
                "@fields": ["orgId", "estateId"],
                "@references": "Estate.orgId,id",
                "@constraintName": "pushes_org_estate_fk",
              },
            }]
          : []),
      ]);

    await applyV1(rootMeta([org, estateV(false), pushV(false)]), "sqlite");
    await execEach([
      "INSERT INTO organisations (id) VALUES (1), (2)",
      "INSERT INTO estates (id, org_id) VALUES (10, 1), (20, 2)",
      "INSERT INTO pushes (id, org_id, estate_id) VALUES (100, 1, 10)",
    ]);

    const expected2 = await build(rootMeta([org, estateV(true), pushV(true)]), "sqlite");
    const actual = await introspectDb();
    const d = await diff({ expected: expected2, actual, dialect: "sqlite" });
    expect(d.blocked).toEqual([]);
    const em = emit(d.changes, {
      dialect: "sqlite",
      expectedSchema: expected2,
      actualSchema: actual,
      ...(actual.meta ? { actualMeta: actual.meta } : {}),
    });

    const res = await applySqliteConnection(em.up);
    expect(res).toEqual({ ok: true });
    expect(await insertIsRejected("INSERT INTO pushes (id, org_id, estate_id) VALUES (101, 1, 20)")).toBe(true);
    expect(await reDiff(expected2, "sqlite")).toEqual([]);
  });

  test("Postgres: parent new unique index is emitted before child's new composite FK", async () => {
    const org = entity("Organisation", "organisations", [
      { "field.long": { name: "id" } },
      ID_PK,
    ]);
    const estateV = (withUnique: boolean) =>
      entity("Estate", "estates", [
        { "field.long": { name: "id" } },
        { "field.long": { name: "orgId", "@required": true } },
        ID_PK,
        { "identity.reference": { name: "fk_org", "@fields": ["orgId"], "@references": "Organisation" } },
        ...(withUnique
          ? [{ "identity.secondary": { name: "ux_estates_org_id", "@fields": ["orgId", "id"] } }]
          : []),
      ]);
    const pushV = (withEstateFk: boolean) =>
      entity("Push", "pushes", [
        { "field.long": { name: "id" } },
        { "field.long": { name: "orgId", "@required": true } },
        { "field.long": { name: "estateId", "@required": true } },
        ...(withEstateFk ? [{ "field.string": { name: "source" } }] : []),
        ID_PK,
        { "identity.reference": { name: "fk_org", "@fields": ["orgId"], "@references": "Organisation" } },
        ...(withEstateFk
          ? [{
              "identity.reference": {
                name: "fk_estate",
                "@fields": ["orgId", "estateId"],
                "@references": "Estate.orgId,id",
                "@constraintName": "pushes_org_estate_fk",
              },
            }]
          : []),
      ]);

    const expected1 = await build(rootMeta([org, estateV(false), pushV(false)]), "postgres");
    const expected2 = await build(rootMeta([org, estateV(true), pushV(true)]), "postgres");
    const d = await diff({ expected: expected2, actual: expected1, dialect: "postgres" });
    expect(d.blocked).toEqual([]);
    const { up } = emit(d.changes, { dialect: "postgres", expectedSchema: expected2 });

    const ixPos = up.indexOf('CREATE UNIQUE INDEX "ux_estates_org_id"');
    const fkPos = up.indexOf('ADD CONSTRAINT "pushes_org_estate_fk" FOREIGN KEY');
    expect(ixPos).toBeGreaterThanOrEqual(0);
    expect(fkPos).toBeGreaterThan(ixPos);
  });

  test("D1 (non-cascade rebuild, empty child gaining NOT NULL columns + composite FK): applies cleanly and enforces FK", async () => {
    const org = entity("Organisation", "organisations", [
      { "field.long": { name: "id" } },
      ID_PK,
    ]);
    const estateV = (withUnique: boolean) =>
      entity("Estate", "estates", [
        { "field.long": { name: "id" } },
        { "field.long": { name: "orgId", "@required": true } },
        ID_PK,
        { "identity.reference": { name: "fk_org", "@fields": ["orgId"], "@references": "Organisation" } },
        ...(withUnique
          ? [{ "identity.secondary": { name: "ux_estates_org_id", "@fields": ["orgId", "id"] } }]
          : []),
      ]);
    const pushV = (v2: boolean) =>
      entity("Push", "pushes", [
        { "field.long": { name: "id" } },
        ...(v2
          ? [
              { "field.long": { name: "orgId", "@required": true } },
              { "field.long": { name: "estateId", "@required": true } },
            ]
          : []),
        ID_PK,
        ...(v2
          ? [
              { "identity.reference": { name: "fk_org", "@fields": ["orgId"], "@references": "Organisation" } },
              {
                "identity.reference": {
                  name: "fk_estate",
                  "@fields": ["orgId", "estateId"],
                  "@references": "Estate.orgId,id",
                  "@constraintName": "pushes_org_estate_fk",
                },
              },
            ]
          : []),
      ]);

    await applyV1(rootMeta([org, estateV(false), pushV(false)]), "d1");
    await execEach([
      "INSERT INTO organisations (id) VALUES (1), (2)",
      "INSERT INTO estates (id, org_id) VALUES (10, 1), (20, 2)",
    ]);

    const expected2 = await build(rootMeta([org, estateV(true), pushV(true)]), "d1");
    const actual = await introspectDb();
    const d = await diff({ expected: expected2, actual, dialect: "d1" });
    expect(d.blocked).toEqual([]);
    const em = emit(d.changes, {
      dialect: "d1",
      expectedSchema: expected2,
      actualSchema: actual,
      ...(actual.meta ? { actualMeta: actual.meta } : {}),
    });

    // Parent unique index must precede child rebuild even when child is empty.
    const ixPos = em.up.indexOf('CREATE UNIQUE INDEX "ux_estates_org_id"');
    const rebuildPos = em.up.indexOf('CREATE TABLE "__new_pushes"');
    expect(ixPos).toBeGreaterThanOrEqual(0);
    expect(rebuildPos).toBeGreaterThan(ixPos);

    const res = await applyD1ImplicitTxn(em.up);
    expect(res).toEqual({ ok: true });
    expect(await insertIsRejected("INSERT INTO pushes (id, org_id, estate_id) VALUES (101, 1, 10)")).toBe(false);
    expect(await insertIsRejected("INSERT INTO pushes (id, org_id, estate_id) VALUES (102, 1, 20)")).toBe(true);
    expect(await reDiff(expected2, "d1")).toEqual([]);
  });

  test("D1 (cascade rebuild + brand-new parent table with unique index): parent created and indexed before cascade", async () => {
    const org = entity("Organisation", "organisations", [
      { "field.long": { name: "id" } },
      ID_PK,
    ]);
    const estate = entity("Estate", "estates", [
      { "field.long": { name: "id" } },
      { "field.long": { name: "orgId", "@required": true } },
      ID_PK,
      { "identity.secondary": { name: "ux_estates_org_id", "@fields": ["orgId", "id"] } },
      { "identity.reference": { name: "fk_org", "@fields": ["orgId"], "@references": "Organisation" } },
    ]);
    const pushV = (v2: boolean) =>
      entity("Push", "pushes", [
        { "field.long": { name: "id" } },
        { "field.long": { name: "orgId", "@required": true } },
        ...(v2 ? [{ "field.long": { name: "estateId" } }] : []),
        ID_PK,
        { "identity.reference": { name: "fk_org", "@fields": ["orgId"], "@references": "Organisation" } },
        ...(v2
          ? [{
              "identity.reference": {
                name: "fk_estate",
                "@fields": ["orgId", "estateId"],
                "@references": "Estate.orgId,id",
                "@constraintName": "pushes_org_estate_fk",
              },
            }]
          : []),
      ]);
    const pushItem = entity("PushItem", "push_items", [
      { "field.long": { name: "id" } },
      { "field.long": { name: "pushId", "@required": true } },
      ID_PK,
      { "identity.reference": { name: "fk_push", "@fields": ["pushId"], "@references": "Push" } },
    ]);

    await applyV1(rootMeta([org, pushV(false), pushItem]), "d1");
    await execEach([
      "INSERT INTO organisations (id) VALUES (1), (2)",
      "INSERT INTO pushes (id, org_id) VALUES (100, 1)",
      "INSERT INTO push_items (id, push_id) VALUES (1000, 100)",
    ]);

    const expected2 = await build(rootMeta([org, estate, pushV(true), pushItem]), "d1");
    const actual = await introspectDb();
    const d = await diff({ expected: expected2, actual, dialect: "d1" });
    expect(d.blocked).toEqual([]);
    const em = emit(d.changes, {
      dialect: "d1",
      expectedSchema: expected2,
      actualSchema: actual,
      ...(actual.meta ? { actualMeta: actual.meta } : {}),
    });

    const res = await applyD1ImplicitTxn(em.up);
    expect(res).toEqual({ ok: true });

    await execEach(["INSERT INTO estates (id, org_id) VALUES (10, 1), (20, 2)"]);
    expect(await insertIsRejected("INSERT INTO pushes (id, org_id, estate_id) VALUES (101, 1, 10)")).toBe(false);
    expect(await insertIsRejected("INSERT INTO pushes (id, org_id, estate_id) VALUES (102, 1, 20)")).toBe(true);
    expect(await reDiff(expected2, "d1")).toEqual([]);
  });

  for (const { label, dialect, holder, cascade } of [
    { label: "D1 cascade, name held by an unrelated table", dialect: "d1", holder: "Audit", cascade: true },
    { label: "D1 cascade, name held by a rebuilt child", dialect: "d1", holder: "Push", cascade: true },
    { label: "D1 rebuild, name held by the rebuilt child", dialect: "d1", holder: "Push", cascade: false },
    { label: "plain SQLite, name held by the rebuilt child", dialect: "sqlite", holder: "Push", cascade: false },
  ] as const) {
    test(`index name moved onto the parent is freed before it is created (${label})`, async () => {
      const moved = (fields: string[]) => ({ "identity.secondary": { name: "ux_moved", "@fields": fields } });
      const model = (v2: boolean) =>
        rootMeta([
          entity("Estate", "estates", [
            { "field.long": { name: "id" } },
            { "field.long": { name: "orgId", "@required": true } },
            ID_PK,
            ...(v2 ? [moved(["orgId", "id"])] : []),
          ]),
          entity("Audit", "audits", [
            { "field.long": { name: "id" } },
            ID_PK,
            ...(!v2 && holder === "Audit" ? [moved(["id"])] : []),
          ]),
          entity("Push", "pushes", [
            { "field.long": { name: "id" } },
            { "field.long": { name: "orgId", "@required": true } },
            { "field.long": { name: "estateId", "@required": true } },
            ID_PK,
            ...(!v2 && holder === "Push" ? [moved(["estateId"])] : []),
            ...(v2
              ? [{
                  "identity.reference": {
                    name: "fk_estate",
                    "@fields": ["orgId", "estateId"],
                    "@references": "Estate.orgId,id",
                  },
                }]
              : []),
          ]),
          ...(cascade
            ? [entity("PushItem", "push_items", [
                { "field.long": { name: "id" } },
                { "field.long": { name: "pushId", "@required": true } },
                ID_PK,
                { "identity.reference": { name: "fk_push", "@fields": ["pushId"], "@references": "Push" } },
              ])]
            : []),
        ]);

      await applyV1(model(false), dialect);
      await execEach([
        "INSERT INTO estates (id, org_id) VALUES (10, 1), (20, 2)",
        "INSERT INTO pushes (id, org_id, estate_id) VALUES (100, 1, 10)",
      ]);

      await applyAndRollBack(model(false), model(true), dialect, {
        estates: "id, org_id", pushes: "id, org_id, estate_id",
      });
    });
  }
});

/** How a table changes in the migration: not at all, or rebuilt before / after the index changes. */
const REBUILDS = ["no", "early", "late"] as const;
type Rebuild = (typeof REBUILDS)[number];
/** Who references whom. A referenced table's rebuild is a cascade on D1. */
const RELATIONS = ["none", "old references new", "new references old", "both referenced"] as const;
/** What happens to the name `ix_moved` that `old_holders` has and `new_holders` gets. */
const MOVES = ["move", "swap", "move, old column dropped"] as const;

describe("an index name moved between tables applies and rolls back", () => {
  const ref = (name: string, field: string, target: string) => [
    { "field.long": { name: field } },
    { "identity.reference": { name, "@fields": [field], "@references": target } },
  ];
  const index = (name: string, field: string) => ({ "identity.secondary": { name, "@fields": [field] } });

  const model = (v2: boolean, o: {
    old: Rebuild; new: Rebuild; relation: (typeof RELATIONS)[number]; move: (typeof MOVES)[number];
  }): string => {
    const holder = (name: string, table: string, rebuild: Rebuild, rest: unknown[]) =>
      entity(name, table, [
        { "field.long": { name: "id" } },
        ID_PK,
        { "field.string": { name: "label" } },
        { "field.enum": { name: "kind", "@values": v2 && rebuild === "late" ? ["A", "B", "C"] : ["A", "B"] } },
        // Losing only a foreign key is what rebuilds a table early.
        { "field.long": { name: "rootId" } },
        ...(rebuild === "early" && !v2
          ? [{ "identity.reference": { name: "fk_root", "@fields": ["rootId"], "@references": "Root" } }]
          : []),
        ...rest,
      ]);
    const leaf = entity("Leaf", "leaves", [
      { "field.long": { name: "id" } },
      ID_PK,
      ...ref("fk_old", "oldId", "OldHolder"),
      ...ref("fk_new", "newId", "NewHolder"),
    ]);
    const dropsColumn = o.move === "move, old column dropped";
    return rootMeta([
      entity("Root", "roots", [{ "field.long": { name: "id" } }, ID_PK]),
      holder("OldHolder", "old_holders", o.old, [
        ...(v2 && dropsColumn ? [] : [{ "field.string": { name: "oldCode" } }]),
        ...(v2 ? [] : [index("ix_moved", "oldCode")]),
        ...(v2 && o.move === "swap" ? [index("ix_back", "label")] : []),
        ...(o.relation === "old references new" ? ref("fk_new", "newId", "NewHolder") : []),
      ]),
      holder("NewHolder", "new_holders", o.new, [
        ...(v2 ? [index("ix_moved", "label")] : []),
        ...(!v2 && o.move === "swap" ? [index("ix_back", "label")] : []),
        ...(o.relation === "new references old" ? ref("fk_old", "oldId", "OldHolder") : []),
      ]),
      ...(o.relation === "both referenced" ? [leaf] : []),
    ]);
  };

  for (const dialect of ["sqlite", "d1"] as const) {
    for (const relation of RELATIONS) {
      for (const move of MOVES) {
        for (const oldRebuild of REBUILDS) {
          for (const newRebuild of REBUILDS) {
            test(`${dialect}: ${move}; ${relation}; old holder rebuilt: ${oldRebuild}, new holder rebuilt: ${newRebuild}`, async () => {
              const o = { old: oldRebuild, new: newRebuild, relation, move };
              await applyV1(model(false, o), dialect);
              const oldRef = relation === "old references new";
              const newRef = relation === "new references old";
              const insertOld = `INSERT INTO old_holders (id, label, kind, root_id${oldRef ? ", new_id" : ""}) `
                + `VALUES (10, 'o1', 'A', 1${oldRef ? ", 20" : ""}), (11, 'o2', 'B', 1${oldRef ? ", 21" : ""})`;
              const insertNew = `INSERT INTO new_holders (id, label, kind, root_id${newRef ? ", old_id" : ""}) `
                + `VALUES (20, 'n1', 'A', 1${newRef ? ", 10" : ""}), (21, 'n2', 'B', 1${newRef ? ", 11" : ""})`;
              await execEach([
                "INSERT INTO roots (id) VALUES (1)",
                ...(oldRef ? [insertNew, insertOld] : [insertOld, insertNew]),
                ...(move === "move, old column dropped" ? [] : ["UPDATE old_holders SET old_code = 'c' || id"]),
                ...(relation === "both referenced" ? ["INSERT INTO leaves (id, old_id, new_id) VALUES (30, 10, 20)"] : []),
              ]);
              const em = await applyAndRollBack(model(false, o), model(true, o), dialect, {
                old_holders: `id, label, kind, root_id${oldRef ? ", new_id" : ""}`
                  + (move === "move, old column dropped" ? "" : ", old_code"),
                new_holders: `id, label, kind, root_id${newRef ? ", old_id" : ""}`,
                ...(relation === "both referenced" ? { leaves: "id, old_id, new_id" } : {}),
              });
              // The matrix is only worth its name if each case rebuilds what it says it does.
              expect(em.recreatedTables.has("old_holders") || oldRebuild === "no").toBe(true);
              expect(em.recreatedTables.has("new_holders") || newRebuild === "no").toBe(true);
            });
          }
        }
      }
    }

    test(`${dialect}: the old holder is dropped, and its index name goes to another table`, async () => {
      const code = { "field.string": { name: "code" } };
      const named = index("ix_moved", "code");
      const table = (name: string, physical: string, has: boolean) =>
        entity(name, physical, [{ "field.long": { name: "id" } }, ID_PK, code, ...(has ? [named] : [])]);
      const v1 = rootMeta([table("Gone", "gone", true), table("Kept", "kept", false)]);
      const v2 = rootMeta([table("Kept", "kept", true)]);
      await applyV1(v1, dialect);
      await execEach(["INSERT INTO kept (id, code) VALUES (1, 'a')"]);
      const actual = await introspectDb();
      const after = await build(v2, dialect);
      const d = await diff({ expected: after, actual, dialect, allow: { dropTable: true } });
      const em = emit(d.changes, { dialect, expectedSchema: after, actualSchema: actual });
      await run(em, dialect, "up");
      expect(await reDiff(after, dialect)).toEqual([]);
      // A dropped table is never recreated by a down; the move must still not stop it.
      await run(em, dialect, "down");
      expect((await introspectDb()).tables.map((t) => [t.name, t.indexes])).toEqual([["kept", []]]);
      expect((await queryRows("SELECT id, code FROM kept")).map((row) => ({ ...row }))).toEqual([{ id: 1, code: "a" }]);
    });

    test(`${dialect}: the old holder's columns are renamed, and a rebuilt table references them`, async () => {
      const model = (v2: boolean) =>
        rootMeta([
          entity("Estate", "estates", [
            { "field.long": { name: "id", ...(v2 ? { "@column": "estate_no" } : {}) } },
            { "field.string": { name: "code", ...(v2 ? { "@column": "estate_code" } : {}) } },
            ID_PK,
            ...(v2 ? [] : [index("ix_moved", "code")]),
          ]),
          entity("Push", "pushes", [
            { "field.long": { name: "id" } },
            { "field.string": { name: "label" } },
            { "field.enum": { name: "kind", "@values": v2 ? ["A", "B", "C"] : ["A", "B"] } },
            ID_PK,
            ...(v2 ? [index("ix_moved", "label")] : []),
            ...ref("fk_estate", "estateId", "Estate"),
          ]),
          entity("PushItem", "push_items", [{ "field.long": { name: "id" } }, ID_PK, ...ref("fk_push", "pushId", "Push")]),
        ]);
      await applyV1(model(false), dialect);
      await execEach([
        "INSERT INTO estates (id, code) VALUES (10, 'a')",
        "INSERT INTO pushes (id, label, kind, estate_id) VALUES (20, 'p', 'A', 10)",
        "INSERT INTO push_items (id, push_id) VALUES (30, 20)",
      ]);
      const em = await applyAndRollBack(
        model(false), model(true), dialect,
        { pushes: "id, label, kind, estate_id", push_items: "id, push_id" },
        [
          { kind: "column", table: "estates", from: "id", to: "estate_no" },
          { kind: "column", table: "estates", from: "code", to: "estate_code" },
        ],
      );
      expect(em.up).toContain("RENAME COLUMN");
      expect((await queryRows("SELECT id, code FROM estates")).map((row) => ({ ...row }))).toEqual([{ id: 10, code: "a" }]);
    });
  }
});

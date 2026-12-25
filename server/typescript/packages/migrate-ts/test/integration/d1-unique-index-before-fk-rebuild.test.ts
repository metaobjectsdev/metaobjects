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
 */
import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Kysely } from "kysely";
import { LibsqlDialect, libsql } from "@libsql/kysely-libsql";
import { MetaDataLoader, InMemoryStringSource } from "@metaobjectsdev/metadata";
import { buildExpectedSchema } from "../../src/expected-schema.js";
import { introspectSqlite } from "../../src/introspect/sqlite.js";
import { diff } from "../../src/diff/index.js";
import { emit } from "../../src/emit/index.js";
import { splitSqlStatements } from "../../src/sql/split-statements.js";
import type { Change, Dialect, SchemaSnapshot } from "../../src/types.js";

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

      const expected2 = await build(model(true), dialect);
      const actual = await introspectDb();
      const d = await diff({ expected: expected2, actual, dialect, allow: { dropIndex: true } });
      expect(d.blocked).toEqual([]);
      const em = emit(d.changes, {
        dialect,
        expectedSchema: expected2,
        actualSchema: actual,
        ...(actual.meta ? { actualMeta: actual.meta } : {}),
      });

      const res = dialect === "d1" ? await applyD1ImplicitTxn(em.up) : await applySqliteConnection(em.up);
      expect(res).toEqual({ ok: true });
      expect(await reDiff(expected2, dialect)).toEqual([]);
    });
  }
});

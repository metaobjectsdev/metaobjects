/**
 * Real PostgreSQL tests for single-owner view path step resolution (models A–E and
 * latest-row over a self-reference, declared and backwards).
 */
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import {
  buildExpectedSchema,
  collectUnmanagedNames,
  diff,
  emit,
  splitSqlStatements,
} from "@metaobjectsdev/migrate-ts";
import { buildProjectionViews } from "@metaobjectsdev/codegen-ts";
import { Kysely, PostgresDialect, sql } from "kysely";
import { Pool } from "pg";
import { pgPoolCloser } from "../src/pg-pool-close.ts";
import { startPostgres, type RunningPg } from "../src/postgres-container.ts";
import {
  loadModel,
  modelA,
  modelB,
  modelC,
  modelD,
  modelE,
  modelSelfRefFirst,
} from "../src/view-path-step-models.ts";

let pg: RunningPg;
let k: Kysely<Record<string, unknown>>;
let closeK: (() => Promise<void>) | undefined;

beforeAll(async () => {
  pg = await startPostgres();
  const pool = new Pool({ connectionString: pg.connectionUri, max: 1 });
  k = new Kysely<Record<string, unknown>>({ dialect: new PostgresDialect({ pool }) });
  closeK = pgPoolCloser(pool, () => k.destroy());
}, 120_000);

afterAll(async () => {
  await closeK?.();
  await pg?.stop();
}, 60_000);

async function applyModel(doc: unknown): Promise<void> {
  await sql.raw(`DROP SCHEMA public CASCADE; CREATE SCHEMA public;`).execute(k);
  const root = await loadModel(doc);
  const views = buildProjectionViews(root, { dialect: "postgres" });
  const expected = buildExpectedSchema(root, { dialect: "postgres", views });
  const result = await diff({
    expected,
    actual: { tables: [], views: [] },
    dialect: "postgres",
    unmanagedNames: collectUnmanagedNames(root),
  });
  expect(result.blocked).toEqual([]);
  for (const stmt of splitSqlStatements(emit(result.changes, { dialect: "postgres" }).up)) {
    await sql.raw(stmt).execute(k);
  }
}

describe("view path step resolution on real PostgreSQL rows", () => {
  test("Model A: count over a declared to-many self-reference counts children, not parent", async () => {
    await applyModel(modelA());
    await sql.raw(
      `INSERT INTO nodes (id, parent_id, label) VALUES (1, NULL, 'root'), (2, 1, 'leaf-a'), (3, 1, 'leaf-b')`,
    ).execute(k);
    const { rows } = await sql.raw(`SELECT id::int AS id, child_count::int AS child_count FROM v_node ORDER BY id`).execute(k);
    expect(rows).toEqual([
      { id: 1, child_count: 2 },
      { id: 2, child_count: 0 },
      { id: 3, child_count: 0 },
    ]);
  }, 60_000);

  test("Model B: count over a declared to-many when both entities reference each other counts all child notes", async () => {
    await applyModel(modelB());
    // Insert orders without pinned_note_id first to satisfy FK constraint, then pin note 10.
    await sql.raw(`INSERT INTO orders (id, pinned_note_id) VALUES (1, NULL), (2, NULL)`).execute(k);
    await sql.raw(
      `INSERT INTO notes (id, order_id, body) VALUES (10, 1, 'old'), (11, 1, 'mid'), (12, 1, 'new')`,
    ).execute(k);
    await sql.raw(`UPDATE orders SET pinned_note_id = 10 WHERE id = 1`).execute(k);
    const { rows } = await sql.raw(`SELECT id::int AS id, note_count::int AS note_count FROM v_order ORDER BY id`).execute(k);
    expect(rows).toEqual([
      { id: 1, note_count: 3 },
      { id: 2, note_count: 0 },
    ]);
  }, 60_000);

  for (const mode of ["declared", "backwards"] as const) {
    test(`Model C (${mode}): latest row with @via when both entities reference each other picks newest note, not pinned`, async () => {
      await applyModel(modelC(mode));
      await sql.raw(`INSERT INTO orders (id, pinned_note_id) VALUES (1, NULL), (2, NULL)`).execute(k);
      await sql.raw(
        `INSERT INTO notes (id, order_id, body, recorded_at) VALUES ` +
          `(10, 1, 'old', '2026-01-01T00:00:00Z'), ` +
          `(11, 1, 'new', '2026-01-02T00:00:00Z')`,
      ).execute(k);
      await sql.raw(`UPDATE orders SET pinned_note_id = 10 WHERE id = 1`).execute(k);
      const { rows } = await sql.raw(`SELECT id::int AS id, latest_note FROM v_order ORDER BY id`).execute(k);
      expect(rows).toEqual([
        { id: 1, latest_note: "new" },
        { id: 2, latest_note: null },
      ]);
    }, 60_000);

    test(`Latest row over a self-reference (${mode}) picks latest child, null for leaves`, async () => {
      await applyModel(modelSelfRefFirst(mode));
      await sql.raw(
        `INSERT INTO nodes (id, parent_id, label) VALUES (1, NULL, 'root'), (2, 1, 'first'), (3, 1, 'second')`,
      ).execute(k);
      const { rows } = await sql.raw(`SELECT id::int AS id, latest_child FROM v_node ORDER BY id`).execute(k);
      expect(rows).toEqual([
        { id: 1, latest_child: "second" },
        { id: 2, latest_child: null },
        { id: 3, latest_child: null },
      ]);
    }, 60_000);
  }

  test("Model D: two inherited backward steps with the same name from two levels keep distinct joins", async () => {
    await applyModel(modelD());
    await sql.raw(`INSERT INTO accounts (id) VALUES (1), (2)`).execute(k);
    await sql.raw(
      `INSERT INTO notes (id, account_id, vip_id) VALUES (10, 1, 1), (11, 1, NULL), (12, 2, NULL)`,
    ).execute(k);
    const { rows } = await sql.raw(
      `SELECT id::int AS id, account_note_count::int AS account_note_count, vip_note_count::int AS vip_note_count FROM v_gold ORDER BY id`,
    ).execute(k);
    expect(rows).toEqual([
      { id: 1, account_note_count: 2, vip_note_count: 1 },
      { id: 2, account_note_count: 1, vip_note_count: 0 },
    ]);
  }, 60_000);

  for (const mode of ["declared", "backwards"] as const) {
    test(`Model E (${mode}): inherited count on shared table keeps base key even when child also references extending entity`, async () => {
      await applyModel(modelE(mode));
      await sql.raw(`INSERT INTO accounts (id) VALUES (1)`).execute(k);
      await sql.raw(`INSERT INTO notes (id, account_id, vip_id) VALUES (10, 1, 1), (11, 1, NULL)`).execute(k);
      const accountRows = (await sql.raw(`SELECT id::int AS id, note_count::int AS note_count FROM v_account ORDER BY id`).execute(k)).rows;
      const vipRows = (await sql.raw(`SELECT id::int AS id, note_count::int AS note_count FROM v_vip ORDER BY id`).execute(k)).rows;
      expect(accountRows).toEqual([{ id: 1, note_count: 2 }]);
      expect(vipRows).toEqual([{ id: 1, note_count: 2 }]);
    }, 60_000);
  }
});

/**
 * Real SQLite tests for single-owner view path step resolution (models A–E and
 * latest-row over a self-reference, declared and backwards).
 */
import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import {
  buildExpectedSchema,
  collectUnmanagedNames,
  diff,
  emit,
  splitSqlStatements,
} from "@metaobjectsdev/migrate-ts";
import { buildProjectionViews } from "@metaobjectsdev/codegen-ts";
import {
  loadModel,
  modelA,
  modelB,
  modelC,
  modelD,
  modelE,
  modelSelfRefFirst,
} from "../src/view-path-step-models.ts";

async function withSqliteModel(doc: unknown, fn: (db: Database) => void): Promise<void> {
  const root = await loadModel(doc);
  const views = buildProjectionViews(root, { dialect: "sqlite" });
  const expected = buildExpectedSchema(root, { dialect: "sqlite", views });
  const result = await diff({
    expected,
    actual: { tables: [], views: [] },
    dialect: "sqlite",
    unmanagedNames: collectUnmanagedNames(root),
  });
  expect(result.blocked).toEqual([]);

  const db = new Database(":memory:");
  try {
    for (const stmt of splitSqlStatements(emit(result.changes, { dialect: "sqlite" }).up)) {
      db.run(stmt);
    }
    fn(db);
  } finally {
    db.close();
  }
}

describe("view path step resolution on real SQLite rows", () => {
  test("Model A: count over a declared to-many self-reference counts children, not parent", async () => {
    await withSqliteModel(modelA(), (db) => {
      db.run(`INSERT INTO nodes (id, parent_id, label) VALUES (1, NULL, 'root'), (2, 1, 'leaf-a'), (3, 1, 'leaf-b')`);
      const rows = db.query(`SELECT id, child_count FROM v_node ORDER BY id`).all();
      expect(rows).toEqual([
        { id: 1, child_count: 2 },
        { id: 2, child_count: 0 },
        { id: 3, child_count: 0 },
      ]);
    });
  });

  test("Model B: count over a declared to-many when both entities reference each other counts all child notes", async () => {
    await withSqliteModel(modelB(), (db) => {
      db.run(`INSERT INTO orders (id, pinned_note_id) VALUES (1, 10), (2, NULL)`);
      db.run(
        `INSERT INTO notes (id, order_id, body) VALUES (10, 1, 'old'), (11, 1, 'mid'), (12, 1, 'new')`,
      );
      const rows = db.query(`SELECT id, note_count FROM v_order ORDER BY id`).all();
      expect(rows).toEqual([
        { id: 1, note_count: 3 },
        { id: 2, note_count: 0 },
      ]);
    });
  });

  for (const mode of ["declared", "backwards"] as const) {
    test(`Model C (${mode}): latest row with @via when both entities reference each other picks newest note, not pinned`, async () => {
      await withSqliteModel(modelC(mode), (db) => {
        db.run(`INSERT INTO orders (id, pinned_note_id) VALUES (1, 10), (2, NULL)`);
        db.run(
          `INSERT INTO notes (id, order_id, body, recorded_at) VALUES ` +
            `(10, 1, 'old', '2026-01-01T00:00:00Z'), ` +
            `(11, 1, 'new', '2026-01-02T00:00:00Z')`,
        );
        const rows = db.query(`SELECT id, latest_note FROM v_order ORDER BY id`).all();
        expect(rows).toEqual([
          { id: 1, latest_note: "new" },
          { id: 2, latest_note: null },
        ]);
      });
    });

    test(`Latest row over a self-reference (${mode}) picks latest child, null for leaves`, async () => {
      await withSqliteModel(modelSelfRefFirst(mode), (db) => {
        db.run(`INSERT INTO nodes (id, parent_id, label) VALUES (1, NULL, 'root'), (2, 1, 'first'), (3, 1, 'second')`);
        const rows = db.query(`SELECT id, latest_child FROM v_node ORDER BY id`).all();
        expect(rows).toEqual([
          { id: 1, latest_child: "second" },
          { id: 2, latest_child: null },
          { id: 3, latest_child: null },
        ]);
      });
    });
  }

  test("Model D: two inherited backward steps with the same name from two levels keep distinct joins", async () => {
    await withSqliteModel(modelD(), (db) => {
      db.run(`INSERT INTO accounts (id) VALUES (1), (2)`);
      db.run(
        `INSERT INTO notes (id, account_id, vip_id) VALUES (10, 1, 1), (11, 1, NULL), (12, 2, NULL)`,
      );
      const rows = db.query(`SELECT id, account_note_count, vip_note_count FROM v_gold ORDER BY id`).all();
      expect(rows).toEqual([
        { id: 1, account_note_count: 2, vip_note_count: 1 },
        { id: 2, account_note_count: 1, vip_note_count: 0 },
      ]);
    });
  });

  for (const mode of ["declared", "backwards"] as const) {
    test(`Model E (${mode}): inherited count on shared table keeps base key even when child also references extending entity`, async () => {
      await withSqliteModel(modelE(mode), (db) => {
        db.run(`INSERT INTO accounts (id) VALUES (1)`);
        db.run(`INSERT INTO notes (id, account_id, vip_id) VALUES (10, 1, 1), (11, 1, NULL)`);
        const accountRows = db.query(`SELECT id, note_count FROM v_account ORDER BY id`).all();
        const vipRows = db.query(`SELECT id, note_count FROM v_vip ORDER BY id`).all();
        expect(accountRows).toEqual([{ id: 1, note_count: 2 }]);
        expect(vipRows).toEqual([{ id: 1, note_count: 2 }]);
      });
    });
  }
});

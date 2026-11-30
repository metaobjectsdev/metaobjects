/**
 * A `*` view over a table that gains a column. Postgres expands `*` when the view is
 * created, so the live view keeps the narrow column list until it is recreated. The
 * migration that adds the column must recreate it, or every database built from the chain
 * differs from the shadow database `verify --db` builds, and no plan clears the drift.
 */
import { test, expect, describe } from "bun:test";
import { diff } from "../../src/diff/index.js";
import { viewFingerprint } from "../../src/view-fingerprint.js";
import type { ColumnDescriptor, Dialect, SchemaSnapshot, TableDescriptor, ViewDescriptor } from "../../src/types.js";

function table(cols: ColumnDescriptor[]): TableDescriptor {
  return { name: "orders", columns: cols, indexes: [], foreignKeys: [], primaryKey: ["id"], checks: [] };
}
const ID: ColumnDescriptor = { name: "id", sqlType: { kind: "integer", bits: 64 }, nullable: false };
const STATUS: ColumnDescriptor = { name: "status", sqlType: { kind: "text" }, nullable: false };
const EXTRA: ColumnDescriptor = { name: "extra", sqlType: { kind: "text" }, nullable: true };

function view(body: string): ViewDescriptor {
  return { name: "order_view", sql: body, fingerprint: viewFingerprint(body), dependsOn: ["orders"] };
}
const snap = (t: TableDescriptor, v: ViewDescriptor): SchemaSnapshot => ({ tables: [t], views: [v] });
const kinds = (r: { changes: { kind: string }[] }) => r.changes.map((c) => c.kind);

describe("add-column recreates a `*` view over the table (Postgres)", () => {
  const dialect: Dialect = "postgres";
  const star = "SELECT o.* FROM orders o";
  const named = "SELECT o.id, o.status FROM orders o";

  test("alias.* view is dropped and recreated with the migration", async () => {
    const r = await diff(
      snap(table([ID, STATUS, EXTRA]), view(star)), snap(table([ID, STATUS]), view(star)), { dialect },
    );
    expect(kinds(r)).toEqual(expect.arrayContaining(["add-column", "drop-view", "create-view"]));
  });

  test("a view naming its columns is left alone", async () => {
    const r = await diff(
      snap(table([ID, STATUS, EXTRA]), view(named)), snap(table([ID, STATUS]), view(named)), { dialect },
    );
    expect(kinds(r)).toEqual(["add-column"]);
  });

  test("count(*) does not count as selecting every column", async () => {
    const body = "SELECT count(*) AS n FROM orders o";
    const r = await diff(
      snap(table([ID, STATUS, EXTRA]), view(body)), snap(table([ID, STATUS]), view(body)), { dialect },
    );
    expect(kinds(r)).toEqual(["add-column"]);
  });

  test("SQLite is unaffected (it expands * at query time)", async () => {
    const r = await diff(
      snap(table([ID, STATUS, EXTRA]), view(star)), snap(table([ID, STATUS]), view(star)), { dialect: "sqlite" },
    );
    expect(kinds(r)).toEqual(["add-column"]);
  });
});

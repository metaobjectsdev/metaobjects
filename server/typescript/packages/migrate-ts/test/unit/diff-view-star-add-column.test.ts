/**
 * A `*` view over a table that gains a column. Postgres expands `*` when the view is
 * created, so the live view keeps the narrow column list. The offline diff (no shadow
 * schema) leaves that view alone; `meta migrate --from-db` compares through the shadow
 * database and can plan a replace, or a drop and create. `verify --db` names the likely cause.
 */
import { test, expect, describe } from "bun:test";
import { diff } from "../../src/diff/index.js";
import { viewFingerprint } from "../../src/view-fingerprint.js";
import type { Change, ColumnDescriptor, SchemaSnapshot, TableDescriptor, ViewDescriptor } from "../../src/types.js";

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

describe("add-column leaves a `*` view over the table alone (Postgres)", () => {
  for (const body of ["SELECT o.* FROM orders o", "SELECT * FROM orders", "SELECT o.id, o.status FROM orders o"]) {
    test(`${body}: the plan is the add-column only`, async () => {
      const r = await diff(
        snap(table([ID, STATUS, EXTRA]), view(body)), snap(table([ID, STATUS]), view(body)), { dialect: "postgres" },
      );
      expect(kinds(r)).toEqual(["add-column"]);
    });
  }
});

describe("verify --db names a possible `*` expansion only where it can be the cause (Postgres shadow path)", () => {
  const T = table([ID, STATUS, EXTRA]);
  const live = (body: string): ViewDescriptor => ({ name: "order_view", sql: body, fingerprint: "stamped-earlier" });
  /** The shadow database's deparse of the declared view: Postgres expanded `*` at create. */
  const shadowOf = (body: string) => async () => ({ catalog: { tables: [T], views: [live(body)] } });
  const viewReason = (changes: Change[]) => {
    const c = changes.find((x) => x.kind === "replace-view" || x.kind === "create-view");
    return c !== undefined && "reason" in c ? c.reason : undefined;
  };

  test("a `*` body whose deparse gained a column is marked", async () => {
    const r = await diff(snap(T, view("SELECT o.* FROM orders o")), snap(T, live("SELECT o.id, o.status FROM orders o")), {
      dialect: "postgres", shadowSchema: shadowOf("SELECT o.id, o.status, o.extra FROM orders o"),
    });
    expect(viewReason(r.changes)).toMatchObject({ kind: "definition", compared: "text", starExpansion: true });
  });

  test("a `*` body that differs only after FROM is not marked", async () => {
    const r = await diff(
      snap(T, view("SELECT * FROM orders WHERE id = 2")), snap(T, live("SELECT orders.id FROM orders WHERE (id = 1)")),
      { dialect: "postgres", shadowSchema: shadowOf("SELECT orders.id FROM orders WHERE (id = 2)") },
    );
    const reason = viewReason(r.changes);
    expect(reason).toMatchObject({ kind: "definition", compared: "text" });
    expect(reason).not.toHaveProperty("starExpansion");
  });

  test("a `*` body whose select list holds EXTRACT(... FROM ...) is marked when the select list differs", async () => {
    const r = await diff(
      snap(T, view("SELECT EXTRACT(YEAR FROM o.created) AS y, o.* FROM orders o")),
      snap(T, live("SELECT EXTRACT(year FROM o.created) AS y, o.id, o.status FROM orders o")),
      { dialect: "postgres", shadowSchema: shadowOf("SELECT EXTRACT(year FROM o.created) AS y, o.id, o.status, o.extra FROM orders o") },
    );
    expect(viewReason(r.changes)).toMatchObject({ kind: "definition", compared: "text", starExpansion: true });
  });

  test("a body that multiplies, not selects `*`, is not marked", async () => {
    const body = "SELECT o.id, o.price * o.qty AS total FROM orders o";
    const r = await diff(snap(T, view(body)), snap(T, live("SELECT o.id FROM orders o")), {
      dialect: "postgres", shadowSchema: shadowOf("SELECT o.id, (o.price * o.qty) AS total FROM orders o"),
    });
    const reason = viewReason(r.changes);
    expect(reason).toMatchObject({ kind: "definition", compared: "text" });
    expect(reason).not.toHaveProperty("starExpansion");
  });

  test("SQLite never marks a text difference (it expands `*` at query time)", async () => {
    const r = await diff(snap(T, view("SELECT * FROM orders WHERE id = 2")), snap(T, live("SELECT * FROM orders WHERE id = 1")), {
      dialect: "sqlite",
    });
    const reason = viewReason(r.changes);
    expect(reason).toMatchObject({ kind: "definition", compared: "text" });
    expect(reason).not.toHaveProperty("starExpansion");
  });
});

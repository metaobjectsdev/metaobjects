/**
 * A `*` view over a table that gains a column. Postgres expands `*` when the view is
 * created, so the live view keeps the narrow column list until it is recreated. The
 * migration that adds the column must recreate it, or every database built from the chain
 * differs from the shadow database `verify --db` builds, and no plan clears the drift.
 */
import { test, expect, describe } from "bun:test";
import { diff } from "../../src/diff/index.js";
import { viewFingerprint } from "../../src/view-fingerprint.js";
import type { Change, ColumnDescriptor, Dialect, SchemaSnapshot, TableDescriptor, ViewDescriptor } from "../../src/types.js";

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

  for (const body of [
    "SELECT o.id /* o.* , */ FROM orders o",
    "SELECT o.id -- o.*,\nFROM orders o",
    "SELECT o.id, '-- not a comment' AS note, '/*' AS a, o.status FROM orders o",
  ]) {
    test(`${JSON.stringify(body)} names its columns and is left alone`, async () => {
      const r = await diff(
        snap(table([ID, STATUS, EXTRA]), view(body)), snap(table([ID, STATUS]), view(body)), { dialect },
      );
      expect(kinds(r)).toEqual(["add-column"]);
    });
  }

  test("multiplication in the select list does not count as selecting every column", async () => {
    const body = "SELECT o.id, o.price * o.qty AS total FROM orders o";
    const r = await diff(
      snap(table([ID, STATUS, EXTRA]), view(body)), snap(table([ID, STATUS]), view(body)), { dialect },
    );
    expect(kinds(r)).toEqual(["add-column"]);
  });

  for (const body of [
    'SELECT "o".* FROM orders o',
    "SELECT public.orders.* FROM public.orders",
    "SELECT DISTINCT ON (o.id) * FROM orders o",
    "SELECT o.id, * FROM orders o",
    "SELECT DISTINCT ON (lower(o.email)) o.* FROM orders o",
    "SELECT DISTINCT ON (lower(trim(o.email))) o.* FROM orders o",
    "SELECT\n  -- every column\n  o.* FROM orders o",
    "SELECT /* all */ * FROM orders",
    "SELECT o.* -- all\nFROM orders o",
    "SELECT o.* /* all */ FROM orders o",
  ]) {
    test(`${body} is dropped and recreated with the migration`, async () => {
      const r = await diff(
        snap(table([ID, STATUS, EXTRA]), view(body)), snap(table([ID, STATUS]), view(body)), { dialect },
      );
      expect(kinds(r)).toEqual(expect.arrayContaining(["add-column", "drop-view", "create-view"]));
    });
  }

  test("SQLite is unaffected (it expands * at query time)", async () => {
    const r = await diff(
      snap(table([ID, STATUS, EXTRA]), view(star)), snap(table([ID, STATUS]), view(star)), { dialect: "sqlite" },
    );
    expect(kinds(r)).toEqual(["add-column"]);
  });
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

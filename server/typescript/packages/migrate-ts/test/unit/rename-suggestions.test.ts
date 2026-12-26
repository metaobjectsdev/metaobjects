import { test, expect, describe } from "bun:test";
import { suggestColumnRenames, suggestTableRenames } from "../../src/diff/rename-suggestions.js";
import { BlockedChangesError } from "../../src/errors.js";
import { emit } from "../../src/emit/index.js";
import type { Change, ColumnDescriptor, TableDescriptor } from "../../src/types.js";

// A column the model renamed (title → summary) that the rename heuristic did not pair
// (the names are too far apart) reaches the author as a blocked drop plus an add in the
// same table. `--allow drop-column` "fixes" that by deleting the column's data; the
// declared rename keeps it. Every hint on that shape must say so, rename FIRST.

const text: ColumnDescriptor["sqlType"] = { kind: "text" };
const col = (name: string, over: Partial<ColumnDescriptor> = {}): ColumnDescriptor =>
  ({ name, sqlType: text, nullable: false, ...over });
const drop = (table: string, column: string, restore?: ColumnDescriptor, schema?: string): Change => ({
  kind: "drop-column", table, column,
  ...(schema !== undefined ? { schema } : {}),
  ...(restore !== undefined ? { restore } : {}),
  status: { state: "blocked", blockedReason: "destructive: drop-column not allowed" },
});
const add = (table: string, column: ColumnDescriptor, schema?: string): Change => ({
  kind: "add-column", table, column,
  ...(schema !== undefined ? { schema } : {}),
  status: { state: "allowed" },
});

describe("suggestColumnRenames", () => {
  test("pairs a drop with an add in the same table", () => {
    expect(suggestColumnRenames([drop("issues", "title", col("title")), add("issues", col("summary"))]))
      .toEqual([{ table: "issues", from: "title", to: "summary" }]);
  });

  test("does not pair across tables or schemas", () => {
    expect(suggestColumnRenames([drop("issues", "title", col("title")), add("comments", col("summary"))])).toEqual([]);
    expect(suggestColumnRenames([
      drop("issues", "title", col("title"), "a"), add("issues", col("summary"), "b"),
    ])).toEqual([]);
  });

  test("prefers the add whose shape matches, and carries the schema", () => {
    const got = suggestColumnRenames([
      drop("issues", "title", col("title"), "app"),
      add("issues", col("count", { sqlType: { kind: "integer", bits: 32 } }), "app"),
      add("issues", col("summary"), "app"),
    ]);
    expect(got).toEqual([{ table: "issues", schema: "app", from: "title", to: "summary" }]);
  });

  test("names the shape change when the only candidate differs in shape", () => {
    const got = suggestColumnRenames([drop("issues", "title", col("title")), add("issues", col("summary", { nullable: true }))]);
    expect(got).toHaveLength(1);
    expect(got[0]!.shapeChange).toContain("nullability");
  });

  test("never pairs one add with two drops", () => {
    const got = suggestColumnRenames([
      drop("issues", "title", col("title")), drop("issues", "body", col("body")), add("issues", col("summary")),
    ]);
    expect(got).toEqual([{ table: "issues", from: "title", to: "summary" }]);
  });
});

describe("BlockedChangesError on a pairable drop+add", () => {
  test("recommends the declared rename first and calls allow.dropColumn data-losing", () => {
    const changes = [drop("issues", "title", col("title")), add("issues", col("summary"))];
    const err = new BlockedChangesError(changes.filter((c) => c.status.state === "blocked"), changes);
    const hint = err.enableHints[0]!;
    expect(hint).toContain(`{ kind: "column", table: "issues", from: "title", to: "summary" }`);
    expect(hint.indexOf("renames")).toBeLessThan(hint.indexOf("allow.dropColumn"));
    expect(hint).toMatch(/allow\.dropColumn.*(delete|DELETE)/);
  });

  test("emit() passes the full change list so the hint can pair", () => {
    const changes = [drop("issues", "title", col("title")), add("issues", col("summary"))];
    try {
      emit(changes, { dialect: "postgres" });
      throw new Error("expected emit to throw");
    } catch (e) {
      expect((e as BlockedChangesError).enableHints[0]).toContain("renames");
    }
  });

  test("an unpaired drop keeps the plain allow hint", () => {
    const blocked = [drop("users", "email")];
    expect(new BlockedChangesError(blocked, blocked).enableHints)
      .toEqual(["drop-column on users.email: pass allow.dropColumn"]);
  });
});

const tbl = (name: string, columns: ColumnDescriptor[], schema?: string): TableDescriptor => ({
  name,
  ...(schema !== undefined ? { schema } : {}),
  columns,
  indexes: [],
  foreignKeys: [],
  primaryKey: ["id"],
  checks: [],
});
const dropTable = (table: string, restore?: TableDescriptor, schema?: string): Change => ({
  kind: "drop-table", table,
  ...(schema !== undefined ? { schema } : {}),
  ...(restore !== undefined ? { restore } : {}),
  status: { state: "blocked", blockedReason: "destructive: drop-table not allowed" },
});
const createTable = (table: TableDescriptor, schema?: string): Change => ({
  kind: "create-table", table,
  ...(schema !== undefined ? { schema } : {}),
  status: { state: "allowed" },
});

describe("suggestTableRenames", () => {
  test("pairs a drop-table with a create-table and pairs renamed columns under the NEW table name", () => {
    const oldT = tbl("customers", [col("id"), col("email")]);
    const newT = tbl("clients", [col("id"), col("contact_email")]);
    expect(suggestTableRenames([createTable(newT), dropTable("customers", oldT)])).toEqual([{
      from: "customers",
      to: "clients",
      columnRenames: [{ table: "clients", from: "email", to: "contact_email" }],
    }]);
  });

  test("does not pair across schemas and carries non-default schema", () => {
    const oldT = tbl("customers", [col("id"), col("email")], "crm");
    const newT = tbl("clients", [col("id"), col("contact_email")], "crm");
    const otherSchema = tbl("other", [col("id"), col("email")], "billing");
    expect(suggestTableRenames([createTable(otherSchema, "billing"), dropTable("customers", oldT, "crm")])).toEqual([]);
    expect(suggestTableRenames([createTable(newT, "crm"), dropTable("customers", oldT, "crm")])).toEqual([{
      schema: "crm",
      from: "customers",
      to: "clients",
      columnRenames: [{ table: "clients", schema: "crm", from: "email", to: "contact_email" }],
    }]);
  });

  test("prefers the create-table with the highest exact column overlap and never pairs one create with two drops", () => {
    const oldA = tbl("customers", [col("id"), col("email"), col("full_name")]);
    const oldB = tbl("orders", [col("id"), col("total")]);
    const newUnrelated = tbl("logs", [col("id"), col("payload")]);
    const newClients = tbl("clients", [col("id"), col("contact_email"), col("full_name")]);
    const got = suggestTableRenames([
      createTable(newUnrelated),
      createTable(newClients),
      dropTable("customers", oldA),
      dropTable("orders", oldB),
    ]);
    expect(got).toEqual([
      {
        from: "customers",
        to: "clients",
        columnRenames: [{ table: "clients", from: "email", to: "contact_email" }],
      },
      {
        from: "orders",
        to: "logs",
        columnRenames: [{ table: "logs", from: "total", to: "payload" }],
      },
    ]);
  });

  test("marks shapeChange on a paired column whose nullability or type also changed", () => {
    const oldT = tbl("customers", [col("id"), col("email", { nullable: true })]);
    const newT = tbl("clients", [col("id"), col("contact_email", { nullable: false })]);
    const got = suggestTableRenames([createTable(newT), dropTable("customers", oldT)]);
    expect(got).toHaveLength(1);
    expect(got[0]!.columnRenames[0]!.shapeChange).toContain("nullability");
  });
});

describe("BlockedChangesError on a pairable drop-table + create-table", () => {
  test("recommends both table and column renames first, ahead of allow.dropTable", () => {
    const oldT = tbl("customers", [col("id"), col("email")]);
    const newT = tbl("clients", [col("id"), col("contact_email")]);
    const changes = [createTable(newT), dropTable("customers", oldT)];
    const err = new BlockedChangesError(changes.filter((c) => c.status.state === "blocked"), changes);
    const hint = err.enableHints[0]!;
    expect(hint).toContain(`{ kind: "table", from: "customers", to: "clients" }`);
    expect(hint).toContain(`{ kind: "column", table: "clients", from: "email", to: "contact_email" }`);
    expect(hint.indexOf("renames")).toBeLessThan(hint.indexOf("allow.dropTable"));
    expect(hint).toMatch(/allow\.dropTable.*(delete|DELETE)/);
  });

  test("an unpaired drop-table keeps the plain allow hint", () => {
    const blocked = [dropTable("legacy")];
    expect(new BlockedChangesError(blocked, blocked).enableHints)
      .toEqual(["drop-table on legacy: pass allow.dropTable"]);
  });
});

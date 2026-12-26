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

  test("names the shape change when the only candidate differs in default", () => {
    const got = suggestColumnRenames([
      drop("issues", "title", col("title")),
      add("issues", col("summary", { default: { kind: "literal", value: "none" } })),
    ]);
    expect(got).toHaveLength(1);
    expect(got[0]!.shapeChange).toBe("default");
  });

  test("does not pair columns that differ in nullability", () => {
    expect(suggestColumnRenames([drop("issues", "title", col("title")), add("issues", col("summary", { nullable: true }))]))
      .toEqual([]);
  });

  test("never pairs one add with two drops", () => {
    expect(suggestColumnRenames([
      drop("issues", "title", col("title")), drop("issues", "body", col("body")), add("issues", col("summary")),
    ])).toEqual([]);
  });
});

describe("BlockedChangesError on a pairable drop+add", () => {
  test("recommends the declared rename first and calls allow.dropColumn data-losing", () => {
    const changes = [drop("issues", "title", col("title")), add("issues", col("summary"))];
    const err = new BlockedChangesError(changes.filter((c) => c.status.state === "blocked"), changes);
    const hint = err.enableHints[0]!;
    expect(hint).toContain("if issues.title became issues.summary");
    expect(hint).not.toContain("keep its data");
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
  test("pairs a drop-table with a create-table when >50% of non-PK columns match and pairs renamed columns under the NEW table name", () => {
    const oldT = tbl("customers", [col("id"), col("email"), col("full_name"), col("phone")]);
    const newT = tbl("clients", [col("id"), col("contact_email"), col("full_name"), col("phone")]);
    expect(suggestTableRenames([createTable(newT), dropTable("customers", oldT)])).toEqual([{
      from: "customers",
      to: "clients",
      columnRenames: [{ table: "clients", from: "email", to: "contact_email" }],
    }]);
  });

  test("does not pair unrelated tables sharing only a primary key (audit_log -> invoices)", () => {
    const oldT = tbl("audit_log", [col("id"), col("message")]);
    const newT = tbl("invoices", [col("id"), col("total")]);
    expect(suggestTableRenames([createTable(newT), dropTable("audit_log", oldT)])).toEqual([]);
  });

  test("does not pair tables when at most half of non-PK columns match", () => {
    const oldT = tbl("customers", [col("id"), col("email"), col("full_name")]);
    const newT = tbl("clients", [col("id"), col("contact_email"), col("full_name")]);
    expect(suggestTableRenames([createTable(newT), dropTable("customers", oldT)])).toEqual([]);
  });

  test("does not pair across schemas and carries non-default schema", () => {
    const oldT = tbl("customers", [col("id"), col("email"), col("full_name"), col("phone")], "crm");
    const newT = tbl("clients", [col("id"), col("contact_email"), col("full_name"), col("phone")], "crm");
    const otherSchema = tbl("other", [col("id"), col("email"), col("full_name"), col("phone")], "billing");
    expect(suggestTableRenames([createTable(otherSchema, "billing"), dropTable("customers", oldT, "crm")])).toEqual([]);
    expect(suggestTableRenames([createTable(newT, "crm"), dropTable("customers", oldT, "crm")])).toEqual([{
      schema: "crm",
      from: "customers",
      to: "clients",
      columnRenames: [{ table: "clients", schema: "crm", from: "email", to: "contact_email" }],
    }]);
  });

  test("pairs only the single best match in both directions", () => {
    const oldA = tbl("customers", [col("id"), col("email"), col("full_name"), col("phone")]);
    const oldB = tbl("orders", [col("id"), col("total")]);
    const newUnrelated = tbl("logs", [col("id"), col("payload")]);
    const newClients = tbl("clients", [col("id"), col("contact_email"), col("full_name"), col("phone")]);
    const got = suggestTableRenames([
      createTable(newUnrelated),
      createTable(newClients),
      dropTable("customers", oldA),
      dropTable("orders", oldB),
    ]);
    expect(got).toEqual([{
      from: "customers",
      to: "clients",
      columnRenames: [{ table: "clients", from: "email", to: "contact_email" }],
    }]);
  });

  test("leaves a paired column whose nullability changed for the author to choose", () => {
    const oldT = tbl("customers", [col("id"), col("email", { nullable: true }), col("full_name"), col("phone")]);
    const newT = tbl("clients", [col("id"), col("contact_email", { nullable: false }), col("full_name"), col("phone")]);
    const got = suggestTableRenames([createTable(newT), dropTable("customers", oldT)]);
    expect(got).toEqual([{
      from: "customers",
      to: "clients",
      columnRenames: [],
      unpairedColumns: { dropped: ["email"], added: [{ name: "contact_email" }] },
    }]);
  });
});

describe("BlockedChangesError prints no guessed pair", () => {
  const hints = (changes: Change[]): string =>
    new BlockedChangesError(changes.filter((c) => c.status.state === "blocked"), changes).enableHints.join("\n");

  test("unrelated audit_log(id, message) to invoices(id, total) prints no rename command", () => {
    const oldT = tbl("audit_log", [col("id"), col("message")]);
    const newT = tbl("invoices", [col("id"), col("total")]);
    const text = hints([createTable(newT), dropTable("audit_log", oldT)]);
    expect(text).not.toContain(`from: "audit_log"`);
    expect(text).not.toContain(`to: "invoices"`);
    expect(text).toContain("Dropped tables: audit_log. Added tables: invoices.");
    expect(text).toContain("you must choose");
    expect(text).toContain(`from: "<old>", to: "<new>"`);
  });

  test("two dropped and two added columns of mixed nullability (fax, website)", () => {
    const oldT = tbl("customers", [col("id"), col("a"), col("b"), col("c"), col("email"), col("fax", { nullable: true })]);
    const newT = tbl("clients", [col("id"), col("a"), col("b"), col("c"), col("website", { nullable: true }), col("contact_email")]);
    const text = hints([createTable(newT), dropTable("customers", oldT)]);
    expect(text).toContain("if customers became clients");
    expect(text).toContain(`{ kind: "table", from: "customers", to: "clients" }`);
    expect(text).not.toContain(`from: "fax", to: "website"`);
    expect(text).not.toContain(`from: "email", to: "contact_email"`);
    expect(text).toContain("Dropped columns: email, fax. Added columns: website, contact_email.");
    expect(text).toContain("you must choose");
    expect(text).toContain(". Pass allow.dropTable");
  });

  test("swapped order of first_nm and last_nm", () => {
    const text = hints([
      drop("people", "first_nm", col("first_nm")), drop("people", "last_nm", col("last_nm")),
      add("people", col("last_name")), add("people", col("first_name")),
    ]);
    expect(text).not.toMatch(/from: "(first|last)_nm"/);
    expect(text).toContain("Dropped columns: first_nm, last_nm. Added columns: last_name, first_name.");
  });

  test("an unrelated audit_log listed before customers does not claim clients", () => {
    const customers = tbl("customers", [col("id"), col("email")]);
    const auditLog = tbl("audit_log", [col("id"), col("message")]);
    const clients = tbl("clients", [col("id"), col("email")]);
    const text = hints([createTable(clients), dropTable("audit_log", auditLog), dropTable("customers", customers)]);
    const tied = hints([createTable(auditLog), createTable(clients), dropTable("customers", customers)]);
    expect(tied).toContain(`{ kind: "table", from: "customers", to: "clients" }`);
    expect(tied).not.toContain(`to: "audit_log"`);
    expect(text).not.toContain(`from: "audit_log", to: "clients"`);
  });
});

describe("BlockedChangesError on a pairable drop-table + create-table", () => {
  test("recommends both table and column renames first, ahead of allow.dropTable", () => {
    const oldT = tbl("customers", [col("id"), col("email"), col("full_name"), col("phone")]);
    const newT = tbl("clients", [col("id"), col("contact_email"), col("full_name"), col("phone")]);
    const changes = [createTable(newT), dropTable("customers", oldT)];
    const err = new BlockedChangesError(changes.filter((c) => c.status.state === "blocked"), changes);
    const hint = err.enableHints[0]!;
    expect(hint).toContain("if customers became clients and email became contact_email");
    expect(hint).not.toContain("keep its data");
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

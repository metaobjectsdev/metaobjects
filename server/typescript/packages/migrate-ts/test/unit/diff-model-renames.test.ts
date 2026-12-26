/**
 * What `@renamedFrom` does to a plan where rows are not the question: the refusals, the views,
 * the notes, the flags beside it, and the objects a run does not govern. The renames that keep
 * rows are proven on real databases in `test/integration/renamed-from-keeps-rows.test.ts`.
 */
import { describe, expect, test } from "bun:test";
import { InMemoryStringSource, MetaDataLoader, isMetaObject, isMetaSource, isReadOnlySource, type MetaRoot } from "@metaobjectsdev/metadata";
import { diff, type DiffArgs } from "../../src/diff/index.js";
import { isModelRenameError } from "../../src/errors.js";
import { buildExpectedSchema, buildExpectedSchemaWithProvenance } from "../../src/expected-schema.js";
import { scopedDiffInputs, scopeExpectedSchema } from "../../src/scope.js";
import { collectUnmanagedNames } from "../../src/unmanaged.js";
import { renamedFromUses } from "../../src/drift/renamed-from-use.js";
import { serializeExpectedSchema } from "../../src/snapshot/serialize.js";
import type { Change, DiffResult, SchemaSnapshot } from "../../src/types.js";

type Node = Record<string, unknown>;
const node = (type: string, body: Node): Node => ({ [type]: body });
const str = (name: string, more: Node = {}): Node => node("field.string", { name, ...more });
const was = (names: Record<string, string>): Node => ({ "@renamedFrom": names });
const pk = [node("field.long", { name: "id" }), node("identity.primary", { name: "pk", "@fields": ["id"] })];
const entity = (name: string, children: Node[], more: Node = {}, source: Node = {}): Node =>
  node("object.entity", { name, ...more, children: [node("source.rdb", source), ...pk, ...children] });

async function load(children: Node[], pkg = "acme"): Promise<MetaRoot> {
  const loaded = await new MetaDataLoader().load(
    [new InMemoryStringSource(JSON.stringify({ "metadata.root": { package: pkg, children } }))]);
  expect(loaded.errors.map((e) => e.message)).toEqual([]);
  return loaded.root;
}
/** The views of the read-only projections. Their SQL comes from codegen, which this package does not use. */
const viewsOf = (root: MetaRoot) => root.children().filter(isMetaObject).flatMap((o) =>
  o.children().filter(isMetaSource).filter(isReadOnlySource).map((src) => ({
    name: src.physicalName, fqn: o.resolutionKey(), sql: "SELECT id, email FROM customers", dependsOn: ["customers"],
  })));
const schemaOf = (root: MetaRoot): SchemaSnapshot =>
  buildExpectedSchema(root, { dialect: "postgres", views: viewsOf(root) });
/** A database read back: no origins, no old names. */
function live(s: SchemaSnapshot): SchemaSnapshot {
  return JSON.parse(JSON.stringify(s, (k, v: unknown) => (k === "origin" || k === "oldNames" ? undefined : v))) as SchemaSnapshot;
}
/** What the plan would write without another permission. */
const allowed = (r: DiffResult): Change[] => r.changes.filter((c) => c.status.state === "allowed");
const plan = async (before: Node[], after: Node[], more: Partial<DiffArgs> = {}) =>
  diff({ expected: schemaOf(await load(after)), actual: live(schemaOf(await load(before))), dialect: "postgres", ...more });
const refusal = async (p: Promise<unknown>): Promise<string> => {
  const err = await p.then(() => undefined, (e: unknown) => e);
  expect(isModelRenameError(err)).toBe(true);
  return (err as Error).message;
};

describe("a rename this database cannot settle is refused", () => {
  test("two of the listed old names are in the database", async () => {
    const message = await refusal(plan(
      [entity("Customer", [str("email"), str("mail")])],
      [entity("Customer", [str("contactEmail", was({ name: "acme::Customer.email, acme::Customer.mail" }))])],
    ));
    expect(message).toContain("public.customers.email and public.customers.mail");
    expect(message).toContain("acme::Customer.contactEmail");
  });

  test("the old and the new column are both there: the old one is an ordinary drop, and asks", async () => {
    const r = await plan(
      [entity("Customer", [str("email"), str("contactEmail")])],
      [entity("Customer", [str("contactEmail", was({ name: "acme::Customer.email" }))])],
    );
    expect(allowed(r)).toEqual([]);
    expect(r.blocked.map((c) => c.kind)).toEqual(["drop-column"]);
  });

  test("a new permission is still asked for after the rename", async () => {
    const r = await plan(
      [entity("Customer", [str("email")])],
      [entity("Customer", [str("contactEmail", { "@required": true, ...was({ name: "acme::Customer.email" }) })])],
    );
    expect(allowed(r).map((c) => c.kind)).toEqual(["rename-column"]);
    expect(r.blocked.map((c) => c.kind)).toEqual(["change-column-nullable"]);
  });
});

describe("an entry that has nothing to do", () => {
  test("a new database: everything is created and nothing is said", async () => {
    const after = await load([entity("Customer", [str("contactEmail", was({ name: "acme::Customer.email" }))])]);
    const r = await diff({ expected: schemaOf(after), actual: { tables: [], views: [] }, dialect: "postgres" });
    expect(allowed(r).map((c) => c.kind)).toEqual(["create-table"]);
    expect(r.advisories ?? []).toEqual([]);
  });

  test("none of the old names is there: the column is added with a note, another drop is still refused", async () => {
    const r = await plan(
      [entity("Customer", [str("phone")])],
      [entity("Customer", [str("contactEmail", was({ name: "acme::Customer.email" }))])],
    );
    expect(allowed(r).map((c) => c.kind)).toEqual(["add-column"]);
    expect(r.blocked.map((c) => c.kind)).toEqual(["drop-column"]);
    expect(r.advisories).toEqual([{
      kind: "old-name-not-found", item: "acme::Customer.contactEmail",
      oldNames: ["acme::Customer.email"], added: "public.customers.contact_email",
    }]);
  });

  test("already applied: no change", async () => {
    const after = [entity("Customer", [str("contactEmail", was({ name: "acme::Customer.email" }))])];
    expect((await plan(after, after)).changes).toEqual([]);
  });
});

describe("beside the flags", () => {
  const before = [entity("Customer", [str("email"), str("phone")])];
  const after = [entity("Customer", [str("contactEmail", was({ name: "acme::Customer.email" }))])];
  test("a flag that says the same is not applied twice", async () => {
    const r = await plan([entity("Customer", [str("email")])], after,
      { renames: [{ kind: "column", table: "customers", from: "email", to: "contact_email" }] });
    expect(allowed(r).map((c) => c.kind)).toEqual(["rename-column"]);
  });
  test("a flag that names another old column wins", async () => {
    const r = await plan(before, after,
      { renames: [{ kind: "column", table: "customers", from: "phone", to: "contact_email" }] });
    expect(allowed(r)).toMatchObject([{ kind: "rename-column", from: "phone", to: "contact_email" }]);
    expect(r.blocked).toMatchObject([{ kind: "drop-column", column: "email" }]);
  });
});

describe("views", () => {
  const base = entity("Customer", [str("email")]);
  const summary = (name: string, more: Node = {}): Node => node("object.projection", {
    name, ...more, children: [
      node("source.rdb", { "@kind": "view", "@view": name === "CustomerCard" ? "v_card" : "v_client" }),
      node("field.long", { name: "id", extends: "Customer.id" }),
      str("email", { extends: "Customer.email" }),
      node("identity.primary", { name: "pk", extends: "Customer.pk" }),
    ],
  });
  test("a renamed view replaces the old one without a drop permission", async () => {
    const after = summary("ClientCard") as { "object.projection": { children: Record<string, Node>[] } };
    Object.assign(after["object.projection"].children[0]!["source.rdb"]!, was({ view: "public.v_card" }));
    const r = await plan([base, summary("CustomerCard")], [base, after]);
    expect(r.blocked).toEqual([]);
    expect(allowed(r).map((c) => c.kind).sort()).toEqual(["create-view", "drop-view"]);
  });
  test("with no line, the old view still asks for the permission", async () => {
    const r = await plan([base, summary("CustomerCard")], [base, summary("ClientCard")]);
    expect(r.blocked.map((c) => c.kind)).toEqual(["drop-view"]);
  });
});

describe("an object this run does not govern", () => {
  test("a renamed @unmanaged table is left alone under its old name", async () => {
    const root = await load([
      entity("Client", [str("email")], was({ name: "acme::Customer" }), { "@unmanaged": true }),
      entity("Order", []),
    ]);
    expect(collectUnmanagedNames(root)).toEqual(["public.clients", "public.customers"]);
    const actual = live(schemaOf(await load([entity("Customer", [str("email")]), entity("Order", [])])));
    const r = await diff({ expected: schemaOf(root), unmanagedNames: collectUnmanagedNames(root), actual, dialect: "postgres" });
    expect([...r.changes, ...r.blocked]).toEqual([]);
  });

  test("a renamed table outside migrate.scope is left alone, by its line and by its recorded origin", async () => {
    const actual = schemaOf(await load([entity("Customer", [str("email")], {}, { "@table": "people" }), entity("Order", [])]));
    const inScope = (fqn: string): boolean => fqn === "acme::Order";
    for (const [source, prior] of [
      [{ "@table": "contacts", ...was({ table: "public.people" }) }, live(actual)],
      [{ "@table": "contacts" }, actual],
    ] as const) {
      const root = await load([entity("Customer", [str("email")], {}, source), entity("Order", [])]);
      const scoped = scopeExpectedSchema(buildExpectedSchemaWithProvenance(root, { dialect: "postgres" }), inScope, { prior });
      const r = await diff({ ...scopedDiffInputs(scoped, collectUnmanagedNames(root)), actual: prior, dialect: "postgres" });
      expect([...r.changes, ...r.blocked]).toEqual([]);
    }
  });
});

describe("a permission that names one drop", () => {
  const before = [entity("Customer", [str("email"), str("fax")]), entity("Old", [])];
  const after = [entity("Customer", [])];
  const blocked = async (allow: NonNullable<DiffArgs["allow"]>): Promise<string[]> => (await plan(before, after, { allow })).blocked
    .map((c): string => (c.kind === "drop-column" ? c.column : c.kind === "drop-table" ? c.table : c.kind)).sort();

  test("permits that column or that table and nothing else", async () => {
    expect(await blocked({})).toEqual(["email", "fax", "olds"]);
    expect(await blocked({ dropColumnNames: ["public.customers.fax"] })).toEqual(["email", "olds"]);
    expect(await blocked({ dropTableNames: ["public.olds"] })).toEqual(["email", "fax"]);
    expect(await blocked({ dropColumnNames: ["crm.customers.fax"] })).toEqual(["email", "fax", "olds"]);
  });
});

describe("what a database still needs", () => {
  const after = [entity("Client", [str("contactEmail", was({ name: "acme::Client.email, acme::Client.mail" }))],
    was({ name: "acme::Customer" }))];
  const uses = async (before: Node[]) => {
    const expected = schemaOf(await load(after));
    const actual = live(schemaOf(await load(before)));
    const { changes } = await diff({ expected, actual, dialect: "postgres" });
    return renamedFromUses(expected, actual, changes).map((u) => [u.item, u.key, u.oldName, u.needed]);
  };

  test("a renamed table and column are needed until they are applied", async () => {
    const rows = (needed: boolean) => [
      ["acme::Client", "name", "acme::Customer", needed],
      ["acme::Client.contactEmail", "name", "acme::Client.email", needed],
      ["acme::Client.contactEmail", "name", "acme::Client.mail", needed],
    ];
    expect(await uses([entity("Customer", [str("email")])])).toEqual(rows(true));
    expect(await uses([entity("Client", [str("contactEmail")])])).toEqual(rows(false));
  });

  test("the published schema lists the former names of a table and a column", async () => {
    const doc = JSON.parse(serializeExpectedSchema(schemaOf(await load(after))));
    const [table] = doc.snapshot.tables;
    expect(table.formerNames).toEqual(["public.customers"]);
    expect(table.columns.find((c: { name: string }) => c.name === "contact_email").formerNames)
      .toEqual(["public.clients.email", "public.clients.mail"]);
  });
});

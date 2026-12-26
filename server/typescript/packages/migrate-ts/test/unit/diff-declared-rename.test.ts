/**
 * A declared rename (`meta migrate --rename-column` / `--rename-table`) resolves a drop+add
 * pair as a rename no matter how different the names are.
 *
 * Refusals follow one four-form shape (REPLACE, CHOOSE, CLAIMED, TWO-STEP): a typed name is
 * replaced only on the NEW side and only when the model gives it one meaning, a flag is
 * printed only when it passes the diff's own test, and every other refusal lists the drops
 * and adds of one table (or the run's dropped and added tables) without pairing them.
 */
import { test, expect, describe } from "bun:test";
import { MetaDataLoader, InMemoryStringSource } from "@metaobjectsdev/metadata";
import { buildExpectedSchemaWithProvenance } from "../../src/expected-schema.js";
import { diff, type DiffArgs } from "../../src/diff/index.js";
import { DeclaredRenameError } from "../../src/errors.js";
import type { SchemaSnapshot, AmbiguousChange, DeclaredRename, TableDescriptor } from "../../src/types.js";

type Col = { name: string; type?: "text" | "integer"; nullable?: boolean; default?: string };

function table(name: string, cols: Col[]): TableDescriptor {
  return {
    name,
    columns: [
      { name: "id", sqlType: { kind: "integer", bits: 64 }, nullable: false },
      ...cols.map((c) => ({
        name: c.name,
        sqlType: c.type === "integer" ? { kind: "integer" as const, bits: 64 as const } : { kind: "text" as const },
        nullable: c.nullable ?? true,
        ...(c.default !== undefined ? { default: { kind: "literal" as const, value: c.default } } : {}),
      })),
    ],
    indexes: [],
    foreignKeys: [],
    primaryKey: ["id"],
    checks: [],
  };
}

const snap = (...tables: TableDescriptor[]): SchemaSnapshot => ({ tables, views: [] });

type FieldSpec = { name: string; column?: string; required?: boolean };
type EntitySpec = {
  entity: string;
  table: string;
  schema?: string;
  fields: FieldSpec[];
  attrs?: Record<string, unknown>;
  ext?: string;
  noSource?: boolean;
};

async function buildEntities(entities: EntitySpec[], dialect: "sqlite" | "postgres" = "postgres") {
  const json = JSON.stringify({
    "metadata.root": {
      package: "acme::crm",
      children: entities.map((e) => ({
        "object.entity": {
          name: e.entity,
          ...(e.ext !== undefined ? { extends: e.ext } : {}),
          ...(e.attrs ?? {}),
          children: [
            ...(e.noSource ? [] : [{ "source.rdb": { name: "src", "@table": e.table, ...(e.schema ? { "@schema": e.schema } : {}) } }]),
            ...(e.ext !== undefined ? [] : [{ "field.int": { name: "id" } }]),
            ...e.fields.map((f) => ({
              "field.string": {
                name: f.name,
                ...(f.column !== undefined ? { "@column": f.column } : {}),
                ...(f.required ? { "@required": true } : {}),
              },
            })),
            ...(e.ext !== undefined ? [] : [{ "identity.primary": { name: "pk", "@fields": ["id"] } }]),
          ],
        },
      })),
    },
  });
  const loaded = await new MetaDataLoader().load([new InMemoryStringSource(json)]);
  expect(loaded.errors).toEqual([]);
  return buildExpectedSchemaWithProvenance(loaded.root, { dialect });
}

const E = (entity: string, tbl: string, ...fields: (string | FieldSpec)[]): EntitySpec =>
  ({ entity, table: tbl, fields: fields.map((f) => (typeof f === "string" ? { name: f } : f)) });
const colFlag = (tbl: string, from: string, to: string, schema?: string): DeclaredRename =>
  ({ kind: "column", table: tbl, from, to, ...(schema ? { schema } : {}) });
const tblFlag = (from: string, to: string, schema?: string): DeclaredRename =>
  ({ kind: "table", from, to, ...(schema ? { schema } : {}) });
const scopeOnly = (s: SchemaSnapshot, ...names: string[]): SchemaSnapshot =>
  ({ ...s, tables: s.tables.filter((t) => names.includes(t.name)) });

function parsePrintedFlag(flag: string): DeclaredRename {
  const parts = flag.trim().split(/\s+/);
  expect(parts).toHaveLength(2);
  const [kindFlag, spec] = parts as [string, string];
  const eq = spec.indexOf("=");
  const lhs = spec.slice(0, eq);
  const to = spec.slice(eq + 1);
  if (kindFlag === "--rename-table") {
    const segs = lhs.split(".");
    return segs.length === 2
      ? { kind: "table", schema: segs[0]!, from: segs[1]!, to }
      : { kind: "table", from: lhs, to };
  }
  expect(kindFlag).toBe("--rename-column");
  const segs = lhs.split(".");
  return segs.length === 3
    ? { kind: "column", schema: segs[0]!, table: segs[1]!, from: segs[2]!, to }
    : { kind: "column", table: segs[0]!, from: segs[1]!, to };
}

describe("declared column and table renames (happy paths and shape refusals)", () => {
  test("pairs column names the heuristic never offers, without asking", async () => {
    const calls: AmbiguousChange[] = [];
    const r = await diff({
      expected: snap(table("shipment", [{ name: "origin_port" }])),
      actual: snap(table("shipment", [{ name: "origin_city" }])),
      renames: [{ kind: "column", table: "shipment", from: "origin_city", to: "origin_port" }],
      onAmbiguous: async (q) => { calls.push(q); return "abort"; },
    });
    expect(calls).toHaveLength(0);
    expect(r.changes).toEqual([
      { kind: "rename-column", table: "shipment", from: "origin_city", to: "origin_port", status: { state: "allowed" } },
    ]);
    expect(r.blocked).toHaveLength(0);
  });

  test("other ambiguous pairs on the same table still go to the heuristic", async () => {
    const calls: AmbiguousChange[] = [];
    const r = await diff({
      expected: snap(table("shipment", [{ name: "origin_port" }, { name: "first_name" }])),
      actual: snap(table("shipment", [{ name: "origin_city" }, { name: "firstname" }])),
      renames: [{ kind: "column", table: "shipment", from: "origin_city", to: "origin_port" }],
      onAmbiguous: async (q) => { calls.push(q); return "rename"; },
    });
    expect(calls.map((c) => c.kind)).toEqual(["possible-column-rename"]);
    expect(r.changes.filter((c) => c.kind === "rename-column")).toHaveLength(2);
  });

  test("a declared column on a table renamed in the same run uses the NEW table name", async () => {
    const r = await diff({
      expected: snap(table("shipment_leg", [{ name: "origin_port" }])),
      actual: snap(table("leg", [{ name: "origin_city" }])),
      renames: [
        { kind: "table", from: "leg", to: "shipment_leg" },
        { kind: "column", table: "shipment_leg", from: "origin_city", to: "origin_port" },
      ],
    });
    expect(r.changes.map((c) => c.kind)).toEqual(["rename-table", "rename-column"]);
  });

  test("pairs tables whose columns overlap too little for the heuristic", async () => {
    const calls: AmbiguousChange[] = [];
    const r = await diff({
      expected: snap(table("port_call", [{ name: "arrival" }, { name: "berth" }, { name: "cargo" }])),
      actual: snap(table("stop", [{ name: "sequence_no" }, { name: "remarks" }])),
      allow: { dropColumn: true },
      renames: [{ kind: "table", from: "stop", to: "port_call" }],
      onAmbiguous: async (q) => { calls.push(q); return "abort"; },
    });
    expect(calls).toHaveLength(0);
    expect(r.changes[0]).toMatchObject({ kind: "rename-table", from: "stop", to: "port_call" });
    expect(r.changes.some((c) => c.kind === "drop-table" || c.kind === "create-table")).toBe(false);
  });

  test("refuses column renames that also change type, nullability, default, or identity (TWO-STEP)", async () => {
    await expect(diff({
      expected: snap(table("shipment", [{ name: "origin_port", type: "integer" }])),
      actual: snap(table("shipment", [{ name: "origin_city", type: "text" }])),
      renames: [{ kind: "column", table: "shipment", from: "origin_city", to: "origin_port" }],
    })).rejects.toThrow(/also changes its type.*second migration/);

    await expect(diff({
      expected: snap(table("shipment", [{ name: "origin_port", nullable: false }])),
      actual: snap(table("shipment", [{ name: "origin_city", nullable: true }])),
      renames: [{ kind: "column", table: "shipment", from: "origin_city", to: "origin_port" }],
    })).rejects.toThrow(/also changes its nullability.*second migration/);

    await expect(diff({
      expected: snap(table("shipment", [{ name: "origin_port", default: "'x'" }])),
      actual: snap(table("shipment", [{ name: "origin_city" }])),
      renames: [{ kind: "column", table: "shipment", from: "origin_city", to: "origin_port" }],
    })).rejects.toThrow(/also changes its default.*second migration/);

    const idTable = (col: string, identity?: "increment"): TableDescriptor => ({
      ...table("shipment", []),
      columns: [
        { name: "id", sqlType: { kind: "integer", bits: 64 }, nullable: false },
        { name: col, sqlType: { kind: "integer", bits: 64 }, nullable: false, ...(identity ? { identity } : {}) },
      ],
    });
    await expect(diff({
      expected: snap(idTable("seq_no", "increment")),
      actual: snap(idTable("sequence")),
      renames: [{ kind: "column", table: "shipment", from: "sequence", to: "seq_no" }],
    })).rejects.toThrow(/also changes its identity \(none → increment\).*second migration/);
  });
});

// ---------------------------------------------------------------------------
// Table-driven suite over all 26 refusal rows of the design + the open case
// (typed name that is both a real column and another column's field name).
// Row 26 feeds every printed replacement flag back in and expects acceptance.
// ---------------------------------------------------------------------------

interface RefusalCase {
  id: number;
  title: string;
  before: EntitySpec[];
  after: EntitySpec[];
  renames: DeclaredRename[];
  /** Index in `renames` that fails and is replaced when feeding `suggestedFlag` back in. */
  replaceIndex?: number;
  scope?: string[];
  dialect?: "sqlite" | "postgres";
  expectedFlag?: string;
  contains: string[];
  notContains?: string[];
}

const tphPets = (dogCol: string, catCol: string): EntitySpec[] => [
  { entity: "Pet", table: "pets", fields: [{ name: "kind" }], attrs: { "@discriminator": "kind" } },
  { entity: "Dog", table: "pets", ext: "Pet", noSource: true, attrs: { "@discriminatorValue": "Dog" }, fields: [{ name: "note", column: dogCol }] },
  { entity: "Cat", table: "pets", ext: "Pet", noSource: true, attrs: { "@discriminatorValue": "Cat" }, fields: [{ name: "note", column: catCol }] },
];

const REFUSAL_CASES: RefusalCase[] = [
  {
    id: 1,
    title: "new field name passed to --rename-column (REPLACE)",
    before: [E("Customer", "customers", "email")],
    after: [E("Customer", "customers", "contactEmail")],
    renames: [colFlag("customers", "email", "contactEmail")],
    expectedFlag: "--rename-column customers.email=contact_email",
    contains: [
      "--rename-column customers.email=contactEmail was not applied.",
      `--rename-column takes database names. "contactEmail" is the field acme::crm::Customer.contactEmail, which is column contact_email of table public.customers.`,
      "Replace that flag with:\n\n    --rename-column customers.email=contact_email",
    ],
    notContains: ["not in the metadata", "already applied"],
  },
  {
    id: 2,
    title: "object name + new field name passed to --rename-column (REPLACE)",
    before: [E("Customer", "customers", "email")],
    after: [E("Customer", "customers", "contactEmail")],
    renames: [colFlag("Customer", "email", "contactEmail")],
    expectedFlag: "--rename-column customers.email=contact_email",
    contains: [
      `--rename-column takes database names. "Customer" is the object acme::crm::Customer, which is table public.customers.`,
      `--rename-column takes database names. "contactEmail" is the field acme::crm::Customer.contactEmail, which is column contact_email of table public.customers.`,
      "Replace that flag with:\n\n    --rename-column customers.email=contact_email",
    ],
  },
  {
    id: 3,
    title: "non-default Postgres schema preserved in replacement flag (REPLACE)",
    before: [{ entity: "Customer", table: "customers", schema: "crm", fields: [{ name: "email" }] }],
    after: [{ entity: "Customer", table: "customers", schema: "crm", fields: [{ name: "contactEmail" }] }],
    renames: [colFlag("customers", "email", "contactEmail", "crm")],
    expectedFlag: "--rename-column crm.customers.email=contact_email",
    contains: [
      `which is column contact_email of table crm.customers.`,
      "Replace that flag with:\n\n    --rename-column crm.customers.email=contact_email",
    ],
  },
  {
    id: 4,
    title: "field name resolves to a pair whose nullability also changed (TWO-STEP, no command)",
    before: [E("Customer", "customers", { name: "email", required: true })],
    after: [E("Customer", "customers", "contactEmail")],
    renames: [colFlag("customers", "email", "contactEmail")],
    contains: [
      "customers.email → contact_email also changes its nullability (NOT NULL → NULL).",
      "One migration cannot rename a column and change its shape: rename first with the old shape still declared, then change the shape in a second migration.",
    ],
    notContains: ["Replace that flag with"],
  },
  {
    id: 5,
    title: "old field name gone from metadata (CHOOSE columns)",
    before: [E("Customer", "customers", "firstName")],
    after: [E("Customer", "customers", "givenName")],
    renames: [colFlag("customers", "firstName", "givenName")],
    contains: [
      `--rename-column takes database names. "givenName" is the field acme::crm::Customer.givenName, which is column given_name of table public.customers.`,
      `"firstName" is not a column this run drops from table public.customers.`,
      "Columns this run drops on table public.customers: first_name",
      "Columns this run adds on table public.customers: given_name (field acme::crm::Customer.givenName)",
      "re-run with --rename-column customers.<dropped>=<added>. Otherwise remove this flag.",
    ],
  },
  {
    id: 6,
    title: "object name passed to --rename-table (REPLACE)",
    before: [E("Customer", "customers", "email")],
    after: [E("Client", "clients", "email")],
    renames: [tblFlag("customers", "Client")],
    expectedFlag: "--rename-table customers=clients",
    contains: [
      `--rename-table takes database table names. "Client" is the object acme::crm::Client, which is table public.clients.`,
      "Replace that flag with:\n\n    --rename-table customers=clients",
    ],
  },
  {
    id: 7,
    title: "object name passed to --rename-table when a column also changed prints table flag only (REPLACE)",
    before: [E("Customer", "customers", "email", "fullName", "phone")],
    after: [E("Client", "clients", "contactEmail", "fullName", "phone")],
    renames: [tblFlag("customers", "Client")],
    expectedFlag: "--rename-table customers=clients",
    contains: ["Replace that flag with:\n\n    --rename-table customers=clients"],
    notContains: ["--rename-column", "became"],
  },
  {
    id: 8,
    title: "old object name passed to --rename-table (CHOOSE tables)",
    before: [E("Customer", "customers")],
    after: [E("Client", "clients")],
    renames: [tblFlag("Customer", "Client")],
    contains: [
      `--rename-table takes database table names. "Client" is the object acme::crm::Client, which is table public.clients.`,
      `"Customer" is not a table this run drops.`,
      "Tables this run drops: customers",
      "Tables this run adds: clients (object acme::crm::Client)",
      "re-run with --rename-table <dropped>=<added>. Otherwise remove this flag.",
    ],
  },
  {
    id: 9,
    title: "--rename-table with unchanged table on the old side (CHOOSE tables)",
    before: [E("Customer", "customers"), E("Archive", "archive")],
    after: [E("Client", "clients"), E("Archive", "archive")],
    renames: [tblFlag("archive", "Client")],
    contains: [
      `"archive" is not a table this run drops.`,
      "Tables this run drops: customers",
      "Tables this run adds: clients (object acme::crm::Client)",
    ],
  },
  {
    id: 10,
    title: "column flag on newly created table without --rename-table (CHOOSE tables, two-run guidance)",
    before: [E("Customer", "customers", "email", "fullName", "phone")],
    after: [E("Client", "clients", "contactEmail", "fullName", "phone")],
    renames: [colFlag("clients", "email", "contactEmail")],
    contains: [
      `"clients" is a table this run creates, so it has no column to rename yet.`,
      "Tables this run drops: customers",
      "Tables this run adds: clients (object acme::crm::Client)",
      "re-run with --rename-table <dropped>=<added> placed before this flag, and write this flag with the added table's name. Otherwise remove this flag.",
    ],
    notContains: ["Replace that flag with"],
  },
  {
    id: 11,
    title: "column flag on dropped table without --rename-table when <new> already exists (CHOOSE tables, no command)",
    before: [E("Customer", "customers", "a", "b", "c", "email")],
    after: [E("Client", "clients", "a", "b", "c", "contactEmail")],
    renames: [colFlag("customers", "email", "a")],
    contains: [
      `"customers" is a table this run drops.`,
      "Tables this run drops: customers",
      "Tables this run adds: clients (object acme::crm::Client)",
      "re-run with --rename-table <dropped>=<added> placed before this flag",
    ],
    notContains: ["Replace that flag with", "--rename-column clients.email=a"],
  },
  {
    id: 12,
    title: "old table name in --rename-column alongside --rename-table (REPLACE one flag)",
    before: [E("Customer", "customers", "email", "fullName")],
    after: [E("Client", "clients", "contactEmail", "fullName")],
    renames: [tblFlag("customers", "clients"), colFlag("customers", "email", "contact_email")],
    replaceIndex: 1,
    expectedFlag: "--rename-column clients.email=contact_email",
    contains: [
      "A --rename-table flag of this command renames table public.customers to public.clients. --rename-column takes the table's new name.",
      "Replace that flag with:\n\n    --rename-column clients.email=contact_email",
    ],
    notContains: ["--rename-table customers=clients --rename-column"],
  },
  {
    id: 13,
    title: "two flags where second has new field name (REPLACE one flag)",
    before: [E("Customer", "customers", "email", "fullName")],
    after: [E("Client", "clients", "contactEmail", "fullName")],
    renames: [tblFlag("customers", "clients"), colFlag("clients", "email", "contactEmail")],
    replaceIndex: 1,
    expectedFlag: "--rename-column clients.email=contact_email",
    contains: [
      `--rename-column takes database names. "contactEmail" is the field acme::crm::Client.contactEmail, which is column contact_email of table public.clients.`,
      "Replace that flag with:\n\n    --rename-column clients.email=contact_email",
    ],
  },
  {
    id: 14,
    title: "column flag on table excluded by migrate.scope (CHOOSE with leaves-it-out note)",
    before: [E("Customer", "customers", "email"), E("Invoice", "invoices", "total")],
    after: [E("Customer", "customers", "email"), E("Invoice", "invoices", "amount")],
    scope: ["customers"],
    renames: [colFlag("invoices", "total", "amount")],
    contains: [
      `"invoices" is not a table this run compares. The model declares it (object acme::crm::Invoice), but this run leaves it out (migrate.scope, a dependency's table, or @unmanaged), so no rename flag of this run can reach it.`,
      "Tables where this run drops or adds columns: none",
      "Remove this flag.",
    ],
    notContains: ["not in the metadata"],
  },
  {
    id: 15,
    title: "table flag on table excluded by migrate.scope (CHOOSE tables with leaves-it-out note)",
    before: [E("Customer", "customers", "email"), E("Invoice", "invoices", "total")],
    after: [E("Customer", "customers", "email"), E("Invoice", "invoices", "total")],
    scope: ["customers"],
    renames: [tblFlag("invoices", "bills")],
    contains: [
      `"invoices" is not a table this run drops. The model declares it (object acme::crm::Invoice), but this run leaves it out (migrate.scope, a dependency's table, or @unmanaged), so no rename flag of this run can reach it.`,
      "Tables this run drops: none",
      "Tables this run adds: none",
      "Remove this flag.",
    ],
  },
  {
    id: 16,
    title: "TPH sibling subtypes with same field name on different columns (CHOOSE, not replaced)",
    before: tphPets("dog_remark", "cat_remark"),
    after: tphPets("dog_note", "cat_note"),
    renames: [colFlag("pets", "dog_remark", "note")],
    contains: [
      `"note" is not a column this run adds to table public.pets.`,
      "Columns this run drops on table public.pets: dog_remark, cat_remark",
      "dog_note (field acme::crm::Dog.note)",
      "cat_note (field acme::crm::Cat.note)",
    ],
    notContains: ["Replace that flag with", `is the field acme::crm::Dog.note`],
  },
  {
    id: 17,
    title: "mistyped table name with drop on orders and add on invoices lists table names only (CHOOSE)",
    before: [E("Order", "orders", "x"), E("Invoice", "invoices")],
    after: [E("Order", "orders"), E("Invoice", "invoices", "y")],
    renames: [colFlag("ordres", "x", "y")],
    contains: [
      `"ordres" is not a table this run compares.`,
      "Tables where this run drops or adds columns: orders, invoices",
      "If you meant one of the tables listed, re-run this flag with that table's name. Otherwise remove this flag.",
    ],
    notContains: ["orders.x", "invoices.y"],
  },
  {
    id: 18,
    title: "unknown table when nothing is changing anywhere (CHOOSE, remove flag)",
    before: [E("Customer", "customers", "email")],
    after: [E("Customer", "customers", "email")],
    renames: [colFlag("nope", "a", "b")],
    contains: [
      `"nope" is not a table this run compares.`,
      "Tables where this run drops or adds columns: none",
      "Tables this run drops: none",
      "Tables this run adds: none",
      "Remove this flag.",
    ],
  },
  {
    id: 19,
    title: "near-miss spelling typo is NOT corrected by closeness (CHOOSE columns)",
    before: [E("Customer", "customers", "email")],
    after: [E("Customer", "customers", "contactEmail")],
    renames: [colFlag("customers", "emial", "contact_email")],
    contains: [
      `"emial" is not a column this run drops from table public.customers.`,
      "Columns this run drops on table public.customers: email",
      "Columns this run adds on table public.customers: contact_email (field acme::crm::Customer.contactEmail)",
    ],
    notContains: ["Replace that flag with"],
  },
  {
    id: 20,
    title: "multiple drops and adds (fax, first_nm, last_nm / website, last_name, first_name) lists all six, no pairs",
    before: [E("Customer", "customers", "fax", "first_nm", "last_nm")],
    after: [E("Customer", "customers", "website", "last_name", "first_name")],
    renames: [colFlag("customers", "fax", "webSite")],
    contains: [
      `"webSite" is not a column this run adds to table public.customers.`,
      "Columns this run drops on table public.customers: fax, first_nm, last_nm",
      "Columns this run adds on table public.customers: website (field acme::crm::Customer.website), last_name (field acme::crm::Customer.last_name), first_name (field acme::crm::Customer.first_name)",
    ],
    notContains: ["Replace that flag with"],
  },
  {
    id: 21,
    title: "unrelated audit_log dropped and invoices created; object name in --rename-column prints no command",
    before: [E("AuditLog", "audit_log", "message")],
    after: [E("Invoice", "invoices", "total")],
    renames: [colFlag("Invoice", "message", "total")],
    contains: [
      `--rename-column takes database names. "Invoice" is the object acme::crm::Invoice, which is table public.invoices.`,
      `"invoices" is a table this run creates, so it has no column to rename yet.`,
      "Tables this run drops: audit_log",
      "Tables this run adds: invoices (object acme::crm::Invoice)",
    ],
    notContains: ["Replace that flag with", "--rename-table audit_log=invoices", "--rename-column invoices.message=total"],
  },
  {
    id: 22,
    title: "column rename already done (CHOOSE with none and Remove this flag)",
    before: [E("Customer", "customers", "contactEmail")],
    after: [E("Customer", "customers", "contactEmail")],
    renames: [colFlag("customers", "email", "contact_email")],
    contains: [
      `"email" is not a column this run drops from table public.customers.`,
      `"contact_email" is not a column this run adds to table public.customers.`,
      "Columns this run drops on table public.customers: none",
      "Columns this run adds on table public.customers: none",
      "A rename needs one dropped and one added column, so there is nothing to rename here. Remove this flag.",
    ],
  },
  {
    id: 23,
    title: "old column still kept while new column added (CHOOSE drops none, Remove this flag)",
    before: [E("Customer", "customers", "email")],
    after: [E("Customer", "customers", "email", "contactEmail")],
    renames: [colFlag("customers", "email", "contact_email")],
    contains: [
      `"email" is not a column this run drops from table public.customers.`,
      "Columns this run drops on table public.customers: none",
      "Columns this run adds on table public.customers: contact_email (field acme::crm::Customer.contactEmail)",
      "A rename needs one dropped and one added column, so there is nothing to rename here. Remove this flag.",
    ],
  },
  {
    id: 24,
    title: "second column flag reuses target already claimed by earlier flag (CLAIMED)",
    before: [E("T", "t", "a", "b")],
    after: [E("T", "t", "c")],
    renames: [colFlag("t", "a", "c"), colFlag("t", "b", "c")],
    contains: [
      "--rename-column t.b=c was not applied.",
      "An earlier rename flag in this command already uses column t.c. A column can be renamed once. Remove this flag.",
    ],
    notContains: ["not in the metadata"],
  },
  {
    id: 25,
    title: "second table flag reuses target already claimed by earlier flag (CLAIMED)",
    before: [E("A", "a"), E("B", "b")],
    after: [E("Z", "z")],
    renames: [tblFlag("a", "z"), tblFlag("b", "z")],
    contains: [
      "--rename-table b=z was not applied.",
      "An earlier rename flag in this command already uses table public.z. A table can be renamed once. Remove this flag.",
    ],
    notContains: ["not in the metadata"],
  },
  {
    id: 25.5,
    title: "table rename already done (CHOOSE with none and Remove this flag)",
    before: [E("Client", "clients", "email")],
    after: [E("Client", "clients", "email")],
    renames: [tblFlag("customers", "clients")],
    contains: [
      `"customers" is not a table this run drops.`,
      `"clients" is not a table this run creates.`,
      "Tables this run drops: none",
      "Tables this run adds: none",
      "A rename needs one dropped and one added table, so there is nothing to rename here. Remove this flag.",
    ],
  },
  {
    id: 25.7,
    title: "model name of a field resolves to a column already claimed (CLAIMED)",
    before: [E("T", "t", "a", "b")],
    after: [E("T", "t", { name: "newValue", column: "c" })],
    renames: [colFlag("t", "a", "c"), colFlag("t", "b", "newValue")],
    contains: [
      "--rename-column t.b=newValue was not applied.",
      "An earlier rename flag in this command already uses column t.c. A column can be renamed once. Remove this flag.",
    ],
    notContains: ["Columns this run drops"],
  },
  {
    id: 25.8,
    title: "model name of an object resolves to a table already claimed (CLAIMED)",
    before: [E("A", "a"), E("B", "b")],
    after: [E("Order", "orders")],
    renames: [tblFlag("a", "orders"), tblFlag("b", "Order")],
    contains: [
      "--rename-table b=Order was not applied.",
      "An earlier rename flag in this command already uses table public.orders. A table can be renamed once. Remove this flag.",
    ],
    notContains: ["Tables this run drops"],
  },
  {
    id: 27,
    title: "typed name that is both a real column and another column's field name stays as typed",
    before: [E("Customer", "customers", "email", { name: "legacyNote", column: "note" })],
    after: [E("Customer", "customers", { name: "legacyNote", column: "note" }, { name: "note", column: "note_text" })],
    renames: [colFlag("customers", "email", "note")],
    contains: [
      "--rename-column customers.email=note was not applied.",
      `"note" is not a column this run adds to table public.customers.`,
      "Columns this run drops on table public.customers: email",
      "Columns this run adds on table public.customers: note_text (field acme::crm::Customer.note)",
      "re-run with --rename-column customers.<dropped>=<added>. Otherwise remove this flag.",
    ],
    notContains: ["Replace that flag with", `is the field acme::crm::Customer.note`],
  },
];

async function buildCaseDiffArgs(c: RefusalCase): Promise<DiffArgs> {
  const dialect = c.dialect ?? "postgres";
  const before = await buildEntities(c.before, dialect);
  const after = await buildEntities(c.after, dialect);
  return {
    expected: c.scope ? scopeOnly(after.snapshot, ...c.scope) : after.snapshot,
    actual: c.scope ? scopeOnly(before.snapshot, ...c.scope) : before.snapshot,
    dialect,
    provenance: after.provenance,
    columnProvenance: after.columnProvenance,
    renames: c.renames,
  };
}

describe("declared-rename refusals — four-form table (rows 1–27)", () => {
  for (const c of REFUSAL_CASES) {
    test(`row ${c.id}: ${c.title}`, async () => {
      const args = await buildCaseDiffArgs(c);
      let caught: unknown;
      try {
        await diff(args);
      } catch (e) {
        caught = e;
      }
      expect(caught).toBeInstanceOf(DeclaredRenameError);
      const err = caught as DeclaredRenameError;
      expect(err.suggestedFlag).toBe(c.expectedFlag);
      for (const part of c.contains) expect(err.message).toContain(part);
      for (const absent of c.notContains ?? []) expect(err.message).not.toContain(absent);
    });
  }

  test("row 26: every REPLACE row's printed flag is accepted when fed back into diff()", async () => {
    const replaceCases = REFUSAL_CASES.filter((c) => c.expectedFlag !== undefined);
    expect(replaceCases.length).toBe(7);

    for (const c of replaceCases) {
      const args = await buildCaseDiffArgs(c);
      let caught: unknown;
      try {
        await diff(args);
      } catch (e) {
        caught = e;
      }
      const err = caught as DeclaredRenameError;
      expect(err.suggestedFlag).toBe(c.expectedFlag);
      const nextRenames = [...c.renames];
      nextRenames[c.replaceIndex ?? 0] = parsePrintedFlag(err.suggestedFlag!);
      const res = await diff({ ...args, renames: nextRenames });
      const expectedKind = nextRenames[c.replaceIndex ?? 0]!.kind === "table" ? "rename-table" : "rename-column";
      expect(res.changes.some((ch) => ch.kind === expectedKind)).toBe(true);
    }
  });
});

describe("ambiguous rename provenance and no-guess choices (heuristic surface)", () => {
  const SHARED = [..."abcdefghijklmnop"].map((name) => ({ name }));

  async function ambiguousCalls(args: DiffArgs): Promise<AmbiguousChange[]> {
    const calls: AmbiguousChange[] = [];
    await diff({ ...args, onAmbiguous: async (q) => { calls.push(q); return "drop+add"; }, allow: { dropTable: true, dropColumn: true } });
    return calls;
  }

  test("ambiguous column and table renames carry model provenance and paired column renames", async () => {
    const before = await buildEntities([E("Customer", "customers", "email")], "sqlite");
    const after = await buildEntities([E("Customer", "customers", "emails")], "sqlite");
    const colCalls: AmbiguousChange[] = [];
    await expect(diff({
      expected: after.snapshot, actual: before.snapshot,
      provenance: after.provenance, columnProvenance: after.columnProvenance,
      onAmbiguous: async (q) => { colCalls.push(q); return "abort"; },
    })).rejects.toThrow(/acme::crm::Customer\.emails/);
    expect(colCalls).toHaveLength(1);
    expect(colCalls[0]).toMatchObject({
      kind: "possible-column-rename",
      table: "customers",
      from: { name: "email" },
      to: { name: "emails" },
      modelName: "acme::crm::Customer.emails",
    });

    const tblBefore = await buildEntities([E("Customer", "customers", ...SHARED.slice(0, 8), "email")], "sqlite");
    const tblAfter = await buildEntities([E("Client", "clients", ...SHARED.slice(0, 8), "contactEmail")], "sqlite");
    const tblCalls: AmbiguousChange[] = [];
    await expect(diff({
      expected: tblAfter.snapshot, actual: tblBefore.snapshot,
      provenance: tblAfter.provenance, columnProvenance: tblAfter.columnProvenance,
      onAmbiguous: async (q) => { tblCalls.push(q); return "abort"; },
    })).rejects.toThrow(/acme::crm::Client/);
    expect(tblCalls).toHaveLength(1);
    expect(tblCalls[0]).toMatchObject({
      kind: "possible-table-rename",
      from: { name: "customers" },
      to: { name: "clients" },
      modelName: "acme::crm::Client",
      columnRenames: [{ from: "email", to: "contact_email", modelName: "acme::crm::Client.contactEmail" }],
    });
  });

  test("fax/website and swapped first_nm/last_nm ambiguous questions pair no columns", async () => {
    for (const example of [
      {
        before: [{ name: "email", required: true }, { name: "fax" }],
        after: [{ name: "website" }, { name: "contactEmail", required: true }],
        dropped: ["email", "fax"],
        added: ["website", "contact_email"],
      },
      {
        before: [{ name: "first_nm" }, { name: "last_nm" }],
        after: [{ name: "last_name" }, { name: "first_name" }],
        dropped: ["first_nm", "last_nm"],
        added: ["last_name", "first_name"],
      },
    ]) {
      const before = await buildEntities([E("Customer", "customers", ...SHARED, ...example.before)], "sqlite");
      const after = await buildEntities([E("Client", "clients", ...SHARED, ...example.after)], "sqlite");
      const q = (await ambiguousCalls({
        expected: after.snapshot, actual: before.snapshot,
        provenance: after.provenance, columnProvenance: after.columnProvenance,
      })).find((c) => c.kind === "possible-table-rename");
      expect(q).toBeDefined();
      if (q?.kind !== "possible-table-rename") return;
      expect(q.columnRenames).toBeUndefined();
      expect(q.unpairedColumns?.dropped).toEqual(example.dropped);
      expect(q.unpairedColumns?.added.map((a) => a.name)).toEqual(example.added);
    }

    const calls = await ambiguousCalls({
      expected: snap(table("people", [{ name: "last_name" }, { name: "first_name" }])),
      actual: snap(table("people", [{ name: "first_nm" }, { name: "last_nm" }])),
    });
    expect(calls.length).toBeGreaterThan(0);
    for (const q of calls) {
      expect(q.choices).toEqual({
        dropped: ["first_nm", "last_nm"],
        added: [{ name: "last_name" }, { name: "first_name" }],
      });
    }
  });
});

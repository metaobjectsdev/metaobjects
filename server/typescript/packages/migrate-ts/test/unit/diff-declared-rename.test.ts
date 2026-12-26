/**
 * A declared rename (`meta migrate --rename-column` / `--rename-table`) resolves a drop+add
 * pair as a rename no matter how different the names are.
 *
 * The heuristic pairs a column only within a small edit distance, so `origin_city` →
 * `origin_port` (4 edits) was never even offered as a rename: the migration dropped the
 * column and added an empty one, losing every value. An adopter estate hit exactly that and
 * had to hand-edit the emitted SQL. The author knows it is a rename; this is how they say so.
 */
import { test, expect, describe } from "bun:test";
import { MetaDataLoader, InMemoryStringSource } from "@metaobjectsdev/metadata";
import { buildExpectedSchemaWithProvenance } from "../../src/expected-schema.js";
import { diff, type DiffArgs } from "../../src/diff/index.js";
import { DeclaredRenameError } from "../../src/errors.js";
import type { SchemaSnapshot, AmbiguousChange, TableDescriptor } from "../../src/types.js";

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

describe("declared column rename", () => {
  test("pairs names the heuristic never offers, without asking", async () => {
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

  test("refuses when the old column is not being dropped", async () => {
    const run = diff({
      expected: snap(table("shipment", [{ name: "origin_port" }])),
      actual: snap(table("shipment", [])),
      renames: [{ kind: "column", table: "shipment", from: "origin_city", to: "origin_port" }],
    });
    await expect(run).rejects.toBeInstanceOf(DeclaredRenameError);
    await expect(run).rejects.toThrow(/shipment\.origin_city.*not in the database/);
  });

  test("refuses when the new column is not being added", async () => {
    await expect(diff({
      expected: snap(table("shipment", [])),
      actual: snap(table("shipment", [{ name: "origin_city" }])),
      allow: { dropColumn: true },
      renames: [{ kind: "column", table: "shipment", from: "origin_city", to: "origin_port" }],
    })).rejects.toThrow(/shipment\.origin_port.*not in the metadata/);
  });

  test("refuses a rename that is already applied, naming the flag to drop", async () => {
    await expect(diff({
      expected: snap(table("shipment", [{ name: "origin_port" }])),
      actual: snap(table("shipment", [{ name: "origin_port" }])),
      renames: [{ kind: "column", table: "shipment", from: "origin_city", to: "origin_port" }],
    })).rejects.toThrow(/already/);
  });

  test("refuses a rename that also changes the column's type — ordering cannot express both", async () => {
    await expect(diff({
      expected: snap(table("shipment", [{ name: "origin_port", type: "integer" }])),
      actual: snap(table("shipment", [{ name: "origin_city", type: "text" }])),
      renames: [{ kind: "column", table: "shipment", from: "origin_city", to: "origin_port" }],
    })).rejects.toThrow(/type/);
  });

  test("refuses a rename that also changes nullability or default", async () => {
    await expect(diff({
      expected: snap(table("shipment", [{ name: "origin_port", nullable: false }])),
      actual: snap(table("shipment", [{ name: "origin_city", nullable: true }])),
      renames: [{ kind: "column", table: "shipment", from: "origin_city", to: "origin_port" }],
    })).rejects.toThrow(/nullab/);
    await expect(diff({
      expected: snap(table("shipment", [{ name: "origin_port", default: "'x'" }])),
      actual: snap(table("shipment", [{ name: "origin_city" }])),
      renames: [{ kind: "column", table: "shipment", from: "origin_city", to: "origin_port" }],
    })).rejects.toThrow(/default/);
  });
});

describe("declared table rename", () => {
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

  test("refuses when the old table is not in the database", async () => {
    await expect(diff({
      expected: snap(table("port_call", [])),
      actual: snap(),
      renames: [{ kind: "table", from: "stop", to: "port_call" }],
    })).rejects.toThrow(/stop.*not in the database/);
  });

  test("refuses when the new table is not in the metadata", async () => {
    await expect(diff({
      expected: snap(),
      actual: snap(table("stop", [])),
      allow: { dropTable: true },
      renames: [{ kind: "table", from: "stop", to: "port_call" }],
    })).rejects.toThrow(/port_call.*not in the metadata/);
  });
});

describe("declared renames — review follow-ups", () => {
  test("refuses a column rename that also changes its identity", async () => {
    const t = (col: string, identity?: "increment") => ({
      ...table("shipment", []),
      columns: [
        { name: "id", sqlType: { kind: "integer" as const, bits: 64 as const }, nullable: false },
        { name: col, sqlType: { kind: "integer" as const, bits: 64 as const }, nullable: false, ...(identity ? { identity } : {}) },
      ],
    });
    await expect(diff({
      expected: snap(t("seq_no", "increment")),
      actual: snap(t("sequence")),
      renames: [{ kind: "column", table: "shipment", from: "sequence", to: "seq_no" }],
    })).rejects.toThrow(/identity \(none → increment\)/);
  });

  test("two table declarations sharing a source cannot both claim it", async () => {
    await expect(diff({
      expected: snap(table("port_call", []), table("other", [])),
      actual: snap(table("stop", [])),
      renames: [{ kind: "table", from: "stop", to: "port_call" }, { kind: "table", from: "stop", to: "other" }],
    })).rejects.toThrow(/already claims table "stop"/);
  });

  test("two column declarations sharing a source cannot both claim it", async () => {
    await expect(diff({
      expected: snap(table("shipment", [{ name: "origin_port" }, { name: "origin_town" }])),
      actual: snap(table("shipment", [{ name: "origin_city" }])),
      renames: [
        { kind: "column", table: "shipment", from: "origin_city", to: "origin_port" },
        { kind: "column", table: "shipment", from: "origin_city", to: "origin_town" },
      ],
    })).rejects.toThrow(/already claims column "shipment\.origin_city"/);
  });
});

async function buildModel(
  spec: {
    pkg?: string;
    entity: string;
    table: string;
    schema?: string;
    fields: { name: string; column?: string; required?: boolean }[];
  },
  dialect: "sqlite" | "postgres" = "sqlite",
) {
  const json = JSON.stringify({
    "metadata.root": {
      ...(spec.pkg !== undefined ? { package: spec.pkg } : {}),
      children: [{
        "object.entity": {
          name: spec.entity,
          children: [
            { "source.rdb": { name: "src", "@table": spec.table, ...(spec.schema !== undefined ? { "@schema": spec.schema } : {}) } },
            { "field.int": { name: "id" } },
            ...spec.fields.map((f) => ({
              "field.string": {
                name: f.name,
                ...(f.column !== undefined ? { "@column": f.column } : {}),
                ...(f.required === true ? { "@required": true } : {}),
              },
            })),
            { "identity.primary": { name: "pk", "@fields": ["id"] } },
          ],
        },
      }],
    },
  });
  const loaded = await new MetaDataLoader().load([new InMemoryStringSource(json)]);
  expect(loaded.errors).toEqual([]);
  return buildExpectedSchemaWithProvenance(loaded.root, { dialect });
}

describe("declared rename diagnostics with model provenance", () => {
  test("field name passed to --rename-column names the full field, column, table, and working flag", async () => {
    const before = await buildModel({ pkg: "acme::crm", entity: "Customer", table: "customers", fields: [{ name: "email" }] });
    const after = await buildModel({ pkg: "acme::crm", entity: "Customer", table: "customers", fields: [{ name: "contactEmail" }] });

    let caught: unknown;
    try {
      await diff({
        expected: after.snapshot,
        actual: before.snapshot,
        provenance: after.provenance,
        columnProvenance: after.columnProvenance,
        renames: [{ kind: "column", table: "customers", from: "email", to: "contactEmail" }],
      });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(DeclaredRenameError);
    const err = caught as DeclaredRenameError;
    expect(err.message).toContain(`"contactEmail" is not a column`);
    expect(err.message).toContain("acme::crm::Customer.contactEmail");
    expect(err.message).toContain("column contact_email");
    expect(err.message).toContain("table public.customers");
    expect(err.message).toContain("--rename-column customers.email=contact_email");
    expect(err.message).not.toContain("not in the metadata");
    expect(err.message).not.toContain("already applied");
    expect(err.suggestedFlag).toBe("--rename-column customers.email=contact_email");
  });

  test("object name passed to --rename-column names the full object, table, and working flag without 'already applied'", async () => {
    const before = await buildModel({ pkg: "acme::crm", entity: "Customer", table: "customers", fields: [{ name: "email" }] });
    const after = await buildModel({ pkg: "acme::crm", entity: "Customer", table: "customers", fields: [{ name: "contactEmail" }] });

    let caught: unknown;
    try {
      await diff({
        expected: after.snapshot,
        actual: before.snapshot,
        provenance: after.provenance,
        columnProvenance: after.columnProvenance,
        renames: [{ kind: "column", table: "Customer", from: "email", to: "contact_email" }],
      });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(DeclaredRenameError);
    const err = caught as DeclaredRenameError;
    expect(err.message).toContain(`"Customer" is not a table`);
    expect(err.message).toContain("acme::crm::Customer");
    expect(err.message).toContain("table public.customers");
    expect(err.message).toContain("--rename-column customers.email=contact_email");
    expect(err.message).not.toContain("already applied");
    expect(err.suggestedFlag).toBe("--rename-column customers.email=contact_email");
  });

  test("both object name and field name passed to --rename-column resolves both to the working flag", async () => {
    const before = await buildModel({ pkg: "acme::crm", entity: "Customer", table: "customers", fields: [{ name: "email" }] });
    const after = await buildModel({ pkg: "acme::crm", entity: "Customer", table: "customers", fields: [{ name: "contactEmail" }] });

    let caught: unknown;
    try {
      await diff({
        expected: after.snapshot,
        actual: before.snapshot,
        provenance: after.provenance,
        columnProvenance: after.columnProvenance,
        renames: [{ kind: "column", table: "Customer", from: "email", to: "contactEmail" }],
      });
    } catch (e) {
      caught = e;
    }
    const err = caught as DeclaredRenameError;
    expect(err.message).toContain("acme::crm::Customer");
    expect(err.message).toContain("acme::crm::Customer.contactEmail");
    expect(err.message).toContain("contact_email");
    expect(err.message).toContain("public.customers");
    expect(err.message).toContain("--rename-column customers.email=contact_email");
    expect(err.suggestedFlag).toBe("--rename-column customers.email=contact_email");
  });

  test("object name passed to --rename-table names the full object, table, and working flag", async () => {
    const before = await buildModel({ pkg: "acme::crm", entity: "Customer", table: "customers", fields: [{ name: "email" }] });
    const after = await buildModel({ pkg: "acme::crm", entity: "Client", table: "clients", fields: [{ name: "email" }] });

    let caught: unknown;
    try {
      await diff({
        expected: after.snapshot,
        actual: before.snapshot,
        provenance: after.provenance,
        columnProvenance: after.columnProvenance,
        renames: [{ kind: "table", from: "customers", to: "Client" }],
      });
    } catch (e) {
      caught = e;
    }
    const err = caught as DeclaredRenameError;
    expect(err.message).toContain(`"Client" is not a table`);
    expect(err.message).toContain("acme::crm::Client");
    expect(err.message).toContain("table public.clients");
    expect(err.message).toContain("--rename-table customers=clients");
    expect(err.message).not.toContain("already applied");
    expect(err.suggestedFlag).toBe("--rename-table customers=clients");
  });

  test("object name passed to --rename-table when a column also changed offers both flags", async () => {
    const before = await buildModel({ pkg: "acme::crm", entity: "Customer", table: "customers", fields: [{ name: "email" }] });
    const after = await buildModel({ pkg: "acme::crm", entity: "Client", table: "clients", fields: [{ name: "contactEmail" }] });

    let caught: unknown;
    try {
      await diff({
        expected: after.snapshot,
        actual: before.snapshot,
        provenance: after.provenance,
        columnProvenance: after.columnProvenance,
        renames: [{ kind: "table", from: "customers", to: "Client" }],
      });
    } catch (e) {
      caught = e;
    }
    const err = caught as DeclaredRenameError;
    expect(err.message).toContain("acme::crm::Client");
    expect(err.message).toContain("If email became contact_email, re-run with:");
    expect(err.suggestedFlag).toBe("--rename-table customers=clients --rename-column clients.email=contact_email");
  });

  test("old table name in --rename-column alongside --rename-table explains and prints the new table name", async () => {
    const before = await buildModel({ pkg: "acme::crm", entity: "Customer", table: "customers", fields: [{ name: "email" }] });
    const after = await buildModel({ pkg: "acme::crm", entity: "Client", table: "clients", fields: [{ name: "contactEmail" }] });

    let caught: unknown;
    try {
      await diff({
        expected: after.snapshot,
        actual: before.snapshot,
        provenance: after.provenance,
        columnProvenance: after.columnProvenance,
        renames: [
          { kind: "table", from: "customers", to: "clients" },
          { kind: "column", table: "customers", from: "email", to: "contact_email" },
        ],
      });
    } catch (e) {
      caught = e;
    }
    const err = caught as DeclaredRenameError;
    expect(err.message).toContain("new database name");
    expect(err.message).toContain("public.customers");
    expect(err.message).toContain("public.clients");
    expect(err.suggestedFlag).toBe("--rename-column clients.email=contact_email");
  });

  test("non-default Postgres schema is preserved in the printed working flag", async () => {
    const before = await buildModel({ pkg: "acme::crm", entity: "Customer", table: "customers", schema: "crm", fields: [{ name: "email" }] }, "postgres");
    const after = await buildModel({ pkg: "acme::crm", entity: "Customer", table: "customers", schema: "crm", fields: [{ name: "contactEmail" }] }, "postgres");

    let caught: unknown;
    try {
      await diff({
        expected: after.snapshot,
        actual: before.snapshot,
        dialect: "postgres",
        provenance: after.provenance,
        columnProvenance: after.columnProvenance,
        renames: [{ kind: "column", schema: "crm", table: "customers", from: "email", to: "contactEmail" }],
      });
    } catch (e) {
      caught = e;
    }
    const err = caught as DeclaredRenameError;
    expect(err.message).toContain("table crm.customers");
    expect(err.suggestedFlag).toBe("--rename-column crm.customers.email=contact_email");
  });

  test("'already applied' is printed ONLY when the old name is absent and the new name exists in both model and database", async () => {
    const before = await buildModel({ pkg: "acme::crm", entity: "Customer", table: "customers", fields: [{ name: "email" }] });
    const after = await buildModel({ pkg: "acme::crm", entity: "Customer", table: "customers", fields: [{ name: "contactEmail" }] });

    // Unknown table → NOT already applied.
    await expect(diff({
      expected: after.snapshot, actual: before.snapshot,
      provenance: after.provenance, columnProvenance: after.columnProvenance,
      renames: [{ kind: "column", table: "bogus", from: "email", to: "contact_email" }],
    })).rejects.toThrow(/table "bogus" was not found among the tables this run compares/);
    try {
      await diff({
        expected: after.snapshot, actual: before.snapshot,
        provenance: after.provenance, columnProvenance: after.columnProvenance,
        renames: [{ kind: "column", table: "bogus", from: "email", to: "contact_email" }],
      });
    } catch (e) {
      expect((e as Error).message).not.toContain("already applied");
    }

    // Old column still present in both, new column in neither → NOT already applied.
    try {
      await diff({
        expected: before.snapshot, actual: before.snapshot,
        provenance: before.provenance, columnProvenance: before.columnProvenance,
        renames: [{ kind: "column", table: "customers", from: "email", to: "nonexistent" }],
      });
      throw new Error("expected throw");
    } catch (e) {
      expect((e as Error).message).not.toContain("already applied");
    }

    // Neither column present in model or DB → NOT already applied.
    try {
      await diff({
        expected: after.snapshot, actual: after.snapshot,
        provenance: after.provenance, columnProvenance: after.columnProvenance,
        renames: [{ kind: "column", table: "customers", from: "nope_old", to: "nope_new" }],
      });
      throw new Error("expected throw");
    } catch (e) {
      expect((e as Error).message).not.toContain("already applied");
    }

    // Old table still in both, new table in neither → NOT already applied.
    try {
      await diff({
        expected: before.snapshot, actual: before.snapshot,
        provenance: before.provenance, columnProvenance: before.columnProvenance,
        renames: [{ kind: "table", from: "customers", to: "nonexistent" }],
      });
      throw new Error("expected throw");
    } catch (e) {
      expect((e as Error).message).not.toContain("already applied");
    }

    // Rename genuinely applied (old absent everywhere, new present in both) → DOES say already applied.
    await expect(diff({
      expected: after.snapshot, actual: after.snapshot,
      provenance: after.provenance, columnProvenance: after.columnProvenance,
      renames: [{ kind: "column", table: "customers", from: "email", to: "contact_email" }],
    })).rejects.toThrow(/If the rename was already applied, drop the flag/);
  });

  test("no spelling closeness: a near-miss typo is NOT guessed to a field or object", async () => {
    const before = await buildModel({ pkg: "acme::crm", entity: "Customer", table: "customers", fields: [{ name: "email" }] });
    const after = await buildModel({ pkg: "acme::crm", entity: "Customer", table: "customers", fields: [{ name: "contactEmail" }] });

    try {
      await diff({
        expected: after.snapshot, actual: before.snapshot,
        provenance: after.provenance, columnProvenance: after.columnProvenance,
        renames: [{ kind: "column", table: "customers", from: "email", to: "contact_emai" }],
      });
      throw new Error("expected throw");
    } catch (e) {
      const err = e as DeclaredRenameError;
      expect(err.suggestedFlag).toBeUndefined();
      expect(err.message).toContain(`"customers.contact_emai" is not in the metadata`);
    }

    try {
      await diff({
        expected: after.snapshot, actual: before.snapshot,
        provenance: after.provenance, columnProvenance: after.columnProvenance,
        renames: [{ kind: "column", table: "Custmer", from: "email", to: "contact_email" }],
      });
      throw new Error("expected throw");
    } catch (e) {
      const err = e as DeclaredRenameError;
      expect(err.suggestedFlag).toBeUndefined();
      expect(err.message).toContain(`table "Custmer" was not found among the tables this run compares`);
      expect(err.message).not.toContain("already applied");
    }
  });

  test("ambiguous column and table renames carry model provenance and paired column renames", async () => {
    const before = await buildModel({ pkg: "acme::crm", entity: "Customer", table: "customers", fields: [{ name: "email" }] });
    const after = await buildModel({ pkg: "acme::crm", entity: "Customer", table: "customers", fields: [{ name: "emails" }] });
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

    // High-overlap table renamed together with one of its columns.
    const sharedFields = ["a", "b", "c", "d", "e", "f", "g", "h"].map((name) => ({ name }));
    const tblBefore = await buildModel({
      pkg: "acme::crm", entity: "Customer", table: "customers",
      fields: [...sharedFields, { name: "email" }],
    });
    const tblAfter = await buildModel({
      pkg: "acme::crm", entity: "Client", table: "clients",
      fields: [...sharedFields, { name: "contactEmail" }],
    });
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
});

describe("declared renames — no guessed rename command", () => {
  const SHARED = [..."abcdefghijklmnop"].map((name) => ({ name }));
  const model = (entity: string, tableName: string, fields: { name: string; required?: boolean }[]) =>
    buildModel({ pkg: "acme::crm", entity, table: tableName, fields: [...SHARED, ...fields] });

  async function refusal(args: DiffArgs): Promise<DeclaredRenameError> {
    try {
      await diff(args);
    } catch (e) {
      return e as DeclaredRenameError;
    }
    throw new Error("expected diff to throw");
  }

  async function ambiguous(args: DiffArgs): Promise<AmbiguousChange[]> {
    const calls: AmbiguousChange[] = [];
    await diff({ ...args, onAmbiguous: async (q) => { calls.push(q); return "drop+add"; }, allow: { dropTable: true, dropColumn: true } });
    return calls;
  }

  for (const example of [
    {
      title: "fax and website",
      before: [{ name: "email", required: true }, { name: "fax" }],
      after: [{ name: "website" }, { name: "contactEmail", required: true }],
      dropped: ["email", "fax"],
      added: ["website", "contact_email"],
    },
    {
      title: "swapped first_nm and last_nm",
      before: [{ name: "first_nm" }, { name: "last_nm" }],
      after: [{ name: "last_name" }, { name: "first_name" }],
      dropped: ["first_nm", "last_nm"],
      added: ["last_name", "first_name"],
    },
  ]) {
    test(`${example.title}: the refusal and the ambiguous question pair no columns`, async () => {
      const before = await model("Customer", "customers", example.before);
      const after = await model("Client", "clients", example.after);
      const args = {
        expected: after.snapshot, actual: before.snapshot,
        provenance: after.provenance, columnProvenance: after.columnProvenance,
      };

      const err = await refusal({ ...args, renames: [{ kind: "table", from: "customers", to: "Client" }] });
      expect(err.suggestedFlag).toBe("--rename-table customers=clients");
      for (const name of example.dropped) expect(err.message).not.toContain(`clients.${name}=`);
      expect(err.message).toContain("--rename-column clients.<old>=<new>");

      const q = (await ambiguous(args)).find((c) => c.kind === "possible-table-rename");
      expect(q).toBeDefined();
      if (q?.kind !== "possible-table-rename") return;
      expect(q.columnRenames).toBeUndefined();
      expect(q.unpairedColumns?.dropped).toEqual(example.dropped);
      expect(q.unpairedColumns?.added.map((a) => a.name)).toEqual(example.added);
    });
  }

  test("an ambiguous column question with two candidates carries the choices", async () => {
    const calls = await ambiguous({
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

  test("unrelated audit_log(id, message) to invoices(id, total) prints no rename command", async () => {
    const before = await buildModel({ pkg: "acme::crm", entity: "AuditLog", table: "audit_log", fields: [{ name: "message" }] });
    const after = await buildModel({ pkg: "acme::crm", entity: "Invoice", table: "invoices", fields: [{ name: "total" }] });
    const err = await refusal({
      expected: after.snapshot,
      actual: before.snapshot,
      provenance: after.provenance,
      columnProvenance: after.columnProvenance,
      renames: [{ kind: "column", table: "audit_log", from: "message", to: "total" }],
    });
    expect(err.suggestedFlag).toBeUndefined();
    expect(err.message).not.toContain("--rename-table audit_log=invoices");
    expect(err.message).not.toContain("--rename-column invoices.message=total");
    expect(err.message).toContain("Dropped tables: audit_log. Added tables: invoices (object acme::crm::Invoice).");
    expect(err.message).toContain("--rename-table <old>=<new>");
    expect(err.message).toContain("you must choose");
  });

  test("an unrelated audit_log listed before customers does not claim clients", async () => {
    const shared = SHARED.map((f) => ({ name: f.name }));
    const args = {
      expected: snap(table("audit_log", [{ name: "message" }]), table("clients", [...shared, { name: "contact_email" }])),
      actual: snap(table("customers", [...shared, { name: "email" }])),
    };
    const err = await refusal({ ...args, renames: [{ kind: "column", table: "customers", from: "email", to: "contact_email" }] });
    expect(err.message).toContain("If customers became clients and email became contact_email, re-run with:");
    expect(err.suggestedFlag).toBe("--rename-table customers=clients --rename-column clients.email=contact_email");

    const q = (await ambiguous(args)).find((c) => c.kind === "possible-table-rename");
    expect(q?.to.name).toBe("clients");
  });

  test("a reshaped pair is named with the two-step migration and not offered as runnable", async () => {
    const before = await model("Customer", "customers", [{ name: "email", required: true }]);
    const after = await model("Customer", "customers", [{ name: "contactEmail" }]);
    const err = await refusal({
      expected: after.snapshot, actual: before.snapshot,
      provenance: after.provenance, columnProvenance: after.columnProvenance,
      renames: [{ kind: "column", table: "customers", from: "email", to: "contactEmail" }],
    });
    expect(err.suggestedFlag).toBeUndefined();
    expect(err.message).toContain("--rename-column customers.email=contact_email");
    expect(err.message).toContain("also changes its nullability");
    expect(err.message).toContain("second migration");
  });

  test("a column rename naming the old field name lists the dropped and added columns", async () => {
    const before = await model("Customer", "customers", [{ name: "firstName" }]);
    const after = await model("Customer", "customers", [{ name: "givenName" }]);
    const err = await refusal({
      expected: after.snapshot, actual: before.snapshot,
      provenance: after.provenance, columnProvenance: after.columnProvenance,
      renames: [{ kind: "column", table: "customers", from: "firstName", to: "givenName" }],
    });
    expect(err.suggestedFlag).toBeUndefined();
    expect(err.message).toContain("Dropped columns: first_name. Added columns: given_name (field acme::crm::Customer.givenName).");
    expect(err.message).toContain("--rename-column customers.<old>=<new>");
  });

  test("a table rename naming the old object name lists the dropped and added tables", async () => {
    const before = await model("Customer", "customers", []);
    const after = await model("Client", "clients", []);
    const err = await refusal({
      expected: after.snapshot, actual: before.snapshot,
      provenance: after.provenance, columnProvenance: after.columnProvenance,
      renames: [{ kind: "table", from: "Customer", to: "Client" }],
    });
    expect(err.message).toContain("Dropped tables: customers. Added tables: clients (object acme::crm::Client).");
    expect(err.message).toContain("--rename-table <old>=<new>");
  });

  test("a column rename on an undeclared renamed table names --rename-table and the dropped table", async () => {
    const before = await model("Customer", "customers", [{ name: "email" }]);
    const after = await model("Client", "clients", [{ name: "contactEmail" }]);
    const err = await refusal({
      expected: after.snapshot, actual: before.snapshot,
      provenance: after.provenance, columnProvenance: after.columnProvenance,
      renames: [{ kind: "column", table: "clients", from: "email", to: "contactEmail" }],
    });
    expect(err.suggestedCondition).toBe("if customers became clients and email became contact_email");
    expect(err.suggestedFlag).toBe("--rename-table customers=clients --rename-column clients.email=contact_email");

    const unknown = await refusal({
      expected: after.snapshot, actual: before.snapshot,
      provenance: after.provenance, columnProvenance: after.columnProvenance,
      renames: [{ kind: "column", table: "clients", from: "mail", to: "contactEmail" }],
    });
    expect(unknown.message).toContain("--rename-table customers=clients");
    expect(unknown.message).toContain("Dropped columns: email. Added columns: contact_email");
  });

  test("a table the run does not compare is reported as not governed", async () => {
    const after = await model("Customer", "customers", []);
    const err = await refusal({
      expected: snap(), actual: snap(),
      provenance: after.provenance, columnProvenance: after.columnProvenance,
      renames: [{ kind: "table", from: "clients", to: "customers" }],
    });
    expect(err.message).toContain(`this run does not govern table "public.customers"`);
  });
});

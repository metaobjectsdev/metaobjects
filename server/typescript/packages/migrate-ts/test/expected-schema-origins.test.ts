// The model item each table and column came from (schema format 5), and the old names
// `@renamedFrom` gives them (ADR-0076). The origin is written to the snapshot; the old names
// live in memory only.

import { describe, expect, test } from "bun:test";
import { InMemoryStringSource, MetaDataLoader } from "@metaobjectsdev/metadata";
import { buildExpectedSchema } from "../src/expected-schema.js";
import { parseSnapshot, serializeSnapshot } from "../src/snapshot/serialize.js";
import type { SchemaSnapshot, TableDescriptor } from "../src/types.js";

async function schema(children: unknown[]): Promise<SchemaSnapshot> {
  const loaded = await new MetaDataLoader().load([
    new InMemoryStringSource(JSON.stringify({ "metadata.root": { package: "acme::crm", children } })),
  ]);
  expect(loaded.errors.map((e) => e.message)).toEqual([]);
  return buildExpectedSchema(loaded.root, { dialect: "postgres" });
}

const origins = (t: TableDescriptor): Record<string, string | undefined> =>
  Object.fromEntries(t.columns.map((c) => [c.name, c.origin]));

const key = { "identity.primary": { name: "id", "@fields": "id" } };

describe("recorded origins", () => {
  test("a table names its object; an inherited column names the concrete object", async () => {
    const s = await schema([
      { "object.entity": { name: "Base", abstract: true, children: [{ "field.long": { name: "id" } }, key] } },
      { "object.entity": { name: "Customer", extends: "Base", children: [
        { "source.rdb": { "@table": "customers" } }, { "field.string": { name: "contactEmail" } },
      ] } },
    ]);
    expect(s.tables[0]!.origin).toBe("acme::crm::Customer");
    expect(origins(s.tables[0]!)).toEqual({
      id: "acme::crm::Customer.id", contact_email: "acme::crm::Customer.contactEmail",
    });
  });

  test("a flattened value object's columns name the field and the member", async () => {
    const s = await schema([
      { "object.value": { name: "Address", children: [{ "field.string": { name: "city" } }] } },
      { "object.entity": { name: "Customer", children: [
        { "source.rdb": { "@table": "customers" } }, { "field.long": { name: "id" } },
        { "field.object": { name: "home", "@objectRef": "Address", "@storage": "flattened" } }, key,
      ] } },
    ]);
    expect(origins(s.tables[0]!)["home_city"]).toBe("acme::crm::Customer.home.city");
  });

  test("a subtype's column in a shared table names the subtype", async () => {
    const s = await schema([
      { "object.entity": { name: "Auth", "@discriminator": "type", children: [
        { "source.rdb": { "@table": "auths" } }, { "field.long": { name: "id" } },
        { "field.enum": { name: "type", "@values": ["Bridge"] } }, key,
      ] } },
      { "object.entity": { name: "BridgeAuth", extends: "Auth", "@discriminatorValue": "Bridge", children: [
        { "field.int": { name: "quantity" } },
      ] } },
    ]);
    expect(s.tables).toHaveLength(1);
    expect(s.tables[0]!.origin).toBe("acme::crm::Auth");
    expect(origins(s.tables[0]!)["quantity"]).toBe("acme::crm::BridgeAuth.quantity");
  });
});

describe("the snapshot file", () => {
  const renamed = [
    { "object.entity": { name: "Customer", "@renamedFrom": { name: "acme::crm::Client" }, children: [
      { "source.rdb": { "@table": "customers" } }, { "field.long": { name: "id" } },
      { "field.string": { name: "contactEmail", "@renamedFrom": { name: "acme::crm::Customer.email" } } }, key,
    ] } },
  ];

  test("origins round-trip; the old names are never written", async () => {
    const s = await schema(renamed);
    expect(s.tables[0]!.oldNames?.candidates[0]).toMatchObject({ key: "name", text: "acme::crm::Client", table: "clients" });
    const column = s.tables[0]!.columns.find((c) => c.name === "contact_email")!;
    expect(column.oldNames?.candidates[0]).toMatchObject({
      item: "acme::crm::Customer.contactEmail", column: "email",
      origins: ["acme::crm::Customer.email", "acme::crm::Client.email"],
    });

    const text = serializeSnapshot(s);
    expect(text).not.toContain("oldNames");
    const back = parseSnapshot(text);
    expect(back.tables[0]!.origin).toBe("acme::crm::Customer");
    expect(serializeSnapshot(back)).toBe(text);
  });

  test("a format 4 file loads, with its origins unknown", async () => {
    const file = JSON.parse(serializeSnapshot(await schema(renamed))) as {
      formatVersion: number; snapshot: { tables: { origin?: string; columns: { origin?: string }[] }[] };
    };
    file.formatVersion = 4;
    for (const t of file.snapshot.tables) {
      delete t.origin;
      for (const c of t.columns) delete c.origin;
    }
    const back = parseSnapshot(JSON.stringify(file));
    expect(back.tables[0]!.origin).toBeUndefined();
    expect(back.tables[0]!.columns.every((c) => c.origin === undefined)).toBe(true);
  });
});

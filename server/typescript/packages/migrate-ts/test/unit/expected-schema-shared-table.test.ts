// An entity that extends a stored entity and adds only a read-only view is one more view
// over the base's table: the expected schema has one table for the pair. (Its one view comes
// from codegen-ts; the api-contract `extended/` schema artifact pins the two together.)

import { describe, expect, test } from "bun:test";
import { InMemoryStringSource, MetaDataLoader } from "@metaobjectsdev/metadata";
import { buildExpectedSchema } from "../../src/expected-schema.js";

const customer = { "object.entity": { name: "Customer", children: [
  { "source.rdb": { "@table": "customers" } },
  { "field.long": { name: "id" } },
  { "field.string": { name: "name" } },
  { "identity.primary": { name: "id", "@fields": "id", "@generation": "increment" } },
] } };
const order = { "object.entity": { name: "Order", children: [
  { "source.rdb": { "@table": "orders" } },
  { "field.long": { name: "id" } },
  { "field.long": { name: "customerId", "@required": true } },
  { "relationship.association": { name: "customer", "@objectRef": "Customer", "@cardinality": "one" } },
  { "identity.primary": { name: "id", "@fields": "id", "@generation": "increment" } },
  { "identity.reference": { name: "fkCustomer", "@fields": "customerId", "@references": "Customer" } },
] } };
const listing = (...added: unknown[]) => ({ "object.entity": { name: "OrderListing", extends: "Order", children: [
  ...added,
  { "source.rdb": { "@kind": "view", "@role": "replica", "@view": "v_order_listing" } },
  { "field.string": { name: "customerName", children: [
    { "origin.passthrough": { "@from": "Customer.name", "@via": "Order.customer" } } ] } },
] } });
/** References the extended object, so its foreign key has to land on the shared table. */
const shipment = { "object.entity": { name: "Shipment", children: [
  { "source.rdb": { "@table": "shipments" } },
  { "field.long": { name: "id" } },
  { "field.long": { name: "orderId" } },
  { "identity.primary": { name: "id", "@fields": "id", "@generation": "increment" } },
  { "identity.reference": { name: "fkOrder", "@fields": "orderId", "@references": "OrderListing" } },
] } };

async function schema(...children: unknown[]) {
  const { root, errors } = await new MetaDataLoader().load([
    new InMemoryStringSource(JSON.stringify({ "metadata.root": { package: "acme", children } })),
  ]);
  expect(errors).toEqual([]);
  return buildExpectedSchema(root, { dialect: "postgres" });
}

describe("buildExpectedSchema: an extended object on its base's table", () => {
  const restated = { "source.rdb": { "@table": "orders" } };
  for (const [label, added] of [["inherits the table", []], ["restates the table", [restated]]] as const) {
    test(`one table when the extension ${label}`, async () => {
      const snap = await schema(customer, order, listing(...added));
      expect(snap.tables.map((t) => t.name).sort()).toEqual(["customers", "orders"]);
      expect(snap.tables.find((t) => t.name === "orders")!.columns.map((c) => c.name)).toEqual(["id", "customer_id"]);
    });
  }

  test("the order the two are declared in does not matter", async () => {
    const snap = await schema(customer, listing(), order);
    expect(snap.tables.map((t) => t.name).sort()).toEqual(["customers", "orders"]);
  });

  test("a foreign key onto the extended object lands on the base's table", async () => {
    const snap = await schema(customer, order, listing(), shipment);
    const fks = snap.tables.find((t) => t.name === "shipments")!.foreignKeys;
    expect(fks.map((f) => f.refTable)).toEqual(["orders"]);
  });

  test("an extension that adds a stored field to the base's table is still refused", async () => {
    await expect(schema(customer, order, listing({ "field.string": { name: "extra" } })))
      .rejects.toThrow(/ERR_DUPLICATE_SQL_NAME/);
  });
});

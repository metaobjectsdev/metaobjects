import { describe, expect, test } from "bun:test";
import { MetaDataLoader } from "../src/loader/meta-data-loader.js";
import { InMemoryStringSource } from "../src/loader/meta-data-source.js";
import { sharedTableBase } from "../src/persistence/source/shared-table.js";

const BASE = { "object.entity": { name: "Order", children: [
  { "source.rdb": { "@table": "orders" } },
  { "field.long": { name: "id" } },
  { "field.string": { name: "note" } },
  { "identity.primary": { name: "id", "@fields": "id" } },
] } };
const VIEW = { "source.rdb": { "@kind": "view", "@role": "replica", "@view": "v_order_listing" } };
const DERIVED = { "field.string": { name: "noteCopy", children: [{ "origin.passthrough": { "@from": "Order.note" } }] } };

/** The name of the entity whose table `OrderListing` shares, with `children` added to it. */
async function ownerWith(children: unknown[], name = "OrderListing", extra: unknown[] = []) {
  const doc = { "metadata.root": { package: "acme", children: [
    BASE,
    { "object.entity": { name: "OrderListing", extends: "Order", children } },
    ...extra,
  ] } };
  const { root } = await new MetaDataLoader().load([new InMemoryStringSource(JSON.stringify(doc))]);
  return sharedTableBase(root.findObject(name)!)?.name;
}

describe("sharedTableBase", () => {
  test("an extension that adds only a view and derived fields shares the base's table", async () => {
    expect(await ownerWith([VIEW, DERIVED])).toBe("Order");
  });

  test("restating the base's table shares it too", async () => {
    expect(await ownerWith([{ "source.rdb": { "@table": "orders" } }, VIEW])).toBe("Order");
  });

  test("a chain of extensions shares the table of the entity at the top", async () => {
    const second = { "object.entity": { name: "OrderListingWide", extends: "OrderListing", children: [
      { "source.rdb": { "@kind": "view", "@role": "replica", "@view": "v_order_listing_wide" } },
    ] } };
    expect(await ownerWith([VIEW], "OrderListingWide", [second])).toBe("Order");
  });

  test("the base owns its table", async () => {
    expect(await ownerWith([VIEW], "Order")).toBeUndefined();
  });

  test("an extension with a table of its own shares nothing", async () => {
    expect(await ownerWith([{ "source.rdb": { "@table": "order_listings" } }, VIEW])).toBeUndefined();
  });

  test("an extension that adds a stored field, or a key, does not share", async () => {
    expect(await ownerWith([VIEW, { "field.string": { name: "extra" } }])).toBeUndefined();
    expect(await ownerWith([VIEW, { "field.string": { name: "note", "@column": "remark" } }])).toBeUndefined();
    expect(await ownerWith([VIEW, { "identity.secondary": { name: "byNote", "@fields": "note" } }])).toBeUndefined();
  });

  test("an extension that redeclares what the base stores, or adds a check, does not share", async () => {
    expect(await ownerWith([VIEW, { "field.string": { name: "note", "@maxLength": 10 } }])).toBeUndefined();
    expect(await ownerWith([VIEW, { "identity.primary": { name: "id", "@fields": "id", "@generation": "uuid" } }])).toBeUndefined();
    expect(await ownerWith([VIEW, { "validator.requiredWhen": { "@field": "note", "@when": "id", "@equals": 1 } }])).toBeUndefined();
  });

  test("an abstract base owns no table to share", async () => {
    const doc = { "metadata.root": { package: "acme", children: [
      { "object.entity": { name: "Base", abstract: true, children: (BASE["object.entity"].children) } },
      { "object.entity": { name: "Order", extends: "Base", children: [] } },
    ] } };
    const { root } = await new MetaDataLoader().load([new InMemoryStringSource(JSON.stringify(doc))]);
    expect(sharedTableBase(root.findObject("Order")!)).toBeUndefined();
  });
});

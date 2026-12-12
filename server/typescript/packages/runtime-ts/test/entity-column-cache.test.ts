// The column names and field lists the runtime works out from metadata are kept per entity, so a
// statement or a row does not work them out again. What must stay true: a model that can still
// change is read afresh, a reloaded model is its own, the naming strategy is part of the key, and
// a model nobody holds is not kept alive.

import { describe, expect, test } from "bun:test";
import {
  FIELD_ATTR_COLUMN, FIELD_SUBTYPE_BOOLEAN, FIELD_SUBTYPE_DECIMAL, FIELD_SUBTYPE_STRING,
  IDENTITY_SUBTYPE_PRIMARY, InMemoryStringSource, MetaDataLoader, OBJECT_SUBTYPE_ENTITY,
  TYPE_FIELD, TYPE_IDENTITY, TYPE_OBJECT, TypeId, type MetaData, type MetaRoot,
} from "@metaobjectsdev/metadata";
import { meta } from "./_meta-build.js";
import { buildInsertSpec, buildSelectSpec } from "../src/query-builder.js";
import { coerceRowOnRead, coerceRowOnWrite } from "../src/type-coercer.js";

const entityJson = (name: string, fields: object[]): object => ({
  "object.entity": {
    name,
    children: [
      { "source.rdb": {} },
      { "field.long": { name: "id" } },
      ...fields,
      { "identity.primary": { name: "pk", "@fields": ["id"] } },
    ],
  },
});

async function load(...objects: object[]): Promise<MetaRoot> {
  const result = await new MetaDataLoader().load([
    new InMemoryStringSource(JSON.stringify({ "metadata.root": { package: "acme", children: objects } })),
  ]);
  expect(result.errors).toEqual([]);
  return result.root as MetaRoot;
}

const columnsOf = (entity: MetaData, strategy?: string): string[] =>
  buildSelectSpec(entity, undefined, {}, undefined, strategy).columns;

describe("column names and field lists kept per entity", () => {
  test("repeated statements and rows answer the same", async () => {
    const root = await load(entityJson("Item", [
      { "field.string": { name: "firstName" } },
      { "field.boolean": { name: "isOpen" } },
    ]));
    const item = root.findObject("Item")!;
    for (let i = 0; i < 3; i++) {
      expect(columnsOf(item)).toEqual(["id", "first_name", "is_open"]);
      expect(buildInsertSpec(item, { firstName: "A", isOpen: 1 }).values).toEqual({ first_name: "A", is_open: 1 });
      expect(coerceRowOnRead(item, { id: 1, isOpen: 1 }, "sqlite")).toEqual({ id: 1, isOpen: true });
      expect(coerceRowOnWrite(item, { isOpen: true }, "sqlite")).toEqual({ isOpen: 1 });
    }
    // An unknown field is refused on a warm cache too.
    expect(() => buildInsertSpec(item, { nope: 1 })).toThrow("Unknown field 'nope'");
    expect(() => buildInsertSpec(item, { constructor: 1 })).toThrow("Unknown field 'constructor'");
  });

  test("metadata that can still change is read afresh", () => {
    const e = meta(new TypeId(TYPE_OBJECT, OBJECT_SUBTYPE_ENTITY), "Item");
    const id = meta(new TypeId(TYPE_FIELD, FIELD_SUBTYPE_STRING), "id");
    e.addChild(id);
    const pk = meta(new TypeId(TYPE_IDENTITY, IDENTITY_SUBTYPE_PRIMARY), "pk");
    pk.setAttr("fields", ["id"]);
    e.addChild(pk);
    expect(columnsOf(e)).toEqual(["id"]);
    expect(coerceRowOnRead(e, { isOpen: 1 }, "sqlite")).toEqual({ isOpen: 1 });

    id.setAttr(FIELD_ATTR_COLUMN, "item_id");
    e.addChild(meta(new TypeId(TYPE_FIELD, FIELD_SUBTYPE_BOOLEAN), "isOpen"));
    e.addChild(meta(new TypeId(TYPE_FIELD, FIELD_SUBTYPE_DECIMAL), "price"));
    expect(columnsOf(e)).toEqual(["item_id", "is_open", "price"]);
    expect(coerceRowOnRead(e, { isOpen: 1, price: 1.5 }, "sqlite")).toEqual({ isOpen: true, price: "1.5" });
  });

  test("a reloaded model, and another entity with the same field, answer for themselves", async () => {
    const before = await load(
      entityJson("Item", [{ "field.string": { name: "state", "@column": "st" } }]),
      entityJson("Order", [{ "field.boolean": { name: "state", "@column": "order_state" } }]),
    );
    expect(columnsOf(before.findObject("Item")!)).toEqual(["id", "st"]);
    expect(columnsOf(before.findObject("Order")!)).toEqual(["id", "order_state"]);
    expect(coerceRowOnRead(before.findObject("Item")!, { state: 1 }, "sqlite")).toEqual({ state: 1 });
    expect(coerceRowOnRead(before.findObject("Order")!, { state: 1 }, "sqlite")).toEqual({ state: true });

    const after = await load(entityJson("Item", [{ "field.boolean": { name: "state", "@column": "st2" } }]));
    expect(columnsOf(after.findObject("Item")!)).toEqual(["id", "st2"]);
    expect(coerceRowOnRead(after.findObject("Item")!, { state: 1 }, "sqlite")).toEqual({ state: true });
    expect(columnsOf(before.findObject("Item")!)).toEqual(["id", "st"]);
  });

  test("naming strategies and dialects do not mix", async () => {
    const root = await load(entityJson("Item", [
      { "field.boolean": { name: "isOpen" } },
      { "field.duration": { name: "openFor" } },
    ]));
    const item = root.findObject("Item")!;
    for (let i = 0; i < 2; i++) {
      expect(columnsOf(item, "snake_case")).toEqual(["id", "is_open", "open_for"]);
      expect(columnsOf(item, "literal")).toEqual(["id", "isOpen", "openFor"]);
      expect(coerceRowOnWrite(item, { isOpen: true, openFor: "PT1S" }, "sqlite").isOpen).toBe(1);
      expect(coerceRowOnWrite(item, { isOpen: true, openFor: "PT1S" }, "postgres").isOpen).toBe(true);
      const bound = (d: "sqlite" | "postgres"): string => String(coerceRowOnWrite(item, { openFor: "PT1S" }, d).openFor);
      expect(bound("sqlite")).toBe("1000000");
      expect(bound("postgres")).not.toBe("1000000");
    }
  });

  test("a decimal is found through nested, and self-referencing, value objects", async () => {
    const value = (name: string, children: object[]): object => ({ "object.value": { name, children } });
    const root = await load(
      value("Node", [
        { "field.object": { name: "next", "@objectRef": "Node" } },
        { "field.object": { name: "price", "@objectRef": "Price" } },
      ]),
      value("Price", [{ "field.decimal": { name: "amount", "@precision": 10, "@scale": 2 } }]),
      value("Plain", [{ "field.object": { name: "self", "@objectRef": "Plain" } }, { "field.string": { name: "amount" } }]),
      entityJson("Item", [
        { "field.object": { name: "node", "@objectRef": "Node" } },
        { "field.object": { name: "plain", "@objectRef": "Plain" } },
      ]),
    );
    const row = { node: { next: { price: { amount: 1.5 } } }, plain: { self: { amount: 1.5 } } };
    expect(coerceRowOnRead(root.findObject("Item")!, row, "postgres")).toEqual({
      node: { next: { price: { amount: "1.5" } } },
      plain: { self: { amount: 1.5 } },
    });
  });

  test("a discarded model is not kept alive", async () => {
    const refs: WeakRef<MetaRoot>[] = [];
    for (let i = 0; i < 20; i++) {
      const root = await load(entityJson("Item", [{ "field.boolean": { name: "isOpen" } }]));
      const item = root.findObject("Item")!;
      columnsOf(item);
      coerceRowOnRead(item, { isOpen: 1 }, "sqlite");
      refs.push(new WeakRef(root));
    }
    await new Promise((r) => setTimeout(r, 0));
    Bun.gc(true);
    // The collector scans the stack conservatively, so one or two may survive a pass.
    expect(refs.filter((r) => r.deref() !== undefined).length).toBeLessThan(5);
  });
});

import { beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { MetaDataLoader } from "../src/loader/meta-data-loader.js";
import type { MetaObject } from "../src/core/object/meta-object.js";
import { jsonNamesOf } from "../src/core/object/json-names-of.js";
import {
  documentFromJson, documentToJson, fromJson, isJsonNameOf, issuesToJson, jsonNameIn, modelNameIn, pathFromJson,
  pathToJson, toJson, type JsonNames,
} from "../src/json-names.js";

const DOORS = join(import.meta.dir, "../../../../../fixtures/json-name-conformance/doors");
let objects: Map<string, MetaObject>;

beforeAll(async () => {
  const { root, errors } = await MetaDataLoader.fromString(readFileSync(join(DOORS, "meta.json"), "utf8"), "json");
  expect(errors).toEqual([]);
  objects = new Map(root.objects().map((o) => [o.name, o]));
});

function names(type: string): JsonNames {
  const table = jsonNamesOf(objects.get(type)!);
  if (table === undefined) throw new Error(`${type} has no names table`);
  return table;
}

describe("the names table and the converter (ADR-0079)", () => {
  test("a table lists every field, the unchanged ones too", () => {
    expect(names("Inner").fields).toEqual({ p: "q", q: "p", plain: "plain-x" });
    expect(names("Bridge").fields).toMatchObject({ id: "asset_id", kind: "@kind", tag: "tag-x", span: "bridge_span", pin: "mark" });
    expect(names("Asset").discriminator).toBe("kind");
    expect(Object.keys(names("Asset").subtypes ?? {}).sort()).toEqual(["Bridge", "Road", "Tunnel"]);
  });

  test("swapped names cross both ways, nested, in a list and in a map", () => {
    const row = { a: "A", b: "B", geoLat: 1, one: { p: "P", q: "Q", plain: "x" }, many: [{ p: "1" }], bag: { k: { q: "2" } } };
    const json = toJson(names("Item"), row) as unknown;
    expect(json).toEqual({ b: "A", a: "B", "geo.lat": 1, many: { q: "P", p: "Q", "plain-x": "x" }, one: [{ q: "1" }], "bag-x": { k: { p: "2" } } });
    expect(fromJson(names("Item"), json)).toEqual(row);
  });

  test("a model name that is no JSON name is not read, at any level", () => {
    expect(fromJson(names("Item"), { geoLat: 1, many: { plain: "x", q: "P" } })).toEqual({ one: { p: "P" } });
    expect(isJsonNameOf(names("Item"), "geoLat")).toBe(false);
    expect(isJsonNameOf(names("Asset"), "bridge_span")).toBe(true);
  });

  test("two subtypes with one JSON name are read by the row's own subtype", () => {
    const assets = names("Asset");
    expect(toJson(assets, [{ kind: "Bridge", span: 1 }, { kind: "Road", lane: 2 }, { kind: "Tunnel", span: 3 }]) as unknown)
      .toEqual([{ "@kind": "Bridge", bridge_span: 1 }, { "@kind": "Road", span: 2 }, { "@kind": "Tunnel", span: 3 }]);
    expect(fromJson(assets, { "@kind": "Road", span: 2 })).toEqual({ kind: "Road", lane: 2 });
    // A sibling's column on a shared-table row has no name in this subtype.
    expect(toJson(assets, { kind: "Road", lane: 2, pin: null }) as unknown).toEqual({ "@kind": "Road", span: 2 });
  });

  test("an error path follows the document, and a map's key is data", () => {
    const item = names("Item");
    expect(pathToJson(item, ["one", "p"])).toEqual(["many", "q"]);
    expect(pathToJson(item, ["many", 0, "q"])).toEqual(["one", 0, "p"]);
    expect(pathToJson(item, ["bag", "p", "q"])).toEqual(["bag-x", "p", "p"]);
    expect(pathFromJson(item, ["bag-x", "p", "p"])).toEqual(["bag", "p", "q"]);
    expect(issuesToJson(item, [{ path: ["a"], message: "m" }])).toEqual([{ path: ["b"], message: "m" }]);
    expect(issuesToJson(undefined, [{ path: ["a"] }])).toEqual([{ path: ["a"] }]);
  });

  test("a word is looked up, and an inherited object member is no name", () => {
    expect(jsonNameIn(names("Item"), "a")).toBe("b");
    expect(modelNameIn(names("Item"), "a")).toBe("b");
    expect(modelNameIn(names("Item"), "toString")).toBeUndefined();
    expect(jsonNameIn(names("Item"), "toString")).toBe("toString");
    expect(jsonNameIn(undefined, "a")).toBe("a");
  });

  test("a stored document is converted by the names of its field", () => {
    const bag = names("Item").nested!["bag"]!;
    expect(documentToJson(bag, { k: { p: "1" } })).toEqual({ k: { q: "1" } });
    expect(documentFromJson(bag, { k: { q: "1" } })).toEqual({ k: { p: "1" } });
    expect(documentToJson(bag, null)).toBeNull();
  });

  test("a type with no changed name has no table", () => {
    expect(jsonNamesOf(objects.get("ItemTotals")!)).toBeUndefined();
  });
});

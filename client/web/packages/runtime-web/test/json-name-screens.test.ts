// The descriptors a screen is drawn from at run time (ADR-0079): every name in them is the
// model's, and each address carries the names table the fetcher wrapper converts with.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { InMemoryStringSource, MetaDataLoader, canonicalSerializeEffective, jsonNamesOf } from "@metaobjectsdev/metadata";
import { toJson, type JsonNames } from "@metaobjectsdev/metadata/json-names";
import { buildFormDescriptor, buildListDescriptor, buildRecordDescriptor, loadMetaModel } from "../src/index.js";

const MODEL = resolve(import.meta.dir, "../../../../../fixtures/json-name-conformance/doors/meta.json");

/** A table with its lazy references followed once, so two tables can be compared. */
function shown(names: JsonNames | undefined, seen = new Set<unknown>()): unknown {
  if (names === undefined || seen.has(names.fields)) return undefined;
  seen.add(names.fields);
  return {
    fields: { ...names.fields },
    nested: Object.fromEntries(Object.entries(names.nested ?? {}).map(([k, n]) => [k, { map: n.map ?? false, names: shown(n.names(), seen) }])),
    discriminator: names.discriminator,
    subtypes: Object.fromEntries(Object.entries(names.subtypes ?? {}).map(([k, n]) => [k, shown(n, seen)])),
  };
}

const loaded = await new MetaDataLoader().load([new InMemoryStringSource(readFileSync(MODEL, "utf8"), { id: "meta.json" })]);
const model = loadMetaModel(canonicalSerializeEffective(loaded.root));
const tableOf = (name: string) => jsonNamesOf(loaded.root.objects().find((o) => o.name === name)!);

describe("screens drawn from a model with JSON names", () => {
  test("a form edits model names and carries the table", () => {
    const { config, createSchema } = buildFormDescriptor(model, "Item");
    expect(config.pkField).toBe("id");
    expect(config.createEditableFields).toEqual(expect.arrayContaining(["a", "b", "contentType", "geoLat"]));
    expect(shown(config.jsonNames)).toEqual(shown(tableOf("Item")));
    const parsed = createSchema.safeParse({ a: "one", num: "not a number" });
    expect(parsed.success ? [] : parsed.error.issues.map((i) => i.path[0])).toContain("num");
  });

  test("a list and a record read model names and carry the table", () => {
    const list = buildListDescriptor(model, "Item");
    expect(list.keyFields).toEqual(["id"]);
    expect((list.groups["list"] ?? []).map((c) => c.accessorKey)).toEqual(expect.arrayContaining(["a", "contentType"]));
    expect(shown(list.jsonNames)).toEqual(shown(tableOf("Item")));
    const record = buildRecordDescriptor(model, "Item");
    expect(record.pkField).toBe("id");
    expect(record.leadingFields.map((f) => f.field)).toContain("contentType");
    expect(shown(record.jsonNames)).toEqual(shown(tableOf("Item")));
  });

  test("the table of a family converts each row by its own subtype", () => {
    const { jsonNames } = buildListDescriptor(model, "Asset");
    expect(shown(jsonNames)).toEqual(shown(tableOf("Asset")));
    expect(toJson(jsonNames, { id: 1, kind: "Bridge", span: 5 }) as unknown).toEqual({ asset_id: 1, "@kind": "Bridge", bridge_span: 5 });
    expect(toJson(jsonNames, { id: 3, kind: "Road", lane: "left" }) as unknown).toEqual({ asset_id: 3, "@kind": "Road", span: "left" });
  });
});

// Runtime-web screen descriptors (@jsonName conformance, ADR-0079):
// verifies buildFormDescriptor, buildListDescriptor, and buildRecordDescriptor
// use effectiveJsonName across pkField, editable fields, columns, filters, sort, and schema validation.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { InMemoryStringSource, MetaDataLoader, canonicalSerializeEffective } from "@metaobjectsdev/metadata";
import {
  buildFormDescriptor,
  buildListDescriptor,
  buildRecordDescriptor,
  loadMetaModel,
} from "../src/index.js";

const FULL_MODEL_PATH = resolve(
  import.meta.dir,
  "../../../../../fixtures/json-name-conformance/full-surface/model/meta.json-name-full.json",
);

describe("runtime-web screen descriptors with @jsonName", () => {
  test("form, list, and record descriptors use @jsonName wire keys", async () => {
    const modelJson = readFileSync(FULL_MODEL_PATH, "utf8");
    const loaded = await new MetaDataLoader().load([
      new InMemoryStringSource(modelJson, { id: "meta.json-name-full.json" }),
    ]);
    expect(loaded.errors.map((e) => e.message)).toEqual([]);

    const model = loadMetaModel(canonicalSerializeEffective(loaded.root));

    const formDesc = buildFormDescriptor(model, "Record");
    expect(formDesc.config.pkField).toBe("record_id");
    expect(formDesc.config.createEditableFields).toContain("content-type");
    expect(formDesc.config.createEditableFields).toContain("@type");
    expect(formDesc.config.createEditableFields).not.toContain("contentType");
    const badParse = formDesc.createSchema.safeParse({});
    expect(badParse.success).toBe(false);
    if (!badParse.success) {
      const paths = badParse.error.issues.map((i) => i.path.join("."));
      expect(paths).toContain("content-type");
      expect(paths).not.toContain("contentType");
    }

    const listDesc = buildListDescriptor(model, "Record");
    expect(listDesc.keyFields).toEqual(["record_id"]);
    const accessors = (listDesc.groups.list ?? []).map((c) => c.accessorKey);
    expect(accessors).toContain("content-type");
    expect(accessors).not.toContain("contentType");

    const recDesc = buildRecordDescriptor(model, "Record");
    expect(recDesc.pkField).toBe("record_id");
    expect(recDesc.leadingFields.map((f) => f.field)).toContain("content-type");
    expect(recDesc.leadingFields.map((f) => f.field)).not.toContain("contentType");
  });
});

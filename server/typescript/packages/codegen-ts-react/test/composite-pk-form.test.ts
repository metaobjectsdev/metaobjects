// Composite primary keys in generated React forms (both whole-form and flat-form):
//   - No single-id edit is generated (editable: false, no pkField, no props.id / recordKey wrapper).
//   - Create stays generated where it is generated today.
//   - A comment in the generated file states why single-id edit is omitted.
//   - Zero warnings emitted.
//   - Covers both 2-part and 3-part keys.

import { describe, expect, test } from "bun:test";
import { MetaDataLoader, InMemoryStringSource } from "@metaobjectsdev/metadata";
import { makeRenderContext, buildPkMap, buildRelationMap } from "@metaobjectsdev/codegen-ts";
import { formFile } from "../src/index.js";

function makeModel(pkFields: string[], withGroups: boolean) {
  return {
    "metadata.root": {
      package: "acme::ops",
      children: [
        {
          "object.entity": {
            name: "Allocation",
            children: [
              { "source.rdb": { "@table": "allocations" } },
              ...pkFields.map((name) => ({ "field.long": { name, "@required": true } })),
              { "field.string": { name: "label", "@required": true } },
              { "identity.primary": { name: "pk", "@fields": pkFields, "@generation": "assigned" } },
              ...(withGroups
                ? [
                    { "group.views": { name: "create", "@views": [...pkFields, "label"] } },
                    { "group.views": { name: "update", "@views": ["label"] } },
                  ]
                : []),
            ],
          },
        },
      ],
    },
  };
}

async function generateForm(pkFields: string[], withGroups: boolean) {
  const { root, errors } = await new MetaDataLoader().load([
    new InMemoryStringSource(JSON.stringify(makeModel(pkFields, withGroups)), { id: "meta.ops.json" }),
  ]);
  expect(errors).toEqual([]);
  const warnings: string[] = [];
  const files = await formFile().generate({
    entities: root.objects(),
    loadedRoot: root,
    matches: () => true,
    config: { outputLayout: "flat", outDir: "/tmp", extStyle: "none", dbImport: "../db", dialect: "sqlite" },
    renderContext: makeRenderContext({
      outputLayout: "flat",
      dialect: "sqlite",
      loadedRoot: root,
      outDir: "/tmp",
      dbImport: "../db",
      extStyle: "none",
      pkMap: buildPkMap(root),
      relationMap: buildRelationMap(root),
    }),
    warn: (m) => warnings.push(m),
  });
  return { content: files[0]!.content, warnings };
}

describe("composite-PK React form", () => {
  for (const pkFields of [["tenantId", "slotId"], ["tenantId", "regionId", "slotId"]]) {
    test(`whole-form (${pkFields.length}-part key): omits single-id edit, keeps create, emits comment, no warning`, async () => {
      const { content, warnings } = await generateForm(pkFields, true);
      expect(warnings).toEqual([]);
      expect(content).toContain("editable: false");
      expect(content).not.toContain(`pkField: "${pkFields[0]}"`);
      expect(content).not.toContain("const recordKey = props.id");
      expect(content).not.toContain("AllocationUpdateSchema");
      expect(content).toContain("export function AllocationForm(");
      expect(content).toContain("AllocationInsertSchema");
      expect(content).toContain(`Composite primary key (${pkFields.join(", ")})`);
    });

    test(`flat-form (${pkFields.length}-part key): omits single-id edit, keeps create, emits comment, no warning`, async () => {
      const { content, warnings } = await generateForm(pkFields, false);
      expect(warnings).toEqual([]);
      expect(content).not.toContain("AllocationUpdateSchema");
      expect(content).not.toContain("defaultValues?:");
      expect(content).toContain("export function AllocationForm(");
      expect(content).toContain("AllocationInsertSchema");
      expect(content).toContain(`Composite primary key (${pkFields.join(", ")})`);
    });
  }
});

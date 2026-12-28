// Composite primary keys in generated React forms:
//   - A whole form makes no single-id edit and takes no mode, id or defaultValues.
//   - A flat form is host-driven, so it keeps defaultValues and its update validation.
//   - A joined section over a composite-key target is refused.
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

function joinedModel(pkFields: string[]) {
  const model = makeModel(pkFields, false);
  const root = model["metadata.root"];
  const target = root.children[0]!["object.entity"];
  target.children.push({ "group.views": { name: "contact", "@views": ["label"] } } as never);
  root.children.push({
    "object.entity": {
      name: "Booking",
      children: [
        { "source.rdb": { "@table": "bookings" } },
        { "field.long": { name: "id" } },
        { "field.long": { name: "allocationId" } },
        { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
        { "identity.reference": { name: "fkAllocation", "@fields": ["allocationId"], "@references": `Allocation.${pkFields[0]}` } },
        { "relationship.association": { name: "allocation", "@objectRef": "Allocation", "@cardinality": "one" } },
        { "group.views": { name: "update", "@views": ["allocation.contact"] } },
      ],
    },
  } as never);
  return model;
}

type LoadedRoot = Awaited<ReturnType<MetaDataLoader["load"]>>["root"];

async function generate(root: LoadedRoot) {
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

async function generateForm(pkFields: string[], withGroups: boolean) {
  const { root, errors } = await new MetaDataLoader().load([
    new InMemoryStringSource(JSON.stringify(makeModel(pkFields, withGroups)), { id: "meta.ops.json" }),
  ]);
  expect(errors).toEqual([]);
  return generate(root);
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
      expect(content).toContain('extends Omit<WholeFormOptions<AllocationRow>, "mode" | "id" | "defaultValues">');
      expect(content).not.toContain("props.defaultValues");
    });

    test(`flat-form (${pkFields.length}-part key): keeps the host-driven edit`, async () => {
      const { content, warnings } = await generateForm(pkFields, false);
      expect(warnings).toEqual([]);
      expect(content).toContain("AllocationUpdateSchema");
      expect(content).toContain("defaultValues?:");
      expect(content).toContain("AllocationInsertSchema");
    });
  }

  test("refuses a joined section over a three-part-key target, naming the form, entry, target and key", async () => {
    const { root, errors } = await new MetaDataLoader().load([
      new InMemoryStringSource(JSON.stringify(joinedModel(["tenantId", "regionId", "slotId"]))),
    ]);
    expect(errors).toEqual([]);
    await expect(generate(root)).rejects.toThrow(
      /Booking: "update" group entry "allocation\.contact" .*"Allocation".*\(tenantId, regionId, slotId\)/,
    );
  });
});

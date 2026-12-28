import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { MetaDataLoader, canonicalSerializeEffective, screenMap } from "@metaobjectsdev/metadata";
import { buildPlacesDescriptor, buildRecordDescriptor, loadMetaModel } from "../src/index.js";

const REPO_ROOT = resolve(import.meta.dir, "../../../../..");

const RECORD_PARITY_MODEL = JSON.stringify({
  "metadata.root": {
    package: "shop",
    children: [
      {
        "object.entity": {
          name: "Customer",
          "@title": "Client",
          children: [
            { "source.rdb": { "@table": "customers" } },
            { "field.long": { name: "id" } },
            { "field.string": { name: "name", "@required": true } },
            { "field.string": { name: "email" } },
            { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
            { "relationship.association": { name: "orders", "@objectRef": "Order", "@cardinality": "many" } },
            { "group.views": { name: "contact", "@title": "Contact", "@views": ["name", "email"] } },
            { "group.views": { name: "view", "@views": ["name", "email", "orders"] } },
          ],
        },
      },
      {
        "object.entity": {
          name: "Tag",
          children: [
            { "source.rdb": { "@table": "tags" } },
            { "field.long": { name: "id" } },
            { "field.string": { name: "label", "@required": true } },
            { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
          ],
        },
      },
      {
        "object.entity": {
          name: "OrderTag",
          children: [
            { "source.rdb": { "@table": "order_tags" } },
            { "field.long": { name: "orderId", "@required": true } },
            { "field.long": { name: "tagId", "@required": true } },
            { "identity.primary": { name: "pk", "@fields": ["orderId", "tagId"] } },
            { "identity.reference": { name: "fkOrder", "@fields": ["orderId"], "@references": "Order" } },
            { "identity.reference": { name: "fkTag", "@fields": ["tagId"], "@references": "Tag" } },
          ],
        },
      },
      {
        "object.entity": {
          name: "Order",
          children: [
            { "source.rdb": { "@table": "orders" } },
            { "field.long": { name: "id", children: [{ "view.hotlink": { name: "link" } }] } },
            { "field.long": { name: "customerId", "@required": true } },
            { "field.string": { name: "code", "@required": true } },
            { "field.currency": { name: "total", "@currency": "USD" } },
            {
              "field.enum": {
                name: "status",
                "@values": ["open", "shipped"],
                "@default": "open",
                children: [{ "transition.action": { name: "ship", "@from": ["open"], "@to": "shipped" } }],
              },
            },
            { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
            { "identity.reference": { name: "fkCust", "@fields": ["customerId"], "@references": "Customer" } },
            { "relationship.association": { name: "customer", "@objectRef": "Customer", "@cardinality": "one" } },
            { "relationship.association": { name: "tags", "@objectRef": "Tag", "@cardinality": "many", "@through": "OrderTag" } },
            { "group.views": { name: "summary", "@title": "Summary", "@views": ["code", "total"] } },
            { "group.views": { name: "list", "@views": ["id.link", "customerId", "code", "total", "status"] } },
            { "group.views": { name: "view", "@views": ["id", "customerId", "summary", "customer.contact", "tags", "ship", "delete"] } },
          ],
        },
      },
    ],
  },
});

describe("buildRecordDescriptor & buildPlacesDescriptor", () => {
  test("record descriptor matches server recordActionsOf and resolves sections, 1:N, M:N, and to-one group blocks", async () => {
    const { recordActionsOf } = await import(resolve(REPO_ROOT, "server/typescript/packages/codegen-ts/src/screen-actions.ts"));

    const loaded = await MetaDataLoader.fromString(RECORD_PARITY_MODEL, "json", { strict: true });
    expect(loaded.errors).toEqual([]);
    const model = loadMetaModel(canonicalSerializeEffective(loaded.root));

    // Order record: leading fields, nested `summary` section, `customer.contact` to-one group, `tags` M:N related list, and actions matching recordActionsOf.
    const orderRec = buildRecordDescriptor(model, "Order");
    expect(orderRec.path).toBe("/orders");
    expect(orderRec.leadingFields.map((f) => f.field)).toEqual(["id", "customerId"]);
    expect(orderRec.references.map((r) => r.fieldName)).toEqual(["customerId"]);
    expect(orderRec.blocks.map((b) => `${b.kind}:${b.key}`)).toEqual([
      "section:summary",
      "toOneGroup:customer.contact",
      "relatedList:tags",
    ]);

    const toOne = orderRec.blocks[1]!;
    expect(toOne.kind).toBe("toOneGroup");
    if (toOne.kind === "toOneGroup") {
      expect(toOne.fkField).toBe("customerId");
      expect(toOne.targetPath).toBe("/customers");
      expect(toOne.fields.map((f) => f.field)).toEqual(["name", "email"]);
    }

    const m2m = orderRec.relatedLists[0]!;
    expect(m2m).toMatchObject({
      kind: "manyToMany",
      relationName: "tags",
      targetEntity: "Tag",
      targetPath: "/tags",
      sourcePath: "/orders",
      createEntity: "OrderTag",
      createParentField: "orderId",
    });

    // Record actions agree with codegen-ts `recordActionsOf`.
    const serverOrder = loaded.root.objects().find((o) => o.name === "Order")!;
    const genActions = recordActionsOf(serverOrder, loaded.root, () => true, [])!;
    expect(orderRec.actions?.actions.map((a) => ({ name: a.name, method: a.method, path: a.path, opens: a.opens }))).toEqual(
      genActions.actions.map((a: Record<string, unknown>) => ({ name: a.name, method: a.method, path: a.path, opens: a.opens })),
    );

    // Customer 1:N related list omits backRefField `customerId` from its columns.
    const custRec = buildRecordDescriptor(model, "Customer");
    const o2m = custRec.relatedLists[0]!;
    expect(o2m).toMatchObject({
      kind: "oneToMany",
      relationName: "orders",
      targetEntity: "Order",
      backRefField: "customerId",
      createEntity: "Order",
      createParentField: "customerId",
    });
    expect(o2m.columns.map((c) => c.field)).not.toContain("customerId");
  });

  test("places descriptor matches server screenMap places on fixtures/screen-map-conformance/model.json", async () => {
    const raw = readFileSync(resolve(REPO_ROOT, "fixtures/screen-map-conformance/model.json"), "utf8");
    const loaded = await MetaDataLoader.fromString(raw, "json", { strict: true });
    expect(loaded.errors).toEqual([]);
    const model = loadMetaModel(canonicalSerializeEffective(loaded.root));

    const serverMap = screenMap(loaded.root);
    const runtimeMap = buildPlacesDescriptor(model);

    // Same set of places (derived, extra screen groups like Order.brief, written pages, and nested steps).
    const sortByName = <T extends { readonly name: string }>(arr: readonly T[]) =>
      [...arr].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

    expect(
      sortByName(runtimeMap.places).map((p) => ({
        name: p.name, kind: p.kind, parent: p.parent, object: p.object, group: p.group,
      })),
    ).toEqual(
      sortByName(serverMap.places).map((p) => ({
        name: p.name, kind: p.kind, parent: p.parent, object: p.object, group: p.group,
      })),
    );

    // Steps are non-addressable; written pages and derived places are addressable.
    expect(runtimeMap.places.filter((p) => p.kind === "step").every((p) => !p.addressable && p.defaultPath === null)).toBe(true);
    expect(runtimeMap.places.find((p) => p.name === "importOrders")?.hasSteps).toBe(true);
    expect(runtimeMap.places.find((p) => p.name === "today")?.opens).toEqual([
      "Order.list", "Order.brief", "OrderSummary.list", "importOrders",
    ]);
  });
});

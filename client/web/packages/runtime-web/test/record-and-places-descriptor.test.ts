import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  MetaDataLoader, canonicalSerializeEffective, composeRegistry, coreProviders, screenMap,
} from "@metaobjectsdev/metadata";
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

  test("a bare to-one entry is a relationship-labelled hotlink and a reserved action name is no section", async () => {
    const source = JSON.parse(RECORD_PARITY_MODEL);
    const order = source["metadata.root"].children[3]["object.entity"];
    order.children.find((c: { "group.views"?: { name: string } }) => c["group.views"]?.name === "view")["group.views"]["@views"] = ["customer", "update"];
    order.children.push({ "group.views": { name: "update", "@views": ["code"] } });
    const loaded = await MetaDataLoader.fromString(JSON.stringify(source), "json", { strict: true });
    expect(loaded.errors).toEqual([]);

    const record = buildRecordDescriptor(loadMetaModel(canonicalSerializeEffective(loaded.root)), "Order");

    expect(record.leadingFields).toMatchObject([
      { key: "customer", field: "customerId", label: "Customer", view: "hotlink", link: true, reference: { entity: "Customer", path: "/customers" } },
    ]);
    expect(record.references.map((r) => r.fieldName)).toEqual(["customerId"]);
    expect(record.blocks).toEqual([]);
  });

  test("places paths, addressability and step arrows match the generated screens", async () => {
    const { screensPlacesModelOf } = await import(resolve(REPO_ROOT, "server/typescript/packages/codegen-ts/src/screens-places-walk.ts"));
    const page = (pkg: string, name: string, extra: Record<string, unknown> = {}) => ({ "place.page": { name, package: pkg, ...extra } });
    const source = JSON.stringify({
      "metadata.root": {
        children: [
          {
            "object.entity": {
              package: "shop",
              name: "Item",
              children: [
                { "source.rdb": { "@table": "items" } },
                { "field.long": { name: "id" } },
                { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
                { "group.views": { name: "list", "@views": ["id"] } },
                { "group.views": { name: "view", "@views": ["id"] } },
                { "group.views": { name: "create", "@views": ["id"] } },
                { "group.views": { name: "recent", extends: "Item.list", "@views": ["id"] } },
                { "group.views": { name: "brief", extends: "Item.view", "@views": ["id"] } },
                { "group.views": { name: "quick", extends: "Item.create", "@views": ["id"] } },
              ],
            },
          },
          page("shop", "home", { "@opens": ["wizard", "report"] }),
          page("shop", "report"),
          page("other", "report"),
          page("shop", "wizard", { "@opens": ["report"], children: [{ "place.page": { name: "pick", "@opens": ["report"] } }] }),
          { "system.software": { name: "Shop", children: [{ "app.client": { name: "web", "@shell": "home" } }] } },
        ],
      },
    });
    const loaded = await MetaDataLoader.fromString(source, "json", { strict: true, registry: composeRegistry(coreProviders) });
    expect(loaded.errors).toEqual([]);

    const serverModel = screensPlacesModelOf(loaded.root);
    const runtime = buildPlacesDescriptor(loadMetaModel(canonicalSerializeEffective(loaded.root)));
    expect(
      runtime.places.map((p) => ({ name: p.name, title: p.title, addressable: p.addressable, defaultPath: p.defaultPath })),
    ).toEqual(
      serverModel.places.map((p: { name: string; defaultTitle: string; addressable: boolean; defaultPath: string | null }) => ({
        name: p.name, title: p.defaultTitle, addressable: p.addressable, defaultPath: p.defaultPath,
      })),
    );
    expect(runtime.arrows).toEqual(screenMap(loaded.root).arrows);
    // Wizard pages (hasSteps: true) never recurse into menu children, even when they also declare @opens.
    const homeFrame = runtime.frames.find((f) => f.framePlace === "home")!;
    expect(homeFrame.items.find((i) => i.place === "wizard")?.children).toEqual([]);
    expect(homeFrame.items).toEqual(serverModel.frames.find((f: { framePlace: string }) => f.framePlace === "home")!.items);
  });

  test("ungrouped record selects record-context view and toOneGroup prefers group title over relationship title", async () => {
    const source = JSON.stringify({
      "metadata.root": {
        package: "shop",
        children: [
          {
            "object.entity": {
              name: "Buyer",
              children: [
                { "source.rdb": { "@table": "buyers" } },
                { "field.long": { name: "id" } },
                {
                  "field.string": {
                    name: "bio",
                    children: [
                      { "view.textarea": { name: "form", "@title": "Edit Bio" } },
                      { "view.text": { name: "record", "@title": "Profile Bio" } },
                    ],
                  },
                },
                { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
                { "group.views": { name: "card", "@title": "Buyer Card", "@views": ["bio"] } },
              ],
            },
          },
          {
            "object.entity": {
              name: "Invoice",
              children: [
                { "source.rdb": { "@table": "invoices" } },
                { "field.long": { name: "id" } },
                { "field.long": { name: "buyerId" } },
                { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
                { "identity.reference": { name: "fkBuyer", "@fields": ["buyerId"], "@references": "Buyer" } },
                { "relationship.association": { name: "buyer", "@title": "Rel Buyer", "@objectRef": "Buyer", "@cardinality": "one" } },
                { "group.views": { name: "view", "@views": ["id", "buyer.card"] } },
              ],
            },
          },
        ],
      },
    });
    const loaded = await MetaDataLoader.fromString(source, "json", { strict: true });
    expect(loaded.errors).toEqual([]);
    const model = loadMetaModel(canonicalSerializeEffective(loaded.root));

    // Ungrouped Buyer picks the `record`-named view rather than `form`.
    const buyerRec = buildRecordDescriptor(model, "Buyer");
    const bioField = buyerRec.leadingFields.find((f) => f.field === "bio")!;
    expect(bioField.view).toBe("text");
    expect(bioField.label).toBe("Profile Bio");

    // Invoice toOneGroup picks group `@title` ("Buyer Card") over relationship `@title` ("Rel Buyer").
    const invoiceRec = buildRecordDescriptor(model, "Invoice");
    const toOne = invoiceRec.blocks.find((b) => b.kind === "toOneGroup")!;
    expect(toOne.kind === "toOneGroup" && toOne.title).toBe("Buyer Card");
  });

  test("places descriptor matches server screenMap places on fixtures/screen-map-conformance/model.json", async () => {
    const raw = readFileSync(resolve(REPO_ROOT, "fixtures/screen-map-conformance/model.json"), "utf8");
    const loaded = await MetaDataLoader.fromString(raw, "json", { strict: true });
    expect(loaded.errors).toEqual([]);
    const model = loadMetaModel(canonicalSerializeEffective(loaded.root));

    const serverMap = screenMap(loaded.root);
    const runtimeMap = buildPlacesDescriptor(model);

    // Exact parity with `screenMap(root)` on both places and arrows (free + written, canonical order).
    expect(
      runtimeMap.places.map((p) => ({
        name: p.name, kind: p.kind, parent: p.parent, object: p.object, group: p.group,
      })),
    ).toEqual(
      serverMap.places.map((p) => ({
        name: p.name, kind: p.kind, parent: p.parent, object: p.object, group: p.group,
      })),
    );
    expect(runtimeMap.arrows).toEqual(serverMap.arrows);

    // Steps are non-addressable; written pages and derived places are addressable.
    expect(runtimeMap.places.filter((p) => p.kind === "step").every((p) => !p.addressable && p.defaultPath === null)).toBe(true);
    expect(runtimeMap.places.find((p) => p.name === "importOrders")?.hasSteps).toBe(true);
    expect(runtimeMap.places.find((p) => p.name === "today")?.opens).toEqual([
      "Order.list", "Order.brief", "OrderSummary.list", "importOrders",
    ]);
  });
});

import { describe, test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { canonicalSerializeEffective, canonicalSerialize, MetaDataLoader, TYPE_OBJECT, TYPE_FIELD, TYPE_METADATA, SUBTYPE_ROOT, TYPE_SUBTYPE_SEPARATOR, RESERVED_KEY_CHILDREN } from "@metaobjectsdev/metadata";
import { OBJECT_SUBTYPE_ENTITY, FIELD_SUBTYPE_STRING } from "@metaobjectsdev/metadata/constants";
import { META_ROUTE_PATH, metaDocsJson, metaJson } from "../src/meta-endpoint.js";
import { loadTestModel } from "./helpers/load-test-model.js";

describe("meta-endpoint", () => {
  test("the route path is the cross-port contract value", () => {
    expect(META_ROUTE_PATH).toBe("/_meta");
  });

  test("metaJson returns the EFFECTIVE canonical serialization", async () => {
    const root = await loadTestModel();
    expect(metaJson(root)).toBe(canonicalSerializeEffective(root));
  });

  test("metaJson inlines a member inherited via extends (effective ≠ raw)", async () => {
    const root = await loadTestModel();

    // The effective form materializes the super-chain merge, so inherited
    // fields (like createdAt from BaseEntity) appear in Subscriber's children.
    // The raw form does not inline inherited members. This test verifies that
    // metaJson calls canonicalSerializeEffective, not canonicalSerialize.

    const effectiveStr = metaJson(root);
    const rawStr = canonicalSerialize(root);
    const effectiveParsed = JSON.parse(effectiveStr) as Record<string, unknown>;
    const rawParsed = JSON.parse(rawStr) as Record<string, unknown>;

    // Helper to find entity by name and get its children array
    const getEntityChildren = (model: Record<string, unknown>, entityName: string) => {
      const metadataRootKey = `${TYPE_METADATA}${TYPE_SUBTYPE_SEPARATOR}${SUBTYPE_ROOT}`;
      const objectEntityKey = `${TYPE_OBJECT}${TYPE_SUBTYPE_SEPARATOR}${OBJECT_SUBTYPE_ENTITY}`;

      const rootNode = model[metadataRootKey] as Record<string, unknown>;
      const children = rootNode[RESERVED_KEY_CHILDREN] as Array<Record<string, Record<string, unknown>>>;
      const entityObj = children.find(c => {
        const entity = c[objectEntityKey];
        return entity && entity.name === entityName;
      });
      if (!entityObj) return [];
      const entity = entityObj[objectEntityKey];
      if (!entity || typeof entity !== "object") return [];
      return ((entity as Record<string, unknown>)[RESERVED_KEY_CHILDREN] || []) as Array<Record<string, Record<string, unknown>>>;
    };

    const effectiveSubscriberChildren = getEntityChildren(effectiveParsed, "Subscriber");
    const rawSubscriberChildren = getEntityChildren(rawParsed, "Subscriber");

    // Effective form should have createdAt (inherited from BaseEntity)
    const fieldStringKey = `${TYPE_FIELD}${TYPE_SUBTYPE_SEPARATOR}${FIELD_SUBTYPE_STRING}`;
    const effectiveHasCreatedAt = effectiveSubscriberChildren.some(c => {
      const fieldObj = c[fieldStringKey];
      return fieldObj && fieldObj.name === "createdAt";
    });
    expect(effectiveHasCreatedAt, "effective Subscriber should inherit createdAt").toBe(true);

    // Raw form should NOT have createdAt (only direct children: email)
    const rawHasCreatedAt = rawSubscriberChildren.some(c => {
      const fieldObj = c[fieldStringKey];
      return fieldObj && fieldObj.name === "createdAt";
    });
    expect(rawHasCreatedAt, "raw Subscriber should not have createdAt").toBe(false);
  });

  test("metaJson and metaDocsJson serve written, inherited and replaced group.views and view validators", async () => {
    const dir = resolve(import.meta.dir, "../../../../../fixtures/explorer-conformance/groups");
    const loaded = await MetaDataLoader.fromDirectory(resolve(dir, "project/metaobjects"), { strict: true });
    expect(loaded.errors).toEqual([]);

    const meta = JSON.parse(metaJson(loaded.root)) as Record<string, unknown>;
    const rootNode = meta["metadata.root"] as { children: Array<Record<string, Record<string, unknown>>> };
    const findEntity = (name: string) =>
      rootNode.children.find((c) => c["object.entity"]?.name === name)?.["object.entity"] as {
        children: Array<Record<string, Record<string, unknown>>>;
      };

    const orderGroups = findEntity("Order").children
      .filter((c) => c["group.views"] !== undefined)
      .map((c) => ({ name: c["group.views"]!.name, views: c["group.views"]!["@views"] }));
    expect(orderGroups).toEqual([
      { name: "stamps", views: ["createdAt", "updatedAt"] },
      { name: "list", views: ["id", "id.link", "orderNumber", "email"] },
      { name: "create", views: ["id", "orderNumber", "customerId", "email.entry", "notes", "secretToken"] },
      { name: "update", views: ["orderNumber", "email.entry", "updatedAt"] },
    ]);

    const extendedGroups = findEntity("OrderExtended").children
      .filter((c) => c["group.views"] !== undefined)
      .map((c) => ({ name: c["group.views"]!.name, views: c["group.views"]!["@views"] }));
    expect(extendedGroups.find((g) => g.name === "update")?.views).toEqual(["email.entry", "customerName"]);
    expect(extendedGroups.find((g) => g.name === "brief")?.views).toEqual(["id", "id.link", "orderNumber", "email"]);

    // Control entity with no groups carries no synthesized default groups.
    const tagGroups = findEntity("Tag").children.filter((c) => c["group.views"] !== undefined);
    expect(tagGroups).toEqual([]);

    // /_meta/docs reproduces the shared explorer-conformance/groups expected view byte for byte.
    expect(metaDocsJson(loaded.root)).toBe(readFileSync(resolve(dir, "expected.json"), "utf8"));
  });

  test("metaJson serves screens nodes (group.views, @views, place.page, @opens, steps) on screen-map-conformance", async () => {
    const modelPath = resolve(import.meta.dir, "../../../../../fixtures/screen-map-conformance/model.json");
    const loaded = await MetaDataLoader.fromString(readFileSync(modelPath, "utf8"), "json", { strict: true });
    expect(loaded.errors).toEqual([]);

    const served = metaJson(loaded.root);
    expect(served).toBe(canonicalSerializeEffective(loaded.root));
    const parsed = JSON.parse(served) as { "metadata.root": { children: Array<Record<string, Record<string, unknown>>> } };
    const top = parsed["metadata.root"].children;

    const order = top.find((c) => c["object.entity"]?.name === "Order")!["object.entity"] as {
      children: Array<Record<string, Record<string, unknown>>>;
    };
    const groups = order.children
      .filter((c) => c["group.views"] !== undefined)
      .map((c) => ({ name: c["group.views"]!.name, views: c["group.views"]!["@views"] }));
    expect(groups).toEqual([
      { name: "stamps", views: ["id"] },
      { name: "list", views: ["id", "id.link", "orderNumber.open", "customerId", "email.customer", "externalUrl", "importOrders"] },
      { name: "brief", views: ["id", "orderNumber.open", "extras"] },
      { name: "extras", views: ["customer", "importOrders", "refund"] },
    ]);

    const places = top.filter((c) => c["place.page"] !== undefined).map((c) => c["place.page"]!);
    expect(places.map((p) => p.name)).toEqual(["create", "today", "customer", "importOrders"]);
    expect(places.find((p) => p.name === "today")!["@opens"]).toEqual([
      "Order.list", "Order.brief", "OrderSummary.list", "importOrders",
    ]);
    const steps = (places.find((p) => p.name === "importOrders")!.children as Array<Record<string, Record<string, unknown>>>)
      .map((c) => c["place.page"]!.name);
    expect(steps).toEqual(["importUpload", "importCheck", "importDone"]);
  });
});

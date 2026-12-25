// Unit and shared-corpus tests for the screens places/flows vocabulary:
//   - `place.page` (written `place`), nested steps, `@title`, `@opens`
//   - `@opens` on `view.hotlink` (including short form), `operation.command`, `transition.action`
//   - `ERR_PLACE_UNRESOLVED` (missing place, abstract object, sourceless object, projection create/update,
//     non-screen section group)
//   - place name as an entry of a group's `@views` (only when object has no field/relationship/group/action)
//   - `screenMap(root)` against the shared cross-port fixture `fixtures/screen-map-conformance/`
//   - coexistence with an application's own `page.*` provider

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  MetaDataLoader,
  InMemoryStringSource,
  MetaData,
  MetaPlace,
  TypeId,
  composeRegistry,
  coreProviders,
  groupViews,
  screenMap,
  TYPE_METADATA,
  SUBTYPE_ROOT,
  TYPE_ATTR,
  CHILD_RULE_WILDCARD,
  ATTR_SUBTYPE_STRING,
  type MetaDataTypeProvider,
} from "../src/index.js";

const REPO_ROOT = join(import.meta.dir, "../../../../..");

function errorCodes(errors: readonly Error[]): (string | undefined)[] {
  return errors.map((e) => (e as Error & { code?: string }).code);
}

class AppOwnPageNode extends MetaData {}

async function loadYaml(yaml: string, extraProviders: readonly MetaDataTypeProvider[] = []) {
  const loader = new MetaDataLoader({
    registry: composeRegistry([...coreProviders, ...extraProviders]),
    strict: true,
  });
  return loader.load([new InMemoryStringSource(yaml, { id: "model.yaml", format: "yaml" })]);
}

describe("screens places vocabulary — place.page, @opens, ERR_PLACE_UNRESOLVED, screenMap", () => {
  test("shared cross-port screen-map conformance fixture matches expected places and arrows exactly", async () => {
    const dir = join(REPO_ROOT, "fixtures/screen-map-conformance");
    const modelJson = readFileSync(join(dir, "model.json"), "utf8");
    const expected = JSON.parse(readFileSync(join(dir, "expected.json"), "utf8"));

    const loader = new MetaDataLoader({ registry: composeRegistry(coreProviders), strict: true });
    const res = await loader.load([
      new InMemoryStringSource(modelJson, { id: "model.json", format: "json" }),
    ]);
    expect(res.errors).toEqual([]);
    expect(screenMap(res.root)).toEqual(expected);
  });

  test("MetaPlace exposes opens() and nested steps()", async () => {
    const res = await loadYaml(`
metadata.root:
  package: shop
  children:
    - object.entity:
        name: Order
        children:
          - source.rdb: { table: orders }
          - field.long: id
          - identity.primary: { name: pk, fields: [id], generation: increment }
    - place:
        name: importOrders
        title: Import orders
        children:
          - place: { name: importUpload, title: Choose a file, opens: [importCheck] }
          - place: { name: importCheck, title: Check the rows, opens: [Order.list] }
`);
    expect(res.errors).toEqual([]);
    const place = res.root.childrenOfType("place")[0];
    expect(place).toBeInstanceOf(MetaPlace);
    const mp = place as MetaPlace;
    expect(mp.name).toBe("importOrders");
    expect(mp.opens()).toEqual([]);
    expect(mp.steps().map((s) => s.name)).toEqual(["importUpload", "importCheck"]);
    expect(mp.steps()[0]!.opens()).toEqual(["importCheck"]);
  });

  test("ERR_PLACE_UNRESOLVED for missing place, abstract object, sourceless object, projection update, and section group", async () => {
    const res = await loadYaml(`
metadata.root:
  package: demo
  children:
    - object.entity:
        name: Base
        abstract: true
        children:
          - field.long: id
          - identity.primary: { name: pk, fields: [id], generation: increment }
    - object.entity:
        name: NoStore
        children:
          - field.long: id
          - identity.primary: { name: pk, fields: [id], generation: increment }
    - object.entity:
        name: Order
        extends: Base
        children:
          - source.rdb: { table: orders }
          - field.string:
              name: code
              children:
                - view.hotlink: { name: bad, opens: missingLink }
          - group: { name: stamps, views: [id] }
    - object.projection:
        name: OrderSummary
        children:
          - source.rdb: { kind: view, view: v_orders }
          - field.long: { name: id, extends: Order.id }
          - identity.primary: { name: pk, extends: Order.pk }
    - place:
        name: today
        opens: [nowhere, Base.list, NoStore.list, OrderSummary.create, OrderSummary.update, Order.stamps, Order.choice]
`);
    expect(errorCodes(res.errors)).toEqual([
      "ERR_PLACE_UNRESOLVED",
      "ERR_PLACE_UNRESOLVED",
      "ERR_PLACE_UNRESOLVED",
      "ERR_PLACE_UNRESOLVED",
      "ERR_PLACE_UNRESOLVED",
      "ERR_PLACE_UNRESOLVED",
      "ERR_PLACE_UNRESOLVED",
      "ERR_PLACE_UNRESOLVED",
    ]);
    expect(res.errors[0]!.message).toBe(
      'place "today" opens "nowhere", which does not resolve to any place',
    );
    expect(res.errors[1]!.message).toBe(
      'place "today" opens "Base.list", which does not resolve — "Base" is abstract and has no places',
    );
    expect(res.errors[2]!.message).toBe(
      'place "today" opens "NoStore.list", which does not resolve — "NoStore" has no store and has no places',
    );
    expect(res.errors[3]!.message).toBe(
      'place "today" opens "OrderSummary.create", which does not resolve — "OrderSummary" has no place "create"',
    );
    expect(res.errors[4]!.message).toBe(
      'place "today" opens "OrderSummary.update", which does not resolve — "OrderSummary" has no place "update"',
    );
    expect(res.errors[5]!.message).toBe(
      'place "today" opens "Order.stamps", which does not resolve — "Order" has no place "stamps"',
    );
    expect(res.errors[6]!.message).toBe(
      'place "today" opens "Order.choice", which does not resolve — "Order" has no place "choice"',
    );
    expect(res.errors[7]!.message).toBe(
      'view "code.bad" on "Order" opens "missingLink", which does not resolve to any place',
    );
  });

  test("group @views place entry only resolves when the object has no field, relationship, group or action of that name", async () => {
    const res = await loadYaml(`
metadata.root:
  package: demo
  children:
    - object.entity:
        name: Customer
        children:
          - source.rdb: { table: customers }
          - field.long: id
          - identity.primary: { name: pk, fields: [id], generation: increment }
    - object.entity:
        name: Order
        children:
          - source.rdb: { table: orders }
          - field.long: id
          - identity.primary: { name: pk, fields: [id], generation: increment }
          - field.long: customerId
          - identity.reference: { name: fkCustomer, fields: [customerId], references: Customer }
          - relationship.association: { name: customer, objectRef: Customer, cardinality: one }
          - field.string: summary
          - group: { name: stamps, views: [id] }
          - group: { name: list, views: [id, summary, importOrders] }
    - place: { name: summary, title: Summary, opens: [Order.list] }
    - place: { name: customer, title: Customer page, opens: [Order.list] }
    - place: { name: stamps, title: Stamps page, opens: [Order.list] }
    - place: { name: importOrders, title: Import orders, opens: [Order.list] }
`);
    expect(res.errors).toEqual([]);
    const map = screenMap(res.root);
    // `summary` resolved to Order's field, NOT the place `summary`, so no Order.list -> summary arrow.
    expect(map.arrows.some((a) => a.from === "Order.list" && a.to === "summary")).toBe(false);
    // `importOrders` resolved to the written place, so Order.list -> importOrders (written) IS emitted.
    expect(
      map.arrows.some((a) => a.from === "Order.list" && a.to === "importOrders" && a.kind === "written"),
    ).toBe(true);

    // If a group names `customer` (relationship), `stamps` (section group), or `delete` (action),
    // the object's own member wins without ambiguity and the written places of the same names
    // must NOT shadow them or produce written place-button arrows.
    const shadowed = await loadYaml(`
metadata.root:
  package: demo
  children:
    - object.entity:
        name: Customer
        children:
          - source.rdb: { table: customers }
          - field.long: id
          - identity.primary: { name: pk, fields: [id], generation: increment }
    - object.entity:
        name: Order
        children:
          - source.rdb: { table: orders }
          - field.long: id
          - identity.primary: { name: pk, fields: [id], generation: increment }
          - field.long: customerId
          - identity.reference: { name: fkCustomer, fields: [customerId], references: Customer }
          - relationship.association: { name: customer, objectRef: Customer, cardinality: one }
          - group: { name: stamps, views: [id] }
          - group: { name: list, views: [customer, stamps, delete] }
    - place: { name: customer, opens: [Order.list] }
    - place: { name: stamps, opens: [Order.list] }
    - place: { name: delete, opens: [Order.list] }
`);
    expect(shadowed.errors).toEqual([]);
    const order = shadowed.root.children().find((c) => c.name === "Order")!;
    expect(groupViews(order, "list").map((e) => `${e.text}:${e.kind}`)).toEqual([
      "customer:relationship",
      "id:field",
      "delete:action",
    ]);
    const shadowedMap = screenMap(shadowed.root);
    for (const name of ["customer", "stamps", "delete"]) {
      expect(
        shadowedMap.arrows.some((a) => a.from === "Order.list" && a.to === name && a.kind === "written"),
      ).toBe(false);
    }
  });

  test("an application's own page.* vocabulary loads untouched beside place.page", async () => {
    const appOwnPageProvider: MetaDataTypeProvider = {
      id: "test-app-own-page",
      dependencies: ["metaobjects-core-types"],
      registerTypes(registry) {
        registry.register({
          typeId: new TypeId("page", "summary"),
          description: "App-owned board page.",
          factory: (typeId, name) => new AppOwnPageNode(typeId, name),
          childRules: [
            { childType: TYPE_ATTR, childSubType: CHILD_RULE_WILDCARD, childName: CHILD_RULE_WILDCARD },
          ],
          attributes: [
            { name: "layout", valueType: ATTR_SUBTYPE_STRING, required: false, description: "Board layout." },
          ],
        });
        registry.extend(TYPE_METADATA, SUBTYPE_ROOT, {
          childRules: [
            { childType: "page", childSubType: CHILD_RULE_WILDCARD, childName: CHILD_RULE_WILDCARD, min: 0, max: null },
          ],
        });
      },
    };

    const res = await loadYaml(
      `
metadata.root:
  package: app
  children:
    - page.summary: { name: board, layout: grid }
    - place: { name: board, title: Today board }
`,
      [appOwnPageProvider],
    );
    expect(res.errors).toEqual([]);
    expect(res.root.childrenOfType("page").map((p) => p.name)).toEqual(["board"]);
    expect(res.root.childrenOfType("place").map((p) => p.name)).toEqual(["board"]);
  });

  test("abstract base with short-form link view opens: view loads cleanly and derives arrows on drawn subclasses", async () => {
    const res = await loadYaml(`
metadata.root:
  package: shop
  children:
    - object.entity:
        name: Tracked
        abstract: true
        children:
          - field.long: id
          - identity.primary: { name: pk, fields: [id], generation: increment }
          - field.string:
              name: title
              children:
                - view.hotlink: { name: open, opens: view }
    - object.entity:
        name: Order
        extends: Tracked
        children:
          - source.rdb: { table: orders }
    - object.value:
        name: OrderDto
        children:
          - field.string: { name: title, extends: Order.title }
`);
    expect(res.errors).toEqual([]);
    const map = screenMap(res.root);
    expect(map.places.map((p) => p.name)).toEqual([
      "Order.create",
      "Order.list",
      "Order.update",
      "Order.view",
    ]);
    expect(
      map.arrows.some((a) => a.from === "Order.list" && a.to === "Order.view" && a.kind === "written"),
    ).toBe(true);
  });
});

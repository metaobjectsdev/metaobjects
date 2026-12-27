// Behaviour tests for ADR-0075 build 5:
//   - relationship, relationship.group, nested section group, and action entries
//     (transition.action, operation.command, create/update/delete)
//   - groupViews(object, name) opening sections in place with kind + resolved targets
//   - groupSettableFields(object, mode) counting fields inside sections
//   - @confirm on operation.command and transition.action
//   - to-many entry inside create/update allowed by loader
//   - ERR_GROUP_VIEW_UNRESOLVED, ERR_GROUP_VIEW_AMBIGUOUS, ERR_GROUP_NESTING_CYCLE

import { describe, expect, test } from "bun:test";
import {
  MetaDataLoader,
  InMemoryStringSource,
  ParseError,
  composeRegistry,
  coreProviders,
  groupViews,
  groupSettableFields,
  ACTION_ATTR_CONFIRM,
  type MetaObject,
} from "../src/index.js";

function errorCodes(errors: readonly Error[]): (string | undefined)[] {
  return errors.map((e) => (e instanceof ParseError ? e.code : undefined));
}

async function loadYaml(yaml: string, strict = true) {
  const loader = new MetaDataLoader({ registry: composeRegistry(coreProviders), strict });
  return loader.load([new InMemoryStringSource(yaml, { id: "model.yaml", format: "yaml" })]);
}

function getObj(root: { objects(): MetaObject[] }, name: string): MetaObject {
  const obj = root.objects().find((o) => o.name === name);
  if (!obj) throw new Error(`object "${name}" not found`);
  return obj;
}

const SHOP_MODEL = `
metadata.root:
  package: shop
  children:
    - object.entity:
        name: Customer
        children:
          - source.rdb: { name: tbl, table: customers }
          - field.long: id
          - identity.primary: { name: pk, fields: [id], generation: increment }
          - field.string: { name: name, required: true }
          - field.string: email
          - group: { name: contact, title: Contact, views: [name, email] }
    - object.entity:
        name: LineItem
        children:
          - source.rdb: { name: tbl, table: line_items }
          - field.long: id
          - identity.primary: { name: pk, fields: [id], generation: increment }
          - field.long: orderId
          - identity.reference: { name: fkOrder, fields: [orderId], references: Order }
          - field.string: sku
          - group: { name: brief, views: [sku] }
    - object.entity:
        name: Order
        children:
          - source.rdb: { name: tbl, table: orders }
          - field.long: id
          - identity.primary: { name: pk, fields: [id], generation: increment }
          - field.string: { name: orderNumber, required: true, mutability: writeOnce }
          - field.long: customerId
          - identity.reference: { name: fkCustomer, fields: [customerId], references: Customer }
          - field.string: notes
          - field.timestamp: { name: createdAt, autoSet: onCreate }
          - field.timestamp: { name: updatedAt, autoSet: onUpdate }
          - field.enum:
              name: status
              values: [draft, placed, shipped, cancelled]
              default: draft
              children:
                - transition.action: { name: ship, from: [placed], to: shipped }
                - transition.action: { name: cancel, from: [draft, placed], to: cancelled, confirm: true }
          - relationship.association: { name: customer, objectRef: Customer, cardinality: one }
          - relationship.composition: { name: items, objectRef: LineItem, cardinality: many }
          - group: { name: core, title: Core, views: [orderNumber, customerId] }
          - group: { name: stamps, title: Timestamps, views: [createdAt, updatedAt] }
          - group: { name: details, title: Details, views: [core, notes] }
          - group: { name: list, views: [id, core, customer, ship, cancel, refund, create] }
          - group: { name: view, views: [details, stamps, customer.contact, items, items.brief, update, delete] }
          - group: { name: create, views: [core, notes, items] }
          - group: { name: update, views: [details, orderNumber, stamps, customer.contact, items, ship] }
    - object.entity:
        name: OrderExtended
        extends: Order
        children:
          - source.rdb: { name: tbl, role: primary, table: orders }
          - source.rdb: { name: readView, role: replica, kind: view, view: v_order_extended }
          - field.string:
              name: customerName
              children:
                - origin.passthrough: { name: fromCustomer, from: Customer.name, via: Order.customer }
          - group: { name: list, views: [id, customerName, stamps, ship, cancel, refund, create] }
    - api.operational:
        name: shopApi
        children:
          - operation.command: { name: cancel, objectRef: Order, transitions: [cancel], confirm: true }
          - operation.command: { name: refund, objectRef: Order, confirm: true }
`;

describe("screens four words — relationships, sections, actions, @confirm", () => {
  test("groupViews opens sections in place and reports kind and resolved target for every entry", async () => {
    const res = await loadYaml(SHOP_MODEL);
    expect(res.errors).toEqual([]);

    const order = getObj(res.root, "Order");
    const list = groupViews(order, "list");
    expect(
      list.map((e) => ({
        text: e.text,
        kind: e.kind,
        target:
          e.field?.name ??
          (e.relationship && e.targetGroup
            ? `${e.relationship.name}.${e.targetGroup.name}`
            : e.relationship?.name) ??
          e.action?.name ??
          e.actionKind,
        actionKind: e.actionKind,
        section: e.section?.name,
      })),
    ).toEqual([
      { text: "id", kind: "field", target: "id", actionKind: undefined, section: undefined },
      { text: "orderNumber", kind: "field", target: "orderNumber", actionKind: undefined, section: "core" },
      { text: "customerId", kind: "field", target: "customerId", actionKind: undefined, section: "core" },
      { text: "customer", kind: "relationship", target: "customer", actionKind: undefined, section: undefined },
      { text: "ship", kind: "action", target: "ship", actionKind: "transition", section: undefined },
      // `cancel` command claims `cancel` transition: resolves unambiguously to the command.
      { text: "cancel", kind: "action", target: "cancel", actionKind: "command", section: undefined },
      { text: "refund", kind: "action", target: "refund", actionKind: "command", section: undefined },
      { text: "create", kind: "action", target: "builtin", actionKind: "builtin", section: undefined },
    ]);

    // @confirm readable on resolved action nodes.
    const cancelEntry = list.find((e) => e.text === "cancel")!;
    expect(cancelEntry.action?.attr(ACTION_ATTR_CONFIRM)).toBe(true);
    const shipEntry = list.find((e) => e.text === "ship")!;
    expect(shipEntry.action?.attr(ACTION_ATTR_CONFIRM)).toBeUndefined();
    const refundEntry = list.find((e) => e.text === "refund")!;
    expect(refundEntry.action?.attr(ACTION_ATTR_CONFIRM)).toBe(true);

    // Nested-within-nested section (`view -> details -> core`) + relationship.group + built-in update/delete.
    const view = groupViews(order, "view");
    expect(view.map((e) => [e.text, e.kind, e.section?.name])).toEqual([
      ["orderNumber", "field", "core"],
      ["customerId", "field", "core"],
      ["notes", "field", "details"],
      ["createdAt", "field", "stamps"],
      ["updatedAt", "field", "stamps"],
      ["customer.contact", "relationshipGroup", undefined],
      ["items", "relationship", undefined],
      ["items.brief", "relationshipGroup", undefined],
      ["update", "action", undefined],
      ["delete", "action", undefined],
    ]);
    const relGroup = view.find((e) => e.text === "customer.contact")!;
    expect(relGroup.relationship?.name).toBe("customer");
    expect(relGroup.targetGroup?.name).toBe("contact");
    expect(relGroup.targetGroup?.parent?.name).toBe("Customer");

    // Extended entity inherits base relationships, sections, transitions, and commands.
    const ext = getObj(res.root, "OrderExtended");
    const extList = groupViews(ext, "list");
    expect(extList.map((e) => [e.text, e.kind, e.actionKind])).toEqual([
      ["id", "field", undefined],
      ["customerName", "field", undefined],
      ["createdAt", "field", undefined],
      ["updatedAt", "field", undefined],
      ["ship", "action", "transition"],
      ["cancel", "action", "command"],
      ["refund", "action", "command"],
      ["create", "action", "builtin"],
    ]);
  });

  test("groupSettableFields counts fields inside sections, deduplicates, excludes non-fields/non-settables, and allows to-many in create/update", async () => {
    const res = await loadYaml(SHOP_MODEL);
    expect(res.errors).toEqual([]);
    const order = getObj(res.root, "Order");

    // `create` has `core` ([orderNumber, customerId]), `notes`, and to-many `items` (loaded without error).
    expect(groupSettableFields(order, "create").map((f) => f.name)).toEqual([
      "orderNumber",
      "customerId",
      "notes",
    ]);
    // `update` has `details` (`core` + `notes`), repeated `orderNumber` (writeOnce -> excluded on update),
    // `stamps` (autoSet -> excluded), `customer.contact` (relationshipGroup -> excluded), `items`, `ship`.
    expect(groupSettableFields(order, "update").map((f) => f.name)).toEqual([
      "customerId",
      "notes",
    ]);
  });

  test("ERR_GROUP_VIEW_AMBIGUOUS and ERR_GROUP_NESTING_CYCLE", async () => {
    const ambig = await loadYaml(`
metadata.root:
  package: demo
  children:
    - object.entity:
        name: Order
        children:
          - field.long: id
          - field.string: stamps
          - group: { name: stamps, views: [id] }
          - group: { name: list, views: [stamps] }
`);
    expect(errorCodes(ambig.errors)).toEqual(["ERR_GROUP_VIEW_AMBIGUOUS"]);
    expect(ambig.errors[0]!.message).toContain('field "stamps", group "stamps"');

    const cycle = await loadYaml(`
metadata.root:
  package: demo
  children:
    - object.entity:
        name: Order
        children:
          - field.long: id
          - group: { name: a, views: [b] }
          - group: { name: b, views: [a] }
`);
    expect(errorCodes(cycle.errors)).toEqual(["ERR_GROUP_NESTING_CYCLE"]);
    expect(cycle.errors[0]!.message).toContain("Order.a -> Order.b -> Order.a");
  });

  test("@confirm rejects non-boolean on operation.command and is unknown on operation.query", async () => {
    const loader = new MetaDataLoader({ registry: composeRegistry(coreProviders), strict: true });
    const badCommand = await loader.load([
      new InMemoryStringSource(
        JSON.stringify({
          "metadata.root": {
            package: "demo",
            children: [
              {
                "object.entity": {
                  name: "Order",
                  children: [{ "field.long": { name: "id" } }],
                },
              },
              {
                "api.operational": {
                  name: "shopApi",
                  children: [
                    { "operation.command": { name: "refund", "@objectRef": "Order", "@confirm": "yes" } },
                  ],
                },
              },
            ],
          },
        }),
        { id: "bad-cmd.json", format: "json" },
      ),
    ]);
    expect(errorCodes(badCommand.errors)).toEqual(["ERR_BAD_ATTR_VALUE"]);

    const badQuery = await loadYaml(`
metadata.root:
  package: demo
  children:
    - object.entity:
        name: Order
        children:
          - field.long: id
    - api.operational:
        name: shopApi
        children:
          - operation.query: { name: findOrders, objectRef: Order, confirm: true }
`);
    expect(errorCodes(badQuery.errors)).toEqual(["ERR_UNKNOWN_ATTR"]);
  });
});

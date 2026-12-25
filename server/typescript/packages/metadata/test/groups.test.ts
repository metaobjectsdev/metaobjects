// Unit tests for the screens view-groups vocabulary (ADR-0075):
//   - MetaObject.groups() / MetaObject.group(name) / MetaGroup.views()
//   - groupViews(object, name) with declared groups, same field twice, inherited views,
//     and section 3.3 defaults (list, view, create, update, choice)
//   - validator.* under view.*
//   - load validation: ERR_GROUP_VIEW_UNRESOLVED, ERR_GROUP_EXTENDS_NOT_GROUP,
//     ERR_GROUP_EXTENDS_CYCLE
//   - meta verify advisories: WARN_GROUP_REPLACES_BASE, WARN_GROUP_EMPTY

import { describe, expect, test } from "bun:test";
import {
  MetaDataLoader,
  InMemoryStringSource,
  composeRegistry,
  coreProviders,
  groupViews,
  groupsFindings,
  WARN_GROUP_REPLACES_BASE,
  WARN_GROUP_EMPTY,
  type MetaObject,
} from "../src/index.js";

async function loadYaml(yaml: string) {
  const loader = new MetaDataLoader({ registry: composeRegistry(coreProviders) });
  return loader.load([new InMemoryStringSource(yaml, { id: "model.yaml", format: "yaml" })]);
}

function getObj(root: { objects(): MetaObject[] }, name: string): MetaObject {
  const obj = root.objects().find((o) => o.name === name);
  if (!obj) throw new Error(`object "${name}" not found`);
  return obj;
}

describe("screens vocabulary — groups(), group(name), groupViews() and view validators", () => {
  test("same field twice (id, id.link), inherited view from abstract base, view validator, and @title/@description", async () => {
    const res = await loadYaml(`
metadata.root:
  package: shop
  children:
    - object.entity:
        name: Tracked
        abstract: true
        children:
          - field.long:
              name: id
              children:
                - view.text: { name: plain }
                - view.hotlink: { name: link }
          - identity.primary: { name: pk, fields: [id], generation: increment }
          - field.timestamp: { name: createdAt, autoSet: onCreate }
          - field.timestamp: { name: updatedAt, autoSet: onUpdate }
          - group:
              name: stamps
              title: Timestamps
              description: Audit timestamps inherited from Tracked.
              views: [createdAt, updatedAt]
    - object.entity:
        name: Order
        extends: Tracked
        children:
          - source.rdb: { table: orders }
          - field.string:
              name: orderNumber
              required: true
              mutability: writeOnce
          - field.string:
              name: email
              children:
                - view.text:
                    name: entry
                    children:
                      - validator.regex: { name: looksLikeEmail, pattern: "^[^@ ]+@[^@ ]+$" }
          - field.string: { name: notes }
          - group:
              name: list
              title: Orders
              views: [id, id.link, orderNumber, email]
          - group:
              name: update
              views: [email.entry, notes]
          - group:
              name: compact
              extends: Order.list
              title: Compact orders
`);
    expect(res.errors).toEqual([]);
    const order = getObj(res.root, "Order");
    expect(order.groups().map((g) => g.name)).toEqual(["stamps", "list", "update", "compact"]);
    expect(order.group("stamps")?.attr("title")).toBe("Timestamps");
    expect(order.group("stamps")?.attr("description")).toBe("Audit timestamps inherited from Tracked.");
    expect(order.group("list")?.views()).toEqual(["id", "id.link", "orderNumber", "email"]);
    expect(order.group("compact")?.views()).toEqual(["id", "id.link", "orderNumber", "email"]);
    expect(order.group("missing")).toBeUndefined();

    // Same field twice: `id` takes its first declared view (`plain`), `id.link` takes `link`.
    const listEntries = groupViews(order, "list");
    expect(listEntries.map((e) => [e.text, e.field?.name, e.view?.name, e.view?.subType])).toEqual([
      ["id", "id", "plain", "text"],
      ["id.link", "id", "link", "hotlink"],
      ["orderNumber", "orderNumber", undefined, undefined],
      ["email", "email", "entry", "text"],
    ]);

    // Validator attached to `email.entry` view loads and is accessible via view.validators().
    const updateEntries = groupViews(order, "update");
    expect(updateEntries.map((e) => [e.text, e.field?.name, e.view?.name])).toEqual([
      ["email.entry", "email", "entry"],
      ["notes", "notes", undefined],
    ]);
    const entryView = updateEntries[0]!.view!;
    expect(entryView.validators().map((v) => [v.subType, v.name, v.attr("pattern")])).toEqual([
      ["regex", "looksLikeEmail", "^[^@ ]+@[^@ ]+$"],
    ]);

    // Inherited group `stamps` and `extends` whole-inheritance (`compact`).
    expect(groupViews(order, "stamps").map((e) => e.text)).toEqual(["createdAt", "updatedAt"]);
    expect(groupViews(order, "compact").map((e) => e.text)).toEqual([
      "id",
      "id.link",
      "orderNumber",
      "email",
    ]);

    // Undeclared `view` and `choice` use section 3.3 defaults.
    expect(groupViews(order, "view").map((e) => e.text)).toEqual([
      "id",
      "createdAt",
      "updatedAt",
      "orderNumber",
      "email",
      "notes",
    ]);
    expect(groupViews(order, "choice").map((e) => e.text)).toEqual(["orderNumber"]);
    expect(groupViews(order, "unknown")).toEqual([]);
  });

  test("section 3.3 defaults when no groups are declared (list, view, create, update, choice)", async () => {
    const res = await loadYaml(`
metadata.root:
  package: demo
  children:
    - object.entity:
        name: Widget
        children:
          - source.rdb: { table: widget }
          - field.uuid: id
          - identity.primary: { name: pk, fields: [id], generation: uuid }
          - field.string: { name: code, mutability: writeOnce }
          - field.string: { name: title, required: true, children: [view.text: heading] }
          - field.string: { name: secretToken, secret: true, required: true }
          - field.string: { name: internalNotes, formExclude: true }
          - field.string: { name: computedLabel, mutability: readOnly }
          - field.timestamp: { name: createdAt, autoSet: onCreate }
          - field.timestamp: { name: stampedAt, dbDefault: CURRENT_TIMESTAMP }
          - layout.dataGrid: { name: list, columns: [title, code] }
    - object.entity:
        name: OptionalTextOnly
        children:
          - source.rdb: { table: opt_text }
          - field.long: id
          - identity.primary: { name: pk, fields: [id], generation: increment }
          - field.string: { name: secretHash, secret: true, required: true }
          - field.string: { name: label }
    - object.entity:
        name: NumericOnly
        children:
          - source.rdb: { table: num_only }
          - field.long: id
          - identity.primary: { name: pk, fields: [id], generation: increment }
          - field.int: { name: qty }
`);
    expect(res.errors).toEqual([]);
    const widget = getObj(res.root, "Widget");

    // create includes writeOnce `code`, excludes generated PK, secret, formExclude, readOnly, autoSet, dbDefault.
    expect(groupViews(widget, "create").map((e) => [e.text, e.view?.name])).toEqual([
      ["code", undefined],
      ["title", "heading"],
    ]);
    // update excludes writeOnce `code`.
    expect(groupViews(widget, "update").map((e) => [e.text, e.view?.name])).toEqual([
      ["title", "heading"],
    ]);
    // view includes every effective field in order.
    expect(groupViews(widget, "view").map((e) => e.text)).toEqual([
      "id",
      "code",
      "title",
      "secretToken",
      "internalNotes",
      "computedLabel",
      "createdAt",
      "stampedAt",
    ]);
    // list honors layout.dataGrid @columns when no list group is declared.
    expect(groupViews(widget, "list").map((e) => [e.text, e.view?.name])).toEqual([
      ["title", "heading"],
      ["code", undefined],
    ]);
    // choice: first required non-credential text field (`title`, skipping `secretToken` and optional `code`).
    expect(groupViews(widget, "choice").map((e) => [e.text, e.view?.name])).toEqual([
      ["title", "heading"],
    ]);

    // choice fallback 2: first non-credential text field when none is required.
    const optText = getObj(res.root, "OptionalTextOnly");
    expect(groupViews(optText, "choice").map((e) => e.text)).toEqual(["label"]);

    // choice fallback 3: primary key when no text field exists.
    const numOnly = getObj(res.root, "NumericOnly");
    expect(groupViews(numOnly, "choice").map((e) => e.text)).toEqual(["id"]);
  });

  test("extends replaces @views whole (no merge of entries), and same-name replaces base group", async () => {
    const res = await loadYaml(`
metadata.root:
  package: demo
  children:
    - object.entity:
        name: Base
        abstract: true
        children:
          - field.string: a
          - field.string: b
          - field.string: c
          - group: { name: list, views: [a, b] }
          - group: { name: view, views: [a, b, c] }
    - object.entity:
        name: Child
        extends: Base
        children:
          - group: { name: list, views: [c] }
          - group: { name: alt, extends: Base.view }
          - group: { name: replaced, extends: Base.view, views: [b] }
`);
    expect(res.errors).toEqual([]);
    const child = getObj(res.root, "Child");
    expect(groupViews(child, "list").map((e) => e.text)).toEqual(["c"]);
    expect(groupViews(child, "view").map((e) => e.text)).toEqual(["a", "b", "c"]);
    expect(groupViews(child, "alt").map((e) => e.text)).toEqual(["a", "b", "c"]);
    expect(groupViews(child, "replaced").map((e) => e.text)).toEqual(["b"]);
  });

  test("ERR_GROUP_VIEW_UNRESOLVED for missing field, missing view, cross-object extends, and unsupported kinds", async () => {
    const res = await loadYaml(`
metadata.root:
  package: demo
  children:
    - object.entity:
        name: Customer
        children:
          - field.long: id
          - identity.primary: { name: pk, fields: [id], generation: increment }
          - field.string: name
    - object.entity:
        name: Order
        children:
          - field.long: id
          - identity.primary: { name: pk, fields: [id], generation: increment }
          - field.long: customerId
          - identity.reference: { name: fkCustomer, fields: [customerId], references: Customer }
          - relationship.association: { name: customer, objectRef: Customer, cardinality: one }
          - field.string:
              name: status
              children:
                - view.text: { name: plain }
          - group: { name: stamps, views: [id] }
          - group: { name: list, views: [missingField, status.noSuchView, customer, stamps] }
`);
    expect(res.errors.map((e) => (e as Error & { code?: string }).code)).toEqual([
      "ERR_GROUP_VIEW_UNRESOLVED",
      "ERR_GROUP_VIEW_UNRESOLVED",
      "ERR_GROUP_VIEW_UNRESOLVED",
      "ERR_GROUP_VIEW_UNRESOLVED",
    ]);
    for (const err of res.errors) {
      expect(err.message).toContain('field of "Order"');
      expect(err.message).toContain('"<field>.<view>"');
    }
  });

  test("ERR_GROUP_VIEW_UNRESOLVED via group extends across objects and via dropped inherited view", async () => {
    const cross = await loadYaml(`
metadata.root:
  package: demo
  children:
    - object.entity:
        name: A
        children:
          - field.string: x
          - field.string: y
          - group: { name: g, views: [x, y] }
    - object.entity:
        name: B
        children:
          - field.string: x
          - group: { name: g, extends: A.g }
`);
    expect(cross.errors.map((e) => (e as Error & { code?: string }).code)).toEqual(["ERR_GROUP_VIEW_UNRESOLVED"]);
    expect(cross.errors[0]!.message).toContain('"y"');

    const dropped = await loadYaml(`
metadata.root:
  package: demo
  children:
    - object.entity:
        name: Base
        abstract: true
        children:
          - field.long:
              name: id
              children:
                - view.hotlink: { name: link }
          - group: { name: list, views: [id.link] }
    - object.entity:
        name: Child
        extends: Base
        children:
          - field.long: { name: id }
`);
    expect(dropped.errors.map((e) => (e as Error & { code?: string }).code)).toEqual(["ERR_GROUP_VIEW_UNRESOLVED"]);
    expect(dropped.errors[0]!.message).toContain('"Child"');
    expect(dropped.errors[0]!.message).toContain('"id.link"');
  });

  test("ERR_GROUP_EXTENDS_NOT_GROUP and ERR_GROUP_EXTENDS_CYCLE", async () => {
    const notGroup = await loadYaml(`
metadata.root:
  package: demo
  children:
    - object.entity:
        name: Other
        children:
          - field.string: name
    - object.entity:
        name: Client
        children:
          - field.string: name
          - group: { name: list, extends: Other }
`);
    expect(notGroup.errors.map((e) => (e as Error & { code?: string }).code)).toEqual(["ERR_GROUP_EXTENDS_NOT_GROUP"]);

    const cycle = await loadYaml(`
metadata.root:
  package: demo
  children:
    - object.entity:
        name: Client
        children:
          - field.string: name
          - group: { name: a, extends: Client.b }
          - group: { name: b, extends: Client.a }
`);
    expect(cycle.errors.map((e) => (e as Error & { code?: string }).code)).toEqual(["ERR_GROUP_EXTENDS_CYCLE"]);
  });

  test("meta verify advisories: WARN_GROUP_REPLACES_BASE and WARN_GROUP_EMPTY", async () => {
    const res = await loadYaml(`
metadata.root:
  package: demo
  children:
    - object.entity:
        name: Base
        abstract: true
        children:
          - field.string: name
          - field.string: site
          - group: { name: list, views: [name] }
          - group: { name: emptyBase }
    - object.entity:
        name: Child
        extends: Base
        children:
          - group: { name: list, views: [site] }
          - group: { name: extendedEmpty, extends: Base.emptyBase, views: [name] }
          - group: { name: orphanEmpty }
`);
    expect(res.errors).toEqual([]);
    const findings = [...groupsFindings(res.root)];
    expect(findings.map((f) => [f.code, f.node?.name])).toEqual([
      [WARN_GROUP_REPLACES_BASE, "list"],
      [WARN_GROUP_EMPTY, "orphanEmpty"],
    ]);
  });
});

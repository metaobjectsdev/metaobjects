import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  MetaDataLoader,
  canonicalSerializeEffective,
  groupViews as serverGroupViews,
  takesInput as serverTakesInput,
} from "@metaobjectsdev/metadata";
import {
  choiceEntriesFor,
  commandTargetOf,
  crudPermissionFor,
  entryLabel,
  entryViewKind,
  groupViews,
  hasItemRouteFor,
  loadMetaModel,
  pkFieldsOf,
  referenceTargetFor,
  resolveObjectRef,
  restPathFor,
  takesInput,
} from "../src/index.js";

const REPO_ROOT = resolve(import.meta.dir, "../../../../..");

async function loadBoth(filePath: string) {
  const raw = readFileSync(filePath, "utf8");
  const loaded = await MetaDataLoader.fromString(raw, "json", { strict: true });
  expect(loaded.errors).toEqual([]);
  const effective = canonicalSerializeEffective(loaded.root);
  const browserModel = loadMetaModel(effective);
  return { root: loaded.root, effective, browserModel };
}

describe("loadMetaModel + browser groupViews parity against /_meta", () => {
  test("reads groups, places, steps, transitions, apis, identities, relationships, validators and sources", async () => {
    const { browserModel } = await loadBoth(resolve(REPO_ROOT, "fixtures/screen-map-conformance/model.json"));

    expect(browserModel.package).toBe("shop");
    const order = browserModel.object("Order")!;
    expect(order.isAbstract).toBeUndefined();
    expect(order.groups?.().map((g) => g.name)).toEqual(["stamps", "list", "brief", "extras"]);
    expect(order.identities?.().map((i) => `${i.subType}:${i.name}`)).toEqual(["primary:pk", "reference:fkCustomer"]);
    expect(order.relationships?.().map((r) => r.name)).toEqual(["customer"]);
    expect(order.sources?.().length).toBe(1);
    expect(order.fields().find((f) => f.name === "status")?.transitions?.().map((t) => t.name)).toEqual(["cancel"]);

    const places = browserModel.places?.() ?? [];
    expect(places.map((p) => p.name)).toEqual(["create", "today", "customer", "importOrders"]);
    expect(places.find((p) => p.name === "today")?.attr("opens")).toEqual([
      "Order.list",
      "Order.brief",
      "OrderSummary.list",
      "importOrders",
    ]);
    const steps = places.find((p) => p.name === "importOrders")?.places() ?? [];
    expect(steps.map((s) => s.name)).toEqual(["importUpload", "importCheck", "importDone"]);

    const apis = browserModel.apis?.() ?? [];
    expect(apis).toHaveLength(1);
    const ops = apis[0]!.operations();
    expect(ops.map((o) => o.name)).toEqual(["archiveOrder", "syncOrders", "refund"]);
    expect(commandTargetOf(browserModel, ops[0]!, apis[0]!.package)).toEqual({ target: order, keyField: "id" });
    expect(commandTargetOf(browserModel, ops[1]!, apis[0]!.package)).toEqual({ target: order });
  });

  test("groupViews matches server groupViews on fixtures/screen-map-conformance/model.json", async () => {
    const { root, browserModel } = await loadBoth(resolve(REPO_ROOT, "fixtures/screen-map-conformance/model.json"));

    for (const serverObj of root.objects()) {
      const browserObj = browserModel.object(serverObj.name)!;
      for (const group of ["list", "view", "create", "update", "choice", "brief", "stamps"]) {
        const expected = serverGroupViews(serverObj, group).map((e) => ({
          text: e.text,
          // Server returns `unresolved` for top-level place entries; browser resolves them as `place`.
          kind: (e.kind === "unresolved" && browserModel.places?.().some((p) => p.name === e.text) ? "place" : e.kind) as string,
          field: e.field?.name,
          view: e.view?.name,
          section: e.section?.name,
        }));
        const actual = groupViews(browserModel, browserObj, group).map((e) => ({
          text: e.text,
          kind: e.kind as string,
          field: e.field?.name,
          view: e.view?.name,
          section: e.section?.name,
        }));
        expect(actual).toEqual(expected);
      }
    }
  });

  test("groupViews and takesInput match server on fixtures/explorer-conformance/groups", async () => {
    const { root, browserModel } = await loadBoth(
      resolve(REPO_ROOT, "fixtures/explorer-conformance/groups/project/metaobjects/meta.shop.json"),
    );

    for (const serverObj of root.objects()) {
      const browserObj = browserModel.object(serverObj.name)!;
      for (const group of ["list", "view", "create", "update", "choice", "brief", "stamps"]) {
        const expected = serverGroupViews(serverObj, group).map((e) => ({
          text: e.text,
          kind: e.kind,
          field: e.field?.name,
          view: e.view?.name,
        }));
        const actual = groupViews(browserModel, browserObj, group).map((e) => ({
          text: e.text,
          kind: e.kind,
          field: e.field?.name,
          view: e.view?.name,
        }));
        expect(actual).toEqual(expected);
      }
      for (const serverField of serverObj.fields()) {
        const browserField = browserObj.fields().find((f) => f.name === serverField.name)!;
        expect(takesInput(browserField, "create", browserObj)).toBe(serverTakesInput(serverField, "create", serverObj));
        expect(takesInput(browserField, "update", browserObj)).toBe(serverTakesInput(serverField, "update", serverObj));
      }
    }

    // View validators on `Order.email.entry` are readable in the browser model.
    const order = browserModel.object("Order")!;
    const emailEntry = order.fields().find((f) => f.name === "email")!.views().find((v) => v.name === "entry")!;
    expect(emailEntry.validators?.().map((v) => `${v.subType}:${v.name}`)).toEqual(["regex:looksLikeEmail"]);

    // Shared helpers: choice, reference target, REST path, permissions, labels.
    const customer = browserModel.object("Customer")!;
    expect(choiceEntriesFor(browserModel, customer)).toEqual([{ key: "name", field: "name", view: "text" }]);
    const customerId = order.fields().find((f) => f.name === "customerId")!;
    const ref = referenceTargetFor(browserModel, order, customerId)!;
    expect(ref.entity).toBe("Customer");
    expect(ref.path).toBe("/customers");
    expect(ref.pkField).toBe("id");
    expect(ref.choice).toEqual([{ key: "name", field: "name", view: "text" }]);
    expect(entryLabel(customerId, undefined, { entity: ref.entity })).toBe("Customer");
    expect(entryViewKind(customerId, undefined)).toBe("number");
    expect(pkFieldsOf(order)).toEqual(["id"]);
    expect(restPathFor(order)).toBe("/orders");
    expect(crudPermissionFor(browserModel, order, "update")).toBe("acme::shop.Order.update");
  });

  test("default groups, reserved action names, view kinds and command targets follow the server", async () => {
    const raw = JSON.stringify({ "metadata.root": { package: "shop", children: [
      { "object.entity": { name: "Order", children: [
        { "source.rdb": { "@table": "orders" } },
        { "field.long": { name: "id" } },
        { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
        { "field.timestamp": { name: "createdAt", "@dbDefault": "CURRENT_TIMESTAMP" } },
        { "field.timestamp": { name: "stampedAt", "@default": "now" } },
        { "field.date": { name: "day", "@default": "current_date" } },
        { "field.time": { name: "at" } },
        { "field.decimal": { name: "total", "@precision": 10, "@scale": 2 } },
        { "group.views": { name: "create", "@views": ["total"] } },
        { "group.views": { name: "list", "@views": ["id", "create"] } },
      ] } },
      { "object.entity": { name: "Line", children: [
        { "source.rdb": { "@table": "lines" } },
        { "field.long": { name: "orderId" } },
        { "field.int": { name: "no" } },
        { "identity.primary": { name: "pk", "@fields": ["orderId", "no"] } },
      ] } },
      { "object.value": { name: "Move", children: [
        { "field.long": { name: "fromId", extends: "Order.id" } },
        { "field.long": { name: "toId", extends: "Order.id" } },
      ] } },
      { "object.value": { name: "PartKey", children: [{ "field.int": { name: "no", extends: "Line.no" } }] } },
      { "api.operational": { name: "Api", children: [
        { "operation.command": { name: "move", "@inputRef": "Move" } },
        { "operation.command": { name: "part", "@inputRef": "PartKey" } },
      ] } },
    ] } });
    const loaded = await MetaDataLoader.fromString(raw, "json", { strict: true });
    expect(loaded.errors).toEqual([]);
    const model = loadMetaModel(canonicalSerializeEffective(loaded.root));
    const order = model.object("Order")!;

    for (const serverObj of loaded.root.objects()) {
      for (const group of ["list", "create", "update"]) {
        const actual = groupViews(model, model.object(serverObj.name)!, group);
        const expected = serverGroupViews(serverObj, group);
        expect(actual.map((e) => [e.text, e.kind, e.actionKind])).toEqual(expected.map((e) => [e.text, e.kind, e.actionKind]));
      }
    }
    expect(["at", "total", "createdAt"].map((n) => entryViewKind(order.fields().find((f) => f.name === n)!, undefined)))
      .toEqual(["date", "number", "date"]);
    expect(hasItemRouteFor(order)).toBe(true);
    expect(hasItemRouteFor(model.object("Line")!)).toBe(false);
    const api = model.apis!()[0]!;
    expect(api.operations().map((op) => commandTargetOf(model, op, api.package))).toEqual([undefined, undefined]);
    expect(resolveObjectRef(model, "billing::Order")).toBeUndefined();
  });

  test("a field that extends another entity's lifecycle field offers none of its transitions", () => {
    const model = loadMetaModel({ "metadata.root": { package: "shop", children: [
      { "object.entity": { name: "Order", children: [
        { "field.enum": { name: "status", children: [{ "transition.action": { name: "finish" } }] } },
        { "group.views": { name: "brief", "@views": ["finish"] } },
      ] } },
      { "object.entity": { name: "History", children: [
        { "field.enum": {
          name: "status", extends: "shop::Order.status", children: [{ "transition.action": { name: "finish" } }],
        } },
        { "group.views": { name: "brief", "@views": ["finish"] } },
      ] } },
    ] } });

    const kinds = (name: string) => groupViews(model, model.object(name)!, "brief").map((e) => e.kind);
    expect(kinds("Order")).toEqual(["action"]);
    expect(kinds("History")).toEqual(["unresolved"]);
  });
});

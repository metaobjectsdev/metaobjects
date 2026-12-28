import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { InMemoryStringSource, MetaDataLoader, canonicalSerializeEffective } from "@metaobjectsdev/metadata";
import { buildActionsDescriptor, buildListDescriptor, loadMetaModel } from "../src/index.js";

const REPO_ROOT = resolve(import.meta.dir, "../../../../..");

async function loadFromJson(raw: string) {
  const loaded = await MetaDataLoader.fromString(raw, "json", { strict: true });
  expect(loaded.errors).toEqual([]);
  return loadMetaModel(canonicalSerializeEffective(loaded.root));
}

describe("buildListDescriptor & buildActionsDescriptor", () => {
  test("derives groups, columns, references, links, transitions, commands and places from screen-map fixture", async () => {
    const model = await loadFromJson(readFileSync(resolve(REPO_ROOT, "fixtures/screen-map-conformance/model.json"), "utf8"));
    const desc = buildListDescriptor(model, "Order");

    expect(desc.object).toBe("Order");
    expect(desc.path).toBe("/orders");
    expect(desc.keyFields).toEqual(["id"]);
    expect(desc.create).toEqual({ place: "Order.create", permission: "shop.Order.create" });
    expect(desc.view).toEqual({ place: "Order.view", permission: "shop.Order.get" });
    expect(Object.keys(desc.groups)).toContain("list");
    expect(Object.keys(desc.groups)).toContain("brief");

    // Actions: update, cancel (transition), archiveOrder (keyed command), syncOrders (list command), refund (input command), delete, plus places named in list group.
    const byName = new Map(desc.actions.map((a) => [a.name, a] as const));
    expect(byName.get("update")).toMatchObject({ on: "row", place: "Order.update", title: "Edit" });
    expect(byName.get("cancel")).toMatchObject({ on: "row", method: "POST", path: "/orders/:key/cancel" });
    expect(byName.get("archiveOrder")).toMatchObject({ on: "row", method: "POST", path: "/orders/:key/archiveOrder", keyField: "id" });
    expect(byName.get("syncOrders")).toMatchObject({ on: "list", method: "POST", path: "/orders/syncOrders" });
    expect(byName.get("refund")).toMatchObject({ on: "row", keyField: "id", opens: { place: "customer", from: "row", key: ["id"] } });
    expect(byName.get("delete")).toMatchObject({ on: "row", method: "DELETE", path: "/orders/:key", confirm: true, danger: true });

    const links = Object.fromEntries(desc.groups.list!.map((c) => [c.id, c.link]));
    expect(links["id.link"]).toEqual({ place: "Order.view", key: "id" });
    expect(links["orderNumber.open"]).toEqual({ place: "Order.view", key: "id" });
    expect(links["email.customer"]).toEqual({ place: "customer", key: "email" });

    // Read-only projection has no derived CRUD create or write actions, only any top-level place named in its group.
    const summary = buildListDescriptor(model, "OrderSummary");
    expect(summary.create).toBeUndefined();
    expect(buildActionsDescriptor(model, model.object("OrderSummary")!)).toEqual([]);
    expect(summary.actions).toEqual([{ name: "create", word: "create", title: "Create", on: "list", place: "create" }]);
  });

  test("links, keyed paths and append-only actions follow the generated screens", async () => {
    const model = await loadFromJson(JSON.stringify({
      "metadata.root": {
        package: "acme",
        children: [
          {
            "object.entity": {
              name: "Entry",
              "@appendOnly": true,
              children: [
                { "source.rdb": { "@table": "entries" } },
                { "field.long": { name: "id", children: [{ "view.hotlink": { name: "link" } }] } },
                { "field.string": { name: "ref", children: [{ "view.hotlink": { name: "brief", "@opens": "brief" } }] } },
                { "field.string": { name: "note", children: [{ "view.hotlink": { name: "add", "@opens": "create" } }] } },
                { "field.enum": { name: "status", "@values": ["open", "void"], "@default": "open", children: [
                  { "transition.action": { name: "reverse", "@from": ["open"], "@to": "void" } },
                ] } },
                { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
                { "group.views": { name: "list", "@views": ["id.link", "ref.brief", "note.add", "reverse"] } },
                { "group.views": { name: "view", "@views": ["id"] } },
                { "group.views": { name: "brief", extends: "Entry.view", "@views": ["id"] } },
              ],
            },
          },
          { "object.value": { name: "FlagInput", children: [{ "field.long": { name: "id", extends: "Entry.id" } }] } },
          {
            "api.operational": {
              name: "Api",
              children: [{ "operation.command": { name: "flag", "@inputRef": "FlagInput", children: [
                { "binding.rest": { "@method": "POST", "@path": "/entries/{id}/flag" } },
              ] } }],
            },
          },
        ],
      },
    }));

    const desc = buildListDescriptor(model, "Entry");
    expect(desc.groups.list!.map((c) => c.link)).toEqual([
      { place: "Entry.view", key: "id" },
      { place: "Entry.brief", key: "id" },
      { place: "Entry.create" },
    ]);
    expect(desc.actions.map((a) => [a.name, a.path])).toEqual([["flag", "/entries/:key/flag"]]);
    expect(desc.groupActions?.list).toEqual([]);
  });

  test("derives column filters, currency, layout defaults, textSort, hidden/credential omission, and selection commands", async () => {
    const model = await loadFromJson(JSON.stringify({
      "metadata.root": {
        package: "acme",
        children: [
          {
            "object.entity": {
              name: "Customer",
              "@title": "Client",
              children: [
                { "source.rdb": { "@table": "customers" } },
                { "field.long": { name: "id" } },
                { "field.string": { name: "name", "@required": true } },
                { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
              ],
            },
          },
          {
            "object.entity": {
              name: "Invoice",
              children: [
                { "source.rdb": { "@table": "invoices" } },
                { "field.long": { name: "id", "@sortable": true } },
                { "field.long": { name: "customerId", "@filterable": true, children: [{ "view.hotlink": { name: "link" } }] } },
                { "field.string": { name: "code", "@filterable": true, "@sortable": true } },
                { "field.currency": { name: "amount", "@currency": "EUR", "@filterable": true } },
                { "field.enum": { name: "status", "@values": ["OPEN", "PAID"], "@default": "OPEN", "@filterable": true } },
                { "field.timestamp": { name: "issuedAt", "@localTime": true, "@filterable": true } },
                { "field.timestamp": { name: "createdAt", "@filterable": true } },
                { "field.string": { name: "secretCode", "@secret": true, "@filterable": true } },
                { "field.string": { name: "internalTag", children: [{ "view.hidden": { name: "hide" } }] } },
                { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
                { "identity.reference": { name: "fkCust", "@fields": ["customerId"], "@references": "Customer" } },
                {
                  "layout.dataGrid": {
                    name: "list",
                    "@pageSize": 10,
                    "@filterable": true,
                    "@defaultSortField": "code",
                    "@defaultSortOrder": "desc",
                    "@textSortCase": "insensitive",
                    "@filter": { status: "OPEN" },
                  },
                },
                { "group.views": { name: "list", "@views": ["id", "customerId.link", "code", "amount", "status", "issuedAt", "createdAt", "secretCode", "internalTag", "bulkClose", "overview"] } },
              ],
            },
          },
          {
            "object.value": {
              name: "BulkIds",
              children: [{ "field.long": { name: "ids", isArray: true, extends: "Invoice.id" } }],
            },
          },
          {
            "object.value": {
              name: "CloseResult",
              children: [{ "field.currency": { name: "closedTotal", "@currency": "EUR" } }],
            },
          },
          {
            "object.value": {
              name: "VoidInput",
              children: [
                { "field.long": { name: "id", extends: "Invoice.id" } },
                { "field.string": { name: "reason", "@required": true } },
              ],
            },
          },
          {
            "api.operational": {
              name: "Api",
              children: [
                {
                  "operation.command": {
                    name: "bulkClose",
                    "@objectRef": "Invoice",
                    "@inputRef": "BulkIds",
                    "@outputRef": "CloseResult",
                  },
                },
                {
                  "operation.command": {
                    name: "voidInvoice",
                    "@inputRef": "VoidInput",
                  },
                },
              ],
            },
          },
          { "place.page": { name: "overview", "@title": "Overview", "@opens": ["Invoice.list"] } },
        ],
      },
    }));

    const desc = buildListDescriptor(model, "Invoice", { maxLimit: 50, guarded: true });
    expect(desc.pageSize).toBe(10);
    expect(desc.maxLimit).toBe(50);
    expect(desc.guarded).toBe(true);
    expect(desc.filterable).toBe(true);
    expect(desc.presetFilter).toEqual({ status: { eq: "OPEN" } });
    expect(desc.defaultSort).toEqual({ field: "code", order: "desc" });
    expect(desc.textSort).toEqual({ case: "insensitive", fields: ["code", "status"] });

    // Credentials and hidden views are omitted from list columns.
    const cols = desc.groups.list!;
    expect(cols.map((c) => c.accessorKey)).toEqual(["id", "customerId", "code", "amount", "status", "issuedAt", "createdAt"]);

    const custCol = cols.find((c) => c.accessorKey === "customerId")!;
    expect(custCol.header).toBe("Client");
    expect(custCol.reference).toMatchObject({ entity: "Customer", path: "/customers", pkField: "id", maxLimit: 50 });
    expect(custCol.link).toEqual({ place: "Customer.view", key: "customerId" });

    const amountCol = cols.find((c) => c.accessorKey === "amount")!;
    expect(amountCol.currency).toBe("EUR");
    expect(amountCol.filter).toMatchObject({ field: "amount", kind: "currency", currency: "EUR" });

    const statusCol = cols.find((c) => c.accessorKey === "status")!;
    expect(statusCol.filter).toMatchObject({
      field: "status",
      kind: "choice",
      options: [{ value: "OPEN", label: "OPEN" }, { value: "PAID", label: "PAID" }],
    });

    expect(cols.find((c) => c.accessorKey === "issuedAt")?.filter?.kind).toBe("datetime");
    expect(cols.find((c) => c.accessorKey === "createdAt")?.filter?.kind).toBe("instant");

    // Selection command with showResult + money, and place.page button added via groupActions.
    const bulk = desc.actions.find((a) => a.name === "bulkClose")!;
    expect(bulk).toMatchObject({
      on: "selection",
      keysField: "ids",
      showResult: true,
      money: { closedTotal: { currency: "EUR", locale: "en-US" } },
    });
    expect(desc.groupActions?.list).toEqual(["bulkClose", "overview"]);
    expect(desc.actions.find((a) => a.name === "overview")).toMatchObject({ on: "list", place: "overview", title: "Overview" });
    expect(desc.actions.find((a) => a.name === "voidInvoice")).toMatchObject({ on: "row", keyField: "id", inputObject: "VoidInput" });

    // Non-entity produces no actions.
    expect(buildActionsDescriptor(model, model.object("BulkIds")!)).toEqual([]);
  });

  test("package-qualified names, shared place names and TPH commands resolve as the server does", async () => {
    const entity = (name: string, extra: Record<string, unknown>[] = []) => ({
      "object.entity": {
        name,
        children: [
          { "source.rdb": {} },
          { "field.long": { name: "id" } },
          { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
          ...extra,
        ],
      },
    });
    const loaded = await new MetaDataLoader({ strict: true }).load([
      new InMemoryStringSource(JSON.stringify({ "metadata.root": { package: "sales", children: [
        entity("Tag", [{ "group.views": { name: "list", "@views": ["id", "overview", "ops::overview", "pick"] } }]),
        { "place.page": { name: "overview", "@title": "Sales overview" } },
        { "place.page": { name: "wizard", children: [{ "place.page": { name: "pick", "@title": "Pick" } }] } },
      ] } })),
      new InMemoryStringSource(JSON.stringify({ "metadata.root": { package: "ops", children: [
        entity("Tag"),
        { "place.page": { name: "overview", "@title": "Ops overview" } },
      ] } })),
    ]);
    expect(loaded.errors).toEqual([]);
    const model = loadMetaModel(canonicalSerializeEffective(loaded.root));

    const desc = buildListDescriptor(model, "sales::Tag");
    expect(desc.actions.filter((a) => a.on === "list").map((a) => [a.name, a.title, a.place])).toEqual([
      ["overview", "Sales overview", "sales::overview"],
      ["ops::overview", "Ops overview", "ops::overview"],
      ["pick", "Pick", "pick"],
    ]);

    const tph = await loadFromJson(JSON.stringify({ "metadata.root": { package: "acme", children: [
      { "object.entity": { name: "Auth", "@discriminator": "kind", children: [
        { "source.rdb": { "@table": "auths" } },
        { "field.long": { name: "id" } },
        { "field.enum": { name: "kind", "@values": ["bridge"] } },
        { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
      ] } },
      { "object.entity": { name: "BridgeAuth", extends: "Auth", "@discriminatorValue": "bridge" } },
      { "object.value": { name: "RevokeInput", children: [{ "field.long": { name: "id", extends: "Auth.id" } }] } },
      { "api.operational": { name: "Api", children: [{ "operation.command": { name: "revoke", "@inputRef": "RevokeInput" } }] } },
    ] } }));
    const names = (entityName: string) => buildListDescriptor(tph, entityName).actions.map((a) => a.name);
    expect(names("Auth")).toContain("revoke");
    expect(names("BridgeAuth")).not.toContain("revoke");
  });
});

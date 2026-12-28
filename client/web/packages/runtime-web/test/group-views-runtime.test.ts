import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  MetaDataLoader,
  canonicalSerializeEffective,
  groupViews as serverGroupViews,
  screenMap,
  takesInput as serverTakesInput,
} from "@metaobjectsdev/metadata";
import {
  buildListDescriptor,
  buildPlacesDescriptor,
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
const STANDARD_GROUPS = ["list", "view", "create", "update", "choice"] as const;

const SHARED_FIXTURES = [
  "fixtures/screen-map-conformance/model.json",
  "fixtures/explorer-conformance/groups/project/metaobjects/meta.shop.json",
  "fixtures/explorer-conformance/shop/project/metaobjects/meta.shop.json",
  "fixtures/conformance/group-basic/input/model.json",
  "fixtures/conformance/group-entries-relations-sections-actions/input/model.json",
  "fixtures/conformance/group-inherited-from-base/input/model.json",
  "fixtures/conformance/group-same-name-extends/input/model.json",
  "fixtures/conformance/group-same-name-replaces/input/model.json",
  "fixtures/conformance/group-views-places-and-four-words/input/model.json",
  "fixtures/conformance/place-basic/input/model.json",
  "fixtures/conformance/place-group-precedence/input/model.json",
  "fixtures/persistence-conformance/canonical/meta.fitness.json",
] as const;

/** Edge cases covering every review finding: overridden vs borrowed transitions, reserved
 *  create/update groups on entities, @dbDefault/@default now spellings, composite keys,
 *  duplicate/partial borrowed-key inputs, package-qualified refs, and place entries in @views. */
const REVIEW_CASES_MODEL = JSON.stringify({
  "metadata.root": {
    package: "shop",
    children: [
      {
        "object.entity": {
          name: "Order",
          children: [
            { "source.rdb": { "@table": "orders" } },
            { "field.long": { name: "id" } },
            { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
            { "field.timestamp": { name: "createdAt", "@dbDefault": "CURRENT_TIMESTAMP" } },
            { "field.timestamp": { name: "syncedAt", "@dbDefault": "now()" } },
            { "field.timestamp": { name: "stampedAt", "@default": "now" } },
            { "field.date": { name: "day", "@default": "current_date" } },
            { "field.time": { name: "at" } },
            { "field.decimal": { name: "total", "@precision": 10, "@scale": 2 } },
            {
              "field.enum": {
                name: "status",
                "@values": ["open", "closed", "void"],
                "@default": "open",
                children: [
                  { "transition.action": { name: "finish", "@from": ["open"], "@to": "closed" } },
                ],
              },
            },
            { "group.views": { name: "create", "@views": ["total"] } },
            { "group.views": { name: "update", "@views": ["total", "day"] } },
            { "group.views": { name: "list", "@views": ["id", "create", "update", "finish", "today"] } },
          ],
        },
      },
      {
        "object.entity": {
          name: "History",
          children: [
            { "source.rdb": { "@table": "history" } },
            { "field.long": { name: "id" } },
            { "identity.primary": { name: "pk", "@fields": ["id"] } },
            { "field.enum": { name: "status", extends: "Order.status" } },
            { "group.views": { name: "brief", "@views": ["id", "status"] } },
          ],
        },
      },
      {
        "object.entity": {
          name: "Invoice",
          children: [
            { "source.rdb": { "@table": "invoices" } },
            { "field.long": { name: "id" } },
            { "identity.primary": { name: "pk", "@fields": ["id"] } },
            {
              "field.enum": {
                name: "status",
                extends: "Order.status",
                children: [
                  { "transition.action": { name: "finish", "@from": ["open"], "@to": "void" } },
                ],
              },
            },
            { "group.views": { name: "brief", "@views": ["id", "finish"] } },
          ],
        },
      },
      {
        "object.entity": {
          name: "Line",
          children: [
            { "source.rdb": { "@table": "lines" } },
            { "field.long": { name: "orderId" } },
            { "field.int": { name: "no" } },
            { "identity.primary": { name: "pk", "@fields": ["orderId", "no"] } },
          ],
        },
      },
      {
        "object.value": {
          name: "Move",
          children: [
            { "field.long": { name: "fromId", extends: "Order.id" } },
            { "field.long": { name: "toId", extends: "Order.id" } },
          ],
        },
      },
      {
        "object.value": {
          name: "PartKey",
          children: [{ "field.int": { name: "no", extends: "Line.no" } }],
        },
      },
      {
        "api.operational": {
          name: "Api",
          children: [
            { "operation.command": { name: "move", "@inputRef": "Move" } },
            { "operation.command": { name: "part", "@inputRef": "PartKey" } },
          ],
        },
      },
      { "place.page": { name: "today", "@opens": ["Order.list"] } },
    ],
  },
});

async function loadBoth(raw: string) {
  const loaded = await MetaDataLoader.fromString(raw, "json", { strict: true });
  expect(loaded.errors).toEqual([]);
  const effective = canonicalSerializeEffective(loaded.root);
  const browserModel = loadMetaModel(effective);
  return { root: loaded.root, effective, browserModel };
}

function normalizeServerEntry(e: ReturnType<typeof serverGroupViews>[number]) {
  return {
    text: e.text,
    kind: e.kind,
    field: e.field?.name,
    view: e.view?.name,
    relationship: e.relationship?.name,
    targetGroup: e.targetGroup?.name,
    action: e.action?.name,
    actionKind: e.actionKind,
    section: e.section?.name,
  };
}

function normalizeBrowserEntry(e: ReturnType<typeof groupViews>[number]) {
  return {
    text: e.text,
    kind: e.kind,
    field: e.field?.name,
    view: e.view?.name,
    relationship: e.relationship?.name,
    targetGroup: e.targetGroup?.name,
    action: e.action?.name,
    actionKind: e.actionKind,
    section: e.section?.name,
  };
}

describe("loadMetaModel + browser groupViews parity against /_meta", () => {
  test("browser groupViews and takesInput match server across every shared screens fixture and edge case", async () => {
    const sources: Array<{ name: string; raw: string }> = [
      ...SHARED_FIXTURES.map((rel) => ({ name: rel, raw: readFileSync(resolve(REPO_ROOT, rel), "utf8") })),
      { name: "review-cases", raw: REVIEW_CASES_MODEL },
    ];

    for (const { name, raw } of sources) {
      const { root, browserModel } = await loadBoth(raw);
      for (const serverObj of root.objects()) {
        const pkg = serverObj.package ?? root.package ?? "";
        const browserObj = browserModel.objects().find((o) => o.name === serverObj.name && (o.package ?? browserModel.package ?? "") === pkg);
        expect(browserObj, `${name}: missing ${pkg}::${serverObj.name}`).toBeDefined();

        const groups = new Set<string>([
          ...STANDARD_GROUPS,
          ...serverObj.groups().map((g) => g.name),
          "brief",
        ]);
        for (const group of groups) {
          const expected = serverGroupViews(serverObj, group).map(normalizeServerEntry);
          const actual = groupViews(browserModel, browserObj!, group).map(normalizeBrowserEntry);
          expect(actual, `${name}: ${serverObj.name}.${group}`).toEqual(expected);
        }

        for (const serverField of serverObj.fields()) {
          const browserField = browserObj!.fields().find((f) => f.name === serverField.name)!;
          expect(takesInput(browserField, "create", browserObj!), `${name}: ${serverObj.name}.${serverField.name} create`)
            .toBe(serverTakesInput(serverField, "create", serverObj));
          expect(takesInput(browserField, "update", browserObj!), `${name}: ${serverObj.name}.${serverField.name} update`)
            .toBe(serverTakesInput(serverField, "update", serverObj));
        }
      }
    }
  });

  test("reads groups, places, steps, transitions, apis, identities, relationships, validators and sources", async () => {
    const { browserModel } = await loadBoth(readFileSync(resolve(REPO_ROOT, "fixtures/screen-map-conformance/model.json"), "utf8"));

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

  test("shared helpers: view kinds, references, routes, permissions, command targets and package-qualified refs", async () => {
    const { browserModel: shopModel } = await loadBoth(
      readFileSync(resolve(REPO_ROOT, "fixtures/explorer-conformance/groups/project/metaobjects/meta.shop.json"), "utf8"),
    );
    const shopOrder = shopModel.object("Order")!;
    const emailEntry = shopOrder.fields().find((f) => f.name === "email")!.views().find((v) => v.name === "entry")!;
    expect(emailEntry.validators?.().map((v) => `${v.subType}:${v.name}`)).toEqual(["regex:looksLikeEmail"]);

    const customer = shopModel.object("Customer")!;
    expect(choiceEntriesFor(shopModel, customer)).toEqual([{ key: "name", field: "name", view: "text" }]);
    const customerId = shopOrder.fields().find((f) => f.name === "customerId")!;
    const ref = referenceTargetFor(shopModel, shopOrder, customerId)!;
    expect(ref.entity).toBe("Customer");
    expect(ref.path).toBe("/customers");
    expect(ref.pkField).toBe("id");
    expect(ref.choice).toEqual([{ key: "name", field: "name", view: "text" }]);
    expect(entryLabel(customerId, undefined, { entity: ref.entity })).toBe("Customer");
    expect(entryViewKind(customerId, undefined)).toBe("number");
    expect(pkFieldsOf(shopOrder)).toEqual(["id"]);
    expect(restPathFor(shopOrder)).toBe("/orders");
    expect(crudPermissionFor(shopModel, shopOrder, "update")).toBe("acme::shop.Order.update");

    const { browserModel: edgeModel } = await loadBoth(REVIEW_CASES_MODEL);
    const edgeOrder = edgeModel.object("Order")!;
    expect(["at", "total", "createdAt"].map((n) => entryViewKind(edgeOrder.fields().find((f) => f.name === n)!, undefined)))
      .toEqual(["date", "number", "date"]);
    expect(hasItemRouteFor(edgeOrder)).toBe(true);
    expect(hasItemRouteFor(edgeModel.object("Line")!)).toBe(false);
    const api = edgeModel.apis!()[0]!;
    expect(api.operations().map((op) => commandTargetOf(edgeModel, op, api.package))).toEqual([undefined, undefined]);
    expect(resolveObjectRef(edgeModel, "billing::Order")).toBeUndefined();
    // Overridden borrowed transition on Invoice is kept as action/transition; unchanged borrowed transition on History is excluded.
    expect(groupViews(edgeModel, edgeModel.object("Invoice")!, "brief").map((e) => [e.text, e.kind, e.actionKind]))
      .toEqual([["id", "field", undefined], ["finish", "action", "transition"]]);
    expect(groupViews(edgeModel, edgeModel.object("History")!, "brief").map((e) => e.text)).toEqual(["id", "status"]);
    // A place listed in group.views resolves as unresolved in groupViews (matching server; list descriptor handles pages separately).
    expect(groupViews(edgeModel, edgeOrder, "list").find((e) => e.text === "today")?.kind).toBe("unresolved");
    // Unchanged borrowed transition on an effective /_meta document is still excluded even when named in a group.
    const borrowedEffective = loadMetaModel({
      "metadata.root": {
        package: "shop",
        children: [
          { "object.entity": { name: "Order", children: [
            { "field.enum": { name: "status", children: [{ "transition.action": { name: "finish", "@from": ["open"], "@to": "closed" } }] } },
          ] } },
          { "object.entity": { name: "History", children: [
            { "field.enum": { name: "status", extends: "shop::Order.status", children: [{ "transition.action": { name: "finish", "@from": ["open"], "@to": "closed" } }] } },
            { "group.views": { name: "brief", "@views": ["finish"] } },
          ] } },
        ],
      },
    });
    expect(groupViews(borrowedEffective, borrowedEffective.object("History")!, "brief").map((e) => e.kind)).toEqual(["unresolved"]);
  });

  test("address, actions, append-only and canonical place names match generator across TPH, shared default table and cross-package refs", async () => {
    const surfaceModel = JSON.stringify({
      "metadata.root": {
        children: [
          {
            "object.entity": {
              package: "core",
              name: "Auth",
              "@discriminator": "kind",
              children: [
                { "source.rdb": {} },
                { "field.long": { name: "id" } },
                { "field.string": { name: "kind", "@required": true } },
                {
                  "field.enum": {
                    name: "status",
                    "@values": ["active", "revoked"],
                    "@default": "active",
                    children: [{ "transition.action": { name: "revoke", "@from": ["active"], "@to": "revoked" } }],
                  },
                },
                { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
                { "group.views": { name: "list", "@views": ["id", "kind", "status"] } },
              ],
            },
          },
          {
            "object.entity": {
              package: "core",
              name: "BridgeAuth",
              extends: "core::Auth",
              "@discriminatorValue": "bridge",
              "@appendOnly": true,
              children: [{ "field.string": { name: "endpoint" } }],
            },
          },
          {
            "object.entity": {
              package: "core",
              name: "TokenAuth",
              extends: "core::Auth",
              "@discriminatorValue": "token",
              children: [{ "field.string": { name: "tokenLabel" } }],
            },
          },
          {
            "object.entity": {
              package: "core",
              name: "AuditNote",
              children: [
                { "source.rdb": { "@table": "audit_notes" } },
                { "field.long": { name: "id" } },
                { "field.long": { name: "bridgeAuthId" } },
                { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
                { "identity.reference": { name: "fkBridge", "@fields": ["bridgeAuthId"], "@references": "core::BridgeAuth" } },
                { "group.views": { name: "list", "@views": ["id", "bridgeAuthId"] } },
              ],
            },
          },
          {
            "object.entity": {
              package: "acct",
              name: "LedgerEntry",
              children: [
                { "source.rdb": {} },
                { "field.long": { name: "id" } },
                {
                  "field.enum": {
                    name: "status",
                    "@values": ["open", "locked"],
                    "@default": "open",
                    children: [{ "transition.action": { name: "lock", "@from": ["open"], "@to": "locked" } }],
                  },
                },
                { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
                { "group.views": { name: "list", "@views": ["id", "status"] } },
              ],
            },
          },
          {
            "object.entity": {
              package: "acct",
              name: "LedgerWriter",
              "@appendOnly": true,
              children: [
                { "source.rdb": { "@table": "ledger_entries" } },
                { "field.long": { name: "id" } },
                { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
              ],
            },
          },
          {
            "object.entity": {
              package: "sales",
              name: "Customer",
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
              package: "ops",
              name: "Shipment",
              children: [
                { "source.rdb": { "@table": "shipments" } },
                { "field.long": { name: "id" } },
                {
                  "field.long": {
                    name: "customerId",
                    children: [{ "view.hotlink": { name: "link", "@opens": "sales::Customer.view" } }],
                  },
                },
                {
                  "field.enum": {
                    name: "status",
                    "@values": ["queued", "sent"],
                    "@default": "queued",
                    children: [{ "transition.action": { name: "dispatch", "@from": ["queued"], "@to": "sent", "@opens": "sales::Customer.view" } }],
                  },
                },
                { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
                { "identity.reference": { name: "fkCust", "@fields": ["customerId"], "@references": "sales::Customer" } },
                { "group.views": { name: "list", "@views": ["id", "customerId.link", "status"] } },
              ],
            },
          },
          {
            "object.entity": {
              package: "sales",
              name: "Tag",
              children: [
                { "source.rdb": { "@table": "sales_tags" } },
                { "field.long": { name: "id", children: [{ "view.hotlink": { name: "link" } }] } },
                { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
                { "group.views": { name: "list", "@views": ["id.link"] } },
              ],
            },
          },
          {
            "object.entity": {
              package: "ops",
              name: "Tag",
              children: [
                { "source.rdb": { "@table": "ops_tags" } },
                { "field.long": { name: "id", children: [{ "view.hotlink": { name: "link" } }] } },
                { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
                { "group.views": { name: "list", "@views": ["id.link"] } },
              ],
            },
          },
        ],
      },
    });

    const { restPath } = await import(resolve(REPO_ROOT, "server/typescript/packages/codegen-ts/src/engine.ts"));
    const { columnLinkOf, listSurfaceOf } = await import(resolve(REPO_ROOT, "server/typescript/packages/codegen-ts/src/templates/list-surface.ts"));
    const { root, browserModel } = await loadBoth(surfaceModel);
    for (const serverObj of root.objects()) {
      const pkg = serverObj.package ?? root.package ?? "";
      const browserObj = browserModel.objects().find((o) => o.name === serverObj.name && (o.package ?? browserModel.package ?? "") === pkg)!;
      const desc = buildListDescriptor(browserModel, browserObj);
      const genSurface = listSurfaceOf(serverObj, root, Object.keys(desc.groups), () => true);

      expect(desc.path, `${pkg}::${serverObj.name} path`).toBe(restPath(serverObj));
      expect(desc.create, `${pkg}::${serverObj.name} create`).toEqual(genSurface.create);
      expect(desc.view, `${pkg}::${serverObj.name} view`).toEqual(genSurface.view);
      expect(
        desc.actions.map((a) => ({ name: a.name, on: a.on, method: a.method, path: a.path, place: a.place, opens: a.opens, permission: a.permission })),
        `${pkg}::${serverObj.name} actions`,
      ).toEqual(
        genSurface.actions.map((a: Record<string, unknown>) => ({ name: a.name, on: a.on, method: a.method, path: a.path, place: a.place, opens: a.opens, permission: a.permission })),
      );

      for (const entry of serverGroupViews(serverObj, "list")) {
        const genLink = columnLinkOf(serverObj, entry, root);
        const col = desc.groups.list?.find((c) => c.id === entry.text);
        if (genLink !== undefined) {
          expect(col?.link, `${pkg}::${serverObj.name}.${entry.text} link`).toEqual(genLink);
        }
      }
    }

    // Reference column to a TPH subtype carries the subtype's `<base>/<segment>` path.
    const auditDesc = buildListDescriptor(browserModel, browserModel.objects().find((o) => o.name === "AuditNote")!);
    const bridgeCol = auditDesc.groups.list!.find((c) => c.accessorKey === "bridgeAuthId")!;
    expect(bridgeCol.reference?.path).toBe(restPath(root.objects().find((o) => o.name === "BridgeAuth")!));
  });

  test("@opens declared in the root package stays there when a packaged entity inherits or is targeted", async () => {
    const entity = (name: string, table: string, extra: object[] = [], head: object = {}) => ({
      "object.entity": {
        ...head,
        name,
        children: [
          { "source.rdb": { "@table": table } },
          { "field.long": { name: "id" } },
          { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
          ...extra,
        ],
      },
    });
    const { browserModel } = await loadBoth(JSON.stringify({
      "metadata.root": {
        children: [
          entity("Audit", "audits"),
          entity("Audit", "retail_audits", [], { package: "retail" }),
          entity("Order", "orders", [
            {
              "field.enum": {
                name: "status",
                "@values": ["open", "done"],
                "@default": "open",
                children: [{ "transition.action": { name: "cancel", "@from": ["open"], "@to": "done", "@opens": "Audit.view" } }],
              },
            },
          ]),
          {
            "object.entity": {
              package: "retail",
              name: "RetailOrder",
              extends: "Order",
              children: [{ "source.rdb": { "@table": "retail_orders" } }],
            },
          },
          {
            "api.operational": {
              name: "BaseApi",
              children: [{ "operation.command": { name: "flagOrder", "@objectRef": "retail::RetailOrder", "@opens": "Audit.list" } }],
            },
          },
        ],
      },
    }));
    const retailOrder = browserModel.objects().find((o) => o.name === "RetailOrder")!;
    const opened = buildListDescriptor(browserModel, retailOrder).actions.flatMap((a) => (a.opens ? [[a.name, a.opens.place]] : []));
    expect(opened).toEqual([["cancel", "Audit.view"], ["flagOrder", "Audit.list"]]);
    const arrows = buildPlacesDescriptor(browserModel).arrows.filter((a) => a.from.startsWith("RetailOrder.") && a.kind === "written");
    expect(arrows.map((a) => a.to).sort()).toEqual(["Audit.list", "Audit.view"]);
  });

  test("command @opens resolves from API package and inherited transition @opens resolves from declaring entity package", async () => {
    const { listSurfaceOf } = await import(resolve(REPO_ROOT, "server/typescript/packages/codegen-ts/src/templates/list-surface.ts"));
    const twoPkgModel = JSON.stringify({
      "metadata.root": {
        children: [
          {
            "object.entity": {
              package: "core",
              name: "Audit",
              children: [
                { "source.rdb": { "@table": "core_audits" } },
                { "field.long": { name: "id" } },
                { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
              ],
            },
          },
          {
            "object.entity": {
              package: "core",
              name: "Order",
              children: [
                { "source.rdb": { "@table": "orders" } },
                { "field.long": { name: "id" } },
                { "field.long": { name: "auditId" } },
                {
                  "field.enum": {
                    name: "status",
                    "@values": ["open", "done"],
                    "@default": "open",
                    children: [{ "transition.action": { name: "cancel", "@from": ["open"], "@to": "done", "@opens": "Audit.view" } }],
                  },
                },
                { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
                { "identity.reference": { name: "fkAudit", "@fields": ["auditId"], "@references": "core::Audit" } },
                { "group.views": { name: "list", "@views": ["id", "status"] } },
              ],
            },
          },
          {
            "object.value": {
              package: "core",
              name: "OrderKey",
              children: [{ "field.long": { name: "id", extends: "core::Order.id" } }],
            },
          },
          {
            "object.entity": {
              package: "retail",
              name: "Audit",
              children: [
                { "source.rdb": { "@table": "retail_audits" } },
                { "field.long": { name: "id" } },
                { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
              ],
            },
          },
          {
            "object.entity": {
              package: "retail",
              name: "RetailOrder",
              extends: "core::Order",
              children: [
                { "source.rdb": { "@table": "retail_orders" } },
                { "field.long": { name: "retailAuditId" } },
                { "identity.reference": { name: "fkRetailAudit", "@fields": ["retailAuditId"], "@references": "retail::Audit" } },
              ],
            },
          },
          {
            "object.value": {
              package: "retail",
              name: "ReviewResult",
              children: [{ "field.long": { name: "auditId", extends: "retail::Audit.id" } }],
            },
          },
          {
            "api.operational": {
              package: "retail",
              name: "RetailApi",
              children: [
                {
                  "operation.command": {
                    name: "reviewOrder",
                    "@inputRef": "core::OrderKey",
                    "@outputRef": "ReviewResult",
                    "@opens": "Audit.view",
                  },
                },
              ],
            },
          },
        ],
      },
    });

    const { root, browserModel } = await loadBoth(twoPkgModel);
    for (const [pkg, name] of [["core", "Order"], ["retail", "RetailOrder"]] as const) {
      const serverObj = root.objects().find((o) => o.name === name && (o.package ?? "") === pkg)!;
      const browserObj = browserModel.objects().find((o) => o.name === name && (o.package ?? "") === pkg)!;
      const desc = buildListDescriptor(browserModel, browserObj);
      const genSurface = listSurfaceOf(serverObj, root, Object.keys(desc.groups), () => true);
      expect(
        desc.actions.map((a) => ({ name: a.name, opens: a.opens })),
        `${pkg}::${name} action opens`,
      ).toEqual(
        genSurface.actions.map((a: Record<string, unknown>) => ({ name: a.name, opens: a.opens })),
      );
    }
    expect(buildPlacesDescriptor(browserModel).arrows).toEqual(screenMap(root).arrows);
  });
});

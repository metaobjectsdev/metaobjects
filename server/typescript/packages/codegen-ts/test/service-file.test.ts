// The service layer's generators (ADR-0067 layers 4 and 5): which entities get operations, where
// the files go in each layout, what the package's service is named, and the refusals. Behaviour is
// gated by the api-contract service lane and compilation by the service compile gate, both in
// `integration-tests`; this file holds the walk and the paths.
import { describe, expect, test } from "bun:test";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { InMemoryStringSource, loadUris, MetaDataLoader, type MetaRoot } from "@metaobjectsdev/metadata";
import { apiDocsFile, contractTypes, entityFile, openApiFile, queriesFile, routesFile, routesFileHono, serviceFile, serviceRoutesFile, serviceRoutesHonoFile } from "../src/generators/index.js";
import { defineConfig, runGen, type OutputLayout } from "../src/index.js";
import { serviceHonoRoutesName, serviceModelOf, serviceRoutesName, serviceTypeName } from "../src/service-walk.js";
import { makeScratchDir, removeTree } from "../src/scratch-dir.js";
import type { Generator } from "../src/generator.js";

const FITNESS = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "..", "..", "..", "..", "..", "fixtures", "persistence-conformance", "canonical", "meta.fitness.json",
);

const entity = (name: string, extra: unknown[] = [], table = `${name.toLowerCase()}s`) => ({
  "object.entity": {
    name,
    children: [
      { "source.rdb": { "@table": table } },
      { "field.long": { name: "id" } },
      { "field.string": { name: "title", "@maxLength": 80 } },
      { "identity.primary": { name: "pk", "@fields": ["id"] } },
      ...extra,
    ],
  },
});

async function load(pkg: string, children: unknown[]): Promise<MetaRoot> {
  const result = await new MetaDataLoader({ strict: true }).load([
    new InMemoryStringSource(JSON.stringify({ "metadata.root": { package: pkg, children } }), { id: "service.json" }),
  ]);
  expect(result.errors.map((e) => e.message)).toEqual([]);
  return result.root;
}

async function gen(
  root: MetaRoot,
  generators: Generator[],
  layout: OutputLayout = "package",
  extra: Record<string, unknown> = {},
): Promise<Record<string, string>> {
  const dir = makeScratchDir("service-file-");
  try {
    const r = await runGen({
      config: defineConfig({ outDir: "gen", extStyle: "js", dialect: "postgres", outputLayout: layout, generators, ...extra }),
      metadata: root,
      projectRoot: dir,
      dryRun: true,
    });
    const out = join(dir, "gen");
    return Object.fromEntries([...(r.rendered ?? new Map<string, string>())].map(([path, content]) => [path.slice(out.length + 1), content]));
  } finally {
    removeTree(dir);
  }
}

const tier = (): Generator[] => [entityFile(), contractTypes(), serviceFile(), serviceRoutesFile()];
const servicePaths = (files: Record<string, string>) =>
  Object.keys(files).filter((p) => p.includes("/service/") || p.includes("/transport/") || p.startsWith("service/") || p.startsWith("transport/")).sort();

describe("service generators — what they write", () => {
  test("one file per operation, the index and the transport, under the package's directory", async () => {
    const root = await load("acme::shop", [entity("Order"), entity("Customer")]);
    expect(servicePaths(await gen(root, tier()))).toEqual([
      "acme/shop/service/createCustomer.ts",
      "acme/shop/service/createOrder.ts",
      "acme/shop/service/deleteCustomer.ts",
      "acme/shop/service/deleteOrder.ts",
      "acme/shop/service/getCustomer.ts",
      "acme/shop/service/getOrder.ts",
      "acme/shop/service/index.ts",
      "acme/shop/service/listCustomers.ts",
      "acme/shop/service/listOrders.ts",
      "acme/shop/service/updateCustomer.ts",
      "acme/shop/service/updateOrder.ts",
      "acme/shop/transport/fastify.ts",
    ]);
  });

  test("the flat layout keeps the package directory: two packages cannot both write service/index.ts", async () => {
    const root = await load("acme::shop", [entity("Order")]);
    const files = await gen(root, tier(), "flat");
    expect(files["acme/shop/service/index.ts"]).toContain("export function createShopService<A = unknown>(deps: ServiceDeps<A>): ShopService<A> {");
    // The entity module stays where the flat layout puts it, and the service reaches it.
    expect(files["acme/shop/service/createOrder.ts"]).toContain('from "../../../Order.js";');
  });

  test("on sqlite the service takes a sync or an async Drizzle driver, as the flat queries module does", async () => {
    const root = await load("acme::shop", [entity("Order")]);
    const files = await gen(root, [entityFile(), contractTypes(), serviceFile(), queriesFile()], "package", { dialect: "sqlite" });
    expect(files["acme/shop/service/index.ts"]).toContain('type Db = BaseSQLiteDatabase<"sync" | "async", unknown, Record<string, unknown>>;');
    expect(files["acme/shop/Order.queries.ts"]).toContain('type Db = BaseSQLiteDatabase<"sync" | "async", unknown, Record<string, unknown>>;');
  });

  test("the service is named for the package's last segment; the root package's is ModelService", () => {
    expect(serviceTypeName("acme::purchasing")).toBe("PurchasingService");
    expect(serviceTypeName("acme::purchase_orders")).toBe("PurchaseOrdersService");
    expect(serviceTypeName("")).toBe("ModelService");
    expect(serviceRoutesName("acme::purchasing")).toBe("purchasingServiceRoutes");
    expect(serviceHonoRoutesName("acme::purchasing")).toBe("purchasingServiceHonoRoutes");
  });

  test("a model with no store-backed entity gets no file, and a project that lists none sees no change", async () => {
    const root = await load("acme::shop", [{ "object.value": { name: "Money", children: [{ "field.long": { name: "cents" } }] } }]);
    expect(servicePaths(await gen(root, tier()))).toEqual([]);
    const withOrder = await load("acme::shop", [entity("Order")]);
    expect(servicePaths(await gen(withOrder, [entityFile(), contractTypes()]))).toEqual([]);
  });

  test("filter narrows the entities that get operations", async () => {
    const root = await load("acme::shop", [entity("Order"), entity("Customer")]);
    const onlyOrder = (e: { name: string }) => e.name === "Order";
    const files = await gen(root, [entityFile(), contractTypes(), serviceFile({ filter: onlyOrder }), serviceRoutesFile({ filter: onlyOrder })]);
    expect(servicePaths(files).filter((p) => p.includes("Customer"))).toEqual([]);
    expect(files["acme/shop/service/index.ts"]).not.toContain("Customer");
  });

  test("a projection the entity-module generator's filter excludes is skipped with a warning, never imported", async () => {
    const view = {
      "object.projection": {
        name: "OrderView",
        children: [
          { "source.rdb": { "@kind": "view", "@view": "v_order" } },
          { "field.long": { name: "id", extends: "Order.id" } },
          { "identity.primary": { name: "pk", extends: "Order.pk" } },
          { "field.string": { name: "title", children: [{ "origin.passthrough": { "@from": "Order.title" } }] } },
        ],
      },
    };
    const root = await load("acme::shop", [entity("Order"), view]);
    const entitiesOnly = (e: { subType: string }) => e.subType === "entity";
    const dir = makeScratchDir("service-file-");
    try {
      const r = await runGen({
        config: defineConfig({
          outDir: "gen", extStyle: "js", dialect: "postgres", outputLayout: "package",
          generators: [entityFile({ filter: entitiesOnly }), contractTypes({ filter: entitiesOnly }), serviceFile(), serviceRoutesFile(), serviceRoutesHonoFile()],
        }),
        metadata: root,
        projectRoot: dir,
        dryRun: true,
      });
      const out = join(dir, "gen");
      const files = Object.fromEntries([...(r.rendered ?? new Map<string, string>())].map(([path, content]) => [path.slice(out.length + 1), content]));
      expect(Object.keys(files).some((p) => p.endsWith("OrderView.ts"))).toBe(false);
      const service = Object.entries(files).filter(([p]) => p.includes("/service/") || p.includes("/transport/")).map(([, c]) => c).join("\n");
      expect(service).toContain("Order");
      expect(service).not.toContain("OrderView");
      for (const gen of ["service", "service-routes", "service-routes-hono"]) {
        expect(r.warnings.some((w) => w.includes(`[${gen}]`) && w.includes('"acme::shop::OrderView"') && w.includes("filter"))).toBe(true);
      }
    } finally {
      removeTree(dir);
    }
  });

  test("the queries and CRUD routes skip a projection whose entity module is filtered out, never importing it", async () => {
    const view = {
      "object.projection": {
        name: "OrderView",
        children: [
          { "source.rdb": { "@kind": "view", "@view": "v_order" } },
          { "field.long": { name: "id", extends: "Order.id" } },
          { "identity.primary": { name: "pk", extends: "Order.pk" } },
          { "field.string": { name: "title", children: [{ "origin.passthrough": { "@from": "Order.title" } }] } },
        ],
      },
    };
    const root = await load("acme::shop", [entity("Order"), view]);
    const entitiesOnly = (e: { subType: string }) => e.subType === "entity";
    const dir = makeScratchDir("routes-queries-filtered-");
    try {
      const r = await runGen({
        config: defineConfig({
          outDir: "gen", extStyle: "js", dialect: "postgres", dbImport: "../db",
          generators: [entityFile({ filter: entitiesOnly }), queriesFile(), routesFile(), routesFileHono()],
        }),
        metadata: root,
        projectRoot: dir,
        dryRun: true,
      });
      const rendered = [...(r.rendered ?? new Map<string, string>())];
      expect(rendered.some(([p]) => p.includes("OrderView"))).toBe(false);
      expect(rendered.map(([, c]) => c).join("\n")).not.toContain("OrderView");
      expect(rendered.some(([p]) => p.endsWith("Order.queries.ts"))).toBe(true);
      for (const gen of ["queries-file", "routes-file", "routes-file-hono"]) {
        expect(r.warnings.some((w) => w.includes(`[${gen}]`) && w.includes('"acme::shop::OrderView"') && w.includes("filter"))).toBe(true);
      }
    } finally {
      removeTree(dir);
    }
  });

  test("the OpenAPI document and the api reference leave out the routes and queries a skipped projection never got", async () => {
    const view = {
      "object.projection": {
        name: "OrderView",
        children: [
          { "source.rdb": { "@kind": "view", "@view": "v_order" } },
          { "field.long": { name: "id", extends: "Order.id" } },
          { "identity.primary": { name: "pk", extends: "Order.pk" } },
          { "field.string": { name: "title", children: [{ "origin.passthrough": { "@from": "Order.title" } }] } },
        ],
      },
    };
    const root = await load("acme::shop", [entity("Order"), view]);
    const entitiesOnly = (e: { subType: string }) => e.subType === "entity";
    const dir = makeScratchDir("docs-skipped-projection-");
    try {
      const r = await runGen({
        config: defineConfig({
          outDir: "gen", extStyle: "js", dialect: "postgres", dbImport: "../db",
          targets: { docs: { outDir: "docs" } },
          generators: [entityFile({ filter: entitiesOnly }), queriesFile(), routesFile(), openApiFile(), apiDocsFile()],
        }),
        metadata: root,
        projectRoot: dir,
        dryRun: true,
      });
      const rendered = new Map([...(r.rendered ?? new Map<string, string>())].map(([p, c]) => [p.slice(dir.length + 1), c]));
      const paths = Object.keys((JSON.parse(rendered.get("gen/openapi.json")!) as { paths: Record<string, unknown> }).paths);
      expect(paths).toContain("/orders");
      expect(paths.filter((p) => p.startsWith("/order_views"))).toEqual([]);
      const reference = rendered.get("docs/api/AGENT-API.md")!;
      const imported = [...reference.matchAll(/from "\.\/([^"]+\.(?:queries|routes))"/g)].map((m) => `gen/${m[1]}.ts`);
      expect(imported).toContain("gen/Order.queries.ts");
      expect(imported.filter((p) => !rendered.has(p))).toEqual([]);
      expect(reference).not.toContain("/order_views");
    } finally {
      removeTree(dir);
    }
  });

  test("the api reference names no entity module for a projection whose entity module was filtered out", async () => {
    const view = {
      "object.projection": {
        name: "OrderView",
        children: [
          { "source.rdb": { "@kind": "view", "@view": "v_order" } },
          { "field.long": { name: "id", extends: "Order.id" } },
          { "identity.primary": { name: "pk", extends: "Order.pk" } },
          { "field.string": { name: "title", children: [{ "origin.passthrough": { "@from": "Order.title" } }] } },
        ],
      },
    };
    const root = await load("acme::shop", [entity("Order"), view]);
    const entitiesOnly = (e: { subType: string }) => e.subType === "entity";
    const dir = makeScratchDir("docs-skipped-entity-module-");
    try {
      const r = await runGen({
        config: defineConfig({
          outDir: "gen", extStyle: "js", dialect: "postgres", dbImport: "../db",
          targets: { docs: { outDir: "docs" } },
          generators: [entityFile({ filter: entitiesOnly }), queriesFile(), routesFile(), apiDocsFile()],
        }),
        metadata: root,
        projectRoot: dir,
        dryRun: true,
      });
      const rendered = new Map([...(r.rendered ?? new Map<string, string>())].map(([p, c]) => [p.slice(dir.length + 1), c]));
      expect(rendered.has("gen/Order.ts")).toBe(true);
      expect(rendered.has("gen/OrderView.ts")).toBe(false);
      const reference = rendered.get("docs/api/AGENT-API.md")!;
      // Every module the reference tells a reader to import must be one this run wrote.
      const imported = [...reference.matchAll(/from "\.\/([^"]+)"/g)].map((m) => `gen/${m[1]}.ts`);
      expect(imported).toContain("gen/Order.ts");
      expect(imported.filter((p) => !rendered.has(p))).toEqual([]);
    } finally {
      removeTree(dir);
    }
  });

  test("two same-named projections in different packages are each warned about by qualified name", async () => {
    const view = {
      "object.projection": {
        name: "OrderView",
        children: [
          { "source.rdb": { "@kind": "view", "@view": "v_order" } },
          { "field.long": { name: "id", extends: "Order.id" } },
          { "identity.primary": { name: "pk", extends: "Order.pk" } },
          { "field.string": { name: "title", children: [{ "origin.passthrough": { "@from": "Order.title" } }] } },
        ],
      },
    };
    const source = (pkg: string) =>
      new InMemoryStringSource(
        JSON.stringify({ "metadata.root": { package: pkg, children: [entity("Order", [], `${pkg.replace("::", "_")}_orders`), view] } }),
        { id: `${pkg}.json` },
      );
    const loaded = await new MetaDataLoader({ strict: true }).load([source("a::shop"), source("b::shop")]);
    expect(loaded.errors.map((e) => e.message)).toEqual([]);
    const entitiesOnly = (e: { subType: string }) => e.subType === "entity";
    const dir = makeScratchDir("skip-warn-qualified-");
    try {
      const r = await runGen({
        config: defineConfig({
          outDir: "gen", extStyle: "js", dialect: "postgres", outputLayout: "package", dbImport: "../db",
          generators: [entityFile({ filter: entitiesOnly }), contractTypes({ filter: entitiesOnly }), queriesFile(), serviceFile()],
        }),
        metadata: loaded.root,
        projectRoot: dir,
        dryRun: true,
      });
      for (const gen of ["queries-file", "service"]) {
        for (const key of ["a::shop::OrderView", "b::shop::OrderView"]) {
          expect(r.warnings.filter((w) => w.includes(`[${gen}]`) && w.includes(`"${key}"`))).toHaveLength(1);
        }
      }
    } finally {
      removeTree(dir);
    }
  });

  test("a relative runtimeImport (an owned copy) is resolved from the file, one folder below the package", async () => {
    const root = await load("acme::shop", [entity("Order")]);
    const files = await gen(root, [entityFile(), contractTypes(), serviceFile({ runtimeImport: "../codegen/runtime" }), serviceRoutesFile({ runtimeImport: "../codegen/runtime" })]);
    expect(files["acme/shop/service/createOrder.ts"]).toContain('from "../../../../codegen/runtime/service/index.js";');
    expect(files["acme/shop/transport/fastify.ts"]).toContain('from "../../../../codegen/runtime/service/fastify.js";');
  });

  test("written to another target than the entity module's, it is refused by name", async () => {
    const root = await load("acme::shop", [entity("Order")]);
    await expect(
      gen(root, [entityFile(), contractTypes(), serviceFile({ target: "api" })], "package", {
        targets: { api: { outDir: "api" } },
        importBase: "@acme/model",
      }),
    ).rejects.toThrow(/service: write it to the entity module's target/);
  });
});

describe("service-routes-hono — the service's Hono transport", () => {
  const hono = (): Generator[] => [entityFile(), contractTypes(), serviceFile(), serviceRoutesHonoFile()];

  test("writes transport/hono.ts beside the service, in each layout, and no Fastify transport", async () => {
    const root = await load("acme::shop", [entity("Order")]);
    for (const layout of ["package", "flat"] as const) {
      const paths = servicePaths(await gen(root, hono(), layout)).filter((p) => p.includes("/transport/"));
      expect(paths).toEqual(["acme/shop/transport/hono.ts"]);
    }
  });

  test("mounts the package's service on a Hono app through the runtime's service/hono helpers", async () => {
    const root = await load("acme::shop", [entity("Order")]);
    const file = (await gen(root, hono()))["acme/shop/transport/hono.ts"]!;
    expect(file).toContain("export function shopServiceHonoRoutes");
    expect(file).toContain('from "@metaobjectsdev/runtime-ts/service/hono";');
  });

  test("both transports can be written for one service", async () => {
    const root = await load("acme::shop", [entity("Order")]);
    const paths = servicePaths(await gen(root, [...tier(), serviceRoutesHonoFile()])).filter((p) => p.includes("/transport/"));
    expect(paths).toEqual(["acme/shop/transport/fastify.ts", "acme/shop/transport/hono.ts"]);
  });
});

describe("service walk — which entities get the derived operations", () => {
  test("over the fitness corpus: every object the flat routes serve, single-key where keyed", async () => {
    const result = await loadUris([pathToFileURL(FITNESS).href]);
    expect(result.errors).toEqual([]);
    const entities = serviceModelOf(result.root).flatMap((p) => p.entities);
    const byName = new Map(entities.map((e) => [e.obj.name, e]));
    expect(byName.has("Program")).toBe(true);
    // A concrete entity that inherits its fields from an abstract one.
    expect(byName.has("Gadget")).toBe(true);
    // The abstract level has no table of its own.
    expect(byName.has("Labeled")).toBe(false);
    // A single-table hierarchy: the base is polymorphic and read-only (the union has no single
    // writable shape), each concrete subtype has the five operations on the base table, scoped to
    // its discriminator value, at the base path plus its segment (FR-017).
    expect(byName.get("Auth")?.verbs).toEqual(["list", "get"]);
    const bridge = byName.get("BridgeAuth")!;
    expect(bridge.verbs).toEqual(["list", "get", "create", "update", "delete"]);
    expect(bridge.storage.name).toBe("Auth");
    expect(bridge.path).toBe("/auths/bridge");
    expect(bridge.discriminator).toEqual({ field: "type", value: "Bridge" });
    // A served report has a list and no key.
    const report = byName.get("FitnessTotals")!;
    expect(report.kind).toBe("report");
    expect(report.verbs).toEqual(["list"]);
  });
});

// ADR-0066 on the generated side: the lifecycle, the declared operations, the permission points
// and the three `rules.*` keys that change what is generated. Behaviour over HTTP is gated by the
// api-contract rules corpus (`integration-tests/test/api-contract-rules.test.ts`).
const order = (transitions: unknown[], extra: unknown[] = []) =>
  entity("Order", [
    {
      "field.enum": {
        name: "status",
        "@values": ["open", "paid", "void"],
        "@default": "open",
        children: transitions,
      },
    },
    ...extra,
  ]);
const pay = { "transition.action": { name: "pay", "@from": ["open"], "@to": "paid" } };
const voidIt = { "transition.action": { name: "void", "@from": ["open", "paid"], "@to": "void", "@public": true } };
const api = (...ops: unknown[]) => ({ "api.operational": { name: "Shop", children: ops } });
const settlement = {
  "object.value": {
    name: "Settlement",
    children: [{ "field.long": { name: "orderId", extends: "Order.id" } }, { "field.string": { name: "reference", "@maxLength": 40 } }],
  },
};
// Keyed by its input's borrowed key (`orderId` extends `Order.id`, ADR-0066 §3).
const settle = {
  "operation.command": { name: "settle", "@inputRef": "Settlement", "@transitions": ["pay"], "@permission": "shop.settle" },
};

async function withSettings(root: MetaRoot, settings: Partial<MetaRoot["rulesSettings"]>): Promise<MetaRoot> {
  root.rulesSettings = { ...root.rulesSettings, ...settings };
  return root;
}

describe("service generators — lifecycles and declared operations (ADR-0066)", () => {
  test("each unclaimed transition derives a command file and a route; a claimed one derives neither", async () => {
    const root = await load("acme::shop", [order([pay, voidIt]), settlement, api(settle)]);
    const files = await gen(root, tier());
    expect(servicePaths(files)).toContain("acme/shop/service/voidOrder.ts");
    expect(servicePaths(files)).toContain("acme/shop/service/settle.ts");
    // `pay` is claimed by `settle`, so under the default `unclaimed` it has no command of its own.
    expect(servicePaths(files)).not.toContain("acme/shop/service/payOrder.ts");
    expect(files["acme/shop/transport/fastify.ts"]).toContain('"/orders/:id/void"');
    expect(files["acme/shop/transport/fastify.ts"]).not.toContain('"/orders/:id/pay"');
    // The derived permission name of a transition is `<package>.<Entity>.<transition>`; `void` is public.
    expect(files["acme/shop/service/index.ts"]).toContain('export type ShopPermission = "shop.settle";');
  });

  test("rules.lifecycle.commands: all derives a command for a claimed transition too; none derives none", async () => {
    const all = await gen(await withSettings(await load("acme::shop", [order([pay, voidIt]), settlement, api(settle)]), { lifecycleCommands: "all" }), tier());
    expect(servicePaths(all)).toContain("acme/shop/service/payOrder.ts");
    expect(all["acme/shop/service/payOrder.ts"]).toContain('"acme::shop.Order.pay"');
    const none = await gen(await withSettings(await load("acme::shop", [order([pay, voidIt]), settlement, api(settle)]), { lifecycleCommands: "none" }), tier());
    expect(servicePaths(none).filter((p) => /(pay|void)Order/.test(p))).toEqual([]);
    expect(servicePaths(none)).toContain("acme/shop/service/settle.ts");
  });

  test("rules.lifecycle.create: initial checks a create's state against the initial one; any does not", async () => {
    const initial = await gen(await load("acme::shop", [order([pay])]), tier());
    expect(initial["acme/shop/service/createOrder.ts"]).toContain('checkCreateState(values, { status: "open" });');
    const any = await gen(await withSettings(await load("acme::shop", [order([pay])]), { lifecycleCreate: "any" }), tier());
    expect(any["acme/shop/service/createOrder.ts"]).not.toContain("checkCreateState(");
    // A lifecycle field is moved only by a transition, under either setting.
    expect(any["acme/shop/service/updateOrder.ts"]).toContain('checkStateManaged(');
  });

  test("rules.permissions.names: require refuses a point with no @permission, naming the name it would derive", async () => {
    const root = await withSettings(await load("acme::shop", [order([pay])]), { permissionNames: "require" });
    await expect(gen(root, tier())).rejects.toThrow(/acme::shop\.Order\.pay/);
    // A declared or public point passes.
    const declared = await withSettings(
      await load("acme::shop", [order([{ "transition.action": { name: "pay", "@from": ["open"], "@to": "paid", "@permission": "shop.pay" } }, voidIt])]),
      { permissionNames: "require" },
    );
    expect(servicePaths(await gen(declared, tier()))).toContain("acme/shop/service/payOrder.ts");
  });

  test("a declared binding on a derived route's method and path is refused by name", async () => {
    const clash = {
      "operation.query": {
        name: "peek",
        "@objectRef": "Order",
        "@outputRef": "Order",
        "@public": true,
        children: [{ "binding.rest": { "@method": "GET", "@path": "/orders/{id}" } }],
      },
    };
    const root = await load("acme::shop", [order([pay]), api(clash)]);
    await expect(gen(root, tier())).rejects.toThrow(/operation peek and Order get are both mounted on GET/);
  });

  test("a command that lists @transitions but addresses no row by key is refused: it has no row to move", async () => {
    const unkeyed = { "operation.command": { name: "settle", "@objectRef": "Order", "@transitions": ["pay"], "@permission": "shop.settle" } };
    const root = await load("acme::shop", [order([pay]), api(unkeyed)]);
    await expect(gen(root, tier())).rejects.toThrow(/command settle lists @transitions but addresses no row by key/);
  });

  test("a command that addresses no row by key and answers its target entity is refused, naming the command and what to change", async () => {
    const noInput = { "operation.command": { name: "openNext", "@outputRef": "Order", "@public": true } };
    await expect(gen(await load("acme::shop", [order([pay]), api(noInput)]), tier())).rejects.toThrow(
      /command openNext addresses no row by key and answers one Order \(@outputRef\); give it a key or answer a value object instead/,
    );
    const noteInput = { "object.value": { name: "NoteInput", children: [{ "field.string": { name: "note" } }] } };
    const withUnkeyedInput = { "operation.command": { name: "reopenLatest", "@inputRef": "NoteInput", "@outputRef": "Order", "@public": true } };
    await expect(gen(await load("acme::shop", [order([pay]), noteInput, api(withUnkeyedInput)]), tier())).rejects.toThrow(
      /command reopenLatest addresses no row by key and answers one Order \(@outputRef\); give it a key or answer a value object instead/,
    );
  });
});

describe("service generators — commands and keyed operations address the object's own storage", () => {
  const ticket = {
    "object.entity": {
      name: "Ticket",
      "@discriminator": "type",
      children: [
        { "source.rdb": { "@table": "tickets" } },
        { "field.long": { name: "id" } },
        { "field.enum": { name: "type", "@values": ["Bug", "Task"] } },
        { "identity.primary": { name: "pk", "@fields": ["id"] } },
      ],
    },
  };
  const bug = {
    "object.entity": {
      name: "BugTicket",
      extends: "Ticket",
      "@discriminatorValue": "Bug",
      children: [
        {
          "field.enum": {
            name: "status",
            "@values": ["open", "closed"],
            "@default": "open",
            children: [{ "transition.action": { name: "close", "@from": ["open"], "@to": "closed", "@public": true } }],
          },
        },
      ],
    },
  };
  test("a single-table subtype's transition command writes the base's table, scoped to its discriminator value", async () => {
    const files = await gen(await load("acme::desk", [ticket, bug]), tier());
    const close = files["acme/desk/service/closeBugTicket.ts"]!;
    expect(close).toBeDefined();
    // The subtype's module exports no table: the rows live in the base's.
    expect(close).toMatch(/import \{ tickets \} from "\.\.\/Ticket(\.js)?";/);
    expect(close).toContain('const cond = scoped(keyCondition(tickets, "id", id), scopeCondition(tickets, "type", "Bug"));');
  });

  test("a keyed declared operation on a single-table subtype reads only rows of its discriminator value", async () => {
    const peek = { "operation.query": { name: "peek", "@objectRef": "BugTicket", "@outputRef": "BugTicket", "@public": true } };
    const files = await gen(await load("acme::desk", [ticket, bug, api(peek)]), tier());
    const op = files["acme/desk/service/peek.ts"]!;
    expect(op).toMatch(/import \{ tickets \} from "\.\.\/Ticket(\.js)?";/);
    expect(op).toContain('const cond = scoped(keyCondition(tickets, "id", id), scopeCondition(tickets, "type", "Bug"));');
  });

  test("a command over a list of a subtype's keys loads and moves only rows of its discriminator value", async () => {
    const input = { "object.value": { name: "CloseAllInput", children: [{ "field.long": { name: "ids", extends: "BugTicket.id", isArray: true } }] } };
    const closeAll = { "operation.command": { name: "closeAll", "@inputRef": "CloseAllInput", "@transitions": ["close"], "@public": true } };
    const files = await gen(await load("acme::desk", [ticket, bug, input, api(closeAll)]), tier());
    const op = files["acme/desk/service/closeAll.ts"]!;
    expect(op).toContain("for (const id of distinctKeys(values.ids)) {");
    const cond = 'const cond = scoped(keyCondition(tickets, "id", id), scopeCondition(tickets, "type", "Bug"));';
    expect(op.split(cond)).toHaveLength(3); // once to load each row, once to move it
  });

  test("a sibling subtype's key in the input leaves the command's list of keys on its own target", async () => {
    const task = { "object.entity": { name: "TaskTicket", extends: "Ticket", "@discriminatorValue": "Task" } };
    const input = {
      "object.value": {
        name: "CloseAllInput",
        children: [
          { "field.long": { name: "bugIds", extends: "BugTicket.id", isArray: true } },
          { "field.long": { name: "parentTaskId", extends: "TaskTicket.id" } },
        ],
      },
    };
    const closeAll = { "operation.command": { name: "closeAll", "@objectRef": "BugTicket", "@inputRef": "CloseAllInput", "@transitions": ["close"], "@public": true } };
    const files = await gen(await load("acme::desk", [ticket, bug, task, input, api(closeAll)]), tier());
    expect(files["acme/desk/service/closeAll.ts"]!).toContain("for (const id of distinctKeys(values.bugIds)) {");
  });
});

describe("service generators — a command whose input lists its target's keys", () => {
  const settleAll = {
    "object.value": { name: "SettleAllInput", children: [{ "field.long": { name: "orderIds", extends: "Order.id", isArray: true } }] },
  };
  const command = (attrs: object) => ({ "operation.command": { name: "settleAll", "@inputRef": "SettleAllInput", "@public": true, ...attrs } });

  test("answers at the many-rows address and loads every row the list names", async () => {
    const files = await gen(await load("acme::shop", [order([pay]), settleAll, api(command({}))]), tier());
    expect(files["acme/shop/transport/fastify.ts"]).toContain('/orders/settleAll');
    const op = files["acme/shop/service/settleAll.ts"]!;
    expect(op).toContain("for (const id of distinctKeys(values.orderIds)) {");
    expect(op).toContain("loadForWrite(tx, orders, cond,");
    expect(files["acme/shop/service/index.ts"]).toMatch(/settleAll\(.*readonly rows: readonly Order\[\]/);
  });

  test("that answers one row of its target is refused, naming the command and its list", async () => {
    const root = await load("acme::shop", [order([pay]), settleAll, api(command({ "@outputRef": "Order" }))]);
    await expect(gen(root, tier())).rejects.toThrow(/command settleAll acts on every Order its SettleAllInput\.orderIds names/);
  });
});

describe("service generator — a store without interactive transactions (ADR-0067 §4)", () => {
  const noTx = (): Generator[] => [entityFile(), contractTypes(), serviceFile({ interactiveTransactions: false }), serviceRoutesFile()];
  const peek = { "operation.query": { name: "peek", "@objectRef": "Order", "@outputRef": "Order", "@public": true } };

  test("a package that declares a command is refused, naming the package, the command and the option", async () => {
    const root = await load("acme::shop", [order([pay]), settlement, api(settle)]);
    await expect(gen(root, noTx())).rejects.toThrow(
      /ERR_STORE_NO_INTERACTIVE_TX: package acme::shop declares command settle, and serviceFile\(\{ interactiveTransactions: false \}\)/,
    );
    // The same package generates with interactive transactions, the default.
    expect(servicePaths(await gen(root, tier()))).toContain("acme/shop/service/settle.ts");
  });

  test("a declared query is generated; the service offers no hooks and no event hook, and opens no transaction", async () => {
    const files = await gen(await load("acme::shop", [order([pay]), api(peek)]), noTx());
    expect(servicePaths(files)).toContain("acme/shop/service/peek.ts");
    const index = files["acme/shop/service/index.ts"]!;
    expect(index).not.toContain("ShopHooks");
    expect(index).not.toContain("ShopEvents");
    expect(index).not.toContain("readonly hooks?");
    for (const op of ["createOrder", "updateOrder", "deleteOrder", "payOrder"]) {
      const file = files[`acme/shop/service/${op}.ts`]!;
      expect(file).toContain("withoutTransaction(deps.db, opts.tx,");
      expect(file).not.toContain("inWriteTransaction");
      expect(file).not.toContain("deps.hooks");
      expect(file).not.toContain("emitWrite");
    }
    // The transition keeps its guarded update, which holds without a transaction.
    expect(files["acme/shop/service/payOrder.ts"]).toContain("makeTransition(");
  });
});

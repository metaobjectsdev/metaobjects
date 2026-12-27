// End-to-end behavioural, rendering, and strict-compile tests for view groups on
// generated TypeScript screens (constants, forms, records, list columns, grid hooks,
// hooks keyed by entry text, inheritance on extended objects, and projection refusals).

import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import ts from "typescript";
import { CodegenError, defineConfig, runGen, type Generator } from "@metaobjectsdev/codegen-ts";
import { entityFile } from "@metaobjectsdev/codegen-ts/generators";
import {
  InMemoryStringSource,
  MetaDataLoader,
  MetaView,
  TYPE_VIEW,
  TypeId,
  composeRegistry,
  coreProviders,
  type MetaDataTypeProvider,
} from "@metaobjectsdev/metadata";
import { recordAdmin, tanstackGrid, tanstackGridHook, tanstackQuery } from "../src/index.js";

setDefaultTimeout(60_000);

const REPO = resolve(import.meta.dir, "../../../../..");
const PACKAGES = resolve(import.meta.dir, "..", "..");
const CLIENT = resolve(REPO, "client", "web", "packages");

const { formFile, recordFile, screensModelFile } = (await import(
  join(PACKAGES, "codegen-ts-react", "src", "index.ts"),
)) as {
  formFile: (opts?: { filter?: (e: any) => boolean; componentMap?: string; screens?: string | boolean }) => Generator;
  recordFile: (opts?: { filter?: (e: any) => boolean; componentMap?: string; screens?: string }) => Generator;
  screensModelFile: (opts?: { filter?: (e: any) => boolean }) => Generator;
};

const REACT_PKG = join(CLIENT, "react");
const TANSTACK_PKG = join(CLIENT, "tanstack");
const fromReact = createRequire(join(REACT_PKG, "package.json"));
const fromTanstack = createRequire(join(TANSTACK_PKG, "package.json"));
const fromCodegen = createRequire(join(PACKAGES, "codegen-ts", "package.json"));

await import(join(REACT_PKG, "test/setup.ts"));
const reactRuntime = await import(join(REACT_PKG, "src/index.ts"));
const tanstackRuntime = await import(join(TANSTACK_PKG, "src/index.ts"));
const runtimeWeb = await import(join(CLIENT, "runtime-web", "src", "index.ts"));
const React = fromReact("react");
const { cleanup, fireEvent, render, waitFor } = fromReact("@testing-library/react");
const { QueryClient, QueryClientProvider } = fromTanstack("@tanstack/react-query");

const g = globalThis as Record<string, unknown>;
const win = g.window as Record<string, unknown> | undefined;
for (const name of ["HTMLElement", "Element", "Node", "FileList", "File", "Blob"]) {
  if (g[name] === undefined && win !== undefined) g[name] = win[name];
}

const dirs: string[] = [];
afterEach(() => {
  cleanup();
  while (dirs.length > 0) {
    rmSync(dirs.pop()!, { recursive: true, force: true });
  }
});

function scratchDir(prefix: string): string {
  const base = process.env.DEV_SCRATCH && process.env.DEV_SCRATCH !== "" ? process.env.DEV_SCRATCH : tmpdir();
  const dir = mkdtempSync(join(base, prefix));
  dirs.push(dir);
  return dir;
}

const badgeProvider: MetaDataTypeProvider = {
  id: "test-badge-views",
  dependencies: ["metaobjects-core-types"],
  description: "Test app-owned badge view.",
  registerTypes(registry) {
    registry.register({
      typeId: new TypeId(TYPE_VIEW, "badge"),
      description: "App-owned status badge view.",
      factory: (typeId, name) => new MetaView(typeId, name),
      childRules: [],
      attributes: [],
    });
  },
};

const COMPILER_OPTIONS: ts.CompilerOptions = {
  strict: true,
  exactOptionalPropertyTypes: true,
  noUncheckedIndexedAccess: true,
  verbatimModuleSyntax: true,
  isolatedModules: true,
  jsx: ts.JsxEmit.ReactJSX,
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  lib: ["lib.es2023.d.ts", "lib.dom.d.ts"],
  types: [],
  skipLibCheck: true,
  noEmit: true,
  paths: {
    "@metaobjectsdev/runtime-web": [join(CLIENT, "runtime-web", "src", "index.ts")],
    "@metaobjectsdev/runtime-ts": [join(PACKAGES, "runtime-ts", "src", "index.ts")],
    "@metaobjectsdev/runtime-ts/*": [join(PACKAGES, "runtime-ts", "src", "*")],
    "@metaobjectsdev/react": [join(CLIENT, "react", "src", "index.ts")],
    "@metaobjectsdev/react/*": [join(CLIENT, "react", "src", "*")],
    "@metaobjectsdev/tanstack": [join(CLIENT, "tanstack", "src", "index.ts")],
    "react": [join(CLIENT, "react", "node_modules", "@types", "react")],
    "react/*": [join(CLIENT, "react", "node_modules", "@types", "react", "*")],
    "react-hook-form": [join(CLIENT, "react", "node_modules", "react-hook-form")],
    "@hookform/resolvers/*": [join(CLIENT, "react", "node_modules", "@hookform/resolvers", "*")],
    "zod": [join(CLIENT, "react", "node_modules", "zod")],
    "zod/*": [join(CLIENT, "react", "node_modules", "zod", "*")],
    "@tanstack/react-query": [join(CLIENT, "tanstack", "node_modules", "@tanstack/react-query")],
    "@tanstack/react-table": [join(CLIENT, "tanstack", "node_modules", "@tanstack/react-table")],
    "drizzle-orm": [join(PACKAGES, "codegen-ts", "node_modules", "drizzle-orm")],
    "drizzle-orm/*": [join(PACKAGES, "codegen-ts", "node_modules", "drizzle-orm", "*")],
  },
};

function compile(dir: string, files: string[]): string[] {
  const program = ts.createProgram(files.map((f) => join(dir, f)), COMPILER_OPTIONS);
  return ts.getPreEmitDiagnostics(program).map((d) => {
    const where = d.file !== undefined && d.start !== undefined
      ? `${d.file.fileName.replace(`${dir}/`, "")}:${d.file.getLineAndCharacterOfPosition(d.start).line + 1}`
      : "(global)";
    return `${where} TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`;
  });
}

function makeModuleEvaluator(outDir: string, screensModule?: Record<string, unknown>) {
  const cache = new Map<string, Record<string, unknown>>();
  const load = (name: string): Record<string, unknown> => {
    const hit = cache.get(name);
    if (hit !== undefined) return hit;
    const exports: Record<string, unknown> = {};
    cache.set(name, exports);
    const read = (ext: string): string | undefined => {
      try { return readFileSync(join(outDir, name + ext), "utf8"); } catch { return undefined; }
    };
    const src = read(".tsx") ?? read(".ts");
    if (src === undefined) throw new Error(`Module not found in ${outDir}: ${name}`);
    const js = ts.transpileModule(src, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
      },
    }).outputText;
    const req = (spec: string): unknown => {
      if (spec === "../screens" && screensModule !== undefined) return screensModule;
      if (spec === "../db") return { db: undefined };
      if (spec.startsWith(".")) return load(basename(spec).replace(/\.[jt]sx?$/, ""));
      if (spec === "@metaobjectsdev/runtime-web") return runtimeWeb;
      if (spec === "@metaobjectsdev/react") return reactRuntime;
      if (spec === "@metaobjectsdev/tanstack") return tanstackRuntime;
      if (spec === "zod") return fromCodegen("zod");
      if (spec.startsWith("drizzle-orm")) return fromCodegen(spec);
      if (spec.startsWith("@tanstack/")) return fromTanstack(spec);
      return fromReact(spec);
    };
    new Function("exports", "require", js)(exports, req);
    return exports;
  };
  return load;
}

type Json = Record<string, unknown>;

async function loadModel(children: Json[]) {
  const registry = composeRegistry([...coreProviders, badgeProvider], { validate: true });
  const { root, errors } = await new MetaDataLoader({ strict: true, registry }).load([
    new InMemoryStringSource(JSON.stringify({ "metadata.root": { package: "shop", children } })),
  ]);
  expect(errors.map((e) => `${(e as Error & { code?: string }).code ?? ""}: ${e.message}`)).toEqual([]);
  return root;
}

const SHOP_MODEL: Json[] = [
  {
    "object.entity": {
      name: "Tracked",
      abstract: true,
      children: [
        {
          "field.long": {
            name: "id",
            "@sortable": true,
            children: [
              { "view.text": { name: "plain", "@title": "ID" } },
              { "view.hotlink": { name: "link", "@title": "Open" } },
            ],
          },
        },
        { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
        { "field.timestamp": { name: "createdAt", "@autoSet": "onCreate" } },
        { "field.timestamp": { name: "updatedAt", "@autoSet": "onUpdate" } },
        { "group.views": { name: "stamps", "@title": "Timestamps", "@views": ["createdAt", "updatedAt"] } },
      ],
    },
  },
  {
    "object.entity": {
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
      name: "Order",
      extends: "Tracked",
      children: [
        { "source.rdb": { "@table": "orders" } },
        { "identity.primary": { name: "pk", extends: "Tracked.pk", "@fields": ["id"] } },
        { "field.long": { name: "customerId", "@required": true } },
        { "field.string": { name: "orderNumber", "@required": true, "@sortable": true, "@mutability": "writeOnce" } },
        {
          "field.string": {
            name: "email",
            children: [
              { "view.text": { name: "plain", "@title": "Raw Email" } },
              {
                "view.text": {
                  name: "entry",
                  "@title": "Contact Email",
                  children: [
                    { "validator.required": { name: "reqEmail" } },
                    { "validator.regex": { name: "looksLikeEmail", "@pattern": "^[^@ ]+@[^@ ]+$" } },
                  ],
                },
              },
            ],
          },
        },
        {
          "field.enum": {
            name: "status",
            "@values": ["pending", "shipped", "cancelled"],
            children: [{ "view.badge": {} }],
          },
        },
        { "field.string": { name: "notes" } },
        { "relationship.association": { name: "customer", "@objectRef": "Customer", "@cardinality": "one" } },
        { "identity.reference": { name: "fkCustomer", "@fields": ["customerId"], "@references": "Customer" } },
        // layout.dataGrid @columns says only [orderNumber]; written `list` group MUST win.
        {
          "layout.dataGrid": {
            name: "default",
            "@columns": ["orderNumber"],
            "@pageSize": 10,
            "@filterable": true,
          },
        },
        {
          "group.views": {
            name: "list",
            "@title": "Orders",
            "@description": "Shows id twice: as text and as a link.",
            "@views": ["id", "id.link", "orderNumber", "email.entry", "status"],
          },
        },
        {
          "group.views": {
            name: "view",
            "@views": ["orderNumber", "id", "id.link", "status", "email.entry"],
          },
        },
        {
          "group.views": {
            name: "create",
            "@views": ["id", "createdAt", "email.plain", "orderNumber", "customerId"],
          },
        },
        {
          "group.views": {
            name: "update",
            "@views": ["id", "id.link", "email.entry", "email.plain", "orderNumber", "createdAt"],
          },
        },
      ],
    },
  },
  {
    "object.entity": {
      name: "OrderExtended",
      extends: "Order",
      children: [
        { "source.rdb": { "@role": "primary", "@table": "orders" } },
        { "source.rdb": { "@role": "replica", "@kind": "view", "@view": "v_order_extended" } },
        {
          "field.string": {
            name: "customerName",
            "@title": "Customer",
            children: [
              { "origin.passthrough": { "@from": "Customer.name", "@via": "OrderExtended.customer" } },
            ],
          },
        },
        // Replaces `list` to include joined `customerName`, inherits `stamps`, `view`, `create`, `update`.
        {
          "group.views": {
            name: "list",
            "@views": ["id", "id.link", "customerName", "orderNumber"],
          },
        },
      ],
    },
  },
  {
    "object.projection": {
      name: "OrderSummary",
      children: [
        { "source.rdb": { "@kind": "view", "@view": "v_order_summary" } },
        {
          "field.long": {
            name: "id",
            extends: "Order.id",
            children: [{ "origin.passthrough": { "@from": "Order.id" } }],
          },
        },
        {
          "field.string": {
            name: "orderNumber",
            children: [{ "origin.passthrough": { "@from": "Order.orderNumber" } }],
          },
        },
        { "identity.primary": { name: "pk", extends: "Order.pk", "@fields": ["id"] } },
        { "group.views": { name: "list", "@views": ["id", "id.link", "orderNumber"] } },
        { "group.views": { name: "view", "@views": ["orderNumber", "id.link"] } },
      ],
    },
  },
];

describe("view groups on TypeScript screens", () => {
  test("constants expose typed ordered group entries keyed by entry text, including inherited groups", async () => {
    const outDir = scratchDir("groups-constants-");
    const root = await loadModel(SHOP_MODEL);
    await runGen({
      config: defineConfig({
        outDir,
        extStyle: "none",
        dbImport: "../db",
        dialect: "postgres",
        outputLayout: "flat",
        generators: [entityFile(), tanstackQuery()],
      }),
      metadata: root,
    });

    const load = makeModuleEvaluator(outDir);
    const Order = load("Order").Order as any;
    expect(Order.$groups.list.name).toBe("list");
    expect(Order.$groups.list.title).toBe("Orders");
    expect(Order.$groups.list.description).toBe("Shows id twice: as text and as a link.");
    expect(Order.$groups.list.order).toEqual(["id", "id.link", "orderNumber", "email.entry", "status"]);
    expect(Order.$groups.list.entries.id).toMatchObject({
      key: "id",
      field: "id",
      view: "text",
      viewName: "plain",
      label: "ID",
    });
    expect(Order.$groups.list.entries["id.link"]).toMatchObject({
      key: "id.link",
      field: "id",
      view: "hotlink",
      viewName: "link",
      label: "Open",
    });
    expect(Order.$groups.update.entries["email.entry"].rules.pattern.value).toBeInstanceOf(RegExp);
    expect(Order.$groups.stamps.order).toEqual(["createdAt", "updatedAt"]);

    // Extended object inherits `stamps`, `view`, `create`, `update` and overrides `list`.
    const OrderExtended = load("OrderExtended").OrderExtended as any;
    expect(OrderExtended.$groups.stamps.order).toEqual(["createdAt", "updatedAt"]);
    expect(OrderExtended.$groups.view.order).toEqual(["orderNumber", "id", "id.link", "status", "email.entry"]);
    expect(OrderExtended.$groups.create.order).toEqual(["id", "createdAt", "email.plain", "orderNumber", "customerId"]);
    expect(OrderExtended.$groups.list.order).toEqual(["id", "id.link", "customerName", "orderNumber"]);

    // Projection exposes its read groups too.
    const OrderSummary = load("OrderSummary").OrderSummary as any;
    expect(OrderSummary.$groups.list.order).toEqual(["id", "id.link", "orderNumber"]);
    expect(OrderSummary.$groups.view.order).toEqual(["orderNumber", "id.link"]);

    // Plain object without groups has NO `$groups` property at all.
    const Customer = load("Customer").Customer as any;
    expect("$groups" in Customer).toBe(false);
    expect(readFileSync(join(outDir, "Customer.ts"), "utf8")).not.toContain("$groups");
  });

  test("list columns draw one field twice (`id`, `id.link`), win over @columns, support `cells` hook and sorting on both columns", async () => {
    const outDir = scratchDir("groups-list-");
    const root = await loadModel(SHOP_MODEL);
    await runGen({
      config: defineConfig({
        outDir,
        extStyle: "none",
        dbImport: "../db",
        dialect: "postgres",
        outputLayout: "flat",
        generators: [
          entityFile(),
          tanstackGrid(),
          tanstackGridHook(),
        ],
      }),
      metadata: root,
    });

    const load = makeModuleEvaluator(outDir);
    const { orderDefaultColumns, orderDefaultGrid } = load("Order.columns") as any;
    // Written `list` group wins over `layout.dataGrid @columns: ["orderNumber"]`, while keeping pageSize: 10.
    expect(orderDefaultGrid.pageSize).toBe(10);
    expect(orderDefaultColumns.map((c: any) => ({
      id: c.id,
      accessorKey: c.accessorKey,
      header: c.header,
      view: c.meta.view,
      sortable: c.meta.sortable,
    }))).toEqual([
      { id: "id", accessorKey: "id", header: "ID", view: "text", sortable: true },
      { id: "id.link", accessorKey: "id", header: "Open", view: "hotlink", sortable: true },
      { id: "orderNumber", accessorKey: "orderNumber", header: "Order Number", view: "text", sortable: true },
      { id: "email.entry", accessorKey: "email", header: "Contact Email", view: "text", sortable: false },
      { id: "status", accessorKey: "status", header: "Status", view: "badge", sortable: false },
    ]);

    // Projection `OrderSummary` has NO `layout.dataGrid` — its written `list` group still emits columns + hook!
    const { orderSummaryListColumns } = load("OrderSummary.columns") as any;
    expect(orderSummaryListColumns.map((c: any) => [c.id, c.accessorKey, c.meta.view])).toEqual([
      ["id", "id", "text"],
      ["id.link", "id", "hotlink"],
      ["orderNumber", "orderNumber", "text"],
    ]);

    // Render EntityGrid with `useOrderDefaultGrid` + `draw` + `cells` keyed by entry text.
    const { useOrderDefaultGrid } = load("Order.grid") as any;
    const requestedPaths: string[] = [];
    const fetcher = async <T,>(path: string): Promise<T> => {
      requestedPaths.push(path);
      return {
        rows: [
          {
            id: 42,
            customerId: 7,
            orderNumber: "ORD-042",
            email: "alice@example.com",
            status: "shipped",
            notes: null,
            createdAt: "2026-12-20T00:00:00Z",
            updatedAt: "2026-12-21T00:00:00Z",
          },
        ],
        total: 1,
      } as T;
    };

    const draw = {
      hotlink: (v: unknown) => React.createElement("a", { href: `/orders/${v}`, "data-draw": "hotlink" }, `View #${v}`),
      badge: (v: unknown) => React.createElement("span", { "data-draw": "badge" }, `[${v}]`),
    };

    function Harness({ useCellsHook }: { useCellsHook: boolean }) {
      const grid = useOrderDefaultGrid();
      return React.createElement(tanstackRuntime.EntityGrid, {
        ...grid,
        columns: orderDefaultColumns,
        grid: orderDefaultGrid,
        draw,
        cells: useCellsHook
          ? {
              "id.link": (row: any) =>
                React.createElement("button", { type: "button", "data-cell": "id.link" }, `Open ${row.orderNumber}`),
            }
          : undefined,
      });
    }

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container, rerender } = render(
      React.createElement(
        QueryClientProvider,
        { client: qc },
        React.createElement(
          tanstackRuntime.EntityFetcherProvider,
          { fetcher, baseUrl: "/api" },
          React.createElement(Harness, { useCellsHook: false }),
        ),
      ),
    );

    await waitFor(() => {
      expect(container.querySelectorAll("tbody tr").length).toBe(1);
    });

    // Headers match both columns of `id` in exact group order.
    const headers = [...container.querySelectorAll("thead th")];
    expect(headers.map((th: any) => th.textContent.trim())).toEqual([
      "ID",
      "Open",
      "Order Number",
      "Contact Email",
      "Status",
    ]);

    // First column is plain text "42"; second column uses draw.hotlink ("View #42"); fifth uses draw.badge.
    const cells = [...container.querySelectorAll("tbody td")];
    expect(cells[0]!.textContent).toBe("42");
    expect(cells[0]!.querySelector('[data-draw="hotlink"]')).toBeNull();
    expect(cells[1]!.querySelector('[data-draw="hotlink"]')?.textContent).toBe("View #42");
    expect(cells[4]!.querySelector('[data-draw="badge"]')?.textContent).toBe("[shipped]");

    // Clicking the `id.link` header sorts by `id` on the wire (numeric column defaults to desc first) and marks `Open` sorted.
    fireEvent.click(headers[1]!);
    await waitFor(() => {
      expect(requestedPaths.some((p) => p.includes("sort=id%3Adesc") || p.includes("sort=id:desc"))).toBe(true);
    });
    expect(headers[1]!.getAttribute("aria-sort")).toBe("descending");
    expect(headers[0]!.getAttribute("aria-sort")).toBe("none");

    // Clicking the `id` header also sorts by `id`.
    fireEvent.click(headers[0]!);
    await waitFor(() => {
      expect(headers[0]!.getAttribute("aria-sort")).toBe("descending");
    });

    // `cells` hook keyed by `"id.link"` overrides ONLY `"id.link"`, leaving `"id"` untouched!
    rerender(
      React.createElement(
        QueryClientProvider,
        { client: qc },
        React.createElement(
          tanstackRuntime.EntityFetcherProvider,
          { fetcher, baseUrl: "/api" },
          React.createElement(Harness, { useCellsHook: true }),
        ),
      ),
    );
    const updatedCells = [...container.querySelectorAll("tbody td")];
    expect(updatedCells[0]!.textContent).toBe("42");
    expect(updatedCells[1]!.querySelector('[data-cell="id.link"]')?.textContent).toBe("Open ORD-042");
  });

  test("form draws create and update groups in order, applies takesInput + repeat-read-only, and runs view validators", async () => {
    const outDir = scratchDir("groups-form-");
    const root = await loadModel(SHOP_MODEL);
    await runGen({
      config: defineConfig({
        outDir,
        extStyle: "none",
        dbImport: "../db",
        dialect: "postgres",
        outputLayout: "flat",
        generators: [entityFile(), formFile()],
      }),
      metadata: root,
    });

    const load = makeModuleEvaluator(outDir);
    const OrderForm = load("Order.form").OrderForm as any;

    // --- CREATE MODE ---
    // create group: [id, createdAt, email.plain, orderNumber, customerId]
    // `id` and `createdAt` take no input -> left out of create!
    // Remaining in exact group order: email.plain, orderNumber, customerId.
    let created: Json | undefined;
    const createView = render(
      React.createElement(OrderForm, {
        onSubmit: (values: Json) => { created = values; },
      }),
    );
    const createEntries = [...createView.container.querySelectorAll(".metaobjects-field")].map(
      (el: any) => el.getAttribute("data-entry"),
    );
    expect(createEntries).toEqual(["email.plain", "orderNumber", "customerId"]);
    expect(createView.container.querySelector('[name="id"]')).toBeNull();
    expect(createView.container.querySelector('[name="createdAt"]')).toBeNull();

    // `email.plain` has NO regex validator, so non-email text passes create, while `orderNumber` (field @required) still holds.
    fireEvent.input(createView.container.querySelector('[name="email"]')!, { target: { value: "not-an-email" } });
    fireEvent.input(createView.container.querySelector('[name="orderNumber"]')!, { target: { value: "ORD-100" } });
    fireEvent.input(createView.container.querySelector('[name="customerId"]')!, { target: { value: "7" } });
    fireEvent.click(createView.container.querySelector("button[type=submit]")!);
    await waitFor(() => {
      if (created === undefined) throw new Error("waiting for create submit");
    });
    expect(created).toMatchObject({
      email: "not-an-email",
      orderNumber: "ORD-100",
      customerId: 7,
    });
    cleanup();

    // --- UPDATE MODE ---
    // update group: [id, id.link, email.entry, email.plain, orderNumber, createdAt]
    // `id`, `id.link`, `orderNumber` (writeOnce), `createdAt` (@autoSet) -> read-only!
    // `email.entry` -> FIRST entry of `email`, takes input, runs `entry`'s required + regex validators!
    // `email.plain` -> LATER entry of `email`, read-only (no second input)!
    let updated: Json | undefined;
    const row = {
      id: 42,
      customerId: 7,
      orderNumber: "ORD-042",
      email: "bad-email",
      status: "pending",
      notes: "ignored-not-in-update-group",
      createdAt: "2026-12-20T00:00:00Z",
      updatedAt: "2026-12-21T00:00:00Z",
    };
    const draw = {
      hotlink: (v: unknown) => React.createElement("a", { href: `/orders/${v}`, "data-ro-link": "true" }, `Link #${v}`),
    };
    const editView = render(
      React.createElement(OrderForm, {
        defaultValues: row,
        draw,
        onSubmit: (values: Json) => { updated = values; },
      }),
    );

    const updateEntries = [...editView.container.querySelectorAll(".metaobjects-field")].map(
      (el: any) => el.getAttribute("data-entry"),
    );
    expect(updateEntries).toEqual([
      "id",
      "id.link",
      "email.entry",
      "email.plain",
      "orderNumber",
      "createdAt",
    ]);

    // Exactly ONE input exists (for `email.entry`); `email.plain` is read-only; non-input fields have no inputs.
    expect(editView.container.querySelectorAll('input[name="email"]').length).toBe(1);
    expect(editView.container.querySelector('[name="id"]')).toBeNull();
    expect(editView.container.querySelector('[name="orderNumber"]')).toBeNull();
    expect(editView.container.querySelector('[name="createdAt"]')).toBeNull();
    // `id.link` rendered with draw.hotlink on the form surface, while `id` rendered as plain text.
    expect(editView.container.querySelector('[data-entry="id"] .metaobjects-field-value')?.textContent).toBe("42");
    expect(editView.container.querySelector('[data-entry="id.link"] [data-ro-link="true"]')?.textContent).toBe("Link #42");
    // `email.plain` (second entry of `email`) shows the current email value read-only.
    expect(editView.container.querySelector('[data-entry="email.plain"] .metaobjects-field-value')?.textContent).toBe("bad-email");

    // Submitting with "bad-email" MUST FAIL because `email.entry` carries validator.regex!
    fireEvent.click(editView.container.querySelector("button[type=submit]")!);
    await waitFor(() => {
      const alert = editView.container.querySelector('[role="alert"]');
      expect(alert?.textContent).toBe("Invalid format");
    });
    expect(updated).toBeUndefined();

    // Entering a valid email passes `entry`'s regex validator and submits ONLY the update group's editable fields.
    fireEvent.input(editView.container.querySelector('input[name="email"]')!, { target: { value: "alice@example.com" } });
    fireEvent.click(editView.container.querySelector("button[type=submit]")!);
    await waitFor(() => {
      if (updated === undefined) throw new Error("waiting for update submit");
    });
    expect(updated).toEqual({ email: "alice@example.com" });
    expect("notes" in updated!).toBe(false);
    expect("orderNumber" in updated!).toBe(false);
  });

  test("a group entry keeps its own view on a subclass: inherited views, numeric input and value object", async () => {
    const outDir = scratchDir("groups-entry-view-");
    const root = await loadModel([
      {
        "object.value": {
          name: "Spot",
          children: [{ "field.string": { name: "city" } }],
        },
      },
      {
        "object.entity": {
          name: "Base",
          abstract: true,
          children: [
            {
              "field.long": {
                name: "id",
                children: [{ "view.text": { name: "plain" } }, { "view.hotlink": { name: "link" } }],
              },
            },
            { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
          ],
        },
      },
      {
        "object.entity": {
          name: "Place",
          extends: "Base",
          children: [
            { "source.rdb": { "@table": "places" } },
            { "identity.primary": { name: "pk", extends: "Base.pk", "@fields": ["id"] } },
            {
              "field.double": {
                name: "rating",
                children: [{ "view.text": { name: "plain" } }, { "view.number": { name: "score" } }],
              },
            },
            {
              "field.object": {
                name: "location",
                "@objectRef": "Spot",
                "@storage": "jsonb",
                children: [
                  { "view.text": { name: "plain" } },
                  { "view.badge": { name: "pin", "@title": "Map pin" } },
                ],
              },
            },
            { "group.views": { name: "create", "@views": ["rating.score", "location.pin"] } },
          ],
        },
      },
    ]);
    await runGen({
      config: defineConfig({
        outDir,
        extStyle: "none",
        dbImport: "../db",
        dialect: "postgres",
        outputLayout: "flat",
        generators: [entityFile(), formFile()],
      }),
      metadata: root,
    });
    expect(compile(outDir, ["Place.form.tsx"])).toEqual([]);

    const load = makeModuleEvaluator(outDir);
    const PlaceForm = load("Place.form").PlaceForm as any;
    const draw = {
      badge: (_v: unknown, context: { field: string; label: string }) =>
        React.createElement("span", { "data-pin": "draw" }, `${context.field}|${context.label}`),
    };

    let submitted: Json | undefined;
    const drawn = render(
      React.createElement(PlaceForm, { draw, onSubmit: (v: Json) => { submitted = v; } }),
    );
    expect(drawn.container.querySelector('[data-pin="draw"]')?.textContent).toBe("location.pin|Map pin");
    const rating = drawn.container.querySelector('[name="rating"]')!;
    expect([rating.getAttribute("type"), rating.getAttribute("step")]).toEqual(["number", "any"]);
    fireEvent.input(rating, { target: { value: "12.5" } });
    fireEvent.click(drawn.container.querySelector("button[type=submit]")!);
    await waitFor(() => {
      if (submitted === undefined) throw new Error("waiting for submit");
    });
    expect(submitted).toMatchObject({ rating: 12.5 });
    cleanup();

    const overridden = render(
      React.createElement(PlaceForm, {
        draw,
        fields: { "location.pin": () => React.createElement("span", { "data-pin": "fields" }) },
        onSubmit: () => {},
      }),
    );
    expect(overridden.container.querySelector('[data-pin="fields"]')).not.toBeNull();
    expect(overridden.container.querySelector('[data-pin="draw"]')).toBeNull();
  });

  test("form runs validators under a view even when the entity declares no groups", async () => {
    const outDir = scratchDir("view-validator-no-groups-");
    const root = await loadModel([
      {
        "object.entity": {
          name: "Contact",
          children: [
            { "source.rdb": { "@table": "contacts" } },
            { "field.long": { name: "id" } },
            { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
            {
              "field.string": {
                name: "email",
                children: [
                  {
                    "view.text": {
                      name: "entry",
                      children: [
                        { "validator.regex": { name: "emailFmt", "@pattern": "^[^@ ]+@[^@ ]+$" } },
                      ],
                    },
                  },
                ],
              },
            },
          ],
        },
      },
    ]);
    await runGen({
      config: defineConfig({
        outDir,
        extStyle: "none",
        dbImport: "../db",
        dialect: "postgres",
        outputLayout: "flat",
        generators: [entityFile(), formFile()],
      }),
      metadata: root,
    });
    const load = makeModuleEvaluator(outDir);
    const ContactForm = load("Contact.form").ContactForm as any;
    let submitted: Json | undefined;
    const { container } = render(
      React.createElement(ContactForm, { onSubmit: (v: Json) => { submitted = v; } }),
    );
    fireEvent.input(container.querySelector('[name="email"]')!, { target: { value: "nope" } });
    fireEvent.click(container.querySelector("button[type=submit]")!);
    await waitFor(() => {
      expect(container.querySelector('[role="alert"]')?.textContent).toBe("Invalid format");
    });
    expect(submitted).toBeUndefined();

    fireEvent.input(container.querySelector('[name="email"]')!, { target: { value: "ok@example.com" } });
    fireEvent.click(container.querySelector("button[type=submit]")!);
    await waitFor(() => {
      if (submitted === undefined) throw new Error("waiting");
    });
    expect(submitted).toEqual({ email: "ok@example.com" });
  });

  test("record draws the `view` group in order, each entry with its own view, and supports `fields` keyed by entry text", async () => {
    const outDir = scratchDir("groups-record-");
    const root = await loadModel(SHOP_MODEL);
    await runGen({
      config: defineConfig({
        outDir,
        extStyle: "none",
        dbImport: "../db",
        dialect: "postgres",
        outputLayout: "flat",
        generators: [entityFile(), recordFile()],
      }),
      metadata: root,
    });

    const load = makeModuleEvaluator(outDir);
    const OrderRecord = load("Order.record").OrderRecord as any;
    const OrderExtendedRecord = load("OrderExtended.record").OrderExtendedRecord as any;

    const record = {
      id: 42,
      customerId: 7,
      orderNumber: "ORD-042",
      email: "alice@example.com",
      status: "shipped",
      notes: "hidden-not-in-view-group",
      createdAt: "2026-12-20T00:00:00Z",
      updatedAt: "2026-12-21T00:00:00Z",
      customerName: "Acme Corp",
    };
    const draw = {
      hotlink: {
        record: (v: unknown) => React.createElement("a", { href: `/orders/${v}`, "data-rec-link": "true" }, `Record #${v}`),
      },
      badge: {
        record: (v: unknown) => React.createElement("span", { "data-rec-badge": "true" }, `STATUS:${v}`),
      },
    };

    const { container, rerender } = render(
      React.createElement(OrderRecord, { record, draw }),
    );
    // view group order: [orderNumber, id, id.link, status, email.entry]
    const labels = [...container.querySelectorAll("dt")].map((dt: any) => dt.textContent);
    expect(labels).toEqual(["Order Number", "ID", "Open", "Status", "Contact Email"]);
    const values = [...container.querySelectorAll("dd")];
    expect(values[0]!.textContent).toBe("ORD-042");
    expect(values[1]!.textContent).toBe("42");
    expect(values[2]!.querySelector('[data-rec-link="true"]')?.textContent).toBe("Record #42");
    expect(values[3]!.querySelector('[data-rec-badge="true"]')?.textContent).toBe("STATUS:shipped");
    expect(values[4]!.textContent).toBe("alice@example.com");

    // `fields` hook keyed by entry text overrides ONLY `"id.link"`, leaving `"id"` untouched.
    rerender(
      React.createElement(OrderRecord, {
        record,
        draw,
        fields: {
          "id.link": (rec: any) => React.createElement("strong", { "data-hook": "id.link" }, `Custom ${rec.orderNumber}`),
        },
      }),
    );
    const hookedValues = [...container.querySelectorAll("dd")];
    expect(hookedValues[1]!.textContent).toBe("42");
    expect(hookedValues[2]!.querySelector('[data-hook="id.link"]')?.textContent).toBe("Custom ORD-042");
    cleanup();

    // Extended object inherits `Order`'s `view` group.
    const extView = render(React.createElement(OrderExtendedRecord, { record, draw }));
    expect([...extView.container.querySelectorAll("dt")].map((dt: any) => dt.textContent)).toEqual([
      "Order Number",
      "ID",
      "Open",
      "Status",
      "Contact Email",
    ]);
  });

  test("screens generators refuse a `create` or `update` group on a projection by name and with the way out", async () => {
    for (const badGroup of ["create", "update"] as const) {
      const root = await loadModel([
        {
          "object.entity": {
            name: "Order",
            children: [
              { "source.rdb": { "@table": "orders" } },
              { "field.long": { name: "id" } },
              { "field.string": { name: "orderNumber" } },
              { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
            ],
          },
        },
        {
          "object.projection": {
            name: "BadSummary",
            children: [
              { "source.rdb": { "@kind": "view", "@view": "v_bad_summary" } },
              {
                "field.long": {
                  name: "id",
                  extends: "Order.id",
                  children: [{ "origin.passthrough": { "@from": "Order.id" } }],
                },
              },
              {
                "field.string": {
                  name: "orderNumber",
                  children: [{ "origin.passthrough": { "@from": "Order.orderNumber" } }],
                },
              },
              { "identity.primary": { name: "pk", extends: "Order.pk", "@fields": ["id"] } },
              { "group.views": { name: badGroup, "@views": ["orderNumber"] } },
            ],
          },
        },
      ]);

      const generators: Array<[string, Generator]> = [
        ["formFile", formFile()],
        ["recordFile", recordFile()],
        ["screensModelFile", screensModelFile()],
        ["tanstackGrid", tanstackGrid()],
        ["tanstackGridHook", tanstackGridHook()],
        ["recordAdmin", recordAdmin()],
      ];

      for (const [label, gen] of generators) {
        const outDir = scratchDir(`proj-refuse-${badGroup}-${label}-`);
        let caught: unknown;
        try {
          await runGen({
            config: defineConfig({
              outDir,
              extStyle: "none",
              dbImport: "../db",
              dialect: "postgres",
              outputLayout: "flat",
              generators: [gen],
            }),
            metadata: root,
          });
        } catch (err) {
          caught = err;
        }
        expect(caught, `${label} must refuse ${badGroup} on projection`).toBeInstanceOf(Error);
        expect((caught as Error & { cause?: unknown }).cause).toBeInstanceOf(CodegenError);
        const msg = (caught as Error).message;
        expect(msg).toContain("BadSummary");
        expect(msg).toContain(badGroup);
        expect(msg).toContain("extended entity");
      }
    }
  });

  test("all generated screen artifacts for grouped entities, extended objects, and projections compile under strict TypeScript", async () => {
    const outDir = scratchDir("groups-compile-");
    const { writeFileSync } = await import("node:fs");
    writeFileSync(
      join(outDir, "screens.ts"),
      `import { defineScreens } from "@metaobjectsdev/runtime-web";
import type { ScreensModel } from "./screens-model";
export const screens = defineScreens<ScreensModel>({
  fetcher: async () => { throw new Error("unused"); },
  draw: { badge: (v: unknown) => String(v ?? "") },
});
`,
    );
    const root = await loadModel(SHOP_MODEL);
    await runGen({
      config: defineConfig({
        outDir,
        extStyle: "none",
        dbImport: "../db",
        dialect: "postgres",
        outputLayout: "flat",
        generators: [
          entityFile(),
          screensModelFile(),
          formFile({ screens: "./screens" }),
          recordFile({ screens: "./screens" }),
          tanstackQuery(),
          tanstackGrid({ screens: "./screens" }),
          tanstackGridHook(),
          recordAdmin(),
        ],
      }),
      metadata: root,
    });

    const diagnostics = compile(outDir, [
      "Order.ts",
      "Order.meta.ts",
      "Order.form.tsx",
      "Order.record.tsx",
      "Order.columns.tsx",
      "Order.grid.ts",
      "Order.admin.tsx",
      "OrderExtended.ts",
      "OrderExtended.form.tsx",
      "OrderExtended.record.tsx",
      "OrderExtended.columns.tsx",
      "OrderExtended.grid.ts",
      "OrderSummary.ts",
      "OrderSummary.record.tsx",
      "OrderSummary.columns.tsx",
      "OrderSummary.grid.ts",
      "screens-model.ts",
      "screens.ts",
    ]);
    expect(diagnostics).toEqual([]);

    // Negative type-check: unknown entry keys on `$groups`, `cells`, and `fields` fail to compile.
    writeFileSync(
      join(outDir, "check-keys.tsx"),
      `import type { OrderGroupEntryKey, OrderGroupName } from "./Order";
import { OrderDefaultDataGrid } from "./Order.columns";
import { OrderRecord } from "./Order.record";
import { OrderForm } from "./Order.form";

export const okGroup: OrderGroupName = "list";
export const okListKey: OrderGroupEntryKey<"list"> = "id.link";
// @ts-expect-error unknown group entry key
export const badListKey: OrderGroupEntryKey<"list"> = "nonexistent";

export const okCells = (p: Parameters<typeof OrderDefaultDataGrid>[0]) => (
  <OrderDefaultDataGrid {...p} cells={{ "id.link": (row) => String(row.id) }} />
);
export const badCells = (p: Parameters<typeof OrderDefaultDataGrid>[0]) => (
  // @ts-expect-error unknown cell key
  <OrderDefaultDataGrid {...p} cells={{ bogus: () => null }} />
);
export const okRecord = (p: Parameters<typeof OrderRecord>[0]) => (
  <OrderRecord {...p} fields={{ "id.link": (r) => String(r.id) }} />
);
export const badRecord = (p: Parameters<typeof OrderRecord>[0]) => (
  // @ts-expect-error unknown record entry key
  <OrderRecord {...p} fields={{ bogus: () => null }} />
);
export const okForm = (p: Parameters<typeof OrderForm>[0]) => (
  <OrderForm {...p} fields={{ "email.entry": (v) => String(v ?? "") }} />
);
export const badForm = (p: Parameters<typeof OrderForm>[0]) => (
  // @ts-expect-error unknown form entry key
  <OrderForm {...p} fields={{ bogus: () => null }} />
);
`,
    );
    expect(compile(outDir, ["check-keys.tsx"])).toEqual([]);
  });
});

// A list with everything the model can declare for it: commands on a row, on the list and on
// a selection, links to other objects' records, and a filter per filterable field.
const DESK_MODEL: Json[] = [
  {
    "object.entity": {
      name: "Customer",
      children: [
        { "source.rdb": { "@table": "customers" } },
        { "field.long": { name: "id" } },
        { "field.string": { name: "name", "@required": true } },
        { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
        { "group.views": { name: "view", "@views": ["name"] } },
      ],
    },
  },
  {
    "object.entity": {
      name: "Order",
      children: [
        { "source.rdb": { "@table": "orders" } },
        { "field.long": { name: "id", children: [{ "view.hotlink": { name: "link", "@title": "Open" } }] } },
        { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
        { "field.string": { name: "orderNumber", "@required": true, "@filterable": true } },
        {
          "field.long": {
            name: "customerId",
            "@required": true,
            children: [{ "view.hotlink": { name: "customer", "@title": "Customer" } }],
          },
        },
        { "identity.reference": { name: "fkCustomer", "@fields": ["customerId"], "@references": "Customer" } },
        { "field.enum": { name: "status", "@values": ["open", "shipped", "cancelled"], "@filterable": true } },
        { "field.currency": { name: "totalCents", "@currency": "USD", "@filterable": true } },
        { "field.date": { name: "dueOn", "@filterable": true } },
        { "field.boolean": { name: "gift", "@filterable": true } },
        { "field.string": { name: "secretNote" } },
        { "group.views": { name: "list", "@views": ["id.link", "orderNumber", "customerId.customer", "status", "totalCents", "dueOn", "gift", "secretNote"] } },
        { "group.views": { name: "desk", "@views": ["orderNumber", "cancelOrder", "importOrders"] } },
        { "group.views": { name: "view", "@views": ["orderNumber"] } },
        { "group.views": { name: "create", "@views": ["orderNumber", "customerId"] } },
        { "group.views": { name: "update", "@views": ["orderNumber"] } },
      ],
    },
  },
  { "object.value": { name: "ShipInput", children: [{ "field.long": { name: "orderId", extends: "Order.id" } }] } },
  {
    "object.value": {
      name: "CancelInput",
      children: [
        { "field.long": { name: "orderId", extends: "Order.id" } },
        { "field.string": { name: "reason", "@required": true } },
      ],
    },
  },
  { "object.value": { name: "ArchiveInput", children: [{ "field.long": { name: "ids", isArray: true, "@required": true } }] } },
  { "object.value": { name: "HoldInput", children: [{ "field.long": { name: "held", extends: "Order.id", isArray: true } }] } },
  {
    "api.operational": {
      name: "OrderApi",
      children: [
        { "operation.command": { name: "shipOrder", "@inputRef": "ShipInput", "@outputRef": "Order", "@opens": "Order.view" } },
        { "operation.command": { name: "cancelOrder", "@inputRef": "CancelInput", "@confirm": true, "@title": "Cancel it" } },
        { "operation.command": { name: "archiveOrders", "@objectRef": "Order", "@inputRef": "ArchiveInput" } },
        { "operation.command": { name: "holdOrders", "@inputRef": "HoldInput" } },
        { "operation.command": { name: "recountOrders", "@objectRef": "Order" } },
      ],
    },
  },
  { "place.page": { name: "importOrders", "@title": "Import orders" } },
];

describe("the generated list", () => {
  async function generate(model: Json[], forms: boolean) {
    const outDir = scratchDir("whole-list-");
    const result = await runGen({
      config: defineConfig({
        outDir,
        extStyle: "none",
        dbImport: "../db",
        dialect: "postgres",
        outputLayout: "flat",
        generators: [entityFile(), ...(forms ? [formFile()] : []), tanstackGrid()],
      }),
      metadata: await loadModel(model),
    });
    return { outDir, warnings: result.warnings as string[] };
  }

  test("offers what the API declares, where it acts: a row, the list or a selection", async () => {
    const { outDir, warnings } = await generate(DESK_MODEL, true);
    expect(warnings.filter((w) => w.includes("no screen offers"))).toEqual([]);
    const { orderList } = makeModuleEvaluator(outDir)("Order.columns") as any;
    expect(orderList).toMatchObject({
      object: "Order",
      path: "/orders",
      keyFields: ["id"],
      filterable: true,
      create: { place: "Order.create" },
      view: { place: "Order.view" },
      groupActions: { desk: ["cancelOrder", "importOrders"] },
    });
    const byName = Object.fromEntries(orderList.actions.map((a: any) => [a.name, a]));
    expect(Object.keys(byName)).toEqual([
      "update", "shipOrder", "cancelOrder", "archiveOrders", "holdOrders", "recountOrders", "delete", "importOrders",
    ]);
    expect(byName.shipOrder).toMatchObject({
      on: "row", method: "POST", keyField: "orderId",
      opens: { place: "Order.view", from: "result", key: ["id"] },
    });
    expect(byName.shipOrder.path).toContain(":key");
    expect(byName.shipOrder.form).toBeUndefined();
    expect(byName.cancelOrder).toMatchObject({ on: "row", confirm: true, title: "Cancel it" });
    expect(typeof byName.cancelOrder.form).toBe("function");
    expect(byName.archiveOrders).toMatchObject({ on: "selection", keysField: "ids" });
    expect(byName.archiveOrders.form).toBeUndefined();
    // Its list borrows the key, so any name will do.
    expect(byName.holdOrders).toMatchObject({ on: "selection", method: "POST", path: "/orders/holdOrders", keysField: "held" });
    expect(byName.holdOrders.form).toBeUndefined();
    expect(byName.recountOrders.on).toBe("list");
    expect(byName.delete).toMatchObject({ on: "row", method: "DELETE", path: "/orders/:key", confirm: true });
    expect(byName.importOrders).toMatchObject({ on: "list", place: "importOrders", title: "Import orders" });
  });

  test("gives each filterable field its filter and each link its place and key", async () => {
    const { outDir } = await generate(DESK_MODEL, true);
    const { orderGroupColumns } = makeModuleEvaluator(outDir)("Order.columns") as any;
    const meta = Object.fromEntries(orderGroupColumns.list.map((c: any) => [c.id, c.meta]));
    expect(meta["orderNumber"].filter).toEqual({ field: "orderNumber", kind: "text", ops: ["eq", "ne", "in", "like", "isNull"] });
    expect(meta["status"].filter).toMatchObject({ kind: "choice", options: ["open", "shipped", "cancelled"].map((v) => ({ value: v, label: v })) });
    expect(meta["totalCents"].filter).toMatchObject({ kind: "currency", currency: "USD" });
    expect(meta["dueOn"].filter.kind).toBe("date");
    expect(meta["gift"].filter).toMatchObject({ kind: "boolean", ops: ["eq", "isNull"] });
    expect(meta["secretNote"].filter).toBeUndefined();
    expect(meta["id.link"].link).toEqual({ place: "Order.view", key: "id" });
    expect(meta["customerId.customer"].link).toEqual({ place: "Customer.view", key: "customerId" });
  });

  test("sorts marked fields only, and carries the declared text sort case for the text ones", async () => {
    const model = structuredClone(DESK_MODEL) as any[];
    const children = model[1]["object.entity"].children;
    children.find((c: any) => c["field.string"]?.name === "secretNote")["field.string"]["@sortable"] = false;
    children.push({ "field.string": { name: "apiToken", "@sortable": true, "@secret": true } });
    const plain = await generate(model, true);
    const { orderList: without, orderGroupColumns } = makeModuleEvaluator(plain.outDir)("Order.columns") as any;
    expect(without.textSort).toBeUndefined();
    const sortable = orderGroupColumns.list.filter((c: any) => c.meta.sortable).map((c: any) => c.id);
    expect(sortable).toEqual(["orderNumber", "status", "totalCents", "dueOn", "gift"]);

    children.push({ "layout.dataGrid": { name: "list", "@filterable": true, "@defaultSortField": "orderNumber", "@textSortCase": "sensitive" } });
    const cased = await generate(model, true);
    const load = makeModuleEvaluator(cased.outDir);
    const { orderList, OrderList } = load("Order.columns") as any;
    expect(orderList.textSort).toEqual({ case: "sensitive", fields: ["orderNumber", "status"] });
    expect(compile(cased.outDir, ["Order.columns.tsx"])).toEqual([]);

    const asked: string[] = [];
    const fetcher = async (path: string) => { asked.push(decodeURIComponent(path)); return { rows: [], total: 0 }; };
    const screens = runtimeWeb.defineScreens({ fetcher });
    render(
      React.createElement(QueryClientProvider, { client: new QueryClient() },
        React.createElement(reactRuntime.ScreensProvider, { screens }, React.createElement(OrderList))),
    );
    await waitFor(() => expect(asked[0]).toContain("sort=orderNumber:asc:sensitive"));
  });

  test("compiles under strict TypeScript, with and without the input forms", async () => {
    for (const forms of [true, false]) {
      const { outDir } = await generate(DESK_MODEL, forms);
      expect(compile(outDir, ["Order.columns.tsx", "Customer.columns.tsx"].filter((f) => existsSync(join(outDir, f))))).toEqual([]);
    }
  });

  test("a command that needs a form this run does not write is left out, and said by name", async () => {
    const { outDir, warnings } = await generate(DESK_MODEL, false);
    const { orderList } = makeModuleEvaluator(outDir)("Order.columns") as any;
    expect(orderList.actions.map((a: any) => a.name)).not.toContain("cancelOrder");
    expect(warnings.filter((w) => w.includes("cancelOrder") && w.includes("formFile()"))).toHaveLength(1);
  });

  test("a link whose record the row cannot name is refused by name", async () => {
    const model = structuredClone(DESK_MODEL) as any[];
    const order = model[1]["object.entity"];
    order.children.find((c: any) => c["field.string"]?.name === "secretNote")["field.string"].children = [
      { "view.hotlink": { name: "customer", "@opens": "Customer.view" } },
    ];
    const views = order.children.find((c: any) => c["group.views"]?.name === "list")["group.views"];
    views["@views"] = ["orderNumber", "secretNote.customer"];
    order.children.push(
      { "field.long": { name: "payerId" } },
      { "identity.reference": { name: "fkPayer", "@fields": ["payerId"], "@references": "Customer" } },
    );
    await expect(generate(model, true)).rejects.toThrow(/secretNote\.customer.*Customer\.view/s);
  });

  test("draws, runs a row command and sends the keys of a selection", async () => {
    const { outDir } = await generate(DESK_MODEL, true);
    const { OrderList } = makeModuleEvaluator(outDir)("Order.columns") as any;
    const sent: { path: string; method: string; body?: unknown }[] = [];
    const opened: unknown[] = [];
    const rows = [1, 2].map((id) => ({
      id, orderNumber: `A-${id}`, customerId: 9, status: "open", totalCents: 100, dueOn: "2026-01-02", gift: false, secretNote: null,
    }));
    const fetcher = async (path: string, init?: { method?: string; body?: string }) => {
      if (init?.method === undefined || init.method === "GET") return { rows, total: 2 };
      sent.push({ path, method: init.method, ...(init.body !== undefined ? { body: JSON.parse(init.body) } : {}) });
      return path.includes("ship") ? rows[1] : undefined;
    };
    const open = Object.assign((place: string, key?: unknown) => { opened.push([place, key]); }, {
      href: (place: string, key?: unknown) => `/${place}/${String(key ?? "")}`,
    });
    const screens = runtimeWeb.defineScreens({ fetcher, baseUrl: "/api", open, grid: { rowActions: "all" } });
    const { container, getByRole, getAllByRole } = render(
      React.createElement(QueryClientProvider, { client: new QueryClient() },
        React.createElement(reactRuntime.ScreensProvider, { screens },
          React.createElement(OrderList))),
    );
    await waitFor(() => expect(container.querySelectorAll("tbody tr").length).toBe(2));
    expect(getAllByRole("link", { name: "9" })[0].getAttribute("href")).toBe("/Customer.view/9");

    fireEvent.click(getAllByRole("button", { name: /Ship order/i })[1]);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]!.path).toMatch(/^\/api\/.*2/);
    await waitFor(() => expect(opened).toEqual([["Order.view", 2]]));

    for (const box of getAllByRole("checkbox").slice(-2)) fireEvent.click(box);
    fireEvent.click(getByRole("button", { name: /Archive orders/i }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]!.body).toEqual({ ids: [1, 2] });

    // The generated form asks only for what the list does not already know.
    fireEvent.click(getAllByRole("button", { name: "Cancel it" })[0]);
    const reason = await waitFor(() => container.querySelector('form [name="reason"]') as { value: string });
    expect(reason).not.toBeNull();
    expect(container.querySelector('form [name="orderId"]')).toBeNull();
    fireEvent.change(reason, { target: { value: "changed mind" } });
    fireEvent.submit(container.querySelector("form")!);
    await waitFor(() => expect(sent).toHaveLength(3));
    expect(sent[2]!.path).toMatch(/1/);
    expect(sent[2]!.body).toEqual({ reason: "changed mind" });
  });
});

// The same actions on one record, its state changes, and the typed functions a hand page calls.
describe("the actions of a record", () => {
  function lifecycle(viewGroup?: string[]): Json[] {
    const model = structuredClone(DESK_MODEL) as any[];
    const order = model[1]["object.entity"];
    Object.assign(order.children.find((c: any) => c["field.enum"]?.name === "status")["field.enum"], {
      "@default": "open",
      children: [
        { "transition.action": { name: "ship", "@from": ["open"], "@to": "shipped", "@title": "Mark shipped" } },
        { "transition.action": { name: "cancel", "@from": ["open", "shipped"], "@to": "cancelled" } },
      ],
    });
    const cancelOrder = model.at(-2)["api.operational"].children.find((c: any) => c["operation.command"].name === "cancelOrder");
    cancelOrder["operation.command"]["@transitions"] = ["cancel"];
    if (viewGroup !== undefined) order.children.find((c: any) => c["group.views"]?.name === "view")["group.views"]["@views"] = viewGroup;
    return model;
  }

  async function generate(model: Json[]) {
    const outDir = scratchDir("record-actions-");
    const result = await runGen({
      config: defineConfig({
        outDir, extStyle: "none", dbImport: "../db", dialect: "postgres", outputLayout: "flat",
        generators: [entityFile(), formFile(), recordFile(), tanstackGrid(), tanstackQuery()],
      }),
      metadata: await loadModel(model),
    });
    return { outDir, load: makeModuleEvaluator(outDir), warnings: result.warnings as string[] };
  }

  test("record and list offer edit, each state change, each command with its key, and delete", async () => {
    const { outDir, load } = await generate(lifecycle());
    const { orderActions } = load("Order.record") as any;
    const { orderList } = load("Order.columns") as any;
    expect(orderActions.keyFields).toEqual(["id"]);
    expect(orderActions.actions.map((a: any) => a.name)).toEqual(["update", "ship", "shipOrder", "cancelOrder", "delete"]);
    for (const { actions } of [orderActions, orderList]) {
      const byName = Object.fromEntries(actions.map((a: any) => [a.name, a]));
      expect(byName.ship).toMatchObject({
        title: "Mark shipped", on: "row", method: "POST", path: "/orders/:key/ship", when: { field: "status", in: ["open"] },
      });
      // `cancel` is made by the command that claims it, from the states it may start in.
      expect(byName.cancel).toBeUndefined();
      expect(byName.cancelOrder.when).toEqual({ field: "status", in: ["open", "shipped"] });
    }
    expect(orderActions.actions.at(-1).opens).toEqual({ place: "Order.list", replace: true });
    // The model is unguarded; `can`, when an application gives one, is still asked about each of these.
    for (const { actions } of [orderActions, orderList]) {
      const permissions = Object.fromEntries(actions.map((a: any) => [a.name, a.permission]));
      expect(permissions).toMatchObject({ update: "shop.Order.update", delete: "shop.Order.delete" });
    }
    expect([orderList.create.permission, orderList.view.permission]).toEqual(["shop.Order.create", "shop.Order.get"]);
    expect(compile(outDir, ["Order.record.tsx", "Order.columns.tsx", "Order.hooks.ts"])).toEqual([]);
  });

  test("a `view` group that names actions offers exactly those", async () => {
    const { load, warnings } = await generate(lifecycle(["orderNumber", "ship"]));
    expect((load("Order.record") as any).orderActions.actions.map((a: any) => a.name)).toEqual(["ship"]);
    expect(warnings.filter((w) => w.includes("ship"))).toEqual([]);
  });

  test("a typed function and a hook for each command and state change", async () => {
    const { outDir, load } = await generate(lifecycle());
    const sent: unknown[] = [];
    const fetcher = async (path: string, init?: { method?: string; body?: string }) => {
      sent.push([init?.method, path, init?.body === undefined ? undefined : JSON.parse(init.body)]);
    };
    const hooks = load("Order.hooks") as any;
    // The state change is `ship` of an order, the command its own `shipOrder`: two different things.
    const names = Object.keys(hooks).filter((name) => /ship/i.test(name)).sort();
    expect(names).toHaveLength(4);
    await hooks.cancelOrder(fetcher, 5, { reason: "late" });
    await hooks.holdOrders(fetcher, { held: [1, 2] });
    expect(sent).toEqual([
      ["POST", "/orders/5/cancelOrder", { reason: "late" }],
      ["POST", "/orders/holdOrders", { held: [1, 2] }],
    ]);
    writeFileSync(join(outDir, "hand.ts"), `
import type { EntityFetcher } from "@metaobjectsdev/runtime-web";
import { cancelOrder, holdOrders } from "./Order.hooks";
export const ok = (f: EntityFetcher) => [cancelOrder(f, 5, { reason: "late" }), holdOrders(f, { held: [1] })];
// @ts-expect-error the input is typed
export const badInput = (f: EntityFetcher) => cancelOrder(f, 5, { why: "late" });
// @ts-expect-error the path carries the key
export const badKey = (f: EntityFetcher) => cancelOrder(f, 5, { reason: "late", orderId: 5 });
`);
    expect(compile(outDir, ["hand.ts"])).toEqual([]);
  });

  test("the money an answer carries is written as on a record", async () => {
    const model = lifecycle() as any[];
    model.push({ "object.value": { name: "CancelReceipt", children: [{ "field.currency": { name: "backCents", "@currency": "EUR" } }] } });
    for (const node of model) {
      for (const c of node["api.operational"]?.children ?? []) {
        if (c["operation.command"]?.name === "cancelOrder") c["operation.command"]["@outputRef"] = "CancelReceipt";
      }
    }
    const { load } = await generate(model);
    const cancel = (load("Order.record") as any).orderActions.actions.find((a: any) => a.name === "cancelOrder");
    expect(cancel).toMatchObject({ showResult: true, money: { backCents: { currency: "EUR", locale: "en-US" } } });
  });

  test("the create, update and delete hooks tell the lists and records on the page", async () => {
    const { load } = await generate(lifecycle());
    const hooks = load("Order.hooks") as any;
    let refused = false;
    const fetcher = async () => {
      if (refused) throw new Error("HTTP 409");
      return { id: 5 };
    };
    const seen: { mutate?: (() => Promise<unknown>)[] } = {};
    function Probe() {
      const create = hooks.useCreateOrder();
      const update = hooks.useUpdateOrder();
      const remove = hooks.useDeleteOrder();
      seen.mutate = [
        () => create.mutateAsync({}),
        () => update.mutateAsync({ id: 5, input: {} }),
        () => remove.mutateAsync(5),
      ];
      return null;
    }
    render(
      React.createElement(QueryClientProvider, { client: new QueryClient() },
        React.createElement(tanstackRuntime.EntityFetcherProvider, { fetcher }, React.createElement(Probe))),
    );
    const act = fromReact("@testing-library/react").act as (fn: () => Promise<unknown>) => Promise<void>;
    let told = 0;
    const stop = runtimeWeb.onRecordsChanged(() => { told += 1; });
    try {
      for (const [index, mutate] of seen.mutate!.entries()) {
        await act(mutate);
        expect(told).toBe(index + 1);
      }
      refused = true;
      for (const mutate of seen.mutate!) await act(async () => { await expect(mutate()).rejects.toThrow("HTTP 409"); });
      expect(told).toBe(3);
    } finally {
      stop();
    }
  });

  test("a model without view groups gets neither", async () => {
    const model = lifecycle() as any[];
    for (const node of model) {
      const entity = node["object.entity"];
      if (entity !== undefined) entity.children = entity.children.filter((c: any) => c["group.views"] === undefined);
    }
    const { outDir } = await generate(model);
    expect(readFileSync(join(outDir, "Order.record.tsx"), "utf8")).not.toContain("orderActions");
    expect(readFileSync(join(outDir, "Order.hooks.ts"), "utf8")).not.toMatch(/cancelOrder|recordsChanged/);
  });
});

// The released grid hook, which an app without view groups draws its list with.
describe("the generated grid hook", () => {
  const FLAT_MODEL: Json[] = [
    {
      "object.entity": {
        name: "Ticket",
        children: [
          { "source.rdb": { "@table": "tickets" } },
          { "field.long": { name: "id", "@sortable": true } },
          { "field.string": { name: "subject", "@filterable": true } },
          { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
          { "layout.dataGrid": { name: "default", "@columns": ["id", "subject"], "@pageSize": 10, "@filterable": true } },
        ],
      },
    },
  ];

  async function mountHook(model: Json[] = FLAT_MODEL) {
    const outDir = scratchDir("grid-hook-");
    await runGen({
      config: defineConfig({
        outDir, extStyle: "none", dbImport: "../db", dialect: "postgres", outputLayout: "flat",
        generators: [entityFile(), tanstackGrid(), tanstackGridHook()],
      }),
      metadata: await loadModel(model),
    });
    const load = makeModuleEvaluator(outDir);
    const { useTicketDefaultGrid } = load("Ticket.grid") as any;
    const paths: string[] = [];
    const fetcher = async (path: string) => { paths.push(decodeURIComponent(path)); return { rows: [{ id: 1, subject: "a" }], total: 40 }; };
    const seen: { grid?: any } = {};
    function Probe() { seen.grid = useTicketDefaultGrid(); return null; }
    render(
      React.createElement(QueryClientProvider, { client: new QueryClient() },
        React.createElement(tanstackRuntime.EntityFetcherProvider, { fetcher }, React.createElement(Probe))),
    );
    await waitFor(() => expect(paths).toHaveLength(1));
    const act = fromReact("@testing-library/react").act as (fn: () => void) => void;
    return { paths, seen, act };
  }

  test("another order goes back to the first page", async () => {
    const { paths, seen, act } = await mountHook();
    act(() => seen.grid.onPaginationChange({ pageIndex: 2, pageSize: 10 }));
    await waitFor(() => expect(paths.at(-1)).toContain("offset=20"));
    act(() => seen.grid.onSortingChange([{ id: "id", desc: true }]));
    await waitFor(() => expect(paths.at(-1)).toContain("sort=id:desc"));
    expect(paths.at(-1)).toContain("offset=0");
    expect(paths.some((p) => p.includes("sort=id:desc") && p.includes("offset=20"))).toBe(false);
  });

  test("the declared text sort case goes with each text key and no other", async () => {
    const model = structuredClone(FLAT_MODEL) as any[];
    model[0]["object.entity"].children.at(-1)["layout.dataGrid"]["@textSortCase"] = "insensitive";
    const { paths, seen, act } = await mountHook(model);
    act(() => seen.grid.onSortingChange([{ id: "subject", desc: true }, { id: "id", desc: false }]));
    await waitFor(() => expect(paths.at(-1)).toMatch(/sort=subject:desc:insensitive,id:asc(&|$)/));
  });

  test("typing in the search box asks the server once", async () => {
    const { paths, seen, act } = await mountHook();
    for (const text of ["p", "pr", "pri", "prin", "print"]) act(() => seen.grid.onSearchChange(text));
    await waitFor(() => expect(paths.at(-1)).toContain("search=print"));
    expect(paths.filter((p) => p.includes("search="))).toHaveLength(1);
  });
});

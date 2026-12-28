// End-to-end behavior, compile-time type safety, and live React rendering tests for
// `screensRoutes()` (`screens.places.ts` + `screens.routes.tsx`).
//
// Driven purely through the public loader (`MetaDataLoader`), generator (`runGen` +
// `screensRoutes`), TypeScript compiler (`ts.createProgram`), and live React rendering
// against an in-memory HTTP store — never against fragile source-text assertions.

import { describe, test, expect, afterEach, setDefaultTimeout } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { defineConfig, runGen, type Generator } from "@metaobjectsdev/codegen-ts";
import { entityFile } from "@metaobjectsdev/codegen-ts/generators";
import { InMemoryStringSource, MetaDataLoader, type MetaRoot } from "@metaobjectsdev/metadata";
import { tanstackGrid, tanstackGridHook, tanstackQuery, screensRoutes } from "../src/index.js";

setDefaultTimeout(60_000);

const PACKAGES = resolve(import.meta.dir, "..", "..");
const CLIENT = resolve(PACKAGES, "..", "..", "..", "client", "web", "packages");
// Inside `client/web/packages/tanstack` so Bun resolves client-tier runtime and peer
// packages (`react`, `react-hook-form`, `@tanstack/react-query`, `@metaobjectsdev/*`)
// when dynamically importing the generated `.tsx` files. Cleaned up in `finally`.
const WORKSPACE_TMP = join(CLIENT, "tanstack", "test", "__tmp_screens__");

const clientRequire = createRequire(join(CLIENT, "tanstack", "package.json"));
const dynamicImport = (spec: string): Promise<any> => import(spec);
const { JSDOM } = await dynamicImport(clientRequire.resolve("jsdom"));
const g = globalThis as Record<string, unknown>;
if (g.document === undefined) {
  const dom = new JSDOM("<!DOCTYPE html><html><body></body></html>");
  g.document = dom.window.document;
  g.window = dom.window;
}
const win = g.window as Record<string, unknown>;
for (const name of ["HTMLElement", "Element", "Node", "FileList", "File", "Blob", "Event", "MouseEvent", "KeyboardEvent"]) {
  if (g[name] === undefined) g[name] = win[name];
}

const React = await dynamicImport(clientRequire.resolve("react"));
const { act, cleanup, fireEvent, render, waitFor, within } = await dynamicImport(clientRequire.resolve("@testing-library/react"));
const { defineScreens, memoryAddress, webOpen } = await dynamicImport(join(CLIENT, "runtime-web", "src", "index.ts"));

afterEach(() => {
  cleanup();
});

const { formFile, recordFile } = (await dynamicImport(join(PACKAGES, "codegen-ts-react", "src", "index.ts"))) as {
  formFile: (opts?: { componentMap?: string }) => Generator;
  recordFile: () => Generator;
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
    "@metaobjectsdev/react": [join(CLIENT, "react", "src", "index.ts")],
    "@metaobjectsdev/react/*": [join(CLIENT, "react", "src", "*")],
    "@metaobjectsdev/tanstack": [join(CLIENT, "tanstack", "src", "index.ts")],
    "react": [join(CLIENT, "react", "node_modules", "@types", "react")],
    "react/*": [join(CLIENT, "react", "node_modules", "@types", "react", "*")],
    "react-hook-form": [join(CLIENT, "react", "node_modules", "react-hook-form")],
    "@hookform/resolvers/*": [join(CLIENT, "react", "node_modules", "@hookform/resolvers", "*")],
    "zod": [join(CLIENT, "react", "node_modules", "zod")],
    "zod/*": [join(CLIENT, "react", "node_modules", "zod", "*")],
    "@tanstack/react-query": [join(CLIENT, "tanstack", "node_modules", "@tanstack", "react-query")],
    "@tanstack/react-table": [join(CLIENT, "tanstack", "node_modules", "@tanstack", "react-table")],
    "drizzle-orm": [join(PACKAGES, "codegen-ts", "node_modules", "drizzle-orm")],
    "drizzle-orm/*": [join(PACKAGES, "codegen-ts", "node_modules", "drizzle-orm", "*")],
  },
};

function makeScratchDir(prefix: string): string {
  mkdirSync(WORKSPACE_TMP, { recursive: true });
  const dir = mkdtempSync(join(WORKSPACE_TMP, prefix));
  // Wire the workspace client packages into the scratch dir's local `node_modules`
  // so Bun can dynamically import the generated `.tsx` files directly.
  const nm = join(dir, "node_modules");
  mkdirSync(join(nm, "@metaobjectsdev"), { recursive: true });
  symlinkSync(join(CLIENT, "react"), join(nm, "@metaobjectsdev", "react"));
  symlinkSync(join(CLIENT, "tanstack"), join(nm, "@metaobjectsdev", "tanstack"));
  symlinkSync(join(CLIENT, "runtime-web"), join(nm, "@metaobjectsdev", "runtime-web"));
  for (const dep of ["react-hook-form", "@hookform", "zod"]) {
    const src = join(CLIENT, "react", "node_modules", dep);
    try {
      statSync(src);
      symlinkSync(src, join(nm, dep));
    } catch {
      // fall through to parent node_modules
    }
  }
  const drizzle = join(PACKAGES, "codegen-ts", "node_modules", "drizzle-orm");
  try {
    statSync(drizzle);
    symlinkSync(drizzle, join(nm, "drizzle-orm"));
  } catch {
    // ignore
  }
  return dir;
}

function removeScratchDir(dir: string): void {
  rmSync(dir, { recursive: true, force: true });
  try {
    if (readdirSync(WORKSPACE_TMP).length === 0) rmSync(WORKSPACE_TMP, { recursive: true, force: true });
  } catch {
    // ignore
  }
}

function compileDir(dir: string, files: readonly string[]): string[] {
  const program = ts.createProgram(
    files.map((f) => join(dir, f)),
    COMPILER_OPTIONS,
  );
  return ts.getPreEmitDiagnostics(program).map((d) => {
    const where =
      d.file !== undefined && d.start !== undefined
        ? `${d.file.fileName.replace(`${dir}/`, "")}:${d.file.getLineAndCharacterOfPosition(d.start).line + 1}`
        : "(global)";
    return `${where} TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`;
  });
}

function walkFiles(dir: string, sub = ""): string[] {
  const out: string[] = [];
  for (const name of readdirSync(join(dir, sub))) {
    if (name.startsWith(".") || name === "node_modules") continue;
    const rel = sub === "" ? name : `${sub}/${name}`;
    if (statSync(join(dir, rel)).isDirectory()) out.push(...walkFiles(dir, rel));
    else out.push(rel);
  }
  return out.sort();
}

const SHOP_WITH_PLACES_YAML = `metadata:
  package: acme::shop
  children:
    - system.software:
        name: Shop
        children:
          - app.client: { name: admin, shell: adminShell }
          - app.client: { name: portal, shell: portalShell }

    - object.entity:
        name: Customer
        collectionName: clients
        children:
          - source.rdb: { table: customers }
          - field.long: { name: id }
          - field.string: { name: name, required: true, maxLength: 120, filterable: true }
          - field.string: { name: email, title: "Email {work}, < 200", maxLength: 200, filterable: true }
          - identity.primary: { name: pk, fields: id, generation: increment }

    - object.entity:
        name: Order
        children:
          - source.rdb: { table: orders }
          - field.long: { name: id }
          - field.string: { name: orderNumber, required: true, maxLength: 40, filterable: true }
          - field.enum:
              name: status
              values: [draft, paid, cancelled]
              required: true
              default: draft
              filterable: true
          - field.long: { name: customerId, required: true, filterable: true }
          - identity.primary: { name: pk, fields: id, generation: increment }
          - identity.reference: { name: fkCustomer, fields: customerId, references: Customer }
          - layout.dataGrid:
              name: default
              columns: [orderNumber, status, customerId]
              defaultSortField: orderNumber
              pageSize: 10
              filterable: true
          - group: { name: list, views: [orderNumber, status, customerId] }
          - group: { name: brief, extends: Order.list, views: [orderNumber, status] }

    - object.projection:
        name: OrderSummary
        children:
          - source.rdb: { kind: view, view: v_order_summary }
          - field.long: { name: id, extends: Order.id }
          - field.string: { name: orderNumber, extends: Order.orderNumber }
          - identity.primary: { name: pk, extends: Order.pk }

    - place: { name: adminShell, title: Admin, opens: [today, Order.list, catalog, OrderSummary.list] }
    - place: { name: portalShell, title: Portal, opens: [help, OrderSummary.list] }
    - place: { name: today, title: Today, opens: [Order.list, Order.create, importOrders] }
    - place: { name: catalog, title: Catalog, opens: [Customer.list, importOrders] }
    - place: { name: help, title: Help }
    - place:
        name: importOrders
        title: Import orders
        children:
          - place: { name: importUpload, title: Choose file, opens: [importCheck] }
          - place: { name: importCheck, title: Check rows, opens: [importUpload, importDone] }
          - place: { name: importDone, title: Done, opens: [Order.list] }
`;

/** The same shop with no `group.views`: the screens draw the list and the record themselves. */
const SHOP_WITHOUT_GROUPS_YAML = SHOP_WITH_PLACES_YAML.replace(/^ *- group: .*\n/gm, "");

const ENTITIES_ONLY_YAML = `metadata:
  package: acme::plain
  children:
    - object.entity:
        name: Widget
        children:
          - source.rdb: { table: widgets }
          - field.long: { name: id }
          - field.string: { name: label, required: true }
          - identity.primary: { name: pk, fields: id, generation: increment }
`;

async function loadYaml(yaml: string, opts: { guarded?: boolean } = {}): Promise<MetaRoot> {
  const { root, errors } = await new MetaDataLoader().load([
    new InMemoryStringSource(yaml, { id: "meta.shop.yaml", format: "yaml" }),
  ]);
  expect(errors).toEqual([]);
  if (opts.guarded) root.apiGuard = "required";
  return root;
}

async function generateStack(
  dir: string,
  root: MetaRoot,
  opts: { derivedScreens?: "generated" | "custom"; outputLayout?: "flat" | "package"; record?: boolean } = {},
): Promise<string[]> {
  writeFileSync(join(dir, "db.ts"), "export const db: unknown = undefined;\n");
  await runGen({
    config: defineConfig({
      outDir: dir,
      extStyle: "none",
      dbImport: "./db",
      outputLayout: opts.outputLayout ?? "flat",
      dialect: "sqlite",
      generators: [
        entityFile({ allowlists: false }),
        formFile(),
        ...(opts.record ? [recordFile()] : []),
        tanstackQuery(),
        tanstackGrid(),
        tanstackGridHook(),
        screensRoutes({ derivedScreens: opts.derivedScreens }),
      ],
    }),
    metadata: root,
  });
  return walkFiles(dir);
}

describe("screens-routes — inertness without places or frames (req 9)", () => {
  test("emits zero files when a model declares no written place and no app.client @shell", async () => {
    const dir = makeScratchDir("mo-inert-");
    try {
      const root = await loadYaml(ENTITIES_ONLY_YAML);
      await runGen({
        config: defineConfig({
          outDir: dir,
          extStyle: "none",
          dbImport: "./db",
          outputLayout: "flat",
          dialect: "sqlite",
          generators: [screensRoutes()],
        }),
        metadata: root,
      });
      expect(walkFiles(dir)).toEqual([]);
    } finally {
      removeScratchDir(dir);
    }
  });
});

describe("screens-routes — places, addresses, menus, canOpen, words (reqs 1-4, 6)", () => {
  test("derives places, excludes steps from addresses, builds two menus, filters by canOpen, resolves words", async () => {
    const dir = makeScratchDir("mo-places-");
    try {
      const root = await loadYaml(SHOP_WITH_PLACES_YAML, { guarded: true });
      await generateStack(dir, root);
      const placesMod = await import(pathToFileURL(join(dir, "screens.places.ts")).href);

      // 1. Derived places: entity has list/view/create/update + extra screen group `brief`;
      //    projection has list/view only; steps have no address and are excluded from ROUTE_PLACES.
      expect(placesMod.ROUTE_PLACES).toContain("Order.list");
      expect(placesMod.ROUTE_PLACES).toContain("Order.view");
      expect(placesMod.ROUTE_PLACES).toContain("Order.create");
      expect(placesMod.ROUTE_PLACES).toContain("Order.update");
      expect(placesMod.ROUTE_PLACES).toContain("Order.brief");
      expect(placesMod.ROUTE_PLACES).toContain("OrderSummary.list");
      expect(placesMod.ROUTE_PLACES).toContain("OrderSummary.view");
      expect(placesMod.ROUTE_PLACES).not.toContain("OrderSummary.create");
      expect(placesMod.ROUTE_PLACES).not.toContain("OrderSummary.update");
      expect(placesMod.ROUTE_PLACES).toContain("today");
      expect(placesMod.ROUTE_PLACES).toContain("importOrders");
      expect(placesMod.ROUTE_PLACES).not.toContain("importUpload");
      expect(placesMod.ROUTE_PLACES).not.toContain("importCheck");
      expect(placesMod.ROUTE_PLACES).not.toContain("importDone");
      expect(placesMod.PLACES.importUpload.kind).toBe("step");
      expect(placesMod.PLACES.importUpload.addressable).toBe(false);
      expect(placesMod.PLACES.importUpload.defaultPath).toBeNull();

      // 2. Addresses match REST routes (@collectionName: clients for Customer), pages override works,
      //    open.href returns real links, outside deep link reaches a record.
      expect(placesMod.PLACE_PATHS["Customer.list"]).toBe("/clients");
      expect(placesMod.PLACE_PATHS["Order.list"]).toBe("/orders");
      expect(placesMod.PLACE_PATHS["Order.view"]).toBe("/orders/:key");
      expect(placesMod.PLACE_PATHS["Order.create"]).toBe("/orders/new");
      expect(placesMod.PLACE_PATHS["Order.update"]).toBe("/orders/:key/edit");
      expect(placesMod.PLACE_PATHS["OrderSummary.list"]).toBe("/order_summaries");

      const TodayStub = () => null;
      const pages = {
        today: { path: "/today", component: TodayStub },
        "Customer.list": { path: "/admin/people" },
      };
      const open = placesMod.createAppOpen({ address: memoryAddress("/"), pages });
      expect(open.href("today")).toBe("/today");
      expect(open.href("Customer.list")).toBe("/admin/people");
      expect(open.href("Order.view", 42)).toBe("/orders/42");
      expect(open.parse("/admin/people")?.place).toBe("Customer.list");
      expect(open.parse("/orders/42")).toMatchObject({ place: "Order.view", kind: "record", key: "42" });

      // 3. Menus: two fronts give two menus in declared @opens order; unbound place opening others is a section.
      expect(placesMod.CLIENT_FRAMES).toEqual({ admin: "adminShell", portal: "portalShell" });
      const allowAll = () => true;
      const adminMenu = placesMod.buildMenu({ frame: "adminShell", can: allowAll, open, pages });
      expect(adminMenu.map((m: { place: string }) => m.place)).toEqual([
        "today",
        "Order.list",
        "catalog",
        "OrderSummary.list",
      ]);
      // `today` is bound in pages -> leaf link (has href, no children).
      expect(adminMenu[0].href).toBe("/today");
      expect(adminMenu[0].children).toBeUndefined();
      // `catalog` is unbound and opens [Customer.list, importOrders] -> section (no href, has children in order).
      expect(adminMenu[2].href).toBeUndefined();
      expect(adminMenu[2].children.map((c: { place: string }) => c.place)).toEqual(["Customer.list", "importOrders"]);
      expect(adminMenu[2].children[0].href).toBe("/admin/people");

      const portalMenu = placesMod.buildMenu({ frame: "portalShell", can: allowAll, open, pages });
      expect(portalMenu.map((m: { place: string }) => m.place)).toEqual(["help", "OrderSummary.list"]);

      // 4. canOpen: guarded model fails closed without `can`, filters menu and empty sections, moves landing page.
      expect(placesMod.canOpen("Order.list")).toBe(false);
      expect(placesMod.canOpen("help")).toBe(true); // no derived targets -> unrestricted
      const summaryOnly = (p: string) => p === "acme::shop.OrderSummary.list" || p === "acme::shop.OrderSummary.get";
      expect(placesMod.canOpen("Order.list", summaryOnly)).toBe(false);
      expect(placesMod.canOpen("today", summaryOnly)).toBe(false);
      expect(placesMod.canOpen("catalog", summaryOnly)).toBe(false);
      expect(placesMod.canOpen("OrderSummary.list", summaryOnly)).toBe(true);
      const restrictedMenu = placesMod.buildMenu({ frame: "adminShell", can: summaryOnly, open, pages });
      expect(restrictedMenu.map((m: { place: string }) => m.place)).toEqual(["OrderSummary.list"]);
      expect(placesMod.landingPlace({ frame: "adminShell", can: allowAll, pages })).toBe("today");
      expect(placesMod.landingPlace({ frame: "adminShell", can: summaryOnly, pages })).toBe("OrderSummary.list");

      // 6. words keys: written place uses @title; derived place uses object name (plural for list); override works.
      const defaultWords = placesMod.createAppWords();
      expect(defaultWords("today.title")).toBe("Today");
      expect(defaultWords("Order.list.title")).toBe("Orders");
      expect(defaultWords("Order.view.title")).toBe("Order");
      expect(defaultWords("Order.create.title")).toBe("New Order");
      expect(defaultWords("Order.update.title")).toBe("Edit Order");
      expect(defaultWords("OrderSummary.list.title")).toBe("Order Summaries");

      const customWords = placesMod.createAppWords({ words: { "Customer.list.title": "Guests" } });
      expect(customWords("Customer.list.title")).toBe("Guests");
      const titledMenu = placesMod.buildMenu({ frame: "adminShell", can: allowAll, open, pages, words: customWords });
      expect(titledMenu[2].children[0].label).toBe("Guests");
    } finally {
      removeScratchDir(dir);
    }
  });
});

describe("screens-routes — compile-time type tests for useOpen and pages (req 5)", () => {
  test("valid hand page compiles cleanly; undeclared move, missing place, step, and projection.create all fail to compile", async () => {
    const dir = makeScratchDir("mo-typecheck-");
    try {
      const root = await loadYaml(SHOP_WITH_PLACES_YAML);
      const generated = await generateStack(dir, root);

      writeFileSync(
        join(dir, "app.tsx"),
        `import type { ReactElement } from "react";
import { defineScreens, memoryAddress, webOpen, type EntityFetcher } from "@metaobjectsdev/runtime-web";
import { ScreensApp, useOpen, type ScreensModel } from "./screens.routes";

const fetcher: EntityFetcher = async <T,>() => ({} as T);

function TodayPage(): ReactElement {
  const open = useOpen("today");
  return (
    <div>
      <a href={open.href("Order.list")}>Orders</a>
      <button type="button" onClick={() => open("Order.create")}>New</button>
      <button type="button" onClick={() => open("importOrders")}>Import</button>
    </div>
  );
}

const screens = defineScreens<ScreensModel>({
  fetcher,
  can: (perm) => perm === "acme::shop.Order.list",
  open: webOpen({ address: memoryAddress("/") }),
  pages: {
    today: { path: "/today", component: TodayPage },
    "Customer.list": { path: "/admin/people" },
  },
  words: {
    "Customer.list.title": "Guests",
    "today.title": "Home",
  },
});

export const root = <ScreensApp screens={screens} frame="adminShell" />;
`,
      );

      // 1. Valid generated stack + hand page compiles with zero diagnostics.
      const validDiags = compileDir(dir, [...generated, "app.tsx"]);
      expect(validDiags).toEqual([]);

      // 2. Undeclared move in hand page (`today` does NOT open `Customer.list`) fails to compile.
      writeFileSync(
        join(dir, "bad-move.tsx"),
        `import { useOpen } from "./screens.routes";
export function BadPage() {
  const open = useOpen("today");
  open("Customer.list");
  return null;
}
`,
      );
      const badMoveDiags = compileDir(dir, ["screens.routes.tsx", "bad-move.tsx"]);
      expect(badMoveDiags.length).toBeGreaterThan(0);
      expect(badMoveDiags.join("\n")).toMatch(/Customer\.list/);

      // 3. Hand page with no `@opens` (`help`) cannot open anything.
      writeFileSync(
        join(dir, "bad-help-move.tsx"),
        `import { useOpen } from "./screens.routes";
export function BadHelp() {
  const open = useOpen("help");
  open("Order.list");
  return null;
}
`,
      );
      const badHelpDiags = compileDir(dir, ["screens.routes.tsx", "bad-help-move.tsx"]);
      expect(badHelpDiags.length).toBeGreaterThan(0);
      expect(badHelpDiags.join("\n")).toMatch(/Order\.list|never/);

      // 4. Binding a component to a non-existent place fails to compile.
      writeFileSync(
        join(dir, "bad-page.tsx"),
        `import { defineScreens, type EntityFetcher } from "@metaobjectsdev/runtime-web";
import type { ScreensModel } from "./screens.routes";
const fetcher: EntityFetcher = async <T,>() => ({} as T);
export const s = defineScreens<ScreensModel>({
  fetcher,
  pages: { noSuchPlace: () => null },
});
`,
      );
      const badPageDiags = compileDir(dir, ["screens.routes.tsx", "bad-page.tsx"]);
      expect(badPageDiags.length).toBeGreaterThan(0);
      expect(badPageDiags.join("\n")).toMatch(/noSuchPlace/);

      // 5. Binding a component to a step (`importUpload`) fails to compile.
      writeFileSync(
        join(dir, "bad-step.tsx"),
        `import { defineScreens, type EntityFetcher } from "@metaobjectsdev/runtime-web";
import type { ScreensModel } from "./screens.routes";
const fetcher: EntityFetcher = async <T,>() => ({} as T);
export const s = defineScreens<ScreensModel>({
  fetcher,
  pages: { importUpload: () => null },
});
`,
      );
      const badStepDiags = compileDir(dir, ["screens.routes.tsx", "bad-step.tsx"]);
      expect(badStepDiags.length).toBeGreaterThan(0);
      expect(badStepDiags.join("\n")).toMatch(/importUpload/);

      // 6. Binding a projection's non-existent `.create` fails to compile.
      writeFileSync(
        join(dir, "bad-proj.tsx"),
        `import { defineScreens, type EntityFetcher } from "@metaobjectsdev/runtime-web";
import type { ScreensModel } from "./screens.routes";
const fetcher: EntityFetcher = async <T,>() => ({} as T);
export const s = defineScreens<ScreensModel>({
  fetcher,
  pages: { "OrderSummary.create": () => null },
});
`,
      );
      const badProjDiags = compileDir(dir, ["screens.routes.tsx", "bad-proj.tsx"]);
      expect(badProjDiags.length).toBeGreaterThan(0);
      expect(badProjDiags.join("\n")).toMatch(/OrderSummary\.create/);

      // 7. Record-valued words type against the model; wrong fields and functions on recordless keys fail to compile.
      writeFileSync(
        join(dir, "good-words.tsx"),
        `import { defineScreens, type EntityFetcher } from "@metaobjectsdev/runtime-web";
import type { ScreensModel } from "./screens.routes";
const fetcher: EntityFetcher = async <T,>() => ({} as T);
export const s = defineScreens<ScreensModel>({
  fetcher,
  words: {
    "Order.view.title": (o) => \`Order \${o.orderNumber}\`,
    "Order.delete.confirm": (o) => \`Delete \${o.orderNumber}?\`,
    "Order.list.empty": "No orders.",
    "Order.orderNumber.label": "Order #",
  },
});
`,
      );
      expect(compileDir(dir, ["screens.routes.tsx", "good-words.tsx"])).toEqual([]);

      writeFileSync(
        join(dir, "bad-word-field.tsx"),
        `import { defineScreens, type EntityFetcher } from "@metaobjectsdev/runtime-web";
import type { ScreensModel } from "./screens.routes";
const fetcher: EntityFetcher = async <T,>() => ({} as T);
export const s = defineScreens<ScreensModel>({
  fetcher,
  words: { "Order.delete.confirm": (o) => String(o.bogusField) },
});
`,
      );
      const badWordFieldDiags = compileDir(dir, ["screens.routes.tsx", "bad-word-field.tsx"]);
      expect(badWordFieldDiags.length).toBeGreaterThan(0);
      expect(badWordFieldDiags.join("\n")).toMatch(/bogusField/);

      writeFileSync(
        join(dir, "bad-recordless-word.tsx"),
        `import { defineScreens, type EntityFetcher } from "@metaobjectsdev/runtime-web";
import type { ScreensModel } from "./screens.routes";
const fetcher: EntityFetcher = async <T,>() => ({} as T);
export const s1 = defineScreens<ScreensModel>({ fetcher, words: { "Order.list.empty": () => "None" } });
export const s2 = defineScreens<ScreensModel>({ fetcher, words: { "Order.orderNumber.label": () => "No" } });
`,
      );
      const badRecordlessDiags = compileDir(dir, ["screens.routes.tsx", "bad-recordless-word.tsx"]);
      expect(badRecordlessDiags).toHaveLength(2);
      for (const diag of badRecordlessDiags) expect(diag).toMatch(/not assignable to type 'string'/);
    } finally {
      removeScratchDir(dir);
    }
  });
});

describe("screens-routes — live generated <ScreensApp> routes & free arrows (reqs 2, 3, 4, 7)", () => {
  const VARIANTS = [
    { model: "without groups", yaml: SHOP_WITHOUT_GROUPS_YAML, record: false, newLabel: "New Order", editLabel: "Edit Order", customerLabel: "Customer Id" },
    { model: "with groups", yaml: SHOP_WITH_PLACES_YAML, record: false, newLabel: "New", editLabel: "Edit Order", customerLabel: "Customer" },
    { model: "with groups and recordFile()", yaml: SHOP_WITH_PLACES_YAML, record: true, newLabel: "New", editLabel: "Edit", customerLabel: "Customer" },
  ];
  test.each(VARIANTS)("drives landing page, menu navigation, deep link, all 5 free arrows, projection read-only, and canOpen denial ($model)", async ({ yaml, record, newLabel, editLabel, customerLabel }) => {
    const dir = makeScratchDir("mo-live-");
    try {
      const root = await loadYaml(yaml, { guarded: true });
      await generateStack(dir, root, { record });
      const generated = walkFiles(dir).filter((f) => /\.tsx?$/.test(f) && f !== "db.ts");
      expect(compileDir(dir, generated)).toEqual([]);
      // Emit a tiny ESM harness beside `screens.routes.tsx` so `QueryClientProvider` and
      // `EntityFetcherProvider` share the exact same ESM module instances as the generated hooks.
      writeFileSync(
        join(dir, "live-harness.tsx"),
        `import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { EntityFetcherProvider } from "@metaobjectsdev/tanstack";
import { defineScreens, memoryAddress, webOpen, type EntityFetcher } from "@metaobjectsdev/runtime-web";
import { ScreensApp, useOpen, type ScreensModel } from "./screens.routes";

function TodayPage() {
  const open = useOpen("today");
  return (
    <section>
      <h1>Today Overview</h1>
      <a
        href={open.href("Order.list")}
        onClick={(e) => {
          e.preventDefault();
          open("Order.list");
        }}
      >
        Go to Orders
      </a>
    </section>
  );
}

export function createTestApp(fetcher: EntityFetcher, initialUrl: string, can: (perm: string) => boolean) {
  const addr = memoryAddress(initialUrl);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const screens = defineScreens<ScreensModel>({
    fetcher,
    baseUrl: "/api",
    can: can as (perm: any) => boolean,
    open: webOpen({ address: addr }),
    pages: {
      today: { path: "/today", component: TodayPage },
      "Customer.list": { path: "/admin/people" },
    },
  });
  const element = (
    <QueryClientProvider client={qc}>
      <EntityFetcherProvider fetcher={fetcher} baseUrl="/api">
        <ScreensApp screens={screens} frame="adminShell" title="Shop Admin" />
      </EntityFetcherProvider>
    </QueryClientProvider>
  );
  return { element, addr };
}
`,
      );
      const harness = await import(pathToFileURL(join(dir, "live-harness.tsx")).href);

      // In-memory REST backing store matching the generated hooks contract.
      type OrderRow = { id: number; orderNumber: string; status: "draft" | "paid" | "cancelled"; customerId: number };
      const orders: OrderRow[] = [
        { id: 1, orderNumber: "ORD-100", status: "draft", customerId: 10 },
        { id: 2, orderNumber: "ORD-200", status: "paid", customerId: 10 },
      ];
      let nextOrderId = 3;
      let posts = 0;
      const orderListQueries: string[] = [];
      const customers = [{ id: 10, name: "Acme Corp", email: "ops@acme.test" }];

      const fetcher = async <T,>(path: string, init?: RequestInit): Promise<T> => {
        const method = (init?.method ?? "GET").toUpperCase();
        const [pathname, query] = path.split("?");
        const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;

        if (pathname === "/api/orders" && method === "GET") {
          orderListQueries.push(decodeURIComponent(query ?? ""));
          const withCount = query?.includes("withCount=1") ?? false;
          return (withCount ? { rows: [...orders], total: orders.length } : [...orders]) as T;
        }
        if (pathname === "/api/orders" && method === "POST") {
          posts += 1;
          if (body.orderNumber === "TAKEN") {
            throw Object.assign(new Error("Order number is taken"), { status: 409 });
          }
          const created: OrderRow = {
            id: nextOrderId++,
            orderNumber: String(body.orderNumber),
            status: body.status ?? "draft",
            customerId: Number(body.customerId),
          };
          orders.push(created);
          return created as T;
        }
        const orderMatch = /^\/api\/orders\/(\d+)$/.exec(pathname!);
        if (orderMatch) {
          const id = Number(orderMatch[1]);
          const idx = orders.findIndex((o) => o.id === id);
          if (idx === -1) throw Object.assign(new Error("Not found"), { status: 404 });
          if (method === "GET") return orders[idx] as T;
          if (method === "PATCH") {
            orders[idx] = { ...orders[idx]!, ...body };
            return orders[idx] as T;
          }
          if (method === "DELETE") {
            orders.splice(idx, 1);
            return undefined as T;
          }
        }
        if (pathname === "/api/order_summaries" && method === "GET") {
          return orders.map((o) => ({ id: o.id, orderNumber: o.orderNumber })) as T;
        }
        const sumMatch = /^\/api\/order_summaries\/(\d+)$/.exec(pathname!);
        if (sumMatch && method === "GET") {
          const hit = orders.find((o) => o.id === Number(sumMatch[1]));
          if (!hit) throw Object.assign(new Error("Not found"), { status: 404 });
          return { id: hit.id, orderNumber: hit.orderNumber } as T;
        }
        if (pathname === "/api/clients" && method === "GET") {
          return [...customers] as T;
        }
        throw Object.assign(new Error(`Unexpected ${method} ${path}`), { status: 404 });
      };

      const mountApp = (initialUrl: string, can: (perm: string) => boolean) => {
        const { element, addr } = harness.createTestApp(fetcher, initialUrl, can);
        const view = render(element);
        return { view, addr };
      };

      // A. Full-access user: lands on Today, navigates via typed useOpen, exercises all 5 free arrows.
      const { view, addr } = mountApp("/", () => true);
      await waitFor(() => expect(view.getByText("Today Overview")).toBeDefined());
      expect(addr.current()).toBe("/today");

      // Hand page `useOpen("today")` link navigates to Orders list.
      fireEvent.click(view.getByText("Go to Orders"));
      await waitFor(() => expect(view.getByText("ORD-100")).toBeDefined());
      expect(addr.current()).toBe("/orders");

      // Free arrow 1: row click -> record view (`/orders/1`).
      fireEvent.click(view.getByText("ORD-100").closest("tr")!);
      await waitFor(() => expect(addr.current()).toBe("/orders/1"));
      await waitFor(() => expect(view.getByText(editLabel)).toBeDefined());

      // Free arrow 3: record -> edit (`/orders/1/edit`).
      fireEvent.click(view.getByText(editLabel));
      await waitFor(() => expect(addr.current()).toBe("/orders/1/edit"));
      const orderNumInput = await waitFor(() => view.getByLabelText("Order Number") as { value: string });
      expect(orderNumInput.value).toBe("ORD-100");

      // Free arrow 4 (update): save -> back to record (`/orders/1`, updated value).
      fireEvent.change(orderNumInput, { target: { value: "ORD-100-EDITED" } });
      fireEvent.click(view.getByText("Save"));
      await waitFor(() => expect(addr.current()).toBe("/orders/1"));
      await waitFor(() => expect(view.getByText("ORD-100-EDITED")).toBeDefined());

      // Free arrow 5: delete -> back to list (`/orders`), row removed.
      fireEvent.click(view.getByText("Delete"));
      const dialog = await waitFor(() => view.getByRole("dialog"));
      fireEvent.click(within(dialog).getByText("Delete"));
      await waitFor(() => expect(addr.current()).toBe("/orders"));
      await waitFor(() => expect(view.getByText("ORD-200")).toBeDefined());
      expect(view.queryByText("ORD-100-EDITED")).toBeNull();

      // Free arrow 2 + 4 (create): list -> create (`/orders/new`) -> save -> record (`/orders/3`).
      fireEvent.click(view.getByText(newLabel));
      await waitFor(() => expect(addr.current()).toBe("/orders/new"));
      // A refused save says so, stays on the form and keeps what was typed.
      fireEvent.change(view.getByLabelText("Order Number"), { target: { value: "TAKEN" } });
      fireEvent.change(view.getByLabelText(customerLabel), { target: { value: "10" } });
      fireEvent.click(view.getByText("Create"));
      await waitFor(() => expect(view.getByText(/Order number is taken/)).toBeDefined());
      expect(addr.current()).toBe("/orders/new");
      expect((view.getByLabelText("Order Number") as { value: string }).value).toBe("TAKEN");
      expect(posts).toBe(1);
      fireEvent.change(view.getByLabelText("Order Number"), { target: { value: "ORD-300" } });
      fireEvent.change(view.getByLabelText(customerLabel), { target: { value: "10" } });
      fireEvent.click(view.getByText("Create"));
      await waitFor(() => expect(addr.current()).toBe("/orders/3"));
      expect(posts).toBe(2);
      await waitFor(() => expect(view.getByText("ORD-300")).toBeDefined());

      // Projection: list + view render with NO New, Edit, or Delete buttons.
      fireEvent.click(within(view.getByRole("navigation", { name: "Navigation" })).getByText("Order Summaries"));
      await waitFor(() => expect(addr.current()).toBe("/order_summaries"));
      await waitFor(() => expect(view.getByText("ORD-300")).toBeDefined());
      expect(view.queryByText(/New Order Summary/)).toBeNull();
      fireEvent.click(view.getByText("ORD-300").closest("tr")!);
      await waitFor(() => expect(addr.current()).toBe("/order_summaries/3"));
      await waitFor(() => expect(view.getByText("ORD-300")).toBeDefined());
      expect(view.queryByText(/Edit Order Summary/)).toBeNull();
      expect(view.queryByText("Delete")).toBeNull();

      cleanup();

      // B. Outside deep link reaches record directly (`/orders/2`).
      const deep = mountApp("/orders/2", () => true);
      await waitFor(() => expect(deep.view.getByText("ORD-200")).toBeDefined());
      expect(deep.addr.current()).toBe("/orders/2");

      cleanup();

      orderListQueries.length = 0;
      const filtered = mountApp("/orders?filter[status][eq]=paid", () => true);
      await waitFor(() => expect(filtered.view.getByText("ORD-200")).toBeDefined());
      expect(orderListQueries.at(-1)).toContain("filter[status][eq]=paid");

      cleanup();

      if (yaml === SHOP_WITH_PLACES_YAML) {
        const brief = mountApp("/orders/~brief", () => true);
        await waitFor(() => expect(brief.view.getByText("ORD-200")).toBeDefined());
        expect(brief.view.getAllByRole("columnheader").map((h: { textContent: string }) => h.textContent).join("|"))
          .not.toContain("Customer");

        cleanup();
      }

      const prefilled = mountApp("/orders/new?customerId=10", () => true);
      const number = await waitFor(() => prefilled.view.getByLabelText("Order Number"));
      fireEvent.change(number, { target: { value: "ORD-400" } });
      fireEvent.click(prefilled.view.getByText("Create"));
      await waitFor(() => expect(orders.find((o) => o.orderNumber === "ORD-400")?.customerId).toBe(10));

      cleanup();

      // C. Restricted user: menu omits disallowed places, landing skips Today, direct URL answers Not allowed.
      const summaryOnly = (perm: string) =>
        perm === "acme::shop.OrderSummary.list" || perm === "acme::shop.OrderSummary.get";
      const restricted = mountApp("/", summaryOnly);
      await waitFor(() => expect(restricted.addr.current()).toBe("/order_summaries"));
      const nav = restricted.view.getByRole("navigation", { name: "Navigation" });
      expect(within(nav).queryByText("Today")).toBeNull();
      expect(within(nav).queryByText("Orders")).toBeNull();
      expect(within(nav).queryByText("Catalog")).toBeNull();
      expect(within(nav).getByText("Order Summaries")).toBeDefined();

      // Directly navigating to a disallowed URL (`/admin/people` -> `Customer.list`) shows "Not allowed".
      act(() => {
        restricted.addr.push("/admin/people");
      });
      await waitFor(() => expect(restricted.view.getByText("Not allowed")).toBeDefined());
    } finally {
      removeScratchDir(dir);
    }
  });
});

describe("screens-routes — address filter and start values without groups of views", () => {
  const LIVE_HARNESS_SOURCE = `import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { EntityFetcherProvider } from "@metaobjectsdev/tanstack";
import { defineScreens, memoryAddress, webOpen, type EntityFetcher } from "@metaobjectsdev/runtime-web";
import { ScreensApp, type ScreensModel } from "./screens.routes";

export function createAddressApp(fetcher: EntityFetcher, initialUrl: string) {
  const addr = memoryAddress(initialUrl);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const screens = defineScreens<ScreensModel>({
    fetcher,
    baseUrl: "/api",
    can: () => true,
    open: webOpen({ address: addr }),
    pages: {
      "Customer.list": { path: "/admin/people" },
    },
  });
  const element = (
    <QueryClientProvider client={qc}>
      <EntityFetcherProvider fetcher={fetcher} baseUrl="/api">
        <ScreensApp screens={screens} frame="adminShell" title="Shop Admin" />
      </EntityFetcherProvider>
    </QueryClientProvider>
  );
  return { element, addr };
}
`;

  test("a link with a filter opens the filtered list without groups of views", async () => {
    const dir = makeScratchDir("mo-addr-filter-");
    try {
      const root = await loadYaml(SHOP_WITHOUT_GROUPS_YAML);
      await generateStack(dir, root);
      writeFileSync(join(dir, "address-harness.tsx"), LIVE_HARNESS_SOURCE);
      const harness = await import(pathToFileURL(join(dir, "address-harness.tsx")).href);

      const orders = [
        { id: 1, orderNumber: "ORD-100", status: "draft", customerId: 10 },
        { id: 2, orderNumber: "ORD-200", status: "paid", customerId: 20 },
      ];
      const customers = [
        { id: 10, name: "Acme Corp", email: "ops@acme.test" },
        { id: 20, name: "Beacon Labs", email: "hi@beacon.test" },
      ];
      const queries: string[] = [];

      const fetcher = async <T,>(path: string): Promise<T> => {
        const [pathname, rawQuery] = path.split("?");
        const query = decodeURIComponent(rawQuery ?? "");
        queries.push(`${pathname}?${query}`);
        if (pathname === "/api/orders") {
          const filtered = query.includes("filter[status][eq]=paid")
            ? orders.filter((o) => o.status === "paid")
            : orders;
          return { rows: filtered, total: filtered.length } as T;
        }
        if (pathname === "/api/clients") {
          const filtered = query.includes("filter[name][eq]=Acme")
            ? customers.filter((c) => c.name === "Acme Corp")
            : customers;
          return filtered as T;
        }
        throw Object.assign(new Error(`Unexpected GET ${path}`), { status: 404 });
      };

      // Entity with layout.dataGrid (uses generated useOrderDefaultGrid hook)
      const gridApp = harness.createAddressApp(fetcher, "/orders?filter[status][eq]=paid");
      const gridView = render(gridApp.element);
      await waitFor(() => expect(gridView.getByText("ORD-200")).toBeDefined());
      expect(queries.at(-1)).toContain("filter[status][eq]=paid");
      expect(gridView.queryByText("ORD-100")).toBeNull();
      cleanup();

      // Entity without layout.dataGrid (uses generated useCustomers list hook)
      const listApp = harness.createAddressApp(fetcher, "/admin/people?filter[name][eq]=Acme%20Corp");
      const listView = render(listApp.element);
      await waitFor(() => expect(listView.getByText("Acme Corp")).toBeDefined());
      expect(queries.at(-1)).toContain("filter[name][eq]=Acme");
      expect(listView.queryByText("Beacon Labs")).toBeNull();
    } finally {
      removeScratchDir(dir);
    }
  });

  test("a link with start values opens a new-record form pre-filled, honors @default below initialValues, and saves via POST", async () => {
    const dir = makeScratchDir("mo-addr-values-");
    try {
      // Use a model without groups where @default is a non-first enum option ("paid") so
      // browser first-option fallback cannot mask whether @default was actually applied.
      const yaml = SHOP_WITHOUT_GROUPS_YAML.replace("default: draft", "default: paid");
      const root = await loadYaml(yaml);
      await generateStack(dir, root);
      writeFileSync(join(dir, "address-harness.tsx"), LIVE_HARNESS_SOURCE);
      const harness = await import(pathToFileURL(join(dir, "address-harness.tsx")).href);

      const orders: Array<{ id: number; orderNumber: string; status: string; customerId: number }> = [];
      const posts: Array<Record<string, unknown>> = [];
      let patches = 0;

      const fetcher = async <T,>(path: string, init?: RequestInit): Promise<T> => {
        const method = (init?.method ?? "GET").toUpperCase();
        const [pathname] = path.split("?");
        const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
        if (pathname === "/api/orders" && method === "POST") {
          posts.push(body);
          const created = {
            id: orders.length + 1,
            orderNumber: String(body.orderNumber),
            status: String(body.status),
            customerId: Number(body.customerId),
          };
          orders.push(created);
          return created as T;
        }
        if (method === "PATCH") {
          patches += 1;
          throw new Error("Create form must never send PATCH");
        }
        const match = /^\/api\/orders\/(\d+)$/.exec(pathname!);
        if (match && method === "GET") {
          return orders.find((o) => o.id === Number(match[1])) as T;
        }
        throw Object.assign(new Error(`Unexpected ${method} ${path}`), { status: 404 });
      };

      // 1. Address sets customerId; status inherits @default ("paid").
      const first = harness.createAddressApp(fetcher, "/orders/new?customerId=10");
      const firstView = render(first.element);
      const customerInput = await waitFor(() => firstView.getByLabelText("Customer Id") as { value: string });
      const statusSelect = firstView.getByLabelText("Status") as { value: string };
      expect(customerInput.value).toBe("10");
      expect(statusSelect.value).toBe("paid");

      fireEvent.change(firstView.getByLabelText("Order Number"), { target: { value: "ORD-400" } });
      fireEvent.click(firstView.getByText("Create"));
      await waitFor(() => expect(posts).toHaveLength(1));
      expect(posts[0]).toEqual({ orderNumber: "ORD-400", status: "paid", customerId: 10 });
      expect(patches).toBe(0);
      await waitFor(() => expect(first.addr.current()).toBe("/orders/1"));
      cleanup();

      // 2. Address sets both customerId and status: initialValues overrides @default ("paid" -> "cancelled").
      const second = harness.createAddressApp(fetcher, "/orders/new?customerId=25&status=cancelled");
      const secondView = render(second.element);
      const customerInput2 = await waitFor(() => secondView.getByLabelText("Customer Id") as { value: string });
      const statusSelect2 = secondView.getByLabelText("Status") as { value: string };
      expect(customerInput2.value).toBe("25");
      expect(statusSelect2.value).toBe("cancelled");

      fireEvent.change(secondView.getByLabelText("Order Number"), { target: { value: "ORD-500" } });
      fireEvent.click(secondView.getByText("Create"));
      await waitFor(() => expect(posts).toHaveLength(2));
      expect(posts[1]).toEqual({ orderNumber: "ORD-500", status: "cancelled", customerId: 25 });
      expect(patches).toBe(0);
      await waitFor(() => expect(second.addr.current()).toBe("/orders/2"));
    } finally {
      removeScratchDir(dir);
    }
  });

  test.each([
    { label: "without groups", withGroups: false },
    { label: "with groups", withGroups: true },
  ])("address filter combines with the grid's own @filter instead of replacing it ($label)", async ({ withGroups }) => {
    const dir = makeScratchDir("mo-addr-preset-");
    try {
      const baseYaml = withGroups ? SHOP_WITH_PLACES_YAML : SHOP_WITHOUT_GROUPS_YAML;
      const yaml = baseYaml.replace(
        "pageSize: 10\n              filterable: true\n",
        "pageSize: 10\n              filterable: true\n              filter: { status: { ne: cancelled } }\n",
      );
      const root = await loadYaml(yaml);
      await generateStack(dir, root);
      writeFileSync(join(dir, "address-harness.tsx"), LIVE_HARNESS_SOURCE);
      const harness = await import(pathToFileURL(join(dir, "address-harness.tsx")).href);

      const queries: string[] = [];
      const fetcher = async <T,>(path: string): Promise<T> => {
        const [pathname, rawQuery] = path.split("?");
        if (pathname === "/api/orders") {
          queries.push(decodeURIComponent(rawQuery ?? ""));
          return {
            rows: [{ id: 2, orderNumber: "ORD-200", status: "paid", customerId: 10 }],
            total: 1,
          } as T;
        }
        throw Object.assign(new Error(`Unexpected GET ${path}`), { status: 404 });
      };

      // Disjoint fields: grid preset on status + address filter on customerId -> both present.
      const disjoint = harness.createAddressApp(fetcher, "/orders?filter[customerId][eq]=10");
      const disjointView = render(disjoint.element);
      await waitFor(() => expect(disjointView.getByText("ORD-200")).toBeDefined());
      const disjointQs = queries.at(-1) ?? "";
      expect(disjointQs).toContain("filter[status][ne]=cancelled");
      expect(disjointQs).toContain("filter[customerId][eq]=10");
      cleanup();

      // Same field: grid preset on status + address filter on status -> combined via `and`, neither replaced.
      queries.length = 0;
      const sameField = harness.createAddressApp(fetcher, "/orders?filter[status][eq]=paid");
      const sameFieldView = render(sameField.element);
      await waitFor(() => expect(sameFieldView.getByText("ORD-200")).toBeDefined());
      const sameFieldQs = queries.at(-1) ?? "";
      expect(sameFieldQs).toContain("filter[and][0][status][ne]=cancelled");
      expect(sameFieldQs).toContain("filter[and][1][status][eq]=paid");
    } finally {
      removeScratchDir(dir);
    }
  });
});

const COMPOSITE_KEY_YAML = `metadata:
  package: acme::school
  children:
    - system.software:
        name: School
        children:
          - app.client: { name: admin, shell: adminShell }

    - object.entity:
        name: Tag
        children:
          - source.rdb: { table: tags }
          - field.long: { name: id }
          - field.string: { name: label, required: true }
          - identity.primary: { name: pk, fields: id, generation: increment }

    - object.entity:
        name: Enrollment
        children:
          - source.rdb: { table: enrollments }
          - field.long: { name: tenantId }
          - field.long: { name: id }
          - field.string: { name: title, required: true, filterable: true }
          - identity.primary: { name: pk, fields: [tenantId, id] }
          - relationship.association: { name: tags, objectRef: Tag, cardinality: many, through: EnrollmentTag }
          - layout.dataGrid: { name: default, columns: [title] }
          - group: { name: list, views: [title] }

    - object.entity:
        name: EnrollmentTag
        children:
          - source.rdb: { table: enrollment_tags }
          - field.long: { name: id }
          - field.long: { name: tenantId }
          - field.long: { name: enrollmentId }
          - field.long: { name: tagId }
          - identity.primary: { name: pk, fields: id, generation: increment }
          - identity.reference: { name: fkEnrollment, fields: [tenantId, enrollmentId], references: Enrollment }
          - identity.reference: { name: fkTag, fields: tagId, references: Tag }

    - place: { name: adminShell, title: Admin, opens: [Enrollment.list] }
`;

describe("screens-routes — composite-key entity", () => {
  test("generated output compiles and offers no hook for a route a two-column key does not have", async () => {
    const dir = makeScratchDir("mo-composite-");
    try {
      const files = await generateStack(dir, await loadYaml(COMPOSITE_KEY_YAML), { record: true });
      expect(compileDir(dir, files.filter((f) => f.endsWith(".ts") || f.endsWith(".tsx")))).toEqual([]);
      const routesSource = readFileSync(join(dir, "screens.routes.tsx"), "utf8");
      expect(routesSource).not.toContain("useDeleteEnrollment");
      const gridHooks = await import(pathToFileURL(join(dir, "Enrollment.grid.ts")).href);
      expect(Object.keys(gridHooks)).not.toContain("useEnrollmentTagsList");
    } finally {
      removeScratchDir(dir);
    }
  });
});

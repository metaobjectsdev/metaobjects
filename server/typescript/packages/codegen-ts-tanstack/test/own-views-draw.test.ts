// End-to-end behavioural, compile-time, warning, and rendering proof for app-owned views
// and `defineScreens({ draw })` across generated lists, forms and records.
//
// Proves all four points of the build-14 contract:
//   1. An app registers `view.<name>` in its own provider; the loader accepts it under a
//      field, it reaches the generators, and `screensModelFile()` emits it into the typed
//      keys of `draw`. A `draw` key for a view the model does not have fails to compile.
//   2. A surface with no drawing for an app-owned view falls back to the value as text,
//      and the generator warns ONCE by view name (and stays silent once a drawing covers
//      that surface).
//   3. The worked example (`examples/advanced-modeling`: abstract `Tracked` with `id`
//      having views `plain` and `link` plus `createdAt`/`updatedAt`, extended by `Purchase`
//      with app-owned `view.badge`) loads strict, generates, and compiles clean.
//   4. Changing the ONE `badge` drawing updates the rendered output on the generated list,
//      the generated form, and the generated record (Check #1).

import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import ts from "typescript";
import { defineConfig, runGen, type Generator } from "@metaobjectsdev/codegen-ts";
import { entityFile } from "@metaobjectsdev/codegen-ts/generators";
import * as metadataPkg from "@metaobjectsdev/metadata";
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
import { DirectorySource } from "@metaobjectsdev/metadata/core";
import { tanstackGrid } from "../src/index.js";

setDefaultTimeout(60_000);

const REPO = resolve(import.meta.dir, "../../../../..");
const PACKAGES = resolve(import.meta.dir, "..", "..");
const CLIENT = resolve(REPO, "client", "web", "packages");
const ADVANCED_EXAMPLE = resolve(REPO, "examples", "advanced-modeling");

const { formFile, recordFile, screensModelFile } = (await import(
  join(PACKAGES, "codegen-ts-react", "src", "index.ts"),
)) as {
  formFile: (opts?: { filter?: (e: any) => boolean; componentMap?: string; screens?: string | boolean }) => Generator;
  recordFile: (opts?: { filter?: (e: any) => boolean; componentMap?: string; screens?: string }) => Generator;
  screensModelFile: (opts?: { filter?: (e: any) => boolean }) => Generator;
};

// `examples/advanced-modeling` carries no node_modules (it is outside the workspace), so
// load its provider module by transpiling it with `@metaobjectsdev/metadata` bound to the
// workspace copy — mirroring the CLI's own config loader.
function loadExampleViewsProvider(): MetaDataTypeProvider {
  const src = readFileSync(join(ADVANCED_EXAMPLE, "src", "views-provider.ts"), "utf8");
  const js = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports: Record<string, unknown> = {};
  new Function("exports", "require", js)(exports, (spec: string) => {
    if (spec === "@metaobjectsdev/metadata") return metadataPkg;
    throw new Error(`Unexpected import in views-provider.ts: ${spec}`);
  });
  return exports.catalogViewsProvider as MetaDataTypeProvider;
}
const catalogViewsProvider = loadExampleViewsProvider();

const REACT_PKG = join(CLIENT, "react");
const TANSTACK_PKG = join(CLIENT, "tanstack");
const fromReact = createRequire(join(REACT_PKG, "package.json"));
const fromTanstack = createRequire(join(TANSTACK_PKG, "package.json"));
const fromCodegen = createRequire(join(PACKAGES, "codegen-ts", "package.json"));

// Initialize JSDOM before importing testing-library.
await import(join(REACT_PKG, "test/setup.ts"));
const reactRuntime = await import(join(REACT_PKG, "src/index.ts"));
const tanstackRuntime = await import(join(TANSTACK_PKG, "src/index.ts"));
const runtimeWeb = await import(join(CLIENT, "runtime-web", "src", "index.ts"));
const React = fromReact("react");
const { cleanup, fireEvent, render, waitFor } = fromReact("@testing-library/react");

const g = globalThis as Record<string, unknown>;
const win = g.window as Record<string, unknown> | undefined;
for (const name of ["HTMLElement", "Element", "Node", "FileList", "File", "Blob"]) {
  if (g[name] === undefined && win !== undefined) g[name] = win[name];
}

afterEach(() => { cleanup(); });

function scratchDir(prefix: string): string {
  const base = process.env.DEV_SCRATCH && process.env.DEV_SCRATCH !== "" ? process.env.DEV_SCRATCH : tmpdir();
  return mkdtempSync(join(base, prefix));
}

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

async function loadAdvancedModeling() {
  const registry = composeRegistry([...coreProviders, catalogViewsProvider], { validate: true });
  const sources = await new DirectorySource(join(ADVANCED_EXAMPLE, "metaobjects")).expand();
  const { root, errors } = await new MetaDataLoader({
    strict: true,
    registry,
  }).load(sources);
  expect(errors).toEqual([]);
  return root;
}

/** Evaluate generated TS/TSX modules inside `outDir` with real React/TanStack runtimes. */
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
      if (spec.startsWith("drizzle-orm")) return fromCodegen(spec);
      if (spec.startsWith("@tanstack/")) return fromTanstack(spec);
      return fromReact(spec);
    };
    new Function("exports", "require", js)(exports, req);
    return exports;
  };
  return load;
}

describe("worked example (examples/advanced-modeling) — Tracked + app-owned view.badge", () => {
  test("Tracked is abstract with plain & link views on id plus stamps, inherited by Purchase with view.badge", async () => {
    const root = await loadAdvancedModeling();
    const tracked = root.findObject("Tracked");
    expect(tracked).toBeDefined();
    expect(tracked!.isAbstract).toBe(true);
    const trackedId = tracked!.fields().find((f) => f.name === "id")!;
    expect(trackedId.views().map((v) => `${v.name}:${v.subType}`)).toEqual(["plain:text", "link:hotlink"]);
    expect(tracked!.fields().map((f) => f.name)).toEqual(["id", "createdAt", "updatedAt"]);

    const purchase = root.findObject("Purchase")!;
    const inheritedId = purchase.fields().find((f) => f.name === "id")!;
    expect(inheritedId.views().map((v) => `${v.name}:${v.subType}`)).toEqual(["plain:text", "link:hotlink"]);
    expect(purchase.fields().map((f) => f.name)).toContain("createdAt");
    expect(purchase.fields().map((f) => f.name)).toContain("updatedAt");
    const status = purchase.fields().find((f) => f.name === "status")!;
    expect(status.views().map((v) => v.subType)).toEqual(["badge"]);

    // View groups are now declared on Tracked (`stamps`) and Purchase (`list`).
    const trackedStamps = tracked!.children().find((c) => c.type === "group" && c.name === "stamps");
    expect(trackedStamps).toBeDefined();
    expect(trackedStamps!.attr("views")).toEqual(["createdAt", "updatedAt"]);
    const purchaseList = purchase.children().find((c) => c.type === "group" && c.name === "list");
    expect(purchaseList).toBeDefined();
    expect(purchaseList!.attr("views")).toEqual(["id.link", "programId.program", "amountCents", "status", "purchasedAt", "promoNote"]);
  });

  test("generated screens-model, form, columns, record and screens.tsx typecheck clean, and an unknown draw key fails to compile", async () => {
    const dir = scratchDir("own-views-compile-");
    try {
      const genDir = join(dir, "generated");
      mkdirSync(genDir, { recursive: true });
      writeFileSync(join(dir, "db.ts"), "export const db: unknown = undefined;\n");
      const screensSource = readFileSync(join(ADVANCED_EXAMPLE, "src", "screens.tsx"), "utf8");
      writeFileSync(join(dir, "screens.tsx"), screensSource);

      const root = await loadAdvancedModeling();
      const result = await runGen({
        projectRoot: dir,
        config: defineConfig({
          outDir: "generated",
          extStyle: "none",
          dbImport: "../db",
          outputLayout: "flat",
          dialect: "postgres",
          generators: [
            entityFile({ allowlists: false }),
            screensModelFile(),
            formFile({ filter: (e) => e.name === "Purchase", screens: "../screens" }),
            tanstackGrid({ filter: (e) => e.name === "Purchase", screens: "../screens" }),
            recordFile({ filter: (e) => e.name === "Purchase", screens: "../screens" }),
          ],
        }),
        metadata: root,
      });

      // screens.tsx defines `draw: { badge: StatusBadge }`, covering all three surfaces -> zero warnings.
      expect(result.warnings.filter((w) => w.includes("view.badge"))).toEqual([]);

      const okDiagnostics = compile(dir, [
        "screens.tsx",
        "generated/screens-model.ts",
        "generated/Purchase.ts",
        "generated/Purchase.form.tsx",
        "generated/Purchase.columns.tsx",
        "generated/Purchase.record.tsx",
      ]);
      expect(okDiagnostics).toEqual([]);

      // A `draw` key for a view the model does NOT have MUST fail to compile.
      writeFileSync(
        join(dir, "bad-screens.tsx"),
        `import { defineScreens, type EntityFetcher } from "@metaobjectsdev/runtime-web";
import type { ScreensModel } from "./generated/screens-model";
const fetcher: EntityFetcher = async <T,>() => ({} as T);
export const screens = defineScreens<ScreensModel>({
  fetcher,
  draw: {
    badge: (v) => <span>{String(v)}</span>,
    mapPin: (v) => <span>{String(v)}</span>,
  },
});
`,
      );
      const badDiagnostics = compile(dir, ["bad-screens.tsx", "generated/screens-model.ts"]);
      expect(badDiagnostics.length).toBeGreaterThan(0);
      expect(badDiagnostics.join("\n")).toMatch(/mapPin/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("Check #1: changing the ONE badge drawing updates the generated list, form, and record", async () => {
    const dir = scratchDir("own-views-render-");
    try {
      const genDir = join(dir, "generated");
      mkdirSync(genDir, { recursive: true });
      const root = await loadAdvancedModeling();
      await runGen({
        projectRoot: dir,
        config: defineConfig({
          outDir: "generated",
          extStyle: "none",
          dbImport: "../db",
          outputLayout: "flat",
          dialect: "postgres",
          generators: [
            entityFile({ allowlists: false }),
            screensModelFile(),
            formFile({ filter: (e) => e.name === "Purchase", screens: "../screens" }),
            tanstackGrid({ filter: (e) => e.name === "Purchase", screens: "../screens" }),
            recordFile({ filter: (e) => e.name === "Purchase", screens: "../screens" }),
          ],
        }),
        metadata: root,
      });

      const screensModuleV0 = {
        screens: runtimeWeb.defineScreens({
          fetcher: async <T,>() => ({} as T),
          draw: {
            badge: (v: unknown) => React.createElement("span", { "data-badge-version": "v0" }, `FILE-V0:${String(v)}`),
          },
        }),
      };
      const load = makeModuleEvaluator(genDir, screensModuleV0);
      const { PurchaseDefaultDataGrid } = load("Purchase.columns") as {
        PurchaseDefaultDataGrid: any;
      };
      const { PurchaseForm } = load("Purchase.form") as { PurchaseForm: any };
      const { PurchaseRecord } = load("Purchase.record") as { PurchaseRecord: any };
      const { ScreensProvider } = reactRuntime;
      const { defineScreens } = runtimeWeb;

      const sampleRow = {
        id: "11111111-1111-1111-1111-111111111111",
        programId: "22222222-2222-2222-2222-222222222222",
        amountCents: 4900,
        status: "completed" as const,
        purchasedAt: "2026-12-25T10:00:00Z",
        createdAt: "2026-12-25T10:00:00Z",
        updatedAt: "2026-12-25T10:00:00Z",
      };
      const gridState = { sorting: [], pagination: { pageIndex: 0, pageSize: 25 }, columnFilters: [] };
      const noop = () => {};
      const fetcher = async <T,>() => ({} as T);

      const renderAll = (screens?: any) => {
        const tree = React.createElement(
          "div",
          null,
          React.createElement(
            "section",
            { "data-surface": "list" },
            React.createElement(PurchaseDefaultDataGrid, {
              data: [sampleRow],
              rowCount: 1,
              state: gridState,
              onSortingChange: noop,
              onPaginationChange: noop,
              onColumnFiltersChange: noop,
            }),
          ),
          React.createElement(
            "section",
            { "data-surface": "form" },
            React.createElement(PurchaseForm, {
              defaultValues: sampleRow,
              onSubmit: noop,
            }),
          ),
          React.createElement(
            "section",
            { "data-surface": "record" },
            React.createElement(PurchaseRecord, {
              record: sampleRow,
              title: "Purchase #1",
            }),
          ),
        );
        return screens === undefined
          ? tree
          : React.createElement(ScreensProvider, { screens }, tree);
      };

      // Default shared screens module (imported directly without <ScreensProvider>): all three surfaces draw FILE-V0.
      const { container, rerender } = render(renderAll());
      expect(container.querySelector('[data-surface="list"] [data-badge-version="v0"]')?.textContent).toBe("FILE-V0:completed");
      expect(container.querySelector('[data-surface="form"] [data-badge-version="v0"]')?.textContent).toBe("FILE-V0:completed");
      expect(container.querySelector('[data-surface="record"] [data-badge-version="v0"]')?.textContent).toBe("FILE-V0:completed");

      // Drawing v1: one function in defineScreens({ draw: { badge } }) via ScreensProvider
      const screensV1 = defineScreens({
        fetcher,
        draw: {
          badge: (v: unknown) => React.createElement("span", { "data-badge-version": "v1" }, `BADGE-V1:${String(v)}`),
        },
      });
      rerender(renderAll(screensV1));

      expect(container.querySelector('[data-surface="list"] [data-badge-version="v1"]')?.textContent).toBe("BADGE-V1:completed");
      expect(container.querySelector('[data-surface="form"] [data-badge-version="v1"]')?.textContent).toBe("BADGE-V1:completed");
      expect(container.querySelector('[data-surface="record"] [data-badge-version="v1"]')?.textContent).toBe("BADGE-V1:completed");

      // Change the ONE drawing to v2 -> all three surfaces update together.
      const screensV2 = defineScreens({
        fetcher,
        draw: {
          badge: (v: unknown) => React.createElement("strong", { "data-badge-version": "v2" }, `PILL-V2:${String(v)}`),
        },
      });
      rerender(renderAll(screensV2));

      expect(container.querySelector('[data-surface="list"] [data-badge-version="v2"]')?.textContent).toBe("PILL-V2:completed");
      expect(container.querySelector('[data-surface="form"] [data-badge-version="v2"]')?.textContent).toBe("PILL-V2:completed");
      expect(container.querySelector('[data-surface="record"] [data-badge-version="v2"]')?.textContent).toBe("PILL-V2:completed");
      expect(container.querySelector('[data-badge-version="v1"]')).toBeNull();

      // Surface with no drawing for `badge` (only `grid` provided) -> list draws badge, form and record fall back to text.
      const gridOnlyScreens = defineScreens({
        fetcher,
        draw: {
          badge: {
            grid: (v: unknown) => React.createElement("span", { "data-badge-version": "grid-only" }, `GRID:${String(v)}`),
          },
        },
      });
      rerender(renderAll(gridOnlyScreens));
      expect(container.querySelector('[data-surface="list"] [data-badge-version="grid-only"]')?.textContent).toBe("GRID:completed");
      expect(container.querySelector('[data-surface="form"] [data-badge-version="grid-only"]')).toBeNull();
      const formStatusInput = container.querySelector('[data-surface="form"] input[name="status"]') as { value?: string } | null;
      expect(formStatusInput?.value).toBe("completed");
      expect(container.querySelector('[data-surface="record"] [data-badge-version="grid-only"]')).toBeNull();
      expect(container.querySelector('[data-surface="record"] [data-field="status"] dd')?.textContent).toBe("completed");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a generator warns once per app-owned view name when a surface has no drawing", async () => {
    const dir = scratchDir("own-views-warn-");
    try {
      const genDir = join(dir, "generated");
      mkdirSync(genDir, { recursive: true });
      const pinProvider: MetaDataTypeProvider = {
        id: "test-custom-views",
        dependencies: ["metaobjects-core-types"],
        registerTypes(registry) {
          registry.register({
            typeId: new TypeId(TYPE_VIEW, "badge"),
            description: "Badge view",
            factory: (t, n) => new MetaView(t, n),
            childRules: [],
            attributes: [],
          });
          registry.register({
            typeId: new TypeId(TYPE_VIEW, "unusedPin"),
            description: "Unused custom view",
            factory: (t, n) => new MetaView(t, n),
            childRules: [],
            attributes: [],
          });
        },
      };
      const modelJson = JSON.stringify({
        "metadata.root": {
          package: "acme",
          children: [
            {
              "object.entity": {
                name: "Ticket",
                children: [
                  { "source.rdb": { "@table": "tickets" } },
                  { "field.long": { name: "id" } },
                  { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
                  { "field.string": { name: "status", children: [{ "view.badge": {} }] } },
                  { "field.string": { name: "severity", children: [{ "view.badge": {} }] } },
                  { "layout.dataGrid": { name: "default", "@columns": ["status", "severity"] } },
                ],
              },
            },
          ],
        },
      });
      const { root, errors } = await new MetaDataLoader({
        strict: true,
        registry: composeRegistry([...coreProviders, pinProvider], { validate: true }),
      }).load([new InMemoryStringSource(modelJson, { id: "ticket.json" })]);
      expect(errors).toEqual([]);

      // Only `grid` has a drawing in screens.tsx; `form` and `record` do not.
      writeFileSync(
        join(dir, "screens.tsx"),
        `export const screens = defineScreens({
  fetcher,
  draw: {
    badge: { grid: (v: unknown) => String(v) },
  },
});
`,
      );

      const res = await runGen({
        config: defineConfig({
          outDir: genDir,
          extStyle: "none",
          dbImport: "../db",
          outputLayout: "flat",
          dialect: "sqlite",
          generators: [
            entityFile({ allowlists: false }),
            screensModelFile(),
            formFile({ screens: "../screens" }),
            tanstackGrid({ screens: "../screens" }),
            recordFile({ screens: "../screens" }),
          ],
        }),
        metadata: root,
      });

      // Grid is covered -> 0 grid warnings. Form and record are uncovered -> 1 warning EACH (not 2 for 2 fields!).
      expect(res.warnings.filter((w) => w.includes("grid:") && w.includes("view.badge"))).toEqual([]);
      expect(res.warnings.filter((w) => w.includes("form:") && w.includes("view.badge")).length).toBe(1);
      expect(res.warnings.filter((w) => w.includes("record:") && w.includes("view.badge")).length).toBe(1);

      // Provider-registered `unusedPin` is NOT on any field -> must NOT appear in screens-model.ts.
      const screensModel = readFileSync(join(genDir, "screens-model.ts"), "utf8");
      expect(screensModel).toContain('export type AppViewKey = "badge";');
      expect(screensModel).not.toContain("unusedPin");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("form and grid warnings name only the app-owned views those surfaces render", async () => {
    const dir = scratchDir("own-views-rendered-");
    try {
      const provider: MetaDataTypeProvider = {
        id: "test-custom-views",
        dependencies: ["metaobjects-core-types"],
        registerTypes(registry) {
          for (const name of ["idLink", "tokenMask", "severityChip"]) {
            registry.register({
              typeId: new TypeId(TYPE_VIEW, name),
              description: name,
              factory: (t, n) => new MetaView(t, n),
              childRules: [],
              attributes: [],
            });
          }
        },
      };
      const modelJson = JSON.stringify({
        "metadata.root": {
          package: "acme",
          children: [
            {
              "object.entity": {
                name: "Ticket",
                "@discriminator": "kind",
                children: [
                  { "source.rdb": { "@table": "tickets" } },
                  { "field.long": { name: "id", children: [{ "view.idLink": {} }] } },
                  { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
                  { "field.enum": { name: "kind", "@values": ["Bug"] } },
                  { "field.string": { name: "token", "@secret": true, children: [{ "view.tokenMask": {} }] } },
                  { "layout.dataGrid": { name: "default", "@columns": ["kind", "token"] } },
                ],
              },
            },
            {
              "object.entity": {
                name: "Bug",
                extends: "Ticket",
                "@discriminatorValue": "Bug",
                children: [{ "field.string": { name: "severity", children: [{ "view.severityChip": {} }] } }],
              },
            },
          ],
        },
      });
      const { root, errors } = await new MetaDataLoader({
        strict: true,
        registry: composeRegistry([...coreProviders, provider], { validate: true }),
      }).load([new InMemoryStringSource(modelJson, { id: "ticket.json" })]);
      expect(errors).toEqual([]);

      const res = await runGen({
        config: defineConfig({
          outDir: join(dir, "generated"),
          extStyle: "none",
          dbImport: "../db",
          outputLayout: "flat",
          dialect: "sqlite",
          generators: [entityFile({ allowlists: false }), formFile(), tanstackGrid()],
        }),
        metadata: root,
      });

      const warned = (surface: string) =>
        res.warnings.flatMap((w) => new RegExp(`^.*${surface}: app-owned view "view\\.(\\w+)"`).exec(w)?.[1] ?? []);
      expect(warned("form")).toEqual(["severityChip"]);
      expect(warned("grid")).toEqual(["severityChip"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("worked example StatusBadge renders an editable select on PurchaseForm and a span on list and record", async () => {
    const dir = scratchDir("own-views-example-badge-");
    try {
      const genDir = join(dir, "generated");
      mkdirSync(genDir, { recursive: true });
      const root = await loadAdvancedModeling();
      await runGen({
        projectRoot: dir,
        config: defineConfig({
          outDir: "generated",
          extStyle: "none",
          dbImport: "../db",
          outputLayout: "flat",
          dialect: "postgres",
          generators: [
            entityFile({ allowlists: false }),
            screensModelFile(),
            formFile({ filter: (e) => e.name === "Purchase", screens: "../screens" }),
            tanstackGrid({ filter: (e) => e.name === "Purchase", screens: "../screens" }),
            recordFile({ filter: (e) => e.name === "Purchase", screens: "../screens" }),
          ],
        }),
        metadata: root,
      });

      const screensSrc = readFileSync(join(ADVANCED_EXAMPLE, "src", "screens.tsx"), "utf8");
      const screensJs = ts.transpileModule(screensSrc, {
        compilerOptions: {
          module: ts.ModuleKind.CommonJS,
          target: ts.ScriptTarget.ES2022,
          jsx: ts.JsxEmit.ReactJSX,
        },
      }).outputText;
      const screensExports: Record<string, unknown> = {};
      new Function("exports", "require", screensJs)(screensExports, (spec: string) => {
        if (spec === "@metaobjectsdev/runtime-web") return runtimeWeb;
        return fromReact(spec);
      });

      const load = makeModuleEvaluator(genDir, screensExports);
      const { PurchaseDefaultDataGrid } = load("Purchase.columns") as { PurchaseDefaultDataGrid: any };
      const { PurchaseForm } = load("Purchase.form") as { PurchaseForm: any };
      const { PurchaseRecord } = load("Purchase.record") as { PurchaseRecord: any };
      const sampleRow = {
        id: "11111111-1111-1111-1111-111111111111",
        programId: "22222222-2222-2222-2222-222222222222",
        amountCents: 4900,
        status: "completed" as const,
        purchasedAt: "2026-12-25T10:00:00Z",
        createdAt: "2026-12-25T10:00:00Z",
        updatedAt: "2026-12-25T10:00:00Z",
      };
      const gridState = { sorting: [], pagination: { pageIndex: 0, pageSize: 25 }, columnFilters: [] };
      const noop = () => {};

      const { container } = render(
        React.createElement(
          "div",
          null,
          React.createElement(
            "section",
            { "data-surface": "list" },
            React.createElement(PurchaseDefaultDataGrid, {
              data: [sampleRow],
              rowCount: 1,
              state: gridState,
              onSortingChange: noop,
              onPaginationChange: noop,
              onColumnFiltersChange: noop,
            }),
          ),
          React.createElement(
            "section",
            { "data-surface": "form" },
            React.createElement(PurchaseForm, { defaultValues: sampleRow, onSubmit: noop }),
          ),
          React.createElement(
            "section",
            { "data-surface": "record" },
            React.createElement(PurchaseRecord, { record: sampleRow }),
          ),
        ),
      );
      expect(container.querySelector('[data-surface="list"] span[data-badge="completed"]')?.textContent).toBe("completed");
      expect(container.querySelector('[data-surface="record"] span[data-badge="completed"]')?.textContent).toBe("completed");
      const select = container.querySelector('[data-surface="form"] select[data-badge="completed"]') as unknown as { value: string } | null;
      expect(select).not.toBeNull();
      expect(select!.value).toBe("completed");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("value objects and nested/repeated value-object members consult draw across form, grid, and record, and keep sub-forms with accurate warnings when undrawn", async () => {
    const dir = scratchDir("own-views-vo-");
    try {
      const genDir = join(dir, "generated");
      mkdirSync(genDir, { recursive: true });
      writeFileSync(join(dir, "db.ts"), "export const db: unknown = undefined;\n");

      const provider: MetaDataTypeProvider = {
        id: "test-vo-views",
        dependencies: ["metaobjects-core-types"],
        registerTypes(registry) {
          for (const name of ["mapPin", "badge", "routeMap"]) {
            registry.register({
              typeId: new TypeId(TYPE_VIEW, name),
              description: name,
              factory: (t, n) => new MetaView(t, n),
              childRules: [],
              attributes: [],
            });
          }
        },
      };

      const modelJson = JSON.stringify({
        "metadata.root": {
          package: "acme",
          children: [
            {
              "object.value": {
                name: "GeoPoint",
                children: [
                  { "field.double": { name: "lat" } },
                  { "field.double": { name: "lng" } },
                  { "field.string": { name: "tag", children: [{ "view.badge": {} }] } },
                ],
              },
            },
            {
              "object.entity": {
                name: "Store",
                children: [
                  { "source.rdb": { "@table": "stores" } },
                  { "field.long": { name: "id" } },
                  { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
                  { "field.string": { name: "name" } },
                  {
                    "field.object": {
                      name: "location",
                      "@objectRef": "GeoPoint",
                      "@storage": "jsonb",
                      children: [{ "view.mapPin": {} }],
                    },
                  },
                  {
                    "field.object": {
                      name: "headquarters",
                      "@objectRef": "GeoPoint",
                      "@storage": "jsonb",
                    },
                  },
                  {
                    "field.object": {
                      name: "stops",
                      "@objectRef": "GeoPoint",
                      "isArray": true,
                      "@storage": "jsonb",
                      children: [{ "view.routeMap": {} }],
                    },
                  },
                  { "layout.dataGrid": { name: "default", "@columns": ["name", "location"] } },
                ],
              },
            },
          ],
        },
      });

      const { root, errors } = await new MetaDataLoader({
        strict: true,
        registry: composeRegistry([...coreProviders, provider], { validate: true }),
      }).load([new InMemoryStringSource(modelJson, { id: "store.json" })]);
      expect(errors).toEqual([]);

      // First run with NO screens file -> verify warnings describe what each surface really does.
      const warnRes = await runGen({
        projectRoot: dir,
        config: defineConfig({
          outDir: "generated",
          extStyle: "none",
          dbImport: "../db",
          outputLayout: "flat",
          dialect: "postgres",
          generators: [
            entityFile({ allowlists: false }),
            screensModelFile(),
            formFile({ filter: (e) => e.name === "Store" }),
            tanstackGrid({ filter: (e) => e.name === "Store" }),
            recordFile({ filter: (e) => e.name === "Store" }),
          ],
        }),
        metadata: root,
      });

      // Form warns accurately: mapPin & routeMap keep the nested sub-form; badge (nested scalar member) falls back to text.
      const formMapPinWarn = warnRes.warnings.find((w) => w.includes("form:") && w.includes("view.mapPin"));
      const formRouteWarn = warnRes.warnings.find((w) => w.includes("form:") && w.includes("view.routeMap"));
      const formBadgeWarn = warnRes.warnings.find((w) => w.includes("form:") && w.includes("view.badge"));
      expect(formMapPinWarn).toContain("keeping the nested sub-form");
      expect(formRouteWarn).toContain("keeping the nested sub-form");
      expect(formBadgeWarn).toContain("falling back to the value as text");

      // Record warns accurately: mapPin & routeMap render nested record fields; badge falls back to text.
      const recMapPinWarn = warnRes.warnings.find((w) => w.includes("record:") && w.includes("view.mapPin"));
      const recBadgeWarn = warnRes.warnings.find((w) => w.includes("record:") && w.includes("view.badge"));
      expect(recMapPinWarn).toContain("rendering the nested record fields");
      expect(recBadgeWarn).toContain("falling back to the value as text");

      // screens-model.ts includes all three app-owned views (including nested VO member `badge`).
      const screensModel = readFileSync(join(genDir, "screens-model.ts"), "utf8");
      expect(screensModel).toContain('"badge"');
      expect(screensModel).toContain('"mapPin"');
      expect(screensModel).toContain('"routeMap"');

      // Generated files compile cleanly under strict TypeScript.
      const diags = compile(dir, [
        "generated/screens-model.ts",
        "generated/GeoPoint.ts",
        "generated/Store.ts",
        "generated/Store.form.tsx",
        "generated/Store.columns.tsx",
        "generated/Store.record.tsx",
      ]);
      expect(diags).toEqual([]);

      const load = makeModuleEvaluator(genDir);
      const { StoreForm } = load("Store.form") as { StoreForm: any };
      const { storeDefaultColumns, storeDefaultGrid } = load("Store.columns") as {
        storeDefaultColumns: any;
        storeDefaultGrid: any;
      };
      const { StoreRecord } = load("Store.record") as { StoreRecord: any };
      const { ScreensProvider } = reactRuntime;
      const { EntityGrid } = tanstackRuntime;
      const { defineScreens } = runtimeWeb;

      const sampleStore = {
        id: 1,
        name: "Boston HQ",
        location: { lat: 42.36, lng: -71.06, tag: "primary" },
        headquarters: { lat: 40.71, lng: -74.0, tag: "hq" },
        stops: [{ lat: 41.82, lng: -71.41, tag: "stop-1" }],
      };
      const gridState = { sorting: [], pagination: { pageIndex: 0, pageSize: 25 }, columnFilters: [] };
      const noop = () => {};
      const fetcher = async <T,>() => ({} as T);

      const renderScreens = (screens?: any) => {
        const content = React.createElement(
          "div",
          null,
          React.createElement(
            "section",
            { "data-surface": "grid" },
            React.createElement(EntityGrid, {
              columns: storeDefaultColumns,
              grid: storeDefaultGrid,
              data: [sampleStore],
              rowCount: 1,
              state: gridState,
              onSortingChange: noop,
              onPaginationChange: noop,
              onColumnFiltersChange: noop,
            }),
          ),
          React.createElement(
            "section",
            { "data-surface": "form" },
            React.createElement(StoreForm, { defaultValues: sampleStore, onSubmit: noop }),
          ),
          React.createElement(
            "section",
            { "data-surface": "record" },
            React.createElement(StoreRecord, { record: sampleStore }),
          ),
        );
        return screens === undefined ? content : React.createElement(ScreensProvider, { screens }, content);
      };

      // Case 1: With draw.mapPin, draw.badge, and draw.routeMap -> all three surfaces draw VOs & nested VO members!
      const fullScreens = defineScreens({
        fetcher,
        draw: {
          mapPin: (v: { lat: number; lng: number }) =>
            React.createElement("span", { "data-pin": "v1" }, `PIN:${v.lat},${v.lng}`),
          badge: (v: unknown) =>
            React.createElement("span", { "data-nested-badge": String(v) }, `NB:${String(v)}`),
          routeMap: (v: Array<{ lat: number; lng: number }>) =>
            React.createElement("span", { "data-route": "v1" }, `ROUTE:${v.length}`),
        },
      });
      const { container, rerender } = render(renderScreens(fullScreens));
      // `location` (field.object with view.mapPin) drawn on grid, form, and record — no nested inputs on form!
      expect(container.querySelector('[data-surface="grid"] [data-pin="v1"]')?.textContent).toBe("PIN:42.36,-71.06");
      expect(container.querySelector('[data-surface="form"] [data-pin="v1"]')?.textContent).toBe("PIN:42.36,-71.06");
      expect(container.querySelector('[data-surface="form"] input[name="location.lat"]')).toBeNull();
      expect(container.querySelector('[data-surface="record"] [data-pin="v1"]')?.textContent).toBe("PIN:42.36,-71.06");
      // `headquarters.tag` (member inside single nested VO) drawn on form AND record!
      expect(container.querySelector('[data-surface="form"] [data-nested-badge="hq"]')?.textContent).toBe("NB:hq");
      expect(container.querySelector('[data-surface="record"] [data-nested-badge="hq"]')?.textContent).toBe("NB:hq");
      // `stops` (repeated field.object @isArray with view.routeMap) drawn on form AND record!
      expect(container.querySelector('[data-surface="form"] [data-route="v1"]')?.textContent).toBe("ROUTE:1");
      expect(container.querySelector('[data-surface="record"] [data-route="v1"]')?.textContent).toBe("ROUTE:1");

      // Case 2: Without draw.mapPin or draw.routeMap, only draw.badge provided:
      // - `location` keeps its nested sub-form on form, renders nested record fields (with draw.badge on `tag`) on record,
      //   and falls back to JSON text on grid (never crashing React!).
      // - `stops` keeps its useFieldArray repeatable sub-form on form, and `stops.0.tag` STILL uses draw.badge on both form and record!
      const badgeOnlyScreens = defineScreens({
        fetcher,
        draw: {
          text: (v: unknown) => React.createElement("span", { "data-custom-text": "yes" }, `T:${String(v)}`),
          badge: (v: unknown) =>
            React.createElement("span", { "data-nested-badge": String(v) }, `NB:${String(v)}`),
        },
      });
      rerender(renderScreens(badgeOnlyScreens));
      // `draw.text` must NOT hijack `headquarters` (a `field.object` with no explicit view) into a text input.
      expect(container.querySelector('[data-surface="form"] input[name="headquarters.lat"]')).not.toBeNull();
      expect(container.querySelector('[data-surface="form"] input[name="location.lat"]')).not.toBeNull();
      expect(container.querySelector('[data-surface="form"] [data-nested-badge="primary"]')?.textContent).toBe("NB:primary");
      expect(container.querySelector('[data-surface="form"] [data-nested-badge="stop-1"]')?.textContent).toBe("NB:stop-1");
      expect(container.querySelector('[data-surface="record"] [data-nested-badge="primary"]')?.textContent).toBe("NB:primary");
      expect(container.querySelector('[data-surface="record"] [data-nested-badge="stop-1"]')?.textContent).toBe("NB:stop-1");
      expect(container.querySelector('[data-surface="grid"] tbody td:nth-child(2)')?.textContent).toContain('"lat":42.36');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("undrawn app-owned view text fallback on form converts boolean and scalar-array fields cleanly on submit", async () => {
    const dir = scratchDir("own-views-fallback-submit-");
    try {
      const genDir = join(dir, "generated");
      mkdirSync(genDir, { recursive: true });
      writeFileSync(join(dir, "db.ts"), "export const db: unknown = undefined;\n");

      const provider: MetaDataTypeProvider = {
        id: "test-fallback-views",
        dependencies: ["metaobjects-core-types"],
        registerTypes(registry) {
          for (const name of ["toggle", "tagList"]) {
            registry.register({
              typeId: new TypeId(TYPE_VIEW, name),
              description: name,
              factory: (t, n) => new MetaView(t, n),
              childRules: [],
              attributes: [],
            });
          }
        },
      };

      const modelJson = JSON.stringify({
        "metadata.root": {
          package: "acme",
          children: [
            {
              "object.entity": {
                name: "Setting",
                children: [
                  { "source.rdb": { "@table": "settings" } },
                  { "field.long": { name: "id" } },
                  { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
                  { "field.boolean": { name: "enabled", "@required": true, children: [{ "view.toggle": {} }] } },
                  { "field.string": { name: "tags", "isArray": true, "@required": true, children: [{ "view.tagList": {} }] } },
                ],
              },
            },
          ],
        },
      });

      const { root, errors } = await new MetaDataLoader({
        strict: true,
        registry: composeRegistry([...coreProviders, provider], { validate: true }),
      }).load([new InMemoryStringSource(modelJson, { id: "setting.json" })]);
      expect(errors).toEqual([]);

      await runGen({
        projectRoot: dir,
        config: defineConfig({
          outDir: "generated",
          extStyle: "none",
          dbImport: "../db",
          outputLayout: "flat",
          dialect: "postgres",
          generators: [
            entityFile({ allowlists: false }),
            formFile({ filter: (e) => e.name === "Setting" }),
          ],
        }),
        metadata: root,
      });

      const load = makeModuleEvaluator(genDir);
      const { SettingForm } = load("Setting.form") as { SettingForm: any };

      let submitted: Record<string, unknown> | undefined;
      const { container } = render(
        React.createElement(SettingForm, {
          defaultValues: { enabled: true, tags: ["alpha", "beta"] },
          onSubmit: (values: Record<string, unknown>) => { submitted = values; },
        }),
      );

      const enabledInput = container.querySelector('input[name="enabled"]') as unknown as { value: string };
      const tagsInput = container.querySelector('input[name="tags"]') as unknown as { value: string };
      expect(enabledInput.value).toBe("true");
      fireEvent.change(enabledInput, { target: { value: "false" } });
      fireEvent.change(tagsInput, { target: { value: "one, two" } });
      fireEvent.submit(container.querySelector("form")!);

      await waitFor(() => expect(submitted).toBeDefined());
      expect(submitted!.enabled).toBe(false);
      expect(submitted!.tags).toEqual(["one", "two"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("worked example (examples/advanced-modeling): record-valued words on generated list and form compile from the model and render in two languages", async () => {
    const dir = scratchDir("own-views-words-");
    try {
      const genDir = join(dir, "generated");
      mkdirSync(genDir, { recursive: true });
      writeFileSync(join(dir, "db.ts"), "export const db: unknown = undefined;\n");
      const screensSrc = readFileSync(join(ADVANCED_EXAMPLE, "src", "screens.tsx"), "utf8");
      writeFileSync(join(dir, "screens.tsx"), screensSrc);

      const root = await loadAdvancedModeling();
      await runGen({
        projectRoot: dir,
        config: defineConfig({
          outDir: "generated",
          extStyle: "none",
          dbImport: "../db",
          outputLayout: "flat",
          dialect: "postgres",
          generators: [
            entityFile({ allowlists: false }),
            screensModelFile(),
            formFile({ screens: "../screens" }),
            tanstackGrid({ filter: (e) => e.name === "Purchase", screens: "../screens" }),
            recordFile({ filter: (e) => e.name === "Purchase", screens: "../screens" }),
          ],
        }),
        metadata: root,
      });

      // 1. Model-typed words in screens.tsx (enWords + frWords) compile clean.
      expect(compile(dir, ["screens.tsx", "generated/screens-model.ts"])).toEqual([]);

      // 2. A wrong field name on a record-valued word fails to compile.
      writeFileSync(
        join(dir, "bad-word-field.tsx"),
        `import { defineScreens, type EntityFetcher } from "@metaobjectsdev/runtime-web";
import type { ScreensModel } from "./generated/screens-model";
const fetcher: EntityFetcher = async <T,>() => ({} as T);
export const s = defineScreens<ScreensModel>({
  fetcher,
  words: { "Purchase.promoNote.hint": (p) => String(p.nonExistentField) },
});
`,
      );
      const badFieldDiags = compile(dir, ["bad-word-field.tsx", "generated/screens-model.ts"]);
      expect(badFieldDiags.length).toBeGreaterThan(0);
      expect(badFieldDiags.join("\n")).toMatch(/nonExistentField/);

      // 3. Recordless words (empty list, column heading, bulk action) reject functions at compile time.
      writeFileSync(
        join(dir, "bad-recordless.tsx"),
        `import { defineScreens, type EntityFetcher } from "@metaobjectsdev/runtime-web";
import type { ScreensModel } from "./generated/screens-model";
const fetcher: EntityFetcher = async <T,>() => ({} as T);
export const s1 = defineScreens<ScreensModel>({ fetcher, words: { "Purchase.list.empty": () => "Empty" } });
export const s2 = defineScreens<ScreensModel>({ fetcher, words: { "Purchase.amountCents.label": () => "Amount" } });
export const s3 = defineScreens<ScreensModel>({ fetcher, words: { "Purchase.archivePurchases.confirm": () => "Archive?" } });
`,
      );
      const badRecordlessDiags = compile(dir, ["bad-recordless.tsx", "generated/screens-model.ts"]);
      expect(badRecordlessDiags).toHaveLength(3);
      for (const diag of badRecordlessDiags) expect(diag).toMatch(/not assignable to type 'string'/);

      // 4. Live render of generated PurchaseList and PurchaseForm in English and French (zero hand components/hooks).
      const screensJs = ts.transpileModule(screensSrc, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
      }).outputText;
      const screensExports: Record<string, unknown> = {};
      new Function("exports", "require", screensJs)(screensExports, (spec: string) => {
        if (spec === "@metaobjectsdev/runtime-web") return runtimeWeb;
        return fromReact(spec);
      });
      const programId = "11111111-1111-4111-8111-111111111111";
      const sampleRow = {
        id: "p-12",
        programId,
        amountCents: 4900,
        status: "pending" as const,
        purchasedAt: "2026-12-25T10:00:00Z",
        promoNote: "WELCOME",
        createdAt: "2026-12-25T10:00:00Z",
        updatedAt: "2026-12-25T10:00:00Z",
      };
      const fakeFetcher = async <T,>(path: string, init?: RequestInit): Promise<T> => {
        const method = init?.method ?? "GET";
        if (method === "GET" && path.includes("/purchases")) return { rows: [sampleRow], total: 1 } as T;
        if (method === "GET" && path.includes(`/programs/${programId}`)) return { id: programId, title: "Course", summary: "Intro", updatedAt: "v1" } as T;
        if (method === "GET" && path.includes("/programs")) return { rows: [{ id: programId, title: "Course" }], total: 1 } as T;
        if (method === "PATCH") return { ...sampleRow, ...JSON.parse(String(init?.body ?? "{}")) } as T;
        return sampleRow as T;
      };
      const enScreens = { ...(screensExports.screens as Record<string, unknown>), fetcher: fakeFetcher };
      const frScreens = { ...(screensExports.frScreens as Record<string, unknown>), fetcher: fakeFetcher };

      const load = makeModuleEvaluator(genDir, { screens: enScreens });
      const { PurchaseList } = load("Purchase.columns") as { PurchaseList: any };
      const { PurchaseForm } = load("Purchase.form") as { PurchaseForm: any };
      const { ScreensProvider } = reactRuntime;

      const tree = (activeScreens: unknown) =>
        React.createElement(
          ScreensProvider,
          { screens: activeScreens },
          React.createElement(
            "div",
            null,
            React.createElement("section", { "data-surface": "list" }, React.createElement(PurchaseList, { gridState: false })),
            React.createElement(
              "section",
              { "data-surface": "form" },
              React.createElement(PurchaseForm, { defaultValues: sampleRow, joinedValues: { "program.listing": null } }),
            ),
          ),
        );

      const view = render(tree(enScreens));
      await waitFor(() => expect(view.container.querySelector('[data-surface="list"] button')).not.toBeNull());
      // List: column header + row action confirm dialog with values from the row (English).
      expect(view.container.querySelector('[data-surface="list"] thead')?.textContent).toContain("Amount");
      const refundBtnEn = [...view.container.querySelectorAll('[data-surface="list"] button')].find((b) =>
        b.textContent?.includes("Refund Purchase"),
      )!;
      fireEvent.click(refundBtnEn);
      await waitFor(() => expect(view.container.querySelector('[data-surface="list"] dialog')?.textContent).toContain("Refund purchase p-12 (pending)?"));

      // Form: record-valued hint + saved notice (English).
      expect(view.container.querySelector('[data-surface="form"] .metaobjects-field-hint')?.textContent).toBe(
        "Required while status is pending.",
      );
      fireEvent.change(view.container.querySelector('[data-surface="form"] input[name="promoNote"]')!, { target: { value: "SPRING" } });
      fireEvent.submit(view.container.querySelector('[data-surface="form"] form')!);
      await waitFor(() =>
        expect(view.container.querySelector('[data-surface="form"] [data-notice="saved"]')?.textContent).toContain(
          "Saved purchase p-12 (pending).",
        ),
      );

      // Switch to French words table via ScreensProvider (no hand component, hook, or page).
      view.rerender(tree(frScreens));
      expect(view.container.querySelector('[data-surface="list"] thead')?.textContent).toContain("Montant");
      expect(view.container.querySelector('[data-surface="list"] dialog')?.textContent).toContain("Rembourser l'achat p-12 (pending) ?");
      expect(view.container.querySelector('[data-surface="form"] .metaobjects-field-hint')?.textContent).toBe(
        "Obligatoire tant que le statut est pending.",
      );
      expect(view.container.querySelector('[data-surface="form"] [data-notice="saved"]')?.textContent).toContain(
        "Achat p-12 enregistré (pending).",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

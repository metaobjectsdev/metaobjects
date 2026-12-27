// Compile-time type contract tests and a hand-written shared file for `WorkOrder`
// from `examples/dynamic-grid` (`demo::workshop`).
//
// Proves with the real TypeScript compiler (`ts.createProgram`, strict + exactOptionalPropertyTypes):
//   1. A real app's shared file (`screens.ts`) and a hand-written page using `useOpen` compile cleanly.
//   2. A wrong object name, wrong page name, wrong place, undeclared `opens` move, wrong word key,
//      wrong permission, removed key (`menu` / `places`), or missing `fetcher` EACH fails to compile.
//   3. A v0 hand-written component map (the 14 original components, without spreading `defaultComponents`)
//      still compiles unchanged against `UiComponentMap`.

import { describe, test, expect, setDefaultTimeout } from "bun:test";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import ts from "typescript";
import { defineScreens, sessionDraft, type EntityFetcher, type StorageLike } from "../src/index.js";

setDefaultTimeout(60_000);

const CLIENT = resolve(import.meta.dir, "..", "..");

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
    "@metaobjectsdev/tanstack": [join(CLIENT, "tanstack", "src", "index.ts")],
    "react": [join(CLIENT, "react", "node_modules", "@types", "react")],
    "react/*": [join(CLIENT, "react", "node_modules", "@types", "react", "*")],
    "react-hook-form": [join(CLIENT, "react", "node_modules", "react-hook-form")],
    "@hookform/resolvers/*": [join(CLIENT, "react", "node_modules", "@hookform/resolvers", "*")],
    "zod": [join(CLIENT, "react", "node_modules", "zod")],
    "zod/*": [join(CLIENT, "react", "node_modules", "zod", "*")],
    "@tanstack/react-query": [join(CLIENT, "tanstack", "node_modules", "@tanstack/react-query")],
    "@tanstack/react-table": [join(CLIENT, "tanstack", "node_modules", "@tanstack/react-table")],
  },
};

function scratchDir(prefix: string): string {
  const base = process.env.DEV_SCRATCH && process.env.DEV_SCRATCH !== "" ? process.env.DEV_SCRATCH : tmpdir();
  return mkdtempSync(join(base, prefix));
}

function compileFiles(files: Record<string, string>): string[] {
  const dir = scratchDir("mo-ui-shared-compile-");
  try {
    const paths: string[] = [];
    for (const [name, content] of Object.entries(files)) {
      const full = join(dir, name);
      writeFileSync(full, content);
      paths.push(full);
    }
    const program = ts.createProgram(paths, COMPILER_OPTIONS);
    return ts.getPreEmitDiagnostics(program).map((d) => {
      const where =
        d.file !== undefined && d.start !== undefined
          ? `${d.file.fileName.replace(`${dir}/`, "")}:${d.file.getLineAndCharacterOfPosition(d.start).line + 1}`
          : "(global)";
      return `${where} TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`;
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Generated-equivalent types for `WorkOrder` (and `Customer`) from `examples/dynamic-grid`
 * (`demo::workshop`), written by hand here until build 9 emits them.
 */
const WORKSHOP_MODEL_TYPES = `
import type { ComponentType, ReactNode } from "react";
import type {
  ActionWordKey,
  BuiltinDrawKey,
  DerivedPlace,
  DrawRenderer,
  EnumWordKey,
  FieldWordKey,
  GroupWordKey,
  OpensMap,
} from "@metaobjectsdev/runtime-web";
import type { UiComponentMap } from "@metaobjectsdev/react";

export interface WorkOrder {
  id: number;
  title: string;
  status: "open" | "in_progress" | "blocked" | "done";
  priority: "low" | "normal" | "urgent";
  customerId: number;
  technicianId?: number | null;
  estimatedHours?: string | null;
  dueOn?: string | null;
  notes?: string | null;
}

export type WorkshopPlace =
  | "today"
  | "importWorkOrders"
  | DerivedPlace<"WorkOrder" | "Customer">;

export type WorkshopOpens = {
  today: "WorkOrder.list" | "WorkOrder.create" | "importWorkOrders";
  importWorkOrders: "WorkOrder.list";
  "WorkOrder.list": "WorkOrder.view" | "WorkOrder.create";
  "WorkOrder.view": "WorkOrder.update" | "WorkOrder.list" | "Customer.view";
} & OpensMap<WorkshopPlace>;

export type WorkshopPermission =
  | "demo::workshop.WorkOrder.list"
  | "demo::workshop.WorkOrder.get"
  | "demo::workshop.WorkOrder.create"
  | "demo::workshop.WorkOrder.update"
  | "demo::workshop.WorkOrder.delete"
  | "demo::workshop.Customer.list";

export type WorkshopWordKey =
  | GroupWordKey<"WorkOrder", "list" | "view" | "create" | "update">
  | FieldWordKey<"WorkOrder", "title" | "status" | "priority" | "dueOn" | "estimatedHours" | "notes">
  | EnumWordKey<"WorkOrder", "status", "open" | "in_progress" | "blocked" | "done">
  | EnumWordKey<"WorkOrder", "priority", "low" | "normal" | "urgent">
  | ActionWordKey<"WorkOrder", "delete", "stale_write">;

export interface WorkshopScreensModel {
  places: WorkshopPlace;
  permissions: WorkshopPermission;
  words: WorkshopWordKey;
  wordRecords: { WorkOrder: WorkOrder };
  placeValues: {
    "WorkOrder.create": { readonly customerId?: number };
  };
  draw: BuiltinDrawKey | "badge";
  component: ComponentType<any>;
  parts: UiComponentMap;
  render: DrawRenderer<any, ReactNode>;
}
`;

/** Hand-written shared file (`screens.ts`) for `demo::workshop`'s `WorkOrder`. */
const VALID_WORKSHOP_SCREENS = `
import type { ReactElement, ReactNode } from "react";
import {
  addressState,
  createWords,
  defineScreens,
  sessionDraft,
  webOpen,
  type EntityFetcher,
  type PartState,
} from "@metaobjectsdev/runtime-web";
import { createUseOpen, defaultComponents, ScreensProvider, type UiComponentMap } from "@metaobjectsdev/react";
import { defaultDataGrid } from "@metaobjectsdev/tanstack";
import type { WorkshopOpens, WorkshopPlace, WorkshopScreensModel, WorkshopWordKey, WorkOrder } from "./model.js";

const fetcher: EntityFetcher = async <T,>(path: string, init?: RequestInit): Promise<T> => {
  const res = await fetch(path, init);
  return res.json() as Promise<T>;
};

const session = new Set<string>(["demo::workshop.WorkOrder.list", "demo::workshop.WorkOrder.create"]);

export const useOpen = createUseOpen<WorkshopPlace, WorkshopOpens, WorkshopScreensModel["placeValues"]>();

function TodayPage(): ReactElement {
  const open = useOpen("today");
  return (
    <div>
      <a href={open.href("WorkOrder.list")}>Work Orders</a>
      <button type="button" onClick={() => open("WorkOrder.create", undefined, { customerId: 1 })}>New</button>
    </div>
  );
}

function WorkOrdersPage(): ReactElement {
  return <div />;
}

function Badge(value: string): ReactNode {
  return <span className="badge">{value}</span>;
}

const appParts: UiComponentMap = { ...defaultComponents, DataGrid: defaultDataGrid };

export const screens = defineScreens<WorkshopScreensModel>({
  fetcher,
  baseUrl: "/api",
  can: (permission) => session.has(permission),
  open: webOpen<WorkshopPlace, WorkshopScreensModel["placeValues"]>({ record: "page", create: "panel" }),
  pages: {
    today: { path: "/", component: TodayPage },
    "WorkOrder.list": WorkOrdersPage,
    "Customer.list": { path: "/clients" },
  },
  parts: appParts,
  draw: {
    timestamp: (v: string) => new Date(v).toLocaleDateString(),
    badge: { cell: Badge },
  },
  grid: {
    paging: "more",
    pageSizes: [25, 50, 100],
    state: addressState(),
    rowActions: "all",
  },
  form: { draft: sessionDraft(), warnUnsaved: true },
  words: {
    "WorkOrder.delete.confirm": (w) => \`Delete work order "\${w.title}"?\`,
    "WorkOrder.status.in_progress": "In progress",
    "WorkOrder.priority.urgent": "Urgent",
  },
});

export function renderState(state: PartState<WorkOrder>): ReactNode {
  switch (state.status) {
    case "reading": return "Loading...";
    case "ready": return state.data.title;
    case "gone": return "Not found";
    case "refused": return state.reason;
    case "failed": return state.message;
  }
}

export const t = createWords<WorkshopWordKey, { WorkOrder: WorkOrder }>({ words: screens.words });
export const app = <ScreensProvider screens={screens}><TodayPage /></ScreensProvider>;
`;

describe("defineScreens and sessionDraft runtime", () => {
  test("defineScreens returns the passed config unchanged and does nothing else", () => {
    const fetcher: EntityFetcher = async <T,>() => ({} as T);
    const input = { fetcher, baseUrl: "/api" };
    expect(defineScreens(input)).toBe(input);
  });

  test("sessionDraft saves, loads, clears, and ignores corrupt values", () => {
    const raw = new Map<string, string>();
    const storage: StorageLike = {
      getItem: (k) => raw.get(k) ?? null,
      setItem: (k, v) => { raw.set(k, v); },
      removeItem: (k) => { raw.delete(k); },
    };
    const draft = sessionDraft({ storage });
    draft.save("WorkOrder.create", { title: "Oil change" });
    expect(draft.load("WorkOrder.create")).toEqual({ title: "Oil change" });
    draft.clear("WorkOrder.create");
    expect(draft.load("WorkOrder.create")).toBeUndefined();

    raw.set("metaobjects.draft.bad", "not-json");
    expect(draft.load("bad")).toBeUndefined();
  });
});

describe("compile-time type guarantees (Check #1)", () => {
  test("the hand-written shared file for WorkOrder compiles with zero diagnostics", () => {
    const diagnostics = compileFiles({
      "model.ts": WORKSHOP_MODEL_TYPES,
      "screens.tsx": VALID_WORKSHOP_SCREENS,
    });
    expect(diagnostics).toEqual([]);
  });

  test("a wrong object name in pages fails to compile", () => {
    const diagnostics = compileFiles({
      "model.ts": WORKSHOP_MODEL_TYPES,
      "bad.tsx": `
        import { defineScreens, type EntityFetcher } from "@metaobjectsdev/runtime-web";
        import type { WorkshopScreensModel } from "./model.js";
        const fetcher: EntityFetcher = async <T,>() => ({} as T);
        defineScreens<WorkshopScreensModel>({
          fetcher,
          pages: { "NoSuchObject.list": { path: "/nope" } },
        });
      `,
    });
    expect(diagnostics.length).toBeGreaterThan(0);
    expect(diagnostics.join("\n")).toMatch(/NoSuchObject\.list/);
  });

  test("a wrong written page name in pages fails to compile", () => {
    const diagnostics = compileFiles({
      "model.ts": WORKSHOP_MODEL_TYPES,
      "bad.tsx": `
        import { defineScreens, type EntityFetcher } from "@metaobjectsdev/runtime-web";
        import type { WorkshopScreensModel } from "./model.js";
        const fetcher: EntityFetcher = async <T,>() => ({} as T);
        defineScreens<WorkshopScreensModel>({
          fetcher,
          pages: { tomorrow: { path: "/tomorrow" } },
        });
      `,
    });
    expect(diagnostics.length).toBeGreaterThan(0);
    expect(diagnostics.join("\n")).toMatch(/tomorrow/);
  });

  test("a wrong word key in words or lookup fails to compile", () => {
    const inConfig = compileFiles({
      "model.ts": WORKSHOP_MODEL_TYPES,
      "bad.tsx": `
        import { defineScreens, type EntityFetcher } from "@metaobjectsdev/runtime-web";
        import type { WorkshopScreensModel } from "./model.js";
        const fetcher: EntityFetcher = async <T,>() => ({} as T);
        defineScreens<WorkshopScreensModel>({
          fetcher,
          words: { "WorkOrder.noSuchField.label": "Oops" },
        });
      `,
    });
    expect(inConfig.length).toBeGreaterThan(0);
    expect(inConfig.join("\n")).toMatch(/WorkOrder\.noSuchField\.label/);

    const inLookup = compileFiles({
      "model.ts": WORKSHOP_MODEL_TYPES,
      "bad.ts": `
        import { createWords } from "@metaobjectsdev/runtime-web";
        import type { WorkshopWordKey, WorkOrder } from "./model.js";
        const t = createWords<WorkshopWordKey, { WorkOrder: WorkOrder }>();
        t("WorkOrder.bogus.label");
      `,
    });
    expect(inLookup.length).toBeGreaterThan(0);
    expect(inLookup.join("\n")).toMatch(/WorkOrder\.bogus\.label/);
  });

  test("record-valued words check field names against the model; recordless words reject functions", () => {
    const valid = compileFiles({
      "model.ts": WORKSHOP_MODEL_TYPES,
      "ok.ts": `
        import { defineScreens, type EntityFetcher, type WordsTable } from "@metaobjectsdev/runtime-web";
        import type { WorkshopScreensModel, WorkshopWordKey, WorkOrder } from "./model.js";
        const fetcher: EntityFetcher = async <T,>() => ({} as T);
        const en: WordsTable<WorkshopWordKey, { WorkOrder: WorkOrder }> = {
          "WorkOrder.delete.confirm": (w) => \`Delete \${w.title}?\`,
          "WorkOrder.title.hint": (w) => \`Status: \${w.status}\`,
          "WorkOrder.list.empty": "No work orders.",
          "WorkOrder.title.label": "Title",
        };
        const fr: WordsTable<WorkshopWordKey, { WorkOrder: WorkOrder }> = {
          "WorkOrder.delete.confirm": (w) => \`Supprimer \${w.title} ?\`,
          "WorkOrder.title.hint": (w) => \`Statut : \${w.status}\`,
          "WorkOrder.list.empty": "Aucun ordre.",
          "WorkOrder.title.label": "Titre",
        };
        export const s = defineScreens<WorkshopScreensModel>({ fetcher, words: en });
        export const sFr = defineScreens<WorkshopScreensModel>({ fetcher, words: fr });
      `,
    });
    expect(valid).toEqual([]);

    const badField = compileFiles({
      "model.ts": WORKSHOP_MODEL_TYPES,
      "bad.ts": `
        import { defineScreens, type EntityFetcher } from "@metaobjectsdev/runtime-web";
        import type { WorkshopScreensModel } from "./model.js";
        const fetcher: EntityFetcher = async <T,>() => ({} as T);
        defineScreens<WorkshopScreensModel>({
          fetcher,
          words: { "WorkOrder.title.hint": (w) => w.noSuchField },
        });
      `,
    });
    expect(badField.length).toBeGreaterThan(0);
    expect(badField.join("\n")).toMatch(/noSuchField/);

    const emptyFn = compileFiles({
      "model.ts": WORKSHOP_MODEL_TYPES,
      "bad.ts": `
        import { defineScreens, type EntityFetcher } from "@metaobjectsdev/runtime-web";
        import type { WorkshopScreensModel } from "./model.js";
        const fetcher: EntityFetcher = async <T,>() => ({} as T);
        defineScreens<WorkshopScreensModel>({
          fetcher,
          words: { "WorkOrder.list.empty": () => "Empty" },
        });
      `,
    });
    expect(emptyFn.length).toBeGreaterThan(0);
    expect(emptyFn.join("\n")).toMatch(/not assignable to type 'string'/);

    const headingFn = compileFiles({
      "model.ts": WORKSHOP_MODEL_TYPES,
      "bad.ts": `
        import { defineScreens, type EntityFetcher } from "@metaobjectsdev/runtime-web";
        import type { WorkshopScreensModel } from "./model.js";
        const fetcher: EntityFetcher = async <T,>() => ({} as T);
        defineScreens<WorkshopScreensModel>({
          fetcher,
          words: { "WorkOrder.title.label": () => "Title" },
        });
      `,
    });
    expect(headingFn.length).toBeGreaterThan(0);
    expect(headingFn.join("\n")).toMatch(/not assignable to type 'string'/);
  });

  test("a wrong permission comparison in can fails to compile", () => {
    const diagnostics = compileFiles({
      "model.ts": WORKSHOP_MODEL_TYPES,
      "bad.ts": `
        import { defineScreens, type EntityFetcher } from "@metaobjectsdev/runtime-web";
        import type { WorkshopScreensModel } from "./model.js";
        const fetcher: EntityFetcher = async <T,>() => ({} as T);
        defineScreens<WorkshopScreensModel>({
          fetcher,
          can: (p) => p === "demo::workshop.Invoice.delete",
        });
      `,
    });
    expect(diagnostics.length).toBeGreaterThan(0);
    expect(diagnostics.join("\n")).toMatch(/Invoice\.delete/);
  });

  test("a wrong place in open() or an undeclared move in useOpen() fails to compile", () => {
    const wrongPlace = compileFiles({
      "model.ts": WORKSHOP_MODEL_TYPES,
      "bad.ts": `
        import { webOpen } from "@metaobjectsdev/runtime-web";
        import type { WorkshopPlace } from "./model.js";
        const open = webOpen<WorkshopPlace>();
        open("Invoice.list");
      `,
    });
    expect(wrongPlace.length).toBeGreaterThan(0);
    expect(wrongPlace.join("\n")).toMatch(/Invoice\.list/);

    const undeclaredMove = compileFiles({
      "model.ts": WORKSHOP_MODEL_TYPES,
      "bad.tsx": `
        import { createUseOpen } from "@metaobjectsdev/react";
        import type { WorkshopOpens, WorkshopPlace } from "./model.js";
        const useOpen = createUseOpen<WorkshopPlace, WorkshopOpens>();
        export function BadPage() {
          const open = useOpen("today");
          // WorkOrder.update is a valid place, but today is NOT declared to open it.
          open("WorkOrder.update", 1);
          return null;
        }
      `,
    });
    expect(undeclaredMove.length).toBeGreaterThan(0);
    expect(undeclaredMove.join("\n")).toMatch(/WorkOrder\.update/);
  });

  test("removed menu and places keys and missing fetcher fail to compile", () => {
    const withMenu = compileFiles({
      "model.ts": WORKSHOP_MODEL_TYPES,
      "bad.ts": `
        import { defineScreens, type EntityFetcher } from "@metaobjectsdev/runtime-web";
        import type { WorkshopScreensModel } from "./model.js";
        const fetcher: EntityFetcher = async <T,>() => ({} as T);
        defineScreens<WorkshopScreensModel>({ fetcher, menu: [] });
      `,
    });
    expect(withMenu.length).toBeGreaterThan(0);
    expect(withMenu.join("\n")).toMatch(/menu/);

    const withPlaces = compileFiles({
      "model.ts": WORKSHOP_MODEL_TYPES,
      "bad.ts": `
        import { defineScreens, type EntityFetcher } from "@metaobjectsdev/runtime-web";
        import type { WorkshopScreensModel } from "./model.js";
        const fetcher: EntityFetcher = async <T,>() => ({} as T);
        defineScreens<WorkshopScreensModel>({ fetcher, places: {} });
      `,
    });
    expect(withPlaces.length).toBeGreaterThan(0);
    expect(withPlaces.join("\n")).toMatch(/places/);

    const missingFetcher = compileFiles({
      "model.ts": WORKSHOP_MODEL_TYPES,
      "bad.ts": `
        import { defineScreens } from "@metaobjectsdev/runtime-web";
        import type { WorkshopScreensModel } from "./model.js";
        defineScreens<WorkshopScreensModel>({ baseUrl: "/api" });
      `,
    });
    expect(missingFetcher.length).toBeGreaterThan(0);
    expect(missingFetcher.join("\n")).toMatch(/fetcher/);
  });

  test("backward compatibility: a hand-written v0 component map (14 components only) still compiles", () => {
    const diagnostics = compileFiles({
      "v0-map.tsx": `
        import type { ReactElement } from "react";
        import type { UiComponentMap, ReactUiCatalogProps } from "@metaobjectsdev/react";

        const stub = <K extends keyof ReactUiCatalogProps>() =>
          (_props: ReactUiCatalogProps[K]): ReactElement => <div />;

        export const v0Components: UiComponentMap = {
          Form: stub<"Form">(),
          FormActions: stub<"FormActions">(),
          Field: stub<"Field">(),
          FormSection: stub<"FormSection">(),
          FieldArray: stub<"FieldArray">(),
          TextInput: stub<"TextInput">(),
          TextArea: stub<"TextArea">(),
          Select: stub<"Select">(),
          Checkbox: stub<"Checkbox">(),
          RadioGroup: stub<"RadioGroup">(),
          Button: stub<"Button">(),
          DataGrid: stub<"DataGrid">(),
          Page: stub<"Page">(),
          Panel: stub<"Panel">(),
        };
      `,
    });
    expect(diagnostics).toEqual([]);
  });
});

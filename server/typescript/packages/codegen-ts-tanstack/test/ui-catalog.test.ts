// UI catalog v0 + component map: golden output with and without a map, and a full
// typecheck of the generated client tier against the real runtime packages.
//
// What is under test:
//   - With NO map, `formFile()` and `tanstackGrid()` emit the plain markup (the golden;
//     unchanged from before the catalog except for the exceptions listed in
//     docs/features/ui-catalog.md), and `recordAdmin()` falls back to the
//     default map assembled from `@metaobjectsdev/react` + `@metaobjectsdev/tanstack`.
//   - With a map, every piece of form markup and the grid component are asked of it.
//   - BOTH trees compile under the strict `tsc --init` profile against the runtime
//     packages' SOURCE, with the map module an app would write — including a hand-written
//     function component, to prove the catalog contract is implementable as typed.
//
// The compile is a real program, not an import/export reconciliation: the defect class
// here is a prop the catalog types differently from what the generator passes, which only
// a checker sees.
import { describe, test, expect, setDefaultTimeout } from "bun:test";
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, writeFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import ts from "typescript";
import { runGen, defineConfig, type Generator } from "@metaobjectsdev/codegen-ts";
import { entityFile } from "@metaobjectsdev/codegen-ts/generators";
import { MetaDataLoader, type MetaRoot } from "@metaobjectsdev/metadata";
import { FileSource } from "@metaobjectsdev/metadata/core";
import { InMemoryStringSource } from "@metaobjectsdev/metadata";
import { tanstackQuery, tanstackGrid, tanstackGridHook, recordAdmin, hasRecordAdminScreen } from "../src/index.js";

setDefaultTimeout(60_000);

const PACKAGES = resolve(import.meta.dir, "..", "..");
const CLIENT = resolve(PACKAGES, "..", "..", "..", "client", "web", "packages");
const MAP = "./ui/component-map";

// The form generator lives in the sibling React codegen package, which this package does not
// depend on; the screen composes its output. Loaded by a computed path so this package's
// typecheck stays inside its own rootDir.
const { formFile } = (await import(join(PACKAGES, "codegen-ts-react", "src", "index.ts"))) as {
  formFile: (opts?: { componentMap?: string }) => Generator;
};

/** `$DEV_SCRATCH` (RAM-backed) when set, else the OS temp directory. */
function scratchDir(prefix: string): string {
  const root = process.env.DEV_SCRATCH !== undefined && process.env.DEV_SCRATCH !== "" ? process.env.DEV_SCRATCH : tmpdir();
  return mkdtempSync(join(root, prefix));
}

async function loadFixture(): Promise<MetaRoot> {
  const { root, errors } = await new MetaDataLoader().load([new FileSource(join(import.meta.dir, "fixtures", "ui-catalog-entity.json"))]);
  expect(errors).toEqual([]);
  return root;
}

function generators(componentMap: string | undefined): Generator[] {
  const opts = componentMap === undefined ? {} : { componentMap };
  return [
    entityFile({ allowlists: false }),
    formFile(opts),
    tanstackQuery(),
    tanstackGrid(opts),
    tanstackGridHook(),
    recordAdmin(opts),
  ];
}

/** Generate into `dir` and return every emitted file, path relative to `dir`. */
async function generate(dir: string, componentMap: string | undefined, outputLayout: "flat" | "package" = "flat"): Promise<Record<string, string>> {
  await runGen({
    config: defineConfig({
      outDir: dir, extStyle: "none", dbImport: "./db", outputLayout, dialect: "postgres",
      generators: generators(componentMap),
    }),
    metadata: await loadFixture(),
  });
  const out: Record<string, string> = {};
  const walk = (sub: string): void => {
    for (const name of readdirSync(join(dir, sub))) {
      const rel = sub === "" ? name : `${sub}/${name}`;
      if (name.startsWith(".")) continue;
      if (statSync(join(dir, rel)).isDirectory()) walk(rel);
      else out[rel] = readFileSync(join(dir, rel), "utf8");
    }
  };
  walk("");
  return out;
}

/** The module an app writes once: its component map. One entry is hand-written, as an app's would be. */
const COMPONENT_MAP_MODULE = `import type { ReactElement } from "react";
import { defaultComponents, type UiComponentMap, type ReactUiCatalogProps } from "@metaobjectsdev/react";
import { defaultDataGrid } from "@metaobjectsdev/tanstack";

function TextInput(props: ReactUiCatalogProps["TextInput"]): ReactElement {
  return <input className="app-input" {...props} />;
}

export const components: UiComponentMap = { ...defaultComponents, DataGrid: defaultDataGrid, TextInput };
`;

/** The consumer-owned db module the entity file's dbImport names; the model tier never reads it at type level beyond this. */
const DB_MODULE = "export const db: unknown = undefined;\n";

const COMPILER_OPTIONS: ts.CompilerOptions = {
  // The `tsc --init` strictness the codegen-compile gate holds generated code to.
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
  // The runtime packages are compiled from SOURCE (their dist may be stale in a checkout),
  // and the third-party modules from the client packages' own installs.
  paths: {
    "@metaobjectsdev/runtime-web": [join(CLIENT, "runtime-web", "src", "index.ts")],
    "@metaobjectsdev/react": [join(CLIENT, "react", "src", "index.ts")],
    "@metaobjectsdev/react/*": [join(CLIENT, "react", "src", "*")],
    "@metaobjectsdev/tanstack": [join(CLIENT, "tanstack", "src", "index.ts")],
    "react": [join(CLIENT, "react", "node_modules", "@types", "react")],
    "react/*": [join(CLIENT, "react", "node_modules", "@types", "react", "*")],
    "react-hook-form": [join(CLIENT, "react", "node_modules", "react-hook-form")],
    "@hookform/resolvers/*": [join(CLIENT, "react", "node_modules", "@hookform", "resolvers", "*")],
    "zod": [join(CLIENT, "react", "node_modules", "zod")],
    "zod/*": [join(CLIENT, "react", "node_modules", "zod", "*")],
    "@tanstack/react-query": [join(CLIENT, "tanstack", "node_modules", "@tanstack", "react-query")],
    "@tanstack/react-table": [join(CLIENT, "tanstack", "node_modules", "@tanstack", "react-table")],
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

// Plan's key is assigned by the caller (no @generation, no @default): its form must take it.
const UI_FILES = ["Subscriber.form.tsx", "Subscriber.columns.tsx", "Subscriber.admin.tsx", "Plan.form.tsx", "Plan.admin.tsx"] as const;

describe("UI catalog v0 — component map", () => {
  for (const [label, map] of [["no map", undefined], ["with a map", MAP]] as const) {
    test(`golden: ${label}`, async () => {
      const dir = scratchDir("ui-catalog-golden-");
      try {
        const out = await generate(dir, map);
        for (const f of UI_FILES) expect(`${f}:\n${out[f]}`).toMatchSnapshot();
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    test(`compile: ${label} — the generated client tier typechecks against the runtime packages`, async () => {
      const dir = scratchDir("ui-catalog-compile-");
      try {
        const out = await generate(dir, map);
        writeFileSync(join(dir, "db.ts"), DB_MODULE);
        if (map !== undefined) {
          mkdirSync(join(dir, "ui"));
          writeFileSync(join(dir, "ui", "component-map.tsx"), COMPONENT_MAP_MODULE);
        }
        const sources = Object.keys(out).filter((f) => /\.tsx?$/.test(f));
        // The tree the test claims to compile is really there.
        for (const f of UI_FILES) expect(sources).toContain(f);
        expect(compile(dir, sources)).toEqual([]);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }

  test("no map: the form and the grid are the plain markup, with no catalog import", async () => {
    const dir = scratchDir("ui-catalog-plain-");
    try {
      const out = await generate(dir, undefined);
      const form = out["Subscriber.form.tsx"]!;
      const columns = out["Subscriber.columns.tsx"]!;
      expect(form).not.toContain("components");
      expect(form).toContain("<form");
      expect(columns).not.toContain("DataGrid");
      // The screen still renders: through the default map.
      const admin = out["Subscriber.admin.tsx"]!;
      expect(admin).toContain('import { defaultComponents } from "@metaobjectsdev/react";');
      expect(admin).toContain('import { defaultDataGrid } from "@metaobjectsdev/tanstack";');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("with a map: no raw form markup is left", async () => {
    const dir = scratchDir("ui-catalog-mapped-");
    try {
      const out = await generate(dir, MAP);
      const form = out["Subscriber.form.tsx"]!;
      expect(form).toContain(`import { components as ui } from "${MAP}";`);
      for (const tag of ["<form", "<input", "<select", "<textarea", "<fieldset", "<label", "<button", "<div"]) {
        expect(form).not.toContain(tag);
      }
      expect(out["Subscriber.columns.tsx"]).toContain("export function SubscriberDefaultDataGrid(");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a screen is derived only where a form AND a grid exist", async () => {
    const dir = scratchDir("ui-catalog-gate-");
    try {
      const out = await generate(dir, undefined);
      // AuditEntry has a form but no layout.dataGrid: no screen. Value objects: nothing.
      expect(out["AuditEntry.form.tsx"]).toBeDefined();
      expect(out["AuditEntry.admin.tsx"]).toBeUndefined();
      expect(out["Address.admin.tsx"]).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("only an entity with a declared single-field key gets a screen", async () => {
    const { root, errors } = await new MetaDataLoader().load([new InMemoryStringSource(JSON.stringify({
      "metadata.root": { package: "acme", children: [
        { "object.entity": { name: "Note", children: [
          { "source.rdb": { "@table": "notes" } },
          { "field.string": { name: "code" } },
          { "field.string": { name: "message" } },
          { "layout.dataGrid": { name: "default", "@columns": ["code", "message"] } },
        ] } },
        { "object.entity": { name: "Memo", children: [
          { "source.rdb": { "@table": "memos" } },
          { "field.long": { name: "id" } },
          { "field.string": { name: "message" } },
          { "layout.dataGrid": { name: "default", "@columns": ["message"] } },
        ] } },
        { "object.entity": { name: "Memo2", children: [
          { "source.rdb": { "@table": "memos2" } },
          { "field.long": { name: "id" } },
          { "identity.primary": { name: "pk", "@fields": "id", "@generation": "increment" } },
          { "field.string": { name: "message" } },
          { "layout.dataGrid": { name: "default", "@columns": ["message"] } },
        ] } },
      ] },
    }))]);
    expect(errors).toEqual([]);
    // The screen addresses a row by its declared key. Note has none; Memo has an `id` field
    // but declares no key, so its row type does not type `id` as one; Memo2 declares it.
    expect(hasRecordAdminScreen(root.findObject("Note")!)).toBe(false);
    expect(hasRecordAdminScreen(root.findObject("Memo")!)).toBe(false);
    expect(hasRecordAdminScreen(root.findObject("Memo2")!)).toBe(true);
  });

  test("a relative map is resolved from the output root at each file's depth", async () => {
    const dir = scratchDir("ui-catalog-package-");
    try {
      const out = await generate(dir, MAP, "package");
      expect(out["acme/Subscriber.form.tsx"]).toContain('import { components as ui } from "../ui/component-map";');
      expect(out["acme/Subscriber.admin.tsx"]).toContain('import { components as ui } from "../ui/component-map";');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

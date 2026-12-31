// Compiles and runs what the generators write, against the browser packages' sources.

import { afterEach } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import ts from "typescript";
import type { Generator } from "@metaobjectsdev/codegen-ts";
import * as jsonNames from "@metaobjectsdev/metadata/json-names";

const REPO = resolve(import.meta.dir, "../../../../../..");
const PACKAGES = resolve(import.meta.dir, "../../..");
const CLIENT = resolve(REPO, "client", "web", "packages");

export const { recordFile, formFile } = (await import(join(PACKAGES, "codegen-ts-react", "src", "index.ts"))) as {
  recordFile: (opts?: { filter?: (e: any) => boolean; componentMap?: string; screens?: string }) => Generator;
  formFile: (opts?: { filter?: (e: any) => boolean; componentMap?: string; screens?: string }) => Generator;
};

const REACT_PKG = join(CLIENT, "react");
const TANSTACK_PKG = join(CLIENT, "tanstack");
const fromReact = createRequire(join(REACT_PKG, "package.json"));
const fromTanstack = createRequire(join(TANSTACK_PKG, "package.json"));
const fromCodegen = createRequire(join(PACKAGES, "codegen-ts", "package.json"));

await import(join(REACT_PKG, "test/setup.ts"));
export const reactRuntime = await import(join(REACT_PKG, "src/index.ts"));
export const tanstackRuntime = await import(join(TANSTACK_PKG, "src/index.ts"));
export const runtimeWeb = await import(join(CLIENT, "runtime-web", "src", "index.ts"));
export const React = fromReact("react");
export const { act, cleanup, fireEvent, render, waitFor } = fromReact("@testing-library/react");
export const { QueryClient, QueryClientProvider } = fromTanstack("@tanstack/react-query");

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

/** A scratch directory the caller removes: one that several tests read. */
export function keptDir(prefix: string): string {
  const base = process.env.DEV_SCRATCH && process.env.DEV_SCRATCH !== "" ? process.env.DEV_SCRATCH : tmpdir();
  return mkdtempSync(join(base, prefix));
}

export function scratchDir(prefix: string): string {
  const dir = keptDir(prefix);
  dirs.push(dir);
  return dir;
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
    "@metaobjectsdev/metadata": [join(PACKAGES, "metadata", "dist", "index.d.ts")],
    "@metaobjectsdev/metadata/json-names": [join(PACKAGES, "metadata", "dist", "json-names.d.ts")],
    "@metaobjectsdev/render": [join(PACKAGES, "render", "dist", "index.d.ts")],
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

export function compile(dir: string, files: string[]): string[] {
  const program = ts.createProgram(files.map((f) => join(dir, f)), COMPILER_OPTIONS);
  return ts.getPreEmitDiagnostics(program).map((d) => {
    const where =
      d.file !== undefined && d.start !== undefined
        ? `${d.file.fileName.replace(`${dir}/`, "")}:${d.file.getLineAndCharacterOfPosition(d.start).line + 1}`
        : "(global)";
    return `${where} TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`;
  });
}

export function makeModuleEvaluator(outDir: string) {
  const cache = new Map<string, Record<string, unknown>>();
  const load = (name: string): Record<string, unknown> => {
    const hit = cache.get(name);
    if (hit !== undefined) return hit;
    const exports: Record<string, unknown> = {};
    cache.set(name, exports);
    const read = (ext: string): string | undefined => {
      try {
        return readFileSync(join(outDir, name + ext), "utf8");
      } catch {
        return undefined;
      }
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
      if (spec === "../db") return { db: undefined };
      if (spec.startsWith(".")) return load(basename(spec).replace(/\.[jt]sx?$/, ""));
      if (spec === "@metaobjectsdev/runtime-web") return runtimeWeb;
      if (spec === "@metaobjectsdev/metadata/json-names") return jsonNames;
      if (spec === "@metaobjectsdev/react") return reactRuntime;
      if (spec === "@metaobjectsdev/tanstack") return tanstackRuntime;
      if (spec === "zod") return fromCodegen("zod");
      if (spec.startsWith("drizzle-orm")) return fromCodegen(spec);
      if (spec === "@tanstack/react-query") return fromTanstack("@tanstack/react-query");
      if (spec === "@tanstack/react-table") return fromTanstack("@tanstack/react-table");
      return fromReact(spec);
    };
    const fn = new Function("require", "exports", "module", js);
    fn(req, exports, { exports });
    return exports;
  };
  return load;
}

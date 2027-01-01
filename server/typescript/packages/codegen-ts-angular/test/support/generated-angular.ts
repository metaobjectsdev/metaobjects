// Generates the Angular files of a model, compiles them, and mounts them in a DOM. Angular and jsdom
// belong to the browser packages, so both are taken from there.

import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { defineConfig, runGen } from "@metaobjectsdev/codegen-ts";
import { entityFile } from "@metaobjectsdev/codegen-ts/generators";
import type { MetaRoot } from "@metaobjectsdev/metadata";
import ts from "typescript";
import { angularFormFile, angularGridFile, angularRecordFile, angularServiceFile, barrel, type AngularFormOpts } from "../../src/index.js";

const REPO = resolve(import.meta.dir, "../../../../../..");
const CODEGEN_TS = join(REPO, "server/typescript/packages/codegen-ts");
/** What an entity module imports, which a generated service takes its path from. */
const ENTITY_IMPORTS = ["drizzle-orm", "drizzle-orm/pg-core", "zod"];

export interface AngularScreenOpts {
  readonly forms?: boolean;
  readonly grids?: boolean;
  readonly records?: boolean;
  readonly form?: AngularFormOpts;
}

/** Every Angular generator over `root`, file by file. */
export async function generateAngular(root: MetaRoot, opts: AngularScreenOpts = {}): Promise<{ files: ReadonlyMap<string, string>; warnings: readonly string[] }> {
  const out = new Map<string, string>();
  const dir = mkdtempSync(join(tmpdir(), "ng-screens-"));
  const warnings: string[] = [];
  try {
    const res = await runGen({
      config: defineConfig({
        outDir: dir, extStyle: "none", dbImport: "../db", outputLayout: "flat", dialect: "postgres",
        generators: [
          entityFile(),
          angularServiceFile(),
          ...(opts.forms === false ? [] : [angularFormFile(opts.form)]),
          ...(opts.records === false ? [] : [angularRecordFile()]),
          ...(opts.grids === false ? [] : [angularGridFile()]),
          barrel(opts.form?.inputs === undefined ? undefined : { inputs: opts.form.inputs }),
        ],
      }),
      metadata: root,
    });
    warnings.push(...(res.warnings ?? []));
    for (const f of res.files) out.set(relative(dir, f.path), readFileSync(f.path, "utf-8"));
    return { files: out, warnings };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** A compile takes seconds, and more on a busy machine. */
export const COMPILE_TIMEOUT_MS = 60_000;

/** What the TypeScript compiler finds wrong in sets of generated files, each set in its own folder of one program. */
export function typeProblems(...sets: ReadonlyMap<string, string>[]): string[] {
  const dir = mkdtempSync(join(tmpdir(), "ng-tsc-"));
  try {
    const entryFiles: string[] = [];
    for (const [i, files] of sets.entries()) {
      for (const [rel, content] of files) {
        const abs = join(dir, `set${i}`, rel);
        mkdirSync(dirname(abs), { recursive: true });
        writeFileSync(abs, content, "utf-8");
        if (rel.endsWith(".ts")) entryFiles.push(abs);
      }
    }
    const angularPkg = join(REPO, "client/web/packages/angular");
    const runtimeWebPkg = join(REPO, "client/web/packages/runtime-web");
    const runtimeTsPkg = join(REPO, "server/typescript/packages/runtime-ts");
    const codegenNm = join(CODEGEN_TS, "node_modules");
    const angularNm = join(angularPkg, "node_modules");
    const options: ts.CompilerOptions = {
      target: ts.ScriptTarget.ES2023,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      lib: ["lib.es2023.d.ts", "lib.dom.d.ts"],
      strict: true,
      noEmit: true,
      skipLibCheck: true,
      experimentalDecorators: true,
      baseUrl: dir,
      paths: {
        "@metaobjectsdev/angular": [join(angularPkg, "src/index.ts")],
        "@metaobjectsdev/runtime-web": [join(runtimeWebPkg, "src/index.ts")],
        "@metaobjectsdev/metadata/json-names": [join(REPO, "server/typescript/packages/metadata/src/json-names.ts")],
        "@metaobjectsdev/runtime-ts/*": [join(runtimeTsPkg, "src/*")],
        "@angular/*": [join(angularNm, "@angular/*")],
        zod: [join(codegenNm, "zod")],
        "drizzle-orm": [join(codegenNm, "drizzle-orm")],
        "drizzle-orm/*": [join(codegenNm, "drizzle-orm/*")],
      },
    };
    const prog = ts.createProgram(entryFiles, options);
    const diags = ts.getPreEmitDiagnostics(prog).filter((d) => d.file?.fileName.startsWith(dir));
    return diags.map((d) => `${d.file?.fileName}:${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The generated components of `files`, ready for a TestBed. The caller calls `close`. */
export async function mountAngular(files: ReadonlyMap<string, string>): Promise<{
  readonly TestBed: any;
  readonly runtime: any;
  readonly module: (name: string) => Promise<any>;
  readonly close: () => void;
}> {
  const angularPkg = join(REPO, "client/web/packages/angular");
  const runtimeWebPkg = join(REPO, "client/web/packages/runtime-web");
  const reactPkg = join(REPO, "client/web/packages/react");
  const fromAngular = createRequire(join(angularPkg, "package.json"));
  const fromReact = createRequire(join(reactPkg, "package.json"));
  await import(join(angularPkg, "node_modules/@angular/compiler/fesm2022/compiler.mjs"));
  fromAngular("zone.js");

  const g = globalThis as Record<string, unknown>;
  if (g.document === undefined) {
    const { JSDOM } = fromReact("jsdom") as { JSDOM: new (html: string, opts?: Record<string, unknown>) => { window: Record<string, unknown> } };
    const dom = new JSDOM("<!DOCTYPE html><html><body></body></html>", { url: "http://localhost/" });
    g.window = dom.window;
    g.document = dom.window.document;
    for (const k of [
      "HTMLElement", "Element", "Node", "Event", "CustomEvent", "MouseEvent", "KeyboardEvent",
      "HTMLInputElement", "HTMLSelectElement", "HTMLTextAreaElement", "HTMLButtonElement",
      "HTMLAnchorElement", "DocumentFragment", "Text", "Comment", "MutationObserver",
      "DOMParser", "getComputedStyle", "NodeFilter", "navigator",
    ]) {
      if (g[k] === undefined && (dom.window as unknown as Record<string, unknown>)[k] !== undefined) {
        g[k] = (dom.window as unknown as Record<string, unknown>)[k];
      }
    }
  }

  const { TestBed } = await import(join(angularPkg, "node_modules/@angular/core/fesm2022/testing.mjs"));
  const { BrowserDynamicTestingModule, platformBrowserDynamicTesting } = await import(
    join(angularPkg, "node_modules/@angular/platform-browser-dynamic/fesm2022/testing.mjs")
  );
  try { TestBed.initTestEnvironment(BrowserDynamicTestingModule, platformBrowserDynamicTesting()); } catch { /* already init */ }

  const angularCoreUrl = join(angularPkg, "node_modules/@angular/core/fesm2022/core.mjs");
  const angularCommonUrl = join(angularPkg, "node_modules/@angular/common/fesm2022/common.mjs");
  const angularFormsUrl = join(angularPkg, "node_modules/@angular/forms/fesm2022/forms.mjs");
  const runtimeWebUrl = join(runtimeWebPkg, "src/index.ts");

  const dir = mkdtempSync(join(tmpdir(), "ng-gen-render-"));
  // Transpile `@metaobjectsdev/angular/src/*.ts` with legacy TypeScript decorators
  // (`experimentalDecorators: true`) so Angular 18 JIT works even when `bun test` runs
  // under `codegen-ts-angular/tsconfig.json` (which does not enable legacy decorators).
  const ngSrcDir = join(angularPkg, "src");
  const ngOutDir = join(dir, "_angular");
  mkdirSync(ngOutDir, { recursive: true });
  const ngSpecMap: Record<string, string> = {
    "@angular/core": angularCoreUrl,
    "@angular/common": angularCommonUrl,
    "@angular/forms": angularFormsUrl,
    "@metaobjectsdev/runtime-web": runtimeWebUrl,
    "@metaobjectsdev/metadata/json-names": join(REPO, "server/typescript/packages/metadata/src/json-names.ts"),
  };
  const transpileAngularTs = (source: string, map: Record<string, string>): string => {
    let rewritten = source;
    for (const [pkg, target] of Object.entries(map)) {
      rewritten = rewritten.replaceAll(`from "${pkg}"`, `from ${JSON.stringify(target)}`);
    }
    rewritten = rewritten.replace(/from "(\.[^"]+?)(\.js)?"/g, (_, m: string) => `from "${m}.mjs"`);
    return ts.transpileModule(rewritten, {
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext,
        experimentalDecorators: true,
        useDefineForClassFields: false,
      },
    }).outputText;
  };
  for (const name of readdirSync(ngSrcDir)) {
    if (!name.endsWith(".ts")) continue;
    const js = transpileAngularTs(readFileSync(join(ngSrcDir, name), "utf-8"), ngSpecMap);
    writeFileSync(join(ngOutDir, name.replace(/\.ts$/, ".mjs")), js, "utf-8");
  }

  const ngIndexUrl = join(ngOutDir, "index.mjs");
  const ngRuntime = await import(ngIndexUrl);
  const specMap: Record<string, string> = {
    ...ngSpecMap,
    "@metaobjectsdev/angular": ngIndexUrl,
    ...Object.fromEntries(ENTITY_IMPORTS.map((spec) => [spec, Bun.resolveSync(spec, CODEGEN_TS)])),
  };

  for (const [rel, raw] of files) {
    if (!rel.endsWith(".ts")) continue;
    const js = transpileAngularTs(raw, specMap);
    const abs = join(dir, rel.replace(/\.ts$/, ".mjs"));
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, js, "utf-8");
  }
  return {
    TestBed,
    runtime: ngRuntime,
    module: (name) => import(join(dir, `${name}.mjs`)),
    close: () => rmSync(dir, { recursive: true, force: true }),
  };
}

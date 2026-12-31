// Generates forms from a model and loads them in this process, with an app's own modules beside them.

import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import ts from "typescript";
import { defineConfig, runGen } from "@metaobjectsdev/codegen-ts";
import { entityFile } from "@metaobjectsdev/codegen-ts/generators";
import { InMemoryStringSource, MetaDataLoader } from "@metaobjectsdev/metadata";
import { formFile, type FormFileOpts } from "../src/index.js";

export type Json = Record<string, unknown>;

const REPO = resolve(import.meta.dir, "../../../../..");
const REACT_PKG = join(REPO, "client", "web", "packages", "react");
const RUNTIME_WEB_PKG = join(REPO, "client", "web", "packages", "runtime-web");
export const fromReact = createRequire(join(REACT_PKG, "package.json"));
const fromCodegen = createRequire(join(REPO, "server", "typescript", "packages", "codegen-ts", "package.json"));

await import(join(REACT_PKG, "test/setup.ts"));
export const react = await import(join(REACT_PKG, "src/index.ts"));
const imageUpload = await import(join(REACT_PKG, "src/image-upload.tsx"));
const runtimeWeb = await import(join(RUNTIME_WEB_PKG, "src/index.ts"));

function evaluator(dir: string): (name: string) => Json {
  const loaded = new Map<string, Json>();
  const load = (name: string): Json => {
    const known = loaded.get(name);
    if (known !== undefined) return known;
    const exports: Json = {};
    loaded.set(name, exports);
    const read = (ext: string): string | undefined => {
      try { return readFileSync(join(dir, name + ext), "utf8"); } catch { return undefined; }
    };
    const source = read(".tsx") ?? read(".ts");
    if (source === undefined) throw new Error(`no module ${name} in ${dir}`);
    const js = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
    }).outputText;
    const require = (spec: string): unknown => {
      if (spec === "../db") return { db: undefined };
      if (spec.startsWith(".")) return load(basename(spec).replace(/\.[jt]sx?$/, ""));
      if (spec === "@metaobjectsdev/runtime-web") return runtimeWeb;
      if (spec === "@metaobjectsdev/react") return react;
      if (spec === "@metaobjectsdev/react/image-upload") return imageUpload;
      if (spec === "zod" || spec.startsWith("drizzle-orm")) return fromCodegen(spec);
      return fromReact(spec);
    };
    new Function("exports", "require", js)(exports, require);
    return exports;
  };
  return load;
}

/** The caller removes `dir`. `modules` are written beside the generated files (`"ui.tsx"`). */
export async function generateForms(
  model: readonly Json[],
  opts: FormFileOpts = {},
  modules: Readonly<Record<string, string>> = {},
): Promise<{ readonly dir: string; readonly load: (name: string) => Json }> {
  const base = process.env.DEV_SCRATCH !== undefined && process.env.DEV_SCRATCH !== "" ? process.env.DEV_SCRATCH : tmpdir();
  const dir = mkdtempSync(join(base, "generated-forms-"));
  for (const [file, text] of Object.entries(modules)) writeFileSync(join(dir, file), text);
  const { root, errors } = await new MetaDataLoader({ strict: true }).load([
    new InMemoryStringSource(JSON.stringify({ "metadata.root": { package: "shop", children: model } })),
  ]);
  if (errors.length > 0) throw new Error(errors.map((e) => e.message).join("\n"));
  await runGen({
    config: defineConfig({
      outDir: dir, extStyle: "none", dbImport: "../db", dialect: "postgres", outputLayout: "flat",
      generators: [entityFile({ allowlists: false }), formFile(opts)],
    }),
    metadata: root,
  });
  return { dir, load: evaluator(dir) };
}

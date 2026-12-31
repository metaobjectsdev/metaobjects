// The strict compiler settings generated forms are checked with, resolving the workspace's own sources.

import { join, resolve } from "node:path";
import ts from "typescript";

const PACKAGES = resolve(import.meta.dir, "..", "..");
const CLIENT = resolve(import.meta.dir, "../../../../..", "client", "web", "packages");

export function formCompilerOptions(): ts.CompilerOptions {
  return {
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
      "react": [join(CLIENT, "react", "node_modules", "@types", "react")],
      "react/*": [join(CLIENT, "react", "node_modules", "@types", "react", "*")],
      "react-hook-form": [join(CLIENT, "react", "node_modules", "react-hook-form")],
      "@hookform/resolvers/*": [join(CLIENT, "react", "node_modules", "@hookform/resolvers", "*")],
      "zod": [join(CLIENT, "react", "node_modules", "zod")],
      "zod/*": [join(CLIENT, "react", "node_modules", "zod", "*")],
      "drizzle-orm": [join(PACKAGES, "codegen-ts", "node_modules", "drizzle-orm")],
      "drizzle-orm/*": [join(PACKAGES, "codegen-ts", "node_modules", "drizzle-orm", "*")],
    },
  };
}

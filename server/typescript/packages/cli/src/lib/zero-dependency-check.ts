// `meta verify --codegen` for a target that sets `zeroDependency: true`: no generated file in it
// may import a package at run time. The setting is a promise about what the project ships, and
// nothing else checks it: drift compares text, and a build machine has every package installed,
// so a generated `import { z } from "zod"` compiles there and fails in the consumer's project.
import { existsSync, readFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { join, relative, resolve } from "node:path";
import { listGeneratedPaths, type MetaobjectsGenConfig } from "@metaobjectsdev/codegen-ts";
import { isCheckedTypeScript, parseTypeScriptModule } from "./emitted-ts-parse-check.js";
import { listFiles } from "./list-files.js";
import { toPosix } from "./rel-posix.js";

export interface PackageImport {
  /** Project-relative, POSIX separators. */
  file: string;
  line?: number;
  /** The module specifier, or undefined when the file could not be read as TypeScript. */
  specifier?: string;
  target: string;
}

interface AstNode {
  type: string;
  loc?: { start: { line: number } };
  [key: string]: unknown;
}

function isNode(value: unknown): value is AstNode {
  return typeof value === "object" && value !== null && typeof (value as { type?: unknown }).type === "string";
}

function literalOf(node: unknown): string | undefined {
  return isNode(node) && node.type === "StringLiteral" && typeof node.value === "string" ? node.value : undefined;
}

/** The module a node loads when the code runs, or undefined. An `import type` / `export type`
 *  declaration is erased; `import { type A }` is not, under `verbatimModuleSyntax`. */
function runtimeSpecifier(node: AstNode): string | undefined {
  switch (node.type) {
    case "ImportDeclaration":
      return node.importKind === "type" ? undefined : literalOf(node.source);
    case "ExportNamedDeclaration":
    case "ExportAllDeclaration":
      return node.exportKind === "type" ? undefined : literalOf(node.source);
    case "ImportExpression":
      return literalOf(node.source);
    case "TSExternalModuleReference":
      return literalOf(node.expression);
    case "CallExpression": {
      const callee = node.callee;
      const loads = isNode(callee) && (callee.type === "Import" || (callee.type === "Identifier" && callee.name === "require"));
      return loads && Array.isArray(node.arguments) ? literalOf(node.arguments[0]) : undefined;
    }
    default:
      return undefined;
  }
}

/** A relative path is a file the project ships, and a Node built-in is not a package. */
function isPackage(specifier: string): boolean {
  return !/^\.{1,2}(\/|$)/.test(specifier) && !isBuiltin(specifier);
}

function packageImportsOf(ast: unknown): { specifier: string; line?: number }[] {
  const found: { specifier: string; line?: number }[] = [];
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const v of value) visit(v);
      return;
    }
    if (!isNode(value)) return;
    const specifier = runtimeSpecifier(value);
    if (specifier !== undefined && isPackage(specifier)) {
      found.push({ specifier, ...(value.loc !== undefined ? { line: value.loc.start.line } : {}) });
    }
    for (const [key, child] of Object.entries(value)) {
      if (key !== "loc" && !key.endsWith("Comments")) visit(child);
    }
  };
  visit(ast);
  return found;
}

/**
 * Every package import in the generated files of the config's `zeroDependency` targets, read from
 * the committed files. The manifest says which files are generated, so a file of the project's own
 * in the same directory is not judged; with no manifest every TypeScript file there is.
 */
export function zeroDependencyViolations(config: MetaobjectsGenConfig, projectRoot: string): PackageImport[] {
  const targets = Object.entries(config.targets ?? {}).filter(([, t]) => t.zeroDependency === true);
  if (targets.length === 0) return [];
  const recorded = new Set(listGeneratedPaths(join(projectRoot, ".metaobjects", ".gen-state")).map(toPosix));
  const out: PackageImport[] = [];
  for (const [target, { outDir }] of targets) {
    const dir = resolve(projectRoot, outDir);
    if (!existsSync(dir)) continue;
    for (const rel of listFiles(dir).sort()) {
      const full = join(dir, rel);
      const file = toPosix(relative(projectRoot, full));
      if (!isCheckedTypeScript(full) || (recorded.size > 0 && !recorded.has(file))) continue;
      const parsed = parseTypeScriptModule(full, readFileSync(full, "utf8"));
      if (parsed.ast === undefined) {
        out.push({ file, target, ...(parsed.error?.line !== undefined ? { line: parsed.error.line } : {}) });
        continue;
      }
      for (const found of packageImportsOf(parsed.ast)) out.push({ file, target, ...found });
    }
  }
  return out;
}

/** One line per violation: the file, the line and the import. */
export function zeroDependencyLine(v: PackageImport): string {
  const at = v.line === undefined ? v.file : `${v.file}:${v.line}`;
  return v.specifier === undefined
    ? `${at} could not be read as TypeScript, so its imports were not checked`
    : `${at} imports "${v.specifier}"`;
}

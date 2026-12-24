import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { OWNED_RUNTIME_DIR, HTTP_RUNTIME_PACKAGE } from "@metaobjectsdev/codegen-ts";
import { isInside, projectTypeScript, TsProjects, type TsProject, type TypeScript } from "./tsconfig-root-dir.js";

/**
 * Generated code that imports the owned HTTP-adapter copy from OUTSIDE what its own
 * build compiles: its workspace package, or its TypeScript project's `rootDir`.
 *
 * Since 1.0.9 an ejected `entity` / `routes` / `routes-hono` generator points its output
 * at `codegen/runtime/` (the adapter source `meta eject` copied) by a path relative to
 * the output directory. In a single-package project that is exactly right. In a monorepo
 * whose output sits inside a workspace package (`apps/api/src/generated`), the path climbs
 * out of that package: `tsc` rejects the file (`TS6059 … is not under 'rootDir'`), and the
 * copy's own bare imports (`qs`, `fastify`) do not resolve from the repository root. The
 * `meta gen` run itself is green; the adopter's build is the first thing that disagrees.
 *
 * A single-package project meets the same `TS6059` when its tsconfig sets `rootDir: "src"`,
 * because `codegen/` sits beside `src/`.
 *
 * Both were found upgrading real projects. Each finding names its cause and the way out. It is
 * a warning and never changes an exit code. A crossing is reported under one cause only: the
 * workspace package when there is one, since its way out covers the `rootDir` as well.
 */
export type RuntimeBoundaryFinding = PackageBoundaryFinding | RootDirBoundaryFinding;

export interface PackageBoundaryFinding {
  /** Project-relative directory of the workspace package the generated file sits in. */
  packageDir: string;
  /** One generated file (project-relative) that crosses the boundary. */
  example: string;
}

/** A TypeScript project whose `rootDir` leaves out the adapter copy. */
export interface RootDirBoundaryFinding {
  /** Project-relative path of the tsconfig that compiles the generated code. */
  tsconfig: string;
  /** Its `rootDir`, project-relative. */
  rootDir: string;
  /** One generated file (project-relative) that crosses the boundary. Absent before a `meta gen`. */
  example?: string;
}

const IMPORT_SPEC = /\bfrom\s+["'](\.{1,2}\/[^"']+)["']/g;

function nearestPackageDir(fileDir: string, projectRoot: string): string | undefined {
  for (let d = fileDir; ; d = dirname(d)) {
    if (d === projectRoot || !d.startsWith(projectRoot + sep)) return undefined;
    if (existsSync(join(d, "package.json"))) return d;
  }
}

function posixRelative(from: string, to: string): string {
  return relative(from, to).split(sep).join("/");
}

function importsFrom(file: string, dir: string): boolean {
  for (const m of readFileSync(file, "utf8").matchAll(IMPORT_SPEC)) {
    if (isInside(resolve(dirname(file), m[1]!), dir)) return true;
  }
  return false;
}

function rootDirFinding(root: string, project: TsProject, example?: string): RootDirBoundaryFinding {
  return {
    tsconfig: posixRelative(root, project.configPath),
    rootDir: posixRelative(root, project.rootDir!),
    ...(example !== undefined && { example }),
  };
}

/** What `meta gen` checks: the files it generated, one finding per workspace package or tsconfig. */
export function findRuntimeBoundaryCrossings(
  projectRoot: string,
  generatedFiles: readonly string[],
): RuntimeBoundaryFinding[] {
  const root = resolve(projectRoot);
  const runtimeRoot = join(root, OWNED_RUNTIME_DIR);
  const byPackage = new Map<string, PackageBoundaryFinding>();
  const byTsconfig = new Map<string, RootDirBoundaryFinding>();
  // Loaded on the first crossing: a project that owns no adapter copy never pays for it.
  let projects: TsProjects | undefined;
  let typescriptLooked = false;
  for (const file of generatedFiles) {
    if (!/\.(ts|tsx|mts)$/.test(file) || !existsSync(file)) continue;
    const abs = resolve(file);
    const pkgDir = nearestPackageDir(dirname(abs), root);
    const leavesPackage = pkgDir !== undefined && !isInside(runtimeRoot, pkgDir);
    if (leavesPackage && byPackage.has(pkgDir)) continue;
    if (!importsFrom(abs, runtimeRoot)) continue;
    const example = posixRelative(root, abs);
    if (leavesPackage) {
      byPackage.set(pkgDir, { packageDir: posixRelative(root, pkgDir), example });
      continue;
    }
    if (!typescriptLooked) {
      typescriptLooked = true;
      const ts = projectTypeScript(root);
      if (ts !== undefined) projects = new TsProjects(ts, root);
    }
    for (const project of projects?.compiling(abs) ?? []) {
      if (byTsconfig.has(project.configPath) || !projects!.leavesOut(project, runtimeRoot)) continue;
      byTsconfig.set(project.configPath, rootDirFinding(root, project, example));
    }
  }
  return [...byPackage.values(), ...byTsconfig.values()];
}

/**
 * True when every call to `factory` in the config passes `runtimeImport`, and there is one.
 * Eject does not run the config (on an upgrade it may not load until the eject is done), so this
 * reads its syntax. Options passed by name or spread count when the file sets `runtimeImport`
 * somewhere: the value cannot be followed, and a wrong warning is worse than a missed one.
 */
function passesRuntimeImport(ts: TypeScript, config: string, factory: string): boolean {
  const source = ts.createSourceFile("metaobjects.config.ts", config, ts.ScriptTarget.Latest, false);
  type Node = import("typescript").Node;
  const some = (node: Node, test: (n: Node) => boolean): boolean =>
    test(node) || ts.forEachChild(node, (child) => some(child, test) || undefined) === true;
  const setsOption = (node: Node): boolean =>
    (ts.isPropertyAssignment(node) && (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)) &&
      node.name.text === "runtimeImport") ||
    (ts.isShorthandPropertyAssignment(node) && node.name.text === "runtimeImport");
  const setSomewhere = some(source, setsOption);
  const calls: import("typescript").CallExpression[] = [];
  some(source, (n) => {
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === factory) calls.push(n);
    return false;
  });
  return calls.length > 0 && calls.every((call) => call.arguments.some((arg) =>
    some(arg, setsOption) ||
    (setSomewhere && (ts.isIdentifier(arg) || some(arg, ts.isSpreadAssignment)))));
}

/**
 * What `meta eject` checks for one generator it copied the adapter for, `factory` being the name
 * it is called by in the config. Nothing is generated yet, so it asks the project's own tsconfig
 * (and the ones it references, except another workspace package's) rather than one file's.
 */
export function ejectedRuntimeBoundary(projectRoot: string, factory: string): RootDirBoundaryFinding[] {
  const root = resolve(projectRoot);
  const ts = projectTypeScript(root);
  if (ts === undefined) return [];
  const projects = new TsProjects(ts, root);
  const runtimeRoot = join(root, OWNED_RUNTIME_DIR);
  const findings = projects.projectsAt(root)
    .filter((p) => isInside(p.configPath, root) && nearestPackageDir(dirname(p.configPath), root) === undefined)
    .filter((p) => projects.leavesOut(p, runtimeRoot))
    .map((p) => rootDirFinding(root, p));
  if (findings.length === 0) return [];
  const configPath = join(root, "metaobjects.config.ts");
  const passes = existsSync(configPath) && passesRuntimeImport(ts, readFileSync(configPath, "utf8"), factory);
  return passes ? [] : findings;
}

export function runtimeBoundaryWarnings(
  findings: readonly RuntimeBoundaryFinding[],
  generators: readonly string[] = ["entity", "routes"],
): string[] {
  return findings.map((f) => {
    if ("tsconfig" in f) {
      return `generated code imports the owned HTTP adapter from ${OWNED_RUNTIME_DIR}/, which ` +
        `${f.tsconfig} leaves out: its \`rootDir\` is ${f.rootDir}/` +
        `${f.example !== undefined ? ` (e.g. ${f.example})` : ""}, so \`tsc\` will refuse the import (TS6059). ` +
        `Import the published adapter instead: pass \`runtimeImport: "${HTTP_RUNTIME_PACKAGE}"\` to the ` +
        `ejected ${generators.join("/")} generator${generators.length === 1 ? "" : "s"}, keep ` +
        `${HTTP_RUNTIME_PACKAGE} installed, and run \`npm i -D @types/qs\`.`;
    }
    return `generated code in ${f.packageDir}/ imports the owned HTTP adapter from ${OWNED_RUNTIME_DIR}/, ` +
      `outside that workspace package (e.g. ${f.example}); its build will not resolve it. ` +
      `Either keep importing the published adapter — pass \`runtimeImport: "${HTTP_RUNTIME_PACKAGE}"\` ` +
      `to the ejected entity/routes generators — or move ${OWNED_RUNTIME_DIR}/ inside ${f.packageDir}/ ` +
      `and point \`runtimeImport\` at it.`;
  });
}

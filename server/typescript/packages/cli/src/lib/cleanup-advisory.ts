// Self-cleanup advisories: what a project generates or copies and does not use, and where it
// retypes a name the model already generates.
//
// Three findings, each naming the exact change that clears it:
//
//   unconsumed-generator   a whole generator CATEGORY (one stable name: queries, form, grid,
//                          hooks, ...) whose output nothing outside generated code and tests
//                          imports. Fix: `generatorsOff: ["<name>"]` in metaobjects.config.ts.
//   stock-generator-copy   an owned copy under codegen/generators/ that is the shipped reference,
//                          unchanged. Fix: import it from the package (`meta eject --undo`).
//   retyped-generated-name a string literal equal to a physical name or rule name a generated
//                          `*.names.ts` module exports, in a file that does not import it.
//                          Fix: import the constant.
//
// The category is the unit, on purpose. A category in use whose single files are not all
// imported is never reported: a project uses one form and not the others, and the generator
// writes them all. Nothing here asks a reviewer to check imports file by file.
//
// ADVISORY ONLY, and biased to under-flag (a false-positive rate above 15% kills a check):
// anything that might be a use counts as one. A barrel import counts every category it
// re-exports; a string that names a generated file or its directory counts (a plugin autoloader
// reads a directory tree, not an import); a glob — including `**` from a source root — counts
// every generated file it can reach at any depth; a bare specifier counts when its last segment
// is a generated module's name or the name of an output directory (path aliases, importBase
// package paths). A plain directory string is read at any depth only inside an output directory:
// a source root also holds hand-written code. The scan covers the workspace the project sits in,
// so a consumer in a sibling package counts too, and the rest of the repository when that leaves
// a category unused: a project nested in another may be used by the outer one only.
//
// Turning a category off deletes its files on the next `meta gen`, so the advice is given only
// when the scan PROVED nothing uses the category. A reference whose reach cannot be decided (a
// dynamic import or require of a computed specifier, or a glob whose syntax the matcher does not
// read) might name any generated file: the categories it has not seen used are then reported as
// not checked, with that reference, and no `generatorsOff` line is advised for them, unless
// `verify.antiPatternIgnore` clears its file (as a plain glob, an unscoped entry, or an
// `unconsumed-generator` entry).

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, posix, resolve, sep } from "node:path";
import {
  listGeneratedPaths, listGeneratedProvenance, NAMES_FILE_SUFFIX, stableNameIndex, type GeneratorRegistryEntry,
} from "@metaobjectsdev/codegen-ts";
import { globToRegExp, isExcludedSource, isIgnoredPath } from "./anti-patterns.js";
import { looksBundled } from "./authored-source.js";
import { relPosix } from "./rel-posix.js";

import { RULE_RETYPED_GENERATED_NAME, RULE_STOCK_GENERATOR_COPY, RULE_UNCONSUMED_GENERATOR } from "./advisory.js";

/** `rules.names.ts`, the per-package module the `rules-names` generator writes. */
const RULES_NAMES_MODULE = /(?:^|[\\/])rules\.names\./;
/** The two names generators, by their implementation names. */
const NAMES_GENERATOR = "names";
const RULES_NAMES_GENERATOR = "rules-names";
export { RULE_RETYPED_GENERATED_NAME, RULE_STOCK_GENERATOR_COPY, RULE_UNCONSUMED_GENERATOR };

/** One cleanup finding, in the advisory row shape (`line` 0 when it is not about a line). */
export interface CleanupFinding {
  file: string;
  line: number;
  rule: string;
  construct: string;
  message: string;
}

const CODE_EXT = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
/** Component files that import code, read when looking for consumers. */
const COMPONENT_EXT = /\.(?:vue|svelte|astro|mdx)$/;
const DECL_FILE = /\.d\.(?:ts|mts|cts)$/;
const TEST_FILE = /(?:\.test\.|\.spec\.|\.e2e\.)/;
const TEST_DIRS = new Set(["test", "tests", "__tests__", "__mocks__", "e2e", "spec"]);
const SKIP_DIRS = new Set([
  "node_modules", ".git", "dist", "build", "out", ".next", ".output", "coverage", ".metaobjects",
  ".turbo", ".cache", ".svelte-kit", ".vercel", ".wrangler",
]);
const GENERATED_MARKER = "@generated";
const CODEGEN_CONFIG = /^metaobjects\.config\.[cm]?[jt]s$/;
const MAX_FILE_BYTES = 512 * 1024;
/** Past this many authored files the scan stops and reports nothing: a guess on a partial
 *  read could only over-flag. */
const MAX_FILES = 20_000;

/** A reference the unconsumed scan cannot resolve, so it cannot prove a category unused. */
export interface UnresolvedReference {
  /** Path relative to the report root. */
  file: string;
  line: number;
  /** The reference as written, shortened. */
  text: string;
  /** Why the scan could not resolve it (defaults to a computed import/require). */
  kind?: "computed-import" | "unreadable-glob";
}

/** What the unconsumed scan found: the advice, and what stopped it from judging. */
export interface UnconsumedScan {
  /** One finding per category proven unused. */
  findings: CleanupFinding[];
  /** Categories not seen used that the scan could not judge, sorted; empty when it judged all. */
  unchecked: string[];
  /** The first reference that made it unable to judge them. */
  unresolved?: UnresolvedReference;
}

/** One hand-written source file the scans read. */
interface AuthoredFile {
  abs: string;
  text: string;
  /** package.json and the like: strings only, no import syntax. */
  json: boolean;
}

/** True when `pkgJson` declares npm/yarn/bun workspaces (an array, or `{ packages: [...] }`). */
function declaresWorkspaces(pkgJson: string): boolean {
  try {
    const ws = (JSON.parse(readFileSync(pkgJson, "utf8")) as { workspaces?: unknown }).workspaces;
    return Array.isArray(ws) || (typeof ws === "object" && ws !== null);
  } catch {
    return false;
  }
}

/**
 * Where hand-written code that may use this project's output lives. A project that is one package
 * of a workspace (its own `package.json`, and an ancestor declaring `workspaces` or carrying a
 * `pnpm-workspace.yaml`) is used from its sibling packages, so the scan starts at the workspace
 * root; anything else is scanned on its own tree. The walk never crosses a repository root (`.git`).
 */
export function scanRootOf(projectRoot: string): string {
  const root = resolve(projectRoot);
  if (!existsSync(join(root, "package.json")) || existsSync(join(root, ".git"))) return root;
  for (let dir = dirname(root); ; dir = dirname(dir)) {
    if (existsSync(join(dir, "pnpm-workspace.yaml")) || declaresWorkspaces(join(dir, "package.json"))) return dir;
    if (existsSync(join(dir, ".git")) || dirname(dir) === dir) return root;
  }
}

/**
 * The repository root (`.git`) above `projectRoot`, or undefined when it is in no repository. A
 * project nested in another one may be used by the outer project's code only, with no workspace
 * to say so, so a category its own tree does not use is looked for here before it is advised off.
 */
function repositoryRootOf(projectRoot: string): string | undefined {
  for (let dir = resolve(projectRoot); ; dir = dirname(dir)) {
    if (existsSync(join(dir, ".git"))) return dir;
    if (dirname(dir) === dir) return undefined;
  }
}

/** True when a directory's entries make it a MetaObjects project of its own. */
function isMetaObjectsProject(entries: readonly { name: string }[]): boolean {
  return entries.some((e) => e.name === ".metaobjects" || CODEGEN_CONFIG.test(e.name));
}

/**
 * Every hand-written, non-test source file under `scanRoot`, lazily, so a caller that has its
 * answer stops reading. Looking for `consumers` reads component files and other MetaObjects
 * projects in the tree too; otherwise those projects are skipped, since their code uses their own
 * output. `skipTree` is a directory already read, left out of the walk. Returns `"capped"` past
 * {@link MAX_FILES}.
 */
function* authoredFiles(
  scanRoot: string,
  projectRoot: string,
  generated: ReadonlySet<string>,
  consumers: boolean,
  skipTree?: string,
): Generator<AuthoredFile, "done" | "capped"> {
  const project = resolve(projectRoot);
  const onProjectPath = (dir: string): boolean => dir === project || project.startsWith(dir + sep);
  let seen = 0;
  const stack = [resolve(scanRoot)];
  while (stack.length > 0) {
    const dir = stack.pop()!;
    if (dir === skipTree) continue;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    if (!consumers && !onProjectPath(dir) && isMetaObjectsProject(entries)) continue;
    entries.sort((a, b) => (a.name < b.name ? 1 : a.name > b.name ? -1 : 0));
    for (const e of entries) {
      const abs = join(dir, e.name);
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name) && !e.name.startsWith(".") && !TEST_DIRS.has(e.name)) stack.push(abs);
        continue;
      }
      if (!e.isFile()) continue;
      const json = e.name === "package.json";
      // The codegen config names the output directories; that is where output goes, not a use.
      if (CODEGEN_CONFIG.test(e.name)) continue;
      const source = CODE_EXT.test(e.name) || (consumers && COMPONENT_EXT.test(e.name));
      if (!json && (!source || DECL_FILE.test(e.name) || TEST_FILE.test(e.name))) continue;
      if (generated.has(abs)) continue;
      if (++seen > MAX_FILES) return "capped";
      let text: string;
      try {
        if (statSync(abs).size > MAX_FILE_BYTES) continue;
        text = readFileSync(abs, "utf8");
      } catch {
        continue;
      }
      if (!json && (text.slice(0, 600).includes(GENERATED_MARKER) || looksBundled(text))) continue;
      yield { abs, text, json };
    }
  }
  return "done";
}

/** Every authored file, or undefined when the walk was capped (a partial read could over-flag). */
function allAuthoredFiles(scanRoot: string, projectRoot: string, generated: ReadonlySet<string>): AuthoredFile[] | undefined {
  const out: AuthoredFile[] = [];
  const it = authoredFiles(scanRoot, projectRoot, generated, false);
  for (let r = it.next(); ; r = it.next()) {
    if (r.done === true) return r.value === "capped" ? undefined : out;
    out.push(r.value);
  }
}

// ---------------------------------------------------------------------------
// string and import extraction
// ---------------------------------------------------------------------------

const IMPORT_SPEC = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)(["'])([^"'\n]+)\1/g;
// A complete string literal: double, single, or a backtick with no substitution.
const STRING_LITERAL = /"((?:[^"\\\n]|\\.)*)"|'((?:[^'\\\n]|\\.)*)'|`([^`\\$\n]*)`/g;
const COMMENT_LINE = /^\s*(?:\/\/|\*|\/\*)/;

/** The module specifiers a source text imports, re-exports, requires or dynamically imports. */
function importSpecifiers(text: string): string[] {
  return [...text.matchAll(IMPORT_SPEC)].map((m) => m[2]!);
}

/** `import(` or `require(` and the first character of its argument. */
const DYNAMIC_IMPORT = /(?<![.\w$])(?:import|require)\s*\(\s*([^\s)])/g;

/**
 * The dynamic imports and requires whose specifier is computed. A template literal whose fixed
 * part names a directory (`./generated/${name}`) is returned with that directory, which the
 * caller resolves; anything else is unresolvable. Comment lines are skipped.
 */
function computedImports(text: string): { line: number; text: string; dir?: string }[] {
  const out: { line: number; text: string; dir?: string }[] = [];
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (COMMENT_LINE.test(line)) continue;
    for (const m of line.matchAll(DYNAMIC_IMPORT)) {
      const first = m[1]!;
      if (first === '"' || first === "'") continue;
      const at = m.index! + m[0].length - 1;
      const shown = line.slice(m.index!, Math.min(line.length, m.index! + 80)).trim();
      if (first === "`") {
        const end = line.indexOf("`", at + 1);
        const body = line.slice(at + 1, end < 0 ? undefined : end);
        const sub = body.indexOf("${");
        if (sub < 0) {
          if (end >= 0) continue; // a plain template string: read as a string literal
        } else {
          const fixed = body.slice(0, sub);
          const dir = fixed.slice(0, fixed.lastIndexOf("/") + 1);
          const names = !["./", "../", "/"].includes(posix.normalize(dir));
          if ((dir.startsWith("./") || dir.startsWith("../") || dir.startsWith("/")) && names) {
            out.push({ line: i + 1, text: shown, dir });
            continue;
          }
        }
      }
      out.push({ line: i + 1, text: shown });
    }
  }
  return out;
}

/** Every complete string literal in a text, with its 1-based line and offsets. Comment lines are skipped. */
function stringLiterals(text: string): { value: string; line: number; start: number; end: number }[] {
  const out: { value: string; line: number; start: number; end: number }[] = [];
  const lines = text.split("\n");
  let offset = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (!COMMENT_LINE.test(line)) {
      for (const m of line.matchAll(STRING_LITERAL)) {
        const start = offset + (m.index ?? 0);
        out.push({ value: m[1] ?? m[2] ?? m[3] ?? "", line: i + 1, start, end: start + m[0].length });
      }
    }
    offset += line.length + 1;
  }
  return out;
}

const stripCodeExt = (p: string): string => p.replace(CODE_EXT, "");

/** The brace alternatives of a glob (`{a,b}/*.ts` → `a/*.ts`, `b/*.ts`); undefined when nested,
 *  unbalanced or past 64 alternatives, so the caller counts the whole directory instead. */
function expandBraces(glob: string): string[] | undefined {
  const open = glob.indexOf("{");
  if (open < 0) return glob.includes("}") ? undefined : [glob];
  const close = glob.indexOf("}", open);
  if (close < 0 || glob.slice(open + 1, close).includes("{")) return undefined;
  const out: string[] = [];
  for (const alt of glob.slice(open + 1, close).split(",")) {
    const rest = expandBraces(glob.slice(0, open) + alt + glob.slice(close + 1));
    if (rest === undefined) return undefined;
    out.push(...rest);
    if (out.length > 64) return undefined;
  }
  return out;
}

/** Glob syntax {@link globToRegExp} does not read: a class, an alternation group or an extglob. */
const UNREAD_GLOB = /[[\]]|[*?!+@]\(|\([^()]*\|/;
/** Glob metacharacters that split a fixed directory prefix from the pattern tail. */
const GLOB_META = /[*?{[]|[!+@]\(|\([^()]*\|/;
/** Pattern characters that distinguish a real glob from a route-parameter bracket such as `[id]`. */
const REAL_GLOB_TAIL = /[*?{]|[!+@]\(|\([^()]*\|/;
/** Pure parent-traversal prefix (`..`, `../..`): resolved only from the file's directory, never
 *  above the project root (which would enclose the whole repository unintentionally). */
const ONLY_PARENTS = /^\.\.(?:\/\.\.)*$/;

/** True when `s` has whitespace outside `{...}`, `(...)` and `[...]`, as prose does, or leaves
 *  one of them open, as a fragment of code does. */
function isProseOrCode(s: string): boolean {
  let brace = 0;
  let paren = 0;
  let bracket = 0;
  for (const c of s) {
    if (c === "{") brace++;
    else if (c === "}" && brace > 0) brace--;
    else if (c === "(") paren++;
    else if (c === ")" && paren > 0) paren--;
    else if (c === "[") bracket++;
    else if (c === "]" && bracket > 0) bracket--;
    else if (/\s/.test(c) && brace === 0 && paren === 0 && bracket === 0) return true;
  }
  return brace + paren + bracket > 0;
}

/** A matcher for the part of a glob after its fixed directory; undefined when unread syntax. */
function globMatcher(rest: string): ((rel: string) => boolean) | undefined {
  const alts = UNREAD_GLOB.test(rest) ? undefined : expandBraces(rest);
  if (alts === undefined) return undefined;
  const res = alts.flatMap((a) => [globToRegExp(a), globToRegExp(stripCodeExt(a))]);
  // `.js` in a glob names the `.ts` source too (ESM TypeScript writes `.js` specifiers).
  return (rel) => res.some((re) => re.test(rel) || re.test(stripCodeExt(rel)));
}

/** Where generated modules live, keyed every way a reference may name them. */
class GeneratedIndex {
  /** absolute path without its code extension (and a directory's `index`) → files */
  private readonly byPath = new Map<string, Set<string>>();
  /** last segment without extension (a file's name, an index's directory) → files */
  private readonly byBase = new Map<string, Set<string>>();
  /** an output directory's name → every generated file under a directory of that name */
  private readonly byDirName = new Map<string, Set<string>>();
  private readonly files: string[];

  constructor(files: Iterable<string>, private readonly outputDirs: readonly string[]) {
    this.files = [...files];
    for (const abs of this.files) {
      for (let d = dirname(abs); this.isOutput(d) && d !== dirname(d); d = dirname(d)) add(this.byDirName, d.slice(d.lastIndexOf(sep) + 1), abs);
      const noExt = stripCodeExt(abs);
      add(this.byPath, noExt, abs);
      const dir = dirname(abs);
      const base = noExt.slice(noExt.lastIndexOf(sep) + 1);
      add(this.byBase, base, abs);
      if (base === "index") {
        add(this.byPath, dir, abs);
        add(this.byBase, dir.slice(dir.lastIndexOf(sep) + 1), abs);
      }
    }
  }

  private isOutput(dir: string): boolean {
    return this.outputDirs.some((o) => dir === o || dir.startsWith(o + sep));
  }

  /** The generated files in `dir`; `deep` reads its subdirectories too. */
  private under(dir: string, deep = this.isOutput(dir)): string[] {
    const prefix = dir + sep;
    return this.files.filter((f) => f.startsWith(prefix) && (deep || dirname(f) === dir));
  }

  /** True when `dir` holds generated output without being part of it, so a computed path under
   *  it may load a file the scan cannot name. */
  holdsOutput(dir: string, fromDir: string, projectRoot: string): boolean {
    return [fromDir, projectRoot].some((base) => {
      const abs = resolve(base, dir);
      return !this.isOutput(abs) && this.under(abs, true).length > 0;
    });
  }

  /**
   * The generated files a path-like string names, read from `fromDir` and from `projectRoot`.
   * Sets `unreadable` when the string is a glob whose syntax the matcher does not read and whose
   * base directory holds generated files it might reach, so the caller reports "could not check"
   * rather than advising those categories off.
   */
  resolvePath(value: string, fromDir: string, projectRoot: string): { hits: Set<string>; unreadable?: boolean } {
    const hits = new Set<string>();
    if (value.length === 0 || value.length > 300 || value.includes("\n")) return { hits };
    const path = value.replace(/^file:\/\//, "");
    // A glob names the directory before its first wildcard, and what follows it filters.
    const wildcard = path.search(GLOB_META);
    const cut = wildcard < 0 ? path.length : path.lastIndexOf("/", wildcard) + 1;
    const v = path.slice(0, cut).replace(/[\\/]+$/, "");
    const parentOnly = ONLY_PARENTS.test(posix.normalize(v));
    if (wildcard < 0) {
      if (v === "" || v === "." || v === "..") return { hits };
      for (const base of parentOnly ? [fromDir] : [fromDir, projectRoot]) {
        const abs = resolve(base, v);
        // A directory that is a module (its index) is that module; an output directory a
        // string names is read whole, subdirectories included (a plugin autoloader).
        for (const f of this.byPath.get(stripCodeExt(abs)) ?? this.under(abs)) hits.add(f);
      }
      return { hits };
    }
    // A glob with no directory prefix needs a `/` after its first wildcard (e.g. `**/*.ts`, not `"**"` or `"/**"`).
    const rest = path.slice(cut);
    if (v === "" && !rest.includes("/")) return { hits };
    const match = globMatcher(rest);
    const roots = parentOnly
      ? [resolve(fromDir, v)]
      : v.startsWith("/")
        ? [resolve(fromDir, v), resolve(projectRoot, v.slice(1))]
        : [resolve(fromDir, v), resolve(projectRoot, v)];
    let unreadable = false;
    for (const abs of roots) {
      if (match !== undefined) {
        // Every glob — including `**` from the source root — checks generated files at any depth;
        // `match` itself bounds depth when `rest` has no `**`.
        for (const f of this.under(abs, true)) {
          if (match(relPosix(abs, f))) hits.add(f);
        }
        continue;
      }
      // Unreadable glob syntax (`!(...)`, `[a-z]`, nested braces, >64 brace alternatives): skip
      // dynamic-route strings like `src/[id]/page.tsx` outside output dirs, prose, code
      // fragments and regular expressions (`/^`), and otherwise flag as unreadable whenever generated files exist within the
      // depth the pattern can reach.
      const deep = rest.includes("/") || rest.includes("**") || this.isOutput(abs);
      if (!path.includes("/^") && !isProseOrCode(rest) && (this.isOutput(abs) || REAL_GLOB_TAIL.test(rest)) && this.under(abs, deep).length > 0) {
        unreadable = true;
      }
    }
    return unreadable ? { hits, unreadable } : { hits };
  }

  /** The generated files a bare (package or alias) specifier may name: by its last segment. */
  resolveBare(spec: string): Set<string> {
    if (spec.startsWith("node:")) return new Set();
    const last = stripCodeExt(spec.replace(/\/+$/, "")).split("/").pop() ?? "";
    // A specifier that ends in a directory of generated output (an importBase package path to
    // a package directory) may reach any file under it.
    const dirHits = spec.includes("/") ? this.byDirName.get(last) ?? [] : [];
    return new Set([...(this.byBase.get(last) ?? []), ...dirHits]);
  }
}

function add<K, V>(map: Map<K, Set<V>>, key: K, value: V): void {
  const set = map.get(key);
  if (set === undefined) map.set(key, new Set([value]));
  else set.add(value);
}

/**
 * The generated files one source file references, by import or by a path-naming string, and
 * the first reference it makes whose reach cannot be decided (a computed dynamic import or an
 * unreadable glob).
 */
function referencedFiles(
  file: AuthoredFile,
  index: GeneratedIndex,
  projectRoot: string,
): { hits: Set<string>; unresolved?: Omit<UnresolvedReference, "file"> } {
  const hits = new Set<string>();
  const dir = dirname(file.abs);
  let unresolved: Omit<UnresolvedReference, "file"> | undefined;
  const recordUnresolved = (ref: Omit<UnresolvedReference, "file">): void => {
    if (unresolved === undefined || ref.line < unresolved.line) unresolved = ref;
  };
  for (const { value, line } of stringLiterals(file.text)) {
    const res = index.resolvePath(value, dir, projectRoot);
    for (const f of res.hits) hits.add(f);
    if (res.unreadable) {
      const shown = value.length > 80 ? value.slice(0, 77) + "..." : value;
      recordUnresolved({ line, text: JSON.stringify(shown), kind: "unreadable-glob" });
    }
  }
  if (file.json) return unresolved === undefined ? { hits } : { hits, unresolved };
  for (const spec of importSpecifiers(file.text)) {
    if (spec.startsWith(".") || spec.startsWith("/")) continue; // resolved above as a path
    for (const f of index.resolveBare(spec)) hits.add(f);
  }
  for (const c of computedImports(file.text)) {
    if (c.dir === undefined || index.holdsOutput(c.dir, dir, projectRoot)) {
      recordUnresolved({ line: c.line, text: c.text, kind: "computed-import" });
    } else {
      for (const f of index.resolvePath(`${c.dir}**/*`, dir, projectRoot).hits) hits.add(f);
    }
  }
  return unresolved === undefined ? { hits } : { hits, unresolved };
}

// ---------------------------------------------------------------------------
// the generated output, by category
// ---------------------------------------------------------------------------

/** Every recorded, still-present generated code module; `category` when its provenance names one. */
interface GeneratedModule {
  abs: string;
  /** The stable name of the generator that wrote it. Absent for a file recorded without
   *  provenance (a per-package or whole-model file such as a barrel): it is still generated
   *  code, and what it imports is followed, but it is no category's evidence. */
  category?: string;
}

/**
 * The generated code modules on disk, each with its category when known. A fresh render's
 * map (`renderedBy`, from the codegen gate) knows every file's generator; without one, the
 * gen-state's recorded provenance knows only the files rendered from one node, so a category
 * whose files are all per-package or whole-model is then not judged (under-flagging).
 */
function generatedModules(
  projectRoot: string,
  catalog: Record<string, GeneratorRegistryEntry>,
  renderedBy?: ReadonlyMap<string, string>,
): GeneratedModule[] {
  const genStateDir = join(projectRoot, ".metaobjects", ".gen-state");
  const index = stableNameIndex(catalog);
  const by = new Map<string, string>();
  for (const p of listGeneratedProvenance(genStateDir)) by.set(resolve(projectRoot, p.path), p.generatedBy);
  for (const [abs, g] of renderedBy ?? []) by.set(abs, g);
  const paths = new Set([...listGeneratedPaths(genStateDir).map((p) => resolve(projectRoot, p)), ...(renderedBy?.keys() ?? [])]);
  const out: GeneratedModule[] = [];
  for (const abs of [...paths].sort()) {
    if (!CODE_EXT.test(abs) || DECL_FILE.test(abs) || !existsSync(abs)) continue;
    // The names generators' files carry no provenance (one per object, not rendered from it);
    // their suffix names them, so they are judged without a render too.
    const generatedBy = by.get(abs) ?? (RULES_NAMES_MODULE.test(abs) ? RULES_NAMES_GENERATOR : abs.endsWith(NAMES_FILE_SUFFIX) ? NAMES_GENERATOR : undefined);
    out.push(generatedBy === undefined ? { abs } : { abs, category: index.get(generatedBy) ?? generatedBy });
  }
  return out;
}

/** A documentation category is read, not imported, so it is never judged. */
function isDocsCategory(name: string, catalog: Record<string, GeneratorRegistryEntry>): boolean {
  return catalog[name]?.layer === "docs";
}

export interface UnconsumedScanOptions {
  projectRoot: string;
  catalog: Record<string, GeneratorRegistryEntry>;
  /** The categories this run declares and has on: only these are judged. */
  onNames: ReadonlySet<string>;
  /** Where consumers are looked for, and nowhere else. Defaults to {@link scanRootOf}
   *  `projectRoot`, then the rest of the repository when that leaves a category unused. */
  scanRoot?: string;
  /** The config file's project-relative path, which every finding names. */
  configFile?: string;
  /** A fresh render's files and their generators (the codegen gate's), when there was one. */
  renderedBy?: ReadonlyMap<string, string>;
  /** The configured output directories, absolute or relative to `projectRoot`. */
  outputDirs: readonly string[];
  /** What the unresolved reference's path and `ignore` are relative to. Defaults to `projectRoot`. */
  reportRoot?: string;
  /** Path globs of files whose computed imports block nothing (`verify.antiPatternIgnore`). */
  ignore?: readonly string[];
}

/**
 * The generator categories whose output nothing outside generated code and tests uses. One
 * finding per category; never a finding per file.
 */
export function scanUnconsumedCategories(opts: UnconsumedScanOptions): UnconsumedScan {
  const none: UnconsumedScan = { findings: [], unchecked: [] };
  const all = generatedModules(opts.projectRoot, opts.catalog, opts.renderedBy);
  const modules = all.filter(
    (m): m is Required<GeneratedModule> =>
      m.category !== undefined && opts.onNames.has(m.category) && !isDocsCategory(m.category, opts.catalog) && !TEST_FILE.test(m.abs),
  );
  if (modules.length === 0) return none;
  const categoryOf = new Map(all.map((m) => [m.abs, m.category]));
  const generated = new Set([
    ...listGeneratedPaths(join(opts.projectRoot, ".metaobjects", ".gen-state")).map((p) => resolve(opts.projectRoot, p)),
    ...(opts.renderedBy?.keys() ?? []),
  ]);
  const outputDirs = opts.outputDirs.filter((d) => d.length > 0).map((d) => resolve(opts.projectRoot, d));
  const index = new GeneratedIndex(categoryOf.keys(), outputDirs);
  const ignore = (opts.ignore ?? []).map(globToRegExp);
  let unresolved: UnresolvedReference | undefined;
  const take = (abs: string, refs: ReturnType<typeof referencedFiles>): void => {
    if (refs.unresolved !== undefined && unresolved === undefined) {
      const file = relPosix(opts.reportRoot ?? opts.projectRoot, abs);
      if (!isIgnoredPath(file, ignore)) unresolved = { file, ...refs.unresolved };
    }
    for (const f of refs.hits) markFile(f);
  };
  const candidates = new Set(modules.map((m) => m.category));

  const used = new Set<string>();
  const followed = new Set<string>();
  const queue: string[] = [];
  const follow = (abs: string): void => {
    if (followed.has(abs)) return;
    followed.add(abs);
    queue.push(abs);
  };
  const markFile = (abs: string): void => {
    const c = categoryOf.get(abs);
    if (c === undefined) {
      follow(abs); // a barrel or another file of no category: what it imports is used
      return;
    }
    if (used.has(c)) return;
    used.add(c);
    for (const [f, cat] of categoryOf) if (cat === c) follow(f);
  };
  // Used generated code uses what it imports (routes → queries → entity; a barrel → all).
  let drained = 0;
  const drain = (): void => {
    for (; drained < queue.length; drained++) {
      const abs = queue[drained]!;
      let text: string;
      try {
        text = readFileSync(abs, "utf8");
      } catch {
        continue;
      }
      take(abs, referencedFiles({ abs, text, json: false }, index, opts.projectRoot));
    }
  };
  const allUsed = (): boolean => [...candidates].every((c) => used.has(c));
  // Read authored files until every candidate category is used; a capped walk proves nothing.
  const readConsumers = (root: string, skipTree?: string): "done" | "capped" => {
    const files = authoredFiles(root, opts.projectRoot, generated, true, skipTree);
    while (!allUsed()) {
      const r = files.next();
      if (r.done === true) return r.value;
      take(r.value.abs, referencedFiles(r.value, index, opts.projectRoot));
      drain();
    }
    return "done";
  };
  const scanRoot = resolve(opts.scanRoot ?? scanRootOf(opts.projectRoot));
  if (readConsumers(scanRoot) === "capped") return none;
  // Still something unused: code outside this tree may import it (a project nested in another).
  const repoRoot = opts.scanRoot === undefined && !allUsed() ? repositoryRootOf(opts.projectRoot) : undefined;
  if (repoRoot !== undefined && repoRoot !== scanRoot && readConsumers(repoRoot, scanRoot) === "capped") return none;

  const counts = new Map<string, number>();
  for (const m of modules) if (!used.has(m.category)) counts.set(m.category, (counts.get(m.category) ?? 0) + 1);
  // A reference the scan could not resolve might be the use: nothing it did not see used is
  // proven unused, so nothing is advised off.
  if (unresolved !== undefined) {
    return { findings: [], unchecked: [...counts.keys()].sort(), ...(counts.size > 0 && { unresolved }) };
  }
  const configFile = opts.configFile ?? "metaobjects.config.ts";
  const findings = [...counts.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([name, n]) => ({
      file: configFile,
      line: 0,
      rule: RULE_UNCONSUMED_GENERATOR,
      construct: name,
      message:
        `generator "${name}" wrote ${n} file(s) and nothing outside generated code and tests imports ` +
        `any of them. Add generatorsOff: ["${name}"] in ${configFile}; the next meta gen removes them. ` +
        `Remove the name again when code needs the category: the next meta gen writes every file back.`,
    }));
  return { findings, unchecked: [] };
}

// ---------------------------------------------------------------------------
// retyped generated names
// ---------------------------------------------------------------------------

/** Keys whose string value in a `<Entity>Names` constant is a physical name worth importing. */
const PHYSICAL_KEYS = new Set(["table", "view", "materializedView", "storedProc", "tableFunction", "schema", "column"]);
/** Keys of a `rules.names.ts` constant this rule does not look for: descriptive values, and an
 *  operation's own name and API, which a file may spell for reasons of its own. */
const RULES_SKIP_KEYS = new Set(["field", "kind", "lifecycle", "name", "api"]);

/** Precision filter: long enough, and not a plain lowercase word a literal is often by chance. */
function isDistinctive(value: string): boolean {
  return value.length >= 4 && !/^[a-z]+$/.test(value);
}

/**
 * The string values a generated names module exports, each with the access path of one place
 * it is defined (`WorkOrderNames.sources.primary.table`). A small reader for the emitter's own
 * object-literal shape; anything it does not understand it skips.
 */
export function exportedNameStrings(text: string, rulesModule: boolean): { value: string; path: string }[] {
  const out: { value: string; path: string }[] = [];
  const re = /export const (\w+)\s*=\s*/g;
  for (const m of text.matchAll(re)) {
    const start = (m.index ?? 0) + m[0].length;
    walkLiteral(text, start, [m[1]!], (value, path) => {
      const key = path[path.length - 1] ?? "";
      if (rulesModule ? path.some((p) => RULES_SKIP_KEYS.has(p)) : !PHYSICAL_KEYS.has(key)) return;
      if (isDistinctive(value)) out.push({ value, path: path.join(".").replace(/\.(\d+)(?=\.|$)/g, "[$1]") });
    });
  }
  return out;
}

/** Walk one object/array literal from `at`, calling `onString` for every string value. */
function walkLiteral(text: string, at: number, path: string[], onString: (v: string, path: string[]) => void): number {
  let i = skipWs(text, at);
  const c = text[i];
  if (c === '"' || c === "'") {
    const end = stringEnd(text, i);
    onString(unescape(text.slice(i + 1, end)), path);
    return end + 1;
  }
  if (c === "{" || c === "[") {
    const array = c === "[";
    const close = array ? "]" : "}";
    i++;
    let n = 0;
    for (;;) {
      i = skipWs(text, i);
      if (i >= text.length) return i;
      if (text[i] === close) return i + 1;
      if (text[i] === ",") { i++; continue; }
      let key = String(n++);
      // A `...Super.fields` spread has no key; its value is skipped like any identifier.
      if (!array && !text.startsWith("...", i)) {
        const km = /^(?:"([^"]*)"|'([^']*)'|([A-Za-z_$][\w$]*))\s*:/.exec(text.slice(i, i + 200));
        if (km === null) return text.length; // not a shape this reader knows
        key = km[1] ?? km[2] ?? km[3]!;
        i += km[0].length;
      }
      i = walkLiteral(text, i, [...path, key], onString);
    }
  }
  // A number, boolean, identifier or anything else: skip to the next separator at this depth.
  while (i < text.length && !",}]".includes(text[i]!)) i++;
  return i;
}

/** Past white space and comments: a generated names module documents its members. */
function skipWs(text: string, i: number): number {
  for (;;) {
    while (i < text.length && /\s/.test(text[i]!)) i++;
    const close = text.startsWith("/*", i) ? "*/" : text.startsWith("//", i) ? "\n" : undefined;
    if (close === undefined) return i;
    const end = text.indexOf(close, i + 2);
    if (end < 0) return text.length;
    i = end + close.length;
  }
}

function stringEnd(text: string, open: number): number {
  const q = text[open]!;
  let i = open + 1;
  while (i < text.length && text[i] !== q) i += text[i] === "\\" ? 2 : 1;
  return i;
}

function unescape(s: string): string {
  return s.replace(/\\(.)/g, "$1");
}

export interface RetypedScanOptions {
  projectRoot: string;
  catalog: Record<string, GeneratorRegistryEntry>;
  scanRoot?: string;
  /** What finding paths and `ignore` globs are relative to. Defaults to `projectRoot`. */
  reportRoot?: string;
  /** Path globs never scanned (`verify.antiPatternIgnore`). */
  ignore?: readonly string[];
  /** The configured output directories, absolute or relative to `projectRoot`. */
  outputDirs: readonly string[];
}

/**
 * Whether the literal at `[start, end)` sits in a TypeScript type position: nearest non-space
 * char before or after is a single `|` (never `||`), `<` before, or `>` after. Covers
 * `Pick<Row, "a" | "b">`, `Omit<Row, "a">`, `Record<"a" | "b", string>` and union declarations.
 * Accepted limits: `Row["a"]` may still be reported, and a really retyped name in a file that
 * declares an unrelated string union is missed. It is advice, so simple beats complete.
 */
function isTypePositionLiteral(text: string, start: number, end: number): boolean {
  let before = start - 1;
  while (before >= 0 && /\s/.test(text[before]!)) before--;
  if (before >= 0 && (text[before] === "<" || (text[before] === "|" && text[before - 1] !== "|"))) {
    return true;
  }
  let after = end;
  while (after < text.length && /\s/.test(text[after]!)) after++;
  return after < text.length && (text[after] === ">" || (text[after] === "|" && text[after + 1] !== "|"));
}

/** Members of string-literal unions (`"a" | "b"`) with at least one member not in `defined`. */
function unrelatedUnionMembers(
  text: string,
  literals: readonly { value: string; start: number; end: number }[],
  defined: ReadonlyMap<string, unknown>,
): Set<string> {
  const out = new Set<string>();
  for (let i = 0; i < literals.length; ) {
    let j = i;
    while (j + 1 < literals.length && /^\s*\|\s*$/.test(text.slice(literals[j]!.end, literals[j + 1]!.start))) j++;
    if (j > i) {
      const members = literals.slice(i, j + 1).map((l) => l.value);
      if (members.some((m) => !defined.has(m))) {
        for (const m of members) out.add(m);
      }
    }
    i = j + 1;
  }
  return out;
}

/**
 * String literals in hand-written source equal to a name a generated names module exports, in
 * files that import none of the modules defining it. One finding per literal. Migrations are
 * left alone: an applied one must not change when the model is renamed.
 */
export function scanRetypedGeneratedNames(opts: RetypedScanOptions): CleanupFinding[] {
  const genStateDir = join(opts.projectRoot, ".metaobjects", ".gen-state");
  const paths = listGeneratedPaths(genStateDir);
  /** value → the modules defining it, and the first access path */
  const defined = new Map<string, { modules: Set<string>; path: string; module: string }>();
  // A names module is known by its file name: `<Entity>.names.ts` from `names`, and
  // `rules.names.ts` from `rules-names`. The per-package one is recorded with no provenance,
  // so the name is the reliable mark.
  const namesModule = { test: (p: string): boolean => p.endsWith(NAMES_FILE_SUFFIX) };
  for (const path of [...paths].sort()) {
    if (!namesModule.test(path)) continue;
    const abs = resolve(opts.projectRoot, path);
    let text: string;
    try {
      text = readFileSync(abs, "utf8");
    } catch {
      continue;
    }
    const rules = RULES_NAMES_MODULE.test(path);
    for (const { value, path: access } of exportedNameStrings(text, rules)) {
      const d = defined.get(value);
      if (d === undefined) defined.set(value, { modules: new Set([abs]), path: access, module: abs });
      else d.modules.add(abs);
    }
  }
  if (defined.size === 0) return [];
  const generated = new Set(paths.map((p) => resolve(opts.projectRoot, p)));
  const files = allAuthoredFiles(opts.scanRoot ?? scanRootOf(opts.projectRoot), opts.projectRoot, generated);
  if (files === undefined) return [];
  // A file that imports a barrel (a generated module recorded with no provenance) may have the
  // constant through it, so it counts as importing every names module.
  const barrels = new Set(generatedModules(opts.projectRoot, opts.catalog).filter((m) => m.category === undefined && !namesModule.test(m.abs)).map((m) => m.abs));
  const moduleIndex = new GeneratedIndex(new Set([...[...defined.values()].flatMap((d) => [...d.modules]), ...barrels]), opts.outputDirs.map((d) => resolve(opts.projectRoot, d)));

  const reportRoot = opts.reportRoot ?? opts.projectRoot;
  const ignore = (opts.ignore ?? []).map(globToRegExp);
  const out: CleanupFinding[] = [];
  for (const file of files) {
    const rel = relPosix(reportRoot, file.abs);
    if (file.json || isExcludedSource(rel, ignore)) continue;
    let imported: Set<string> | undefined;
    const literals = stringLiterals(file.text);
    const unionSkip = unrelatedUnionMembers(file.text, literals, defined);
    for (const { value, line, start, end } of literals) {
      const d = defined.get(value);
      if (d === undefined) continue;
      if (unionSkip.has(value) || isTypePositionLiteral(file.text, start, end)) continue;
      imported ??= referencedFiles(file, moduleIndex, opts.projectRoot).hits;
      if ([...d.modules].some((m) => imported!.has(m)) || [...barrels].some((b) => imported!.has(b))) continue;
      const from = relPosix(reportRoot, d.module);
      out.push({
        file: rel,
        line,
        rule: RULE_RETYPED_GENERATED_NAME,
        construct: value,
        message:
          `${rel}:${line} — "${value}" retypes ${d.path}, which ${from} exports. Import it from there ` +
          `instead, so a rename in the model reaches this line.`,
      });
    }
  }
  return out.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line));
}

/**
 * Owned generator copies that are the shipped reference, unchanged: one finding each, naming
 * the package import that replaces it.
 */
export function stockCopyFindings(
  stock: readonly { name: string; file: string; wiring: string | undefined }[],
): CleanupFinding[] {
  return stock.map((s) => ({
    file: s.file,
    line: 0,
    rule: RULE_STOCK_GENERATOR_COPY,
    construct: s.name,
    message:
      `${s.file} is the shipped "${s.name}" generator, unchanged, so it misses every later fix. ` +
      (s.wiring !== undefined ? `Import it instead (${s.wiring}) and delete the copy; ` : "Delete the copy and import the shipped generator; ") +
      "`meta eject --undo` does both and prints the line to change.",
  }));
}

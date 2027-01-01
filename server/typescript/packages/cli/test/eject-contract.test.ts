// The eject contract, asserted for the TypeScript port (ADR-0034 Amendment 8).
//
// Every stock generator can be ejected, and the owned copy holds its emit. Three
// assertions, each driven by fixtures/generator-registry-conformance/registry.json:
//
//   census        every generator factory a published codegen package exports belongs to
//                 a catalog entry, so none ships outside the catalog, `meta eject` and
//                 every gate that reads them.
//   completeness  every catalog entry ships a reference template, unless the shared file
//                 exempts it with a reason.
//   depth         each generator, ejected ALONE into an empty project by the real
//                 `meta eject`, loads; reaches nothing in the codegen packages outside
//                 the engine surface (values, types and dynamic imports alike); and emits
//                 what the packaged generator emits.
//
// Where the contract does not hold yet, the shared file's `pending` list says so. A
// pending entry that passes fails here, and so does a gap that is not listed.
//
// This lives in `cli` for the reason catalog-conformance.test.ts does: it is the only
// package that sees all three registry slices, and the only one that owns `meta eject`.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { proveCase } from "@metaobjectsdev/conformance/proof";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import {
  defineConfig, runGen, HTTP_RUNTIME_PACKAGE, OWNED_RUNTIME_DIR,
} from "@metaobjectsdev/codegen-ts";
import { AUDIT_ENTRY, AUDIT_EVENTS_STABLE_NAME } from "@metaobjectsdev/codegen-ts/engine";
import { entityFile, serviceFile } from "@metaobjectsdev/codegen-ts/generators";
import type { Generator } from "@metaobjectsdev/codegen-ts";
import { tanstackGrid } from "@metaobjectsdev/codegen-ts-tanstack";
import { MetaDataLoader } from "@metaobjectsdev/metadata";
import { FileSource } from "@metaobjectsdev/metadata/core";
import { catalogPackages, factoryModuleOf, listCatalog, packageOf } from "../src/lib/catalog.js";
import { ejectGenerator } from "../src/commands/eject.js";

const PORT = "typescript";
const REPO_ROOT = resolve(import.meta.dirname, "..", "..", "..", "..", "..");
const PACKAGES = join(REPO_ROOT, "server", "typescript", "packages");
const FIXTURES = join(REPO_ROOT, "fixtures");
const MANIFEST_PATH = join(FIXTURES, "generator-registry-conformance", "registry.json");
/** Inside the workspace, so an ejected generator resolves `@metaobjectsdev/*` as a project's does. */
const WORKSPACE_TMP = resolve(import.meta.dirname, "fixtures", "__tmp__");
const CODEGEN_ENGINE = "@metaobjectsdev/codegen-ts";

const ASSERTIONS = ["census", "completeness", "depth"] as const;
type Assertion = (typeof ASSERTIONS)[number];
interface Pending { generator: string; port: string; assertion: Assertion; gap: number; outside?: string[] }
interface Manifest {
  ports: string[];
  generators: Record<string, { ports: string[]; eject: "full" | { exempt: string; ruling: string } }>;
  eject: {
    engineSurface: Record<string, { codegenPackages: string[]; engine: string[] }>;
    exemptEmitters: { name: string; port: string; path: string; exempt: string; ruling: string }[];
    pending: Pending[];
  };
}
const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf8")) as Manifest;

/** This port's pending entries for one assertion, by generator (one entry per gap). */
function pending(assertion: Assertion): Map<string, Pending[]> {
  const out = new Map<string, Pending[]>();
  for (const p of manifest.eject.pending) {
    if (p.port !== PORT || p.assertion !== assertion) continue;
    out.set(p.generator, [...(out.get(p.generator) ?? []), p]);
  }
  return out;
}

const isExempt = (name: string): boolean => manifest.generators[name]?.eject !== "full";

/** `**` matches any run of characters, `*` one path segment. */
function glob(pattern: string): RegExp {
  const body = pattern
    .split(/(\*\*|\*)/)
    .map((part) => (part === "**" ? ".*" : part === "*" ? "[^/]*" : part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")))
    .join("");
  return new RegExp(`^${body}$`);
}

const SURFACE = manifest.eject.engineSurface[PORT]!;
const CODEGEN_PACKAGES = SURFACE.codegenPackages.map(glob);
const ENGINE = SURFACE.engine.map(glob);
/** True for a module that writes output: inside the codegen packages, not engine. */
const isOutsideEngineSurface = (module: string): boolean =>
  CODEGEN_PACKAGES.some((p) => p.test(module)) && !ENGINE.some((p) => p.test(module));

const COMPILER_OPTIONS: ts.CompilerOptions = {
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  // The condition Bun resolves the workspace packages by: source, not a built `dist/`.
  customConditions: ["bun"],
  target: ts.ScriptTarget.ES2023,
  jsx: ts.JsxEmit.ReactJSX,
  strict: true,
  noEmit: true,
  skipLibCheck: true,
  types: [],
};

const catalog = listCatalog();

/** Which packages a release publishes: the repository's one definition, read not restated. */
const { publishSet } = (await import(pathToFileURL(join(REPO_ROOT, "scripts", "publish-set.mjs")).href)) as {
  publishSet: () => { set: { dir: string }[] };
};

// ---------------------------------------------------------------------------------------
// census
// ---------------------------------------------------------------------------------------

/**
 * Every exported function, in every public entry point of every PUBLISHED package that is
 * or depends on the codegen engine, whose return type is a `Generator`. Read from the
 * types, never called: `templateGenerator` and `sharedModelFile` take required options.
 */
function exportedGeneratorFactories(): Map<string, string> {
  const entryFiles: string[] = [];
  for (const { dir } of publishSet().set) {
    const pkg = JSON.parse(readFileSync(join(REPO_ROOT, dir, "package.json"), "utf8")) as {
      name: string;
      dependencies?: Record<string, string>;
      peerDependencies?: Record<string, string>;
      exports?: Record<string, string | { bun?: string }>;
    };
    const deps = { ...pkg.dependencies, ...pkg.peerDependencies };
    if (pkg.name !== CODEGEN_ENGINE && !(CODEGEN_ENGINE in deps)) continue;
    for (const target of Object.values(pkg.exports ?? {})) {
      const source = typeof target === "string" ? target : target.bun;
      if (source?.endsWith(".ts") === true) entryFiles.push(join(REPO_ROOT, dir, source));
    }
  }
  const generatorModule = join(PACKAGES, "codegen-ts", "src", "generator.ts");
  const program = ts.createProgram({ rootNames: [...entryFiles, generatorModule], options: COMPILER_OPTIONS });
  const checker = program.getTypeChecker();
  const moduleOf = (file: string) => checker.getSymbolAtLocation(program.getSourceFile(file)!)!;
  const generatorSymbol = checker.getExportsOfModule(moduleOf(generatorModule)).find((s) => s.name === "Generator")!;
  const generatorType = checker.getDeclaredTypeOfSymbol(generatorSymbol);

  const found = new Map<string, string>();
  for (const file of entryFiles) {
    for (const exported of checker.getExportsOfModule(moduleOf(file))) {
      const target = exported.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(exported) : exported;
      const declaration = target.valueDeclaration;
      if (declaration === undefined) continue;
      const returnsGenerator = checker
        .getTypeOfSymbolAtLocation(target, declaration)
        .getCallSignatures()
        .some((signature) => {
          const returned = signature.getReturnType();
          return !(returned.flags & ts.TypeFlags.Any) && checker.isTypeAssignableTo(returned, generatorType);
        });
      if (returnsGenerator) found.set(exported.name, relative(PACKAGES, declaration.getSourceFile().fileName));
    }
  }
  return found;
}

describe("eject contract — census", () => {
  test("every exported generator factory belongs to a catalog entry", () => {
    const factories = exportedGeneratorFactories();
    // Vacuity guard: the scan reads types, so a resolution failure finds nothing at all.
    expect(factories.size).toBeGreaterThan(20);
    const registered = new Set(catalog.map((e) => e.factoryExport));
    const unregistered = [...factories]
      .filter(([name]) => !registered.has(name))
      .map(([name, file]) => `${name} (${file})`)
      .sort();
    expect(
      unregistered,
      "generator factories no catalog entry names, so `meta gen --list`, `meta eject` and every " +
        `gate that reads the catalog cannot see them. Register each in its package's registry and in ${MANIFEST_PATH}.`,
    ).toEqual([]);
  });

  test("the catalog exposes the names the shared file gives this port", () => {
    const expected = Object.entries(manifest.generators).filter(([, e]) => e.ports.includes(PORT)).map(([n]) => n);
    const actual = new Set(catalog.map((e) => e.name));
    const missing = expected.filter((n) => !actual.has(n)).sort();
    expect(missing, "expected in the catalog by the shared file; a pending census entry must list each").toEqual(
      [...pending("census").keys()].sort(),
    );
  });

  test("every exempt non-generator emitter names code that exists, with a reason and a ruling", () => {
    for (const emitter of manifest.eject.exemptEmitters) {
      expect(manifest.ports).toContain(emitter.port);
      expect(existsSync(join(REPO_ROOT, emitter.path)), `${emitter.name}: ${emitter.path}`).toBe(true);
      expect(emitter.exempt.trim()).not.toBe("");
      expect(emitter.ruling.trim()).not.toBe("");
    }
  });
});

// ---------------------------------------------------------------------------------------
// completeness
// ---------------------------------------------------------------------------------------

describe("eject contract — completeness", () => {
  test("every catalog entry ships a reference template unless the shared file exempts it", () => {
    const waiting = pending("completeness");
    const registered = new Set(catalog.map((e) => e.name));
    const problems: string[] = [];
    for (const entry of catalog) {
      if (isExempt(entry.name)) {
        if (entry.ejectable) problems.push(`${entry.name}: exempt in the shared file but ejectable; drop the exemption`);
        continue;
      }
      if (entry.ejectable && waiting.has(entry.name)) {
        problems.push(`${entry.name}: ejectable now; remove its pending completeness entry`);
      }
      if (!entry.ejectable && !waiting.has(entry.name)) {
        problems.push(`${entry.name}: no reference template, and the shared file does not exempt it`);
      }
    }
    for (const name of waiting.keys()) {
      if (!registered.has(name)) problems.push(`${name}: pending completeness entry for a generator the catalog does not hold`);
    }
    expect(problems).toEqual([]);
  });

  test("each package's reference directory holds exactly its ejectable generators", () => {
    // `REFERENCE_GENERATOR_NAMES` and its two siblings are hand-kept lists; this holds
    // each to the files on disk, so a template cannot ship unlisted or be listed unshipped.
    for (const pkg of catalogPackages()) {
      const dir = join(PACKAGES, pkg.slice(pkg.indexOf("/") + 1), "src", "reference");
      const onDisk = readdirSync(dir).map((f) => f.replace(/\.tsx?$/, "")).sort();
      const listed = catalog.filter((e) => e.ejectable && packageOf(e.name) === pkg).map((e) => e.name).sort();
      expect(onDisk, dir).toEqual(listed);
    }
  });
});

// ---------------------------------------------------------------------------------------
// depth
// ---------------------------------------------------------------------------------------

interface Owned {
  name: string;
  /** The empty project `meta eject <name>` ran in. */
  root: string;
  /** Every file eject wrote, absolute: the generator, and any runtime handed over with it. */
  files: string[];
  generatorPath: string;
  handsRuntimeOver: boolean;
}

function filesUnder(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile())
    .map((f) => join(f.parentPath, f.name))
    .sort();
}

/**
 * The codegen-package modules the owned files reach, outside the engine surface. Each
 * imported binding is resolved through any re-exporting barrel to the file that declares
 * it. Three ways in are counted: a static import or re-export (a type-only one too, since
 * a type declared in an emit module ties the copy to that module's shape), an inline
 * `import("…").Type`, and a dynamic `import("…")`, which is counted as the module it names.
 */
function outsideEngineSurface(files: readonly string[]): string[] {
  return engineSurfaceScanner(files)(files);
}

/**
 * One compiler program over `files`, and the scan of any subset of them against it. The
 * program is the expensive part — it loads and binds the codegen packages every owned copy
 * imports — so the depth check builds one for all the copies and scans each copy's files
 * through it, rather than one program per copy (30-odd full loads of the same packages,
 * which is what outran the test's limit on a busy machine). Each copy lives in its own
 * directory, so no file of one is a file of another, and a binding resolves to the same
 * declaration whichever program holds it.
 */
function engineSurfaceScanner(files: readonly string[]): (subset: readonly string[]) => string[] {
  const isSource = (f: string): boolean => /\.tsx?$/.test(f);
  const program = ts.createProgram({ rootNames: files.filter(isSource), options: COMPILER_OPTIONS });
  const checker = program.getTypeChecker();
  return (subset) => scanImports(program, checker, subset.filter(isSource));
}

function scanImports(program: ts.Program, checker: ts.TypeChecker, sources: readonly string[]): string[] {
  const outside = new Set<string>();

  const recordFile = (fileName: string): void => {
    const module = relative(PACKAGES, fileName);
    if (isOutsideEngineSurface(module)) outside.add(module);
  };
  const record = (symbol: ts.Symbol | undefined): void => {
    if (symbol === undefined) return;
    const target = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
    for (const declaration of target.declarations ?? []) recordFile(declaration.getSourceFile().fileName);
  };
  const isPackage = (specifier: ts.Node | undefined): specifier is ts.StringLiteral =>
    specifier !== undefined && ts.isStringLiteral(specifier) && !specifier.text.startsWith(".");
  /** Everything a module exports, for an `import *` or an `export *`. */
  const recordAll = (specifier: ts.StringLiteral): void => {
    const module = checker.getSymbolAtLocation(specifier);
    if (module !== undefined) for (const exported of checker.getExportsOfModule(module)) record(exported);
  };

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && isPackage(node.moduleSpecifier)) {
      const clause = node.importClause;
      if (clause?.name !== undefined) record(checker.getSymbolAtLocation(clause.name));
      const bindings = clause?.namedBindings;
      if (bindings !== undefined && ts.isNamespaceImport(bindings)) recordAll(node.moduleSpecifier);
      else if (bindings !== undefined) for (const e of bindings.elements) record(checker.getSymbolAtLocation(e.name));
    } else if (ts.isExportDeclaration(node) && isPackage(node.moduleSpecifier)) {
      const clause = node.exportClause;
      if (clause !== undefined && ts.isNamedExports(clause)) {
        for (const e of clause.elements) record(checker.getSymbolAtLocation(e.name));
      } else {
        recordAll(node.moduleSpecifier);
      }
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && isPackage(node.argument.literal)) {
      // `import("pkg").Name`: the named member when there is one, else the whole module.
      const named = node.qualifier === undefined ? undefined : checker.getSymbolAtLocation(node.qualifier);
      if (named !== undefined) record(named);
      else recordAll(node.argument.literal);
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      // `await import("pkg")` hands back the whole module, so the module is what counts:
      // a barrel that re-exports emit code is itself outside the engine surface.
      const specifier = node.arguments[0];
      if (isPackage(specifier)) {
        const module = checker.getSymbolAtLocation(specifier);
        for (const declaration of module?.declarations ?? []) recordFile(declaration.getSourceFile().fileName);
      }
    }
    ts.forEachChild(node, visit);
  };
  for (const file of sources) visit(program.getSourceFile(file)!);
  return [...outside].sort();
}

interface Corpus {
  label: string;
  files: string[];
  /** Copied to `<project>/templates`, where render-helper's gen-time drift gate reads. */
  templates?: string;
}

function inputs(...segments: string[]): string[] {
  const dir = join(FIXTURES, ...segments);
  return readdirSync(dir).sort().map((f) => join(dir, f));
}

const DOORS_DIR = join(FIXTURES, "json-name-conformance", "doors");
/** A model whose JSON names differ from its field names, by `@jsonName`. */
const JSON_NAMES: Corpus = {
  label: "json-names", files: [join(DOORS_DIR, "meta.json")], templates: join(DOORS_DIR, "templates"),
};

/** Shared models that between them make every ejectable generator emit. */
const CORPORA: Corpus[] = [
  JSON_NAMES,
  { label: "fitness", files: [join(FIXTURES, "persistence-conformance", "canonical", "meta.fitness.json")] },
  {
    label: "template-output",
    files: [join(FIXTURES, "template-output-render-conformance", "meta.json")],
    templates: join(FIXTURES, "template-output-render-conformance", "templates"),
  },
  { label: "requirements", files: inputs("requirement-test-identity-conformance", "worked-example", "input") },
  { label: "stored-proc", files: inputs("conformance", "parameter-ref-on-stored-proc", "input") },
  // The grid tier is TypeScript-only, so its model is this port's own fixture.
  { label: "data-grid", files: [join(PACKAGES, "codegen-ts-tanstack", "test", "fixtures", "single-entity.json")] },
  { label: "places", files: inputs("conformance", "place-basic", "input") },
  { label: "llm-call", files: inputs("conformance", "ai-trace-prompt-nested", "input") },
  // Lifecycles, a claimed and an unclaimed transition, and an API with a command and queries.
  { label: "rules", files: [join(FIXTURES, "codegen-noop", "rules", "with", "meta.purchasing.json")] },
  // The same model over the `audit` library's table, which `audit-events` writes to.
  {
    label: "rules-over-audit",
    files: [
      ...["model.yaml", "db.yaml"].map((f) => join(FIXTURES, "..", "library", "audit", f)),
      join(FIXTURES, "codegen-noop", "rules", "with", "meta.purchasing.json"),
    ],
  },
  // The same model over the `iam` library's tables, which `iam-policy` reads.
  {
    label: "rules-over-iam",
    files: [
      ...["model.yaml", "db.yaml"].map((f) => join(FIXTURES, "..", "library", "iam", f)),
      join(FIXTURES, "codegen-noop", "rules", "with", "meta.purchasing.json"),
    ],
  },
];

/**
 * The options a factory cannot be called without, given to the packaged factory and the
 * owned one alike. `shared-model` publishes nothing until it is told what to include.
 */
const FACTORY_OPTIONS: Record<string, unknown> = {
  "shared-model": { name: "shared", include: ["**"], version: "1.0.0" },
};

/** The generators that write for SQLite alone and refuse the Postgres config the rest run under. */
const SQLITE_ONLY: ReadonlySet<string> = new Set(["node-sqlite-queries", "schema-module"]);

/**
 * What a generator needs beside it in the run: `audit-events` writes the hook of the services the
 * run generates, over the entity generator's table module, and refuses a run without them;
 * `screens-pages` writes the pages around the lists that the run generates.
 */
const beside = (name: string): Generator[] => {
  if (name === AUDIT_EVENTS_STABLE_NAME) {
    return [entityFile(), serviceFile({ filter: (e) => e.resolutionKey() !== AUDIT_ENTRY })];
  }
  return name === "screens-pages" ? [tanstackGrid()] : [];
};

/** The key a refusal is recorded under, in place of the files a run would have written. */
const REFUSED = "<refused>";

type Factory = (opts?: unknown) => Generator;
const build = (factory: Factory, name: string): Generator =>
  name in FACTORY_OPTIONS ? factory(FACTORY_OPTIONS[name]) : factory();

/** Run one generator over one corpus the way `meta gen` runs it; the files it wrote. */
async function emit(
  generator: Generator,
  corpus: Corpus,
  projectRoot: string,
  outDir: string,
): Promise<Record<string, string>> {
  const loaded = await new MetaDataLoader().load(corpus.files.map((f) => new FileSource(f)));
  expect(loaded.errors, corpus.label).toEqual([]);
  // A documentation generator writes to the `docs` target (ADR-0034 Amendment 9), declared
  // here at the same directory, so every generator's output is read from one place.
  const settings = {
    outDir, outputLayout: "flat", extStyle: "none", dbImport: "../db",
    dialect: SQLITE_ONLY.has(generator.name) ? "sqlite" : "postgres", targets: { docs: { outDir } },
  } as const;
  try {
    await runGen({
      config: defineConfig({ ...settings, generators: [...beside(generator.name), generator] }),
      metadata: loaded.root,
      projectRoot,
      sourceFiles: corpus.files,
    });
  } catch (e) {
    // A generator may refuse a model (`shared-model` re-reads the source files strictly).
    // The refusal is then what the two sides are compared on: the same words, or a failure.
    return { [REFUSED]: e instanceof Error ? e.message : String(e) };
  }
  const out: Record<string, string> = {};
  for (const file of filesUnder(outDir)) out[relative(outDir, file)] = readFileSync(file, "utf8");
  return out;
}

/**
 * The one difference an owned copy's output is allowed: it imports the HTTP adapter the
 * adopter owns in `codegen/runtime/`, where packaged output imports the package. The
 * formatter orders a package import and a relative one differently, and the longer relative
 * path can wrap a named-import list across lines, so the import block is compared as a set of
 * statements with their whitespace collapsed, and everything after it exactly.
 */
function adapterNeutral(source: string): string {
  const adapter = "@@ADAPTER@@";
  const moved = source
    // Any subpath depth: the service transport's entry is `service/fastify`.
    .replace(new RegExp(`${HTTP_RUNTIME_PACKAGE}(?:/[\\w-]+)+`, "g"), adapter)
    .replace(new RegExp(`(?:\\.\\./)+${OWNED_RUNTIME_DIR}/[\\w-]+/[\\w-]+`, "g"), adapter);
  const IMPORT = /^import [^;]*;\n/gm;
  const oneLine = (stmt: string): string =>
    `${stmt.replace(/\s+/g, " ").replace(/\{ ?/g, "{ ").replace(/,? ?\}/g, " }").trim()}\n`;
  return [...(moved.match(IMPORT) ?? [])].map(oneLine).sort().join("") + moved.replace(IMPORT, "");
}

describe("eject contract — depth", () => {
  const owned = new Map<string, Owned>();

  beforeAll(async () => {
    mkdirSync(WORKSPACE_TMP, { recursive: true });
    for (const entry of catalog) {
      if (!entry.ejectable) continue;
      const root = mkdtempSync(join(WORKSPACE_TMP, "eject-contract-"));
      const result = await ejectGenerator({ cwd: root, name: entry.name });
      owned.set(entry.name, {
        name: entry.name,
        root,
        files: filesUnder(join(root, "codegen")),
        generatorPath: join(root, result.path),
        handsRuntimeOver: (result.runtime?.files ?? []).length > 0,
      });
    }
  });

  afterAll(() => {
    for (const { root } of owned.values()) rmSync(root, { recursive: true, force: true });
  });

  test("the scan counts a type-only import, an inline import type and a dynamic import", () => {
    // The scan is what the assertion below rests on, so it is held to a file whose
    // answer is known: three ways into emit code, and one import of the engine.
    const root = mkdtempSync(join(WORKSPACE_TMP, "eject-contract-probe-"));
    try {
      const probe = join(root, "probe.ts");
      writeFileSync(
        probe,
        [
          'import type { Generator, RequirementTestsOpts } from "@metaobjectsdev/codegen-ts";',
          'export type Row = import("@metaobjectsdev/codegen-ts").RequirementRow;',
          "export type Kept = [Generator, RequirementTestsOpts];",
          'export const load = () => import("@metaobjectsdev/codegen-ts/generators");',
          "",
        ].join("\n"),
      );
      expect(outsideEngineSurface([probe])).toEqual([
        "codegen-ts/src/generators/index.ts",
        "codegen-ts/src/generators/requirement-tests.ts",
        "codegen-ts/src/generators/requirements-view.ts",
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);

  test("an owned copy imports only the engine surface", () => {
    const waiting = pending("depth");
    const problems: string[] = [];
    const scan = engineSurfaceScanner([...owned.values()].flatMap((copy) => copy.files));
    for (const [name, copy] of owned) {
      const actual = scan(copy.files);
      const expected = (waiting.get(name) ?? []).flatMap((p) => p.outside ?? []).sort();
      if (JSON.stringify(actual) === JSON.stringify(expected)) continue;
      if (expected.length === 0) {
        problems.push(
          `${name}: its owned copy imports emit code that stays in the package: ${actual.join(", ")}. ` +
            `Hand it over with the generator; an import of the engine belongs in eject.engineSurface.${PORT}.engine.`,
        );
      } else if (actual.length === 0) {
        problems.push(`${name}: its owned copy is whole now; remove its pending depth entry`);
      } else {
        problems.push(`${name}: pending depth entries list [${expected.join(", ")}], the owned copy imports [${actual.join(", ")}]`);
      }
    }
    for (const name of waiting.keys()) {
      if (!owned.has(name)) problems.push(`${name}: pending depth entry for a generator that is not ejectable`);
    }
    expect(problems).toEqual([]);
  }, 60_000);

  test("every engine surface entry names a real module", () => {
    const stale = SURFACE.engine.filter((m) => !m.includes("*") && !existsSync(join(PACKAGES, m)));
    expect(stale).toEqual([]);
  });

  for (const entry of catalog) {
    if (!entry.ejectable) continue;
    test(`${entry.name}: an unchanged owned copy loads alone and emits what the packaged generator emits`, async () => {
      const copy = owned.get(entry.name)!;
      const module = (await import(copy.generatorPath)) as Record<string, unknown>;
      const factory = module[entry.factoryExport];
      expect(typeof factory, `${copy.generatorPath} exports ${entry.factoryExport}`).toBe("function");
      // The packaged side is the factory an adopter imports, by the name the catalog prints.
      const shipped = ((await import(factoryModuleOf(entry.name)!)) as Record<string, unknown>)[entry.factoryExport];

      let emitted = 0;
      for (const corpus of CORPORA) {
        if (corpus.templates !== undefined) cpSync(corpus.templates, join(copy.root, "templates"), { recursive: true });
        // Same depth under the project root on both sides, so a relative import of the
        // owned adapter is spelled the same way in each.
        const packaged = await emit(
          build(shipped as Factory, entry.name), corpus, copy.root, join(copy.root, "out", corpus.label, "packaged"));
        const mine = await emit(
          build(factory as Factory, entry.name), corpus, copy.root, join(copy.root, "out", corpus.label, "owned"));
        rmSync(join(copy.root, "templates"), { recursive: true, force: true });
        emitted += Object.keys(packaged).filter((path) => path !== REFUSED).length;
        expect(Object.keys(mine).sort(), `${entry.name} over ${corpus.label}`).toEqual(Object.keys(packaged).sort());
        for (const [path, content] of Object.entries(packaged)) {
          const [a, b] = copy.handsRuntimeOver ? [adapterNeutral(content), adapterNeutral(mine[path]!)] : [content, mine[path]!];
          expect(`${path}:\n${b}`, `${entry.name} over ${corpus.label}`).toBe(`${path}:\n${a}`);
        }
      }
      // An empty emit on both sides compares equal and proves nothing.
      expect(emitted, `${entry.name} emitted nothing over ${CORPORA.map((c) => c.label).join(", ")}`).toBeGreaterThan(0);
      proveCase("own/eject");
    });
  }
});

// ---------------------------------------------------------------------------------------
// the copies together
// ---------------------------------------------------------------------------------------

describe("eject contract — copies used together", () => {
  const MODEL = ["entity", "queries", "report-export", "prompt-render", "output-parser"];
  const SERVICE = [...MODEL, "contract-types", "service"];
  // One way to serve the model per set: two of them write the same files.
  const SETS = [[...MODEL, "routes"], [...MODEL, "routes-hono"], [...SERVICE, "service-routes"], [...SERVICE, "service-routes-hono"]];
  // The CLI has no dependency on Hono; the package whose helpers the routes import has one.
  const options: ts.CompilerOptions = {
    ...COMPILER_OPTIONS, paths: { hono: [join(PACKAGES, "runtime-ts", "node_modules", "hono")] },
  };
  const CASE = "copied-generators-compile";
  const { apiPrefix, cases } = JSON.parse(readFileSync(join(DOORS_DIR, "cases.json"), "utf8")) as {
    apiPrefix: string; cases: { name: string }[];
  };

  test("what they write for a model with JSON names compiles", async () => {
    expect(cases.map((c) => c.name)).toContain(CASE);
    for (const names of SETS) {
      const root = mkdtempSync(join(WORKSPACE_TMP, "eject-together-"));
      try {
        const generators: Generator[] = [];
        for (const name of names) {
          const entry = catalog.find((e) => e.name === name)!;
          const { path } = await ejectGenerator({ cwd: root, name });
          const copy = (await import(join(root, path))) as Record<string, Factory>;
          generators.push(copy[entry.factoryExport]!());
        }
        cpSync(JSON_NAMES.templates!, join(root, "templates"), { recursive: true });
        writeFileSync(join(root, "db.ts"), `import { drizzle } from "drizzle-orm/bun-sqlite";\nexport const db = drizzle(":memory:");\n`);
        const { root: metadata, errors } = await new MetaDataLoader().load(JSON_NAMES.files.map((f) => new FileSource(f)));
        expect(errors).toEqual([]);
        const outDir = join(root, "out");
        await runGen({
          config: defineConfig({ outDir, outputLayout: "flat", extStyle: "none", dbImport: "../db", dialect: "sqlite", apiPrefix, generators }),
          metadata, projectRoot: root, sourceFiles: JSON_NAMES.files,
        });
        const written = filesUnder(outDir).filter((f) => f.endsWith(".ts"));
        expect(written.length).toBeGreaterThan(0);
        const faults = ts.getPreEmitDiagnostics(ts.createProgram(written, options))
          .filter((d) => d.file?.fileName.startsWith(`${outDir}/`))
          .map((d) => `${relative(outDir, d.file!.fileName)}: ${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`);
        expect(faults, names.at(-1)!).toEqual([]);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
    proveCase(`json-name-conformance/doors/cases#${CASE}`);
  }, 60_000);
});

// ---------------------------------------------------------------------------------------
// the shared file itself
// ---------------------------------------------------------------------------------------

describe("eject contract — the shared file", () => {
  test("every exemption carries a reason and a ruling", () => {
    for (const [name, spec] of Object.entries(manifest.generators)) {
      if (spec.eject === "full") continue;
      expect(Object.keys(spec.eject).sort(), name).toEqual(["exempt", "ruling"]);
      expect(spec.eject.exempt.trim(), name).not.toBe("");
      expect(spec.eject.ruling.trim(), name).not.toBe("");
    }
  });

  test("every port declares an engine surface", () => {
    expect(Object.keys(manifest.eject.engineSurface).sort()).toEqual([...manifest.ports].sort());
  });

  test("every pending entry is well formed, and listed once", () => {
    const seen = new Set<string>();
    for (const entry of manifest.eject.pending) {
      const where = JSON.stringify(entry);
      expect(Object.keys(entry).filter((key) => key !== "outside").sort(), where)
        .toEqual(["assertion", "gap", "generator", "port"]);
      expect(manifest.ports, where).toContain(entry.port);
      expect(ASSERTIONS as readonly string[], where).toContain(entry.assertion);
      expect(Object.keys(manifest.generators), where).toContain(entry.generator);
      expect(Number.isInteger(entry.gap), where).toBe(true);
      expect(entry.outside !== undefined, where).toBe(entry.assertion === "depth");
      if (entry.outside !== undefined) {
        expect(entry.outside.length, where).toBeGreaterThan(0);
        expect(entry.outside, where).toEqual([...entry.outside].sort());
      }
      // One entry per generator, port and assertion; a depth entry per gap as well.
      const identity = JSON.stringify(
        [entry.generator, entry.port, entry.assertion, entry.outside === undefined ? null : entry.gap]);
      expect(seen.has(identity), `duplicate pending entry: ${where}`).toBe(false);
      seen.add(identity);
    }
  });
});

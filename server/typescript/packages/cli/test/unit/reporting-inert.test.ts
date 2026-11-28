// FR-044 — what a report generates, and what it does not.
//
// Plan 1 registered `dimension.*`, `measure.*`, `segment.*` and `object.report` and gave
// them no output. Plan 2 lowers a report that declares a read-only `source.rdb @kind: view`
// to that view in TypeScript migrate (and so on the agent schema page, `agent/schema.md`, which
// lists the views migrate would create). Plan 3 serves that same report: the TypeScript
// generators emit its keyless read-only surface, and nothing else.
//
// So this file holds two lines. A SOURCELESS report is inert everywhere. A SERVED report
// (`StoreTotals`) adds exactly its read-only files: the entity module (Drizzle view
// binding, Zod read schema, descriptor, allowlists), the list query, the Fastify and Hono
// routes, the names artifact and its barrel export. It adds nothing from the UI tier
// (hooks, grid, grid hook, form), which is off for reports until Plan 5, and every file
// the model without reporting nodes emits is byte-identical, the barrel excepted.
//
// The one UI-tier exception is the list hook (and the `.meta.ts` descriptor it imports):
// the hook generator emits `StoreTotals.hooks.ts` and `StoreTotals.meta.ts`, and no other UI
// generator emits anything for a report.
//
// One catalog generator is held to a different line: `cube-model` (FR-044 Plan 4) writes Cube
// data-model files from the reporting vocabulary on the ENTITIES (`dimension.*`, `measure.*`,
// `segment.filter`), not from a served report. For `without/` it writes nothing; for `with/` it
// writes exactly the cubes in CUBE_MODEL_FILES, whichever reports are served. A report adds to
// a cube only the rollup of a served one (here StoreTotals), and a selection that matches no
// entity with that vocabulary gets no cube at all.
//
// The contract emitters (FR-022) follow the served line in their own shapes: `contract-schema`
// adds the report's one schema file, and `openapi`, one document for the whole model, gains the
// report's one list path and its three schemas, which the test reads from the parsed document.
//
// The model pair lives in fixtures/codegen-noop/reporting/ and is shared with the other
// four ports' copies of this test. `with/` carries a report that declares a read-only
// `source.rdb @kind: view` (R5 allows one): that is the case that once leaked in C#, where
// it emitted a keyless DbSet, a GET route and a filter allowlist for an object with no fields.
//
// The documentation generators document reports since Plan 3 (Table G), and the last describe states the
// difference exactly: a model page and a site page for every report, served or not; a
// "Reporting" section on each entity that declares reporting nodes; one api unit, for the
// served report alone; the schema page's one view entry; one section in `agent/ui.md` for
// the served report's list hook. Everything else is byte-identical.

import { describe, test, expect, beforeAll } from "bun:test";
import { mkdtempSync, mkdirSync, copyFileSync, rmSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { isMetaSource, isReadOnlySource, loadUris, OBJECT_SUBTYPE_REPORT, type MetaObject, type MetaRoot } from "@metaobjectsdev/metadata";
import {
  runGen, makeRenderContext, buildPkMap, buildRelationMap, buildProjectionViews,
  type AgentSchemaInput, type GenContext, type Generator, type MetaobjectsGenConfig,
  type SchemaColumnLike,
} from "@metaobjectsdev/codegen-ts";
import { agentDocsFile, apiDocsFile, prismaSchemaFile } from "@metaobjectsdev/codegen-ts/generators";
import {
  buildExpectedSchema, buildExpectedSchemaWithProvenance, columnTypeSql, diff, qualifiedDbName,
  type SchemaSnapshot,
} from "@metaobjectsdev/migrate-ts";
import { composeCatalog } from "../../src/lib/catalog.js";
import { run as runCli } from "../../src/index.js";

/** Whether `o` is read from a view (a served report is). */
const readsAView = (o: MetaObject): boolean => o.children().some((c) => isMetaSource(c) && isReadOnlySource(c));

/**
 * The generator a catalog entry stands for, as this file runs it. `prisma-schema` refuses a
 * served report (ERR_PRISMA_READ_ONLY_SOURCE): a Prisma schema cannot create its view, which a
 * Prisma app creates in a Prisma migration. So it runs here as such an app wires it, over the
 * table-backed objects; the refusal itself is asserted on its own below.
 */
function factoryOf(name: string, entry: { factory: () => Generator }): Generator {
  return name === "prisma-schema" ? prismaSchemaFile({ filter: (o) => !readsAView(o) }) : entry.factory();
}

// test/unit → cli → packages → typescript → server → repo root
const REPO_ROOT = resolve(import.meta.dir, "..", "..", "..", "..", "..", "..");
const MODELS = join(REPO_ROOT, "fixtures", "codegen-noop", "reporting");
const GEN_STATE = ".gen-state";

async function load(variant: "with" | "without"): Promise<MetaRoot> {
  const file = join(MODELS, variant, "meta.shop.json");
  const result = await loadUris([pathToFileURL(file).href]);
  if (result.errors.length > 0) {
    throw new Error(`${file} did not load:\n${result.errors.map((e) => e.message).join("\n")}`);
  }
  return result.root;
}

function walkFiles(root: string, dir = root): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const abs = join(dir, entry);
    if (statSync(abs).isDirectory()) out.push(...walkFiles(root, abs));
    else out.push(relative(root, abs));
  }
  return out.sort();
}

/** What one generator set emits for a model: project-relative path → contents, or the
 *  error text when the run threw (a throw must be identical with and without, too). */
async function emit(metadata: MetaRoot, generators: Generator[]): Promise<Record<string, string>> {
  const root = mkdtempSync(join(tmpdir(), "reporting-inert-"));
  const config: MetaobjectsGenConfig = {
    outDir: "src/generated",
    outputLayout: "flat",
    extStyle: "js",
    dialect: "postgres",
    dbImport: "../db",
    // The documentation generators write to the `docs` target (ADR-0034 Amendment 9); it is
    // the code's directory here, so every generator's output is read back from one tree.
    targets: { docs: { outDir: "src/generated" } },
    generators,
  };
  try {
    // A real write, not a dry run: a dry run reports paths only, and the claim is
    // byte-identical CONTENT.
    await runGen({ config, metadata, projectRoot: root, genStateDir: join(root, GEN_STATE) });
    const files: Record<string, string> = {};
    for (const rel of walkFiles(root)) {
      if (rel.split(sep)[0] === GEN_STATE) continue;
      files[rel] = readFileSync(join(root, rel), "utf8");
    }
    return files;
  } catch (e) {
    return { "<threw>": e instanceof Error ? e.message : String(e) };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

let withReporting: MetaRoot;
let withoutReporting: MetaRoot;

beforeAll(async () => {
  withReporting = await load("with");
  withoutReporting = await load("without");
});

/** Table E, TypeScript: the files a served report adds, by the catalog generator that
 *  writes them. A generator that is not listed adds none. */
const OUT = "src/generated";
const SERVED_REPORT_FILES: Readonly<Record<string, readonly string[]>> = {
  entity: [`${OUT}/StoreTotals.ts`],
  names: [`${OUT}/StoreTotals.names.ts`],
  queries: [`${OUT}/StoreTotals.queries.ts`],
  routes: [`${OUT}/StoreTotals.routes.ts`],
  "routes-hono": [`${OUT}/StoreTotals.routes.hono.ts`],
  // The list hook, and the DB-free descriptor module it imports.
  hooks: [`${OUT}/StoreTotals.hooks.ts`, `${OUT}/StoreTotals.meta.ts`],
  // The export spec for the report's list route, and the project's one shared writer module.
  "report-export": [`${OUT}/StoreTotals.export.ts`, `${OUT}/report-export-writers.ts`],
  "contract-schema": [`${OUT}/schemas/acme/shop/StoreTotals.schema.json`],
  // The report's list operation (ADR-0067 layer 4); the package index and the transports grow
  // by it (SERVICE_GROWS below).
  service: [`${OUT}/acme/shop/service/listStoreTotals.ts`],
};
/**
 * The package-wide service files a served report changes: the service index gains its list
 * operation and wire mapper, and each transport its list route and its `405` write routes.
 */
const SERVICE_GROWS: Readonly<Record<string, readonly string[]>> = {
  service: [`${OUT}/acme/shop/service/index.ts`],
  "service-routes": [`${OUT}/acme/shop/transport/fastify.ts`],
  "service-routes-hono": [`${OUT}/acme/shop/transport/hono.ts`],
};
/**
 * FR-044 Plan 4: the files `cube-model` writes for `with/`, and none for `without/`. It writes
 * them from the entity vocabulary, not from a served report, so they sit apart from the table
 * above. Worked out by hand from the plan's Table A and Table E, then pinned:
 *   Purchase       declares dimensions, measures and a segment: an entity cube. It also holds
 *                  StoreTotals's rollup (the one served report); the two sourceless reports add
 *                  nothing to it or to WorkoutEvent.
 *   WorkoutEvent   declares a dimension, measures and a segment: an entity cube.
 *   Program        declares none, but Purchase's `programTitle` and `programCreatedAt` read
 *                  its fields through `@via Purchase.program`: a join-target cube.
 * No alias cube: Purchase has one to-one hop onto Program, not two.
 */
const CUBE_MODEL_FILES: readonly string[] = [
  `${OUT}/model/cubes/Program.yml`,
  `${OUT}/model/cubes/Purchase.yml`,
  `${OUT}/model/cubes/WorkoutEvent.yml`,
];
/** What each catalog generator adds for `with/`. A generator that is not listed adds none. */
const ADDED_FOR_WITH: Readonly<Record<string, readonly string[]>> = {
  ...SERVED_REPORT_FILES,
  "cube-model": CUBE_MODEL_FILES,
};
/** The one existing file a served report changes: it gains the report's export line. */
const BARREL = `${OUT}/index.ts`;
/** The agent UI page, which `agent-docs` writes when the run also wires the client tier. It
 *  is one page for the whole model, so a served report adds its section to it. */
const AGENT_UI_PAGE = `${OUT}/agent/ui.md`;
/** The model-only schema page (no dialect in this run): a served report adds its view. */
const AGENT_SCHEMA_PAGE = `${OUT}/agent/schema.md`;
/** The OpenAPI document, one for the whole model, so a served report adds to it. */
const OPENAPI_DOC = `${OUT}/openapi.json`;
/** The client UI generators that emit NOTHING for a report: a report has a list hook and no
 *  grid, grid hook or form. */
const UI_TIER = ["grid", "grid-hook", "form"] as const;
/** `ProgramCatalogue` declares `@spine` and lists `programKey`, a dimension reached by
 *  `@via`; `avgDaysPerStarter` declares `@default`. Sourceless, so still inert. */
const SOURCELESS_REPORTS = ["ProgramEngagement", "DailyRevenue", "ProgramCatalogue"] as const;

/** Assert `actual` is `expected` plus exactly `added`, with every shared file
 *  byte-identical except the barrel and any whole-model page named in `grows`. */
function expectOnlyAdds(
  expected: Record<string, string>,
  actual: Record<string, string>,
  added: readonly string[],
  grows: readonly string[] = [],
): void {
  expect(Object.keys(actual).filter((p) => !(p in expected)).sort()).toEqual([...added].sort());
  expect(Object.keys(expected).filter((p) => !(p in actual))).toEqual([]);
  for (const [path, content] of Object.entries(expected)) {
    if (path === BARREL || grows.includes(path)) continue;
    expect({ path, content: actual[path] }).toEqual({ path, content });
  }
  // Nothing at all for a sourceless report, in any file name.
  for (const name of SOURCELESS_REPORTS) {
    expect(Object.keys(actual).filter((p) => p.includes(name))).toEqual([]);
  }
}

/** A module's lines after its import block (the last line ending an import, `... from "x";`). */
function bodyOf(source: string): string[] {
  const lines = source.split("\n");
  let last = -1;
  lines.forEach((l, i) => { if (/^(import .*|\} )from "[^"]+";$/.test(l)) last = i; });
  return lines.slice(last + 1);
}

interface OpenApiDoc {
  paths: Record<string, unknown>;
  components: { schemas: Record<string, unknown> };
}

/** The OpenAPI document moves by the served report's list path and its three schemas alone:
 *  everything else in it is unchanged, and a sourceless report appears nowhere. */
function expectOpenApiAddsOnlyTheServedReport(before: string, after: string): void {
  const was = JSON.parse(before) as OpenApiDoc;
  const now = JSON.parse(after) as OpenApiDoc;
  expect(Object.keys(now.paths).filter((p) => !(p in was.paths))).toEqual(["/store_totals"]);
  expect(Object.keys(now.components.schemas).filter((s) => !(s in was.components.schemas)).sort())
    .toEqual(["StoreTotals", "StoreTotalsList", "StoreTotalsPage"]);
  for (const [path, item] of Object.entries(was.paths)) expect(now.paths[path]).toEqual(item);
  for (const [name, schema] of Object.entries(was.components.schemas)) {
    expect(now.components.schemas[name]).toEqual(schema);
  }
  for (const name of SOURCELESS_REPORTS) expect(after).not.toContain(name);
}

describe("FR-044 a sourceless report is inert; a served report emits exactly its read-only files", () => {
  test("the with-model really carries the vocabulary (else every check below is vacuous)", () => {
    const reports = withReporting.objects().filter((o) => o.subType === OBJECT_SUBTYPE_REPORT);
    expect(reports.map((o) => o.name).sort()).toEqual(["DailyRevenue", "ProgramCatalogue", "ProgramEngagement", "StoreTotals"]);
    expect(withoutReporting.objects().some((o) => o.subType === OBJECT_SUBTYPE_REPORT)).toBe(false);
  });

  const catalog = composeCatalog();

  test("every generator named in the expected-files table is in the catalog", () => {
    // A renamed catalog entry would otherwise turn its row into dead text and its
    // generator into one that is expected to add nothing.
    for (const name of [...Object.keys(ADDED_FOR_WITH), "barrel", ...UI_TIER]) {
      expect(Object.keys(catalog)).toContain(name);
    }
  });

  // The documentation generators document every report, served or not, so they do not add
  // "exactly the served report's files": what they add is stated page by page by the last
  // describe in this file, which drives them as `meta gen` does.
  const codeCatalog = Object.entries(catalog).filter(([, entry]) => entry.layer !== "docs");

  for (const [name, entry] of codeCatalog) {
    test(`generator "${name}" adds exactly the served report's files and changes nothing else`, async () => {
      const expected = await emit(withoutReporting, [factoryOf(name, entry)]);
      const actual = await emit(withReporting, [factoryOf(name, entry)]);
      if ("<threw>" in expected) {
        // Cannot run from a bare model (pinned by name below): the same throw both ways.
        expect(actual).toEqual(expected);
        return;
      }
      expectOnlyAdds(expected, actual, ADDED_FOR_WITH[name] ?? [], [OPENAPI_DOC, ...(SERVICE_GROWS[name] ?? [])]);
      for (const path of SERVICE_GROWS[name] ?? []) {
        // A served report's service code names it, and it moves nothing it had: past the
        // imports (which gain the report's names and helpers), every line of the file is still
        // there, in order.
        expect(actual[path]).toContain("StoreTotals");
        const before = bodyOf(expected[path]!);
        let kept = 0;
        for (const line of bodyOf(actual[path]!)) if (line === before[kept]) kept++;
        expect(kept).toBe(before.length);
      }
      if (name === "openapi") expectOpenApiAddsOnlyTheServedReport(expected[OPENAPI_DOC]!, actual[OPENAPI_DOC]!);
      if (name === "barrel") {
        // The barrel is the one shared file that moves, and it moves by the report's
        // export alone: every line it had is still there, in order.
        const before = expected[BARREL]!.split("\n");
        const after = actual[BARREL]!.split("\n");
        const addedLines = after.filter((l) => !before.includes(l));
        expect(addedLines.length).toBeGreaterThan(0);
        for (const l of addedLines) expect(l).toContain("StoreTotals");
        expect(after.filter((l) => before.includes(l))).toEqual(before);
      } else if (BARREL in expected) {
        expect(actual[BARREL]).toBe(expected[BARREL]!);
      }
    });
  }

  for (const name of UI_TIER) {
    test(`UI-tier generator "${name}" emits no file for any report`, async () => {
      const actual = await emit(withReporting, [catalog[name]!.factory()]);
      expect(actual["<threw>"]).toBeUndefined();
      // Not vacuous for the form: it emits for the entities beside the reports.
      // The two grid generators emit only for an object with a `layout.dataGrid`, which
      // nothing in this model declares, so for them this run shows only that nothing
      // leaks; their gate (`servesClientTier`) is asserted directly in codegen-ts and
      // codegen-ts-tanstack.
      if (name === "form") {
        expect(Object.keys(actual).some((p) => p.includes("Program"))).toBe(true);
      }
      expect(Object.keys(actual).filter((p) => p.includes("StoreTotals"))).toEqual([]);
    });
  }

  describe("cube-model writes from the entity vocabulary, not from a served report", () => {
    const cubeModel = (): Generator => catalog["cube-model"]!.factory();

    test("a model without the vocabulary gets no file, and no error", async () => {
      expect(await emit(withoutReporting, [cubeModel()])).toEqual({});
    });

    test("the model with it gets exactly the cubes Table A names, nothing from the reports' own names", async () => {
      const actual = await emit(withReporting, [cubeModel()]);
      expect(Object.keys(actual).sort()).toEqual([...CUBE_MODEL_FILES]);
      for (const name of SOURCELESS_REPORTS) {
        expect(Object.values(actual).filter((text) => text.includes(name))).toEqual([]);
      }
    });

    test("the served report is a rollup on its @from cube; the sourceless reports are not", async () => {
      const purchase = (await emit(withReporting, [cubeModel()]))[`${OUT}/model/cubes/Purchase.yml`]!;
      expect(purchase).toContain("pre_aggregations:\n      - name: StoreTotals\n        type: rollup");
      expect(purchase.match(/type: rollup/g)).toHaveLength(1);
    });

    test("the join-target cube holds only the key and the members a @via reads, and is not public", async () => {
      const program = (await emit(withReporting, [cubeModel()]))[`${OUT}/model/cubes/Program.yml`]!;
      expect(program).toContain("public: false");
      expect(program.match(/^      - name: /gm)).toHaveLength(3); // id, title, createdAt
      expect(program).not.toContain("measures:");
    });

    test("the defaulted ratio is written with its @default, whichever report lists it", async () => {
      // `avgDaysPerStarter` declares `@default: 0`; it is a measure of the WorkoutEvent cube, so it
      // is written though only a sourceless report lists it. A ratio's default wraps its quotient.
      const workoutEvent = (await emit(withReporting, [cubeModel()]))[`${OUT}/model/cubes/WorkoutEvent.yml`]!;
      expect(workoutEvent).toContain(
        "      - name: avgDaysPerStarter\n" +
          "        sql: 'COALESCE(CAST({daysEngaged} AS NUMERIC) / NULLIF({starters}, 0), 0)'\n" +
          "        type: number\n",
      );
    });

    test("a report leaves one trace: the name of the served report, once, in its @from cube", async () => {
      const actual = await emit(withReporting, [cubeModel()]);
      const traces = Object.entries(actual).map(([path, text]) => [path, text.split("StoreTotals").length - 1] as const);
      expect(traces.filter(([, n]) => n > 0)).toEqual([[`${OUT}/model/cubes/Purchase.yml`, 1]]);
    });
  });

  test("prisma-schema refuses a served report, and a sourceless one changes nothing", async () => {
    const refused = await emit(withReporting, [prismaSchemaFile()]);
    expect(refused["<threw>"]).toContain("ERR_PRISMA_READ_ONLY_SOURCE");
    expect(refused["<threw>"]).toContain("StoreTotals");
    // Without the served report the sourceless ones are inert: the same schema, byte for byte.
    const onlySourceless = (o: MetaObject): boolean => o.subType !== OBJECT_SUBTYPE_REPORT || !readsAView(o);
    const without = await emit(withoutReporting, [prismaSchemaFile({ filter: onlySourceless })]);
    const withSourceless = await emit(withReporting, [prismaSchemaFile({ filter: onlySourceless })]);
    expect(withSourceless).toEqual(without);
  });

  test("exactly these generators cannot run from a bare model — the list may only shrink", async () => {
    // Each is compared above on its error message alone, which proves nothing about its
    // output. Pinned by name so a generator that starts throwing cannot drop out silently.
    //   shared-model  needs a `files` selection `meta gen` supplies at run time
    const threw: string[] = [];
    for (const [name, entry] of codeCatalog) {
      if ("<threw>" in (await emit(withoutReporting, [factoryOf(name, entry)]))) threw.push(name);
    }
    expect(threw.sort()).toEqual(["shared-model"]);
  });

  test("every runnable generator in ONE run adds exactly the Table E list (barrels see the whole suite)", async () => {
    // A generator that cannot run from a bare model (shared-model needs a `files`
    // selection) throws in both variants above, which is equal and so passes; it would
    // sink the whole combined run, so it sits this one out.
    //
    // The documentation generators sit it out too, all but `agent-docs`, whose UI page this
    // test reads: what reports change in the model pages, the api reference and the site is
    // stated exactly, page by page, by the last describe in this file.
    const runnable: string[] = [];
    for (const [name, entry] of Object.entries(catalog)) {
      if (entry.layer === "docs" && name !== "agent-docs") continue;
      const alone = await emit(withoutReporting, [factoryOf(name, entry)]);
      if (!("<threw>" in alone)) runnable.push(name);
    }
    const suite = (): Generator[] => runnable.map((n) => factoryOf(n, catalog[n]!));
    const expected = await emit(withoutReporting, suite());
    const actual = await emit(withReporting, suite());
    expect(expected["<threw>"]).toBeUndefined();
    expect(actual["<threw>"]).toBeUndefined();
    expect(Object.keys(expected).length).toBeGreaterThan(10);
    expectOnlyAdds(expected, actual, Object.values(ADDED_FOR_WITH).flat(), [AGENT_UI_PAGE, AGENT_SCHEMA_PAGE, OPENAPI_DOC, ...Object.values(SERVICE_GROWS).flat()]);
    // The agent UI page moves by the served report's section alone: every line it had is
    // still there, in order, and the section names the report.
    const before = expected[AGENT_UI_PAGE]!.split("\n");
    const after = actual[AGENT_UI_PAGE]!.split("\n");
    let kept = 0;
    for (const line of after) if (line === before[kept]) kept++;
    expect(kept).toBe(before.length);
    expect(after.filter((l) => !before.includes(l)).join("\n")).toContain("StoreTotals");
    for (const name of SOURCELESS_REPORTS) expect(actual[AGENT_UI_PAGE]).not.toContain(name);
    // The schema page gains the served report's view, and nothing names a sourceless one.
    expect(actual[AGENT_SCHEMA_PAGE]).toContain("`v_store_totals`");
    expect(expected[AGENT_SCHEMA_PAGE]).not.toContain("v_store_totals");
    for (const name of SOURCELESS_REPORTS) expect(actual[AGENT_SCHEMA_PAGE]).not.toContain(name);
    // In the full suite the barrel re-exports the report's modules.
    expect(actual[BARREL]).toContain("StoreTotals");
    expect(expected[BARREL]).not.toContain("StoreTotals");
  });
});

describe("FR-044 a selection of only reports", () => {
  // Documentation is left out: what a report changes in the pages is stated by the last
  // describe in this file, and the pages describe the whole model whatever the selection.
  const allGenerators = (): Generator[] =>
    Object.values(composeCatalog())
      .filter((e) => e.name !== "shared-model" && e.layer !== "docs")
      .map((e) => factoryOf(e.name, e));
  const run = async (entityFilter: string[]) => {
    const root = mkdtempSync(join(tmpdir(), "reporting-inert-only-"));
    try {
      return await runGen({
        config: { outDir: "src/generated", outputLayout: "flat", extStyle: "js", dialect: "postgres", dbImport: "../db", generators: allGenerators() },
        metadata: withReporting,
        projectRoot: root,
        genStateDir: join(root, GEN_STATE),
        entityFilter,
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  };

  test("only sourceless reports: warns that there is nothing to generate, like an empty selection", async () => {
    const result = await run([...SOURCELESS_REPORTS]);
    expect(result.files).toEqual([]);
    expect(result.warnings.some((w) => w.startsWith("No entities to generate") && w.includes("object.report"))).toBe(true);
  });

  test("a served report among them generates, and only for itself", async () => {
    const result = await run(["DailyRevenue", "ProgramCatalogue", "ProgramEngagement", "StoreTotals"]);
    expect(result.warnings.some((w) => w.startsWith("No entities to generate"))).toBe(false);
    const names = result.files.map((f) => f.path.split(sep).pop()!);
    for (const file of Object.values(SERVED_REPORT_FILES).flat()) {
      expect(names).toContain(file.split("/").pop()!);
    }
    for (const name of SOURCELESS_REPORTS) {
      expect(names.filter((n) => n.includes(name))).toEqual([]);
    }
    // A report is never an entity of its own to cube: its rollup rides with its @from cube,
    // and a selection that names no entity with the vocabulary writes no cube file.
    expect(names.filter((n) => n.endsWith(".yml"))).toEqual([]);
  });

  test("a selection that matches an entity with the vocabulary writes that cube and the cubes it reaches", async () => {
    const result = await run(["Purchase"]);
    const cubes = result.files.map((f) => f.path.split(sep).join("/")).filter((p) => p.endsWith(".yml"));
    // Purchase's own, and Program's (a @via on Purchase adds members to it); not WorkoutEvent's.
    expect(cubes.map((p) => p.slice(p.lastIndexOf("/") + 1)).sort()).toEqual(["Program.yml", "Purchase.yml"]);
  });
});

describe("FR-044 a sourceless report is inert in migrate; a view-backed report proposes exactly its view", () => {
  test("the expected postgres schemas differ by exactly v_store_totals, and diff() proposes exactly that view", async () => {
    const views = (m: MetaRoot) => buildProjectionViews(m, { dialect: "postgres" });
    const withSchema: SchemaSnapshot = buildExpectedSchema(withReporting, { dialect: "postgres", views: views(withReporting) });
    const withoutSchema: SchemaSnapshot = buildExpectedSchema(withoutReporting, { dialect: "postgres", views: views(withoutReporting) });

    // Only StoreTotals declares a view; ProgramEngagement and DailyRevenue are sourceless.
    expect(withoutSchema.views).toEqual([]);
    expect(withSchema.views.map((v) => v.name)).toEqual(["v_store_totals"]);
    // Everything else is the same: the tables do not move.
    expect(withSchema.tables).toEqual(withoutSchema.tables);

    // Live DB = the model without reporting nodes; metadata = the model with them.
    const forward = await diff({ expected: withSchema, actual: withoutSchema });
    expect(forward.changes.map((c) => [c.kind, c.kind === "create-view" ? c.view.name : undefined])).toEqual([
      ["create-view", "v_store_totals"],
    ]);
    // And from an empty database, the report adds exactly that one view to what the entities need.
    const empty: SchemaSnapshot = { tables: [], views: [] };
    const fromEmptyWith = await diff({ expected: withSchema, actual: empty });
    const fromEmptyWithout = await diff({ expected: withoutSchema, actual: empty });
    expect(fromEmptyWith.changes.filter((c) => c.kind !== "create-view")).toEqual(
      fromEmptyWithout.changes.filter((c) => c.kind !== "create-view"),
    );
    expect(fromEmptyWith.changes.filter((c) => c.kind === "create-view")).toHaveLength(1);
  });
});

describe("FR-044 the documentation generators differ by exactly the report pages, the Reporting sections and one api unit", () => {
  /** Run the model, requirements and site generators over a project holding one variant,
   *  each into a target of its own, and read back everything written. The project directory
   *  has the SAME basename for both variants: the site stamps it into every page title. */
  async function docsOutput(variant: "with" | "without"): Promise<Record<string, string>> {
    const parent = mkdtempSync(join(tmpdir(), "reporting-inert-docs-"));
    const root = join(parent, "shop");
    try {
      mkdirSync(join(root, "metaobjects"), { recursive: true });
      copyFileSync(join(MODELS, variant, "meta.shop.json"), join(root, "metaobjects", "meta.shop.json"));
      // The agent pages are driven directly below, with the UI tier wired. Run through
      // `meta gen` itself, so the metadata loads as a project's does (a page's **Source:** line
      // names the file relative to its source root, the same in both variants).
      writeFileSync(
        join(root, "metaobjects.config.ts"),
        `import { defineConfig } from "@metaobjectsdev/codegen-ts";
import { docsFile, docsSiteFile, requirementsFile } from "@metaobjectsdev/codegen-ts/generators";
export default defineConfig({
  outDir: "src/generated",
  outputLayout: "flat",
  extStyle: "js",
  dialect: "postgres",
  dbImport: "../db",
  targets: {
    out: { outDir: "out" },
    "out--requirements": { outDir: "out--requirements" },
    "out--site": { outDir: "out--site" },
  },
  generators: [
    docsFile({ target: "out" }),
    requirementsFile({ target: "out" }),
    requirementsFile({ target: "out--requirements" }),
    // The classic site, whose pages this diff is stated against; the explorer's report
    // pages are covered in docs-site's explorer-site.test.ts.
    docsSiteFile({ target: "out--site", site: "classic" }),
  ],
});
`,
        "utf8",
      );
      expect(await runCli(["gen", "--format", "json", "--cwd", root])).toBe(0);
      const files: Record<string, string> = {};
      for (const rel of walkFiles(root)) {
        const top = rel.split(sep)[0];
        if (top === "metaobjects" || top === ".metaobjects" || top === "metaobjects.config.ts") continue;
        files[rel.split(sep).join("/")] = readFileSync(join(root, rel), "utf8");
      }
      return files;
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  }

  const REPORTS = ["DailyRevenue", "ProgramCatalogue", "ProgramEngagement", "StoreTotals"] as const;
  /** The entities that declare dimensions, measures or segments in the with-model. */
  const REPORTING_ENTITIES = ["Purchase", "WorkoutEvent"] as const;
  const SITE = "out--site/site";
  const SITE_PKG = `${SITE}/acme/shop`;

  /** The lines of `after` that are not the next unmatched line of `before`: what was
   *  inserted. Throws when `before` is not a subsequence of `after`, i.e. when a line
   *  was removed or rewritten rather than added. */
  function insertedLines(before: string, after: string): string[] {
    const want = before.split("\n");
    const added: string[] = [];
    let i = 0;
    for (const line of after.split("\n")) {
      if (i < want.length && line === want[i]) i++;
      else added.push(line);
    }
    if (i !== want.length) throw new Error(`a line was removed or rewritten: ${JSON.stringify(want[i])}`);
    return added;
  }

  test("model pages: a page per report, a Reports index list, a Reporting section on Purchase and WorkoutEvent", async () => {
    const expected = await docsOutput("without");
    const actual = await docsOutput("with");
    const model = (files: Record<string, string>): string[] =>
      Object.keys(files).filter((p) => p.startsWith("out/"));

    expect(model(actual).filter((p) => !(p in expected))).toEqual(REPORTS.map((n) => `out/acme/shop/${n}.md`));
    expect(model(expected).filter((p) => !(p in actual))).toEqual([]);

    // A served report names its view; a sourceless one says it is not served (answer 7).
    expect(actual["out/acme/shop/StoreTotals.md"]).toContain("**View:** `v_store_totals`");
    for (const name of SOURCELESS_REPORTS) {
      expect(actual[`out/acme/shop/${name}.md`]).toContain("**View:** Not served: declares no view source");
    }

    for (const path of model(expected)) {
      const before = expected[path]!;
      const after = actual[path]!;
      if (path === "out/README.md") {
        // The index gains the Reports list and nothing else: no entity entry and no
        // diagram line moves.
        expect(insertedLines(before, after)).toEqual(["## Reports", "", ...REPORTS.map((n) => `- [${n}](./acme/shop/${n}.md)`), ""]);
      } else if (REPORTING_ENTITIES.some((e) => path === `out/acme/shop/${e}.md`)) {
        // The page is what it was, with the Reporting section appended.
        expect(after.startsWith(before + "\n## Reporting\n")).toBe(true);
      } else {
        expect({ path, content: after }).toEqual({ path, content: before });
      }
    }
  });

  test("requirements output is identical", async () => {
    const expected = await docsOutput("without");
    const actual = await docsOutput("with");
    const other = (files: Record<string, string>): Record<string, string> =>
      Object.fromEntries(Object.entries(files).filter(([p]) => !p.startsWith("out/") && !p.startsWith(`${SITE}/`)));
    expect(other(actual)).toEqual(other(expected));
  });

  test("site: a page per report, the Reporting sections, and no page lost", async () => {
    const expected = await docsOutput("without");
    const actual = await docsOutput("with");
    const site = (files: Record<string, string>): string[] =>
      Object.keys(files).filter((p) => p.startsWith(`${SITE}/`));
    expect(site(expected).some((p) => p.endsWith(".html"))).toBe(true);

    expect(site(actual).filter((p) => !(p in expected))).toEqual(REPORTS.map((n) => `${SITE_PKG}/${n}.html`));
    expect(site(expected).filter((p) => !(p in actual))).toEqual([]);

    expect(actual[`${SITE_PKG}/StoreTotals.html`]).toContain("<code>v_store_totals</code>");
    for (const name of SOURCELESS_REPORTS) {
      expect(actual[`${SITE_PKG}/${name}.html`]).toContain("Not served: declares no view source");
    }
    for (const name of REPORTING_ENTITIES) {
      expect(actual[`${SITE_PKG}/${name}.html`]).toContain('id="s-reporting"');
      expect(expected[`${SITE_PKG}/${name}.html`]).not.toContain('id="s-reporting"');
    }
    // An entity with no reporting nodes changes by its sidebar alone: the four report
    // links, in the package it shares with them.
    const added = insertedLines(expected[`${SITE_PKG}/Program.html`]!, actual[`${SITE_PKG}/Program.html`]!);
    expect(added.length).toBe(REPORTS.length);
    for (const [i, name] of REPORTS.entries()) expect(added[i]).toContain(`${name}.html`);
    // The stylesheet and script are the same bytes either way.
    for (const asset of [`${SITE}/assets/site.css`, `${SITE}/assets/site.js`]) {
      expect(actual[asset]).toBe(expected[asset]!);
    }
  });

  /** The GenContext `meta gen` builds, with a full generator suite wired: the Hono
   *  routes and the UI tier both on, so every page that keys off them is rendered. */
  const docsCtx = (metadata: MetaRoot): GenContext => ({
    entities: metadata.objects(),
    loadedRoot: metadata,
    matches: () => true,
    config: {
      outDir: "docs", extStyle: "none", dbImport: "", dialect: "postgres", outputLayout: "flat",
      includeHonoRoutes: true, includeUiTier: true,
    } as never,
    renderContext: makeRenderContext({
      dialect: "postgres", loadedRoot: metadata, outDir: "docs", dbImport: "", apiPrefix: "/api",
      pkMap: buildPkMap(metadata), relationMap: buildRelationMap(metadata),
    }),
    projectRoot: MODELS,
    warn: () => {},
  });

  const compare = (expected: Record<string, string>, actual: Record<string, string>): void => {
    expect(Object.keys(actual)).toEqual(Object.keys(expected));
    expect(actual).toEqual(expected);
  };

  test("the api surface gains one unit, for the served report: its row model, list query and GET", async () => {
    // Driven with the GenContext `meta gen` builds, Hono routes and the UI tier wired.
    const api = async (metadata: MetaRoot): Promise<Record<string, string>> => {
      const out: Record<string, string> = {};
      for (const f of await apiDocsFile({ subDir: "api" }).generate(docsCtx(metadata))) out[f.path] = f.content;
      return out;
    };
    const expected = await api(withoutReporting);
    expect(Object.keys(expected).length).toBeGreaterThan(2);
    const actual = await api(withReporting);

    // One new page, and no page for a report that is not served (answer 7).
    expect(Object.keys(actual).filter((p) => !(p in expected))).toEqual(["api/acme/shop/StoreTotals.md"]);
    expect(Object.keys(expected).filter((p) => !(p in actual))).toEqual([]);

    // Answer 6: the unit is the row model, the list query function and GET <served path>
    // (once per wired route surface). No by-id, no write, no schema, no hook.
    const page = actual["api/acme/shop/StoreTotals.md"]!;
    expect(page.split("\n").filter((l) => l.startsWith("### "))).toEqual([
      "### `interface StoreTotals`",
      "### `listStoreTotals(db: Db, opts?: { limit?: number; offset?: number }): Promise<StoreTotals[]>`",
      "### `GET /api/store_totals`",
      "### `GET /api/store_totals`",
    ]);
    expect(page).not.toMatch(/\buse[A-Z]\w*/);

    // Every other page is byte-identical, bar the two indexes, which gain the report's
    // entry and lose nothing.
    for (const [path, before] of Object.entries(expected)) {
      const after = actual[path]!;
      if (path === "api/README.md" || path === "api/AGENT-API.md") {
        const added = after.split("\n").filter((l) => !before.split("\n").includes(l));
        expect(added.length).toBeGreaterThan(0);
        for (const l of added) expect(l).toContain("StoreTotals");
        for (const name of SOURCELESS_REPORTS) expect(after).not.toContain(name);
        continue;
      }
      expect({ path, content: after }).toEqual({ path, content: before });
    }
  });

  test("the agent surface differs only by the schema page's v_store_totals view, with the UI tier wired", async () => {
    // The schema input is built exactly as lib/agent-schema.ts builds it for postgres.
    const agent = async (metadata: MetaRoot): Promise<Record<string, string>> => {
      const dialect = "postgres" as const;
      const built = buildExpectedSchemaWithProvenance(metadata, {
        dialect,
        views: buildProjectionViews(metadata, { dialect }),
      });
      const schema: AgentSchemaInput = {
        dialect,
        tables: built.snapshot.tables,
        views: built.snapshot.views,
        provenance: built.provenance,
        columnType: (c: SchemaColumnLike) => columnTypeSql(c as never, dialect),
        qualify: qualifiedDbName,
        migrate: true,
      };
      const out: Record<string, string> = {};
      const files = await agentDocsFile({ schema }).generate(docsCtx(metadata));
      for (const f of files) out[f.path] = f.content;
      return out;
    };
    const expected = await agent(withoutReporting);
    // ui.md is the page that leaked a view-backed report; it must actually be rendered.
    expect(Object.keys(expected).some((p) => p.endsWith("ui.md"))).toBe(true);
    expect(Object.keys(expected).some((p) => p.endsWith("schema.md"))).toBe(true);
    const actual = await agent(withReporting);

    // The schema page lists the views migrate would create (agent-schema.ts feeds it
    // buildProjectionViews), so the one view-backed report appears there and nowhere else.
    const schemaPage = Object.keys(expected).find((p) => p.endsWith("schema.md"))!;
    const entry = "## Views\n\n" +
      "A view is generated from its projection's `origin.*` children or its report's dimensions and measures — it is derived, never hand-written. " +
      "Editing the view SQL directly is drift the tool cannot see.\n\n" +
      "### `v_store_totals`\n\nDeclared by `acme::shop::StoreTotals`.\n\n";
    expect(actual[schemaPage]).toContain(entry);
    expect(actual[schemaPage]!.replace(entry, "")).toBe(expected[schemaPage]!);
    delete actual[schemaPage];
    // The UI page gains one section: the served report's list hook. A sourceless report
    // is not served and so is not on it.
    const uiPage = Object.keys(actual).find((p) => p.endsWith("ui.md"))!;
    const uiActual = actual[uiPage]!;
    delete actual[uiPage];
    const rest = { ...expected };
    delete rest[schemaPage];
    delete rest[uiPage];
    compare(rest, actual);
    const section = uiActual.split("\n## ").find((s) => s.startsWith("`acme::shop::StoreTotals`"));
    expect(section).toBeDefined();
    expect(section).toContain("list only");
    expect(section).toContain("no form, grid or detail view");
    expect(uiActual.replace(`\n## ${section}`, "").replace(/\n+$/, "\n")).toBe(expected[uiPage]!);
    for (const name of SOURCELESS_REPORTS) expect(uiActual).not.toContain(name);
  });
});

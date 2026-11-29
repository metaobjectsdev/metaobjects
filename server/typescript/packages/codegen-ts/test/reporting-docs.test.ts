// FR-044 Plan 3, Table G: what the api docs show for a report.
//
//   api surface    one unit for a SERVED report: the row model, the list query function
//                  and `GET <served path>`. No by-id, no write, no validation schema, no
//                  hook. No unit for a report that is not served.
//
// The model pair is the one every port's FR-044 inert test shares
// (fixtures/codegen-noop/reporting/). `without/` is the no-churn half: its pages are
// pinned by a snapshot taken BEFORE this feature landed, so a model with no report
// renders what it always did.

import { describe, test, expect, beforeAll } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { MetaDataLoader, InMemoryStringSource, type MetaObject, type MetaRoot } from "@metaobjectsdev/metadata";
import { apiDocsFile } from "../src/generators/api-docs-file.js";
import { buildApiModel, type ApiUnitDoc } from "../src/generators/api-model.js";
import { makeRenderContext } from "../src/render-context.js";
import { buildPkMap } from "../src/pk-resolver.js";
import { buildRelationMap } from "../src/relation-resolver.js";
import { entityFile } from "../src/generators/entity-file.js";
import { queriesFile } from "../src/generators/queries-file.js";
import { routesFile } from "../src/generators/routes-file.js";
import { routesFileHono } from "../src/generators/index.js";
import { generatableObjects } from "../src/source-detect.js";
import type { GenContext, Generator } from "../src/generator.js";
import type { OutputLayout } from "../src/import-path.js";

// test → codegen-ts → packages → typescript → server → repo root
const REPO_ROOT = resolve(import.meta.dir, "..", "..", "..", "..", "..");
const MODELS = join(REPO_ROOT, "fixtures", "codegen-noop", "reporting");

/** Both variants load under ONE source id: a page prints its source file, so the two
 *  must not differ by the directory they were read from. */
async function load(variant: "with" | "without"): Promise<MetaRoot> {
  const json = readFileSync(join(MODELS, variant, "meta.shop.json"), "utf8");
  const res = await new MetaDataLoader().load([
    new InMemoryStringSource(json, { id: "meta.shop.json", format: "json" }),
  ]);
  expect(res.errors).toEqual([]);
  return res.root;
}

async function loadJson(model: unknown): Promise<MetaRoot> {
  const res = await new MetaDataLoader().load([
    new InMemoryStringSource(JSON.stringify(model), { id: "meta.json", format: "json" }),
  ]);
  expect(res.errors).toEqual([]);
  return res.root;
}

function ctxFor(root: MetaRoot, layout: OutputLayout = "flat"): GenContext {
  return {
    entities: root.objects(),
    loadedRoot: root,
    matches: () => true,
    config: {
      outDir: "docs", extStyle: "none", dbImport: "", dialect: "postgres", outputLayout: layout,
      includeHonoRoutes: true, includeUiTier: true,
    } as never,
    renderContext: makeRenderContext({
      dialect: "postgres", loadedRoot: root, outDir: "docs", dbImport: "", apiPrefix: "/api",
      pkMap: buildPkMap(root), relationMap: buildRelationMap(root),
    }),
    warn: () => {},
  };
}

// The model's nodes share one package, so a page is keyed here by its name (the pages sit
// under that package's directory; the overview README.md at the docs root).
const pageName = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

async function apiPages(root: MetaRoot): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const f of await apiDocsFile({ subDir: "api/ts", modelSurface: true }).generate(ctxFor(root))) out[`api/ts/${pageName(f.path)}`] = f.content;
  return out;
}

function apiUnits(root: MetaRoot): ApiUnitDoc[] {
  return buildApiModel(root, { loadedRoot: root, apiPrefix: "/api", includeHonoRoutes: true }).units;
}

let withReporting: MetaRoot;
let withoutReporting: MetaRoot;

beforeAll(async () => {
  withReporting = await load("with");
  withoutReporting = await load("without");
});

describe("FR-044 no-churn: a model with no report renders every docs page as before", () => {
  test("api pages are the pre-feature snapshot", async () => {
    expect(await apiPages(withoutReporting)).toMatchSnapshot();
  });
});

describe("FR-044 api surface: one unit for a served report, none for the rest", () => {
  test("StoreTotals has a unit; the sourceless reports have none", () => {
    const names = apiUnits(withReporting).map((u) => u.node);
    expect(names).toContain("StoreTotals");
    expect(names).not.toContain("ProgramEngagement");
    expect(names).not.toContain("DailyRevenue");
    expect(names).not.toContain("ProgramCatalogue");
  });

  test("the unit is the row model, the list query and GET <served path>, per route surface", () => {
    const unit = apiUnits(withReporting).find((u) => u.node === "StoreTotals")!;
    expect(unit.symbols.map((s) => [s.kind, s.name])).toEqual([
      ["model", "StoreTotals"],
      ["data-access", "listStoreTotals"],
      ["rest", "GET /api/store_totals"],
      ["rest-hono", "GET /api/store_totals"],
    ]);
    // The row model is the derived shape (the declared node has no fields to read).
    expect(unit.symbols[0]!.fields).toEqual([
      { name: "purchases", type: "number", optional: false },
      { name: "buyers", type: "number", optional: false },
      { name: "revenue", type: "number", optional: true },
    ]);
    // No worked create/find flow: a report has neither.
    expect(unit.example).toBeUndefined();
  });

  test("with the Hono variant off, GET <served path> is the only REST symbol", () => {
    const unit = buildApiModel(withReporting, { loadedRoot: withReporting, apiPrefix: "/api" }).units.find((u) => u.node === "StoreTotals")!;
    expect(unit.symbols.filter((s) => s.kind === "rest" || s.kind === "rest-hono").map((s) => s.name))
      .toEqual(["GET /api/store_totals"]);
  });

  test("nothing in the unit is a hook, a by-id, a write or a validation schema", async () => {
    const unit = apiUnits(withReporting).find((u) => u.node === "StoreTotals")!;
    for (const s of unit.symbols) {
      expect(s.name).not.toMatch(/^use[A-Z]/);
      expect(s.name).not.toMatch(/:id|ById|Schema$|^(create|update|delete)/);
    }
    const page = (await apiPages(withReporting))["api/ts/StoreTotals.md"]!;
    expect(page).toBeDefined();
    expect(page).not.toMatch(/\buse[A-Z]\w*\(/);
    expect(page).not.toContain(":id");
    expect(page).not.toContain("InsertSchema");
  });

  test("every documented symbol is one the real generators emit for the report", async () => {
    // The accuracy gate's rule, applied to the report: run the generators over what
    // `runGen` hands them (the served report swapped for its read model) and find each
    // documented name in the file that owns it.
    const ctx: GenContext = { ...ctxFor(withReporting), entities: generatableObjects(withReporting.objects(), withReporting) };
    const emitted = async (gen: Generator): Promise<string> => {
      const matches = (o: MetaObject): boolean => (gen.filter ? gen.filter(o) : true);
      const files = await gen.generate({ ...ctx, entities: ctx.entities.filter(matches), matches });
      return files.filter((f) => f.path.includes("StoreTotals")).map((f) => f.content).join("\n");
    };
    const entity = await emitted(entityFile());
    const queries = await emitted(queriesFile());
    const routes = await emitted(routesFile());
    const hono = await emitted(routesFileHono());
    expect(entity).toMatch(/export (type|interface) StoreTotals\b/);
    expect(queries).toContain("export async function listStoreTotals(");
    expect(queries).not.toContain("ById");
    expect(routes).toContain("storeTotalsRoutes");
    expect(routes).toContain("itemRoutes: false");
    expect(hono).toContain("registerStoreTotalsRoutes");
    // And the address: the descriptor's $path under the configured prefix.
    expect(entity).toContain('"/store_totals"');
    const unit = apiUnits(withReporting).find((u) => u.node === "StoreTotals")!;
    expect(unit.symbols.find((s) => s.kind === "rest")!.registrar).toBe("storeTotalsRoutes");
    expect(unit.symbols.find((s) => s.kind === "rest-hono")!.registrar).toBe("registerStoreTotalsRoutes");
  });

  test("the api pages differ from the no-report model by exactly the report's page and its index entries", async () => {
    const before = await apiPages(withoutReporting);
    const after = await apiPages(withReporting);
    expect(Object.keys(after).filter((p) => !(p in before))).toEqual(["api/ts/StoreTotals.md"]);
    for (const [path, content] of Object.entries(before)) {
      if (path.endsWith("README.md") || path.endsWith("AGENT-API.md")) {
        expect(after[path]).toContain("StoreTotals");
        expect(after[path]).not.toContain("ProgramEngagement");
        expect(after[path]).not.toContain("DailyRevenue");
        expect(after[path]).not.toContain("ProgramCatalogue");
        continue;
      }
      expect({ path, content: after[path] }).toEqual({ path, content });
    }
  });
});

describe("FR-044 answer 4: a keyless projection documents no item surface", () => {
  const model = (withId: boolean) => ({
    "metadata.root": {
      package: "acme::shop",
      children: [
        { "object.entity": { name: "Sale", children: [
          { "source.rdb": { "@table": "sales" } },
          { "field.long": { name: "id" } },
          { "field.string": { name: "region" } },
          { "identity.primary": { name: "id", "@fields": ["id"] } },
        ] } },
        { "object.projection": { name: "RegionTotals", children: [
          { "source.rdb": { "@kind": "view", "@table": "v_region_totals", "@unmanaged": true } },
          ...(withId ? [{ "field.long": { name: "id" } }] : []),
          { "field.string": { name: "region" } },
        ] } },
      ],
    },
  });
  const names = (root: MetaRoot): string[] =>
    apiUnits(root).find((u) => u.node === "RegionTotals")!.symbols.map((s) => s.name);

  test("no identity and no id column: no /:id endpoint and no by-id query", async () => {
    const symbols = names(await loadJson(model(false)));
    expect(symbols).toContain("GET /api/region_totals");
    expect(symbols).toContain("listRegionTotals");
    expect(symbols.filter((n) => n.includes(":id"))).toEqual([]);
    expect(symbols).not.toContain("findRegionTotalsById");
  });

  test("an id column by convention is not a declared key: no item surface either", async () => {
    const symbols = names(await loadJson(model(true)));
    expect(symbols).toContain("GET /api/region_totals");
    expect(symbols.filter((n) => n.includes(":id"))).toEqual([]);
    expect(symbols).not.toContain("findRegionTotalsById");
  });
});

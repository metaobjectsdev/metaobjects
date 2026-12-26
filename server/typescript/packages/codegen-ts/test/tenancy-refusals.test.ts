// ADR-0072: a generator whose output issues its own queries, and has no tenant to scope them with,
// refuses an object whose rows carry one. Run over the shared tenant corpus' model, once per
// generator, with the ejected copies beside the packaged ones.

import { beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { InMemoryStringSource, MetaDataLoader, type MetaObject, type MetaRoot, type TenancySettings } from "@metaobjectsdev/metadata";
import { librarySources } from "@metaobjectsdev/metadata/library";
import { runGen, type RunGenResult } from "../src/runner.js";
import { defineConfig } from "../src/metaobjects-config.js";
import type { Generator } from "../src/generator.js";
import { callableFile } from "../src/generators/callable-file.js";
import { cubeModel } from "../src/generators/cube-model.js";
import { nodeSqliteQueriesFile } from "../src/generators/node-sqlite-queries-file.js";
import { reportExport } from "../src/generators/report-export-file.js";
import { routesFile } from "../src/generators/routes-file.js";
import { traceHelperFile } from "../src/generators/trace-helper-file.js";
import { routesFileHono } from "../src/generators/routes-file-hono.js";
import { reportExport as referenceReportExport } from "../src/reference/report-export.js";
import { routesFile as referenceRoutes } from "../src/reference/routes.js";
import { routesFileHono as referenceRoutesHono } from "../src/reference/routes-hono.js";
import { makeScratchDir, removeTree } from "../src/scratch-dir.js";

const CORPUS = resolve(import.meta.dir, "../../../../../fixtures/api-contract-conformance/tenant");
const CONFIG = JSON.parse(readFileSync(resolve(CORPUS, ".metaobjects/config.json"), "utf8")) as { tenancy: TenancySettings };

async function load(json: string, tenancy: TenancySettings | undefined): Promise<MetaRoot> {
  const res = await new MetaDataLoader().load([new InMemoryStringSource(json, { id: "meta.json", format: "json" })]);
  expect(res.errors).toEqual([]);
  if (tenancy !== undefined) res.root.tenancy = tenancy;
  return res.root;
}

async function generate(root: MetaRoot, generator: Generator, dialect: "postgres" | "sqlite" = "postgres"): Promise<RunGenResult> {
  const outDir = makeScratchDir("tenancy-refusals-");
  try {
    return await runGen({
      metadata: root,
      config: defineConfig({ outDir, dialect, dbImport: "../db", generators: [generator] }),
      cwd: outDir,
    } as unknown as Parameters<typeof runGen>[0]);
  } finally {
    removeTree(outDir);
  }
}

const only = (...names: string[]) => ({ filter: (o: MetaObject) => names.includes(o.name) });

describe("tenancy: generators that cannot scope their queries refuse", () => {
  let root: MetaRoot;
  beforeAll(async () => {
    root = await load(readFileSync(resolve(CORPUS, "meta.json"), "utf8"), CONFIG.tenancy);
  });

  const flat: [string, (o: ReturnType<typeof only>) => Generator, string][] = [
    ["routesFile", routesFile, "serviceRoutesFile()"],
    ["routesFile, ejected", referenceRoutes, "serviceRoutesFile()"],
    ["routesFileHono", routesFileHono, "serviceRoutesHonoFile()"],
    ["routesFileHono, ejected", referenceRoutesHono, "serviceRoutesHonoFile()"],
  ];
  for (const [name, factory, instead] of flat) {
    // Owned, shared defaults, the tenant itself, a single-table base, a projection, a report, a shared table.
    for (const obj of ["Project", "Role", "Org", "Document", "ProjectSummary", "CategoryTotals", "Region"]) {
      test(`${name} refuses ${obj} and names the service generator`, async () => {
        const run = generate(root, factory(only(obj)));
        await expect(run).rejects.toThrow(`acme::desk::${obj}`);
        await expect(run).rejects.toThrow(instead);
      });
    }
  }

  test("node-sqlite-queries refuses an owned object and writes a shared one", async () => {
    await expect(generate(root, nodeSqliteQueriesFile(only("Project")), "sqlite")).rejects.toThrow("acme::desk::Project");
    await generate(root, nodeSqliteQueriesFile(only("Region")), "sqlite");
  });

  for (const [name, factory] of [["reportExport", reportExport], ["reportExport, ejected", referenceReportExport]] as const) {
    test(`${name} refuses an owned report`, async () => {
      await expect(generate(root, factory())).rejects.toThrow("acme::desk::CategoryTotals");
    });
  }

  test("reportExport leaves a tenant-scoped entity out of the list export and writes the rest", async () => {
    const run = await generate(root, reportExport(only("Project", "Region")));
    const written = run.files.map((f) => f.path.split("/").pop());
    expect(written).toContain("Region.export.ts");
    expect(written).not.toContain("Project.export.ts");
  });

  test("cube-model refuses a cube over an owned table", async () => {
    await expect(generate(root, cubeModel({ dialect: "postgres" }))).rejects.toThrow("belongs to a tenant");
  });

  test("trace-helper refuses an owned trace entity, and writes the helper without the setting", async () => {
    const model = JSON.stringify({ "metadata.root": { package: "app::ops", children: [
      { "object.entity": { name: "Org", children: [
        { "source.rdb": { "@table": "org" } }, { "field.long": { name: "id" } }, { "identity.primary": { name: "id", "@fields": ["id"] } },
      ] } },
      { "object.value": { name: "AskVO", children: [{ "field.string": { name: "question", "@required": true } }] } },
      { "object.value": { name: "AnswerVO", children: [{ "field.string": { name: "answer", "@required": true } }] } },
      { "object.entity": { name: "ApiCall", extends: "metaobjects::ai::LlmCallBase", children: [
        { "source.rdb": { "@table": "api_call" } },
        { "field.long": { name: "orgId", "@required": true } },
        { "identity.primary": { name: "id", "@fields": ["traceId"] } },
        { "identity.reference": { name: "org", "@fields": ["orgId"], "@references": "Org" } },
        { "template.prompt": { name: "AskPrompt", "@payloadRef": "AskVO", "@responseRef": "AnswerVO", "@textRef": "p/ask", "@format": "text" } },
      ] } },
    ] } });
    const load = async (): Promise<MetaRoot> => {
      const res = await new MetaDataLoader().load([
        ...librarySources(["ai"]),
        new InMemoryStringSource(model, { id: "meta.json", format: "json" }),
      ]);
      expect(res.errors).toEqual([]);
      return res.root;
    };
    const trace = traceHelperFile();
    expect((await generate(await load(), trace)).files.length).toBeGreaterThan(0);
    const owned = await load();
    owned.tenancy = { tenant: "app::ops::Org", shared: [], ownedBy: {}, sharedDefaults: [] };
    await expect(generate(owned, traceHelperFile())).rejects.toThrow("trace-helper: 'app::ops::ApiCall' belongs to a tenant");
  });

  test("the same generators run when the project sets no tenancy", async () => {
    const plain = await load(readFileSync(resolve(CORPUS, "meta.json"), "utf8"), undefined);
    for (const [, factory] of flat) await generate(plain, factory(only("Project", "Region")));
    await generate(plain, reportExport());
    await generate(plain, cubeModel({ dialect: "postgres" }));
  });
});

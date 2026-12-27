// A `report-export` narrowed by `filter` covers some lists and not others: the project has to
// import, and a list outside the set offers no CSV.
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { InMemoryStringSource, MetaDataLoader } from "@metaobjectsdev/metadata";
import { runGen } from "../src/runner.js";
import { defineConfig } from "../src/metaobjects-config.js";
import { openApiFile } from "../src/generators/openapi-file.js";
import { reportExport } from "../src/generators/report-export-file.js";
import { routesFile } from "../src/generators/routes-file.js";
import { routesFileHono } from "../src/generators/routes-file-hono.js";
import { makeScratchDir, removeTree } from "../src/scratch-dir.js";

const entity = (name: string, table: string) => ({
  "object.entity": {
    name,
    children: [
      { "source.rdb": { "@table": table } },
      { "field.long": { name: "id" } },
      { "field.string": { name: "label", "@filterable": true } },
      { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
    ],
  },
});
const MODEL = JSON.stringify({ "metadata.root": { package: "demo", children: [entity("Alpha", "alphas"), entity("Beta", "betas")] } });

async function generate(outDir: string, routes: typeof routesFile) {
  const loaded = await new MetaDataLoader().load([new InMemoryStringSource(MODEL, { id: "meta.json", format: "json" })]);
  expect(loaded.errors).toEqual([]);
  await runGen({
    metadata: loaded.root,
    config: defineConfig({
      outDir, dialect: "sqlite", dbImport: "../db",
      generators: [routes(), reportExport({ filter: (o) => o.name === "Alpha" }), openApiFile()],
    }),
    cwd: outDir,
  } as unknown as Parameters<typeof runGen>[0]);
}

describe("report-export narrowed to one of two served entities", () => {
  for (const [name, routes, suffix] of [["Fastify", routesFile, ".routes.ts"], ["Hono", routesFileHono, ".routes.hono.ts"]] as const) {
    test(`${name} routes import only modules that were written`, async () => {
      const outDir = makeScratchDir("report-export-coverage-");
      try {
        await generate(outDir, routes);
        const missing: string[] = [];
        const files = readdirSync(outDir, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(suffix) && !f.includes(".index."));
        expect(files).toHaveLength(2);
        for (const file of files) {
          const source = readFileSync(join(outDir, file), "utf8");
          for (const [, specifier] of source.matchAll(/from\s+"(\.[^"]*export[^"]*)\.js"/g)) {
            const target = resolve(dirname(join(outDir, file)), `${specifier}.ts`);
            if (!existsSync(target)) missing.push(`${file}: ${specifier}`);
          }
        }
        expect(missing).toEqual([]);
      } finally {
        removeTree(outDir);
      }
    });
  }

  test("only the covered list offers format=csv in the OpenAPI document", async () => {
    const outDir = makeScratchDir("report-export-coverage-");
    try {
      await generate(outDir, routesFile);
      const file = readdirSync(outDir, { recursive: true, encoding: "utf8" }).find((f) => f.endsWith("openapi.json"));
      const doc = JSON.parse(readFileSync(join(outDir, file as string), "utf8")) as {
        paths: Record<string, { get: { parameters?: { name: string }[] } }>;
      };
      const offersFormat = (path: string) => (doc.paths[path]?.get.parameters ?? []).some((p) => p.name === "format");
      expect(offersFormat("/alphas")).toBe(true);
      expect(offersFormat("/betas")).toBe(false);
    } finally {
      removeTree(outDir);
    }
  });
});

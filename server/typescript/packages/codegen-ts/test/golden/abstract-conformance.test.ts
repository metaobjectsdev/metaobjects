// Cross-port abstract conformance (TS). Loads the shared fixture
// `fixtures/codegen-conformance/abstract/input/meta.abstract.json` and asserts that an abstract
// entity gets no table, routes or queries, even one that names a table, while the concrete
// `Widget` that extends one gets all three with the inherited fields.

import { describe, test, expect } from "bun:test";
import { proveTogether } from "@metaobjectsdev/conformance/proof";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { InMemoryStringSource, MetaDataLoader } from "@metaobjectsdev/metadata";
import { defineConfig, runGen } from "../../src/index.js";
import { barrel } from "../../src/generators/barrel.js";
import { entityFile } from "../../src/generators/entity-file.js";
import { queriesFile } from "../../src/generators/queries-file.js";
import { routesFile } from "../../src/generators/routes-file.js";
import { makeScratchDir, removeTree } from "../../src/scratch-dir.js";

const FILE = join("fixtures", "codegen-conformance", "abstract", "input", "meta.abstract.json");

function fixture(): string {
  let dir = import.meta.dir;
  while (!existsSync(join(dir, FILE))) {
    const parent = dirname(dir);
    if (parent === dir) throw new Error(`could not find ${FILE} from ${import.meta.dir}`);
    dir = parent;
  }
  return readFileSync(join(dir, FILE), "utf8");
}

async function generate(): Promise<Map<string, string>> {
  const { root, errors } = await new MetaDataLoader().load([new InMemoryStringSource(fixture(), { id: FILE, format: "json" })]);
  expect(errors).toEqual([]);
  const outDir = makeScratchDir("abstract-conf-");
  try {
    await runGen({
      config: defineConfig({
        outDir, extStyle: "none", dbImport: "~/db", outputLayout: "flat", dialect: "postgres",
        generators: [entityFile(), queriesFile(), routesFile(), barrel()],
      }),
      metadata: root,
    });
    return new Map(readdirSync(outDir).filter((f) => f.endsWith(".ts")).map((f) => [f, readFileSync(join(outDir, f), "utf8")]));
  } finally {
    removeTree(outDir);
  }
}

describe("abstract codegen-conformance (TS)", () => {
  const proved = proveTogether("codegen-conformance/abstract", 2);

  test("an abstract entity gets no table, routes or queries, with or without a table name", async () => {
    const files = await generate();
    expect([...files.keys()].filter((f) => /^(AbstractRecord|BaseShape)\.(routes|queries)/.test(f))).toEqual([]);
    const all = [...files.values()].join("\n");
    expect(all).not.toContain("abstract_records");
    expect(all).not.toMatch(/AbstractRecord(FilterAllowlist|SortAllowlist)/);
    expect([...all.matchAll(/pgTable\("(\w+)"/g)].map((m) => m[1])).toEqual(["widgets"]);
    proved();
  });

  test("the concrete entity gets all three, with the inherited fields", async () => {
    const files = await generate();
    expect([...files.keys()]).toEqual(expect.arrayContaining(["Widget.ts", "Widget.queries.ts", "Widget.routes.ts"]));
    const widget = files.get("Widget.ts");
    for (const column of ['bigint("id"', 'varchar("name", { length: 100 }).notNull()', 'text("sku")']) expect(widget).toContain(column);
    expect(widget).toContain("WidgetFilterAllowlist");
    proved();
  });
});

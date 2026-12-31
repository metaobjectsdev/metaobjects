// One setting for the ready-made screens: the same files as the generators one by one.

import { expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { defineConfig, runGen, type Generator } from "@metaobjectsdev/codegen-ts";
import { entityFile } from "@metaobjectsdev/codegen-ts/generators";
import { InMemoryStringSource, MetaDataLoader } from "@metaobjectsdev/metadata";
import { screensPages, tanstackGrid, tanstackGridHook, tanstackQuery, webScreens } from "../src/index.js";
import { compile, formFile, recordFile, scratchDir } from "./support/generated-app.js";

setDefaultTimeout(60_000);

const entity = (name: string) => ({
  "object.entity": {
    name,
    children: [
      { "source.rdb": { "@table": name.toLowerCase() } },
      { "field.long": { name: "id" } },
      { "field.string": { name: "title", "@required": true } },
      { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
      ...["list", "view"].map((g) => ({ "group.views": { name: g, "@views": ["title"] } })),
    ],
  },
});

async function generate(generators: Generator[]): Promise<Record<string, string>> {
  const outDir = scratchDir("screens-");
  const { root, errors } = await new MetaDataLoader().load([
    new InMemoryStringSource(
      JSON.stringify({ "metadata.root": { package: "learn", children: [entity("Course"), entity("Teacher")] } }),
      { id: "learn.json" },
    ),
  ]);
  expect(errors).toEqual([]);
  await runGen({
    config: defineConfig({ outDir, extStyle: "none", dbImport: "../db", dialect: "postgres", generators }),
    metadata: root,
  });
  const files = (readdirSync(outDir, { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f)).sort();
  dir = outDir;
  return Object.fromEntries(files.map((f) => [f, readFileSync(join(outDir, f), "utf8")]));
}
let dir = "";

const screenFiles = (files: Record<string, string>, of: string) =>
  Object.keys(files).filter((f) => f.startsWith(`${of}.`) && /\.(columns|grid|hooks|record|form|pages)\./.test(f));

test("one setting writes what the generators write one by one, and it compiles", async () => {
  const one = await generate([entityFile(), ...webScreens()]);
  expect(compile(dir, Object.keys(one))).toEqual([]);
  const each = await generate([
    entityFile(), tanstackGrid(), tanstackGridHook(), tanstackQuery(), recordFile(), formFile(), screensPages(),
  ]);
  expect(one).toEqual(each);
});

test("`views` chooses the objects by name, by full name or by a test", async () => {
  for (const views of [["Course"], ["learn::Course"], (e: { name: string }) => e.name === "Course"]) {
    const files = await generate([entityFile(), ...webScreens({ views })]);
    expect(screenFiles(files, "Course")).toHaveLength(6);
    expect(screenFiles(files, "Teacher")).toEqual([]);
  }
});

test("a view that the model does not have is refused by name", async () => {
  await expect(generate([entityFile(), ...webScreens({ views: ["Course", "Corse"] })])).rejects.toThrow('"Corse"');
});

test("forms and pages can be left out", async () => {
  const files = await generate([entityFile(), ...webScreens({ forms: false, pages: false })]);
  expect(Object.keys(files).filter((f) => /\.(form|pages)\.|^screens\./.test(f))).toEqual([]);
  expect(files["Course.record.tsx"]).toBeDefined();
});

// A generator that turns an object into text writes "[object Object]" where code belongs. An
// estate's TypeScript generation wrote it into 236 files; nothing refused them. Two guards:
// a code fragment refuses to become a string, and the runner refuses any output carrying the
// marker, in gen and in verify (a dry run) alike.
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { MetaDataLoader } from "@metaobjectsdev/metadata";
import { FileSource } from "@metaobjectsdev/metadata/core";
import { oncePerRun, type Generator } from "../src/generator.js";
import { defineConfig } from "../src/metaobjects-config.js";
import { runGen } from "../src/runner.js";
import { makeScratchDir, removeTree } from "../src/scratch-dir.js";
import { frag, importName, TsWriter } from "../src/engine.js";

const FIXTURE = resolve(import.meta.dir, "fixtures", "single-entity.json");

const emitting = (content: string): Generator => ({
  name: "stringify-helper",
  generate: oncePerRun(() => [{ path: "helper.ts", content }]),
});

async function run(content: string, dryRun: boolean): Promise<{ dir: string; run: Promise<unknown> }> {
  const { root } = await new MetaDataLoader().load([new FileSource(FIXTURE)]);
  const dir = makeScratchDir("stringified-");
  const run = runGen({ config: defineConfig({ outDir: "gen", dialect: "postgres", generators: [emitting(content)] }), metadata: root, projectRoot: dir, dryRun });
  return { dir, run };
}

const PROSE = "Fixes the [object Object] label bug";

// Copies each entity's @description into a doc comment, the way entity JSDoc and docs pages do.
const describing: Generator = {
  name: "describe-entities",
  generate: oncePerRun((entities) => [
    { path: "described.ts", content: entities.map((e) => `/** ${String(e.attr("description"))} */\nexport const ${e.name} = 1;\n`).join("") },
  ]),
};

async function runWithDescription(generators: Generator[]): Promise<{ dir: string; run: Promise<unknown> }> {
  const dir = makeScratchDir("stringified-prose-");
  const model = JSON.parse(readFileSync(FIXTURE, "utf8")) as { "metadata.root": { children: Array<{ "object.entity": Record<string, unknown> }> } };
  model["metadata.root"].children[0]!["object.entity"]["@description"] = PROSE;
  const modelPath = join(dir, "meta.described.json");
  writeFileSync(modelPath, JSON.stringify(model));
  const { root } = await new MetaDataLoader().load([new FileSource(modelPath)]);
  const run = runGen({ config: defineConfig({ outDir: "gen", dialect: "postgres", generators }), metadata: root, projectRoot: dir });
  return { dir, run };
}

describe("a stringified object never reaches a generated file", () => {
  test("a fragment refuses to become a string, in a template literal, + or join", () => {
    const f = frag("const x = ", importName("z", "zod"), ";");
    expect(() => `${f}`).toThrow("ERR_FRAG_AS_TEXT");
    expect(() => "a" + f).toThrow("ERR_FRAG_AS_TEXT");
    expect(() => [f].join("")).toThrow("ERR_FRAG_AS_TEXT");
    // Written by a writer, the same fragment is fine.
    expect(new TsWriter().fragment(f).toString()).toContain("const x = z;");
  });

  for (const dryRun of [false, true]) {
    test(`${dryRun ? "verify (dry run)" : "gen"} refuses output containing [object Object], naming file and generator`, async () => {
      const { dir, run: r } = await run("export const helper = [object Object];\n", dryRun);
      try {
        await expect(r).rejects.toThrow(/ERR_GEN_STRINGIFIED_OBJECT.*gen\/helper\.ts \(generator "stringify-helper"\)/);
        expect(existsSync(join(dir, "gen", "helper.ts"))).toBe(false);
      } finally {
        removeTree(dir);
      }
    });
  }

  test("the exact quoted string literal is code on purpose and is allowed", async () => {
    const { dir, run: r } = await run('export const text = "[object Object]";\n', false);
    try {
      await r;
      expect(existsSync(join(dir, "gen", "helper.ts"))).toBe(true);
    } finally {
      removeTree(dir);
    }
  });

  test("text the model's own string values carry is allowed: a description naming the symptom generates", async () => {
    const { dir, run: r } = await runWithDescription([describing]);
    try {
      await r;
      expect(readFileSync(join(dir, "gen", "described.ts"), "utf8")).toContain(`/** ${PROSE} */`);
    } finally {
      removeTree(dir);
    }
  });

  test("a stringified object is still refused when the model carries no such string", async () => {
    const { dir, run: r } = await run("/** Fixes the label bug */\nexport const helper = [object Object];\n", false);
    try {
      await expect(r).rejects.toThrow(/ERR_GEN_STRINGIFIED_OBJECT: generated output contains "\[object Object\]", which no string in the model carries/);
    } finally {
      removeTree(dir);
    }
  });
});

// TypeScript lane of fixtures/api-field-names-conformance:
// loads, generates (entities, value objects, queries, names), typechecks with tsc (strict),
// checks database column names, round-trips JSON preserving original wire names,
// and refuses post-escape parameter collisions naming both fields.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { proveTogether } from "@metaobjectsdev/conformance/proof";
import { mkdtempSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import ts from "typescript";
import { InMemoryStringSource, MetaDataLoader } from "@metaobjectsdev/metadata";
import { defineConfig, runGen } from "../src/index.js";
import { entityFile } from "../src/generators/entity-file.js";
import { namesFile } from "../src/generators/names-file.js";
import { queriesFile } from "../src/generators/queries-file.js";
import { makeScratchDir, removeTree } from "../src/scratch-dir.js";
import { COMPILE_TEST_TIMEOUT_MS } from "./compile-timeout.js";

setDefaultTimeout(COMPILE_TEST_TIMEOUT_MS);

const CORPUS = resolve(import.meta.dir, "../../../../../fixtures/api-field-names-conformance");
const PAYLOAD = JSON.parse(readFileSync(join(CORPUS, "payload.json"), "utf8")) as {
  readonly Item: Record<string, unknown>;
  readonly Record: Record<string, unknown>;
  readonly expectedColumns: Record<string, string>;
};

const dirs: string[] = [];
afterAll(() => { for (const d of dirs) removeTree(d); });

function collectTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...collectTsFiles(full));
    else if (entry.endsWith(".ts")) out.push(full);
  }
  return out.sort();
}

describe("api-field-names conformance (TypeScript)", () => {
  const proved = proveTogether("api-field-names-conformance/payload", 2);
  test("loads, generates, compiles, preserves DB columns, and round-trips original wire names", async () => {
    const modelJson = readFileSync(join(CORPUS, "model", "meta.api-fields.json"), "utf8");
    const loaded = await new MetaDataLoader().load([
      new InMemoryStringSource(modelJson, { id: "meta.api-fields.json" }),
    ]);
    expect(loaded.errors.map((e) => e.message)).toEqual([]);

    const dir = mkdtempSync(join(import.meta.dir, "tmp-api-field-names-"));
    dirs.push(dir);
    await runGen({
      config: defineConfig({
        outDir: dir,
        extStyle: "none",
        dialect: "postgres",
        outputLayout: "package",
        generators: [entityFile(), queriesFile(), namesFile()],
      }),
      metadata: loaded.root,
    });

    const files = collectTsFiles(dir);
    expect(files.length).toBeGreaterThan(0);

    const program = ts.createProgram(files, {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      strict: true,
      noEmit: true,
      skipLibCheck: true,
    });
    const diagnostics = ts.getPreEmitDiagnostics(program);
    const messages = diagnostics.map((d) => {
      const loc = d.file ? `${d.file.fileName}:${d.file.getLineAndCharacterOfPosition(d.start ?? 0).line + 1}` : "";
      return `${loc} TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`;
    });
    expect(messages).toEqual([]);

    // JSON round-trip through generated Zod schemas preserving original wire keys.
    const itemMod = await import(join(dir, "acme/api/Item.ts")) as {
      ItemInsertSchema: { parse: (v: unknown) => Record<string, unknown> };
    };
    const itemParsed = itemMod.ItemInsertSchema.parse(JSON.parse(JSON.stringify(PAYLOAD.Item)));
    expect(JSON.parse(JSON.stringify(itemParsed))).toEqual(PAYLOAD.Item);

    const recordMod = await import(join(dir, "acme/api/Record.ts")) as {
      RecordInsertSchema: { parse: (v: unknown) => Record<string, unknown> };
    };
    const { id: _ignoredId, ...recordCreatePayload } = PAYLOAD.Record;
    const recordParsed = recordMod.RecordInsertSchema.parse(JSON.parse(JSON.stringify(recordCreatePayload)));
    expect(JSON.parse(JSON.stringify(recordParsed))).toEqual(recordCreatePayload);

    // Database columns stay as written.
    const recordNamesMod = await import(join(dir, "acme/api/Record.names.ts")) as {
      RecordNames: { fields: Record<string, { column: string }> };
    };
    for (const [field, expectedCol] of Object.entries(PAYLOAD.expectedColumns)) {
      expect(recordNamesMod.RecordNames.fields[field]?.column).toBe(expectedCol);
    }
    proved();
  });

  test("refuses post-escape parameter collision naming both fields", async () => {
    const collisionJson = readFileSync(join(CORPUS, "collisions", "ts-param-escape-collision.json"), "utf8");
    const loaded = await new MetaDataLoader().load([
      new InMemoryStringSource(collisionJson, { id: "ts-param-escape-collision.json" }),
    ]);
    expect(loaded.errors.map((e) => e.message)).toEqual([]);

    const dir = makeScratchDir("api-field-collision-");
    dirs.push(dir);
    let errMsg = "";
    try {
      await runGen({
        config: defineConfig({
          outDir: dir,
          extStyle: "none",
          dialect: "postgres",
          outputLayout: "package",
          generators: [entityFile(), queriesFile()],
        }),
        metadata: loaded.root,
      });
    } catch (err) {
      errMsg = err instanceof Error ? err.message : String(err);
    }
    expect(errMsg).toContain('"default"');
    expect(errMsg).toContain('"defaultValue"');
    expect(errMsg).toContain('parameter "defaultValue"');
    expect(errMsg).toContain(
      "Rename one if the names are yours. If they come from an outside API, rename one field in the model and set @jsonName on it to keep its JSON name.",
    );
    proved();
  });
});

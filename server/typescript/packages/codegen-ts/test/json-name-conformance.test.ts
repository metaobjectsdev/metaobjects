// TypeScript lane of fixtures/json-name-conformance (ADR-0077):
// loads, generates (entities, queries, names, filter allowlist, OpenAPI), typechecks with tsc
// (strict), reads and writes JSON with @jsonName keys (content-type, @type, resolved clashes,
// inherited created_at), verifies DB columns stay derived from model field names, and verifies
// duplicate JSON names fail at load with ERR_JSON_NAME_COLLISION naming both fields.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import ts from "typescript";
import { InMemoryStringSource, MetaDataLoader } from "@metaobjectsdev/metadata";
import { defineConfig, runGen } from "../src/index.js";
import { entityFile } from "../src/generators/entity-file.js";
import { namesFile } from "../src/generators/names-file.js";
import { openApiFile } from "../src/generators/openapi-file.js";
import { queriesFile } from "../src/generators/queries-file.js";
import { removeTree } from "../src/scratch-dir.js";
import { COMPILE_TEST_TIMEOUT_MS } from "./compile-timeout.js";

setDefaultTimeout(COMPILE_TEST_TIMEOUT_MS);

const CORPUS = resolve(import.meta.dir, "../../../../../fixtures/json-name-conformance");
const PAYLOAD = JSON.parse(readFileSync(join(CORPUS, "payload.json"), "utf8")) as {
  readonly ApiEnvelope: Record<string, unknown>;
  readonly ApiRecord: Record<string, unknown>;
  readonly expectedColumns: Record<string, string>;
  readonly expectedFilterFields: readonly string[];
  readonly expectedSortFields: readonly string[];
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

describe("json-name conformance (TypeScript)", () => {
  test("loads, generates, compiles, round-trips JSON with @jsonName, preserves DB columns, and updates filter/sort/OpenAPI", async () => {
    const modelJson = readFileSync(join(CORPUS, "model", "meta.json-name.json"), "utf8");
    const loaded = await new MetaDataLoader().load([
      new InMemoryStringSource(modelJson, { id: "meta.json-name.json" }),
    ]);
    expect(loaded.errors.map((e) => e.message)).toEqual([]);

    const dir = mkdtempSync(join(import.meta.dir, "tmp-json-name-"));
    dirs.push(dir);
    await runGen({
      config: defineConfig({
        outDir: dir,
        extStyle: "none",
        dialect: "postgres",
        outputLayout: "package",
        generators: [entityFile(), queriesFile(), namesFile(), openApiFile()],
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

    // Read & write JSON round-trip on ApiEnvelope (content-type, @type, resolved clashes, created_at).
    const envMod = await import(join(dir, "acme/jsonname/ApiEnvelope.ts")) as {
      ApiEnvelopeInsertSchema: { parse: (v: unknown) => Record<string, unknown> };
    };
    const envParsed = envMod.ApiEnvelopeInsertSchema.parse(JSON.parse(JSON.stringify(PAYLOAD.ApiEnvelope)));
    expect(JSON.parse(JSON.stringify(envParsed))).toEqual(PAYLOAD.ApiEnvelope);

    // Read & write JSON round-trip on ApiRecord (including inherited created_at).
    const recMod = await import(join(dir, "acme/jsonname/ApiRecord.ts")) as {
      ApiRecordInsertSchema: { parse: (v: unknown) => Record<string, unknown> };
      ApiRecordFilterAllowlist: Record<string, unknown>;
      ApiRecordSortAllowlist: Record<string, unknown>;
    };
    const { id: _ignoredId, ...recordCreatePayload } = PAYLOAD.ApiRecord;
    const recParsed = recMod.ApiRecordInsertSchema.parse(JSON.parse(JSON.stringify(recordCreatePayload)));
    expect(JSON.parse(JSON.stringify(recParsed))).toEqual(recordCreatePayload);

    // Database columns stay derived from model field names (or @column), never @jsonName.
    const namesMod = await import(join(dir, "acme/jsonname/ApiRecord.names.ts")) as {
      ApiRecordNames: { fields: Record<string, { column: string }> };
    };
    for (const [field, expectedCol] of Object.entries(PAYLOAD.expectedColumns)) {
      expect(namesMod.ApiRecordNames.fields[field]?.column).toBe(expectedCol);
    }

    // Filter and sort allowlists use @jsonName.
    for (const f of PAYLOAD.expectedFilterFields) {
      expect(Object.keys(recMod.ApiRecordFilterAllowlist)).toContain(f);
    }
    for (const s of PAYLOAD.expectedSortFields) {
      expect(Object.keys(recMod.ApiRecordSortAllowlist)).toContain(s);
    }

    // OpenAPI schemas use @jsonName property keys.
    const spec = JSON.parse(readFileSync(join(dir, "openapi.json"), "utf8")) as {
      components: { schemas: Record<string, { properties?: Record<string, unknown> }> };
    };
    const schemas = spec.components.schemas;
    const envProps = Object.keys(schemas.ApiEnvelope?.properties ?? {});
    expect(envProps).toContain("content-type");
    expect(envProps).toContain("@type");
    expect(envProps).toContain("created_at");
    expect(envProps).toContain("class");
    expect(envProps).toContain("class_");
    expect(envProps).not.toContain("contentType");
    expect(envProps).not.toContain("atType");
  });

  test("rejects duplicate JSON names at load with ERR_JSON_NAME_COLLISION naming both fields", async () => {
    const collisionJson = readFileSync(join(CORPUS, "collisions", "duplicate-json-name.json"), "utf8");
    const loaded = await new MetaDataLoader().load([
      new InMemoryStringSource(collisionJson, { id: "duplicate-json-name.json" }),
    ]);
    const err = loaded.errors.find((e) => (e as { code?: string }).code === "ERR_JSON_NAME_COLLISION");
    expect(err).toBeDefined();
    expect(err?.message).toContain("code");
    expect(err?.message).toContain("statusCode");
  });
});

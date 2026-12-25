// The generated WRITE entry points are typed with the entity's insert input.
//
// `update<Entity>` has taken a typed `<Entity>Patch` since FR-035, but `create<Entity>` (and
// `insertPreserving<Entity>`, and a TPH subtype's `create<Sub>` / `update<Sub>ById`) took
// `data: unknown`. After renaming a field, tsc flagged every update and read site but not
// `create<Entity>(db, { oldName: … })`, which failed only at runtime as a ZodError.
//
// Each now takes `z.input<typeof <Entity>InsertSchema>` (exported as `<Entity>Create`), and
// still validates through the schema at runtime. Proven the only way that counts: a caller
// module compiled against the generated tree with the real TS compiler — a correct call is
// clean, a misspelt or missing field is an error at the call site.

import { describe, test, expect, setDefaultTimeout } from "bun:test";
import { COMPILE_TEST_TIMEOUT_MS } from "./compile-timeout.js";
import { symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { MetaDataLoader, InMemoryStringSource, type MetaObject, type MetaRoot } from "@metaobjectsdev/metadata";
import { entityFile } from "../src/generators/entity-file.js";
import { queriesFile } from "../src/generators/queries-file.js";
import { makeRenderContext } from "../src/render-context.js";
import { buildPkMap } from "../src/pk-resolver.js";
import { buildRelationMap } from "../src/relation-resolver.js";
import type { EmittedFile, GenContext } from "../src/generator.js";
import type { Dialect } from "../src/metaobjects-config.js";
import { makeScratchDir, removeTree } from "../src/scratch-dir.js";

setDefaultTimeout(COMPILE_TEST_TIMEOUT_MS);

const MODEL = {
  "metadata.root": {
    package: "brew",
    children: [
      { "object.entity": { name: "Brewer", children: [
        { "source.rdb": { "@table": "brewers" } },
        { "field.long": { name: "id" } },
        { "field.string": { name: "displayName", "@required": true, "@maxLength": 80 } },
        { "field.string": { name: "email", "@required": true } },
        { "field.timestamp": { name: "createdAt", "@required": true, "@autoSet": "onCreate" } },
        { "identity.primary": { name: "pk", "@fields": "id", "@generation": "increment" } },
      ]}},
      { "object.entity": { name: "Keg", children: [
        { "source.rdb": { "@table": "kegs" } },
        { "field.long": { name: "id" } },
        { "field.string": { name: "label", "@required": true } },
        { "field.string": { name: "note" } },
        { "field.timestamp": { name: "createdAt", "@autoSet": "onCreate" } },
        { "identity.primary": { name: "pk", "@fields": "id", "@generation": "increment" } },
      ]}},
      { "object.entity": { name: "Party", "@discriminator": "partyType", children: [
        { "source.rdb": { "@table": "parties" } },
        { "field.long": { name: "id" } },
        { "field.enum": { name: "partyType", "@values": ["Carrier"] } },
        { "field.string": { name: "label", "@required": true } },
        { "identity.primary": { name: "pk", "@fields": "id", "@generation": "increment" } },
      ]}},
      { "object.entity": { name: "Carrier", extends: "Party", "@discriminatorValue": "Carrier", children: [
        { "field.int": { name: "fleetSize" } },
      ]}},
    ],
  },
};

/**
 * A throwaway directory under the scratch root, never under `test/`: the package typecheck
 * compiles `test/**`, so a half-written caller there (or one a killed run left behind, holding
 * a deliberately misspelt call) fails it. Its `node_modules` links to this package's, so the
 * generated tree resolves drizzle-orm / zod to the REAL types.
 */
function makeCompileDir(prefix: string): string {
  const dir = makeScratchDir(prefix);
  symlinkSync(join(import.meta.dir, "..", "node_modules"), join(dir, "node_modules"), "dir");
  return dir;
}

async function loadModel(): Promise<MetaRoot> {
  const result = await new MetaDataLoader({ strict: true }).load([
    new InMemoryStringSource(JSON.stringify(MODEL), { id: "typed-create.json" }),
  ]);
  expect(result.errors.map((e) => e.message)).toEqual([]);
  return result.root;
}

/** `queries: "1.3.5"` writes the queries module an owned copy from 1.3.5 writes: it knows no schema with nulls. */
async function generate(root: MetaRoot, dialect: Dialect, dir: string, queries: "packaged" | "1.3.5" = "packaged"): Promise<EmittedFile[]> {
  const renderContext = makeRenderContext({ outputLayout: "flat",
    dialect,
    loadedRoot: root,
    outDir: dir,
    dbImport: "./db",
    pkMap: buildPkMap(root),
    relationMap: buildRelationMap(root),
  });
  const genCtx = (generator: { filter?: (e: MetaObject) => boolean }, older = false): GenContext => ({
    entities: root.objects(),
    loadedRoot: root,
    matches: (e) => generator.filter?.(e) ?? true,
    projectRoot: dir,
    config: { outputLayout: "flat", outDir: dir, extStyle: "none", dbImport: "./db", dialect } as never,
    renderContext: older ? { ...renderContext, entityCreateBody: false } : renderContext,
    warn: () => {},
  });
  const [entity, query] = [entityFile({ allowlists: false }), queriesFile()];
  return (await Promise.all([entity.generate(genCtx(entity)), query.generate(genCtx(query, queries === "1.3.5"))])).flat();
}

function compile(dir: string, paths: string[]): string[] {
  const program = ts.createProgram(
    paths.map((p) => join(dir, p)),
    {
      strict: true,
      noEmit: true,
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      skipLibCheck: true,
    },
  );
  return ts.getPreEmitDiagnostics(program).map((d) => {
    const where =
      d.file && d.start !== undefined
        ? `${d.file.fileName.slice(dir.length + 1)}:${d.file.getLineAndCharacterOfPosition(d.start).line + 1} `
        : "";
    return `${where}${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`;
  });
}

/** Generate the tree, add `caller.ts` with `body`, compile everything; the caller's diagnostics. */
async function compileCaller(dialect: Dialect, body: string, queries?: "packaged" | "1.3.5"): Promise<{ all: string[]; caller: string[] }> {
  const root = await loadModel();
  const dir = makeCompileDir(`typed-create-${dialect}-`);
  try {
    const files = await generate(root, dialect, dir, queries);
    for (const f of files) writeFileSync(join(dir, f.path), f.content);
    const caller = [
      `import { createBrewer, insertPreservingBrewer } from "./Brewer.queries";`,
      `import { createCarrier, updateCarrierById } from "./Party.queries";`,
      `import { createKeg, insertPreservingKeg } from "./Keg.queries";`,
      `import type { KegCreate, KegCreatePreserving } from "./Keg";`,
      `import type { CarrierCreate } from "./Carrier";`,
      `declare const db: Parameters<typeof createBrewer>[0];`,
      `declare const tphDb: Parameters<typeof createCarrier>[0];`,
      `export async function run(): Promise<void> {`,
      body,
      `}`,
      ``,
    ].join("\n");
    writeFileSync(join(dir, "caller.ts"), caller);
    const all = compile(dir, [...files.map((f) => f.path), "caller.ts"]);
    return { all, caller: all.filter((d) => d.startsWith("caller.ts:")) };
  } finally {
    removeTree(dir);
  }
}

for (const dialect of ["postgres", "sqlite"] as const) {
  describe(`generated create calls are typed with the insert input (${dialect})`, () => {
    test("the signatures name the typed input, not unknown", async () => {
      const root = await loadModel();
      const dir = makeScratchDir(`typed-create-src-${dialect}-`);
      try {
        const files = await generate(root, dialect, dir);
        const brewer = files.find((f) => f.path === "Brewer.ts")!.content.replace(/\s+/g, " ");
        const queries = files.find((f) => f.path === "Brewer.queries.ts")!.content.replace(/\s+/g, " ");
        const party = files.find((f) => f.path === "Party.queries.ts")!.content.replace(/\s+/g, " ");
        expect(brewer).toContain("export type BrewerCreate = z.input<typeof BrewerInsertSchema>;");
        expect(brewer).toContain("export type BrewerCreatePreserving = z.input<typeof BrewerInsertPreservingSchema>;");
        // Spelled through the schema, not the entity module's alias, so an owned queries
        // generator ejected before the alias existed still compiles (owned-generator-skew-compile).
        expect(queries).toContain("data: z.input<typeof BrewerInsertSchema>");
        expect(queries).toContain("data: z.input<typeof BrewerInsertPreservingSchema>");
        expect(queries).toContain('import type { z } from "zod";');
        expect(queries).not.toContain("data: unknown");
        expect(party).not.toContain("data: unknown");
      } finally {
        removeTree(dir);
      }
    });

    test("a correct create / insertPreserving / TPH create + update compiles clean", async () => {
      const { all } = await compileCaller(
        dialect,
        [
          `  await createBrewer(db, { displayName: "Cy", email: "cy@example.com" });`,
          `  await insertPreservingBrewer(db, { displayName: "Cy", email: "cy@example.com", createdAt: "2026-09-21T01:00:00Z" });`,
          `  await createCarrier(tphDb, { partyType: "Carrier", label: "Acme", fleetSize: 3 });`,
          `  await updateCarrierById(tphDb, 1, { fleetSize: 4 });`,
        ].join("\n"),
      );
      expect(all).toEqual([]);
    });

    // A project annotates its own functions with these names and passes the values on, so they
    // take no null (as on 1.3.5) and every version of the queries module takes them.
    for (const queries of ["packaged", "1.3.5"] as const) {
      test(`a value typed <Entity>Create goes into the ${queries} create function`, async () => {
        const { all } = await compileCaller(dialect, [
          `  await createKeg(db, { label: "k" } as KegCreate);`,
          `  await insertPreservingKeg(db, { label: "k" } as KegCreatePreserving);`,
          `  await createCarrier(tphDb, { partyType: "Carrier", label: "Acme" } as CarrierCreate);`,
        ].join("\n"), queries);
        expect(all).toEqual([]);
      });
    }

    test("the packaged create function takes an explicit null, and <Entity>Create holds none", async () => {
      const { all } = await compileCaller(dialect, [
        `  await createKeg(db, { label: "k", note: null, createdAt: null });`,
        `  await insertPreservingKeg(db, { label: "k", note: null });`,
        `  await createCarrier(tphDb, { partyType: "Carrier", label: "Acme", fleetSize: null });`,
        `  // @ts-expect-error a create type never yields null to project code`,
        `  const create: KegCreate = { label: "k", note: null };`,
        `  // @ts-expect-error nor does a subtype's`,
        `  const carrier: CarrierCreate = { partyType: "Carrier", label: "Acme", fleetSize: null };`,
        `  // @ts-expect-error a required field takes no null anywhere`,
        `  await createKeg(db, { label: null });`,
        `  void [create, carrier];`,
      ].join("\n"));
      expect(all).toEqual([]);
    });

    test("a misspelt field in a create call is a compile error at the call site", async () => {
      const { caller } = await compileCaller(
        dialect,
        `  await createBrewer(db, { name: "Cy", email: "cy@example.com" });`,
      );
      expect(caller.length).toBeGreaterThan(0);
      expect(caller.join("\n")).toContain("name");
    });

    test("a missing required field in a create call is a compile error", async () => {
      const { caller } = await compileCaller(dialect, `  await createBrewer(db, { email: "cy@example.com" });`);
      expect(caller.join("\n")).toContain("displayName");
    });

    test("a misspelt field in a TPH subtype create / update is a compile error", async () => {
      const { caller } = await compileCaller(
        dialect,
        [
          `  await createCarrier(tphDb, { partyType: "Carrier", label: "Acme", fleet: 3 });`,
          `  await updateCarrierById(tphDb, 1, { fleet: 4 });`,
        ].join("\n"),
      );
      expect(caller.length).toBe(2);
    });
  });
}

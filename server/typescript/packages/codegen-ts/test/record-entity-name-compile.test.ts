// Regression guard: an entity named `Record` broke the generated TypeScript.
//
// A module that declares (the entity file) or imports (`type Record` from the
// queries file and friends) a local type named `Record` SHADOWS TypeScript's
// built-in `Record<K, V>` utility for the whole file. Every place the generated
// code still spelled the built-in name then resolved to the entity type instead:
//
//   error TS2315: Type 'Record' is not generic.
//
// and a `.$type<Record<…>>()` on a `field.map` column made the table's inferred
// type reference the alias that infers FROM the table — a circular reference on
// top of the shadow. `tsc --noEmit` on the generated tree failed, which is the
// one thing a generated tree may never do.
//
// The fix is at the source: emitted code that lives in a module naming a local
// `Record` writes the index type (`{ [key: string]: V }`) instead of the built-in
// `Record<string, V>` — the same type, no collision. This test generates the
// default generator set a new project gets (the data layer plus the recommended
// service list) for an entity named `Record` and compiles every emitted module
// with the real TS compiler: zero diagnostics or the lane is red.

import { describe, test, expect, setDefaultTimeout } from "bun:test";
import { COMPILE_TEST_TIMEOUT_MS } from "./compile-timeout.js";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import ts from "typescript";
import { MetaDataLoader, InMemoryStringSource } from "@metaobjectsdev/metadata";
import { entityFile } from "../src/generators/entity-file.js";
import { namesFile } from "../src/generators/names-file.js";
import { queriesFile } from "../src/generators/queries-file.js";
import { barrel } from "../src/generators/barrel.js";
import { rulesNamesFile } from "../src/generators/rules-names-file.js";
import { contractTypes } from "../src/generators/contract-types-file.js";
import { serviceFile } from "../src/generators/service-file.js";
import { serviceRoutesFile } from "../src/generators/service-routes-file.js";
import { makeRenderContext } from "../src/render-context.js";
import { buildPkMap } from "../src/pk-resolver.js";
import { buildRelationMap } from "../src/relation-resolver.js";
import type { GenContext } from "../src/generator.js";
import type { Dialect } from "../src/metaobjects-config.js";
import { removeTree } from "../src/scratch-dir.js";

setDefaultTimeout(COMPILE_TEST_TIMEOUT_MS);

// The default generator set: the usual data layer (`meta init` names entityFile,
// namesFile, barrel; queriesFile is the data layer's read/write tier) plus the
// recommended service list (ADR-0067 §5.1: entity, rules-names, contract-types,
// service, service-routes).
function defaultGenerators() {
  return [
    entityFile(),
    namesFile(),
    queriesFile(),
    barrel(),
    rulesNamesFile(),
    contractTypes(),
    serviceFile(),
    serviceRoutesFile(),
  ];
}

const ENUMS = [
  { "field.enum": { name: "status", "@values": ["open", "shut"], "@intValueMap": { open: 0, shut: 1 } } },
  { "field.enum": { name: "tone", "@values": ["low", "high"], "@stringValueMap": { low: "l", high: "h" } } },
];

// `Record` as a single-table subtype: the base's modules import its type. `code` sits in a
// different column per subtype, so the base's parser remaps it.
function subtype(name: string, value: string, column: string, extra: readonly object[] = []): object {
  return {
    "object.entity": {
      name,
      extends: "Entry",
      "@discriminatorValue": value,
      children: [{ "field.string": { name: "code", "@column": column } }, ...extra],
    },
  };
}

const MODELS: Record<string, readonly object[]> = {
  "a write-through entity": [
        {
          // The audit's shape: an entity whose name IS the built-in utility type.
          "object.entity": {
            name: "Record",
            children: [
              { "source.rdb": { "@kind": "table", "@table": "records" } },
              { "field.uuid": { name: "id" } },
              { "identity.primary": { name: "pk", "@fields": "id", "@generation": "uuid" } },
              { "field.string": { name: "label", "@required": true } },
              // field.map emits the built-in `Record<string, V>` in the column's
              // .$type<> — the emit that collided with the local `Record`.
              { "field.map": { name: "attrs", "@valueType": "string" } },
              ...ENUMS,
              { "source.rdb": { "@role": "replica", "@kind": "view", "@view": "v_records" } },
            ],
          },
        },
  ],
  "a single-table subtype": [
    {
      "object.entity": {
        name: "Entry",
        "@discriminator": "kind",
        children: [
          { "source.rdb": { "@kind": "table", "@table": "entries" } },
          { "field.uuid": { name: "id" } },
          { "field.string": { name: "kind", "@required": true } },
          { "identity.primary": { name: "pk", "@fields": "id", "@generation": "uuid" } },
        ],
      },
    },
    subtype("Record", "record", "record_code", [{ "field.map": { name: "attrs", "@valueType": "string" } }, ...ENUMS]),
    subtype("Note", "note", "note_code"),
  ],
};

async function loadRoot(children: readonly object[]): Promise<Awaited<ReturnType<MetaDataLoader["load"]>>["root"]> {
  const json = JSON.stringify({
    "metadata.root": {
      package: "test",
      children,
    },
  });
  const result = await new MetaDataLoader().load([new InMemoryStringSource(json)]);
  if (result.errors.length > 0) {
    throw new Error(`Loader errors:\n${result.errors.map((e) => e.message).join("\n")}`);
  }
  return result.root;
}

// ONE copy of every shared dependency in the program. The package's own node_modules
// carries zod 3 / drizzle 0.38 while @metaobjectsdev/runtime-ts (the service tier's
// imports) carries its OWN nested zod 4 / drizzle 0.45; without this mapping the
// generated schema's ZodObject and runtime-ts's ZodTypeAny come from two copies and
// every service module fails to compile for EVERY entity name — a harness artifact,
// not the emit's. An adopter's project has one copy of each, which is what this
// reproduces: the generated code resolves against the copies runtime-ts was typed
// against. (skipLibCheck keeps the verdict about the generated modules.)
const RUNTIME_TS_NM = resolve(import.meta.dir, "..", "node_modules", "@metaobjectsdev", "runtime-ts", "node_modules");
const UNIFIED_PATHS: Record<string, string[]> = {
  zod: [join(RUNTIME_TS_NM, "zod")],
  "drizzle-orm": [join(RUNTIME_TS_NM, "drizzle-orm")],
  "drizzle-orm/*": [join(RUNTIME_TS_NM, "drizzle-orm", "*")],
  fastify: [join(RUNTIME_TS_NM, "fastify")],
  hono: [join(RUNTIME_TS_NM, "hono")],
};

function formatDiagnostics(dir: string, diagnostics: readonly ts.Diagnostic[]): string[] {
  return diagnostics.map((d) => {
    const where =
      d.file && d.start !== undefined
        ? `${d.file.fileName.slice(dir.length + 1)}:${d.file.getLineAndCharacterOfPosition(d.start).line + 1} `
        : "";
    return `${where}${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`;
  });
}

async function genAndCompile(dialect: Dialect, children: readonly object[]): Promise<string[]> {
  const root = await loadRoot(children);
  const dir = mkdtempSync(join(import.meta.dir, "tmp-record-entity-name-"));
  try {
    const renderContext = makeRenderContext({ outputLayout: "flat",
      dialect,
      loadedRoot: root,
      outDir: dir,
      dbImport: "~/db",
      pkMap: buildPkMap(root),
      relationMap: buildRelationMap(root),
    });
    const generators = defaultGenerators();
    const ctx: GenContext = {
      entities: root.objects(),
      loadedRoot: root,
      matches: () => true,
      projectRoot: dir,
      config: { outputLayout: "flat", outDir: dir, extStyle: "js", dbImport: "~/db", dialect } as never,
      renderContext,
      warn: () => {},
    };
    // Each generator runs with its OWN filter, exactly as runner.ts composes it.
    const files = (
      await Promise.all(generators.map((g) => g.generate({ ...ctx, matches: (e) => g.filter?.(e) ?? true })))
    ).flat();
    expect(files.length).toBeGreaterThan(0);
    // The tier under test is present by name — a gate that compiles nothing passes.
    const emitted = new Set(files.map((f) => f.path));
    const queries = children.length > 1 ? "Entry.queries.ts" : "Record.queries.ts";
    for (const expected of ["Record.ts", "Record.names.ts", queries, "index.ts"]) {
      expect([...emitted]).toContain(expected);
    }
    for (const f of files) {
      mkdirSync(join(dir, f.path, ".."), { recursive: true });
      writeFileSync(join(dir, f.path), f.content);
    }
    writeFileSync(join(dir, "package.json"), JSON.stringify({ type: "module" }));
    const program = ts.createProgram(files.map((f) => join(dir, f.path)), {
      strict: true,
      noEmit: true,
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      skipLibCheck: true,
      baseUrl: resolve(import.meta.dir, ".."),
      paths: UNIFIED_PATHS,
    });
    return formatDiagnostics(dir, ts.getPreEmitDiagnostics(program));
  } finally {
    removeTree(dir);
  }
}

describe("an entity named Record generates TypeScript that compiles (TS2315 guard)", () => {
  for (const dialect of ["postgres", "sqlite"] as const) {
    for (const [shape, children] of Object.entries(MODELS)) {
      test(`${dialect}, ${shape}: the default generator set compiles with zero diagnostics`, async () => {
        expect(await genAndCompile(dialect, children)).toEqual([]);
      });
    }
  }
});
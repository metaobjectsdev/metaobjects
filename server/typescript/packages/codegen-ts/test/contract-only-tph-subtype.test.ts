// Contract-only target (`runtime: false`) with a one-table (TPH) hierarchy.
//
// A generated package targeting `runtime: false` must compile without
// `@metaobjectsdev/runtime-ts` or `drizzle-orm` installed. A TPH subtype goes
// through `value-object-file.ts`, which emits filter/sort allowlists importing
// `@metaobjectsdev/runtime-ts/drizzle-fastify`; on a contract-only target those
// allowlists must be skipped while the pure client `<Sub>Filter` type, schemas,
// interface and constants remain.
//
// Also checks the other artifacts a contract-only target emits alongside a TPH
// hierarchy (views/projections, contractTypes() service contracts, and the
// barrel) so any other `@metaobjectsdev/runtime-ts` leak surfaces in the real
// TypeScript compile.

import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import ts from "typescript";
import { InMemoryStringSource, MetaDataLoader, type MetaRoot } from "@metaobjectsdev/metadata";
import { barrel, contractTypes, entityFile, namesFile } from "../src/generators/index.js";
import { defineConfig } from "../src/metaobjects-config.js";
import { runGen } from "../src/runner.js";
import { makeScratchDir, removeTree } from "../src/scratch-dir.js";
import { COMPILE_TEST_TIMEOUT_MS } from "./compile-timeout.js";

setDefaultTimeout(COMPILE_TEST_TIMEOUT_MS);

const META = JSON.stringify({
  "metadata.root": {
    package: "acme::shelter",
    children: [
      {
        "object.entity": {
          name: "Animal",
          "@discriminator": "kind",
          children: [
            { "source.rdb": { "@table": "animals" } },
            { "field.long": { name: "id" } },
            { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
            { "field.enum": { name: "kind", "@values": ["Dog", "Cat"], "@filterable": true } },
            { "field.string": { name: "species", "@filterable": true } },
          ],
        },
      },
      {
        "object.entity": {
          name: "Dog",
          extends: "Animal",
          "@discriminatorValue": "Dog",
          children: [
            { "field.string": { name: "breed", "@filterable": true } },
            { "field.boolean": { name: "goodBoy" } },
          ],
        },
      },
      {
        "object.entity": {
          name: "Cat",
          extends: "Animal",
          "@discriminatorValue": "Cat",
          children: [
            { "field.int": { name: "livesLeft", "@filterable": true } },
          ],
        },
      },
      {
        "object.entity": {
          name: "AuditNote",
          children: [
            { "field.long": { name: "id" } },
            { "identity.primary": { name: "pk", "@fields": ["id"] } },
            { "field.string": { name: "body", "@filterable": true } },
          ],
        },
      },
      {
        "object.value": {
          name: "AdoptInput",
          children: [
            { "field.long": { name: "animalId" } },
            { "field.string": { name: "adopterName", "@required": true } },
          ],
        },
      },
      {
        "object.projection": {
          name: "DogSummary",
          children: [
            { "source.rdb": { "@kind": "view", "@view": "v_dog_summary" } },
            { "field.long": { name: "id", extends: "Animal.id" } },
            { "field.string": { name: "breed", extends: "Dog.breed" } },
            { "identity.primary": { name: "pk", extends: "Animal.pk" } },
          ],
        },
      },
      {
        "api.operational": {
          name: "Shelter",
          children: [
            {
              "operation.command": {
                name: "adoptDog",
                "@inputRef": "AdoptInput",
                "@outputRef": "Dog",
                "@errors": ["already_adopted"],
              },
            },
            {
              "operation.query": {
                name: "listDogs",
                "@outputRef": "Dog",
                "@many": true,
              },
            },
            {
              "operation.query": {
                name: "listAnimals",
                "@outputRef": "Animal",
                "@many": true,
              },
            },
          ],
        },
      },
    ],
  },
});

const scratch: string[] = [];
afterAll(() => {
  for (const d of scratch) removeTree(d);
});

async function loadModel(): Promise<MetaRoot> {
  const { root, errors } = await new MetaDataLoader().load([new InMemoryStringSource(META, { id: "meta.shelter.json" })]);
  expect(errors.map((e) => e.message)).toEqual([]);
  return root;
}

/** A scratch project with ONLY `zod` installed — no `@metaobjectsdev/runtime-ts`, no `drizzle-orm`. */
function makeContractProject(): string {
  const dir = makeScratchDir("contract-only-tph-");
  scratch.push(dir);
  const require = createRequire(import.meta.url);
  mkdirSync(join(dir, "node_modules"), { recursive: true });
  symlinkSync(dirname(require.resolve("zod/package.json")), join(dir, "node_modules", "zod"), "dir");
  writeFileSync(join(dir, "package.json"), JSON.stringify({ type: "module" }));
  return dir;
}

function collectTsFiles(rootDir: string): Record<string, string> {
  const files: Record<string, string> = {};
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) walk(full);
      else if (full.endsWith(".ts")) files[full.slice(rootDir.length + 1)] = readFileSync(full, "utf8");
    }
  };
  if (existsSync(rootDir)) walk(rootDir);
  return files;
}

function compileTree(outDir: string, files: readonly string[]): string[] {
  const program = ts.createProgram(
    files.map((f) => join(outDir, f)),
    {
      strict: true,
      noEmit: true,
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.NodeNext,
      moduleResolution: ts.ModuleResolutionKind.NodeNext,
      skipLibCheck: true,
      verbatimModuleSyntax: true,
      exactOptionalPropertyTypes: true,
      noUncheckedIndexedAccess: true,
    },
  );
  return ts.getPreEmitDiagnostics(program).map((d) => {
    const where =
      d.file && d.start !== undefined
        ? `${d.file.fileName.slice(outDir.length + 1)}:${d.file.getLineAndCharacterOfPosition(d.start).line + 1}`
        : "";
    return `${where} ${ts.flattenDiagnosticMessageText(d.messageText, " ")}`;
  });
}

describe("contract-only target (runtime: false) with a one-table hierarchy", () => {
  test("compiles without @metaobjectsdev/runtime-ts or drizzle-orm installed", async () => {
    const root = await loadModel();
    const dir = makeContractProject();
    await runGen({
      config: defineConfig({
        outDir: "gen",
        extStyle: "js",
        dbImport: "~/db",
        dialect: "postgres",
        outputLayout: "package",
        targets: {
          contracts: { outDir: "gen", runtime: false, outputLayout: "package" },
        },
        generators: [
          entityFile({ target: "contracts" }),
          barrel({ target: "contracts" }),
          contractTypes({ target: "contracts" }),
          namesFile({ target: "contracts" }),
        ],
      }),
      metadata: root,
      projectRoot: dir,
    });

    const outDir = join(dir, "gen");
    const files = collectTsFiles(outDir);
    const paths = Object.keys(files).sort();

    expect(paths).toContain("acme/shelter/Animal.ts");
    expect(paths).toContain("acme/shelter/Dog.ts");
    expect(paths).toContain("acme/shelter/Cat.ts");
    expect(paths).toContain("acme/shelter/DogSummary.ts");
    expect(paths).toContain("acme/shelter/AuditNote.ts");
    expect(paths).toContain("acme/shelter/operations.contract.ts");
    expect(paths).toContain("index.ts");

    expect(compileTree(outDir, paths)).toEqual([]);

    for (const [path, content] of Object.entries(files)) {
      expect({ path, hasRuntimeTs: content.includes("@metaobjectsdev/runtime-ts") }).toEqual({
        path,
        hasRuntimeTs: false,
      });
      expect({ path, hasDrizzle: content.includes("drizzle-orm") }).toEqual({
        path,
        hasDrizzle: false,
      });
    }

    for (const sub of ["Dog", "Cat"]) {
      const text = files[`acme/shelter/${sub}.ts`]!;
      expect(text).toContain(`export interface ${sub}`);
      expect(text).toContain(`export const ${sub}Schema`);
      expect(text).toContain(`export const ${sub}InsertSchema`);
      expect(text).toContain(`export const ${sub}UpdateSchema`);
      expect(text).toContain(`export const ${sub} =`);
      expect(text).toContain(`export type ${sub}Filter =`);
      expect(text).not.toContain(`FilterAllowlist`);
      expect(text).not.toContain(`SortAllowlist`);
    }
  });

  test("runtime target still emits subtype allowlists and runtime-ts imports", async () => {
    const root = await loadModel();
    const dir = makeScratchDir("runtime-tph-");
    scratch.push(dir);
    await runGen({
      config: defineConfig({
        outDir: "gen",
        extStyle: "js",
        dbImport: "~/db",
        dialect: "postgres",
        outputLayout: "package",
        targets: {
          server: { outDir: "gen", runtime: true, outputLayout: "package" },
        },
        generators: [entityFile({ target: "server" })],
      }),
      metadata: root,
      projectRoot: dir,
    });

    const files = collectTsFiles(join(dir, "gen"));
    for (const sub of ["Dog", "Cat"]) {
      const text = files[`acme/shelter/${sub}.ts`]!;
      expect(text).toContain("@metaobjectsdev/runtime-ts/drizzle-fastify");
      expect(text).toContain(`export const ${sub}FilterAllowlist`);
      expect(text).toContain(`export const ${sub}SortAllowlist`);
      expect(text).toContain(`export type ${sub}Filter =`);
    }
    const auditNote = files["acme/shelter/AuditNote.ts"]!;
    expect(auditNote).toContain("@metaobjectsdev/runtime-ts/drizzle-fastify");
    expect(auditNote).toContain("export const AuditNoteFilterAllowlist");
    expect(auditNote).toContain("export const AuditNoteSortAllowlist");
  });
});

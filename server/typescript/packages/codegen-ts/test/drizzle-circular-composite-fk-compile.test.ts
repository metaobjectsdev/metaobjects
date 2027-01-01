// Regression guard: Drizzle tables whose composite foreign keys form a cycle
// (two-entity A <-> B, three-entity A -> B -> C -> A) must type-check cleanly
// under `strict: true` and `verbatimModuleSyntax: true` on SQLite, Postgres,
// and MySQL.
//
// Without an explicit return-type annotation on the table extraConfig callback
// (`(table): SQLiteTableExtraConfigValue[] => [...]` / `PgTableExtraConfigValue[]`
// / `MySqlTableExtraConfigValue[]`), TypeScript cannot break the circular type
// dependency between the exported table constants (TS7022 / TS7024 / TS2769).
//
// Tables without a composite foreign key keep the unannotated callback so their
// generated output stays byte-for-byte unchanged.

import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { InMemoryStringSource, MetaDataLoader, type MetaObject, type MetaRoot } from "@metaobjectsdev/metadata";
import { COMPILE_TEST_TIMEOUT_MS } from "./compile-timeout.js";
import { entityFile } from "../src/generators/entity-file.js";
import { queriesFile } from "../src/generators/queries-file.js";
import { barrel } from "../src/generators/barrel.js";
import { makeRenderContext } from "../src/render-context.js";
import { buildPkMap } from "../src/pk-resolver.js";
import { buildRelationMap } from "../src/relation-resolver.js";
import type { EmittedFile, GenContext } from "../src/generator.js";
import type { Dialect } from "../src/metaobjects-config.js";
import { makeScratchDir, removeTree } from "../src/scratch-dir.js";

setDefaultTimeout(COMPILE_TEST_TIMEOUT_MS);

const DIALECTS: readonly Dialect[] = ["sqlite", "postgres", "mysql"];

const EXPECTED_EXTRA_CONFIG_TYPE: Record<Dialect, string> = {
  sqlite: "SQLiteTableExtraConfigValue",
  postgres: "PgTableExtraConfigValue",
  mysql: "MySqlTableExtraConfigValue",
};

const TWO_ENTITY_CIRCLE = {
  "metadata.root": {
    package: "acme::shop",
    children: [
      {
        "object.entity": {
          name: "Order",
          children: [
            { "source.rdb": { "@table": "orders" } },
            { "field.long": { name: "tenantId" } },
            { "field.long": { name: "id" } },
            { "field.long": { name: "currentRevisionId" } },
            { "identity.primary": { name: "pk", "@fields": ["tenantId", "id"] } },
            {
              "identity.reference": {
                name: "currentRevision",
                "@fields": ["tenantId", "currentRevisionId"],
                "@references": "Revision",
              },
            },
          ],
        },
      },
      {
        "object.entity": {
          name: "Revision",
          children: [
            { "source.rdb": { "@table": "revisions" } },
            { "field.long": { name: "tenantId" } },
            { "field.long": { name: "id" } },
            { "field.long": { name: "orderId", "@required": true } },
            { "identity.primary": { name: "pk", "@fields": ["tenantId", "id"] } },
            {
              "identity.reference": {
                name: "order",
                "@fields": ["tenantId", "orderId"],
                "@references": "Order",
              },
            },
          ],
        },
      },
    ],
  },
};

const THREE_ENTITY_CIRCLE = {
  "metadata.root": {
    package: "acme::ring",
    children: [
      {
        "object.entity": {
          name: "Alpha",
          children: [
            { "source.rdb": { "@table": "alphas" } },
            { "field.long": { name: "tenantId" } },
            { "field.long": { name: "id" } },
            { "field.long": { name: "betaId" } },
            { "identity.primary": { name: "pk", "@fields": ["tenantId", "id"] } },
            {
              "identity.reference": {
                name: "beta",
                "@fields": ["tenantId", "betaId"],
                "@references": "Beta",
              },
            },
          ],
        },
      },
      {
        "object.entity": {
          name: "Beta",
          children: [
            { "source.rdb": { "@table": "betas" } },
            { "field.long": { name: "tenantId" } },
            { "field.long": { name: "id" } },
            { "field.long": { name: "gammaId" } },
            { "identity.primary": { name: "pk", "@fields": ["tenantId", "id"] } },
            {
              "identity.reference": {
                name: "gamma",
                "@fields": ["tenantId", "gammaId"],
                "@references": "Gamma",
              },
            },
          ],
        },
      },
      {
        "object.entity": {
          name: "Gamma",
          children: [
            { "source.rdb": { "@table": "gammas" } },
            { "field.long": { name: "tenantId" } },
            { "field.long": { name: "id" } },
            { "field.long": { name: "alphaId" } },
            { "identity.primary": { name: "pk", "@fields": ["tenantId", "id"] } },
            {
              "identity.reference": {
                name: "alpha",
                "@fields": ["tenantId", "alphaId"],
                "@references": "Alpha",
              },
            },
          ],
        },
      },
    ],
  },
};

const ONE_WAY_AND_SELF_REF = {
  "metadata.root": {
    package: "acme::tree",
    children: [
      {
        "object.entity": {
          name: "Account",
          children: [
            { "source.rdb": { "@table": "accounts" } },
            { "field.long": { name: "tenantId", "@required": true } },
            { "field.long": { name: "id", "@required": true } },
            { "field.string": { name: "code", "@required": true } },
            { "identity.primary": { name: "pk", "@fields": ["tenantId", "id"] } },
            { "identity.secondary": { name: "accounts_code_uniq", "@fields": ["tenantId", "code"] } },
          ],
        },
      },
      {
        "object.entity": {
          name: "Entry",
          children: [
            { "source.rdb": { "@table": "entries" } },
            { "field.long": { name: "id", "@required": true } },
            { "field.long": { name: "tenantId", "@required": true } },
            { "field.long": { name: "accountId", "@required": true } },
            { "identity.primary": { name: "pk", "@fields": ["id"] } },
            {
              "identity.reference": {
                name: "account",
                "@fields": ["tenantId", "accountId"],
                "@references": "Account",
              },
            },
          ],
        },
      },
      {
        "object.entity": {
          name: "Folder",
          children: [
            { "source.rdb": { "@table": "folders" } },
            { "field.long": { name: "tenantId", "@required": true } },
            { "field.long": { name: "folderId", "@required": true } },
            { "field.long": { name: "parentFolderId" } },
            { "identity.primary": { name: "pk", "@fields": ["tenantId", "folderId"] } },
            {
              "identity.reference": {
                name: "parent",
                "@fields": ["tenantId", "parentFolderId"],
                "@references": "Folder.tenantId,folderId",
              },
            },
          ],
        },
      },
      {
        "object.entity": {
          name: "Tag",
          children: [
            { "source.rdb": { "@table": "tags" } },
            { "field.long": { name: "id", "@required": true } },
            { "field.long": { name: "parentTagId" } },
            { "field.enum": { name: "kind", "@values": ["core", "custom"] } },
            { "identity.primary": { name: "pk", "@fields": ["id"] } },
            {
              "identity.reference": {
                name: "parentTag",
                "@fields": ["parentTagId"],
                "@references": "Tag",
              },
            },
          ],
        },
      },
    ],
  },
};

function makeCompileDir(prefix: string): string {
  const dir = makeScratchDir(prefix);
  symlinkSync(join(import.meta.dir, "..", "node_modules"), join(dir, "node_modules"), "dir");
  return dir;
}

async function loadModel(model: unknown, id: string): Promise<MetaRoot> {
  const result = await new MetaDataLoader({ strict: true }).load([
    new InMemoryStringSource(JSON.stringify(model), { id }),
  ]);
  expect(result.errors.map((e) => e.message)).toEqual([]);
  return result.root;
}

function compile(dir: string, files: readonly EmittedFile[]): string[] {
  const program = ts.createProgram(
    files.map((f) => join(dir, f.path)),
    {
      strict: true,
      noEmit: true,
      verbatimModuleSyntax: true,
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      skipLibCheck: true,
    },
  );
  return ts.getPreEmitDiagnostics(program).map((d) => {
    const where =
      d.file !== undefined && d.start !== undefined
        ? (() => {
            const { line, character } = d.file.getLineAndCharacterOfPosition(d.start);
            return `${d.file.fileName.slice(dir.length + 1)}(${line + 1},${character + 1}): `;
          })()
        : "";
    return `${where}TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`;
  });
}

async function generateAndCompile(
  model: unknown,
  dialect: Dialect,
  opts: { includeQueriesAndBarrel?: boolean } = {},
): Promise<{ files: EmittedFile[]; diagnostics: string[] }> {
  const root = await loadModel(model, `circular-composite-fk-${dialect}.json`);
  const dir = makeCompileDir(`mo-circular-comp-fk-${dialect}-`);
  try {
    const renderContext = makeRenderContext({
      outputLayout: "flat",
      dialect,
      loadedRoot: root,
      outDir: dir,
      dbImport: "./db",
      extStyle: "js",
      pkMap: buildPkMap(root),
      relationMap: buildRelationMap(root),
    });
    const makeGenCtx = (generator: { filter?: (e: MetaObject) => boolean }): GenContext => ({
      entities: root.objects(),
      loadedRoot: root,
      matches: (e) => generator.filter?.(e) ?? true,
      projectRoot: dir,
      config: { outputLayout: "flat", outDir: dir, extStyle: "js", dbImport: "./db", dialect } as never,
      renderContext,
      warn: () => {},
    });
    const entityGen = entityFile({ allowlists: false });
    const emitted: EmittedFile[] = [...(await entityGen.generate(makeGenCtx(entityGen)))];
    if (opts.includeQueriesAndBarrel) {
      const queriesGen = queriesFile();
      const barrelGen = barrel();
      emitted.push(...(await queriesGen.generate(makeGenCtx(queriesGen))));
      emitted.push(...(await barrelGen.generate(makeGenCtx(barrelGen))));
    }
    for (const f of emitted) {
      writeFileSync(join(dir, f.path), f.content);
    }
    const diagnostics = compile(dir, emitted);
    return { files: emitted, diagnostics };
  } finally {
    removeTree(dir);
  }
}

describe("circular composite foreign keys compile cleanly (Drizzle)", () => {
  for (const dialect of DIALECTS) {
    test(`two-entity circle compiles with zero diagnostics on ${dialect}`, async () => {
      const { files, diagnostics } = await generateAndCompile(TWO_ENTITY_CIRCLE, dialect, {
        includeQueriesAndBarrel: true,
      });
      expect(diagnostics).toEqual([]);
      const expectedType = EXPECTED_EXTRA_CONFIG_TYPE[dialect];
      for (const name of ["Order.ts", "Revision.ts"]) {
        const content = files.find((f) => f.path === name)?.content;
        expect(content).toBeDefined();
        expect(content).toContain(`(table): ${expectedType}[] =>`);
        expect(content).toContain(`type ${expectedType}`);
      }
    });
  }

  for (const dialect of DIALECTS) {
    test(`three-entity circle compiles with zero diagnostics on ${dialect}`, async () => {
      const { diagnostics } = await generateAndCompile(THREE_ENTITY_CIRCLE, dialect);
      expect(diagnostics).toEqual([]);
    });
  }

  for (const dialect of DIALECTS) {
    test(`one-direction composite FK, self-ref composite FK, and non-composite-FK tables compile on ${dialect}`, async () => {
      const { files, diagnostics } = await generateAndCompile(ONE_WAY_AND_SELF_REF, dialect);
      expect(diagnostics).toEqual([]);

      const expectedType = EXPECTED_EXTRA_CONFIG_TYPE[dialect];

      // Tables WITH a composite foreign key get the return type annotation.
      for (const name of ["Entry.ts", "Folder.ts"]) {
        const content = files.find((f) => f.path === name)?.content;
        expect(content).toBeDefined();
        expect(content).toContain(`(table): ${expectedType}[] =>`);
        expect(content).toContain(`type ${expectedType}`);
      }

      // Tables WITHOUT a composite foreign key stay unchanged (no extra config type annotation or import).
      for (const name of ["Account.ts", "Tag.ts"]) {
        const content = files.find((f) => f.path === name)?.content;
        expect(content).toBeDefined();
        expect(content).not.toContain("TableExtraConfigValue");
        expect(content).toContain("}, (table) => ");
      }
    });
  }
});

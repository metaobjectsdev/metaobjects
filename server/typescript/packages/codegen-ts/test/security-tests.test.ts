// Unit, reference-parity, and strict-compile tests for `securityTests()` (`security-tests`).

import { describe, expect, test, setDefaultTimeout } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { InMemoryStringSource, loadUris, MetaDataLoader } from "@metaobjectsdev/metadata";
import { librarySources } from "@metaobjectsdev/metadata/library";
import { defineConfig, runGen } from "../src/index.js";
import {
  entityFile,
  routesFile,
  routesFileHono,
  securityTests,
  serviceFile,
  serviceRoutesFile,
  serviceRoutesHonoFile,
  contractTypes,
} from "../src/generators/index.js";
import { securityTests as refSecurityTests } from "../src/reference/security-tests.js";
import { makeScratchDir, removeTree } from "../src/scratch-dir.js";
import { COMPILE_TEST_TIMEOUT_MS } from "./compile-timeout.js";

setDefaultTimeout(COMPILE_TEST_TIMEOUT_MS);

const REPO_ROOT = resolve(import.meta.dir, "..", "..", "..", "..", "..");
const GUARDED_META = join(REPO_ROOT, "fixtures", "security-tests-conformance", "guarded-full", "meta.json");
const OPS_META = join(REPO_ROOT, "fixtures", "security-tests-conformance", "operations-and-rules", "meta.json");
const EMPTY_META = join(REPO_ROOT, "fixtures", "security-tests-conformance", "empty-sourceless", "meta.json");

async function loadModel(
  file: string,
  opts?: { guard?: "required" | "open"; pagination?: { defaultLimit: number; maxLimit: number } },
) {
  const loaded = await loadUris([pathToFileURL(file).href]);
  expect(loaded.errors).toEqual([]);
  if (opts?.guard !== undefined) loaded.root.apiGuard = opts.guard;
  if (opts?.pagination !== undefined) loaded.root.apiPagination = opts.pagination;
  return loaded.root;
}

describe("securityTests() generator", () => {
  test("emits bun:test, vitest, and jest imports, with zero MetaObjects imports", async () => {
    const root = await loadModel(GUARDED_META, { guard: "required" });
    for (const [fw, expectedImport] of [
      ["bun", 'import { afterAll, beforeAll, describe, expect, test } from "bun:test";'],
      ["vitest", 'import { afterAll, beforeAll, describe, expect, test } from "vitest";'],
      ["jest", 'import { afterAll, beforeAll, describe, expect, test } from "@jest/globals";'],
    ] as const) {
      const dir = makeScratchDir(`sec-fw-${fw}-`);
      try {
        await runGen({
          config: defineConfig({
            outDir: dir,
            extStyle: "js",
            dialect: "sqlite",
            dbImport: "./db",
            apiPrefix: "/api",
            generators: [securityTests({ framework: fw })],
          }),
          metadata: root,
          projectRoot: dir,
        });
        const content = readFileSync(join(dir, "security/security.test.ts"), "utf8");
        expect(content).toContain(expectedImport);
        expect(content).toContain('import { harness } from "./security.harness.js";');
        expect(content).not.toMatch(/from\s+["']@metaobjectsdev\//);
        expect(content).toContain("acme::catalog.Item.list");
        expect(content).toContain("limit=1001 -> 400 limit_too_large");
        expect(content).toContain("route inventory — every served route is declared in the model or allowed");
      } finally {
        removeTree(dir);
      }
    }
  });

  test("auto-detects test framework from package.json (vitest, else jest, else bun)", async () => {
    const root = await loadModel(GUARDED_META, { guard: "required" });
    for (const [deps, expected] of [
      [{ vitest: "^3.0.0" }, 'from "vitest"'],
      [{ jest: "^29.0.0" }, 'from "@jest/globals"'],
      [{}, 'from "bun:test"'],
    ] as const) {
      const dir = makeScratchDir("sec-detect-");
      try {
        writeFileSync(join(dir, "package.json"), JSON.stringify({ devDependencies: deps }), "utf8");
        await runGen({
          config: defineConfig({
            outDir: join(dir, "gen"),
            extStyle: "none",
            dialect: "sqlite",
            dbImport: "./db",
            generators: [securityTests()],
          }),
          metadata: root,
          projectRoot: dir,
        });
        const content = readFileSync(join(dir, "gen/security/security.test.ts"), "utf8");
        expect(content).toContain(expected);
        expect(content).toContain('import { harness } from "./security.harness";');
      } finally {
        removeTree(dir);
      }
    }
  });

  test("built-in and reference template produce byte-identical output across guarded and operations models", async () => {
    const guarded = await loadModel(GUARDED_META, { guard: "required" });
    const ops = await loadModel(OPS_META, {
      guard: "required",
      pagination: { defaultLimit: 20, maxLimit: 100 },
    });

    for (const [label, root, opts] of [
      ["guarded default", guarded, {}],
      ["guarded custom harness + vitest", guarded, { harnessImport: "../custom-harness.js", framework: "vitest" as const, path: "custom/sec.test.ts" }],
      ["operations + custom pagination", ops, { framework: "jest" as const }],
      ["service surface", guarded, { surface: "service" as const }],
      ["expose narrowed", guarded, { expose: ["list", "get"] as const }],
    ] as const) {
      const aDir = makeScratchDir("sec-ref-a-");
      const bDir = makeScratchDir("sec-ref-b-");
      try {
        const cfg = (outDir: string, gen: ReturnType<typeof securityTests>) =>
          defineConfig({ outDir, extStyle: "js", dialect: "sqlite", dbImport: "./db", apiPrefix: "/api", generators: [gen] });
        await runGen({ config: cfg(aDir, securityTests(opts)), metadata: root, projectRoot: aDir });
        await runGen({ config: cfg(bDir, refSecurityTests(opts)), metadata: root, projectRoot: bDir });
        const rel = opts.path ?? "security/security.test.ts";
        expect(readFileSync(join(bDir, rel), "utf8"), label).toBe(readFileSync(join(aDir, rel), "utf8"));
      } finally {
        removeTree(aDir);
        removeTree(bDir);
      }
    }
  });

  test("emits nothing for a sourceless model", async () => {
    const root = await loadModel(EMPTY_META);
    const dir = makeScratchDir("sec-empty-");
    try {
      const result = await runGen({
        config: defineConfig({ outDir: dir, extStyle: "none", generators: [securityTests()] }),
        metadata: root,
        projectRoot: dir,
      });
      expect(result.files).toEqual([]);
    } finally {
      removeTree(dir);
    }
  });

  test("auto-detects routes, routes-hono, and service surfaces from sibling generators", async () => {
    const root = await loadModel(GUARDED_META, { guard: "required" });
    const run = async (gens: ReturnType<typeof securityTests>[]) => {
      const dir = makeScratchDir("sec-surface-");
      try {
        await runGen({
          config: defineConfig({
            outDir: dir,
            extStyle: "none",
            dialect: "sqlite",
            dbImport: "./db",
            apiPrefix: "/api",
            generators: gens,
          }),
          metadata: root,
          projectRoot: dir,
        });
        return readFileSync(join(dir, "security/security.test.ts"), "utf8");
      } finally {
        removeTree(dir);
      }
    };

    const flatRoutes = await run([entityFile(), routesFile(), securityTests()]);
    expect(flatRoutes).toContain("/api/item_tags");
    expect(flatRoutes).toContain("/api/assets/book");
    expect(flatRoutes).toContain("/api/items/{id}/tags");

    const flatHono = await run([entityFile(), routesFileHono(), securityTests()]);
    expect(flatHono).toContain("/api/item_tags");
    expect(flatHono).not.toContain("/api/assets/book");
    expect(flatHono).not.toContain("/api/items/{id}/tags");

    const serviceFastify = await run([entityFile(), contractTypes(), serviceFile(), serviceRoutesFile(), securityTests()]);
    expect(serviceFastify).not.toContain("/api/item_tags");
    expect(serviceFastify).toContain("/api/assets/book");
    expect(serviceFastify).toContain("/api/items/{id}/tags");

    const serviceHono = await run([entityFile(), contractTypes(), serviceFile(), serviceRoutesHonoFile(), securityTests()]);
    expect(serviceHono).toBe(serviceFastify);
  });

  test("refuses an unknown surface or framework at construction time", () => {
    expect(() => securityTests({ surface: "graphql" as never })).toThrow(/unknown security-tests surface/);
    expect(() => refSecurityTests({ surface: "graphql" as never })).toThrow(/unknown security-tests surface/);
    expect(() => securityTests({ framework: "mocha" as never })).toThrow(/not one of bun, vitest, jest/);
  });

  test("emitted file compiles cleanly under strict tsc --init options (NodeNext, verbatimModuleSyntax, exactOptionalPropertyTypes)", async () => {
    const root = await loadModel(OPS_META, {
      guard: "required",
      pagination: { defaultLimit: 20, maxLimit: 100 },
    });
    const dir = makeScratchDir("sec-compile-");
    try {
      await runGen({
        config: defineConfig({
          outDir: dir,
          extStyle: "js",
          dialect: "postgres",
          dbImport: "./db",
          apiPrefix: "/api",
          generators: [securityTests({ framework: "bun" })],
        }),
        metadata: root,
        projectRoot: dir,
      });
      // Minimal adopter harness matching the emitted SecurityHarness contract.
      mkdirSync(join(dir, "security"), { recursive: true });
      writeFileSync(join(dir, "package.json"), JSON.stringify({ type: "module" }), "utf8");
      writeFileSync(
        join(dir, "security/security.harness.ts"),
        [
          "export const harness = {",
          "  async createApp() {",
          "    return {",
          "      async request(_req: { method: string; path: string; headers?: Record<string, string> | undefined; body?: unknown }) {",
          "        return { status: 200, json: () => ({}) };",
          "      },",
          "      routes: () => [] as Array<{ method: string; path: string }>,",
          "    };",
          "  },",
          "  as: (_grants: readonly string[] | null): Record<string, string> => ({}),",
          '  allow: ["GET /health"],',
          "};",
          "",
        ].join("\n"),
        "utf8",
      );
      // Ambient stub for `bun:test` so tsc compiles without relying on @types/bun globals.
      writeFileSync(
        join(dir, "bun-test-stub.d.ts"),
        [
          'declare module "bun:test" {',
          "  export function describe(name: string, fn: () => void): void;",
          "  export function test(name: string, fn: () => void | Promise<void>): void;",
          "  export function beforeAll(fn: () => void | Promise<void>): void;",
          "  export function afterAll(fn: () => void | Promise<void>): void;",
          "  export function expect(actual: unknown): { toBe(v: unknown): void; toEqual(v: unknown): void; not: { toBe(v: unknown): void } };",
          "}",
          "",
        ].join("\n"),
        "utf8",
      );

      const options: ts.CompilerOptions = {
        module: ts.ModuleKind.NodeNext,
        moduleResolution: ts.ModuleResolutionKind.NodeNext,
        target: ts.ScriptTarget.ESNext,
        strict: true,
        noUncheckedIndexedAccess: true,
        exactOptionalPropertyTypes: true,
        verbatimModuleSyntax: true,
        isolatedModules: true,
        noEmit: true,
        skipLibCheck: true,
        types: [],
      };
      const program = ts.createProgram({
        rootNames: [
          join(dir, "security/security.test.ts"),
          join(dir, "security/security.harness.ts"),
          join(dir, "bun-test-stub.d.ts"),
        ],
        options,
      });
      const diags = ts.getPreEmitDiagnostics(program).filter((d) =>
        d.file?.fileName.startsWith(dir),
      );
      expect(
        diags.map((d) => `${d.file?.fileName}:${d.start}: TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`),
      ).toEqual([]);
    } finally {
      removeTree(dir);
    }
  });

  test("emitted file with api.rowCheck on (assertRowAllowed and test.skip) compiles cleanly under strict tsc and matches reference template", async () => {
    const { root, errors } = await new MetaDataLoader({ strict: true }).load([
      new InMemoryStringSource(
        JSON.stringify({
          "metadata.root": {
            package: "acme::notes",
            children: [
              {
                "object.entity": {
                  name: "Note",
                  children: [
                    { "source.rdb": { "@table": "notes" } },
                    { "field.long": { name: "id" } },
                    { "field.string": { name: "title", "@required": true } },
                    { "identity.primary": { name: "pk", "@fields": "id", "@generation": "increment" } },
                  ],
                },
              },
              {
                "object.value": {
                  name: "PeekInput",
                  children: [{ "field.long": { name: "noteId", extends: "Note.id" } }],
                },
              },
              {
                "object.value": {
                  name: "SecretInput",
                  children: [
                    { "field.long": { name: "noteId", extends: "Note.id" } },
                    {
                      "field.string": {
                        name: "secret",
                        "@required": true,
                        children: [{ "validator.regex": { name: "pw", "@pattern": "^(?=.*[A-Z])(?=.*[0-9]).{8,}$" } }],
                      },
                    },
                  ],
                },
              },
              {
                "api.operational": {
                  name: "Notes",
                  children: [
                    { "operation.query": { name: "peekNote", "@inputRef": "PeekInput", "@outputRef": "Note" } },
                    { "operation.command": { name: "unlockNote", "@inputRef": "SecretInput", "@outputRef": "Note" } },
                  ],
                },
              },
            ],
          },
        }),
        { id: "meta.json", format: "json" },
      ),
    ]);
    expect(errors).toEqual([]);
    root.apiGuard = "required";
    root.apiRowCheck = "on";

    const dir = makeScratchDir("sec-compile-row-check-");
    const refDir = makeScratchDir("sec-compile-row-check-ref-");
    try {
      const cfg = (outDir: string, gen: ReturnType<typeof securityTests>) =>
        defineConfig({ outDir, extStyle: "js", dialect: "postgres", dbImport: "./db", apiPrefix: "/api", generators: [gen] });
      await runGen({ config: cfg(dir, securityTests({ framework: "bun", surface: "service" })), metadata: root, projectRoot: dir });
      await runGen({ config: cfg(refDir, refSecurityTests({ framework: "bun", surface: "service" })), metadata: root, projectRoot: refDir });
      const content = readFileSync(join(dir, "security/security.test.ts"), "utf8");
      expect(readFileSync(join(refDir, "security/security.test.ts"), "utf8")).toBe(content);
      expect(content).toContain("function assertRowAllowed(");
      expect(content).toContain("test.skip(");

      mkdirSync(join(dir, "security"), { recursive: true });
      writeFileSync(join(dir, "package.json"), JSON.stringify({ type: "module" }), "utf8");
      writeFileSync(
        join(dir, "security/security.harness.ts"),
        [
          "export const harness = {",
          "  async createApp() {",
          "    return {",
          "      async request(_req: { method: string; path: string; headers?: Record<string, string> | undefined; body?: unknown }) {",
          "        return { status: 200, json: () => ({}) };",
          "      },",
          "      routes: () => [] as Array<{ method: string; path: string }>,",
          "    };",
          "  },",
          "  as: (_grants: readonly string[] | null): Record<string, string> => ({}),",
          '  rowCheck: { refusedRowId: (_entity: string) => "2", allowedRowId: (_entity: string) => "1" },',
          "};",
          "",
        ].join("\n"),
        "utf8",
      );
      writeFileSync(
        join(dir, "bun-test-stub.d.ts"),
        [
          'declare module "bun:test" {',
          "  export function describe(name: string, fn: () => void): void;",
          "  export const test: ((name: string, fn: () => void | Promise<void>) => void) & { skip(name: string, fn: () => void | Promise<void>): void };",
          "  export function beforeAll(fn: () => void | Promise<void>): void;",
          "  export function afterAll(fn: () => void | Promise<void>): void;",
          "  export function expect(actual: unknown): { toBe(v: unknown): void; toEqual(v: unknown): void; not: { toBe(v: unknown): void } };",
          "}",
          "",
        ].join("\n"),
        "utf8",
      );

      const options: ts.CompilerOptions = {
        module: ts.ModuleKind.NodeNext,
        moduleResolution: ts.ModuleResolutionKind.NodeNext,
        target: ts.ScriptTarget.ESNext,
        strict: true,
        noUncheckedIndexedAccess: true,
        exactOptionalPropertyTypes: true,
        verbatimModuleSyntax: true,
        isolatedModules: true,
        noEmit: true,
        skipLibCheck: true,
        types: [],
      };
      const program = ts.createProgram({
        rootNames: [
          join(dir, "security/security.test.ts"),
          join(dir, "security/security.harness.ts"),
          join(dir, "bun-test-stub.d.ts"),
        ],
        options,
      });
      const diags = ts.getPreEmitDiagnostics(program).filter((d) =>
        d.file?.fileName.startsWith(dir),
      );
      expect(
        diags.map((d) => `${d.file?.fileName}:${d.start}: TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`),
      ).toEqual([]);
    } finally {
      removeTree(dir);
      removeTree(refDir);
    }
  });

  test("library runtime operations (timers) are omitted from 401/403 tests, explained in plain words, kept in EXPECTED_ROUTES, while ordinary guarded operations keep 401/403", async () => {
    const { root, errors } = await new MetaDataLoader({ strict: true }).load([
      ...librarySources(["timers"]),
      new InMemoryStringSource(
        JSON.stringify({
          "metadata.root": {
            package: "acme::notes",
            children: [
              {
                "object.entity": {
                  name: "Note",
                  children: [
                    { "source.rdb": { "@table": "notes" } },
                    { "field.long": { name: "id" } },
                    { "field.string": { name: "title", "@required": true } },
                    { "identity.primary": { name: "pk", "@fields": "id", "@generation": "increment" } },
                  ],
                },
              },
              {
                "object.value": {
                  name: "NoteStats",
                  children: [{ "field.long": { name: "count" } }],
                },
              },
              {
                "api.operational": {
                  name: "Notes",
                  children: [
                    {
                      "operation.query": {
                        name: "stats",
                        "@outputRef": "NoteStats",
                        "@permission": "notes.stats",
                        children: [{ "binding.rest": { "@method": "GET", "@path": "/notes-stats" } }],
                      },
                    },
                  ],
                },
              },
            ],
          },
        }),
        { id: "notes.json", format: "json" },
      ),
    ]);
    expect(errors).toEqual([]);
    root.apiGuard = "required";

    for (const surface of ["service", "all", "routes-hono"] as const) {
      const aDir = makeScratchDir(`sec-timers-a-${surface}-`);
      const bDir = makeScratchDir(`sec-timers-b-${surface}-`);
      try {
        const cfg = (outDir: string, gen: ReturnType<typeof securityTests>) =>
          defineConfig({ outDir, extStyle: "js", dialect: "sqlite", dbImport: "./db", apiPrefix: "/api", generators: [gen] });
        await runGen({ config: cfg(aDir, securityTests({ framework: "bun", surface })), metadata: root, projectRoot: aDir, libraries: ["timers"] });
        await runGen({ config: cfg(bDir, refSecurityTests({ framework: "bun", surface })), metadata: root, projectRoot: bDir, libraries: ["timers"] });
        const content = readFileSync(join(aDir, "security/security.test.ts"), "utf8");
        expect(readFileSync(join(bDir, "security/security.test.ts"), "utf8"), surface).toBe(content);

        // GET /api/timers gets NO 401/403/granted tests, IS allowed in EXPECTED_ROUTES, and IS explained in plain words.
        expect(content, surface).not.toContain('test("GET /api/timers — no actor -> 401"');
        expect(content, surface).not.toContain('test("GET /api/timers — actor without permission -> 403"');
        expect(content, surface).not.toContain('test("GET /api/timers — actor with timers.read -> allowed"');
        expect(content, surface).toContain('{ method: "GET", path: "/api/timers" },');
        expect(content, surface).toContain('GET /api/timers — library "timers" (@metaobjectsdev/runtime-ts)');
        expect(content, surface).toContain("Not covered by the 401/403 tests below");

        if (surface !== "routes-hono") {
          // Ordinary guarded operation still gets its 401, 403, and granted tests.
          expect(content, surface).toContain('test("GET /api/notes-stats — no actor -> 401"');
          expect(content, surface).toContain('test("GET /api/notes-stats — actor without permission -> 403"');
          expect(content, surface).toContain('test("GET /api/notes-stats — actor with notes.stats -> allowed"');
        }
      } finally {
        removeTree(aDir);
        removeTree(bDir);
      }
    }
  });
});

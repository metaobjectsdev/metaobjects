import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import ts from "typescript";
import { InMemoryStringSource, MetaDataLoader } from "@metaobjectsdev/metadata";
import {
  apiClientFile, contractTypes, plainContracts, rulesNamesFile, serviceFile, serviceRoutesFile,
} from "../src/generators/index.js";
import { defineConfig, runGen } from "../src/index.js";
import { removeTree } from "../src/scratch-dir.js";
import { COMPILE_TEST_TIMEOUT_MS } from "./compile-timeout.js";

/**
 * Real published vendor API models, held as one corpus.
 *
 * Each API directory holds the same two files, because a real API describes its own
 * operations in its own words and the metamodel has no word yet for a key that arrives
 * in the path rather than as an argument:
 *
 *   meta.vendor.json         every shape the kept calls reach, plus the calls that carry
 *                            no key in their path. This must load, generate and compile.
 *   calls-with-path-key.json the real calls that DO carry a key in their path, unchanged.
 *                            Adding it on top must make the loader refuse exactly those
 *                            calls, by name, with ERR_BINDING_PATH_MISMATCH.
 *
 * Gmail is the extreme case: every one of its operations is under /users/{userId}, so its
 * vendor file holds shapes and no calls at all.
 *
 * ../known-faults.json lists faults that are still present. This file checks that each of
 * its own lines still fails, so mending one means taking its line out.
 */

setDefaultTimeout(COMPILE_TEST_TIMEOUT_MS);

const CORPUS = resolve(import.meta.dir, "../../../../../fixtures/real-apis-conformance");
const APIS = ["gmail", "calendar", "resend", "openai", "slack", "github", "stripe"] as const;

// One copy of zod and fastify in the program, the one @metaobjectsdev/runtime-ts is typed against.
const RUNTIME_TS_NM = resolve(import.meta.dir, "..", "node_modules", "@metaobjectsdev", "runtime-ts", "node_modules");
const UNIFIED_PATHS: Record<string, string[]> = {
  zod: [join(RUNTIME_TS_NM, "zod")],
  fastify: [join(RUNTIME_TS_NM, "fastify")],
};

interface Fault { api: string; language: string; error: string; note: string }

const FAULTS = (JSON.parse(readFileSync(join(CORPUS, "known-faults.json"), "utf8")) as { faults: Fault[] })
  .faults
  .filter((f) => f.language === "typescript");

function readDoc(name: string, api: string): { "metadata.root": { package: string; children: Record<string, { name?: string }>[] } } {
  return JSON.parse(readFileSync(join(CORPUS, api, name), "utf8"));
}

function emittedTs(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const n of readdirSync(d)) {
      const f = join(d, n);
      if (statSync(f).isDirectory()) { if (n !== ".metaobjects") walk(f); }
      else if (/\.ts$/.test(n)) out.push(f);
    }
  };
  walk(dir);
  return out.sort();
}

/** Operations declared in calls-with-path-key.json, as "<Api>.<operation>". */
function keyedOperations(api: string): string[] {
  const doc = readDoc("calls-with-path-key.json", api);
  const out: string[] = [];
  for (const child of doc["metadata.root"].children) {
    for (const [kind, node] of Object.entries(child)) {
      if (!kind.startsWith("api.")) continue;
      const apiName = (node as { name?: string }).name ?? "";
      for (const call of (node as { children?: { [k: string]: { name?: string } }[] }).children ?? []) {
        for (const [ck, cv] of Object.entries(call)) {
          if (ck.startsWith("operation.")) out.push(`${apiName}.${(cv as { name?: string }).name ?? ""}`);
        }
      }
    }
  }
  return out.sort();
}

/** The operation named in a binding error: ...; "Gmail.usersMessagesGet" addresses no row by key ... */
function namedOperation(message: string): string | undefined {
  return /; "([^"]+)" addresses no row by key/.exec(message)?.[1];
}

function errorCode(err: Error): string | undefined {
  return (err as { code?: string }).code;
}

describe("real-apis-conformance (TypeScript)", () => {
  for (const api of APIS) {
    test(`${api}: the vendor model loads, generates and compiles`, async () => {
      const doc = readDoc("meta.vendor.json", api);
      const loaded = await new MetaDataLoader({ strict: true }).load([
        new InMemoryStringSource(JSON.stringify(doc), { id: "meta.vendor.json" }),
      ]);
      expect(loaded.errors.map((e) => `${errorCode(e) ?? "ERROR"} ${e.message}`)).toEqual([]);

      const dir = mkdtempSync(join(import.meta.dir, `real-apis-${api}-`));
      try {
        await runGen({
          config: defineConfig({
            outDir: dir, extStyle: "js", dialect: "postgres", outputLayout: "package",
            apiPrefix: "/api",
            generators: [
              contractTypes(), apiClientFile(), plainContracts(),
              rulesNamesFile(), serviceFile(), serviceRoutesFile(),
            ],
          }),
          metadata: loaded.root,
          projectRoot: dir,
        });
        const files = emittedTs(dir);
        writeFileSync(join(dir, "package.json"), JSON.stringify({ type: "module" }));
        const program = ts.createProgram(files, {
          strict: true, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext,
          moduleResolution: ts.ModuleResolutionKind.Bundler, skipLibCheck: true, noEmit: true,
          baseUrl: resolve(import.meta.dir, ".."), paths: UNIFIED_PATHS,
        });
        const found = ts.getPreEmitDiagnostics(program)
          .map((d) => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`)
          .sort();

        const mine = FAULTS.filter((f) => f.api === api);
        const expected = [...mine.map((f) => f.error)].sort();
        expect(found).toEqual(expected);
      } finally {
        removeTree(dir);
      }
    });

    test(`${api}: the calls with a key in the path are refused by name`, async () => {
      const vendor = readDoc("meta.vendor.json", api);
      const keyed = readDoc("calls-with-path-key.json", api);
      const res = await new MetaDataLoader({ strict: true }).load([
        new InMemoryStringSource(JSON.stringify(vendor), { id: "meta.vendor.json" }),
        new InMemoryStringSource(JSON.stringify(keyed), { id: "calls-with-path-key.json" }),
      ]);

      // "exactly those calls" — for the two APIs whose kept calls carry no key in their
      // path that set is empty, and adding the file must change nothing.
      const want = keyedOperations(api);
      expect(res.errors.map(errorCode)).toEqual(want.map(() => "ERR_BINDING_PATH_MISMATCH"));
      expect(res.errors.map((e) => namedOperation(e.message)).sort()).toEqual(want);
    });
  }
});

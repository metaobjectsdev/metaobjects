// ADR-0074: `@appendOnly: true` on `Entry` leaves every `Note` file byte-identical and
// drops every generated update, delete and lifecycle transition of `Entry` across the catalog.
//
// The fixture is fixtures/codegen-noop/append-only/ (`without/meta.ledger.json` vs `with/meta.ledger.json`).

import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { isAppendOnly, loadUris, type MetaRoot } from "@metaobjectsdev/metadata";
import { runGen, type Generator, type MetaobjectsGenConfig } from "@metaobjectsdev/codegen-ts";
import { buildExpectedSchema } from "@metaobjectsdev/migrate-ts";
import { composeCatalog } from "../../src/lib/catalog.js";

// test/unit → cli → packages → typescript → server → repo root
const FIXTURE = resolve(import.meta.dir, "../../../../../..", "fixtures/codegen-noop/append-only");
const OUT = "src/generated";
const SCRATCH = mkdtempSync(join(tmpdir(), "append-only-inert-"));

async function load(side: "with" | "without"): Promise<MetaRoot> {
  const result = await loadUris([pathToFileURL(join(FIXTURE, side, "meta.ledger.json")).href]);
  expect(result.errors).toEqual([]);
  return result.root;
}

function walk(root: string, dir = root): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const abs = join(dir, entry);
    return statSync(abs).isDirectory() ? walk(root, abs) : [relative(root, abs)];
  }).sort();
}

/** The generators that write for SQLite alone. */
const SQLITE_ONLY: ReadonlySet<string> = new Set(["node-sqlite-queries", "schema-module"]);

type Output = { files: Record<string, string> } | { refused: string };

/** What one generator writes for a model, or the message it refuses with. */
async function emit(metadata: MetaRoot, generator: Generator): Promise<Output> {
  const root = join(SCRATCH, "project");
  rmSync(root, { recursive: true, force: true });
  mkdirSync(root, { recursive: true });
  const config: MetaobjectsGenConfig = {
    outDir: OUT,
    outputLayout: "flat",
    extStyle: "js",
    dialect: SQLITE_ONLY.has(generator.name) ? "sqlite" : "postgres",
    dbImport: "../db",
    targets: { docs: { outDir: OUT } },
    generators: [generator],
  };
  try {
    await runGen({ config, metadata, projectRoot: root, genStateDir: join(root, ".gen-state") });
  } catch (e) {
    return { refused: e instanceof Error ? e.message : String(e) };
  }
  const paths = existsSync(join(root, OUT)) ? walk(join(root, OUT)) : [];
  return { files: Object.fromEntries(paths.map((p) => [p, readFileSync(join(root, OUT, p), "utf8")])) };
}

/** The generators whose output `@appendOnly: true` on `Entry` moves, and exactly the files it moves. */
const MOVED: Readonly<Record<string, readonly string[]>> = {
  "contract-schema": ["schemas/acme/ledger/Entry.update.schema.json"],
  "docs-site": ["site/explorer-model.js", "site/explorer-stamp.js", "site/explorer.json"],
  form: ["Entry.form.tsx"],
  "node-sqlite-queries": ["Entry.sqlite.ts"],
  openapi: ["openapi.json"],
  queries: ["Entry.queries.ts"],
  "security-tests": ["security/security.test.ts"],
  service: ["deleteEntry", "index", "sendEntry", "updateEntry"].map((o) => `acme/ledger/service/${o}.ts`),
  "service-routes": ["acme/ledger/transport/fastify.ts"],
  "service-routes-hono": ["acme/ledger/transport/hono.ts"],
  hooks: ["Entry.hooks.ts"],
  // It edits and deletes rows, so the append-only object gets no screen.
  "record-admin": ["Entry.admin.tsx"],
  // An append-only object has no update/delete actions or update screen, so its word keys drop them.
  "screens-model": ["screens-model.ts"],
  // The docs-site Screens data records who may open each derived screen; an append-only object's
  // update place switches to `none (append-only)`, moving the explorer payload and its stamp.
  "docs-site": ["site/explorer-model.js", "site/explorer-stamp.js"],
};
/** The flat route generators mount every verb, so they refuse an append-only object. */
const REFUSED: ReadonlySet<string> = new Set(["routes", "routes-hono"]);
/** An update, a delete or a transition of the append-only object, by any name a generator gives one. */
const WRITES = /(?:update|patch|delete|remove|send)Entry(?![a-z])/i;

let without: MetaRoot;
let withWord: MetaRoot;

beforeAll(async () => {
  without = await load("without");
  withWord = await load("with");
});
afterAll(() => rmSync(SCRATCH, { recursive: true, force: true }));

describe("ADR-0074 @appendOnly on object.entity", () => {
  test("only the `with` model marks Entry as append-only (else every check below is vacuous)", () => {
    expect(isAppendOnly(without.findObject("acme::ledger::Entry")!, without)).toBe(false);
    expect(isAppendOnly(withWord.findObject("acme::ledger::Entry")!, withWord)).toBe(true);
    expect(isAppendOnly(withWord.findObject("acme::ledger::Note")!, withWord)).toBe(false);
  });

  for (const [name, entry] of Object.entries(composeCatalog())) {
    test(`generator "${name}"`, async () => {
      const off = await emit(without, entry.factory());
      const on = await emit(withWord, entry.factory());

      if (REFUSED.has(name)) {
        expect("files" in off).toBe(true);
        expect("refused" in on ? on.refused : "it wrote files").toContain("@appendOnly");
        return;
      }
      if (!("files" in off) || !("files" in on)) {
        // It refuses this model for a reason of its own, the same one either way.
        expect(on).toEqual(off);
        return;
      }
      const every = [...new Set([...Object.keys(off.files), ...Object.keys(on.files)])].sort();
      // Every file for Note (which does not carry @appendOnly) is byte-identical.
      const noteFiles = every.filter((p) => /\bNote\b/.test(p));
      for (const p of noteFiles) expect(on.files[p]).toBe(off.files[p]);
      expect(every.filter((p) => off.files[p] !== on.files[p])).toEqual([...(MOVED[name] ?? [])]);
      for (const [path, source] of Object.entries(on.files)) {
        // The entity's modules still declare its patch type, which writes nothing, and its comment.
        const text = source.replace(/\/\*\*[\s\S]*?\*\//g, "");
        expect({ path, write: WRITES.exec(`${path}\n${text}`)?.[0] }).toEqual({ path, write: undefined });
      }
    });
  }

  test("migrate's expected schema is the same with and without it", () => {
    expect(buildExpectedSchema(withWord, { dialect: "postgres" })).toEqual(buildExpectedSchema(without, { dialect: "postgres" }));
  });
});

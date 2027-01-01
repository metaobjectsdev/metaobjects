// ADR-0073: a project that does not switch `api.rowCheck` on gets the output it always got, and one
// that does sees exactly the files that ask the second question move.
//
// Like the tenancy pair the two sides share ONE model: the row check is a project setting, so what
// differs is `.metaobjects/config.json`. The fixture is fixtures/codegen-noop/row-check/; every
// config is read by the real project-config reader.

import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { proveTogether } from "@metaobjectsdev/conformance/proof";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { loadUris, type MetaRoot } from "@metaobjectsdev/metadata";
import { runGen, type Generator, type MetaobjectsGenConfig } from "@metaobjectsdev/codegen-ts";
import { apiGuardFromConfig, apiRowCheckFromConfig, ConfigSchema } from "@metaobjectsdev/sdk";
import { composeCatalog } from "../../src/lib/catalog.js";

// test/unit → cli → packages → typescript → server → repo root
const FIXTURE = resolve(import.meta.dir, "../../../../../..", "fixtures/codegen-noop/row-check");
const OUT = "src/generated";
const SCRATCH = mkdtempSync(join(tmpdir(), "row-check-inert-"));

/** The model with the project setting of one side; `rowCheck` overrides the setting's text. */
async function load(side: "with" | "without", rowCheck?: "off"): Promise<MetaRoot> {
  const result = await loadUris([pathToFileURL(join(FIXTURE, "meta.notes.json")).href]);
  expect(result.errors).toEqual([]);
  const raw = JSON.parse(readFileSync(join(FIXTURE, side, ".metaobjects/config.json"), "utf8")) as { api: object };
  const config = ConfigSchema.parse(rowCheck === undefined ? raw : { ...raw, api: { ...raw.api, rowCheck } });
  const guard = apiGuardFromConfig(config);
  const mode = apiRowCheckFromConfig(config);
  if (guard !== undefined) result.root.apiGuard = guard;
  if (mode !== undefined) result.root.apiRowCheck = mode;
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

/** The generators whose output the setting moves, and exactly the files it moves. */
const SERVICE = "acme/notes/service";
const MOVED: Readonly<Record<string, readonly string[]>> = {
  // Every operation on one record; the list asks once, as before.
  service: ["createNote", "deleteNote", "fileNote", "getNote", "index", "updateNote"].map((f) => `${SERVICE}/${f}.ts`),
  "security-tests": ["security/security.test.ts"],
};
/** The generators whose policy takes no row, so they refuse the setting. */
const REFUSED: ReadonlySet<string> = new Set(["routes", "routes-hono"]);

let without: MetaRoot;
let explicitOff: MetaRoot;
let withSetting: MetaRoot;

beforeAll(async () => {
  without = await load("without");
  explicitOff = await load("without", "off");
  withSetting = await load("with");
});
afterAll(() => rmSync(SCRATCH, { recursive: true, force: true }));

describe("ADR-0073 a project that does not switch the row check on is unchanged", () => {
  test("only the `with` project carries the setting (else every check below is vacuous)", () => {
    expect([without.apiGuard, withSetting.apiGuard]).toEqual(["required", "required"]);
    expect([without.apiRowCheck, explicitOff.apiRowCheck, withSetting.apiRowCheck]).toEqual([undefined, "off", "on"]);
    proved();
  });

  const generators = Object.entries(composeCatalog());
  const proved = proveTogether("codegen-noop/row-check", generators.length + 1);
  for (const [name, entry] of generators) {
    test(`generator "${name}"`, async () => {
      const absent = await emit(without, entry.factory());
      const off = await emit(explicitOff, entry.factory());
      const on = await emit(withSetting, entry.factory());

      expect(off).toEqual(absent);
      expect(JSON.stringify(absent)).not.toMatch(/ADR-0073|rowCheck/);

      if (REFUSED.has(name)) {
        expect("files" in absent).toBe(true);
        expect("refused" in on ? on.refused : "it wrote files").toContain("api.rowCheck");
        proved();
        return;
      }
      if (!("files" in absent) || !("files" in on)) {
        // It refuses this model for a reason of its own, the same one either way.
        expect(on).toEqual(absent);
        proved();
        return;
      }
      const every = [...new Set([...Object.keys(absent.files), ...Object.keys(on.files)])].sort();
      const moved = every.filter((p) => absent.files[p] !== on.files[p]);
      expect(moved).toEqual([...(MOVED[name] ?? [])]);
      proved();
    });
  }
});

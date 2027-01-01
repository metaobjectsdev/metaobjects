// The generated names of operations, permissions, errors, lifecycles, jobs and resources, against
// the fixture all six languages read (fixtures/rules-names-conformance/), and the reason they
// exist: renaming the node breaks the code that used its name.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { proveTogether } from "@metaobjectsdev/conformance/proof";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import ts from "typescript";
import { InMemoryStringSource, MetaDataLoader } from "@metaobjectsdev/metadata";
import { defineConfig, runGen } from "../src/index.js";
import { rulesNamesFile } from "../src/generators/rules-names-file.js";
import { makeScratchDir, removeTree } from "../src/scratch-dir.js";
import { COMPILE_TEST_TIMEOUT_MS } from "./compile-timeout.js";

setDefaultTimeout(COMPILE_TEST_TIMEOUT_MS);

const FIXTURE = resolve(import.meta.dir, "../../../../../fixtures/rules-names-conformance");
const MODEL_FILES = ["meta.shipping.json", "meta.warehouse.json", "meta.returns.json"];

interface Transition { name: string; from: string[]; to: string; command: boolean; permission: string | null }
interface Expected {
  shellErrors: string[];
  packages: { package: string; permissions: string[]; businessErrors: string[] }[];
  lifecycles: { package: string; entity: string; field: string; states: string[]; initial: string; terminal: string[]; transitions: Transition[] }[];
  apis: { package: string; name: string; fullName: string; operations: { name: string; permission: string | null; errors: string[] }[] }[];
  systems: {
    package: string; name: string;
    jobs: { name: string; schedule: string; timeZone: string; fullName: string }[];
    resources: { name: string; kind: string; fullName: string }[];
  }[];
}
const expected = JSON.parse(readFileSync(join(FIXTURE, "expected.json"), "utf8")) as Expected;

const dirs: string[] = [];
afterAll(() => { for (const d of dirs) removeTree(d); });

async function generate(edit: (json: string) => string = (s) => s, layout: "flat" | "package" = "package") {
  const loaded = await new MetaDataLoader().load(MODEL_FILES.map((f) =>
    new InMemoryStringSource(edit(readFileSync(join(FIXTURE, "model", f), "utf8")), { id: f })));
  expect(loaded.errors.map((e) => e.message)).toEqual([]);
  const dir = makeScratchDir("rules-names-");
  dirs.push(dir);
  const result = await runGen({
    config: defineConfig({ outDir: dir, extStyle: "none", dialect: "postgres", outputLayout: layout, generators: [rulesNamesFile()] }),
    metadata: loaded.root,
  });
  return { dir, warnings: result.warnings };
}

type Module = Record<string, unknown>;
const fileOf = (dir: string, pkg: string, file: string): string => join(dir, pkg.replaceAll("::", "/"), `${file}.names.ts`);
const load = async (dir: string, pkg: string, file: string): Promise<Module> => await import(fileOf(dir, pkg, file)) as Module;
const byName = <T extends { name: string }>(items: readonly T[]) => Object.fromEntries(items.map((i) => [i.name, i]));

describe("rules-names conformance (TypeScript)", () => {
  let dir: string;
  beforeAll(async () => {
    const run = await generate();
    expect(run.warnings).toEqual([]);
    dir = run.dir;
  });

  const proved = proveTogether("rules-names-conformance/expected", 3);
  test("each package's operations, permissions and errors", async () => {
    for (const p of expected.packages) {
      const rules = await load(dir, p.package, "rules");
      expect(rules.ShellErrors).toEqual(expected.shellErrors);
      expect(rules.Permissions).toEqual(p.permissions);
      expect(rules.BusinessErrors).toEqual(p.businessErrors);
    }
    for (const api of expected.apis) {
      const operations = (await load(dir, api.package, "rules")).Operations as Record<string, Record<string, unknown>>;
      expect(Object.keys(operations)).toEqual(api.operations.map((o) => o.name));
      for (const o of api.operations) {
        const got = operations[o.name]!;
        expect({ name: got.name, api: got.api, permission: got.permission ?? null, errors: got.errors ?? [] })
          .toEqual({ name: o.name, api: api.fullName, permission: o.permission, errors: o.errors });
      }
    }
    proved();
  });

  test("each lifecycle's states, transitions and commands", async () => {
    for (const l of expected.lifecycles) {
      const rules = await load(dir, l.package, "rules");
      expect(rules[`${l.entity}StatusLifecycle`]).toEqual({
        field: l.field, states: l.states, initial: l.initial, terminal: l.terminal,
        transitions: Object.fromEntries(l.transitions.map((t) => [t.name, { from: t.from, to: t.to }])),
      });
      expect(rules[`${l.entity}Commands`]).toEqual(Object.fromEntries(l.transitions.filter((t) => t.command).map((t) =>
        [t.name, { lifecycle: l.field, ...(t.permission === null ? { public: true } : { permission: t.permission }) }])));
    }
    proved();
  });

  test("each system's jobs and resources", async () => {
    for (const s of expected.systems) {
      expect((await load(dir, s.package, `${s.name}Resources`))[`${s.name}Resources`]).toEqual(byName(s.resources));
      if (s.jobs.length === 0) expect(existsSync(fileOf(dir, s.package, `${s.name}Jobs`))).toBe(false);
      else expect((await load(dir, s.package, `${s.name}Jobs`))[`${s.name}Jobs`]).toEqual(byName(s.jobs));
    }
    proved();
  });

  test("renaming a node breaks code that used its name", async () => {
    const errorsWith = async (edit?: (json: string) => string): Promise<string[]> => {
      const run = await generate(edit);
      const consumer = join(run.dir, "consumer.ts");
      writeFileSync(consumer, [
        'import { Operations } from "./acme/shipping/rules.names";',
        'import { WarehouseJobs } from "./acme/shipping/WarehouseJobs.names";',
        'import { WarehouseResources } from "./acme/shipping/WarehouseResources.names";',
        "export const used: string[] = [",
        "  Operations.priceCheck.name, WarehouseJobs.nightlyExport.fullName, WarehouseResources.drops.fullName,",
        "];",
      ].join("\n"));
      const program = ts.createProgram([consumer], {
        strict: true, noEmit: true, types: [], module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
      });
      return ts.getPreEmitDiagnostics(program).map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n"));
    };
    expect(await errorsWith()).toEqual([]);
    const renamed = await errorsWith((s) => s
      .replaceAll('"priceCheck"', '"quotePrice"').replaceAll('"drops"', '"uploads"').replaceAll('"nightlyExport"', '"eveningExport"'));
    for (const old of ["priceCheck", "nightlyExport", "drops"]) {
      expect(renamed.some((m) => m.includes(`Property '${old}' does not exist`))).toBe(true);
    }
  });

  test("a resources file never takes an object's names file", async () => {
    const edit = (s: string) => s.replaceAll('"PriceCheckInput"', '"WarehouseResources"');
    const taken = await generate(edit);
    expect(existsSync(fileOf(taken.dir, "acme::shipping", "WarehouseResources"))).toBe(false);
    expect(taken.warnings).toHaveLength(1);
    expect(taken.warnings[0]).toContain('"acme::shipping::WarehouseResources"');
    const flat = await generate(edit, "flat");
    expect(flat.warnings).toEqual([]);
    expect(existsSync(fileOf(flat.dir, "acme::shipping", "WarehouseResources"))).toBe(true);
  });
});

// The generated full name of every object, against the fixture all six languages read
// (fixtures/full-name-conformance/), and the reason the constant exists: renaming the object
// breaks the code that used it.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { proveTogether } from "@metaobjectsdev/conformance/proof";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import ts from "typescript";
import { InMemoryStringSource, MetaDataLoader } from "@metaobjectsdev/metadata";
import { defineConfig, runGen } from "../src/index.js";
import { entityFile } from "../src/generators/entity-file.js";
import { namesFile } from "../src/generators/names-file.js";
import { makeScratchDir, removeTree } from "../src/scratch-dir.js";
import { COMPILE_TEST_TIMEOUT_MS } from "./compile-timeout.js";

setDefaultTimeout(COMPILE_TEST_TIMEOUT_MS);

const FIXTURE = resolve(import.meta.dir, "../../../../../fixtures/full-name-conformance");
const MODEL_FILES = ["meta.common.json", "meta.shipping.json", "meta.returns.json"];

interface Expected {
  readonly fullName: string;
  readonly name: string;
  readonly package: string;
  readonly subType: string;
  readonly form: "stored" | "fragment" | "names";
  readonly physical?: string;
  readonly fields: readonly string[];
}
const expected = JSON.parse(readFileSync(join(FIXTURE, "expected.json"), "utf8")) as {
  readonly objects: readonly Expected[];
  readonly noFile: readonly string[];
};

const dirs: string[] = [];
afterAll(() => { for (const d of dirs) removeTree(d); });

type Edit = (json: string) => string;

async function generate(opts: {
  edit?: Edit; layout?: "flat" | "package"; filter?: string[]; only?: string[]; entities?: boolean;
} = {}) {
  const loaded = await new MetaDataLoader().load(MODEL_FILES.map((f) =>
    new InMemoryStringSource((opts.edit ?? ((s) => s))(readFileSync(join(FIXTURE, "model", f), "utf8")), { id: f })));
  expect(loaded.errors.map((e) => e.message)).toEqual([]);
  const dir = makeScratchDir("full-name-");
  dirs.push(dir);
  const names = opts.filter === undefined
    ? namesFile()
    : namesFile({ filter: (o) => opts.filter!.includes(o.resolutionKey()) });
  const result = await runGen({
    config: defineConfig({
      outDir: dir, extStyle: "none", dialect: "postgres", outputLayout: opts.layout ?? "package",
      generators: opts.entities === false ? [names] : [entityFile(), names],
    }),
    metadata: loaded.root,
    ...(opts.only !== undefined && { entityFilter: opts.only }),
  });
  return { dir, result };
}

const fileOf = (dir: string, fullName: string): string => join(dir, `${fullName.replaceAll("::", "/")}.names.ts`);

async function namesOf(dir: string, o: { fullName: string; name: string }): Promise<Record<string, unknown>> {
  const module = await import(fileOf(dir, o.fullName)) as Record<string, Record<string, unknown>>;
  return module[`${o.name}Names`]!;
}

describe("full-name conformance (TypeScript)", () => {
  let dir: string;
  beforeAll(async () => {
    const run = await generate();
    expect(run.result.warnings).toEqual([]);
    dir = run.dir;
  });

  const proved = proveTogether("full-name-conformance/expected", expected.objects.length + 1);
  for (const o of expected.objects) {
    test(`${o.fullName} names itself`, async () => {
      const names = await namesOf(dir, o);
      expect(names.name).toBe(o.name);
      expect(names.fullName).toBe(o.fullName);
      expect(names.subType).toBe(o.subType);
      expect(Object.keys(names.fields as object).sort()).toEqual([...o.fields]);
      const sources = names.sources as Record<string, Record<string, string>> | undefined;
      if (o.form === "names") {
        // Only what is true of an object with no table: no empty source, column or key member.
        expect(Object.keys(names)).toEqual(["type", "subType", "name", "fullName", "fields"]);
        expect(readFileSync(fileOf(dir, o.fullName), "utf8")).not.toContain("column");
      } else if (o.form === "fragment") {
        expect(sources).toEqual({});
      } else {
        expect(Object.values(sources!.primary!)).toContain(o.physical!);
      }
      proved();
    });
  }

  test("an abstract object nothing stored extends has no names file", () => {
    for (const fullName of expected.noFile) expect(existsSync(fileOf(dir, fullName))).toBe(false);
    proved();
  });

  test("the entity constant's $fullName is the names file's", async () => {
    const source = readFileSync(join(dir, "acme/shipping/Shipment.ts"), "utf8");
    expect(source).toContain("$fullName: ShipmentNames.fullName,");
    expect(readFileSync(join(dir, "acme/shipping/ShipmentSummary.ts"), "utf8"))
      .toContain("$fullName: ShipmentSummaryNames.fullName,");
    expect(readFileSync(join(dir, "acme/shipping/returns/Address.ts"), "utf8"))
      .toContain('$fullName: "acme::shipping::returns::Address",');
  });

  test("renaming an object breaks code that used its constant", async () => {
    const errorsWith = async (edit: Edit | undefined): Promise<string[]> => {
      const run = await generate({ entities: false, ...(edit !== undefined && { edit }) });
      const consumer = join(run.dir, "consumer.ts");
      writeFileSync(consumer, [
        'import { ShipmentNames } from "./acme/shipping/Shipment.names";',
        'import { AddressNames } from "./acme/shipping/Address.names";',
        "export const used: string[] = [ShipmentNames.fullName, AddressNames.fullName];",
      ].join("\n"));
      const program = ts.createProgram([consumer], {
        strict: true, noEmit: true, types: [], module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
      });
      return ts.getPreEmitDiagnostics(program).map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n"));
    };
    expect(await errorsWith(undefined)).toEqual([]);
    const renamed = await errorsWith((s) => s
      .replaceAll('"Shipment"', '"Consignment"').replaceAll('"Shipment.', '"Consignment.')
      .replaceAll('"Address"', '"PostalAddress"'));
    expect(renamed.some((m) => m.includes("Shipment.names"))).toBe(true);
    expect(renamed.some((m) => m.includes("Address.names"))).toBe(true);
  });

  test("meta gen <report no view serves> writes its names file", async () => {
    const run = await generate({ only: ["CarrierVolume"] });
    expect(run.result.files.map((f) => f.path)).toEqual([fileOf(run.dir, "acme::shipping::CarrierVolume")]);
  });

  test("the filter narrows the objects with no table too", async () => {
    const run = await generate({ entities: false, filter: ["acme::shipping::Address"] });
    expect(run.result.files.map((f) => f.path)).toEqual([fileOf(run.dir, "acme::shipping::Address")]);
  });

  test("flat layout: two value objects with one short name warn, and neither overwrites the other", async () => {
    const run = await generate({
      entities: false, layout: "flat", filter: ["acme::shipping::Address", "acme::shipping::returns::Address"],
    });
    expect(run.result.files.map((f) => f.path)).toEqual([join(run.dir, "Address.names.ts")]);
    expect(run.result.warnings).toHaveLength(1);
    expect(run.result.warnings[0]).toContain('"acme::shipping::');
    expect(run.result.warnings[0]).toContain('outputLayout: "package"');
  });
});

// A stored object spreads the names file of the object it extends. When that object is a concrete
// value object, its one file must keep the columns the spread needs, whatever the run selects.
describe("a value object a stored object extends", () => {
  const MODEL = JSON.stringify({ "metadata.root": { package: "acme::probe", children: [
    { "object.value": { name: "Audit", children: [{ "field.string": { name: "createdBy" } }] } },
    { "object.entity": { name: "Order", extends: "Audit", children: [
      { "source.rdb": { "@table": "orders" } },
      { "field.long": { name: "id" } },
      { "identity.primary": { name: "pk", "@fields": "id" } },
    ] } },
  ] } });
  const run = async (entityFilter?: string[]): Promise<string> => {
    const loaded = await new MetaDataLoader().load([new InMemoryStringSource(MODEL)]);
    const dir = makeScratchDir("full-name-");
    dirs.push(dir);
    await runGen({
      config: defineConfig({ outDir: dir, extStyle: "none", dialect: "postgres", generators: [namesFile()] }),
      metadata: loaded.root,
      ...(entityFilter !== undefined && { entityFilter }),
    });
    return readFileSync(join(dir, "Audit.names.ts"), "utf8");
  };
  test("keeps its columns, and a run naming only it writes the same file", async () => {
    const whole = await run();
    expect(whole).toContain('createdBy: { name: "createdBy", column: "created_by" }');
    expect(await run(["Audit"])).toBe(whole);
  });
});

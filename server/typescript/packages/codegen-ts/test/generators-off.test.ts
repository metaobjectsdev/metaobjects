// `generatorsOff`: a whole generator category turned off and back on by one config line.
//
// Off is "as if not declared": nothing is written for it, and a full run sweeps the files it
// wrote before (unedited ones deleted, an edited one kept and named). On is the line removed:
// the next run writes every file again. The entry and its options never leave `generators`.

import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MetaDataLoader, InMemoryStringSource, type MetaRoot } from "@metaobjectsdev/metadata";
import { runGen, declaredGeneratorNames, offGeneratorNames, undeclaredGeneratorsMessage } from "../src/runner.js";
import { partitionGeneratorsOff } from "../src/generators-off.js";
import { entityFile } from "../src/generators/entity-file.js";
import { generatorRegistry } from "../src/generator-registry.js";
import type { Generator } from "../src/generator.js";
import type { MetaobjectsGenConfig } from "../src/metaobjects-config.js";
import { makeScratchDir, removeTree } from "../src/scratch-dir.js";

const OUT = "gen";

async function model(): Promise<MetaRoot> {
  const doc = JSON.stringify({
    "metadata.root": {
      package: "acme",
      children: [
        { "object.value": { name: "Telemetry", children: [{ "field.string": { name: "x" } }] } },
        { "object.value": { name: "Reading", children: [{ "field.string": { name: "y" } }] } },
      ],
    },
  });
  const r = await new MetaDataLoader().load([new InMemoryStringSource(doc)]);
  if (r.errors.length > 0) throw new Error(r.errors.map((e) => e.message).join("\n"));
  return r.root;
}

/** A project's own generator: one `<Name>.extra.ts` per object. */
function extraFile(): Generator {
  return {
    name: "extra",
    generate(ctx) {
      return ctx.entities.map((e) => ({
        path: `${e.name}.extra.ts`,
        content: `export const ${e.name}Extra = 1;\n`,
      }));
    },
  };
}

let projectRoot: string;
beforeEach(() => {
  projectRoot = makeScratchDir("generators-off-");
});
afterEach(() => {
  removeTree(projectRoot);
});
const abs = (rel: string): string => join(projectRoot, rel);

function config(off?: string[]): MetaobjectsGenConfig {
  return {
    outDir: OUT,
    extStyle: "js",
    generators: [entityFile(), extraFile()],
    ...(off !== undefined && { generatorsOff: off }),
  };
}

describe("partitionGeneratorsOff", () => {
  test("matches a generator object by its stable name, and a string entry by itself", () => {
    const split = partitionGeneratorsOff([entityFile(), "names"], ["entity", "names"], generatorRegistry);
    expect(split.on).toEqual([]);
    expect(split.off).toEqual(["entity", "names"]);
    expect(split.unmatched).toEqual([]);
  });

  test("a name no entry carries is unmatched and changes nothing", () => {
    const gens = [entityFile()];
    const split = partitionGeneratorsOff(gens, ["form", "form"], generatorRegistry);
    expect(split.on).toEqual(gens);
    expect(split.off).toEqual([]);
    expect(split.unmatched).toEqual(["form"]);
  });

  test("absent or empty generatorsOff keeps the list as declared", () => {
    const gens = [entityFile(), extraFile()];
    expect(partitionGeneratorsOff(gens, undefined, generatorRegistry).on).toEqual(gens);
    expect(partitionGeneratorsOff(gens, [], generatorRegistry).on).toEqual(gens);
  });
});

describe("generatorsOff in a run", () => {
  test("off writes nothing for the category, sweeps what it wrote, and on brings every file back", async () => {
    const root = await model();
    await runGen({ config: config(), metadata: root, projectRoot });
    expect(existsSync(abs(`${OUT}/Telemetry.extra.ts`))).toBe(true);
    expect(existsSync(abs(`${OUT}/Reading.extra.ts`))).toBe(true);

    const off = await runGen({ config: config(["extra"]), metadata: root, projectRoot });
    expect(existsSync(abs(`${OUT}/Telemetry.extra.ts`))).toBe(false);
    expect(existsSync(abs(`${OUT}/Reading.extra.ts`))).toBe(false);
    // The other category is untouched.
    expect(existsSync(abs(`${OUT}/Telemetry.ts`))).toBe(true);
    expect(off.files).toContainEqual({ path: abs(`${OUT}/Telemetry.extra.ts`), status: "removed" });
    const note = off.warnings.find((w) => w.startsWith("generatorsOff:"));
    expect(note).toContain("extra is off");
    expect(note).toContain("turn it back on");

    await runGen({ config: config(), metadata: root, projectRoot });
    expect(existsSync(abs(`${OUT}/Telemetry.extra.ts`))).toBe(true);
    expect(existsSync(abs(`${OUT}/Reading.extra.ts`))).toBe(true);
  });

  test("an edited file of an off category is kept and named", async () => {
    const root = await model();
    await runGen({ config: config(), metadata: root, projectRoot });
    writeFileSync(abs(`${OUT}/Telemetry.extra.ts`), `${readFileSync(abs(`${OUT}/Telemetry.extra.ts`), "utf8")}// mine\n`);
    const off = await runGen({ config: config(["extra"]), metadata: root, projectRoot });
    expect(existsSync(abs(`${OUT}/Telemetry.extra.ts`))).toBe(true);
    expect(existsSync(abs(`${OUT}/Reading.extra.ts`))).toBe(false);
    expect(off.warnings.find((w) => w.includes("NOT deleted"))).toContain("Telemetry.extra.ts");
  });

  test("a generatorsOff name no entry carries is warned about and changes nothing", async () => {
    const result = await runGen({ config: config(["grid"]), metadata: await model(), projectRoot });
    expect(result.warnings.some((w) => w.includes(`generatorsOff names "grid"`))).toBe(true);
    expect(existsSync(abs(`${OUT}/Telemetry.extra.ts`))).toBe(true);
  });

  test("--generators naming an off category is refused with the way to turn it on", async () => {
    const run = runGen({ config: config(["extra"]), metadata: await model(), projectRoot, generatorNames: ["extra"] });
    await expect(run).rejects.toThrow("which generatorsOff turns off");
  });

  test("declaredGeneratorNames leaves an off category out; offGeneratorNames names it", () => {
    expect(declaredGeneratorNames(config(["extra"]))).toEqual(["entity"]);
    expect(offGeneratorNames(config(["extra"]))).toEqual(["extra"]);
  });

  test("the --generators refusal separates undeclared names from off ones", () => {
    const msg = undeclaredGeneratorsMessage(["form", "extra"], ["entity"], ["extra"]);
    expect(msg).toContain(`"form", which metaobjects.config.ts does not declare`);
    expect(msg).toContain(`"extra", which generatorsOff turns off`);
    expect(msg).toContain("Declared: entity.");
  });
});

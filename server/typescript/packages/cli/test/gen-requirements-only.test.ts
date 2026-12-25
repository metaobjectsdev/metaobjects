// A project that has written only requirements so far can still publish them as a shared
// model: `meta gen` writes the files and `meta verify --codegen` checks them. The generators
// that render entities write nothing on such a model.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { MetaDataLoader, METAMODEL_VERSION } from "@metaobjectsdev/metadata";
import { FileSource } from "@metaobjectsdev/metadata/core";
import { runGen, type Generator, type MetaobjectsGenConfig } from "@metaobjectsdev/codegen-ts";
import { barrel, entityFile, queriesFile, routesFile, sharedModelFile } from "@metaobjectsdev/codegen-ts/generators";
import { sha256Integrity } from "@metaobjectsdev/sdk";
import { computeCodegenDrift } from "../src/lib/codegen-drift.js";
import { run } from "../src/index.js";

const NO_ENTITIES = "No entities to generate — root has no object children.";

let root: string;
let source: string;

const requirement = (name: string, statement: string) => ({
  "requirement.functional": {
    name, "@level": 4, "@status": "planned", "@statement": statement, "@counterexample": `Not: ${statement}`,
  },
});

function writeModel(...statements: string[]): void {
  writeFileSync(source, JSON.stringify({
    "metadata.root": { package: "acme::common", children: statements.map((s, i) => requirement(`Claim${i + 1}`, s)) },
  }));
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "gen-requirements-only-"));
  mkdirSync(join(root, "metaobjects"));
  source = join(root, "metaobjects", "meta.requirements.json");
  writeModel("An order is confirmed by mail.", "An order can be cancelled.");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const entityGenerators = (): Generator[] => [entityFile(), queriesFile(), routesFile(), barrel()];
const published = (): Generator =>
  sharedModelFile({ name: "acme-common", include: ["acme::common::**"], version: "1.0.0", requirements: true });

const config = (generators: Generator[]): MetaobjectsGenConfig =>
  ({ outDir: "gen", extStyle: "none", dialect: "sqlite", dbImport: "../db", generators });

async function load() {
  const loaded = await new MetaDataLoader().load([new FileSource(source)]);
  expect(loaded.errors).toEqual([]);
  return loaded.root;
}

const gen = async (generators: Generator[], entityFilter?: string[]) =>
  runGen({
    config: config(generators), metadata: await load(), projectRoot: root, sourceFiles: [source],
    ...(entityFilter !== undefined && { entityFilter }),
  });

const drift = async (generators: Generator[]) =>
  computeCodegenDrift(config(generators), await load(), root, undefined, [source]);

describe("a model with requirements and no object", () => {
  test("publishes its shared model, and only that, without the no-entities warning", async () => {
    const out = await gen([...entityGenerators(), published()]);
    expect(readdirSync(join(root, "gen")).sort()).toEqual(["acme-common.metaobjects.json", "metaobjects.pkg.json"]);
    expect(JSON.parse(readFileSync(join(root, "gen", "metaobjects.pkg.json"), "utf-8")).nodes)
      .toEqual(["acme::common::Claim1", "acme::common::Claim2"]);
    expect(out.warnings.filter((w) => w.includes("No entities to generate"))).toEqual([]);
  });

  test("verify --codegen passes on fresh files and fails once the model has moved on", async () => {
    await gen([published()]);
    expect((await drift([published()])).clean).toBe(true);
    writeModel("An order is confirmed by mail.", "An order can be cancelled within a day.");
    const stale = await drift([published()]);
    expect(stale.clean).toBe(false);
    expect(stale.driftedFiles.join()).toContain("acme-common.metaobjects.json");
  });

  test("entity generators alone write nothing and the warning is the one there always was", async () => {
    const out = await gen(entityGenerators());
    expect(out.files).toEqual([]);
    expect(out.warnings).toEqual([NO_ENTITIES]);
    expect(existsSync(join(root, "gen"))).toBe(false);
  });

  test("a run narrowed to an entity stops as before", async () => {
    const out = await gen([published()], ["Order"]);
    expect(out.files).toEqual([]);
    expect(out.warnings).toEqual(["No entities to generate — no object children match the provided entityFilter."]);
  });

  test("a run that emits nothing never sweeps what an earlier run wrote", async () => {
    await gen([published()]);
    const out = await gen(entityGenerators());
    expect(out.files).toEqual([]);
    expect(existsSync(join(root, "gen", "metaobjects.pkg.json"))).toBe(true);
  });
});

// The config imports the packaged generators, so this project lives inside the workspace.
const WORKSPACE_TMP = resolve(import.meta.dirname, "fixtures", "__tmp__");

/** A synced snapshot of a dependency holding one entity. */
const ARTIFACT = JSON.stringify({
  "metadata.root": {
    children: [{
      "object.entity": {
        name: "Customer",
        package: "acme::common",
        children: [
          { "source.rdb": { "@table": "customers" } },
          { "field.long": { name: "id" } },
          { "identity.primary": { name: "pk", "@fields": ["id"] } },
        ],
      },
    }],
  },
});

describe("a project with requirements and no object of its own, beside a dependency's entity", () => {
  function setup(): string {
    mkdirSync(WORKSPACE_TMP, { recursive: true });
    const project = mkdtempSync(join(WORKSPACE_TMP, "gen-requirements-dep-"));
    const state = join(project, ".metaobjects");
    mkdirSync(join(project, "metaobjects"));
    mkdirSync(join(state, "deps", "acme-common"), { recursive: true });
    writeFileSync(join(state, "deps", "acme-common", "acme-common.metaobjects.json"), ARTIFACT);
    const from = { path: "../acme-common/metaobjects" };
    writeFileSync(join(state, "config.json"), JSON.stringify({
      schema_version: 1, sources: [], dependencies: [{ name: "acme-common", ...from }],
    }));
    writeFileSync(join(state, "deps.lock.json"), JSON.stringify({
      schema_version: 1,
      dependencies: {
        "acme-common": {
          version: "1.0.0", metamodelVersion: METAMODEL_VERSION, resolvedFrom: from,
          artifact: "acme-common.metaobjects.json", integrity: sha256Integrity(ARTIFACT),
          packages: ["acme::common"], nodes: ["acme::common::Customer"],
        },
      },
    }));
    writeFileSync(join(project, "metaobjects.config.ts"), `
import { defineConfig } from "@metaobjectsdev/codegen-ts";
import { barrel, entityFile, openApiFile, queriesFile, routesFile, sharedModelFile } from "@metaobjectsdev/codegen-ts/generators";
export default defineConfig({
  outDir: "gen", extStyle: "none", dialect: "sqlite", dbImport: "../db",
  generators: [
    entityFile(), queriesFile(), routesFile(), barrel(), openApiFile(),
    sharedModelFile({ name: "app-model", include: ["app::**"], version: "1.0.0", requirements: true }),
  ],
});
`);
    return project;
  }

  const claim = (project: string, statement: string): void =>
    writeFileSync(join(project, "metaobjects", "meta.requirements.json"), JSON.stringify({
      "metadata.root": { package: "app", children: [requirement("Claim1", statement)] },
    }));

  test("meta gen publishes only the shared model, and verify --codegen checks it", async () => {
    const project = setup();
    try {
      claim(project, "An order is confirmed by mail.");
      expect(await run(["gen", "--cwd", project])).toBe(0);
      expect(readdirSync(join(project, "gen")).sort()).toEqual(["app-model.metaobjects.json", "metaobjects.pkg.json"]);
      expect(JSON.parse(readFileSync(join(project, "gen", "metaobjects.pkg.json"), "utf-8")).nodes)
        .toEqual(["app::Claim1"]);
      expect(await run(["verify", "--codegen", "--cwd", project])).toBe(0);
      claim(project, "An order is confirmed by text message.");
      expect(await run(["verify", "--codegen", "--cwd", project])).not.toBe(0);
    } finally {
      rmSync(project, { recursive: true, force: true });
    }
  });
});

// The post-selection audits `meta gen` runs over a wired suite.
//
// In the CLI rather than in codegen-ts, because both need the COMPOSED catalog: three
// of the four cases below involve `form` / `hooks` / `grid-hook`, which live in the
// react and tanstack slices that codegen-ts cannot import.

import { describe, test, expect } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadMemory } from "@metaobjectsdev/sdk";
import { runGen, type Generator, type MetaobjectsGenConfig } from "@metaobjectsdev/codegen-ts";
import { formFile, recordFile } from "@metaobjectsdev/codegen-ts-react";
import { tanstackQuery, tanstackGrid, tanstackGridHook, screensRoutes } from "@metaobjectsdev/codegen-ts-tanstack";
import { genCommand } from "../src/commands/gen.js";
import { verifyCommand } from "../src/commands/verify.js";
import { ejectCommand } from "../src/commands/eject.js";
import { buildCatalogListing, type GeneratorCatalogRow } from "../src/lib/catalog-listing.js";
import { composeCatalog } from "../src/lib/catalog.js";

const FIXTURE = join(import.meta.dir, "fixtures", "catalog-probe");

async function warningsFor(
  generators: Generator[],
  libraries?: string[],
): Promise<string[]> {
  const metadata = await loadMemory(FIXTURE, libraries === undefined ? {} : { libraries });
  const root = mkdtempSync(join(tmpdir(), "catalog-gates-"));
  const config: MetaobjectsGenConfig = {
    outDir: "src/generated",
    extStyle: "js",
    dialect: "sqlite",
    dbImport: "../db",
    generators,
  };
  try {
    const result = await runGen({
      config,
      metadata,
      projectRoot: root,
      dryRun: true,
      catalog: composeCatalog(),
      ...(libraries === undefined ? {} : { libraries }),
    });
    return result.warnings;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

/** Construct a catalog generator by stable name — the same factory `--list` calls. */
function gen(name: string): Generator {
  const entry = composeCatalog()[name];
  if (entry === undefined) throw new Error(`no catalog entry "${name}"`);
  return entry.factory();
}

describe("the requires gate", () => {
  test("warns, naming what is missing and how to get it", async () => {
    const warnings = (await warningsFor([tanstackGridHook()])).join("\n");
    expect(warnings).toContain('"grid-hook" is wired');
    // catalog-probe declares a data grid with a filter preset, so grid-hook imports
    // entity and grid (it writes <Entity>.meta.ts itself and never imports hooks).
    for (const dep of ["entity", "grid"]) {
      expect(warnings, `names the missing "${dep}"`).toContain(`"${dep}"`);
    }
    expect(warnings).not.toContain('"hooks"');
    expect(warnings).toContain("meta eject");
  });

  test("says nothing once the requirement is wired", async () => {
    const warnings = await warningsFor([
      gen("entity"), tanstackGrid(), tanstackQuery(), tanstackGridHook(),
    ]);
    expect(warnings.filter((w) => w.includes("is wired but"))).toEqual([]);
  });

  test("is silent for a generator the catalog does not know", async () => {
    // An owned or third-party generator has no declaration to check, so it must not be
    // reported as depending on nothing — the gate skips it rather than guessing.
    const mine: Generator = { name: "my-own-thing", generate: () => [] };
    const warnings = await warningsFor([mine]);
    expect(warnings.filter((w) => w.includes("is wired but"))).toEqual([]);
  });

  test("warns rather than failing — a hand-written half is legitimate", async () => {
    // The run still completes and reports files; the gate never touches the exit path.
    const metadata = await loadMemory(FIXTURE, {});
    const root = mkdtempSync(join(tmpdir(), "catalog-gates-"));
    try {
      const result = await runGen({
        config: {
          outDir: "src/generated", extStyle: "js", dialect: "sqlite", dbImport: "../db",
          generators: [tanstackGridHook()],
        },
        metadata,
        projectRoot: root,
        dryRun: true,
        catalog: composeCatalog(),
      });
      expect(result.conflicts).toEqual([]);
      expect(result.files.length).toBeGreaterThan(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("the api-framework advisory", () => {
  test("warns when two api-layer generators bring different frameworks", async () => {
    const warnings = (await warningsFor([gen("entity"), gen("routes"), gen("routes-hono")])).join("\n");
    expect(warnings).toContain("two api-layer frameworks");
    expect(warnings).toContain("fastify");
    expect(warnings).toContain("hono");
    // The point of the message: nothing is broken, so say so rather than implying it.
    expect(warnings).toContain("DIFFERENT paths");
  });

  test("is silent for ONE api framework", async () => {
    const warnings = await warningsFor([gen("entity"), gen("routes")]);
    expect(warnings.filter((w) => w.includes("api-layer frameworks"))).toEqual([]);
  });

  test("does NOT fire on form + hooks + grid — client is a composition, not a conflict", async () => {
    // @metaobjectsdev/tanstack peers on react, so this is the documented, normal client
    // selection. An earlier draft's "one framework per layer" rule would have forbidden
    // the single most common one.
    const warnings = await warningsFor([
      gen("entity"), formFile(), tanstackQuery(), tanstackGrid(),
    ]);
    expect(warnings.filter((w) => w.includes("frameworks"))).toEqual([]);
  });
});

describe("the library gate (FR-043 §6)", () => {
  test("opted in, not wired: the design is in the model and its code is not generated", async () => {
    const warnings = (await warningsFor([gen("entity")], ["ai"])).join("\n");
    expect(warnings).toContain('library "ai" is opted in and implies "trace-helper"');
  });

  test("wired, not opted in: it will match nothing, and says so", async () => {
    // The failure this removes is a SILENT one: a wired generator emitting zero files
    // reads exactly like "my model has no trace entities yet".
    const warnings = (await warningsFor([gen("entity"), gen("trace-helper")], [])).join("\n");
    expect(warnings).toContain('"trace-helper" is wired');
    expect(warnings).toContain('library "ai"');
    expect(warnings).toContain("emit");
  });

  test("both halves together: silence", async () => {
    const warnings = await warningsFor([gen("entity"), gen("trace-helper")], ["ai"]);
    expect(warnings.filter((w) => w.includes("library"))).toEqual([]);
  });

  test("neither half: silence — a library nobody mentioned is not a finding", async () => {
    const warnings = await warningsFor([gen("entity")], []);
    expect(warnings.filter((w) => w.includes("library"))).toEqual([]);
  });

  test("a caller that never threads `libraries` gets no library warnings at all", async () => {
    // Undefined is "nobody told me", which is a different statement from `[]`. Claiming
    // "you opted into nothing" on a programmatic run would be a claim we cannot support.
    const warnings = await warningsFor([gen("entity"), gen("trace-helper")]);
    expect(warnings.filter((w) => w.includes("opted in"))).toEqual([]);
  });
});

const GROUPED_SCREENS_YAML = `metadata:
  package: acme::greenhouse
  children:
    - system.software:
        name: Greenhouse
        children:
          - app.client: { name: web, shell: greenhouse }
    - place.page: { name: greenhouse, title: Greenhouse, opens: [overview, Planting.list] }
    - place.page: { name: overview, title: Overview, opens: [Planting.list, Planting.create] }
    - object.entity:
        name: Planting
        children:
          - source.rdb: { table: plantings }
          - field.long: { name: id }
          - field.string: { name: species, required: true, filterable: true }
          - identity.primary: { name: pk, fields: [id], generation: increment }
          - group.views: { name: list, views: [species] }
          - group.views: { name: view, views: [species] }
          - group.views: { name: create, views: [species] }
          - group.views: { name: update, views: [species] }
`;

const UNGROUPED_SCREENS_YAML = `metadata:
  package: acme::greenhouse
  children:
    - system.software:
        name: Greenhouse
        children:
          - app.client: { name: web, shell: greenhouse }
    - place.page: { name: greenhouse, title: Greenhouse, opens: [Planting.list] }
    - object.entity:
        name: Planting
        children:
          - source.rdb: { table: plantings }
          - field.long: { name: id }
          - field.string: { name: species, required: true, filterable: true }
          - identity.primary: { name: pk, fields: [id], generation: increment }
          - layout.dataGrid: { name: default, columns: [species] }
`;

async function captureCli(fn: () => Promise<number>): Promise<{ code: number; out: string; err: string }> {
  const out: string[] = [];
  const err: string[] = [];
  const origLog = console.log;
  const origErr = console.error;
  console.log = (...a: unknown[]) => { out.push(a.map(String).join(" ")); };
  console.error = (...a: unknown[]) => { err.push(a.map(String).join(" ")); };
  try {
    return { code: await fn(), out: out.join("\n"), err: err.join("\n") };
  } finally {
    console.log = origLog;
    console.error = origErr;
  }
}

async function warningsForYaml(yaml: string, generators: Generator[]): Promise<string[]> {
  const root = mkdtempSync(join(tmpdir(), "screens-requires-"));
  try {
    mkdirSync(join(root, "metaobjects"), { recursive: true });
    writeFileSync(join(root, "metaobjects", "meta.app.yaml"), yaml, "utf8");
    const metadata = await loadMemory(root);
    const result = await runGen({
      config: {
        outDir: "src/generated",
        extStyle: "none",
        dialect: "sqlite",
        dbImport: "../db",
        generators,
      },
      metadata,
      projectRoot: root,
      dryRun: true,
      catalog: composeCatalog(),
    });
    return result.warnings;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe("screens-routes requires advisory", () => {
  test("fully grouped model with recordFile() and without grid-hook or hooks prints neither hint on gen or verify", async () => {
    const root = mkdtempSync(join(tmpdir(), "screens-grouped-"));
    try {
      mkdirSync(join(root, "metaobjects"), { recursive: true });
      mkdirSync(join(root, "src"), { recursive: true });
      writeFileSync(join(root, "metaobjects", "meta.app.yaml"), GROUPED_SCREENS_YAML, "utf8");
      writeFileSync(
        join(root, "metaobjects.config.ts"),
        `import { defineConfig } from "@metaobjectsdev/codegen-ts";
import { entityFile } from "@metaobjectsdev/codegen-ts/generators";
import { formFile, recordFile } from "@metaobjectsdev/codegen-ts-react";
import { tanstackGrid, screensRoutes } from "@metaobjectsdev/codegen-ts-tanstack";
export default defineConfig({
  outDir: "src/generated",
  dialect: "sqlite",
  extStyle: "none",
  generators: [entityFile(), formFile(), recordFile(), tanstackGrid(), screensRoutes()],
});
`,
        "utf8",
      );
      writeFileSync(
        join(root, "src", "app.tsx"),
        `import { ScreensApp } from "./generated/screens.routes";\nexport const App = ScreensApp;\n`,
        "utf8",
      );

      const genRun = await captureCli(() => genCommand([], root));
      const genText = `${genRun.out}\n${genRun.err}`;
      expect(genRun.code, genText).toBe(0);
      expect(genText).not.toContain('"grid-hook"');
      expect(genText).not.toContain('"hooks"');
      expect(genText).not.toContain("is wired but");

      const verifyRun = await captureCli(() => verifyCommand(["--codegen", "--full"], root, undefined, "json"));
      expect(verifyRun.code, `${verifyRun.out}\n${verifyRun.err}`).toBe(0);
      const parsed = JSON.parse(verifyRun.out) as {
        antiPatterns: { rows: Array<{ rule: string; construct: string }> };
      };
      const unconsumed = parsed.antiPatterns.rows.filter((r) => r.rule === "unconsumed-generator");
      expect(unconsumed).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("ungrouped entity with layout.dataGrid and without grid-hook or hooks still names both", async () => {
    const warnings = (
      await warningsForYaml(UNGROUPED_SCREENS_YAML, [
        gen("entity"),
        formFile(),
        recordFile(),
        tanstackGrid(),
        screensRoutes(),
      ])
    ).join("\n");
    expect(warnings).toContain('"screens-routes" is wired');
    expect(warnings).toContain('"grid-hook"');
    expect(warnings).toContain('"hooks"');
  });

  test("grouped model without recordFile() still names hooks but not grid-hook", async () => {
    const warnings = (
      await warningsForYaml(GROUPED_SCREENS_YAML, [
        gen("entity"),
        formFile(),
        tanstackGrid(),
        screensRoutes(),
      ])
    ).join("\n");
    expect(warnings).toContain('"screens-routes" is wired');
    expect(warnings).toContain('"hooks"');
    expect(warnings).not.toContain('"grid-hook"');
  });

  test("two-part-key grouped entity without recordFile() neither imports nor asks for hooks", async () => {
    const compositeYaml = `metadata:
  package: acme::greenhouse
  children:
    - system.software:
        name: Greenhouse
        children:
          - app.client: { name: web, shell: greenhouse }
    - place.page: { name: greenhouse, title: Greenhouse, opens: [Planting.list] }
    - object.entity:
        name: Planting
        children:
          - source.rdb: { table: plantings }
          - field.long: { name: tenantId }
          - field.long: { name: id }
          - field.string: { name: species, required: true, filterable: true }
          - identity.primary: { name: pk, fields: [tenantId, id] }
          - group.views: { name: list, views: [species] }
          - group.views: { name: create, views: [tenantId, id, species] }
`;
    const warnings = (
      await warningsForYaml(compositeYaml, [
        gen("entity"),
        formFile(),
        tanstackGrid(),
        screensRoutes(),
      ])
    ).join("\n");
    expect(warnings).not.toContain('"hooks"');
    expect(warnings).not.toContain('"grid-hook"');
  });

  test("derivedScreens: custom names only entity, whose types screens.places.ts imports", async () => {
    const warnings = (
      await warningsForYaml(UNGROUPED_SCREENS_YAML, [screensRoutes({ derivedScreens: "custom" })])
    ).join("\n");
    expect(warnings).toContain('"screens-routes" is wired');
    expect(warnings).toContain('"entity"');
    for (const name of ["form", "grid", "grid-hook", "hooks"]) expect(warnings).not.toContain(`"${name}"`);

    const wired = await warningsForYaml(UNGROUPED_SCREENS_YAML, [
      gen("entity"),
      screensRoutes({ derivedScreens: "custom" }),
    ]);
    expect(wired.filter((w) => w.includes("is wired but"))).toEqual([]);
  });

  test("catalog listing and meta eject still list grid-hook and hooks for screens-routes", async () => {
    const rows = await buildCatalogListing();
    const screensRow = rows.find(
      (r): r is GeneratorCatalogRow => r.kind === "generator" && r.name === "screens-routes",
    );
    expect(screensRow?.requires).toContain("grid-hook");
    expect(screensRow?.requires).toContain("hooks");

    const root = mkdtempSync(join(tmpdir(), "screens-eject-"));
    try {
      const ejectRun = await captureCli(() => ejectCommand(["screens-routes"], root));
      const ejectText = `${ejectRun.out}\n${ejectRun.err}`;
      expect(ejectRun.code, ejectText).toBe(0);
      expect(ejectText).toContain("Also needed:");
      expect(ejectText).toContain("grid-hook");
      expect(ejectText).toContain("hooks");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

const GRID_NO_FILTER_YAML = `metadata:
  package: acme::greenhouse
  children:
    - object.entity:
        name: Planting
        children:
          - source.rdb: { table: plantings }
          - field.long: { name: id }
          - field.string: { name: species, required: true, filterable: true }
          - identity.primary: { name: pk, fields: [id], generation: increment }
          - layout.dataGrid: { name: default, columns: [species] }
`;

const GRID_WITH_FILTER_YAML = `metadata:
  package: acme::greenhouse
  children:
    - object.entity:
        name: Planting
        children:
          - source.rdb: { table: plantings }
          - field.long: { name: id }
          - field.string: { name: species, required: true, filterable: true }
          - field.boolean: { name: active, filterable: true }
          - identity.primary: { name: pk, fields: [id], generation: increment }
          - layout.dataGrid:
              name: default
              columns: [species, active]
              filter: { active: true }
`;

const GRID_MIXED_FILTER_YAML = `metadata:
  package: acme::greenhouse
  children:
    - object.entity:
        name: Planting
        children:
          - source.rdb: { table: plantings }
          - field.long: { name: id }
          - field.string: { name: species, required: true, filterable: true }
          - identity.primary: { name: pk, fields: [id], generation: increment }
          - layout.dataGrid: { name: default, columns: [species] }
    - object.entity:
        name: SeedLot
        children:
          - source.rdb: { table: seed_lots }
          - field.long: { name: id }
          - field.string: { name: cultivar, required: true, filterable: true }
          - field.boolean: { name: active, filterable: true }
          - identity.primary: { name: pk, fields: [id], generation: increment }
          - layout.dataGrid:
              name: activeOnly
              columns: [cultivar, active]
              filter: { active: true }
`;

const GRID_NONE_YAML = `metadata:
  package: acme::greenhouse
  children:
    - object.entity:
        name: Planting
        children:
          - source.rdb: { table: plantings }
          - field.long: { name: id }
          - field.string: { name: species, required: true }
          - identity.primary: { name: pk, fields: [id], generation: increment }
`;

describe("grid-hook requires advisory", () => {
  test("model whose data grids declare no filter gets no hint about grid or hooks", async () => {
    const warnings = await warningsForYaml(GRID_NO_FILTER_YAML, [
      gen("entity"),
      tanstackGridHook(),
    ]);
    expect(warnings.filter((w) => w.includes("is wired but"))).toEqual([]);
  });

  test("model with no grid surface emits nothing and gets no requires hint", async () => {
    const warnings = await warningsForYaml(GRID_NONE_YAML, [tanstackGridHook()]);
    expect(warnings.filter((w) => w.includes("is wired but"))).toEqual([]);
  });

  test("model whose data grid declares a filter still warns when grid is missing, without warning about hooks", async () => {
    const warnings = (
      await warningsForYaml(GRID_WITH_FILTER_YAML, [
        gen("entity"),
        tanstackGridHook(),
      ])
    ).join("\n");
    expect(warnings).toContain('"grid-hook" is wired');
    expect(warnings).toContain('"grid"');
    expect(warnings).not.toContain('"hooks"');

    const satisfied = await warningsForYaml(GRID_WITH_FILTER_YAML, [
      gen("entity"),
      tanstackGrid(),
      tanstackGridHook(),
    ]);
    expect(satisfied.filter((w) => w.includes("is wired but"))).toEqual([]);
  });

  test("model with a mix of filtered and unfiltered data grids warns when the filtered entity is emitted, and stays quiet when excluded", async () => {
    const mixedWarnings = (
      await warningsForYaml(GRID_MIXED_FILTER_YAML, [
        gen("entity"),
        tanstackGridHook(),
      ])
    ).join("\n");
    expect(mixedWarnings).toContain('"grid-hook" is wired');
    expect(mixedWarnings).toContain('"grid"');
    expect(mixedWarnings).not.toContain('"hooks"');

    const excludedWarnings = await warningsForYaml(GRID_MIXED_FILTER_YAML, [
      gen("entity"),
      tanstackGridHook({ filter: (e) => e.name === "Planting" }),
    ]);
    expect(excludedWarnings.filter((w) => w.includes("is wired but"))).toEqual([]);
  });

  test("catalog listing, meta eject, and an owned copy of grid-hook keep the static grid and hooks hints", async () => {
    const rows = await buildCatalogListing();
    const gridHookRow = rows.find(
      (r): r is GeneratorCatalogRow => r.kind === "generator" && r.name === "grid-hook",
    );
    expect(gridHookRow?.requires).toContain("grid");
    expect(gridHookRow?.requires).toContain("hooks");

    const ownedCopy: Generator = { name: "tanstack-grid-hook", generate: () => [] };
    const ownedWarnings = (
      await warningsForYaml(GRID_NO_FILTER_YAML, [
        gen("entity"),
        ownedCopy,
      ])
    ).join("\n");
    expect(ownedWarnings).toContain('"grid-hook" is wired');
    expect(ownedWarnings).toContain('"grid"');
    expect(ownedWarnings).toContain('"hooks"');

    const root = mkdtempSync(join(tmpdir(), "grid-hook-eject-"));
    try {
      const ejectRun = await captureCli(() => ejectCommand(["grid-hook"], root));
      const ejectText = `${ejectRun.out}\n${ejectRun.err}`;
      expect(ejectRun.code, ejectText).toBe(0);
      expect(ejectText).toContain("Also needed:");
      expect(ejectText).toContain("grid");
      expect(ejectText).toContain("hooks");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

// `meta gen --list` — the catalog, and `--probe`, the half that runs the generators.
//
// Two separate claims, kept apart because they fail for different reasons:
//   - the LISTING describes the installed engine and needs no project at all;
//   - the PROBE answers "what would this emit for MY model" by dry-running every
//     catalog generator, so it needs one and says so when there isn't one.

import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadMemory } from "@metaobjectsdev/sdk";
import type { MetaobjectsGenConfig } from "@metaobjectsdev/codegen-ts";
import { genCommand } from "../src/commands/gen.js";
import { ejectGenerator } from "../src/commands/eject.js";
import {
  buildCatalogListing, wiredGeneratorNames, ownedGeneratorNames, renderCatalogText, RECOMMENDED_SERVICE_NOTE,
  type GeneratorCatalogRow, type LibraryCatalogRow,
} from "../src/lib/catalog-listing.js";
import { composeCatalog } from "../src/lib/catalog.js";
import { RECOMMENDED_SERVICE_GENERATORS } from "../src/lib/recommended-services.js";

const FIXTURE = join(import.meta.dir, "fixtures", "catalog-probe");

let logged: string[];
let erred: string[];
const origLog = console.log;
const origErr = console.error;

beforeEach(() => {
  logged = [];
  erred = [];
  console.log = (...a: unknown[]) => { logged.push(a.join(" ")); };
  console.error = (...a: unknown[]) => { erred.push(a.join(" ")); };
});
afterEach(() => {
  console.log = origLog;
  console.error = origErr;
});

const baseConfig: MetaobjectsGenConfig = {
  outDir: "src/generated",
  extStyle: "js",
  dialect: "sqlite",
  // `routes` reads this — it emits `import { db } from …` and needs the module to
  // import from. It is a declared `configKey` on that entry precisely so a selection
  // knows to set it; the probe is where an adopter finds out they have not.
  dbImport: "../db",
  generators: [],
};

const PROJECT_PACKAGE_JSON = JSON.stringify({ name: "probe-app", version: "1.0.0", type: "module" });

async function allProbeRows(
  config: MetaobjectsGenConfig = baseConfig,
  libraries: string[] = [],
  sourceFiles?: readonly string[],
) {
  const metadata = await loadMemory(FIXTURE, { libraries });
  const tmp = mkdtempSync(join(tmpdir(), "catalog-probe-"));
  // A project has a package.json; `shared-model` reads its version (as `npm init` writes it).
  writeFileSync(join(tmp, "package.json"), PROJECT_PACKAGE_JSON);
  try {
    return await buildCatalogListing({
      project: {
        projectRoot: tmp,
        config,
        wiredNames: wiredGeneratorNames(config),
        ownedNames: new Set(),
        declaredDeps: undefined,
        libraries,
      },
      probe: { metadata, ...(sourceFiles !== undefined ? { sourceFiles } : {}) },
    });
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** The GENERATOR rows alone — the catalog is one table with two kinds in it since
 *  FR-043, and every assertion below is about the generator half. */
async function probeRows(config: MetaobjectsGenConfig = baseConfig) {
  return (await allProbeRows(config)).filter((r): r is GeneratorCatalogRow => r.kind === "generator");
}

describe("meta gen --list — the catalog", () => {
  test("--format json emits ONE document and every row is well-formed", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "meta-catalog-"));
    try {
      const code = await genCommand(["--list"], tmp, "json");
      expect(code).toBe(0);
      const rows = JSON.parse(logged.join("\n")) as Array<Record<string, unknown>>;
      const generators = rows.filter((r) => r.kind === "generator");
      const libraries = rows.filter((r) => r.kind === "library");
      // ONE table, two kinds (FR-043 §4) — and nothing else in it.
      expect(generators.length + libraries.length).toBe(rows.length);
      expect(generators.length).toBe(Object.keys(composeCatalog()).length);
      expect(libraries.length).toBeGreaterThan(0);
      for (const r of generators) {
        expect(typeof r.layer, String(r.name)).toBe("string");
        expect(String(r.package), String(r.name)).toStartWith("@metaobjectsdev/");
        expect(typeof r.description, String(r.name)).toBe("string");
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("the text view names the recommended service list once, and every name in it is a catalog row", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "meta-catalog-"));
    try {
      expect(await genCommand(["--list"], tmp, "text")).toBe(0);
      const text = logged.join("\n");
      expect(text.split(RECOMMENDED_SERVICE_NOTE).length - 1).toBe(1);
      expect(text).toContain("meta init --with-services");
      const catalog = composeCatalog();
      for (const name of RECOMMENDED_SERVICE_GENERATORS) expect(catalog[name], name).toBeDefined();
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("needs no project at all — an empty directory is not an error", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "meta-catalog-"));
    try {
      expect(await genCommand(["--list"], tmp, "json")).toBe(0);
      expect(erred.join("\n")).not.toContain("not found");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("an ejectable entry carries the facets from its own reference-template header", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "meta-catalog-"));
    try {
      await genCommand(["--list"], tmp, "json");
      const rows = JSON.parse(logged.join("\n")) as Array<Record<string, unknown>>;
      const entity = rows.find((r) => r.name === "entity")!;
      // Read from the template, never restated in the registry — so the row cannot
      // describe the generator differently from the file an adopter opens.
      expect(String(entity.useWhen)).toContain("entity-module generator");
      expect(String(entity.emits)).toContain("<Entity>.ts");
      expect((entity.source as Record<string, unknown>).ejectable).toBe(true);

      // A package-only entry has no template to read, and says so rather than
      // inventing a summary.
      const template = rows.find((r) => r.name === "template")!;
      expect(template.useWhen).toBeUndefined();
      expect((template.source as Record<string, unknown>).kind).toBe("package-only");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("cube-model is listed as an ejectable capability whose files need nothing installed", async () => {
    // FR-044 Plan 4. The row a reader sees, not the registry entry behind it: the layer and
    // the install set are what tell an adopter this is Cube YAML and not another npm package.
    const tmp = mkdtempSync(join(tmpdir(), "meta-catalog-"));
    try {
      await genCommand(["--list"], tmp, "json");
      const rows = JSON.parse(logged.join("\n")) as GeneratorCatalogRow[];
      const row = rows.find((r) => r.name === "cube-model")!;
      expect(row.layer).toBe("capability");
      expect(row.tier).toBe("native");
      expect(row.package).toBe("@metaobjectsdev/codegen-ts");
      expect(row.description).toContain("model/cubes/*.yml");
      expect(row.source.kind).toBe("reference-template");
      expect(row.source.ejectable).toBe(true);
      // Facets read from the template's own header.
      expect(String(row.useWhen)).toContain("reporting vocabulary");
      expect(String(row.emits)).toContain("model/cubes/<Cube>.yml");
      expect(row.configKeys).toEqual(["dialect"]);
      expect(row.requires).toEqual([]);
      // The emitted YAML imports nothing, so ejecting asks for no runtime package or peer.
      expect(row.install.runtime).toEqual([]);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("--probe without a project is a usage error, not a listing of zeros", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "meta-catalog-"));
    try {
      expect(await genCommand(["--list", "--probe"], tmp, "json")).toBe(2);
      expect(erred.join("\n")).toContain("--probe");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("--probe without --list is refused rather than silently ignored", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "meta-catalog-"));
    try {
      expect(await genCommand(["--probe"], tmp, "text")).toBe(2);
      expect(erred.join("\n")).toContain("only meaningful with --list");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("--probe — what would this emit for MY model", () => {
  test("reports a real count for the generators this model asks for", async () => {
    const rows = await probeRows();
    const by = (n: string) => rows.find((r) => r.name === n)!.project!;

    // Two concrete sourced entities (+ the shared enums module the entity generator
    // emits once) — the exact number is the engine's business; that it is non-zero and
    // came from RUNNING the generator is this gate's.
    expect(by("entity").wouldEmit).toBeGreaterThan(0);
    expect(by("queries").wouldEmit).toBeGreaterThan(0);
    expect(by("routes").wouldEmit).toBeGreaterThan(0);

    // The capability tier, which is the whole reason --probe exists: these are not
    // chosen by browsing a taxonomy, they are chosen because the model declared them.
    expect(by("output-parser").wouldEmit).toBeGreaterThan(0);   // a responding template.prompt
    expect(by("output-prompt").wouldEmit).toBeGreaterThan(0);   // ...and its format fragment
    expect(by("prompt-render").wouldEmit).toBeGreaterThan(0);   // ...and its render helper
    expect(by("callable").wouldEmit).toBeGreaterThan(0);        // a storedProc projection
    expect(by("requirement-tests").wouldEmit).toBeGreaterThan(0); // a requirement.functional

    // The client tier keys off a declared layout.dataGrid.
    expect(by("grid").wouldEmit).toBeGreaterThan(0);
  });

  test("a count of ZERO is a real answer, not a failure", async () => {
    const rows = await probeRows();
    // No entity in this model extends LlmCallBase, so the trace helper genuinely has
    // nothing to emit. Zero with no probeError is the honest report, and it is the
    // signal an agent uses to leave the generator unwired.
    const trace = rows.find((r) => r.name === "trace-helper")!.project!;
    expect(trace.wouldEmit).toBe(0);
    expect(trace.probeError).toBeUndefined();

    // cube-model keys off reporting vocabulary (dimension.*, measure.*, segment.filter) on an
    // entity, and this model declares none: zero, not an error. The probe's dialect is the
    // fixture's sqlite, which cube-model refuses only when a cube would be written.
    const cube = rows.find((r) => r.name === "cube-model")!.project!;
    expect(cube.wouldEmit).toBe(0);
    expect(cube.probeError).toBeUndefined();
  });

  test("every generator is probed — none is silently skipped", async () => {
    const rows = await probeRows();
    for (const r of rows) {
      const p = r.project!;
      const answered = typeof p.wouldEmit === "number" || typeof p.probeError === "string";
      expect(answered, `${r.name} reported neither a count nor a reason`).toBe(true);
    }
  });

  test("a generator that cannot be probed reports WHY, and leaves the rest intact", async () => {
    // Two shipped generators genuinely cannot run from a bare `--probe`:
    // `render-helper` needs an on-disk template root for its drift gate, and
    // `shared-model` needs a `files` selection `meta gen` supplies at run time. Both
    // report their own message. This is the whole reason each generator gets its own
    // isolated dry-run rather than one run over the suite — a suite-wide run would
    // take the entire listing down with them.
    const rows = await probeRows();
    for (const name of ["render-helper", "shared-model"]) {
      const p = rows.find((r) => r.name === name)!.project!;
      expect(p.wouldEmit, `${name} should not report a count`).toBeNull();
      expect(String(p.probeError), `${name} should say why`).toContain(name);
    }
    // ...and everything else still answered with a count.
    expect(rows.filter((r) => typeof r.project!.wouldEmit === "number").length)
      .toBeGreaterThan(rows.length - 4);
  });

  test("given the collection's own files, as `meta gen` supplies them, shared-model COUNTS", async () => {
    // `meta gen --list --probe` on a fresh project printed `shared-model … [probe failed]`:
    // the probe never passed the source files `meta gen` hands every generator as
    // `ctx.sourceFiles`, so shared-model was asked to publish nothing. The CLI passes
    // them now; this is the listing's half of that contract.
    const own = [join(FIXTURE, "metaobjects", "meta.shop.yaml")];
    const rows = (await allProbeRows(baseConfig, [], own))
      .filter((r): r is GeneratorCatalogRow => r.kind === "generator");
    const p = rows.find((r) => r.name === "shared-model")!.project!;
    expect(p.probeError).toBeUndefined();
    expect(p.wouldEmit).toBeGreaterThan(0);
    expect(renderCatalogText(rows, true)).toMatch(/\n\s+shared-model\s+—.*would emit \d+\]/);
  });

  test("`meta gen --list --probe` on a project passes its own files, so shared-model counts", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "catalog-probe-cli-"));
    try {
      cpSync(FIXTURE, tmp, { recursive: true });
      writeFileSync(join(tmp, "package.json"), PROJECT_PACKAGE_JSON);
      writeFileSync(
        join(tmp, "metaobjects.config.ts"),
        'export default { outDir: "src/generated", dialect: "sqlite", extStyle: "js", generators: [] };\n',
      );
      expect(await genCommand(["--list", "--probe"], tmp, "json")).toBe(0);
      const rows = JSON.parse(logged.join("\n")) as GeneratorCatalogRow[];
      const p = rows.find((r) => r.name === "shared-model")!.project!;
      expect(p.probeError).toBeUndefined();
      expect(p.wouldEmit).toBeGreaterThan(0);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("a config that omits dbImport still COUNTS routes, and names the key it needs", async () => {
    // The catalog says `routes` reads `dbImport`. Dropping it must surface on the
    // ROUTES row and nowhere else — that is what makes the probe an answer to "can I
    // turn this on" rather than a yes/no about the whole project. It used to surface as
    // a null count and a probeError, which the text listing rendered as nothing at all:
    // `routes … [fastify]` beside `routes-hono … [hono, would emit 3]`. The path changes
    // one import line, never the file count, so the count is real and the key is named.
    const { dbImport: _omitted, ...withoutDbImport } = baseConfig;
    const rows = await probeRows(withoutDbImport);
    const routes = rows.find((r) => r.name === "routes")!.project!;
    const withIt = (await probeRows()).find((r) => r.name === "routes")!.project!;
    expect(routes.wouldEmit).toBe(withIt.wouldEmit);
    expect(routes.wouldEmit).toBeGreaterThan(0);
    expect(routes.probeError).toBeUndefined();
    expect(routes.needsConfig).toEqual(["dbImport"]);
    expect(withIt.needsConfig).toBeUndefined();
    expect(rows.find((r) => r.name === "routes-hono")!.project!.needsConfig).toBeUndefined();
    expect(rows.find((r) => r.name === "entity")!.project!.wouldEmit).toBeGreaterThan(0);
    expect(rows.find((r) => r.name === "entity")!.project!.needsConfig).toBeUndefined();

    const text = renderCatalogText(rows, true);
    expect(text).toMatch(/\n\s+routes\s+—.*would emit \d+ once dbImport is set\]/);
  });

  test("a generator the probe cannot run says so in the text listing", async () => {
    const rows = await probeRows();
    const text = renderCatalogText(rows, true);
    for (const r of rows.filter((x) => x.project?.probeError !== undefined)) {
      const line = text.split("\n").find((l) => l.trimStart().startsWith(`${r.name} `));
      expect(line, `${r.name} has a line`).toBeDefined();
      expect(line!).toContain("probe failed");
    }
  });

  test("`wired` reflects the config's own generator list", async () => {
    const rows = await probeRows();
    expect(rows.find((r) => r.name === "entity")!.project!.wired).toBe(false);
  });
});

describe("--list marks wired and owned correctly for owned copies", () => {
  // An owned copy wired from `./codegen/generators/entity` is a constructed generator that
  // calls itself by its IMPLEMENTATION name (`entity-file`), not the catalog key. Only the
  // generators whose two names coincide (`barrel`, `names`) used to read as WIRED.
  test("a generator wired by its implementation name is WIRED under its catalog name", () => {
    const catalog = composeCatalog();
    const names = ["entity", "queries", "routes", "barrel", "names"];
    const config: MetaobjectsGenConfig = { ...baseConfig, generators: names.map((n) => catalog[n]!.factory()) };
    expect(config.generators!.map((g) => (typeof g === "string" ? g : g.name))).toContain("entity-file");
    const wired = wiredGeneratorNames(config);
    for (const n of names) expect(wired.has(n)).toBe(true);
    expect(wired.has("routes-hono")).toBe(false);
  });

  test("an owned adapter copy is attributed only to the generator that was ejected", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "catalog-owned-runtime-"));
    try {
      writeFileSync(join(tmp, "package.json"), PROJECT_PACKAGE_JSON);
      await ejectGenerator({ cwd: tmp, name: "routes" });
      const config: MetaobjectsGenConfig = { ...baseConfig, generators: [composeCatalog()["routes"]!.factory()] };
      const rows = (await buildCatalogListing({
        project: {
          projectRoot: tmp,
          config,
          wiredNames: wiredGeneratorNames(config),
          ownedNames: ownedGeneratorNames(tmp),
          declaredDeps: undefined,
        },
      })).filter((r): r is GeneratorCatalogRow => r.kind === "generator");
      const routes = rows.find((r) => r.name === "routes")!;
      const hono = rows.find((r) => r.name === "routes-hono")!;
      expect(routes.project?.wired).toBe(true);
      expect(routes.source.owned).toBe(true);
      expect(routes.source.runtimeCopy?.length ?? 0).toBeGreaterThan(0);
      expect(hono.source.owned).toBe(false);
      expect(hono.source.runtimeCopy).toBeUndefined();
      const text = renderCatalogText(rows, false);
      const honoLine = text.split("\n").find((l) => l.trimStart().startsWith("routes-hono "))!;
      expect(honoLine).not.toContain("owned");
      const routesLine = text.split("\n").find((l) => l.trimStart().startsWith("routes "))!;
      expect(routesLine).toContain("WIRED");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("meta gen --list — the template modules an owned generator calls", () => {
  // ADR-0034 Amendment 8: an owned generator comes with the template modules it calls, so the
  // row says whether those still match the package — attributed by what each generator calls,
  // and only to a generator the project owns.
  test("an owned generator's row carries its template copies, compared to the packages", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "catalog-owned-templates-"));
    try {
      writeFileSync(join(tmp, "package.json"), PROJECT_PACKAGE_JSON);
      await ejectGenerator({ cwd: tmp, name: "names" });
      const config: MetaobjectsGenConfig = { ...baseConfig, generators: [composeCatalog()["names"]!.factory()] };
      const list = async (): Promise<GeneratorCatalogRow[]> =>
        (await buildCatalogListing({
          project: {
            projectRoot: tmp,
            config,
            wiredNames: wiredGeneratorNames(config),
            ownedNames: ownedGeneratorNames(tmp),
            declaredDeps: undefined,
          },
        })).filter((r): r is GeneratorCatalogRow => r.kind === "generator");

      let rows = await list();
      const names = rows.find((r) => r.name === "names")!;
      expect(names.source.templateCopy?.map((c) => [c.path, c.verdict])).toEqual([
        ["codegen/templates/names-decl.ts", "identical"],
      ]);
      expect(renderCatalogText(rows, false).split("\n").find((l) => l.trimStart().startsWith("names "))!)
        .toContain("owned templates: identical to the package");
      // Not owned, so not attributed: `entity` shares no module with the one ejected.
      expect(rows.find((r) => r.name === "entity")!.source.templateCopy).toBeUndefined();

      writeFileSync(join(tmp, "codegen/templates/names-decl.ts"), "// MINE\nexport const x = 1;\n");
      rows = await list();
      expect(rows.find((r) => r.name === "names")!.source.templateCopy?.[0]?.verdict).toBe("differs");
      expect(renderCatalogText(rows, false).split("\n").find((l) => l.trimStart().startsWith("names "))!)
        .toContain("owned templates: 1 file(s) DIFFER from the package");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// FR-043 §4 — the library rows
// ---------------------------------------------------------------------------

async function libraryRows(libraries: string[] = []): Promise<LibraryCatalogRow[]> {
  return (await allProbeRows(baseConfig, libraries)).filter(
    (r): r is LibraryCatalogRow => r.kind === "library",
  );
}

describe("meta gen --list — the library rows", () => {
  test("a library describes what is IN THE BOX, across every layer", async () => {
    const iam = (await libraryRows()).find((r) => r.name === "iam")!;
    expect(iam.libraryKind).toBe("feature");
    expect(iam.stability).toBe("preview");
    expect(iam.packages).toEqual(["metaobjects::iam"]);
    // `provides` is the whole library, not the selection — an adopter reading it is
    // deciding whether to opt in at all.
    expect(iam.provides.entities).toBe(15);
    expect(iam.provides.abstracts).toBeGreaterThan(0);
    expect(iam.provides.requirements).toBeGreaterThan(0);
    // The layer tokens are the field an adopter ACTS on: under Amendment 1 you do not
    // opt into a library, you opt into its layers.
    expect(iam.layers.map((l) => l.token)).toEqual(["iam", "iam/db", "iam/signin", "iam/signin-db"]);
    expect(iam.ports).toContain("java");
  });

  test("not opted in: the project block says so without pretending to measure", async () => {
    const iam = (await libraryRows([])).find((r) => r.name === "iam")!;
    expect(iam.project!.optedIn).toBe(false);
    expect(iam.project!.selectedLayers).toEqual([]);
    // Probed, with no library in the model: nothing extends it, nothing was added.
    expect(iam.project!.tablesAdded).toBe(0);
    expect(iam.project!.requirementsAdded).toBe(0);
    expect(iam.project!.extendedBy).toEqual([]);
  });

  test("the CORE layer adds requirements and NO tables — the inertness promise, as a number", async () => {
    const iam = (await libraryRows(["iam"])).find((r) => r.name === "iam")!;
    expect(iam.project!.optedIn).toBe(true);
    expect(iam.project!.selectedLayers).toEqual(["iam"]);
    expect(iam.project!.tablesAdded).toBe(0);
    // `provides` counts every layer, and the sign-in layers bring requirements of their own.
    expect(iam.project!.requirementsAdded).toBeGreaterThan(0);
    expect(iam.project!.requirementsAdded).toBeLessThan(iam.provides.requirements);
  });

  test("...and the db layer is what puts tables on the table", async () => {
    const iam = (await libraryRows(["iam", "iam/db"])).find((r) => r.name === "iam")!;
    expect(iam.project!.selectedLayers).toEqual(["iam", "iam/db"]);
    expect(iam.project!.tablesAdded).toBe(9);
  });

  test("the sign-in layers bring the rest of the box, and six more tables", async () => {
    const inert = (await libraryRows(["iam/signin"])).find((r) => r.name === "iam")!;
    expect(inert.project!.tablesAdded).toBe(0);
    expect(inert.project!.requirementsAdded).toBe(inert.provides.requirements);
    const db = (await libraryRows(["iam/signin-db"])).find((r) => r.name === "iam")!;
    expect(db.project!.tablesAdded).toBe(15);
  });

  test("an implied generator nobody wired is reported, not enforced", async () => {
    // `ai` declares `trace-helper`; the fixture config wires nothing. A library is
    // metadata — wiring the generator it implies stays the adopter's call, so this is
    // a fact on the row rather than a warning here.
    const ai = (await libraryRows(["ai"])).find((r) => r.name === "ai")!;
    expect(ai.project!.impliedGeneratorsNotWired).toEqual(["trace-helper"]);
    expect(ai.provides.generators).toEqual(["trace-helper"]);
  });

  test("`extendedBy` names the project entities that would break if you opted out", async () => {
    // The catalog-probe fixture has no entity extending a library base, so the
    // interesting arm is the one that finds one — see gen-libraries.test.ts for the
    // end-to-end path. Here: the field exists and is a real answer, not a null.
    const ai = (await libraryRows(["ai"])).find((r) => r.name === "ai")!;
    expect(Array.isArray(ai.project!.extendedBy)).toBe(true);
  });

  test("with no project there is no project block at all", async () => {
    const { buildLibraryRows } = await import("../src/lib/library-listing.js");
    const rows = await buildLibraryRows();
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) expect(r.project).toBeUndefined();
  });
});

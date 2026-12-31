// ADR-0072: a project with no `tenancy` setting gets the output it always got, and a project that
// has one sees exactly the files that carry it move.
//
// Unlike the other codegen-noop pairs the two sides share ONE model: tenant scoping is a project
// setting, so what differs is `.metaobjects/config.json`. The fixture is
// fixtures/codegen-noop/tenancy/; every config is read by the real project-config reader.

import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { proveTogether } from "@metaobjectsdev/conformance/proof";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { loadUris, type MetaRoot } from "@metaobjectsdev/metadata";
import { runGen, type Generator, type MetaobjectsGenConfig } from "@metaobjectsdev/codegen-ts";
import { buildExpectedSchema } from "@metaobjectsdev/migrate-ts";
import { ConfigSchema, tenancyFromConfig } from "@metaobjectsdev/sdk";
import { composeCatalog } from "../../src/lib/catalog.js";

// test/unit → cli → packages → typescript → server → repo root
const FIXTURE = resolve(import.meta.dir, "../../../../../..", "fixtures/codegen-noop/tenancy");
const OUT = "src/generated";
const SCRATCH = mkdtempSync(join(tmpdir(), "tenancy-inert-"));

/** The model with the project setting of one side, or with no project file at all. */
async function load(side?: "with" | "without"): Promise<MetaRoot> {
  const result = await loadUris([pathToFileURL(join(FIXTURE, "meta.desk.json")).href]);
  expect(result.errors).toEqual([]);
  if (side !== undefined) {
    const config = ConfigSchema.parse(JSON.parse(readFileSync(join(FIXTURE, side, ".metaobjects/config.json"), "utf8")));
    const tenancy = tenancyFromConfig(config);
    if (tenancy !== undefined) result.root.tenancy = tenancy;
  }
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
const SERVICE = "acme/desk/service";
const SCHEMAS = "schemas/acme/desk";
const MOVED: Readonly<Record<string, readonly string[]>> = {
  // The input shapes of an owned object and of one with shared defaults lose the owner field.
  entity: ["Project.ts", "Role.ts"],
  "contract-types": ["Project.contract.ts", "Role.contract.ts"],
  "plain-contracts": ["Project.plain.ts", "Role.plain.ts"],
  "contract-schema": ["Project", "Role"].flatMap((o) => [`${SCHEMAS}/${o}.create.schema.json`, `${SCHEMAS}/${o}.update.schema.json`]),
  form: ["Project.form.tsx", "Role.form.tsx"],
  // The finders take the tenant; a shared object's do not.
  queries: ["Org.queries.ts", "Project.queries.ts", "Role.queries.ts"],
  // Every operation but a shared object's two reads.
  service: [
    ...["Org", "Project", "Region", "Role"].flatMap((o) => [`${SERVICE}/create${o}.ts`, `${SERVICE}/delete${o}.ts`, `${SERVICE}/update${o}.ts`]),
    ...["Org", "Project", "Role"].flatMap((o) => [`${SERVICE}/get${o}.ts`, `${SERVICE}/list${o}s.ts`]),
    `${SERVICE}/index.ts`,
  ].sort(),
  "service-routes": ["acme/desk/transport/fastify.ts"],
  "service-routes-hono": ["acme/desk/transport/hono.ts"],
  // Tenant-scoped entities are left out of list export; the shared Region stays exported in both.
  "report-export": ["Org.export.ts", "Project.export.ts", "Role.export.ts"],
  openapi: ["openapi.json"],
  "security-tests": ["security/security.test.ts"],
};
/** The generators that cannot scope their own queries, so they refuse the setting. */
const REFUSED: ReadonlySet<string> = new Set(["routes", "routes-hono", "node-sqlite-queries"]);

let noProjectFile: MetaRoot;
let without: MetaRoot;
let withSetting: MetaRoot;

beforeAll(async () => {
  noProjectFile = await load();
  without = await load("without");
  withSetting = await load("with");
});
afterAll(() => rmSync(SCRATCH, { recursive: true, force: true }));

describe("ADR-0072 a project with no tenancy setting is unchanged", () => {
  test("only the `with` project carries the setting (else every check below is vacuous)", () => {
    expect(without.tenancy).toBeUndefined();
    expect(withSetting.tenancy?.tenant).toBe("acme::desk::Org");
    proved();
  });

  const generators = Object.entries(composeCatalog());
  const proved = proveTogether("codegen-noop/tenancy", generators.length + 2);
  for (const [name, entry] of generators) {
    test(`generator "${name}"`, async () => {
      const plain = await emit(noProjectFile, entry.factory());
      const off = await emit(without, entry.factory());
      const on = await emit(withSetting, entry.factory());

      expect(off).toEqual(plain);
      // The model says nothing about tenants, so any mention would have come from the generator.
      // The metamodel reference prints the vocabulary's own prose, not this model.
      if (name !== "metamodel-docs") expect(JSON.stringify(off)).not.toMatch(/tenant|tenancy/i);

      if (REFUSED.has(name)) {
        expect("files" in off).toBe(true);
        expect("refused" in on ? on.refused : "it wrote files").toContain("tenancy");
        proved();
        return;
      }
      if (!("files" in off) || !("files" in on)) {
        // It refuses this model for a reason of its own, the same one either way.
        expect(on).toEqual(off);
        proved();
        return;
      }
      const every = [...new Set([...Object.keys(off.files), ...Object.keys(on.files)])].sort();
      const moved = every.filter((p) => off.files[p] !== on.files[p]);
      expect(moved).toEqual([...(MOVED[name] ?? [])]);
      proved();
    });
  }

  test("migrate's expected schema is the same with and without it", () => {
    expect(buildExpectedSchema(withSetting, { dialect: "postgres" })).toEqual(buildExpectedSchema(without, { dialect: "postgres" }));
    proved();
  });
});

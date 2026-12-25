// `meta metadata-snapshot` writes one application's metadata snapshot
// (docs/features/metadata-snapshot-format.md, ADR-0071). The systems come from the shared
// Quillhaven fixtures; every file written here is held to spec/metadata-snapshot.schema.json.
import { afterAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import Ajv2020 from "ajv/dist/2020";
import {
  InMemoryStringSource, MetaDataLoader, canonicalSerialize, composeRegistry, coreProviders, providerFromManifest,
  type RegistryManifest,
} from "@metaobjectsdev/metadata";
import { run } from "../../src/index.js";
import { WITHHELD } from "../../src/lib/snapshot-checks.js";
import { cliVersion } from "../../src/lib/version.js";

interface Snapshot {
  header: Record<string, unknown>;
  model: Record<string, unknown>;
  vocabulary: RegistryManifest;
  facts: Record<string, { version: number; data: Record<string, unknown> }>;
}

const REPO = join(import.meta.dir, "..", "..", "..", "..", "..", "..");
const QUILLHAVEN = join(REPO, "fixtures", "systems-conformance", "quillhaven", "repos");
const DELIVERY = join(REPO, "packs", "delivery");
const SETTINGS = join(DELIVERY, "fixtures", "quillhaven", "setups", "a", "settings.json");
const ENVIRONMENTS = join(DELIVERY, "fixtures", "quillhaven", "estate", "meta.environments.yaml");
const TIMEOUT_MS = 60_000;

const validate = new Ajv2020({ allErrors: true, strict: true }).compile(
  JSON.parse(readFileSync(join(REPO, "spec", "metadata-snapshot.schema.json"), "utf8")) as object,
);

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "meta-metadata-snapshot-"));
  dirs.push(dir);
  return dir;
}

/** A copy of one Quillhaven repository; its dependencies are committed beside it. */
function quillhaven(repo: string): string {
  const dir = tempDir();
  cpSync(join(QUILLHAVEN, repo), dir, { recursive: true });
  return dir;
}

/** Let a project use the vocabulary `environment.stage` belongs to, as an adopter's config does. */
function useDelivery(dir: string): void {
  writeFileSync(join(dir, "metaobjects.config.ts"), [
    `import { defineConfig } from "@metaobjectsdev/codegen-ts";`,
    `import { provider } from ${JSON.stringify(join(DELIVERY, "typescript", "src", "index.ts"))};`,
    `export default defineConfig({ outDir: "out", dialect: "postgres", generators: [], providers: [provider] });`,
  ].join("\n"));
}

/** Parcels, in a repository that also declares Quillhaven's four environments. */
function parcelsWithEnvironments(): string {
  const dir = quillhaven("quillhaven-parcels");
  cpSync(ENVIRONMENTS, join(dir, "metaobjects", "meta.environments.yaml"));
  useDelivery(dir);
  return dir;
}

function project(model: unknown, config?: Record<string, unknown>): string {
  const dir = tempDir();
  mkdirSync(join(dir, "metaobjects"));
  if (config !== undefined) {
    mkdirSync(join(dir, ".metaobjects"));
    writeFileSync(join(dir, ".metaobjects", "config.json"), JSON.stringify({ schema_version: 1, ...config }));
  }
  writeFileSync(join(dir, "metaobjects", "meta.app.json"), JSON.stringify(model));
  return dir;
}

const NO_SYSTEM = {
  "metadata.root": {
    package: "acme",
    children: [{ "object.value": { name: "Contact", children: [{ "field.string": { name: "email" } }] } }],
  },
};

async function snapshot(dir: string, ...flags: string[]): Promise<{ exit: number; out: string; err: string }> {
  const out: string[] = [];
  const err: string[] = [];
  const write = process.stdout.write;
  const error = console.error;
  const info = console.log;
  process.stdout.write = ((chunk: string | Uint8Array, done?: () => void) => {
    out.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
    done?.();
    return true;
  }) as typeof process.stdout.write;
  console.error = (...a: unknown[]) => { err.push(a.map(String).join(" ")); };
  console.log = (...a: unknown[]) => { out.push(`${a.map(String).join(" ")}\n`); };
  try {
    const exit = await run(["metadata-snapshot", "--cwd", dir, ...flags]);
    return { exit, out: out.join(""), err: err.join("\n") };
  } finally {
    process.stdout.write = write;
    console.error = error;
    console.log = info;
  }
}

/** Run it, expect success, and hold the text to the schema and the hash. */
async function written(dir: string, ...flags: string[]): Promise<{ file: Snapshot; text: string; err: string }> {
  const r = await snapshot(dir, ...flags);
  expect({ exit: r.exit, err: r.exit === 0 ? "" : r.err }).toEqual({ exit: 0, err: "" });
  const file = JSON.parse(r.out) as Snapshot;
  validate(file);
  expect(validate.errors ?? []).toEqual([]);
  expect(file.header["metamodelVersion"]).toBe(file.vocabulary.metamodelVersion);
  const canonical = `${JSON.stringify(file.model, null, 2)}\n`;
  expect(file.header["modelHash"]).toBe(`sha256-${createHash("sha256").update(canonical).digest("hex")}`);
  return { file, text: r.out, err: r.err };
}

/** The reader's steps, as the format page documents them. */
async function read(file: Snapshot) {
  const registry = composeRegistry([...coreProviders, providerFromManifest(file.vocabulary)]);
  return new MetaDataLoader({ registry, strict: true }).load([
    new InMemoryStringSource(JSON.stringify(file.model), { id: "snapshot.json" }),
  ]);
}

describe("a secret written as a default", () => {
  const flags = ["--application", "Desk", "--organization", "Acme"];
  const model = (pin: Record<string, unknown>) => ({
    "metadata.root": {
      package: "acme",
      children: [
        { "field.string": { name: "code", "@default": "hunter2" } },
        { "object.value": { name: "Contact", children: [{ "field.string": { name: "pin", ...pin } }] } },
      ],
    },
  });

  test("is refused by name, without the value, when the default is declared or inherited", async () => {
    for (const pin of [
      { "@secret": true, "@default": "hunter2" },
      { "@secret": true, extends: "code" },
      { "@secret": true, "@default": "hunter2-token()" },
      { "@secret": true, "@default": "hunter2()" },
      { "@secret": true, "@dbDefault": "'hunter2'" },
      { "@secret": true, "@dbDefault": "'hunter2'::text" },
      { "@secret": true, "@dbDefault": "('hunter2')::character varying(20)" },
      { "@secret": true, "@dbDefault": "E'hunter2\\'s'" },
      { "@secret": true, "@dbDefault": "'hunter2' || ''" },
    ]) {
      const r = await snapshot(project(model(pin)), ...flags);
      expect(r.exit).toBe(1);
      expect(r.out).toBe("");
      expect(r.err).toContain("Contact.pin");
      expect(r.err).not.toContain("hunter2");
    }
  }, TIMEOUT_MS);

  test("a computed default, and a default on an ordinary field, are written", async () => {
    await written(project(model({ "@secret": true, "@default": "gen_random_uuid()" })), ...flags);
    await written(project(model({ "@secret": true, "@dbDefault": "encode(gen_random_bytes(32), 'hex')" })), ...flags);
    await written(project(model({ "@secret": true, "@dbDefault": "current_setting('app.pin')::text" })), ...flags);
    await written(project(model({ "@default": "x" })), ...flags);
  }, TIMEOUT_MS);
});

describe("the tenancy block", () => {
  test("carries the project's setting, and is absent without one", async () => {
    const flags = ["--application", "Desk", "--organization", "Acme"];
    const { file } = await written(project(NO_SYSTEM, { tenancy: { tenant: "acme::Org", shared: ["acme::Country"] } }), ...flags);
    expect(file.facts["tenancy"]).toEqual({
      version: 1,
      data: { tenant: "acme::Org", shared: ["acme::Country"], ownedBy: {}, sharedDefaults: [] },
    });
    expect((await written(project(NO_SYSTEM), ...flags)).file.facts).not.toHaveProperty("tenancy");
  }, TIMEOUT_MS);
});

describe("a Quillhaven system", () => {
  test("Parcels: named from the model, matches the schema, and loads by the documented steps", async () => {
    const dir = quillhaven("quillhaven-parcels");
    const { file } = await written(dir);
    expect(file.header).toMatchObject({ formatVersion: 1, organization: "Quillhaven", application: "Parcels" });
    expect(file.header).not.toHaveProperty("environment");
    expect(file.header).not.toHaveProperty("build");
    // The lock file, except that a path from beside this project is only its last folder's name.
    const lock = JSON.parse(readFileSync(join(dir, ".metaobjects", "deps.lock.json"), "utf8")) as {
      dependencies: Record<string, { resolvedFrom: { path: string } }>;
    };
    for (const entry of Object.values(lock.dependencies)) {
      Object.assign(entry.resolvedFrom, { path: basename(entry.resolvedFrom.path), from: "outside" });
    }
    expect(file.facts["dependencies"]).toEqual({ version: 1, data: lock as unknown as Record<string, unknown> });
    expect(file.facts["build"]).toEqual({ version: 1, data: { tools: { "@metaobjectsdev/cli": cliVersion() } } });
    expect(Object.keys(file.facts).sort()).toEqual(["build", "dependencies", "sources"]);

    const { root, errors } = await read(file);
    expect(errors).toEqual([]);
    expect(canonicalSerialize(root)).toBe(`${JSON.stringify(file.model, null, 2)}\n`);
  }, TIMEOUT_MS);

  for (const [repo, organization, application] of [
    ["quillhaven-ledger", "Quillhaven", "Ledger"],
    ["quillhaven-rates", "Quillhaven", "Rates"],
    ["corvid-wayfinder", "Corvid", "Wayfinder"],
    ["larkspur-pay", "Larkspur", "Pay"],
  ] as const) {
    test(`${application}: its own system is the application, never a dependency's`, async () => {
      const { file } = await written(quillhaven(repo));
      expect(file.header).toMatchObject({ organization, application });
    }, TIMEOUT_MS);
  }

  test("the same model gives the same hash twice, and another model another", async () => {
    const dir = quillhaven("quillhaven-parcels");
    const first = (await written(dir)).file.header["modelHash"];
    expect((await written(dir)).file.header["modelHash"]).toBe(first);
    expect((await written(quillhaven("quillhaven-ledger"))).file.header["modelHash"]).not.toBe(first);
  }, TIMEOUT_MS);

  test("the command line wins over the model", async () => {
    const { file } = await written(
      quillhaven("quillhaven-parcels"), "--application", "Parcels EU", "--organization", "Quillhaven BV",
    );
    expect(file.header).toMatchObject({ application: "Parcels EU", organization: "Quillhaven BV" });
  }, TIMEOUT_MS);
});

describe("the names", () => {
  test("a project that declares no system gets a file when both are given", async () => {
    const { file } = await written(project(NO_SYSTEM), "--application", "Contacts", "--organization", "Acme");
    expect(file.header).toMatchObject({ application: "Contacts", organization: "Acme" });
    expect(file.facts).not.toHaveProperty("dependencies");
  }, TIMEOUT_MS);

  test("a missing name fails, names the option to pass, and writes nothing", async () => {
    const dir = project(NO_SYSTEM);
    const out = join(dir, "snapshot.json");
    const none = await snapshot(dir, "--out", out);
    expect(none.exit).toBe(2);
    expect(none.err).toContain("--application <name>");
    const half = await snapshot(dir, "--out", out, "--application", "Contacts");
    expect(half.exit).toBe(2);
    expect(half.err).toContain("--organization <name>");
    expect(existsSync(out)).toBe(false);
  }, TIMEOUT_MS);

  test("two systems are not guessed between", async () => {
    const dir = project({
      "metadata.root": {
        package: "acme",
        children: [
          { "organization.company": { name: "Acme" } },
          { "organization.company": { name: "Partner" } },
          { "system.software": { name: "Shop", "@owner": "Acme" } },
          { "system.software": { name: "Desk", "@owner": "Partner" } },
        ],
      },
    });
    const both = await snapshot(dir);
    expect(both.exit).toBe(2);
    expect(both.err).toContain("Shop, Desk");
    expect(both.err).toContain("--application <name>");

    expect((await written(dir, "--application", "Desk")).file.header).toMatchObject({ organization: "Partner" });

    const neither = await snapshot(dir, "--application", "Other");
    expect(neither.exit).toBe(2);
    expect(neither.err).toContain("--organization <name>");
  }, TIMEOUT_MS);

  test("an empty name is refused, not replaced by the model's", async () => {
    const r = await snapshot(quillhaven("quillhaven-parcels"), "--application", "");
    expect(r.exit).toBe(2);
    expect(r.err).toContain("--application needs a value");
  }, TIMEOUT_MS);
});

describe("the environment", () => {
  const owner = "quillhaven::Quillhaven";
  const DECLARED = {
    "quillhaven::estate::Production": { purpose: "production", lifespan: "standing", owner },
    "quillhaven::estate::Staging": { purpose: "staging", lifespan: "standing", owner },
    "quillhaven::estate::Preview": { purpose: "test", lifespan: "ephemeral", owner },
    "quillhaven::estate::Development": { purpose: "development", lifespan: "standing", owner },
  };
  const NAMES = ["--application", "Shop", "--organization", "Acme"];
  const stage = (name: string, more: Record<string, unknown> = {}) =>
    ({ "environment.stage": { name, "@owner": "acme::Acme", "@purpose": "test", ...more } });

  test("Staging, by its short or its full name: purpose, lifespan, owner, and all four declared", async () => {
    const dir = parcelsWithEnvironments();
    for (const name of ["Staging", "quillhaven::estate::Staging"]) {
      const { file } = await written(dir, "--environment", name);
      expect(file.header["environment"]).toBe("quillhaven::estate::Staging");
      expect(file.facts["runtime"]).toEqual({
        version: 1, data: { purposeDeclared: true, purpose: "staging", lifespan: "standing", owner },
      });
      expect(file.facts["environments"]).toEqual({ version: 1, data: DECLARED });
      expect((await read(file)).errors).toEqual([]);
    }
  }, TIMEOUT_MS);

  test("without the option the file is about the repository, and still lists what is declared", async () => {
    const { file } = await written(parcelsWithEnvironments());
    expect(file.header).not.toHaveProperty("environment");
    expect(file.facts).not.toHaveProperty("runtime");
    expect(file.facts["environments"]?.data).toEqual(DECLARED);
  }, TIMEOUT_MS);

  test("a name that matches none fails, lists the declared ones, and writes nothing", async () => {
    const dir = parcelsWithEnvironments();
    const out = join(dir, "snapshot.json");
    for (const name of ["Stagin", "staging", "other::Staging"]) {
      const r = await snapshot(dir, "--environment", name, "--out", out);
      expect(r.exit).toBe(2);
      expect(r.err).toContain(`--environment ${name}`);
      for (const declared of Object.keys(DECLARED)) expect(r.err).toContain(declared);
    }
    expect(existsSync(out)).toBe(false);
  }, TIMEOUT_MS);

  test("a project that declares none takes the name as given and says the purpose is not declared", async () => {
    // A name that looks like a purpose is still not one.
    const { file } = await written(quillhaven("quillhaven-parcels"), "--environment", "production");
    expect(file.header["environment"]).toBe("production");
    expect(file.facts["runtime"]).toEqual({ version: 1, data: { purposeDeclared: false } });
    expect(file.facts).not.toHaveProperty("environments");
  }, TIMEOUT_MS);

  test("a short name two packages share needs the full one", async () => {
    const dir = project({
      "metadata.root": { package: "acme", children: [{ "organization.company": { name: "Acme" } }] },
    });
    for (const pkg of ["east", "west"]) {
      writeFileSync(join(dir, "metaobjects", `meta.${pkg}.json`), JSON.stringify({
        "metadata.root": { package: `acme::${pkg}`, children: [stage("Live")] },
      }));
    }
    useDelivery(dir);
    const r = await snapshot(dir, ...NAMES, "--environment", "Live");
    expect(r.exit).toBe(2);
    expect(r.err).toContain("acme::east::Live, acme::west::Live");
    const { file } = await written(dir, ...NAMES, "--environment", "acme::west::Live");
    expect(file.header["environment"]).toBe("acme::west::Live");
  }, TIMEOUT_MS);

  test("inherited facts count, an abstract environment does not, and a unit is written in full", async () => {
    const dir = project({
      "metadata.root": {
        package: "acme",
        children: [
          { "organization.company": { name: "Acme", children: [{ "organization.unit": { name: "Platform" } }] } },
          stage("BaseCopy", { abstract: true, "@owner": "Acme.Platform", "@lifespan": "ephemeral" }),
          { "environment.stage": { name: "Branch", extends: "BaseCopy" } },
        ],
      },
    });
    useDelivery(dir);
    const { file } = await written(dir, ...NAMES, "--environment", "Branch");
    expect(file.facts["environments"]?.data).toEqual({
      "acme::Branch": { purpose: "test", lifespan: "ephemeral", owner: "acme::Acme.Platform" },
    });
  }, TIMEOUT_MS);
});

describe("setting values", () => {
  /** Every string value in a settings file that the committed repository does not hold itself. */
  function stringsOf(v: unknown): string[] {
    if (typeof v === "string") return [v];
    return typeof v === "object" && v !== null ? Object.values(v).flatMap(stringsOf) : [];
  }

  test("none is in the file, host names included, for a named environment that has settings", async () => {
    const dir = parcelsWithEnvironments();
    const before = (await written(dir, "--environment", "Staging")).text;
    cpSync(SETTINGS, join(dir, ".metaobjects", "settings.json"));
    const { text } = await written(dir, "--environment", "Staging");

    // Strip clock fields first so a short setting value like "8.0" cannot match a timestamp's seconds.
    const stripClock = (t: string): string => t.replaceAll(/"createdAt":\s*"[^"]*"/g, "");
    const beforeClean = stripClock(before);
    const textClean = stripClock(text);

    // A value the file held before there were settings came from the model or its vocabulary.
    const values = stringsOf(JSON.parse(readFileSync(SETTINGS, "utf8"))).filter((v) => !beforeClean.includes(v));
    expect(values.filter((v) => v.includes(".example")).length).toBeGreaterThan(0);
    expect(values.filter((v) => textClean.includes(v))).toEqual([]);
    expect(textClean).toBe(beforeClean);
  }, TIMEOUT_MS);

  test("a saved verify result keeps every verdict and loses the texts that can quote one", async () => {
    const dir = quillhaven("quillhaven-parcels");
    const host = "db.internal.quillhaven.example";
    writeFileSync(join(dir, "checks.json"), JSON.stringify({
      verify: [{ gate: "schema", ran: true, ok: false }, { gate: "templates", ran: false, ok: false }],
      exitCode: 1,
      modelRules: { status: "ran", total: 1, rows: [{ code: "ERR_X", path: "a.b", severity: "error", source: "gate", message: `uses ${host}` }] },
      schemaDrift: { changes: [], findings: [`the committed schema snapshot disagrees with ${host}`] },
      uuidValues: [{ table: "t", column: "c", status: "scanned", reason: `from ${host}`, nonCanonical: 1, samples: ["A-STORED-VALUE"] }],
      errors: [{ gate: "schema", error: `failed to introspect ${host}` }],
      help: [
        `the schema gate could not run, which is not drift: failed to introspect ${host} — fix the connection and re-run`,
        "the failing gate's drift DETAIL is printed as text on stderr",
      ],
    }));
    const { file, text, err } = await written(dir, "--checks", "checks.json");
    expect(text).not.toContain(host);
    expect(text).not.toContain("A-STORED-VALUE");
    expect(err).toContain("withheld 6");
    expect(file.facts["checks"]).toEqual({
      version: 1,
      data: {
        verify: [{ gate: "schema", ran: true, ok: false }, { gate: "templates", ran: false, ok: false }],
        exitCode: 1,
        modelRules: { status: "ran", total: 1, rows: [{ code: "ERR_X", path: "a.b", severity: "error", source: "gate", message: WITHHELD }] },
        schemaDrift: { changes: [], findings: [WITHHELD] },
        uuidValues: [{ table: "t", column: "c", status: "scanned", reason: WITHHELD, nonCanonical: 1, samples: [] }],
        errors: [{ gate: "schema", error: WITHHELD }],
        help: [WITHHELD, "the failing gate's drift DETAIL is printed as text on stderr"],
      },
    });
  }, TIMEOUT_MS);
});

describe("a project with its own provider", () => {
  const CONFIG = [
    `import { defineConfig } from "@metaobjectsdev/codegen-ts";`,
    `import { TypeId, MetaLayout } from "@metaobjectsdev/metadata";`,
    `const own = {`,
    `  id: "acme-own-types",`,
    `  dependencies: ["metaobjects-core-types"],`,
    `  registerTypes(registry) {`,
    `    registry.register({`,
    `      typeId: new TypeId("layout", "picker"),`,
    `      description: "A picker over the owning object.",`,
    `      factory: (typeId, name) => new MetaLayout(typeId, name),`,
    `      childRules: [],`,
    `      attributes: [{ name: "displayField", valueType: "string", required: false, description: "Field shown per choice." }],`,
    `    });`,
    `  },`,
    `};`,
    `export default defineConfig({ outDir: "out", dialect: "postgres", generators: [], providers: [own] });`,
  ].join("\n");
  const MODEL = {
    "metadata.root": {
      package: "acme",
      children: [{
        "object.value": {
          name: "Contact",
          children: [
            { "field.string": { name: "email" } },
            { "layout.picker": { name: "contactPicker", "@displayField": "email" } },
          ],
        },
      }],
    },
  };

  test("its types are in the vocabulary part, and a reader without the provider loads the model", async () => {
    const dir = project(MODEL);
    writeFileSync(join(dir, "metaobjects.config.ts"), CONFIG);
    const { file } = await written(dir, "--application", "Contacts", "--organization", "Acme");
    const picker = file.vocabulary.types.find((t) => t.type === "layout" && t.subType === "picker");
    expect(picker?.description).toBe("A picker over the owning object.");
    expect((await read(file)).errors).toEqual([]);
  }, TIMEOUT_MS);
});

describe("what it refuses", () => {
  const NAMES = ["--application", "Contacts", "--organization", "Acme"];

  test("a model with an error, or an attribute a strict reader refuses, is not written", async () => {
    for (const child of [
      { "field.string": { name: "email", extends: "Nowhere.field" } },
      { "field.string": { name: "email", "@noSuchAttribute": "x" } },
    ]) {
      const dir = project({
        "metadata.root": { package: "acme", children: [{ "object.value": { name: "Contact", children: [child] } }] },
      });
      const out = join(dir, "snapshot.json");
      const r = await snapshot(dir, ...NAMES, "--out", out);
      expect(r.exit).toBe(1);
      expect(r.err).not.toBe("");
      expect(existsSync(out)).toBe(false);
    }
  }, TIMEOUT_MS);

  test("a --checks file that is missing, or is not verify's JSON", async () => {
    const dir = project(NO_SYSTEM);
    writeFileSync(join(dir, "text.json"), "meta verify: ok");
    writeFileSync(join(dir, "other.json"), "{}");
    for (const name of ["missing.json", "text.json", "other.json"]) {
      const r = await snapshot(dir, ...NAMES, "--checks", name);
      expect({ name, exit: r.exit, out: r.out }).toEqual({ name, exit: 2, out: "" });
      expect(r.err).toContain(`--checks ${name}`);
    }
  }, TIMEOUT_MS);

  test("a --built-at that is not a UTC time", async () => {
    for (const at of ["yesterday", "2026-12-23T09:00:00+01:00", "2026-13-40T09:00:00Z"]) {
      const r = await snapshot(project(NO_SYSTEM), ...NAMES, "--built-at", at);
      expect(r.exit).toBe(2);
      expect(r.err).toContain("invalid --built-at");
    }
  }, TIMEOUT_MS);
});

test("the whole file arrives through a pipe", async () => {
  const child = Bun.spawn(
    ["bun", join(import.meta.dir, "..", "..", "bin", "meta.ts"), "metadata-snapshot", "--cwd", quillhaven("quillhaven-parcels")],
    { stdout: "pipe", stderr: "pipe" },
  );
  const text = await new Response(child.stdout).text();
  expect(await child.exited).toBe(0);
  validate(JSON.parse(text));
  expect(validate.errors ?? []).toEqual([]);
}, TIMEOUT_MS);

test("--out writes the file, with the build facts given on the command line", async () => {
  const dir = project(NO_SYSTEM);
  const r = await snapshot(
    dir, "--application", "Contacts", "--organization", "Acme", "--out", "snapshot.json",
    "--build", "412", "--commit", "3f9c2d1", "--build-version", "2.8.0", "--built-at", "2026-12-23T09:00:00Z",
  );
  expect(r.exit).toBe(0);
  expect(r.out).toContain("wrote ");
  const file = JSON.parse(readFileSync(join(dir, "snapshot.json"), "utf8")) as Snapshot;
  validate(file);
  expect(validate.errors ?? []).toEqual([]);
  expect(file.header["build"]).toBe("412");
  expect(file.facts["build"]?.data).toMatchObject({ commit: "3f9c2d1", version: "2.8.0", builtAt: "2026-12-23T09:00:00Z" });
}, TIMEOUT_MS);

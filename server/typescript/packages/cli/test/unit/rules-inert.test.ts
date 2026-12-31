// ADR-0066 — the business-rules vocabulary generates nothing yet.
//
// 1.3.0 registers `api.operational`, `operation.*`, `binding.rest` and `transition.action`,
// with their loader rules and `verify` checks. The generated services and enforcing shells
// that act on them are later work, so until they land every generator, every documentation
// page and `meta migrate` must produce byte-identical output for a model with the vocabulary
// and the same model without it. A generator that started reading an operation or a
// transition by accident would emit something half-built; this test is what notices.
//
// The model pair lives in fixtures/codegen-noop/rules/ and is shared with the other four
// ports' copies of this test.
//
// One generator is held to a different line: `docs-site`, the model explorer, lists every
// node of the model in its data payload, so it lists the new nodes too. Its other output is
// byte-identical, and the payload differs by exactly the `api`, `operation`, `binding` and
// `transition` nodes.
//
// The generators of the rules layers themselves (ADR-0067) are the other exception: reading the
// vocabulary is what they are for. Each emits nothing for the model without it, and only files of
// its own for the model with it, so it adds files and moves none.

import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { proveTogether } from "@metaobjectsdev/conformance/proof";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, readFileSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { loadUris, TYPE_API, type DocsView, type MetaRoot } from "@metaobjectsdev/metadata";
import { runGen, buildProjectionViews, type Generator, type MetaobjectsGenConfig } from "@metaobjectsdev/codegen-ts";
import { buildExpectedSchema } from "@metaobjectsdev/migrate-ts";
import { docsSiteFile } from "@metaobjectsdev/codegen-ts/generators";
import { composeCatalog } from "../../src/lib/catalog.js";

// test/unit → cli → packages → typescript → server → repo root
const REPO_ROOT = resolve(import.meta.dir, "..", "..", "..", "..", "..", "..");
const MODELS = join(REPO_ROOT, "fixtures", "codegen-noop", "rules");
const GEN_STATE = ".gen-state";

// Both variants load from ONE path, and every run writes under ONE project root: the
// documentation pages print the source file and the project's directory name, and those must
// not be what differs.
const SCRATCH = mkdtempSync(join(tmpdir(), "rules-inert-"));
const MODEL_FILE = join(SCRATCH, "model", "meta.purchasing.json");
const PROJECT = join(SCRATCH, "project");

async function load(variant: "with" | "without" | "with-delivery"): Promise<MetaRoot> {
  mkdirSync(join(SCRATCH, "model"), { recursive: true });
  copyFileSync(join(MODELS, variant, "meta.purchasing.json"), MODEL_FILE);
  const file = MODEL_FILE;
  const result = await loadUris([pathToFileURL(file).href]);
  if (result.errors.length > 0) {
    throw new Error(`${file} did not load:\n${result.errors.map((e) => e.message).join("\n")}`);
  }
  return result.root;
}

function walkFiles(root: string, dir = root): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const abs = join(dir, entry);
    if (statSync(abs).isDirectory()) out.push(...walkFiles(root, abs));
    else out.push(relative(root, abs));
  }
  return out.sort();
}

async function emit(metadata: MetaRoot, generators: Generator[]): Promise<Record<string, string>> {
  const root = PROJECT;
  rmSync(root, { recursive: true, force: true });
  mkdirSync(root, { recursive: true });
  const config: MetaobjectsGenConfig = {
    outDir: "src/generated",
    extStyle: "js",
    dialect: "postgres",
    dbImport: "../db",
    targets: { docs: { outDir: "src/generated" } },
    generators,
  };
  try {
    await runGen({ config, metadata, projectRoot: root, genStateDir: join(root, GEN_STATE) });
    const files: Record<string, string> = {};
    for (const rel of walkFiles(root)) {
      if (rel.split(sep)[0] === GEN_STATE) continue;
      files[rel] = readFileSync(join(root, rel), "utf8");
    }
    return files;
  } catch (e) {
    return { "<threw>": e instanceof Error ? e.message : String(e) };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const DOCS_SITE = "docs-site";
/** The ADR-0067 rules-layer generators, and the files the vocabulary ADDS to each one's output. */
const RULES_LAYER: Record<string, string[]> = {
  "rules-names": ["src/generated/acme/purchasing/rules.names.ts"],
  // Its entity contracts and error bodies do not depend on the vocabulary; the operations do, and
  // so does the value object only an operation reaches.
  "contract-types": [
    "src/generated/DecisionInput.ts",
    "src/generated/acme/purchasing/operations.contract.ts",
  ],
  // An operation's @inputRef value object gets its own input form; entity forms stay byte-identical.
  form: ["src/generated/DecisionInput.form.tsx"],
};

/**
 * The ADR-0067 service generators: the enforcing shells, so the vocabulary is what they act on.
 * Each pins the files the vocabulary ADDS (a command per derived transition, a shell per declared
 * operation) and the files it CHANGES (the index's interfaces, the lifecycle entity's create and
 * update, which check its state, the transport's routes, and the OpenAPI document that states
 * them); every other file stays byte-identical.
 */
const SERVICE_LAYER: Record<string, { added: string[]; changed: string[] }> = {
  service: {
    // `approve` and `reject` are claimed by `decide`, so only `submit` derives a command.
    added: [
      "src/generated/acme/purchasing/service/decide.ts",
      "src/generated/acme/purchasing/service/openRequests.ts",
      "src/generated/acme/purchasing/service/requestSummary.ts",
      "src/generated/acme/purchasing/service/submitPurchaseRequest.ts",
    ],
    changed: [
      "src/generated/acme/purchasing/service/createPurchaseRequest.ts",
      "src/generated/acme/purchasing/service/index.ts",
      "src/generated/acme/purchasing/service/updatePurchaseRequest.ts",
    ],
  },
  "service-routes": { added: [], changed: ["src/generated/acme/purchasing/transport/fastify.ts"] },
  "service-routes-hono": { added: [], changed: ["src/generated/acme/purchasing/transport/hono.ts"] },
  // The document states the routes the service transports mount, the declared operations among them.
  openapi: { added: [], changed: ["src/generated/openapi.json"] },
  // The client of the declared API: one file per api.operational, which a model without one lacks.
  "api-client": { added: ["src/generated/acme/purchasing/client/PurchasingClient.ts"], changed: [] },
  // The generated HTTP security test suite covers declared operations and derived lifecycle commands.
  "security-tests": { added: [], changed: ["src/generated/security/security.test.ts"] },
  // Screen word keys and record types cover declared commands and lifecycle transitions on drawn objects.
  "screens-model": { added: [], changed: ["src/generated/screens-model.ts"] },
};

/**
 * A value object referenced by an `operation.command`'s `@inputRef` accepts explicit `null` on its
 * optional fields (so edit forms built from it can clear them): `entity` adds
 * `<Input>InsertWithNullsSchema` in `DecisionInput.ts` and `contract-schema` marks those optional
 * fields nullable in `DecisionInput.create.schema.json`. Every other file stays byte-identical.
 */
const COMMAND_INPUT_CHANGED: Record<string, string[]> = {
  entity: ["src/generated/DecisionInput.ts"],
  "contract-schema": ["src/generated/schemas/acme/purchasing/DecisionInput.create.schema.json"],
};

/**
 * Writes the permissions the vocabulary declares and the policy that answers them, from the `iam`
 * library's tables, which this model does not have. So it writes nothing until the model asks about
 * a permission, and then names the library it needs.
 */
const IAM_POLICY = "iam-policy";

/** One shared case that every test of this file asserts: two per catalog generator, and four more. */
const proved = proveTogether("codegen-noop/rules", 2 * Object.keys(composeCatalog()).length + 4);

let withRules: MetaRoot;
let withoutRules: MetaRoot;
let withDelivery: MetaRoot;

beforeAll(async () => {
  withRules = await load("with");
  withoutRules = await load("without");
  withDelivery = await load("with-delivery");
});

afterAll(() => rmSync(SCRATCH, { recursive: true, force: true }));

describe("ADR-0066 the business-rules vocabulary is inert in every generator and in migrate", () => {
  test("the with-model really carries the vocabulary (else every check below is vacuous)", () => {
    expect(withRules.children().some((c) => c.type === TYPE_API)).toBe(true);
    expect(withoutRules.children().some((c) => c.type === TYPE_API)).toBe(false);
    proved();
  });

  const catalog = composeCatalog();
  for (const [name, entry] of Object.entries(catalog)) {
    if (name === DOCS_SITE || name === IAM_POLICY || name in RULES_LAYER || name in SERVICE_LAYER || name in COMMAND_INPUT_CHANGED) continue;
    test(`generator "${name}" emits the same files, byte for byte`, async () => {
      const expected = await emit(withoutRules, [entry.factory()]);
      const actual = await emit(withRules, [entry.factory()]);
      expect(actual).toEqual(expected);
      proved();
    });
  }

  for (const [name, files] of Object.entries(RULES_LAYER)) {
    test(`rules-layer generator "${name}" adds only its own files for the vocabulary, and moves none`, async () => {
      const expected = await emit(withoutRules, [catalog[name]!.factory()]);
      const actual = await emit(withRules, [catalog[name]!.factory()]);
      expect(expected["<threw>"]).toBeUndefined();
      expect(Object.keys(actual).filter((p) => !(p in expected)).sort()).toEqual(files);
      for (const p of files) delete actual[p];
      expect(actual).toEqual(expected);
      proved();
    });
  }

  for (const [name, { added, changed }] of Object.entries(SERVICE_LAYER)) {
    test(`service generator "${name}" adds and changes exactly the files the vocabulary reaches`, async () => {
      const expected = await emit(withoutRules, [catalog[name]!.factory()]);
      const actual = await emit(withRules, [catalog[name]!.factory()]);
      expect(expected["<threw>"]).toBeUndefined();
      expect(Object.keys(expected).filter((p) => !(p in actual))).toEqual([]);
      expect(Object.keys(actual).filter((p) => !(p in expected)).sort()).toEqual(added);
      expect(Object.keys(expected).filter((p) => actual[p] !== expected[p]).sort()).toEqual(changed);
      proved();
    });
  }

  for (const [name, changed] of Object.entries(COMMAND_INPUT_CHANGED)) {
    test(`generator "${name}" changes only the command-input schema file(s) and keeps every other file byte-identical`, async () => {
      const expected = await emit(withoutRules, [catalog[name]!.factory()]);
      const actual = await emit(withRules, [catalog[name]!.factory()]);
      expect(expected["<threw>"]).toBeUndefined();
      expect(Object.keys(expected).filter((p) => !(p in actual))).toEqual([]);
      expect(Object.keys(actual).filter((p) => !(p in expected))).toEqual([]);
      expect(Object.keys(expected).filter((p) => actual[p] !== expected[p]).sort()).toEqual(changed);
      proved();
    });
  }

  test(`"${IAM_POLICY}" writes nothing without the vocabulary, and with it names the library it reads`, async () => {
    expect(await emit(withoutRules, [catalog[IAM_POLICY]!.factory()])).toEqual({});
    const actual = await emit(withRules, [catalog[IAM_POLICY]!.factory()]);
    expect(Object.keys(actual)).toEqual(["<threw>"]);
    expect(actual["<threw>"]).toContain('Add "iam/db" to "libraries"');
    proved();
  });

  test("docs-site differs by exactly the new nodes: the data payload and the API's own page", async () => {
    // The static export, so each page is a file the diff can name; the app draws the same pages.
    const expected = await emit(withoutRules, [docsSiteFile({ output: "static" })]);
    const actual = await emit(withRules, [docsSiteFile({ output: "static" })]);
    expect(expected["<threw>"]).toBeUndefined();
    // Every top-level node gets an explorer page, so the declared API (`Purchasing`) adds its
    // own; no page the model already had goes away. The value objects its operations name in
    // `@inputRef` / `@outputRef` are referenced by it, so their pages list it.
    const site = "src/generated/site/";
    expect(Object.keys(expected).filter((p) => !(p in actual))).toEqual([]);
    expect(Object.keys(actual).filter((p) => !(p in expected))).toEqual([`${site}model/acme/purchasing/Purchasing.html`]);
    const moved = Object.keys(expected).filter((p) => actual[p] !== expected[p]).sort();
    expect(moved).toEqual([
      `${site}assets/explorer-data.js`,
      `${site}explorer.json`,
      `${site}index.html`,
      `${site}model/acme/purchasing/DecisionInput.html`,
      `${site}model/acme/purchasing/RequestSummary.html`,
      `${site}model/acme/purchasing/index.html`,
      `${site}model/index.html`,
    ]);

    // The data payload (the docs view): the API is the one new node; every node the model had
    // keeps its members, references and claims, and gains a referrer only from the API.
    const data = `${site}explorer.json`;
    const v0 = JSON.parse(expected[data]!) as DocsView;
    const v1 = JSON.parse(actual[data]!) as DocsView;
    const ids0 = new Set(v0.nodes.map((x) => x.id));
    const api = v1.nodes.filter((x) => !ids0.has(x.id));
    expect(api.map((x) => x.type)).toEqual([TYPE_API]);
    const apiId = api[0]!.id;
    expect(v1.requirements).toEqual(v0.requirements);
    for (const n0 of v0.nodes) {
      const n1 = v1.nodes.find((x) => x.id === n0.id)!;
      const fresh = n1.referencedBy.filter((r) => !n0.referencedBy.some((q) => JSON.stringify(q) === JSON.stringify(r)));
      expect({ node: n0.id, from: [...new Set(fresh.map((r) => r.from.id))] }).toEqual({ node: n0.id, from: fresh.length > 0 ? [apiId] : [] });
      expect(n1.refs).toEqual(n0.refs);
      expect(n1.claims).toEqual(n0.claims);
    }
    const before = expected[data]!.split("\n");
    const after = actual[data]!.split("\n");
    const beforeLines = new Set(before);
    const ids = after.filter((l) => !beforeLines.has(l) && l.includes(`"type": `)).map((l) => l.trim());
    expect([...new Set(ids)].sort()).toEqual(
      [`"type": "api",`, `"type": "binding",`, `"type": "operation",`, `"type": "transition",`],
    );

    // The search index gains the API's page and nothing else moves in the scripts' data.
    const graph = (text: string): Record<string, unknown> => JSON.parse(text.slice(text.indexOf("=") + 1).trim().replace(/;$/, ""));
    const g0 = graph(expected[`${site}assets/explorer-data.js`]!);
    const g1 = graph(actual[`${site}assets/explorer-data.js`]!);
    const seen = new Set((g0.search as unknown[]).map((e) => JSON.stringify(e)));
    expect((g1.search as Array<{ h: string }>).filter((e) => !seen.has(JSON.stringify(e))).map((e) => e.h)).toEqual([
      "model/acme/purchasing/Purchasing.html",
    ]);
    expect({ ...g1, search: undefined }).toEqual({ ...g0, search: undefined });

    // The HTML pages that list the package's members, or what references a node, name the API,
    // and change nowhere else.
    for (const page of [
      `${site}index.html`,
      `${site}model/index.html`,
      `${site}model/acme/purchasing/index.html`,
      `${site}model/acme/purchasing/DecisionInput.html`,
      `${site}model/acme/purchasing/RequestSummary.html`,
    ]) {
      const b = new Set(expected[page]!.split("\n"));
      const changed = actual[page]!.split("\n").filter((l) => !b.has(l));
      // The page and the offending lines, so a failure names what moved.
      expect({ page, stray: changed.filter((l) => !l.includes("acme/purchasing/")) }).toEqual({ page, stray: [] });
    }
    proved();
  });

  test("every generator in one run emits the same files, byte for byte (docs-site aside)", async () => {
    // shared-model needs a `files` selection `meta gen` supplies; prisma-schema refuses the
    // model's view-backed projection, with and without the vocabulary alike; node-sqlite-queries
    // and schema-module refuse this run's Postgres dialect; audit-events needs the `audit` library, iam-policy the `iam` one.
    const runnable = Object.entries(catalog)
      .filter(([n]) => n !== "shared-model" && n !== "prisma-schema" && n !== "node-sqlite-queries" && n !== "schema-module" && n !== "audit-events" && n !== IAM_POLICY && n !== DOCS_SITE)
      .map(([, e]) => e.factory);
    const expected = await emit(withoutRules, runnable.map((f) => f()));
    const actual = await emit(withRules, runnable.map((f) => f()));
    expect(expected["<threw>"]).toBeUndefined();
    expect(Object.keys(expected).length).toBeGreaterThan(10);
    // The rules layers add their own files beside the rest, and move none of them; the service
    // layers add and change exactly the files their own tests pin. A value module
    // the contract layer writes for an operation is the entity generator's, already in both runs.
    const added = [...Object.values(RULES_LAYER).flat(), ...Object.values(SERVICE_LAYER).flatMap((l) => l.added)].filter((p) => !(p in expected));
    expect(Object.keys(actual).filter((p) => !(p in expected)).sort()).toEqual([...added].sort());
    for (const p of added) delete actual[p];
    // The service generators' and command-input schema changed files are pinned by their own tests above.
    for (const p of [...Object.values(SERVICE_LAYER).flatMap((l) => l.changed), ...Object.values(COMMAND_INPUT_CHANGED).flat()]) {
      delete actual[p];
      delete expected[p];
    }
    expect(actual).toEqual(expected);
    proved();
  });

  test("migrate's expected schema is the same", () => {
    const views = (m: MetaRoot) => buildProjectionViews(m, { dialect: "postgres" });
    expect(buildExpectedSchema(withRules, { dialect: "postgres", views: views(withRules) }))
      .toEqual(buildExpectedSchema(withoutRules, { dialect: "postgres", views: views(withoutRules) }));
    proved();
  });
});

// 1.4.0 — `api.eventing` and `api.batch`, with `operation.event` / `.export` / `.import` and
// `binding.messaging` / `binding.file`, are registered and nothing is generated from them yet.
// The `with-delivery` model is `with` plus one API of each kind, whose operations reference the
// same value and projection the operational API does. Every generator but the model explorer
// (which lists every node) must write exactly what it writes for `with`: the service generators
// included, which read only `api.operational` and select the `binding.rest` by subtype.
describe("api.eventing and api.batch are inert in every generator and in migrate", () => {
  test("the with-delivery model really carries an eventing and a batch API", () => {
    const kinds = withDelivery.children().filter((c) => c.type === TYPE_API).map((c) => c.subType).sort();
    expect(kinds).toEqual(["batch", "eventing", "operational"]);
    proved();
  });

  const catalog = composeCatalog();
  for (const [name, entry] of Object.entries(catalog)) {
    if (name === DOCS_SITE) continue;
    test(`generator "${name}" emits the same files, byte for byte`, async () => {
      const expected = await emit(withRules, [entry.factory()]);
      const actual = await emit(withDelivery, [entry.factory()]);
      expect(actual).toEqual(expected);
      proved();
    });
  }

  test("migrate's expected schema is the same", () => {
    const views = (m: MetaRoot) => buildProjectionViews(m, { dialect: "postgres" });
    expect(buildExpectedSchema(withDelivery, { dialect: "postgres", views: views(withDelivery) }))
      .toEqual(buildExpectedSchema(withRules, { dialect: "postgres", views: views(withRules) }));
    proved();
  });
});

#!/usr/bin/env bun
/**
 * Write the `expected.json` of a requirement conformance corpus from the TypeScript
 * reference.
 *
 *   bun scripts/write-requirement-corpus-expected.ts check
 *   bun scripts/write-requirement-corpus-expected.ts identity
 *   bun scripts/write-requirement-corpus-expected.ts rules
 *   bun scripts/write-requirement-corpus-expected.ts renames
 *
 * ── What this is, and what it is not ───────────────────────────────────────────
 *
 * ADR-0057 puts the requirement gate in every port, and the corpus is what holds the
 * other four to this one. The expectations come from the reference rather than being
 * typed by hand, so the message text is the text the reference really prints.
 *
 * That makes the output a SNAPSHOT, and a snapshot is not a contract. It becomes one
 * only when every written file is read against the tables the ports copy
 * (the corpus README says which). So: run this, then review the diff case by case. A
 * case that reports more than it is meant to pin gets its INPUT fixed. A disagreement
 * between the tables and the reference is a finding about the reference — it is never
 * settled by editing an expectation, and never by re-running this until it looks right.
 *
 * A case that does not load strict is refused: nothing is written for it and the run
 * exits non-zero. Each port's runner asserts a clean load first, so an expectation
 * computed over a model that did not load would pin nothing.
 */
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
// RELATIVE, as in `scaffold-metamodel-entry.ts`: `scripts/` sits outside the bun
// workspace, so a bare `@metaobjectsdev/*` specifier does not resolve from here.
import {
  ATTR_SUBTYPE_INT,
  ATTR_SUBTYPE_STRING,
  MetaData,
  MetaDataLoader,
  MetaRoot,
  MetaSource,
  OBJECT_SUBTYPE_ENTITY,
  REQUIREMENT_SUBTYPE_FUNCTIONAL,
  TYPE_METADATA,
  TYPE_OBJECT,
  TYPE_REQUIREMENT,
  TYPE_SOURCE,
  TypeId,
  composeRegistry,
  packageOfResolutionKey,
  coreProviders,
  type MetaDataTypeProvider,
  type TypeRegistry,
} from "../server/typescript/packages/metadata/src/index.js";
import {
  REQUIREMENT_LEVEL_MEMBER,
  REQUIREMENT_STATUSES,
  REQUIREMENT_STATUS_LIVE,
  REQUIREMENT_SUBTYPE_ARCHITECTURAL,
} from "../server/typescript/packages/metadata/src/core/requirement/requirement-constants.js";
import {
  checkRequirements,
  scanOptionsOf,
  scanRequirements,
  summariseRequirements,
  type Diagnostic,
  type RequirementSummary,
} from "../server/typescript/packages/cli/src/lib/requirement-check.js";
import { readJUnitResults } from "../server/typescript/packages/cli/src/lib/requirement-results.js";
import { checkRules, type RulesSummary } from "../server/typescript/packages/cli/src/lib/rules-check.js";
import { checkRenames } from "../server/typescript/packages/cli/src/lib/renames-check.js";
import { ConfigSchema } from "../server/typescript/packages/sdk/src/config.js";
import { apiGuardFromConfig } from "../server/typescript/packages/sdk/src/config.js";
import { rulesSettingsOf } from "../server/typescript/packages/metadata/src/rules-settings.js";
import {
  requirementTestIdentities,
  witnessKeyCollisions,
  type RequirementTestGrain,
  type RequirementTestIdentity,
  type RequirementView,
} from "../server/typescript/packages/codegen-ts/src/index.js";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** One conformance corpus this script can write. Adding a corpus is one more entry in
 *  {@link CORPORA}: its directory, the option keys its cases may set, and how one loaded
 *  case becomes the object its `expected.json` holds. */
interface Corpus {
  /** Repository-relative directory holding one sub-directory per case. */
  readonly dir: string;
  /** Every key a case's `options.json` may carry. Anything else is refused. */
  readonly optionKeys: readonly string[];
  expected(root: MetaData, options: Readonly<Record<string, unknown>>, caseDir: string): unknown;
}

class TestEstateNode extends MetaData {}

/** Canonical named test provider for `requirement-check-conformance` (`estate-links`). */
const ESTATE_LINKS_PROVIDER: MetaDataTypeProvider = {
  id: "estate-links",
  registerTypes(registry: TypeRegistry) {
    registry.register({
      typeId: new TypeId("constant", "int"),
      description: "Test-only integer constant node.",
      factory: (typeId, name) => new TestEstateNode(typeId, name),
      childRules: [],
      attributes: [
        { name: "literal", valueType: ATTR_SUBTYPE_INT, required: true, description: "Integer value." },
      ],
    });
    registry.register({
      typeId: new TypeId("tool", "command"),
      description: "Test-only tool node that links onto requirements.",
      factory: (typeId, name) => new TestEstateNode(typeId, name),
      childRules: [],
      attributes: [
        {
          name: "claims",
          valueType: ATTR_SUBTYPE_STRING,
          isArray: true,
          required: false,
          ref: { targetType: TYPE_REQUIREMENT },
          description: "Requirements this tool links to.",
        },
      ],
    });
    registry.extend(TYPE_METADATA, "root", {
      childRules: [
        { childType: "constant", childSubType: "*", childName: "*" },
        { childType: "tool", childSubType: "*", childName: "*" },
      ],
    });
    registry.extend(TYPE_REQUIREMENT, REQUIREMENT_SUBTYPE_FUNCTIONAL, {
      attributes: [
        {
          name: "dependsOnValue",
          valueType: ATTR_SUBTYPE_STRING,
          isArray: true,
          required: false,
          ref: { targetType: "constant" },
          description: "Constants this requirement depends on.",
        },
        {
          name: "relatesTo",
          valueType: ATTR_SUBTYPE_STRING,
          required: false,
          ref: { targetType: TYPE_REQUIREMENT },
          description: "Requirement-to-requirement link (must not count as an estate link).",
        },
      ],
    });
    registry.extend(TYPE_REQUIREMENT, REQUIREMENT_SUBTYPE_ARCHITECTURAL, {
      attributes: [
        {
          name: "dependsOnValue",
          valueType: ATTR_SUBTYPE_STRING,
          isArray: true,
          required: false,
          ref: { targetType: "constant" },
          description: "Constants this architectural requirement depends on.",
        },
      ],
    });
  },
};

/** Canonical named test provider for `renamed-from-check-conformance`: a project's own
 *  `source.topic`, whose `@topic` is marked as a name (ADR-0076). */
const EXAMPLE_MARKED_NAME_PROVIDER: MetaDataTypeProvider = {
  id: "example-marked-name",
  dependencies: ["metaobjects-core-types"],
  registerTypes(registry: TypeRegistry) {
    registry.register({
      typeId: new TypeId(TYPE_SOURCE, "topic"),
      description: "A message topic an object is read from (test-only).",
      factory: (typeId, name) => new MetaSource(typeId, name),
      childRules: [],
      attributes: [
        { name: "topic", valueType: ATTR_SUBTYPE_STRING, required: true, names: { form: "topic" }, description: "The topic's name." },
      ],
    });
  },
};

const NAMED_PROVIDERS: ReadonlyMap<string, MetaDataTypeProvider> = new Map([
  ["estate-links", ESTATE_LINKS_PROVIDER],
  ["example-marked-name", EXAMPLE_MARKED_NAME_PROVIDER],
]);

// ---------------------------------------------------------------------------
// check — fixtures/requirement-check-conformance
// ---------------------------------------------------------------------------

/** Key order is fixed so a rewrite produces no diff: `path` is omitted, not nulled, on a
 *  diagnostic that has none (object coverage names its entity in the message). */
function diagnosticRecord(d: Diagnostic): Record<string, string> {
  return {
    severity: d.severity,
    code: d.code,
    ...(d.path === undefined ? {} : { path: d.path }),
    message: d.message,
  };
}

/** Statuses in their registered order, zero counts left out; the coverage pair only when
 *  the run measured coverage, which is what its absence means to a port. */
function summaryRecord(s: RequirementSummary): Record<string, unknown> {
  const byStatus: Record<string, number> = {};
  for (const status of REQUIREMENT_STATUSES) {
    const count = s.byStatus[status];
    if (count !== undefined) byStatus[status] = count;
  }
  return {
    total: s.total,
    functional: s.functional,
    architectural: s.architectural,
    byStatus,
    undecided: s.undecided,
    deferredUntracked: s.deferredUntracked,
    liveLinked: s.liveLinked,
    verificationMeasured: s.verificationMeasured,
    untouchedStubs: s.untouchedStubs,
    ...(s.verificationMeasured
      ? {
          liveVerified: s.liveVerified ?? 0,
          liveNotVerified: s.liveNotVerified ?? 0,
          liveFailed: s.liveFailed ?? 0,
          liveSkipped: s.liveSkipped ?? 0,
          liveMissing: s.liveMissing ?? 0,
        }
      : {}),
    ...(s.entitiesClaimed === undefined ? {} : { entitiesClaimed: s.entitiesClaimed }),
    ...(s.entitiesTotal === undefined ? {} : { entitiesTotal: s.entitiesTotal }),
  };
}

function checkExpected(root: MetaData, options: Readonly<Record<string, unknown>>, caseDir: string): unknown {
  // `verify` is the config block as a project writes it, through the real config schema.
  const settings = rulesSettingsOf(ConfigSchema.pick({ verify: true }).parse({ verify: options["verify"] }));
  const imported = options["imported"] ?? [];
  if (!(Array.isArray(imported) && imported.every((p): p is string => typeof p === "string"))) {
    throw new Error("'imported' in options.json must be an array of strings");
  }
  const resultFiles = options["results"];
  if (resultFiles !== undefined && !(Array.isArray(resultFiles) && resultFiles.every((r): r is string => typeof r === "string"))) {
    throw new Error("'results' in options.json must be an array of strings");
  }
  const testResults = resultFiles === undefined ? undefined : readJUnitResults(resultFiles, caseDir);
  const scan = scanRequirements(root, {
    requireImplementers: options["requireImplementers"] === true,
    ...scanOptionsOf(settings),
    imported: (fqn) => imported.includes(packageOfResolutionKey(fqn)),
    requireVerified: options["requireVerified"] === true || settings.requirementsVerified === "required",
    ...(testResults !== undefined ? { testResults } : {}),
  });
  const summary = summariseRequirements(root, scan);
  return {
    // Emission order — the order the reference evaluates its checks in — so the file
    // reads top to bottom against its input. Runners compare it as a multiset.
    diagnostics: checkRequirements(root, scan).map(diagnosticRecord),
    summary: summary === undefined ? null : summaryRecord(summary),
  };
}

// ---------------------------------------------------------------------------
// identity — fixtures/requirement-test-identity-conformance
// ---------------------------------------------------------------------------

/**
 * The corpus's closed list of filters, by the name a case's `options.json` gives.
 *
 * A second copy of the table in the corpus's TypeScript runner
 * (`codegen-ts/test/requirement-test-identity-conformance.test.ts`), on purpose: every
 * port's runner holds its own, and the runner is what fails when this one disagrees
 * with it. The corpus README is the definition of both.
 *
 * A Map, not an object literal: looking `constructor` up in a literal finds
 * `Object.prototype`'s, so a misnamed filter would be written as a predicate that keeps
 * everything instead of being refused.
 */
const IDENTITY_FILTERS: ReadonlyMap<string, (r: RequirementView) => boolean> = new Map<
  string,
  (r: RequirementView) => boolean
>([
  ["all", () => true],
  ["architectural", (r) => r.subType === REQUIREMENT_SUBTYPE_ARCHITECTURAL],
  ["live", (r) => r.status === REQUIREMENT_STATUS_LIVE],
  ["level-5", (r) => r.level === REQUIREMENT_LEVEL_MEMBER],
  ["unlevelled", (r) => r.level === undefined],
  ["package-acme-shop", (r) => r.package === "acme::shop"],
  ["path-under-Shop", (r) => r.path === "Shop" || r.path.startsWith("Shop.")],
  ["claims-entity", (r) => r.implementedByTypes.includes(`${TYPE_OBJECT}.${OBJECT_SUBTYPE_ENTITY}`)],
]);

/** Key order is fixed so a rewrite produces no diff. `skip` is written as `null`, not
 *  left out, on a test that runs: that it is not skipped is a statement, not an absence. */
function identityRecord(t: RequirementTestIdentity): Record<string, string | null> {
  return {
    id: t.id,
    package: t.package,
    path: t.path,
    unit: t.unit,
    witnessKey: t.witnessKey,
    // `status` is required by the loader, so a case that loaded strict has one.
    status: t.status ?? null,
    skip: t.skip,
    digest: t.digest,
  };
}

function identityExpected(root: MetaData, options: Readonly<Record<string, unknown>>): unknown {
  const grain = options["grain"];
  if (grain !== undefined && typeof grain !== "string") {
    throw new Error("'grain' in options.json must be a string");
  }
  const filterName = options["filter"];
  if (filterName !== undefined && typeof filterName !== "string") {
    throw new Error("'filter' in options.json must be a string");
  }
  const filter = filterName === undefined ? undefined : IDENTITY_FILTERS.get(filterName);
  if (filterName !== undefined && filter === undefined) {
    throw new Error(
      `unknown filter '${filterName}' in options.json (the corpus names: ` +
      `${[...IDENTITY_FILTERS.keys()].join(", ")})`,
    );
  }
  // Each option is passed only when the case sets it, so a case without one is written
  // from the reference's own default. A grain the reference does not know is refused
  // by the reference, which refuses the case.
  const tests = requirementTestIdentities(root, {
    ...(grain === undefined ? {} : { grain: grain as RequirementTestGrain }),
    ...(filter === undefined ? {} : { filter }),
  });
  return {
    // Sorted by id, which is how the reference returns them and how runners compare.
    tests: tests.map(identityRecord),
    collisions: witnessKeyCollisions(tests),
  };
}

// ---------------------------------------------------------------------------
// rules — fixtures/rules-check-conformance (ADR-0066)
// ---------------------------------------------------------------------------

/** A case's `options.json` holds the `rules` and `verify` config blocks as a project writes
 *  them, validated by the real config schema so a misspelt key is refused, not ignored. */
function rulesExpected(root: MetaData, options: Readonly<Record<string, unknown>>): unknown {
  const blocks = ConfigSchema.pick({ rules: true, verify: true }).parse(options);
  const { diagnostics, summary } = checkRules(root, rulesSettingsOf(blocks));
  const summaryRecord = (s: RulesSummary): Record<string, number> => ({
    operations: s.operations,
    lifecycles: s.lifecycles,
    transitions: s.transitions,
  });
  return {
    diagnostics: diagnostics.map(diagnosticRecord),
    summary: summary === undefined ? null : summaryRecord(summary),
  };
}

// ---------------------------------------------------------------------------
// renames — fixtures/renamed-from-check-conformance (ADR-0076)
// ---------------------------------------------------------------------------

/** A case's `options.json` holds the `rules` and `api` config blocks as a project writes them. */
function renamesExpected(root: MetaData, options: Readonly<Record<string, unknown>>): unknown {
  const { providers: _providers, ...blocks } = options;
  const config = ConfigSchema.pick({ rules: true, api: true }).strict().parse(blocks);
  (root as MetaRoot).apiGuard = apiGuardFromConfig(config);
  return { diagnostics: checkRenames(root, rulesSettingsOf(config)).map(diagnosticRecord) };
}

const CORPORA: Readonly<Record<string, Corpus>> = {
  check: {
    dir: "fixtures/requirement-check-conformance",
    optionKeys: ["imported", "libraries", "providers", "results", "requireImplementers", "requireVerified", "verify"],
    expected: checkExpected,
  },
  identity: {
    dir: "fixtures/requirement-test-identity-conformance",
    optionKeys: ["grain", "filter"],
    expected: identityExpected,
  },
  rules: {
    dir: "fixtures/rules-check-conformance",
    optionKeys: ["rules", "verify"],
    expected: rulesExpected,
  },
  renames: {
    dir: "fixtures/renamed-from-check-conformance",
    optionKeys: ["api", "providers", "rules"],
    expected: renamesExpected,
  },
};

// ---------------------------------------------------------------------------
// The part every corpus shares: find the cases, load each one, write the file.
// ---------------------------------------------------------------------------

function readOptions(caseDir: string, corpus: Corpus): Record<string, unknown> {
  const file = join(caseDir, "options.json");
  if (!existsSync(file)) return {};
  const options = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  const unknown = Object.keys(options).filter((k) => !corpus.optionKeys.includes(k));
  if (unknown.length > 0) throw new Error(`unknown option(s) ${unknown.join(", ")} in options.json`);
  return options;
}

function librariesOf(options: Readonly<Record<string, unknown>>): string[] {
  const libraries = options["libraries"];
  if (libraries === undefined) return [];
  if (!Array.isArray(libraries) || !libraries.every((l): l is string => typeof l === "string")) {
    throw new Error("'libraries' in options.json must be an array of strings");
  }
  return libraries;
}

function providersOf(options: Readonly<Record<string, unknown>>): MetaDataTypeProvider[] {
  const names = options["providers"];
  if (names === undefined) return [];
  if (!Array.isArray(names) || !names.every((n): n is string => typeof n === "string")) {
    throw new Error("'providers' in options.json must be an array of strings");
  }
  return names.map((n) => {
    const p = NAMED_PROVIDERS.get(n);
    if (p === undefined) throw new Error(`unknown provider '${n}' in options.json`);
    return p;
  });
}

async function main(): Promise<number> {
  const name = process.argv[2];
  const corpus = name === undefined ? undefined : CORPORA[name];
  if (corpus === undefined) {
    console.error(
      `usage: bun scripts/write-requirement-corpus-expected.ts <corpus>\n` +
      `  corpora: ${Object.keys(CORPORA).join(", ")}\n`,
    );
    return 2;
  }

  const corpusDir = join(REPO_ROOT, corpus.dir);
  const cases = readdirSync(corpusDir).filter((n) => statSync(join(corpusDir, n)).isDirectory()).sort();
  let written = 0;
  let unchanged = 0;
  let refused = 0;

  for (const caseName of cases) {
    const caseDir = join(corpusDir, caseName);
    let content: string;
    try {
      const options = readOptions(caseDir, corpus);
      const libraries = librariesOf(options);
      const providers = providersOf(options);
      const { root, errors } = await MetaDataLoader.fromDirectory(join(caseDir, "input"), {
        strict: true,
        ...(libraries.length > 0 ? { libraries } : {}),
        ...(providers.length > 0 ? { registry: composeRegistry([...coreProviders, ...providers]) } : {}),
      });
      if (errors.length > 0) throw new Error(`does not load strict:\n${errors.map((e) => `    ${String(e)}`).join("\n")}`);
      content = JSON.stringify(corpus.expected(root, options, caseDir), null, 2) + "\n";
    } catch (err) {
      console.error(`  REFUSED  ${caseName}: ${err instanceof Error ? err.message : String(err)}`);
      refused++;
      continue;
    }
    const target = join(caseDir, "expected.json");
    if (existsSync(target) && readFileSync(target, "utf8") === content) {
      unchanged++;
      continue;
    }
    writeFileSync(target, content);
    console.log(`  wrote    ${caseName}/expected.json`);
    written++;
  }

  console.log(
    `${corpus.dir}: ${cases.length} case(s) — ${written} written, ${unchanged} unchanged, ${refused} refused.` +
    (written > 0 ? `\nReview every written file by hand before committing it.` : ``),
  );
  return refused > 0 ? 1 : 0;
}

process.exit(await main());

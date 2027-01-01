// `meta verify` — the build-time drift gate (FR-004 Plan #3, T6).
//
// Loads metadata + a filesystem provider; for each template.* node resolves its
// @textRef text, derives its @payloadRef view-object field tree, and runs the
// render engine's `verify` (template variable ↔ payload field drift). Exits
// non-zero on any drift error so CI fails loud — the "a renamed field can't
// silently break a prompt" guarantee, enforced at the last fixed point before
// the text ships. Required-slot misses are warnings (don't fail the build).

import { ENUM_LENGTH_HINT, isEnumLengthRefusal } from "../lib/enum-length-refusal.js";
import { existsSync } from "node:fs";
import { join, relative, resolve as resolvePath } from "node:path";
import { relPosix } from "../lib/rel-posix.js";
import { parseVerifyArgs, type MigrateFlags, type VerifyFlags } from "../lib/args.js";
import { log } from "../lib/log.js";
import { requirementLedgerRows, type RequirementLedgerRow } from "../lib/requirement-ledger.js";
import { warnUnenforcedFkTargets } from "../lib/fk-target-warning.js";
import { requirementCountsOf, requirementDiagnosticRow, requirementPayload, type RequirementCounts, type RequirementDiagnosticRow } from "../lib/requirement-payload.js";
import { emitStructured, type OutputFormat } from "../lib/format.js";
import {
  antiPatternRows, missingBaseUrlRows, removedPropRows, ranSection, skippedSection, warnCapped,
  type AdvisoryDiagnosticRow, type AdvisoryFindingRow, type AdvisorySection,
  libraryPrefixRows,
  unindexedFkRows,
  unindexedQueryFieldRows,
  unindexedSymmetricM2mRows,
  warnAdvisory,
  referentialActionConflictRows,
  unenforcedLifecycleRows,
  routesUnguardedRows,
  hiddenFieldWritableRows,
  screenPlaceRows,
  tenancyRows,
  starViewRows,
  advisoryHelpLines,
  RULE_ENUM_LITERAL,
  RULE_TABLE_NAME,
  RULE_UNCONSUMED_GENERATOR,
} from "../lib/advisory.js";
import { scanForUnprovenancedLibraryPrefix } from "../lib/library-prefix-advisory.js";
import {
  scanIndexAdvisories,
  summarizeUnindexedFks,
  summarizeUnindexedQueryFieldsText,
  type UnindexedFkFinding,
  type UnindexedQueryFieldFinding,
  type UnindexedSymmetricM2mFinding,
} from "../lib/fk-index-advisory.js";
import { scanForReferentialActionConflicts, type ReferentialActionConflictFinding } from "../lib/referential-action-advisory.js";
import { scanForUnenforcedLifecycles, type GeneratorEntry, type UnenforcedLifecycleFinding } from "../lib/unenforced-lifecycle-advisory.js";
import { scanForStarViews, type ViewStarFinding } from "../lib/view-star-advisory.js";
import { scanForUnguardedRoutes, type UnguardedRoutesFinding } from "../lib/routes-unguarded-advisory.js";
import { scanForTenancy, type TenancyFinding } from "../lib/tenancy-advisory.js";
import { scanForWritableHiddenFields, type WritableHiddenFieldFinding } from "../lib/hidden-field-writable-advisory.js";
import {
  scanForUnboundWrittenPlaces,
  scanForUnreachablePlaces,
  type ScreenPlaceAdvisoryFinding,
} from "../lib/screens-advisory.js";
import { warnIfAgentContextMissesRequirements, warnIfAgentContextStale } from "../lib/agent-context-staleness.js";
import { warnIfManifestIgnored } from "../lib/manifest-ignored-check.js";
import { scanSourceForAntiPatterns } from "../lib/anti-patterns.js";
import { scanForMissingBaseUrl, type BaseUrlFinding } from "../lib/base-url-advisory.js";
import { enumLiteralFields } from "../lib/enum-literal-advisory.js";
import { declaredTables } from "../lib/table-name-advisory.js";
import { lintCopiedFields } from "../lib/copied-field-lint.js";
import { scanShipScripts } from "../lib/ship-script-advisory.js";
import { scanForRemovedProps, type RemovedPropFinding } from "../lib/removed-prop-advisory.js";
import { replayRemedy } from "../lib/replay-remedy.js";
import { FileProvider, templateReferenceLine } from "../lib/file-provider.js";
import { derivePayloadFieldTree } from "../lib/payload-field-tree.js";
import { responseFindings } from "../lib/response-verify.js";
import { loadMemoryOptionsFrom, loadMetaobjectsConfig, RemovedNamingConfigError, resolveGenCollection, resolveGenConfigDir } from "../lib/load-metaobjects-config.js";
import { collectionLoadOptions } from "../lib/collection-load-options.js";
import { schemaBuildOptions, type SchemaBuildOptions } from "../lib/schema-build-options.js";
import { computeCodegenDrift, generatorsReproduce } from "../lib/codegen-drift.js";
import { computeGenInputs, decideVerifyNoDrift, isCi, withModel } from "../lib/gen-fingerprint.js";
import { declaredGeneratorNames, isModelRefusal, modelHashTree, partitionGeneratorsOff, walkRequirements } from "@metaobjectsdev/codegen-ts";
import { composeCatalog, packagedWiring } from "../lib/catalog.js";
import {
  scanRetypedGeneratedNames, scanUnconsumedCategories, stockCopyFindings, type CleanupFinding, type UnconsumedScan,
} from "../lib/cleanup-advisory.js";
import {
  ADVISORY_BASELINE_FILE, applyDeclines, parseAdvisoryIgnore, readAdvisoryBaseline, rowsBeyondBaseline, writeAdvisoryBaseline,
} from "../lib/advisory-baseline.js";
import { stockCopyNames } from "./eject.js";
import { requirementTestsAdvice } from "../lib/requirement-tests-advice.js";
import { hasLegacyDocsBlock, legacyDocsConfigMessage, REMOVED_VERIFY_DOCS } from "../lib/docs-removed.js";
import { buildAgentSchemaInput } from "../lib/agent-schema.js";
import { sourceRootsOf } from "./gen.js";
import { schemaAdvisoryLines } from "../lib/schema-advisories.js";
import {
  checkRequirements,
  formatRequirementSummary,
  summariseRequirements,
  scanRequirements,
  type Diagnostic,
} from "../lib/requirement-check.js";
import {
  detectUntouchedRequirementStubs,
  readJUnitResults,
  RequirementResultsError,
  type TestOutcome,
} from "../lib/requirement-results.js";
import { lintRequirements } from "../lib/requirement-lint.js";
import { checkRenames } from "../lib/renames-check.js";
import { checkRules, type RulesSummary } from "../lib/rules-check.js";
import { checkModelRules, type ModelRulesSummary } from "../lib/model-rules-check.js";
import { lintOverlays } from "../lib/overlay-lint.js";
import { lintNodeNames } from "../lib/name-lint.js";
import { lintDeprecatedReferences } from "../lib/deprecation-lint.js";
import { lintDuplicateFields, lintReferenceFields } from "../lib/field-lint.js";
import { FileSource } from "@metaobjectsdev/metadata/core";
import { describeExprCanonPath, shadowSession, type ShadowSession } from "../lib/shadow.js";
import { withCommittedOrigins } from "../lib/committed-origins.js";
import { resolveD1Config, resolveMigrateConfig, type ResolvedMigrateConfig } from "../lib/config.js";
import {
  buildWranglerExecuteArgs,
  defaultWranglerRunner,
  isWranglerLocalD1StatePath,
  type WranglerRunner,
} from "../lib/wrangler.js";
import type { MetaobjectsGenConfig } from "@metaobjectsdev/codegen-ts";
import { buildProjectionViews } from "@metaobjectsdev/codegen-ts";
import { buildKyselyFromUrl, inferDialect, type Dialect } from "../lib/kysely.js";
import { warnWidenedExtenders } from "../lib/widened-extenders.js";
import { tokensToAllowOptions, describeChange } from "../lib/allow.js";
import {
  computeDrift,
  computeDriftFromActual,
  isModelRenameError,
  type RenamedFromUse,
  collectUnmanagedNames,
  excludeFromSnapshot,
  scopedDiffInputs,
  scopeExpectedSchema,
  buildExpectedSchemaWithProvenance,
  type GovernedScope,
  applyPending,
  type ApplyPendingResult,
  openReplayEngine,
  type ReplayEngine,
  verifyReplay,
  introspect,
  checkDeclaredFunctions,
  checkRoleDrift,
  roleDriftEstate,
  DECLARED_FUNCTION_CHECK_LIMITS,
  diff,
  withoutViewRecreates,
  readSnapshot,
  snapshotPath,
  type SchemaSnapshot,
  introspectD1,
  parseD1Rows,
  type RowsQuery,
  findWranglerConfig,
  parseWranglerConfig,
  resolveD1Binding,
  type Change,
  type D1Binding,
  type D1Runner,
  type DriftResult,
  type ExprCanonProbe,
  postgresViewReplaceProbe,
  postgresExprCanonProbe,
  type ShadowSchemaSource,
  withoutFlywayHistory,
  isDuplicateSqlNameError,
  isFkTargetNotUniqueError,
  isInvalidCheckNameError,
  isUnknownSchemaConventionsError,
} from "@metaobjectsdev/migrate-ts";
import {
  DEFAULT_METAOBJECTS_DIR,
  SettingsError,
  loadConfig,
  loadMemory,
  loadSettings,
  resolveCollection,
  type DependencySpec,
  type HandEditsPolicy,
} from "@metaobjectsdev/sdk";
import { checkDependencies, ERR_DEPENDENCY_UPSTREAM_DRIFT, formatCheckLine, readLockOrThrow } from "../lib/dependency-sync.js";
import { exclusionNotes, importedOption, migrateScopeMismatch } from "../lib/migrate-scope.js";
import {
  TYPE_TEMPLATE,
  TEMPLATE_SUBTYPE_PROMPT,
  TEMPLATE_SUBTYPE_OUTPUT,
  TEMPLATE_ATTR_PAYLOAD_REF,
  refTarget,
  TEMPLATE_ATTR_TEXT_REF,
  TEMPLATE_ATTR_REQUIRED_SLOTS,
  TEMPLATE_ATTR_REQUIRED_TAGS,
  TEMPLATE_ATTR_KIND,
  TEMPLATE_KIND_EMAIL,
  TEMPLATE_KIND_DEFAULT,
  TEMPLATE_ATTR_SUBJECT_REF,
  TEMPLATE_ATTR_HTML_BODY_REF,
  TEMPLATE_ATTR_TEXT_BODY_REF,
  REQUIREMENT_STATUSES,
  physicalNamingOf,
  WIRE_DECIMALS,
  WIRE_NULL_MEMBERS,
  WIRE_DURATIONS,
  WIRE_KEY_DECIMALS,
  WIRE_KEY_NULL_MEMBERS,
  WIRE_KEY_DURATIONS,
  type WireFormat,
  type MetaData,
  type ModelRuleContext,
  modelRulesOf,
} from "@metaobjectsdev/metadata";
import {
  verify,
  templateEngineOf,
  ERR_REQUIRED_SLOT_UNUSED,
  ERR_PARTIAL_UNRESOLVED,
} from "@metaobjectsdev/render";
import { describeLoadError, reportLoadError } from "../lib/load-error.js";
import { isUnexpectedRuntimeFault, UNEXPECTED_FAULT_NOTICE } from "../lib/unexpected-fault.js";
import { describeError } from "../lib/error-text.js";
import { governedBy } from "../lib/migrate-owner.js";
import { promptsDirOrigin, resolvePromptsDir } from "../lib/prompts-dir.js";
import {
  scanUuidPlaces, uuidPlacesOf, UUID_SAMPLE_LIMIT, uuidValuesReport, type UuidColumnResult, type UuidScanDialect,
} from "../lib/uuid-values-check.js";
import { sql } from "kysely";
import { verifyFixedRows } from "../lib/fixed-rows.js";

// Loader error code (from @metaobjectsdev/metadata's ERROR_CODES) raised by the
// ADR-0023 strict-attr check for an undeclared/typo'd own @attr. Not individually
// exported by the package, so named here to avoid an inline literal at the use site.
const ERR_UNKNOWN_ATTR = "ERR_UNKNOWN_ATTR";

/**
 * A no-flags MigrateFlags, so `resolveMigrateConfig` yields exactly what `meta migrate`
 * would use with nothing passed on the command line — config value, else default. The one
 * migrate flag verify also takes, `--migration-format`, is laid over it per invocation, so
 * the format resolves flag > config > default exactly as it does for `meta migrate`.
 *
 * verify consumes `outDir` (#292), `format` and — for the replay gate ONLY — `dialect`. The #292
 * restriction that reading anything else "would be reaching into migrate's decisions"
 * was written about the DRIFT gate, whose dialect comes from the live `--db` URL. The
 * replay gate has no `--db` at all, and the dialect a committed chain was EMITTED for
 * is a migrate decision by definition, so migrate's own resolution is the only correct
 * source for it. Everything else here exists to satisfy the shared shape.
 */
const EMPTY_MIGRATE_FLAGS = {
  db: undefined, dialect: undefined, format: undefined, outDir: undefined, slug: undefined,
  allow: [], onAmbiguous: undefined, renames: [], dryRun: false, d1Binding: undefined, remote: false,
  apply: false, rollback: undefined, yes: false, fromDb: false, baseline: false,
  applyPending: false, status: false,
} as const satisfies MigrateFlags;

/** Coerce a string-array attr (array, or a single string) into a string[]. */
function attrAsStringArray(attr: unknown): string[] {
  if (Array.isArray(attr)) return attr.filter((s): s is string => typeof s === "string");
  if (typeof attr === "string") return [attr];
  return [];
}

/** An enum member longer than the project's enums.maxLength: a metadata defect, reported by name. */
function refuseEnumLength(err: Error): number {
  log.error(`verify: ${err.message}`);
  log.error(`verify: ${ENUM_LENGTH_HINT}`);
  return 1;
}

export async function verifyCommand(
  args: string[],
  cwd: string,
  /** Injectable wrangler runner (D1 path only) — tests pass a mock; production uses the default. */
  wranglerRunner?: WranglerRunner,
  /**
   * Output format, threaded from the global `--format` flag (4th position, matching
   * `migrateCommand`). It used to be passed to `gen` and `migrate` ONLY, so
   * `meta verify --format json` was accepted, validated, exited 0 — and printed
   * human text. An adopter who guessed the right flag lost silently.
   */
  fmt: OutputFormat = "text",
): Promise<number> {
  const activeWranglerRunner = wranglerRunner ?? defaultWranglerRunner;
  // In a structured format stdout carries exactly ONE document, so every narration
  // line moves to stderr (`say` below) instead of being printed into the payload or
  // dropped. Same split `meta migrate` makes for its out-of-scope note.
  const structured = fmt !== "text";
  const say = (msg: string): void => { if (structured) log.warn(msg); else log.info(msg); };
  let flags: ReturnType<typeof parseVerifyArgs>;
  try {
    flags = parseVerifyArgs(args);
  } catch (err) {
    const msg = describeError(err);
    log.error(msg);
    // A structured caller gets a structured refusal. Exiting 2 with an EMPTY stdout
    // is the same silence this command is being fixed for, one level up.
    emitStructured({ error: msg, hint: "run `meta verify --help` for the accepted flags" }, fmt);
    return 2;
  }
  // ADR-0034 Amendment 9: documentation is checked by `--codegen` with everything else the
  // generator list declares. The old flag still parses, so it can say where it went. It says
  // so once, as plain text on stderr, like every other removed command: a structured copy on
  // stdout printed the same sentence a second time, escaped (`error: "\`meta verify ...`).
  if (flags.docs) {
    log.error(REMOVED_VERIFY_DOCS);
    return 2;
  }
  const migrateFlags: MigrateFlags = {
    ...EMPTY_MIGRATE_FLAGS, format: flags.migrationFormat, shadowDb: flags.shadowDb,
  };

  // ADR-0021 D2 — explicit verify subverbs. Each flag selects one drift mode;
  // any combination runs each and the overall exit code is the MAX (non-zero on
  // any drift). A bare `verify` (no explicit subverb) runs the cross-port default
  // gate set: codegen drift, the template/prompt drift gate and the requirement
  // ledger — plus a one-line note advertising the explicit subverbs. `--db`,
  // `--deps` and `--replay` stay opt-in.
  const runTemplates = flags.templates || !flags.anyExplicit;
  // The schema gate is selected by the presence of --db, or --dialect d1 (#225 —
  // D1 has no URL connection); that check lives inside runSchemaVerify.
  // Selected by `--codegen`, or by a bare run that has a `metaobjects.config.ts` to
  // regenerate from (decided below, once the config has been read). A bare run with no
  // config skips the gate with a note instead of failing it.
  let runCodegen = flags.codegen;
  // Task 15 — same shape as --codegen: selected ONLY by its own flag,
  // never folded into the bare-verify default (it needs the publisher
  // reachable, which CI may not have — see the VerifyFlags doc on `deps`).
  const runDeps = flags.deps;
  if (!flags.anyExplicit) {
    say(
      "meta verify — running --codegen --templates (default). Explicit subverbs: " +
        "--templates (prompt drift), --db/--db-from-env/--dialect d1 (schema drift), " +
        "--codegen (drift of everything `generators` declares, documentation included), --deps (dependency drift), " +
        "--replay/--replay-snapshot (the committed migration chain replays from empty), " +
        "--uuid-values with --db/--db-from-env/--dialect d1 (stored field.uuid values the 1.3 write check refuses).",
    );
  }

  // Where the metadata lives is `resolveCollection`'s decision, not a hardcoded
  // directory. It also carries the per-command `migrate.scope` the schema gate below
  // honours — `verify --db` and `migrate` govern the identical object set — and the
  // top-level `scope` `runCodegenVerify` (a nested function below) threads into
  // `computeCodegenDrift`. Explicitly typed (unlike the `let collection;` pattern
  // elsewhere in this codebase): a nested function body is OUTSIDE the control-flow
  // narrowing TS performs on a same-scope `let x;` reassignment, so a bare
  // `let collection;` type-checked clean until this task added exactly that nested
  // reference — the reader who removes the annotation next reintroduces TS7034.
  /** The exit code for a wrong model or wrong generated code (see `VerifyFlags.detailedExitcode`). */
  const wrongExit = flags.detailedExitcode ? 3 : 1;

  let collection: Awaited<ReturnType<typeof resolveCollection>>;
  try {
    collection = await resolveCollection(cwd);
  } catch (err) {
    const msg = describeError(err);
    log.error(msg);
    emitStructured({ error: msg, hint: "declare metadata `sources` in .metaobjects/config.json, or run `meta init`" }, fmt);
    return 2;
  }

  // The project root is whichever directory `resolveCollection` decided the
  // metadata belongs to (design §4.6.1: "Per-port generator config is then read
  // from that same directory"). The line this draws, applied throughout this
  // command: anything named BY the metadata or by `.metaobjects/config.json`
  // resolves against `projectRoot` — that file's operational block, the migrations
  // `outDir` and `wranglerConfigPath` it carries, the `prompts/` a `@textRef`
  // resolves in. Identical paths for a run from the project root.
  //
  // The two advisory passes — the agent-context staleness nudge and the
  // anti-pattern scan — are rooted here too, matching `meta gen`. Both commands
  // describe them as the same pass, and scanning two different trees for it made
  // that false: a `verify` run from a subdirectory scanned only that subtree and
  // found no agent-context manifest at all, so the nudge silently never fired.
  const projectRoot = collection.configDir;

  // The one thing NOT named by the metadata or its config: `metaobjects.config.ts`
  // is this TypeScript package's own answer to a different question (design §4.6),
  // so it gets its own nearest-ancestor walk and everything IT names follows —
  // `outDir`/`targets` for `--codegen`. (It also carried `verify.testFiles` until
  // 0.24.0 retired the `@verifiedBy` scan; both are gone.) In a
  // Maven- or pip-rooted monorepo the collection is declared at the repo root while
  // the TS config sits in the app; reading the second from the first made
  // `--codegen` report "no config" for a package that has one (#326). Identical to
  // `projectRoot` whenever the two files sit together, which is every `meta init`
  // project.
  const genConfigDir = resolveGenConfigDir(cwd, collection.configDir);

  // Advisory: nudge to refresh the agent context and skills if they predate this CLI.
  warnIfAgentContextStale(projectRoot);
  // Advisory: the committed hash manifest is what makes hand-edit detection work on a
  // machine that did not generate the output. Silent unless it is ignored. Keyed on
  // projectRoot, not cwd, for the same reason its neighbour is — the manifest belongs to
  // whichever directory `resolveCollection` decided the metadata lives in.
  warnIfManifestIgnored(projectRoot);

  // Best-effort load of metaobjects.config.ts. Two consumers:
  //  1) consumer-supplied providers (e.g. a `template.toolcall` subtype) threaded
  //     into loadMemory — verify doesn't REQUIRE codegen config for templates/db;
  //  2) the full config object, which `--codegen` needs to locate outDir/targets.
  // If absent/invalid we fall back to defaults; `--codegen` then reports a clear
  // error (it can't diff without knowing where the committed output lives).
  let forgeConfig: MetaobjectsGenConfig | undefined;
  let configLoadError: unknown;
  try {
    forgeConfig = await loadMetaobjectsConfig(genConfigDir);
  } catch (e) {
    // ADR-0058: the one config problem verify cannot fall back from — the default column
    // rule would report every column of a database built with the old value as drift.
    if (e instanceof RemovedNamingConfigError) {
      log.error(e.message);
      return 2;
    }
    forgeConfig = undefined;
    configLoadError = e;
  }
  // A config that EXISTS but fails to load must be reported as itself in EVERY mode: continuing
  // without its providers turns a config error into a misleading ERR_UNKNOWN_SUBTYPE on the
  // custom vocabulary those providers register.
  if (forgeConfig === undefined && existsSync(join(genConfigDir, "metaobjects.config.ts"))) {
    log.error(
      "meta verify: metaobjects.config.ts exists but failed to load: " +
        (configLoadError instanceof Error ? configLoadError.message : String(configLoadError)),
    );
    return 2;
  }
  // Both of the gen config's contributions to the load, together — see
  // `loadMemoryOptionsFrom`. Threading `providers` and forgetting `libraries` is how
  // a shipped library became unloadable through the CLI (#333).
  const configLoadOptions = loadMemoryOptionsFrom(forgeConfig);

  // The bare run's codegen gate: on whenever there is a config to diff against. An
  // adopter with metadata but no generators (nothing generated, nothing to go stale)
  // keeps a passing bare verify; the note says what was skipped and why.
  if (!flags.anyExplicit) {
    if (forgeConfig !== undefined) runCodegen = true;
    else say("meta verify — codegen gate skipped: no metaobjects.config.ts found, so there is no generated output to diff against");
  }

  // ADR-0023 strict-by-default (#96): verify loads strict unless --lax is passed,
  // so an undeclared/typo'd own @attr fails verify (matching Java's Maven goal).
  let root: Awaited<ReturnType<typeof loadMemory>>;
  try {
    root = await loadMemory(collection.configDir, {
      ...collectionLoadOptions(collection),
      ...configLoadOptions,
      strict: !flags.lax,
    });
  } catch (err) {
    const msg = describeError(err);
    // Everything the loader's envelope carried, not just the message: the stable code a
    // CI job keys on, and the FILE + json path the message itself can never name.
    const report = describeLoadError(err);
    log.error(`failed to load metadata: ${report.text}`);
    if (isUnexpectedRuntimeFault(err)) log.error(UNEXPECTED_FAULT_NOTICE);
    // Strict-load rejection (ADR-0023). Two different failures reach here and they need
    // different advice:
    //
    //   a TYPO'd or genuinely undeclared attr — the three exits below are right;
    //   a RETIRED attr — the loader already knows the exits and attaches them as
    //   ADR-0009 `suggestions[]`, so we print those and say nothing of our own.
    //
    // The distinction is not cosmetic. The middle generic exit — the `attr.properties`
    // bag — is EXEMPT from the strict-attr check by subtype, so it loads. Offer it for a
    // retired attribute and the author gets a green `meta verify` over a value that now
    // reaches nothing: a correct, loud failure converted into a quiet, wrong pass. That is
    // strictly worse than the error it replaced.
    // Off the REPORT, not the raw error a second time: `describeLoadError` has already
    // decided what the envelope carried (and filtered empty entries), so re-reading the
    // throwable would be a second answer to a question already answered above.
    const code = report.code;
    const suggestions = report.suggestions;
    const strictHint =
      "meta verify is strict (ADR-0023): every authored @attr must be declared. " +
      "Fix: register the attr on a metadata provider, OR move arbitrary " +
      "author-supplied properties into an `attr.properties` bag, OR re-run " +
      "with `meta verify --lax` to keep the legacy open-attr load.";
    const isStrictAttr = code === ERR_UNKNOWN_ATTR || msg.includes("Unknown attribute");
    if (suggestions !== undefined && suggestions.length > 0) {
      for (const s of suggestions) log.error(`  ${s}`);
    } else if (isStrictAttr) {
      log.error(strictHint);
    }
    // The same refusal, machine-readable. No gate ran, so there is no verdict to
    // report — only why there is none.
    emitStructured({
      error: `failed to load metadata: ${msg}`,
      // ADR-0009 promises a stable `code`, and the docs name codes a CI job is meant to
      // branch on — but this payload used to carry the message string and nothing else,
      // so there was nothing to branch on. Each field is present only when the loader
      // actually supplied it; absence here means the loader had none, never that it was
      // dropped in transit.
      ...(report.code !== undefined ? { code: report.code } : {}),
      ...(report.files !== undefined ? { files: [...report.files] } : {}),
      ...(report.jsonPath !== undefined ? { jsonPath: report.jsonPath } : {}),
      hint: suggestions !== undefined && suggestions.length > 0
        ? suggestions.join(" ")
        : isStrictAttr ? strictHint : "fix the metadata error above and re-run",
    }, fmt);
    return wrongExit;
  }
  // rc.21 part B (I2): an extender whose view now returns every row of a TPH base.
  warnWidenedExtenders(root, (line) => log.warn(line));

  // The project's schema settings, resolved once for every expected-schema build and drift
  // computation below. A `migrate.conventions` preset this version does not ship is a config
  // error on every verify run, not only one that builds the expected schema (a typo'd preset
  // otherwise passes `meta verify` and changes nothing until `meta migrate`).
  let schema: SchemaBuildOptions;
  try {
    schema = schemaBuildOptions(collection, forgeConfig);
  } catch (err) {
    if (!isUnknownSchemaConventionsError(err)) throw err;
    log.error(`verify: ${err.message}`);
    return 2;
  }

  // The schema gate governs exactly the objects `meta migrate` governs — ONE
  // declaration (`migrate.scope`), not a second key: a drift gate that fails on
  // tables migrate deliberately does not own is incoherent. Undefined ⇒ everything
  // loaded, which is every project that declares no scope.
  const schemaScope = collection.inMigrateScope;

  // `--prompts`, else `templates` in metaobjects.config.ts, else `prompts/` (lib/prompts-dir.ts).
  const { dir: promptsDir, source: promptsDirSource } =
    resolvePromptsDir(projectRoot, genConfigDir, flags.prompts, forgeConfig?.templates);
  const provider = new FileProvider(promptsDir);
  /** What the codegen gate's fresh render produced, by generator: the self-cleanup advisory
   *  groups output into categories from it. Unset when the gate did not render. */
  let codegenRenderedBy: ReadonlyMap<string, string> | undefined;

  // The advisory sections, captured as the gates run so the structured payload
  // can carry them IN FULL. They were previously formatted straight to stderr and
  // existed nowhere else, which is why 96% of a 239-finding report was unreachable
  // by any flag, env var or format.
  let requirementSection: AdvisorySection<RequirementDiagnosticRow> =
    skippedSection("the requirement pass did not run");
  let antiPatternSection: AdvisorySection<AdvisoryFindingRow> =
    skippedSection("the advisory anti-pattern pass did not run");
  // FR-023 §11.1 item 4 (Task 17) — the overlay authoring lint. Its own section
  // (never folded into `requirements`, which is about a different kind of node
  // entirely) so the structured payload names what ran and what didn't the same
  // way every other advisory pass does.
  let overlaySection: AdvisorySection<AdvisoryDiagnosticRow> =
    skippedSection("the overlay lint did not run");
  // The node-name authoring lint — its own section for the same reason: a model
  // carrying a few hundred legacy names must not push another section's findings
  // off the end of a capped run.
  let nameSection: AdvisorySection<AdvisoryDiagnosticRow> =
    skippedSection("the name lint did not run");
  // #305 — the deprecated-reference authoring lint. Its own section, same reason.
  let deprecationSection: AdvisorySection<AdvisoryDiagnosticRow> =
    skippedSection("the deprecated-reference lint did not run");
  let fieldSection: AdvisorySection<AdvisoryDiagnosticRow> =
    skippedSection("the field lint did not run");
  // ADR-0076 — old names no tool here renames.
  let renameSection: AdvisorySection<AdvisoryDiagnosticRow> =
    skippedSection("the renames check did not run");
  // The ledger counts `meta verify` prints on every run. Undefined for a project
  // declaring no requirement.* node at all (opt-in by declaration) — the payload
  // then omits the block rather than reporting zeroes that would read as an empty
  // ledger instead of no ledger.
  let requirementCounts: RequirementCounts | undefined;
  // The "requirements and no tests" advisory, when it applies (see the requirement gate).
  let testsAdvice: string | undefined;
  // One row per requirement: its claim digest, each link as resolved, and the codes
  // reported against its path. Undefined exactly when `requirementCounts` is — same
  // opt-in-by-declaration rule.
  let requirementLedger: RequirementLedgerRow[] | undefined;
  // ADR-0066 — the business-rules gate's findings and what the model declares. Both stay
  // undefined for a model with no operation and no transition, and then the payload, the
  // gate list and the printed output are exactly what they were before the gate existed.
  let rulesSection: AdvisorySection<AdvisoryDiagnosticRow> | undefined;
  let rulesSummary: RulesSummary | undefined;
  // The model-rules gate: the whole-model rules providers register. Both stay undefined when
  // no provider registers a rule, and then nothing about the run changes.
  let modelRulesSection: AdvisorySection<AdvisoryDiagnosticRow> | undefined;
  let modelRulesSummary: ModelRulesSummary | undefined;

  // Whether the schema gate is selected. `runSchemaVerify` makes this decision
  // internally (it is selected by --db or --dialect d1, not by a subverb flag);
  // naming it here lets the structured payload report "ran" from the SAME
  // expression rather than a second guess at it.
  const ranSchemaGate = (flags.db !== undefined || flags.dialect === "d1") && !flags.skipSchema && !flags.uuidValues;

  // Exit-code composition: the overall result is the MAX across every selected
  // subverb so ANY kind of drift fails CI. Each gate only runs when its mode is
  // selected; an unselected gate contributes 0.
  const templateExit = runTemplates ? runTemplateVerify() : 0;
  // Set when the schema gate could not reach or read the database: a failure, but not
  // drift, and the payload must not report it as drift.
  let schemaRunError: string | undefined;
  // The schema gate's findings, for the structured payload: what differs, not only that
  // something does. Left undefined when the gate did not compare anything.
  let schemaDrift: SchemaDriftSection | undefined;
  // Set when the uuid-values scan could not reach or read the database: a failure, not a finding.
  let uuidValuesRunError: string | undefined;
  let requirementRunError: string | undefined;
  const schemaExit = await runSchemaVerify();
  const codegenExit = runCodegen ? await runCodegenVerify() : 0;
  const depsExit = runDeps ? await runDepsVerify() : 0;
  // The pre-upgrade uuid scan: what it found, for the structured payload.
  let uuidValueResults: UuidColumnResult[] | undefined;
  const uuidValuesExit = flags.uuidValues ? await runUuidValuesVerify() : 0;
  // Requirements have no subverb: `requirement.*` nodes are metadata, so they
  // are checked on every `meta verify`. Opt-in by DECLARATION — a model with no
  // requirement nodes is not in drift (it gets at most the absent-ledger advisory).
  const requirementExit = runRequirementVerify();
  // Business rules (ADR-0066): operations and lifecycles are metadata too, so this gate
  // also runs on every `meta verify`, and is also opt-in by declaration.
  const rulesExit = runRulesVerify();
  // Whole-model rules a provider registered: run once over the loaded model, on every run.
  const modelRulesExit = await runModelRulesVerify();
  // #313 — BOTH replay flags select this gate. `--replay-snapshot` implies
  // `--replay`'s work, so a broken chain must fail under it even when `--replay`
  // was not passed; naming only `flags.replay` here is how `--replay-snapshot`
  // would parse cleanly and do nothing at all.
  const replayExit = flags.replay || flags.replaySnapshot ? await runReplayVerify() : 0;

  // FR-023 §11.1 item 4 (Task 17) — the overlay authoring lint. Runs on every
  // `meta verify`, not gated on any subverb (an unflagged cross-file
  // redeclaration is a risk regardless of which drift gates were selected).
  // Warnings ONLY — never changes the exit code.
  await runOverlayLintAdvisory();

  // Whitespace in a node's `name` — loads clean on every port, almost never meant.
  // Runs on every `meta verify`; warnings ONLY, never changes the exit code.
  runNameLintAdvisory();

  // What a rename in the model leaves for a person to do (ADR-0076): an old name no tool here
  // renames. Runs on every `meta verify`; warnings ONLY, never changes the exit code.
  runRenamesAdvisory();

  // #305 — a node that depends (extends/@objectRef/@references/origin
  // @from/@of/@via) on a `deprecated` node. Runs on every `meta verify`;
  // warnings ONLY, never changes the exit code.
  runDeprecationLintAdvisory();

  // A reference identity over a field the object lacks, and a field name declared
  // twice in one children list — both load clean on every port. Runs on every
  // `meta verify`; warnings ONLY, never changes the exit code.
  await runFieldLintAdvisory();

  // Advisory verify-as-teacher pass: surface hand-rolled work the metadata could
  // model. Warnings ONLY — never changes the exit code (bias to under-flagging).
  // Suppressed with --no-antipatterns or META_NO_ANTIPATTERNS=1 for the rare
  // noisy project (both opt-outs work on `meta verify` and `meta gen`).
  await runAntiPatternAdvisory();

  const exitCode = Math.max(
    templateExit,
    schemaExit,
    codegenExit,
    depsExit,
    requirementExit,
    rulesExit,
    modelRulesExit,
    replayExit,
    uuidValuesExit,
  );

  const gates: VerifyGateRow[] = [
    { gate: "templates", ran: runTemplates, ok: templateExit === 0 },
    // The schema gate decides internally whether it is selected (--db, or
    // --dialect d1), so "ran" is read off the same signals rather than
    // restated: a payload that claims a gate ran when it did not is the
    // failure mode this whole change exists to remove.
    { gate: "schema", ran: ranSchemaGate, ok: schemaExit === 0 },
    { gate: "codegen", ran: runCodegen, ok: codegenExit === 0 },
    { gate: "deps", ran: runDeps, ok: depsExit === 0 },
    { gate: "requirements", ran: true, ok: requirementExit === 0 },
    // Listed only when the model declares an operation or a transition: a row for a gate
    // with nothing to check would change every existing project's payload.
    ...(rulesSummary !== undefined ? [{ gate: "rules", ran: true, ok: rulesExit === 0 }] : []),
    // Listed only when a provider registers a model rule, for the same reason.
    ...(modelRulesSummary !== undefined ? [{ gate: "model-rules", ran: true, ok: modelRulesExit === 0 }] : []),
    { gate: "replay", ran: flags.replay || flags.replaySnapshot, ok: replayExit === 0 },
    // Listed only when selected, like `rules`: a row for an opt-in pre-upgrade scan would
    // change every existing project's payload.
    ...(flags.uuidValues ? [{ gate: "uuid-values", ran: true, ok: uuidValuesExit === 0 }] : []),
  ];

  // Naming a gate runs ONLY the gates named (ADR-0021 D2), so `verify --codegen --db <url>`
  // exits 0 without ever looking at the prompt templates. A green partial run must not read
  // as a full one: say which gates did not run and how to select each. The BARE run says so
  // too, at the END where the verdict is read: its opening note scrolls past, and on a model
  // with no templates the only other line was "nothing to check" over a green exit — easy to
  // wire into CI believing it guards everything. Never changes the exit code.
  const note = notRunNote(gates, { bare: !flags.anyExplicit, uuidValues: flags.uuidValues });
  if (note !== undefined) say(note);

  if (structured) {
    emitStructured(
      buildVerifyPayload({
        gates,
        exitCode,
        requirements: requirementSection,
        requirementCounts,
        requirementLedger,
        ...(testsAdvice !== undefined ? { requirementTestsAdvice: testsAdvice } : {}),
        antiPatterns: antiPatternSection,
        overlays: overlaySection,
        names: nameSection,
        deprecations: deprecationSection,
        fields: fieldSection,
        renames: renameSection,
        ...(rulesSection !== undefined ? { rules: rulesSection } : {}),
        ...(rulesSummary !== undefined ? { rulesCounts: rulesSummary } : {}),
        ...(modelRulesSection !== undefined ? { modelRules: modelRulesSection } : {}),
        ...(modelRulesSummary !== undefined ? { modelRulesCounts: modelRulesSummary } : {}),
        ...(schemaDrift !== undefined ? { schemaDrift } : {}),
        ...(uuidValueResults !== undefined ? { uuidValues: uuidValueResults } : {}),
        errors: [
          ...(schemaRunError !== undefined ? [{ gate: "schema", error: schemaRunError }] : []),
          ...(uuidValuesRunError !== undefined ? [{ gate: "uuid-values", error: uuidValuesRunError }] : []),
          ...(requirementRunError !== undefined ? [{ gate: "requirements", error: requirementRunError }] : []),
        ],
      }),
      fmt,
    );
  }

  return exitCode;

  // -- replay (#313) ---------------------------------------------------------
  /**
   * Replay the committed migration chain into an EMPTY throwaway database and assert
   * it applies. `--replay-snapshot` additionally asserts the result equals the
   * committed snapshot.
   *
   * This exists because `meta migrate` could write a chain that cannot be replayed —
   * a bare `DROP TABLE "x"` for an object no migration ever created — and nothing
   * noticed until someone tried to provision a fresh database, which for the reporter
   * was three months later. The two tiers are separate because a project adopted via
   * `migrate baseline --from-db` passes the first trivially and CANNOT pass the second
   * by construction: its snapshot is the whole introspected database and its chain is
   * empty.
   *
   * Exit codes follow verify's convention: a chain that fails to apply, or a snapshot
   * mismatch, is drift → 1; an engine that will not start is operational → 2.
   */
  async function runReplayVerify(): Promise<number> {
    // Resolve the migrations directory and the chain's dialect through MIGRATE's own
    // precedence, never a second derivation — verify must not look somewhere migrate
    // does not write, nor assume a dialect the chain was not emitted for.
    const migrateConfig = await resolveMigrateConfig(migrateFlags, projectRoot);

    if (migrateConfig.format === "flyway") {
      log.error(
        `meta verify --replay is not supported with --migration-format flyway — run 'flyway migrate' against a scratch database to replay`,
      );
      return 2;
    }

    // --dialect wins; else migrate's resolved dialect; else the project's DECLARED
    // dialect from metaobjects.config.ts; else refuse. There is no --db to infer
    // from, so guessing would replay a postgres chain through sqlite.
    //
    // The last fallback was missing, and its absence made one fact need two
    // spellings: a TypeScript project declares `dialect: "postgres"` in
    // metaobjects.config.ts, `meta gen`, `meta verify --codegen` and `meta migrate`
    // all honour it, and `--replay` alone refused and demanded `migrate.dialect` in
    // .metaobjects/config.json — the spelling a TypeScript project is least likely
    // to have. migrate's own resolution still WINS where it has an answer, because
    // it is the more specific statement about the chain being replayed.
    if (flags.dialect === undefined && migrateConfig.dialect === undefined && forgeConfig?.dialect === "mysql") {
      log.error(
        "meta verify --replay: MetaObjects does not own a MySQL schema, so there is no migration chain to replay.",
      );
      return 2;
    }
    const configuredDialect = forgeConfig?.dialect === "mysql" ? undefined : forgeConfig?.dialect;
    const dialect: Dialect | undefined =
      flags.dialect ?? migrateConfig.dialect ?? configuredDialect;
    if (dialect === undefined) {
      log.error(
        `meta verify --replay: no dialect — pass --dialect <postgres|sqlite>, ` +
          `set 'dialect' in metaobjects.config.ts, or set migrate.dialect in .metaobjects/config.json`,
      );
      return 2;
    }
    if (dialect === "d1") {
      log.error(
        `meta verify --replay is not supported for dialect 'd1' — use 'wrangler d1 migrations apply' against a scratch database to replay committed migrations`,
      );
      return 2;
    }

    const dir = resolvePath(projectRoot, migrateConfig.outDir);

    let engine: ReplayEngine;
    try {
      engine = await openReplayEngine(dialect);
    } catch (err) {
      // A missing optional driver lands here, and its message already carries the
      // install hint. Operational, not drift.
      log.error(`meta verify --replay: ${describeError(err)}`);
      return 2;
    }

    try {
      let applied: ApplyPendingResult;
      try {
        applied = await applyPending(engine.db, dir, { dryRun: false, dialect });
      } catch (err) {
        log.error(`meta verify --replay: ${describeError(err)}`);
        for (const line of replayRemedy(err)) log.error(`meta verify --replay: ${line}`);
        return 1;
      }

      // Not a silent pass. `discoverMigrations` returns [] for a missing directory, so
      // a run over an empty chain would otherwise "succeed" having proved nothing —
      // and a gate that is quiet when it checked nothing cannot be told from one that
      // passed. Every migration is pending against a fresh engine, so an empty
      // `pending` means the directory held none.
      //
      // This return is for TIER 1 ONLY: an empty chain trivially "applies" (there is
      // nothing that could fail), so tier 1 is done. Tier 2 is NOT done — its job is
      // "does the replay reproduce the committed snapshot?", and a wrong
      // `migrate.outDir` or a project adopted via `migrate baseline --from-db` (whose
      // own chain is empty by construction) both look identical to this point. Return
      // ONLY when `--replay-snapshot` was not requested; otherwise fall through so an
      // empty replay is still compared against a snapshot that may record dozens of
      // tables, rather than reporting success having compared nothing.
      if (applied.pending.length === 0) {
        say(`meta verify --replay: no committed migrations — nothing to replay`);
        if (!flags.replaySnapshot) return 0;
      } else {
        say(
          `meta verify --replay — the committed chain applies to an empty ${dialect} database ` +
            `(${applied.applied.length} migration(s)).`,
        );
      }

      if (!flags.replaySnapshot) return 0;
      return await runReplaySnapshotTier(engine, dialect, dir);
    } finally {
      await engine.dispose();
    }
  }

  /**
   * The second tier: the replayed schema must EQUAL the committed snapshot.
   *
   * This is the 2026-05-31 §8 integrity aid, finally wired — `verifyReplay` has been
   * built and exported with no CLI caller since then. What it catches that tier 1
   * cannot is hand-edited structural DDL: a committed up.sql someone changed so the
   * chain still applies but no longer produces the schema the snapshot records.
   *
   * It does NOT support a project adopted via `migrate baseline --from-db`, and does
   * not try to detect one. The only candidate signal (`BASELINE_NAME`/`recordBaseline`)
   * has no production caller and would live in the TARGET database's ledger, while
   * this runs against a fresh engine with no ledger at all. So the failure message
   * names baseline adoption as the first thing to rule out.
   */
  async function runReplaySnapshotTier(
    engine: ReplayEngine,
    dialect: Extract<Dialect, "postgres" | "sqlite">,
    dir: string,
  ): Promise<number> {
    // Fails OPEN on a missing snapshot: a project that has never generated one
    // offline is not in an error state, and an unreadable/unparseable file is
    // migrate's error to raise with its own message, not a drift verdict. It still
    // SAYS so — silence here would be indistinguishable from a pass.
    let snapshot: SchemaSnapshot | null;
    try {
      snapshot = await readSnapshot(snapshotPath(dir, dialect));
    } catch {
      say(`meta verify --replay-snapshot: the committed snapshot could not be read — nothing to compare`);
      return 0;
    }
    if (snapshot === null) {
      say(`meta verify --replay-snapshot: no committed snapshot — nothing to compare`);
      return 0;
    }

    // A scoped project carries the OTHER owner's tables into its snapshot on purpose
    // and its chain never creates them, so they must leave the comparison. The
    // committed snapshot alone cannot be scoped — `scopeExpectedSchema` decides on a
    // qualified-name → metadata-FQN provenance map the snapshot does not carry — so
    // the expected side is rebuilt from metadata purely to derive that decision.
    //
    // Only for a project that actually declares `migrate.scope`. An unscoped project
    // passes no `governed` and gets the comparison exactly as it was.
    let governed: GovernedScope | undefined;
    if (schemaScope !== undefined) {
      try {
        const built = buildExpectedSchemaWithProvenance(root, {
          ...schema,
          dialect,
          views: buildProjectionViews(root, { dialect }),
        });
        governed = scopeExpectedSchema(built, schemaScope, { prior: snapshot, ...importedOption(collection) });
      } catch (err) {
        if (isEnumLengthRefusal(err)) return refuseEnumLength(err);
        if (isDuplicateSqlNameError(err)) { log.error(`verify: ${err.message}`); return 1; }
        if (isInvalidCheckNameError(err)) { log.error(`verify: ${err.message}`); return 1; }
        if (isFkTargetNotUniqueError(err)) return refuseFkTarget(err);
        throw err;
      }
    }

    // `verifyReplay` calls `applyPending` itself. That is NOT a second replay: the
    // first one recorded every migration in this engine's ledger, so the call finds
    // nothing pending and returns immediately.
    const result = await verifyReplay({
      db: engine.db,
      dialect,
      migrationsDir: dir,
      snapshot,
      ...(governed !== undefined ? { governed } : {}),
    });
    if (result.ok) {
      say(`meta verify --replay-snapshot — the replayed chain reproduces the committed snapshot.`);
      return 0;
    }

    log.error(
      `meta verify --replay-snapshot: the replayed chain does not reproduce the committed snapshot. ` +
        `If this project was adopted with 'migrate baseline --from-db', its chain does not build the ` +
        `schema and this tier does not apply — use --replay instead.`,
    );
    for (const line of summarizeDrift([...result.drift, ...result.unmanaged])) log.error(`  ${line}`);
    return 1;
  }

  // -- requirements (#290) ---------------------------------------------------
  function runRequirementVerify(): number {
    let testResults: Map<string, TestOutcome> | undefined;
    if (flags.requirementResults.length > 0) {
      try {
        testResults = readJUnitResults(flags.requirementResults, cwd);
      } catch (err) {
        const msg = err instanceof RequirementResultsError ? err.message : describeError(err);
        requirementRunError = msg;
        log.error(`meta verify — requirements: ${msg}`);
        return 1;
      }
    }

    const requireVerified =
      flags.requireVerified ||
      process.env.META_REQUIRE_VERIFIED === "1" ||
      collection.rulesSettings.requirementsVerified === "required";

    // Detect untouched generated requirement-test stubs from the hash manifest
    // (`.metaobjects/.gen-state/.hashes/`). Never fails on a missing manifest.
    const untouchedStubs = detectUntouchedRequirementStubs(projectRoot);
    if (genConfigDir !== projectRoot) {
      for (const q of detectUntouchedRequirementStubs(genConfigDir)) untouchedStubs.add(q);
    }

    const scan = scanRequirements(root, {
      coverable: collection.inCoverage,
      inLedger: collection.inLedger,
      imported: collection.imported,
      requireImplementers: flags.requireImplementers || process.env.META_REQUIRE_IMPLEMENTERS === "1",
      requirementsMissing: collection.rulesSettings.requirementsMissing,
      requireVerified,
      untouchedStubs,
      ...(testResults !== undefined ? { testResults } : {}),
    });
    const diags = [...checkRequirements(root, scan)];

    // Printed on EVERY run, clean or not — a gate that says nothing when it
    // passes cannot be told apart from a gate that checked nothing, and the
    // recorded-gap counts are the whole reason to keep a ledger.
    const s = summariseRequirements(root, scan);
    // Advisory: requirements declared, and the scaffolded agent context has no requirements
    // pages (it predates their installing unconditionally). Never reaches the exit code.
    if (s !== undefined && s.total > 0) warnIfAgentContextMissesRequirements(projectRoot, true);
    if (s !== undefined) {
      say(
        formatRequirementSummary(
          "meta verify — requirements:",
          s,
          collection.files.length,
          collection.dependencies.length,
        ),
      );
      if (s.undecided > 0) {
        say(
          `meta verify — requirements: ${s.undecided} recorded gap(s) with no @disposition. ` +
          `These are known problems nobody has ruled on — set 'accepted' or 'deferred' to close the question.`,
        );
      }
      // The same counts, machine-readable. `metadataFiles` travels with them for the
      // reason the text line carries it: the claimed/total ratio is only ever taken
      // over what actually loaded, so a reader needs the denominator's provenance to
      // notice a spine that covers half an estate.
      requirementCounts = requirementCountsOf(s, collection.files.length);
    }
    // `meta gen`'s advisory, repeated where a run is read for its verdict: requirements and
    // no generator writing their tests is a ledger nothing checks. Counted and named as `meta
    // gen` does (the requirement walk, the declared generator names), so the two commands
    // agree; only a TypeScript project's config declares generators here. Never the exit code.
    if (forgeConfig !== undefined) {
      let declared: string[] = [];
      try { declared = declaredGeneratorNames(forgeConfig, composeCatalog()); } catch { /* the codegen gate reports it */ }
      testsAdvice = requirementTestsAdvice(declared, walkRequirements(root, collection.inLedger).length);
      if (testsAdvice !== undefined) log.warn(`meta verify — requirements: ${testsAdvice}`);
    }

    const errors = diags.filter((d) => d.severity === "error");
    const warns = diags.filter((d) => d.severity === "warn");
    // Capped per SECTION, never across them: a ledger of a few hundred entries can
    // produce hundreds of prose findings, and a shared budget would let the advisory
    // lint push every gate warning off the end. The cap VALUE is now one shared
    // constant (`--limit`), so raising it cannot miss a section — errors stay
    // uncapped, as they always were.
    for (const d of errors) log.error(formatDiagnostic(d));
    warnCapped(warns.map(formatDiagnostic), flags.limit, { structured });

    // -- the authoring lint: its own section, its own cap ----------------------
    // Separate from the gate above because it makes a different claim. The gate
    // says the ledger DISAGREES WITH THE MODEL; the lint says it agrees but
    // records less than its author thinks — a name that is not an address, two
    // slots holding one sentence, prose written where no surface reads it.
    //
    // The separate cap is the load-bearing part. A ledger of a few hundred
    // entries can produce hundreds of prose findings, and under one shared cap
    // those would push every WARN_REQUIREMENT_OBJECT_UNCLAIMED off the end of the
    // list — the lint would silence the gate it was added beside. Nothing here
    // reaches the exit code: every lint finding is a warning by construction.
    // Muted with --no-requirement-lint or META_NO_REQUIREMENT_LINT=1, the same pair
    // its sibling advisory offers. It mutes the ADVISORY half only — the gate above
    // still runs and can still fail the build, which is the point of the split.
    // `s === undefined` means the model declares no requirements at all, which the
    // two passes above have already established: opt-in by declaration, decided
    // without a third walk to rediscover it.
    const lint = s === undefined
        || flags.noRequirementLint
        || process.env.META_NO_REQUIREMENT_LINT === "1"
      ? []
      : lintRequirements(root, scan.addressed);
    if (lint.length > 0) {
      log.warn(
        `meta verify — requirements: ${lint.length} authoring warning(s) ` +
        `(advisory — does not fail the build):`,
      );
      warnCapped(lint.map(formatDiagnostic), flags.limit, { structured });
    }

    // Everything this pass found, uncapped, for the structured payload — gate
    // diagnostics and lint findings in one list, each row saying which it is, so a
    // reader can tell what can fail a build from what never can.
    requirementSection = ranSection<RequirementDiagnosticRow>([
      ...diags.map((d) => requirementDiagnosticRow(d, "gate")),
      ...lint.map((d) => requirementDiagnosticRow(d, "lint")),
    ]);
    // The same findings per ENTRY, beside what each entry declares — so a reader learns an
    // entry was checked and found clean from a row saying so, not from its path's absence.
    if (s !== undefined && structured) {
      requirementLedger = requirementLedgerRows(root, scan, diags, lint);
    }

    if (errors.length > 0) {
      log.error(`meta verify — requirements: ${errors.length} error(s).`);
      return wrongExit;
    }
    return 0;
  }

  // -- renames nothing here applies (ADR-0076) --------------------------------
  function runRenamesAdvisory(): void {
    const found = checkRenames(root, collection.rulesSettings);
    warnCapped(found.map(formatDiagnostic), flags.limit, { structured });
    renameSection = ranSection(found.map((d) => toDiagnosticRow(d, "lint")));
  }

  // -- business rules (ADR-0066) ----------------------------------------------
  function runRulesVerify(): number {
    const result = checkRules(root, collection.rulesSettings);
    if (result.summary === undefined) return 0;
    rulesSummary = result.summary;
    const s = result.summary;
    // Printed on every run that has something to check, like the requirement line: a gate
    // that says nothing when it passes cannot be told from one that checked nothing.
    say(
      `meta verify — rules: ${s.operations} operation(s), ${s.lifecycles} lifecycle(s) ` +
      `with ${s.transitions} transition(s).`,
    );
    const errors = result.diagnostics.filter((d) => d.severity === "error");
    const warns = result.diagnostics.filter((d) => d.severity === "warn");
    for (const d of errors) log.error(formatDiagnostic(d));
    warnCapped(warns.map(formatDiagnostic), flags.limit, { structured });
    rulesSection = ranSection(result.diagnostics.map((d) => toDiagnosticRow(d, "gate")));
    if (errors.length > 0) {
      log.error(`meta verify — rules: ${errors.length} error(s).`);
      return wrongExit;
    }
    return 0;
  }

  // -- model rules (round 2 call 16) -----------------------------------------
  async function runModelRulesVerify(): Promise<number> {
    // A rule may read the project's settings (ADR-0070); they are read only when some rule
    // will run, so a project whose providers register none reads nothing new. A settings
    // file that does not load is an error of this gate, and the rules run without it.
    let context: ModelRuleContext = {};
    let settingsError: Diagnostic | undefined;
    if (modelRulesOf(root).length > 0) {
      try {
        const settings = await loadSettings(join(collection.configDir, DEFAULT_METAOBJECTS_DIR));
        if (settings !== undefined) {
          const settingsKeys =
            forgeConfig === undefined
              ? undefined
              : forgeConfig.generators
                  .filter((g): g is Exclude<typeof g, string> => typeof g === "object" && g !== null)
                  .flatMap((g) => (g.settingsKeys === undefined ? [] : [g.settingsKeys]));
          context = { settings, ...(settingsKeys !== undefined ? { settingsKeys } : {}) };
        }
      } catch (err) {
        if (!(err instanceof SettingsError)) throw err;
        settingsError = { severity: "error", code: err.code, message: err.message };
      }
    }
    const result = checkModelRules(root, context);
    if (result.summary === undefined) return 0;
    if (settingsError !== undefined) result.diagnostics.unshift(settingsError);
    modelRulesSummary = result.summary;
    const s = result.summary;
    say(`meta verify — model rules: ${s.rules} rule(s) from ${s.providers} provider(s).`);
    const errors = result.diagnostics.filter((d) => d.severity === "error");
    const warns = result.diagnostics.filter((d) => d.severity === "warn");
    for (const d of errors) log.error(formatDiagnostic(d));
    warnCapped(warns.map(formatDiagnostic), flags.limit, { structured });
    modelRulesSection = ranSection(result.diagnostics.map((d) => toDiagnosticRow(d, "gate")));
    if (errors.length > 0) {
      log.error(`meta verify — model rules: ${errors.length} error(s).`);
      return wrongExit;
    }
    return 0;
  }

  // -- overlay authoring lint (FR-023 §11.1 item 4, Task 17) ------------------
  // Its own section, its own cap — same discipline as the requirement lint
  // above: a noisy section must not push another section's findings off the
  // end of a capped run. This lint has NO gate half at all (no
  // "ledger disagrees with the model" claim to make), so nothing here can
  // ever reach the exit code — records its result either way, same as the
  // anti-pattern pass below.
  //
  // Reads raw file content (via `lintOverlays` + `declaredTopLevelKeys`), never
  // the loaded/merged model: the merge has already lost which FILE contributed
  // which declaration, and that is exactly what this lint needs to name.
  async function runOverlayLintAdvisory(): Promise<void> {
    if (flags.noOverlayLint) {
      overlaySection = skippedSection("suppressed by --no-overlay-lint");
      return;
    }
    if (process.env.META_NO_OVERLAY_LINT === "1") {
      overlaySection = skippedSection("suppressed by META_NO_OVERLAY_LINT=1");
      return;
    }
    let findings: Diagnostic[];
    try {
      findings = await lintOverlays(collection, (path) => new FileSource(path));
    } catch (err) {
      // Never let an advisory scan break verify — and never report it as clean.
      overlaySection = skippedSection(`the overlay lint failed: ${describeError(err)}`);
      return;
    }
    overlaySection = ranSection(findings.map((d) => toDiagnosticRow(d, "lint")));
    if (findings.length > 0) {
      log.warn(
        `meta verify — overlays: ${findings.length} unflagged cross-file redeclaration(s) ` +
          `(advisory — does not fail the build):`,
      );
      warnCapped(findings.map(formatDiagnostic), flags.limit, { structured });
    }
  }

  // -- node-name authoring lint (advisory) -----------------------------------
  // Reads the LOADED model (see name-lint.ts). Its own section, its own cap, and
  // a skip that carries its reason rather than looking like a clean scan.
  function runNameLintAdvisory(): void {
    if (flags.noNameLint) {
      nameSection = skippedSection("suppressed by --no-name-lint");
      return;
    }
    if (process.env.META_NO_NAME_LINT === "1") {
      nameSection = skippedSection("suppressed by META_NO_NAME_LINT=1");
      return;
    }
    const findings = lintNodeNames(root);
    nameSection = ranSection(findings.map((d) => toDiagnosticRow(d, "lint")));
    if (findings.length > 0) {
      log.warn(
        `meta verify — names: ${findings.length} authoring warning(s) ` +
          `(advisory — does not fail the build):`,
      );
      warnCapped(findings.map(formatDiagnostic), flags.limit, { structured });
    }
  }

  // -- field authoring lint (advisory) ----------------------------------------
  // Reads the LOADED model for the reference half and the project's OWN raw files
  // for the duplicate half (see field-lint.ts) — a dependency artifact is not the
  // adopter's to edit. Its own section, its own cap, and a skip that carries its
  // reason rather than looking like a clean scan.
  async function runFieldLintAdvisory(): Promise<void> {
    if (flags.noFieldLint) {
      fieldSection = skippedSection("suppressed by --no-field-lint");
      return;
    }
    if (process.env.META_NO_FIELD_LINT === "1") {
      fieldSection = skippedSection("suppressed by META_NO_FIELD_LINT=1");
      return;
    }
    let findings: Diagnostic[];
    try {
      findings = [
        ...lintReferenceFields(root),
        ...(await lintDuplicateFields(collection.ownFiles, (path) => new FileSource(path))),
        ...lintCopiedFields(root, collection.imported),
      ];
    } catch (err) {
      // Never let an advisory scan break verify — and never report it as clean.
      fieldSection = skippedSection(`the field lint failed: ${describeError(err)}`);
      return;
    }
    fieldSection = ranSection(findings.map((d) => toDiagnosticRow(d, "lint")));
    if (findings.length > 0) {
      log.warn(
        `meta verify — fields: ${findings.length} authoring warning(s) ` +
          `(advisory — does not fail the build):`,
      );
      warnCapped(findings.map(formatDiagnostic), flags.limit, { structured });
    }
  }

  // -- deprecated-reference authoring lint (advisory) -------------------------
  // #305 — reads the LOADED model (see deprecation-lint.ts). Its own section,
  // its own cap, and a skip that carries its reason rather than looking clean.
  function runDeprecationLintAdvisory(): void {
    if (flags.noDeprecationLint) {
      deprecationSection = skippedSection("suppressed by --no-deprecation-lint");
      return;
    }
    if (process.env.META_NO_DEPRECATION_LINT === "1") {
      deprecationSection = skippedSection("suppressed by META_NO_DEPRECATION_LINT=1");
      return;
    }
    const findings = lintDeprecatedReferences(root);
    deprecationSection = ranSection(findings.map((d) => toDiagnosticRow(d, "lint")));
    if (findings.length > 0) {
      log.warn(
        `meta verify — deprecations: ${findings.length} reference(s) to a deprecated node ` +
          `(advisory — does not fail the build):`,
      );
      warnCapped(findings.map(formatDiagnostic), flags.limit, { structured });
    }
  }

  // -- verify-as-teacher (advisory) ------------------------------------------
  // Records its result EITHER WAY — a skip carries its reason rather than looking
  // like a clean scan. Warnings only; nothing here reaches the exit code (the
  // scanner's own header: bias to under-flagging, never a non-zero exit).
  async function runAntiPatternAdvisory(): Promise<void> {
    if (flags.noAntipatterns) {
      antiPatternSection = skippedSection("suppressed by --no-antipatterns");
      return;
    }
    if (process.env.META_NO_ANTIPATTERNS === "1") {
      antiPatternSection = skippedSection("suppressed by META_NO_ANTIPATTERNS=1");
      return;
    }
    // Plain string entries prune the scans; an object entry declines matching rows, with a reason.
    const ignoreList = parseAdvisoryIgnore(forgeConfig?.verify?.antiPatternIgnore);
    for (const line of ignoreList.refused) log.warn(`meta verify — ${line}`);
    let findings;
    try {
      const generatorNames = forgeConfig && declaredGeneratorNames(forgeConfig, composeCatalog());
      findings = scanSourceForAntiPatterns(projectRoot, {
        ignore: ignoreList.globs,
        // The constants are TypeScript output, so these rules need a loaded TypeScript config.
        ...(generatorNames !== undefined && {
          enums: enumLiteralFields(root, generatorNames, collection.imported),
          tables: declaredTables(root, generatorNames, collection.imported),
        }),
      });
    } catch (err) {
      // Never let an advisory scan break verify — and never report it as clean.
      antiPatternSection = skippedSection(`the scan failed: ${describeError(err)}`);
      return;
    }
    // F52 — the one gate that can see a provider silently missing its base. Folded into
    // this pass rather than given its own, because it is the same KIND of finding (a
    // teachable warning that never touches the exit code) and one --no-antipatterns
    // should suppress the whole advisory tier, not half of it.
    let baseUrl: BaseUrlFinding[] = [];
    try {
      baseUrl = scanForMissingBaseUrl(projectRoot, forgeConfig?.apiPrefix ?? "");
    } catch {
      // Same discipline as above: an advisory scan never breaks verify. The anti-pattern
      // half already ran, so its rows are still reported rather than lost to this catch.
    }
    // F99 — the other half of the same migration: the adopter who never renamed at all.
    // Its own try/catch for the same reason, so one scanner throwing cannot take the
    // other's rows with it.
    let removedProps: RemovedPropFinding[] = [];
    try {
      removedProps = scanForRemovedProps(projectRoot);
    } catch {
      // advisory only — never breaks verify.
    }

    // FR-043 §3.5 — `metaobjects::` in this project's own metadata with no ejection
    // provenance. Advisory because with the library NOT opted in nothing is broken; the
    // opted-in case is refused at load instead.
    let libraryPrefix: Awaited<ReturnType<typeof scanForUnprovenancedLibraryPrefix>> = [];
    try {
      libraryPrefix = await scanForUnprovenancedLibraryPrefix(
        root, collection.ownFiles, collection.configDir,
      );
    } catch {
      // Same discipline as its siblings: an advisory scan never breaks verify.
    }

    // Schema index advisories read off the SAME expected schema `meta migrate` builds:
    //   - unindexed foreign keys (skipped on MySQL, where InnoDB indexes every FK itself)
    //   - unindexed `@sortable`/`@filterable` fields on tables (not views or sourceless objects)
    //   - symmetric many-to-many junction tables with no index for their reverse side
    let unindexedFks: UnindexedFkFinding[] = [];
    let unindexedQueryFields: UnindexedQueryFieldFinding[] = [];
    let unindexedSymmetricM2m: UnindexedSymmetricM2mFinding[] = [];
    const scanDialect = flags.dialect ?? forgeConfig?.dialect ?? "postgres";
    try {
      const indexAdvisories = scanIndexAdvisories(root, {
        dialect: scanDialect,
        skip: collection.imported,
        schema,
      });
      unindexedFks = indexAdvisories.unindexedFks;
      unindexedQueryFields = indexAdvisories.unindexedQueryFields;
      unindexedSymmetricM2m = indexAdvisories.unindexedSymmetricM2m;
    } catch {
      // Same discipline as its siblings: an advisory scan never breaks verify. A model the
      // schema builder refuses is migrate's to report, with its own message.
    }

    // Relationships on both sides of one FK that disagree on its ON DELETE / ON UPDATE:
    // the FK-owning side governs, so the parent's (typically a composition meant to
    // cascade) silently has no effect. Same discipline as its siblings.
    let actionConflicts: ReferentialActionConflictFinding[] = [];
    try {
      actionConflicts = scanForReferentialActionConflicts(root, { skip: collection.imported, schema });
    } catch {
      // advisory only — a model the schema builder refuses is migrate's to report.
    }

    // A hand-written view that selects `*`: the database expands it at CREATE VIEW, so a column
    // added to a table later reads as drift in the view.
    let starViews: ViewStarFinding[] = [];
    try {
      starViews = scanForStarViews(root, {
        dialect: flags.dialect ?? collection.migrateDialect ?? forgeConfig?.dialect ?? "postgres",
        skip: collection.imported,
      });
    } catch {
      // advisory only — never breaks verify.
    }

    // ADR-0067 §6 — a lifecycle in a project whose generators include no service for that
    // entity: the flat routes enforce nothing. Only with a loaded config, since the generator
    // list is what it reads; a project without one (a non-TypeScript port's) has its own list.
    let unenforcedLifecycles: UnenforcedLifecycleFinding[] = [];
    try {
      if (forgeConfig !== undefined) {
        unenforcedLifecycles = scanForUnenforcedLifecycles(
          root,
          partitionGeneratorsOff(forgeConfig.generators, forgeConfig.generatorsOff, composeCatalog()).on as readonly GeneratorEntry[],
          { skip: collection.imported },
        );
      }
    } catch {
      // advisory only — never breaks verify.
    }

    // ADR-0066 Amendment 1 §1 — routes or service-routes wired with `api.guard` absent from
    // `.metaobjects/config.json`: derived CRUD routes stay open on upgrade, and verify advises
    // setting `required` or explicit `open`. Advisory only — never fails the build.
    let unguardedRoutes: UnguardedRoutesFinding[] = [];
    try {
      if (forgeConfig !== undefined) {
        unguardedRoutes = scanForUnguardedRoutes(
          collection.apiGuard,
          declaredGeneratorNames(forgeConfig, composeCatalog()),
        );
      }
    } catch {
      // advisory only — never breaks verify.
    }

    // ADR-0072 section 4 — keys that tie a tenant's rows to one database. Advisory only.
    let tenancyFindings: TenancyFinding[] = [];
    try {
      tenancyFindings = scanForTenancy(root, {
        globalKeys: collection.tenancyGlobalKeys ?? [],
        skip: collection.imported,
      });
    } catch {
      // advisory only — never breaks verify.
    }

    // A `view.hidden` field on a writable entity that the generated API still accepts on write.
    // Advisory only — never fails the build.
    let writableHiddenFields: WritableHiddenFieldFinding[] = [];
    try {
      writableHiddenFields = scanForWritableHiddenFields(root, { skip: collection.imported });
    } catch {
      // advisory only — never breaks verify.
    }

    // Screen-map advisories: places not reached by any arrow from a frame (WARN_PLACE_UNREACHABLE)
    // and written places with no component bound in defineScreens({ pages }) (WARN_PLACE_NO_COMPONENT).
    // Advisory only — never fails the build.
    let unreachablePlaces: ScreenPlaceAdvisoryFinding[] = [];
    let unboundWrittenPlaces: ScreenPlaceAdvisoryFinding[] = [];
    const screensFallbackDir = sourceRootsOf(collection)[0];
    try {
      unreachablePlaces = scanForUnreachablePlaces(root, {
        skip: collection.imported,
        fallbackFile: screensFallbackDir,
      });
    } catch {
      // advisory only — never breaks verify.
    }
    try {
      unboundWrittenPlaces = scanForUnboundWrittenPlaces(root, projectRoot, {
        skip: collection.imported,
        fallbackFile: screensFallbackDir,
      });
    } catch {
      // advisory only — never breaks verify.
    }

    // Self-cleanup: whole generator categories nothing uses, owned copies that are the shipped
    // reference, and literals that retype a generated name. Only with a loaded TypeScript config,
    // whose generator list and gen-state they read. Each is advisory, in its own try.
    let unconsumed: CleanupFinding[] = [];
    let unconsumedUnchecked: UnconsumedScan | undefined;
    let stockCopies: CleanupFinding[] = [];
    let retyped: CleanupFinding[] = [];
    if (forgeConfig !== undefined) {
      const catalog = composeCatalog();
      const outputDirs = [forgeConfig.outDir, ...Object.values(forgeConfig.targets ?? {}).map((t) => t.outDir)];
      try {
        const scan = scanUnconsumedCategories({
          projectRoot: genConfigDir,
          catalog,
          onNames: new Set(declaredGeneratorNames(forgeConfig, catalog)),
          ...(codegenRenderedBy !== undefined && { renderedBy: codegenRenderedBy }),
          configFile: relPosix(projectRoot, join(genConfigDir, "metaobjects.config.ts")),
          outputDirs,
          reportRoot: projectRoot,
          ignore: [
            ...ignoreList.globs,
            ...ignoreList.declines.flatMap((d) =>
              d.entry.path !== undefined &&
              d.entry.construct === undefined &&
              (d.entry.rule === undefined || d.entry.rule === RULE_UNCONSUMED_GENERATOR)
                ? [d.entry.path]
                : [],
            ),
          ],
        });
        unconsumed = scan.findings;
        if (scan.unchecked.length > 0) unconsumedUnchecked = scan;
      } catch {
        // advisory only — never breaks verify.
      }
      try {
        stockCopies = stockCopyFindings(
          (await stockCopyNames(genConfigDir)).map((name) => ({
            name,
            file: relPosix(projectRoot, join(genConfigDir, "codegen", "generators", `${name}.ts`)),
            wiring: catalog[name] !== undefined ? packagedWiring(catalog[name]!)?.import : undefined,
          })),
        );
      } catch {
        // advisory only — never breaks verify.
      }
      try {
        retyped = scanRetypedGeneratedNames({
          projectRoot: genConfigDir, catalog, outputDirs, reportRoot: projectRoot, ignore: ignoreList.globs,
        });
      } catch {
        // advisory only — never breaks verify.
      }
    }

    // Deploy, release and publish scripts that skip this command, and chains that regenerate
    // before it. Reads the project's own package.json; it never judges what it cannot follow.
    let shipScripts: AdvisoryFindingRow[] = [];
    try {
      shipScripts = scanShipScripts(genConfigDir, relPosix(projectRoot, join(genConfigDir, "package.json")));
    } catch {
      // advisory only — never breaks verify.
    }

    // One list per kind, printed under its own header; the structured payload carries them as
    // one row list keyed by `rule`. Declines and the baseline judge `rows`; `summarize` folds
    // what is left into the rows that are reported.
    const groups: {
      rows: AdvisoryFindingRow[];
      header: (n: number) => string;
      suffix?: string;
      summarize?: (rows: readonly AdvisoryFindingRow[]) => AdvisoryFindingRow[];
      /** Optional text-only summary lines; structured output still carries every row in `shown`. */
      textLines?: (rows: readonly AdvisoryFindingRow[]) => string[];
    }[] = [
      {
        rows: antiPatternRows(findings.filter((f) => f.rule !== RULE_ENUM_LITERAL && f.rule !== RULE_TABLE_NAME)),
        header: (n) => `${n} place(s) hand-roll what MetaObjects can model`,
      },
      {
        rows: antiPatternRows(findings.filter((f) => f.rule === RULE_ENUM_LITERAL)),
        header: (n) => `${n} enum member(s) typed as a string beside the generated constant`,
      },
      {
        rows: antiPatternRows(findings.filter((f) => f.rule === RULE_TABLE_NAME)),
        header: (n) => `${n} declared table name(s) typed inside SQL`,
      },
      { rows: shipScripts, header: (n) => `${n} package.json script problem(s) with where meta verify runs` },
      {
        rows: missingBaseUrlRows(baseUrl),
        header: (n) => `${n} entity-fetcher provider(s) mounted with no baseUrl while apiPrefix is "${forgeConfig?.apiPrefix ?? ""}"`,
      },
      {
        rows: removedPropRows(removedProps),
        header: (n) => `${n} provider(s) still mounted with a prop 1.0 renamed away`,
        suffix: "(advisory — does not fail the build, but the runtime will)",
      },
      { rows: libraryPrefixRows(libraryPrefix), header: (n) => `${n} node(s) declared under "metaobjects::" with no ejection provenance` },
      {
        rows: unindexedFkRows(unindexedFks),
        header: (n) => `${n} foreign key(s) with no index on the referencing column(s)`,
        summarize: (rows) => {
          const left = new Set(rows.map((r) => r.construct));
          const summary = summarizeUnindexedFks(unindexedFks.filter((f) => left.has(f.construct)));
          return unindexedFkRows(summary === undefined ? [] : [summary]);
        },
      },
      {
        rows: unindexedQueryFieldRows(unindexedQueryFields),
        header: (n) => `${n} @sortable/@filterable field(s) with no covering index`,
        textLines: (rows) => {
          const left = new Set(rows.map((r) => r.construct));
          return summarizeUnindexedQueryFieldsText(unindexedQueryFields.filter((f) => left.has(f.construct)), flags.limit);
        },
      },
      {
        rows: unindexedSymmetricM2mRows(unindexedSymmetricM2m),
        header: (n) => `${n} symmetric many-to-many table(s) with no index for the reverse side`,
      },
      {
        rows: referentialActionConflictRows(actionConflicts),
        header: (n) => `${n} foreign key(s) whose two sides declare relationships that disagree on its referential action`,
      },
      { rows: starViewRows(starViews), header: (n) => `${n} hand-written view(s) select \`*\` instead of listing their columns` },
      { rows: unenforcedLifecycleRows(unenforcedLifecycles), header: (n) => `${n} entit(ies) declare a lifecycle no service generator enforces` },
      { rows: routesUnguardedRows(unguardedRoutes), header: () => `generated routes have no "api.guard" setting` },
      { rows: tenancyRows(tenancyFindings), header: (n) => `${n} key(s) tie the tenants of this project to one database` },
      { rows: hiddenFieldWritableRows(writableHiddenFields), header: (n) => `${n} view.hidden field(s) are still accepted on API write` },
      { rows: screenPlaceRows(unreachablePlaces), header: (n) => `${n} screen place(s) are not reached by any arrow from a frame` },
      { rows: screenPlaceRows(unboundWrittenPlaces), header: (n) => `${n} written screen place(s) have no component bound in defineScreens({ pages })` },
      {
        rows: unconsumed,
        header: (n) => `${n} generator categor(ies) whose output nothing outside generated code and tests imports`,
      },
      { rows: stockCopies, header: (n) => `${n} owned generator cop(ies) identical to the shipped generator` },
      { rows: retyped, header: (n) => `${n} string literal(s) retype a name a generated module exports` },
    ];

    // Declined findings (an object entry in verify.antiPatternIgnore, with its reason) leave
    // every list; the baseline is written from what remains.
    let declinedCount = 0;
    for (const g of groups) {
      const { kept, declined } = applyDeclines(g.rows, ignoreList);
      g.rows = kept;
      declinedCount += declined;
    }
    const allRows = groups.flatMap((g) => g.rows);
    if (flags.writeAdvisoryBaseline) {
      const wrote = writeAdvisoryBaseline(projectRoot, allRows);
      say(
        `meta verify — advisory baseline: ${allRows.length} finding(s) ${wrote ? "written to" : "already in"} ` +
          `${ADVISORY_BASELINE_FILE}. Commit it; \`meta verify --new-only\` then reports only findings beyond it.`,
      );
    }
    let knownCount = 0;
    if (flags.newOnly) {
      const baseline = readAdvisoryBaseline(projectRoot);
      if (baseline === undefined) {
        log.warn(
          `meta verify — --new-only: no ${ADVISORY_BASELINE_FILE}, so every advisory finding is new. ` +
            "Write one with `meta verify --write-advisory-baseline` and commit it.",
        );
      } else {
        for (const g of groups) {
          const { fresh, known } = rowsBeyondBaseline(g.rows, baseline);
          g.rows = fresh;
          knownCount += known;
        }
      }
    }

    const reported = groups.map((g) => ({ ...g, shown: g.summarize?.(g.rows) ?? g.rows }));
    antiPatternSection = ranSection(reported.flatMap((g) => g.shown));
    for (const g of reported) {
      if (g.rows.length === 0) continue;
      log.warn(`meta verify — ${g.header(g.rows.length)} ${g.suffix ?? "(advisory — does not fail the build)"}:`);
      const lines = g.textLines ? g.textLines(g.rows) : g.shown.map((r) => r.message);
      warnAdvisory(lines.map((line) => `  ${line}`), flags.limit, { structured });
    }
    if (unconsumedUnchecked?.unresolved !== undefined) {
      const u = unconsumedUnchecked.unresolved;
      const why =
        u.kind === "unreadable-glob"
          ? `has a glob (${u.text}) whose reach could not be decided`
          : `imports a computed path (${u.text})`;
      say(
        `meta verify — could not check whether anything uses generator categor(ies) ` +
          `${unconsumedUnchecked.unchecked.map((n) => `"${n}"`).join(", ")}: ` +
          `${u.file}:${u.line} ${why}, ` +
          `which may name any generated file. Nothing is advised off for them. If it cannot, add ` +
          `{ path: "${u.file}", reason: "<why it cannot reach generated code>" } to verify.antiPatternIgnore.`,
      );
    }
    if (declinedCount > 0) {
      say(`meta verify — ${declinedCount} advisory finding(s) declined with a reason in verify.antiPatternIgnore.`);
    }
    if (knownCount > 0) {
      say(`meta verify — ${knownCount} advisory finding(s) already in ${ADVISORY_BASELINE_FILE}, not listed (--new-only).`);
    }
  }

  // -- template (prompt / output) drift --------------------------------------
  function runTemplateVerify(): number {
    // ADR-0039: effective children — resolve rather than rely on root being unextended.
    const templates = root.children().filter((c) => c.type === TYPE_TEMPLATE);
    if (templates.length === 0) {
      // Names the GATE that had nothing to check — "nothing to check" alone read as a
      // verdict on the whole project.
      say("meta verify — no template.* nodes found; the template gate had nothing to check.");
      return 0;
    }

    let errorCount = 0;
    let warnCount = 0;
    // Both report lines below must divide by the SAME thing, and it must be
    // something that was actually examined. They used to disagree: the failure line
    // divided by `templates.length` — every node found, INCLUDING every one the loop
    // `continue`s past (unknown subtype, no renderable body ref) — while the pass
    // line divided by a count of bodies verified. On a real project the same run read
    // "11 drift error(s) across 29 template(s)" while failing and "22 template(s)
    // clean" once fixed: seven templates apparently vanishing on the way to green,
    // and a failure line claiming a denominator of work that had not been done.
    // `checkedTemplates` is the single unit — templates this check ENGAGED with: one
    // whose body verified, or one that produced an error. (An @kind=email template has
    // up to three bodies and still counts once; the line says "template(s)", so it counts
    // templates.)
    //
    // "Engaged with" rather than "verified" because an error is not always reached
    // THROUGH a verified body: an unresolvable @payloadRef, or a body ref that resolves
    // to nothing, errors and verifies nothing. Counting only verified bodies made the
    // failure line divide by the population that SUCCEEDED, so a run where every template
    // failed to resolve its body read "22 drift error(s) across 0 template(s)" — an
    // errors-with-no-population line that says nothing was checked while naming 22
    // failures. Found running this gate against a real adopter estate. The clean line is
    // unaffected: on a passing run no template errors, so engaged == verified.
    let checkedTemplates = 0;

    for (const tmpl of templates) {
      // The reply (`@responseRef`): its field tree, and an xml prompt's tag contract
      // against it. Independent of the payload check below, so it runs first.
      let replyError = false;
      for (const f of responseFindings(tmpl)) {
        const line = `[${tmpl.name}] (reply) ${f.code}: ${f.path}`;
        if (f.severity === "error") {
          log.error(line);
          errorCount++;
          replyError = true;
        } else {
          log.warn(line);
          warnCount++;
        }
      }
      if (verifyTemplateBody(tmpl) || replyError) checkedTemplates++;
    }

    // One template's body against its payload; true when the check engaged with it.
    function verifyTemplateBody(tmpl: MetaData): boolean {
      // ADR-0039: effective attrs — @payloadRef may be inherited via an abstract template.
      const payloadRef = tmpl.attr(TEMPLATE_ATTR_PAYLOAD_REF);
      // A typeless/absent @payloadRef is a loader-schema concern, not verify's. Every
      // renderable template needs it (do NOT gate on @textRef — an @kind=email output
      // has no @textRef, and gating on it silently skipped email drift; #193).
      if (typeof payloadRef !== "string") return false;

      // @payloadRef must resolve to a loaded object.value (drives the field tree
      // every render-engine drift check runs against).
      const fieldTree = derivePayloadFieldTree(refTarget(tmpl, TEMPLATE_ATTR_PAYLOAD_REF));
      if (fieldTree.length === 0) {
        log.error(
          `[${tmpl.name}] (${tmpl.subType}) ${ERR_PARTIAL_UNRESOLVED}: ` +
            `@payloadRef "${payloadRef}" did not resolve to a loaded object.value`,
        );
        errorCount++;
        return true;
      }

      // Collect every renderable mustache ref for this template + whether the
      // prompt-only @requiredSlots/@requiredTags rules apply — mirroring the
      // gen-time render-helper drift gate so `verify` and `gen` agree (#193):
      //   template.prompt                    → the single @textRef (WITH required slots/tags).
      //   template.output document (default) → the @textRef body.
      //   template.output @kind=email        → @subjectRef + @htmlBodyRef + optional @textBodyRef.
      let refs: { label: string; ref: string }[] = [];
      let promptRules = false;
      if (tmpl.subType === TEMPLATE_SUBTYPE_PROMPT) {
        // ADR-0039: effective attrs — @textRef may be inherited via an abstract template.
        const textRef = tmpl.attr(TEMPLATE_ATTR_TEXT_REF);
        if (typeof textRef === "string") refs = [{ label: "prompt", ref: textRef }];
        promptRules = true;
      } else if (tmpl.subType === TEMPLATE_SUBTYPE_OUTPUT) {
        // ADR-0039: effective attrs — @kind / part refs may be inherited via an abstract template.
        const kind = ((tmpl.attr(TEMPLATE_ATTR_KIND) as string | undefined) ?? TEMPLATE_KIND_DEFAULT).toLowerCase();
        if (kind === TEMPLATE_KIND_EMAIL) {
          const subjectRef = tmpl.attr(TEMPLATE_ATTR_SUBJECT_REF);
          const htmlBodyRef = tmpl.attr(TEMPLATE_ATTR_HTML_BODY_REF);
          const textBodyRef = tmpl.attr(TEMPLATE_ATTR_TEXT_BODY_REF);
          if (typeof subjectRef === "string") refs.push({ label: "email/subject", ref: subjectRef });
          if (typeof htmlBodyRef === "string") refs.push({ label: "email/html", ref: htmlBodyRef });
          if (typeof textBodyRef === "string") refs.push({ label: "email/text", ref: textBodyRef });
        } else {
          const textRef = tmpl.attr(TEMPLATE_ATTR_TEXT_REF);
          if (typeof textRef === "string") refs = [{ label: "document", ref: textRef }];
        }
      } else {
        return false; // unknown subtype — loader-schema concern.
      }

      // No renderable body ref present — absent required refs are a loader-schema
      // concern, not verify's (mirrors the pre-#193 behavior for a bodyless template).
      if (refs.length === 0) return false;

      // Slot/tag requirements are a template.prompt concept; the render-helper's
      // email/document gate does NOT apply them per part (they would false-flag a
      // slot as unused in each part). So only the prompt path carries them.
      // ADR-0039: effective attrs — @requiredSlots/@requiredTags may be inherited.
      const requiredSlots = promptRules ? attrAsStringArray(tmpl.attr(TEMPLATE_ATTR_REQUIRED_SLOTS)) : [];
      const requiredTags = promptRules ? attrAsStringArray(tmpl.attr(TEMPLATE_ATTR_REQUIRED_TAGS)) : [];

      let anyBodyChecked = false;
      let anyErrorHere = false;
      for (const { label, ref } of refs) {
        // Render-engine drift check: template variables ↔ payload field names. The
        // engine comes from the file the ref resolved to (`.mustache` or `.jinja`/`.j2`).
        const text = provider.resolve(ref);
        if (text === undefined) {
          log.error(
            `[${tmpl.name}] (${label}) ${ERR_PARTIAL_UNRESOLVED}: ref "${ref}" did not resolve under ${promptsDir}` +
              ` (${promptsDirOrigin(promptsDirSource)})` +
              ` — create ${join(promptsDir, `${ref}.mustache`)} (or .jinja, .j2, .txt), or point \`templates\` in metaobjects.config.ts (or --prompts) at the directory that holds it`,
          );
          errorCount++;
          anyErrorHere = true;
          continue;
        }
        const engine = templateEngineOf(provider, ref);
        const drift = verify(text, fieldTree, { provider, requiredSlots, requiredTags, engine });
        anyBodyChecked = true;
        // WHERE to look. The {code, path} diagnostic is pinned by the cross-port verify
        // corpus, so the location is added here, in the display only: the body's file
        // (project-relative) and the line the variable's tag first appears on, when the
        // tag is in this body rather than a partial.
        const bodyFile = provider.pathOf(ref);
        const where = (varPath: string): string => {
          if (bodyFile === undefined) return "";
          const line = templateReferenceLine(text, varPath, engine);
          return ` (${relative(projectRoot, bodyFile)}${line !== undefined ? `:${line}` : ""})`;
        };
        for (const e of drift) {
          if (e.code === ERR_REQUIRED_SLOT_UNUSED) {
            log.warn(`[${tmpl.name}] (${label}) ${e.code}: ${e.path}${where(e.path)}`);
            warnCount++;
          } else {
            const searched =
              e.code === ERR_PARTIAL_UNRESOLVED
                ? ` did not resolve under ${promptsDir} (${promptsDirOrigin(promptsDirSource)})`
                : "";
            log.error(`[${tmpl.name}] (${label}) ${e.code}: ${e.path}${searched}${where(e.path)}`);
            errorCount++;
            anyErrorHere = true;
          }
        }
      }
      return anyBodyChecked || anyErrorHere;
    }

    if (errorCount > 0) {
      log.error(
        `meta verify — ${errorCount} drift error(s) across ${checkedTemplates} template(s).`,
      );
      return 1;
    }
    say(
      `meta verify — ${checkedTemplates} template(s) clean${warnCount > 0 ? ` (${warnCount} warning(s))` : ""}.`,
    );
    return 0;
  }

  // -- schema drift (live DB) ------------------------------------------------
  // Gated on --db OR --dialect d1 (D1 has no URL connection — see the `d1` field
  // doc on VerifyFlags). With neither (or --skip-schema), this is a no-op
  // returning 0 — the DB-free default behavior is unchanged.
  async function runSchemaVerify(): Promise<number> {
    const usingD1 = flags.dialect === "d1";
    if (!ranSchemaGate) return 0;

    // A `migrate.scope` matching nothing it could govern is refused, not tolerated —
    // it would make this gate compare zero objects and report "in sync" (see
    // `migrateScopeMismatch`). Checked HERE rather than beside the other collection
    // work at the top of `verifyCommand`, because `migrate.scope` governs only the
    // schema gate: a stale pattern must not fail a `--templates` run that never
    // consults it.
    let scopeMismatch: string | undefined;
    try {
      scopeMismatch = migrateScopeMismatch(collection, () => {
        const dialect: Dialect = usingD1 ? "d1" : (flags.dialect ?? inferDialect(flags.db as string));
        return buildExpectedSchemaWithProvenance(root, {
          ...schema,
          dialect,
          views: buildProjectionViews(root, { dialect }),
        }).provenance;
      });
    } catch (err) {
      // Building the expected schema to check the scope raises the same metadata refusals
      // the comparison below would; report them by name, not as an uncaught error.
      if (isEnumLengthRefusal(err)) return refuseEnumLength(err);
      if (isDuplicateSqlNameError(err)) { log.error(`verify: ${err.message}`); return 1; }
      if (isInvalidCheckNameError(err)) { log.error(`verify: ${err.message}`); return 1; }
      throw err;
    }
    if (scopeMismatch !== undefined) {
      log.error(`verify: ${scopeMismatch}`);
      return 2;
    }

    if (usingD1 && flags.db !== undefined) {
      log.error(`verify: --db is not used for dialect 'd1' — wrangler.toml owns the connection; pass --d1 <binding> instead`);
      return 2;
    }

    // #225 — the reported footgun: `--db file:` pointed inside wrangler's LOCAL D1
    // state directory RUNS (it's an ordinary sqlite file) and reports "schema in
    // sync", but it verified the LOCAL shadow database, not the deployed one — a
    // false green on exactly the failure mode a D1 adopter most needs the gate to
    // catch. Warn only; never auto-redirect (the local file becoming a convenient
    // default is exactly the confusion this issue rejected).
    if (flags.db !== undefined && isWranglerLocalD1StatePath(flags.db)) {
      log.warn(
        `verify: --db '${flags.db}' points inside a wrangler local D1 state directory — this ` +
          `verifies the LOCAL database, not the deployed one. Use 'verify --dialect d1 --d1 <binding>' ` +
          `(add --remote to target the deployed database) to check the real D1 schema.`,
      );
    }

    // TODO(Unit 3 — migration-history ledger): when the ledger table exists,
    // a migration that is recorded-as-pending-but-unapplied must also count as
    // drift here. Until Unit 3 ships the ledger, this MUST no-op — do not query
    // a table that doesn't exist. `reconcileLedger` returns no extra drift today.
    const ledgerDrift = await reconcileLedger();

    if (usingD1) return await runD1SchemaVerify(ledgerDrift);

    // `flags.db` is guaranteed defined here: the only way to reach this point
    // with it undefined is `usingD1`, which just returned above.
    let kysely;
    try {
      kysely = await buildKyselyFromUrl(flags.db as string, flags.dialect as Dialect | undefined);
    } catch (err) {
      schemaRunError = describeError(err);
      log.error(`verify: ${schemaRunError}`);
      return 1;
    }

    let shadow: ShadowSession | undefined;
    try {
      const allow = tokensToAllowOptions(flags.allow);
      // Resolve the migrate config once for this whole path: `tryLoadConfig` is uncached,
      // and the flyway filter below and checkCommittedSnapshot's migrations-dir read want
      // the same value — resolving twice would read and parse `.metaobjects/config.json`
      // twice per `meta verify --db`.
      const migrateConfig = await resolveMigrateConfig(migrateFlags, projectRoot);
      // Expected views from the single view-SQL source (codegen-ts), so view-body
      // drift is detected against the live DB.
      const expectedViews = buildProjectionViews(root, { dialect: kysely.dialect });
      // One probe for the whole run, so a server that refuses scratch tables is asked once.
      const exprCanonProbe = kysely.dialect === "postgres" ? postgresExprCanonProbe(kysely.db) : undefined;
      // ...but a scratch database answers first, when one can be opened (see lib/shadow.ts):
      // one for the run, shared by the drift diff and the committed-snapshot diff.
      shadow = kysely.dialect === "postgres"
        ? shadowSession(migrateConfig.shadowDatabaseUrl, flags.db as string)
        : undefined;
      const shadowSchema = shadow?.schema;
      let driftResult;
      let actual: SchemaSnapshot;
      try {
        // Introspect once and keep the result: #292's snapshot check needs the same
        // `actual` this drift comparison uses, and re-introspecting for it would both
        // cost a second round trip and open a window where the two could disagree.
        actual = await introspect(kysely.db, kysely.dialect);
        // Flyway owns its history table; it is no drift under the flyway format, as in `meta migrate`.
        if (migrateConfig.format === "flyway") {
          actual = withoutFlywayHistory(actual);
        }
        actual = await withCommittedOrigins(
          actual, snapshotPath(resolvePath(projectRoot, migrateConfig.outDir), kysely.dialect),
        );
        driftResult = await computeDriftFromActual(actual, kysely.dialect, root, {
          ...schema,
          allow,
          views: expectedViews,
          // The same question `meta migrate` asks, so the report names the change it plans.
          ...(kysely.dialect === "postgres" ? { viewReplaceProbe: postgresViewReplaceProbe(kysely.db) } : {}),
          // ...and asks Postgres, not a string rewrite, how it stores each expected CHECK and index expression.
          ...(exprCanonProbe !== undefined ? { exprCanonProbe } : {}),
          ...(shadowSchema !== undefined ? { shadowSchema } : {}),
          ...(schemaScope !== undefined ? { inScope: schemaScope } : {}),
          // The import exclusion reaches scopeExpectedSchema through this option bag —
          // there is no direct call on this path to attach it to.
          ...importedOption(collection),
        });
      } catch (err) {
        // Metadata refusals raised while building the expected side, not introspection failures.
        if (isFkTargetNotUniqueError(err)) return refuseFkTarget(err);
        if (isDuplicateSqlNameError(err)) {
          log.error(`verify: ${err.message}`);
          return 1;
        }
        if (isInvalidCheckNameError(err)) {
          log.error(`verify: ${err.message}`);
          return 1;
        }
        if (isEnumLengthRefusal(err)) return refuseEnumLength(err);
        if (isModelRenameError(err)) {
          schemaRunError = err.message;
          log.error(`verify: ${err.message}`);
          return 1;
        }
        schemaRunError = `failed to introspect ${kysely.displayUrl}: ${describeError(err)}`;
        log.error(`verify: ${schemaRunError}`);
        return 1;
      }

      warnUnenforcedFkTargets("verify", driftResult.unenforcedFkTargetViolations, driftResult.fkTargetsAllowed !== undefined);

      if (driftResult.exprCanonPath !== undefined) {
        say(describeExprCanonPath(driftResult.exprCanonPath, driftResult.shadowUnavailable));
      }

      let snapshotDrift: string[];
      try {
        snapshotDrift = driftResult.changes.length === 0
          ? await checkCommittedSnapshot(actual, kysely.dialect, kysely.displayUrl, driftResult, migrateConfig, exprCanonProbe, shadowSchema)
          : [];
      } catch (err) {
        schemaRunError = describeError(err);
        log.error(`verify: ${schemaRunError}`);
        return 1;
      }

      // rc.21 part B (N2): a declared origin.function's signature is the database's, or a finding.
      let functionDrift: string[] = [];
      if (kysely.dialect === "postgres") {
        try {
          functionDrift = await checkDeclaredFunctions(kysely.db, root);
          if (functionDrift.length > 0) log.warn(`verify: ${DECLARED_FUNCTION_CHECK_LIMITS}`);
        } catch (err) {
          schemaRunError = `failed to read the declared functions from ${kysely.displayUrl}: ${describeError(err)}`;
          log.error(`verify: ${schemaRunError}`);
          return 1;
        }
      }

      // Design slice 12: the roles, grants, schema owners and MAINTAIN the model declares on the
      // database the verified objects' sources name, compared with the server's. Read-only; a
      // model that declares no grant.rdb on that database is not judged.
      let roleDrift: string[] = [];
      if (kysely.dialect === "postgres") {
        try {
          const estate = roleDriftEstate(root, { governs: governedBy(collection) });
          if (estate !== undefined) roleDrift = await checkRoleDrift(kysely.db, estate);
        } catch (err) {
          schemaRunError = `failed to compare the roles and grants of ${kysely.displayUrl}: ${describeError(err)}`;
          log.error(`verify: ${schemaRunError}`);
          return 1;
        }
      }

      const live = kysely.db;
      let rowsDrift: string[];
      try {
        rowsDrift = await checkFixedRows(kysely.dialect, expectedViews, actual,
          async (q) => (await sql.raw<Record<string, unknown>>(q).execute(live)).rows);
      } catch (err) {
        schemaRunError = `failed to compare the fixed rows of ${kysely.displayUrl}: ${describeError(err)}`;
        log.error(`verify: ${schemaRunError}`);
        return 1;
      }

      return reportSchemaDrift(driftResult, [...ledgerDrift, ...snapshotDrift, ...functionDrift, ...roleDrift, ...rowsDrift], kysely.displayUrl);
    } finally {
      await shadow?.close();
      try {
        await kysely.close();
      } catch (err) {
        log.warn(`verify: failed to close DB cleanly: ${describeError(err)}`);
      }
    }
  }

  // -- schema drift (D1, via wrangler) ---------------------------------------
  // #225 — D1 has no client wire protocol, so it can't go through
  // buildKyselyFromUrl/computeDrift's Kysely-driver introspection path. Mirrors
  // `meta migrate`'s D1 wiring (migrate.ts's runD1Migrate): resolve the wrangler
  // binding, shell out via the SAME wrangler runner migrate uses, introspect with
  // introspectD1 (which already excludes wrangler/D1's own bookkeeping tables —
  // `_cf_METADATA`, `d1_migrations`, `sqlite_sequence` — so there is no second
  // exclusion mechanism to maintain), then feed the snapshot into
  // computeDriftFromActual and the SAME reportSchemaDrift the sqlite/postgres
  // path uses — no forked reporting/exit-code logic.
  async function runD1SchemaVerify(ledgerDrift: string[]): Promise<number> {
    const d1 = await openD1();
    if (typeof d1 === "number") return d1;
    const { binding, remote, runner: d1Runner, wranglerConfigPath, displayUrl } = d1;

    let actual;
    try {
      actual = await introspectD1({ runner: d1Runner, binding: binding.binding, remote, configPath: wranglerConfigPath });
    } catch (err) {
      log.error(`verify: failed to introspect D1 binding '${binding.binding}': ${describeError(err)}`);
      return 1;
    }

    const allow = tokensToAllowOptions(flags.allow);
    const expectedViews = buildProjectionViews(root, { dialect: "d1" });
    let driftResult;
    try {
      driftResult = await computeDriftFromActual(actual, "d1", root, {
        ...schema,
        allow,
        views: expectedViews,
        ...(schemaScope !== undefined ? { inScope: schemaScope } : {}),
        // Same option bag on the D1 path, for the same reason.
        ...importedOption(collection),
      });
    } catch (err) {
      log.error(`verify: ${describeError(err)}`);
      return 1;
    }

    let rowsDrift: string[];
    try {
      rowsDrift = await checkFixedRows("d1", expectedViews, actual, async (q) => parseD1Rows(await d1Runner(q)));
    } catch (err) {
      log.error(`verify: failed to compare the fixed rows of ${displayUrl}: ${describeError(err)}`);
      return 1;
    }
    return reportSchemaDrift(driftResult, [...ledgerDrift, ...rowsDrift], displayUrl);
  }

  /** The database against the project's `rows/` files. Returns what fails and prints the rest. */
  async function checkFixedRows(
    dialect: Dialect,
    views: ReturnType<typeof buildProjectionViews>,
    actual: SchemaSnapshot,
    query: RowsQuery,
  ): Promise<string[]> {
    const built = buildExpectedSchemaWithProvenance(root, { ...schema, dialect, views });
    const expected = scopeExpectedSchema(built, schemaScope, { prior: actual, ...importedOption(collection) }).snapshot;
    const result = await verifyFixedRows({ collection, root, dialect, expected }, query);
    for (const line of result?.lines ?? []) say(line);
    return result?.failures ?? [];
  }

  /**
   * The D1 database `--dialect d1 [--d1 <binding>] [--remote]` names, reached through the same
   * wrangler runner `meta migrate` uses — or the exit code when it cannot be resolved (reported).
   * Shared by the schema gate and the uuid-values scan.
   */
  async function openD1(): Promise<
    | { binding: D1Binding; remote: boolean; runner: D1Runner; wranglerConfigPath: string | undefined; displayUrl: string }
    | number
  > {
    const d1Config = await resolveD1Config({ d1Binding: flags.d1, remote: flags.remote }, projectRoot);

    const wranglerConfigPath = d1Config.wranglerConfigPath
      ? resolvePath(projectRoot, d1Config.wranglerConfigPath)
      : findWranglerConfig(projectRoot);

    if (wranglerConfigPath === undefined && d1Config.binding === undefined) {
      log.error(`verify: no wrangler.toml found in ${projectRoot} or parents; pass --d1 <binding> to bypass`);
      return 2;
    }

    let binding: D1Binding;
    if (wranglerConfigPath !== undefined) {
      const parsed = parseWranglerConfig(wranglerConfigPath);
      try {
        binding = resolveD1Binding(parsed.d1Bindings, d1Config.binding);
      } catch (err) {
        log.error(`verify: ${describeError(err)}`);
        return 2;
      }
    } else {
      // No wrangler config but explicit binding — let wrangler discover the DB itself.
      binding = { binding: d1Config.binding as string, database_name: "", database_id: "", migrations_dir: undefined };
    }

    const remote = d1Config.remote;
    const d1Runner: D1Runner = async (sql) => {
      const wranglerArgs = buildWranglerExecuteArgs({
        binding: binding.binding,
        remote,
        command: sql,
        configPath: wranglerConfigPath,
      });
      const { stdout } = await activeWranglerRunner(wranglerArgs, projectRoot);
      return stdout;
    };
    const displayUrl = `d1:${binding.binding}${remote ? " (--remote)" : " (local)"}`;
    return { binding, remote, runner: d1Runner, wranglerConfigPath, displayUrl };
  }

  // -- uuid values (pre-upgrade data check) ------------------------------------
  // Reads every place the model types `field.uuid` in the --db / --dialect d1 database and
  // reports the stored values the 1.3 write check refuses. Read-only; see lib/uuid-values-check.ts.
  async function runUuidValuesVerify(): Promise<number> {
    if (flags.dialect === "d1" && flags.db !== undefined) {
      log.error(`verify: --db is not used for dialect 'd1' — wrangler.toml owns the connection; pass --d1 <binding> instead`);
      return 2;
    }
    // A --db with no recognised scheme (`./app.db`) is a run error, reported like a failed
    // connection: never an uncaught throw, and the JSON payload still carries it in errors[].
    let scanDialect: UuidScanDialect;
    try {
      scanDialect =
        flags.dialect !== "d1" && (flags.dialect ?? inferDialect(flags.db as string)) === "postgres" ? "postgres" : "sqlite";
    } catch (err) {
      uuidValuesRunError = describeError(err);
      log.error(`verify: ${uuidValuesRunError}`);
      return 1;
    }
    // Every table the model stores rows in: the write check applies to `@unmanaged` tables and
    // tables outside migrate.scope too, and reading them changes nothing.
    const places = uuidPlacesOf(root);

    let report: ReturnType<typeof uuidValuesReport>;
    if (flags.dialect === "d1") {
      const d1 = await openD1();
      if (typeof d1 === "number") return d1;
      const query = async (q: string): Promise<Record<string, unknown>[]> => parseD1Rows(await d1.runner(q));
      try {
        // A database that cannot be reached at all is a run error; anything later is recorded
        // on the place it belongs to.
        await query("SELECT 1 AS ok");
        uuidValueResults = await scanUuidPlaces(places, scanDialect, query);
      } catch (err) {
        uuidValuesRunError = `failed to read ${d1.displayUrl}: ${describeError(err)}`;
        log.error(`verify: ${uuidValuesRunError}`);
        return 1;
      }
      report = uuidValuesReport(uuidValueResults, d1.displayUrl);
    } else {
      // #225, as the schema gate warns: a file inside wrangler's local D1 state is the LOCAL
      // database, so a clean scan of it says nothing about the deployed one.
      if (isWranglerLocalD1StatePath(flags.db as string)) {
        log.warn(
          `verify: --db '${flags.db}' points inside a wrangler local D1 state directory — this ` +
            `reads the LOCAL database, not the deployed one. Use 'verify --uuid-values --dialect d1 --d1 <binding> --remote' ` +
            `to read the deployed D1 database.`,
        );
      }
      let kysely;
      try {
        kysely = await buildKyselyFromUrl(flags.db as string, flags.dialect as Dialect | undefined);
      } catch (err) {
        uuidValuesRunError = describeError(err);
        log.error(`verify: ${uuidValuesRunError}`);
        return 1;
      }
      try {
        const db = kysely.db;
        const query = async (q: string): Promise<Record<string, unknown>[]> =>
          (await sql.raw<Record<string, unknown>>(q).execute(db)).rows;
        await query("SELECT 1 AS ok");
        uuidValueResults = await scanUuidPlaces(places, scanDialect, query);
        report = uuidValuesReport(uuidValueResults, kysely.displayUrl);
      } catch (err) {
        uuidValuesRunError = `failed to read ${kysely.displayUrl}: ${describeError(err)}`;
        log.error(`verify: ${uuidValuesRunError}`);
        return 1;
      } finally {
        try {
          await kysely.close();
        } catch (err) {
          log.warn(`verify: failed to close DB cleanly: ${describeError(err)}`);
        }
      }
    }
    for (const line of report.lines) {
      if (report.failed) log.error(line);
      else say(line);
    }
    if (report.error !== undefined) uuidValuesRunError = report.error;
    return report.failed ? 1 : 0;
  }

  // Shared drift-reporting + exit-code logic for BOTH schema-drift paths (sqlite/
  // postgres via computeDrift, D1 via computeDriftFromActual) — #225 requires the
  // D1 path to feed the SAME reporting, not a forked copy.
  // #292 — the committed reference snapshot is itself checked, and this is the only
  // place in the toolchain that can do it.
  //
  // `meta migrate` diffs metadata against `.metaobjects/migrations/.schema.<dialect>.json`
  // by default (`--from-db` is the documented opt-out), so that file decides what DDL the
  // next migration contains. Nothing verified it. A snapshot gone stale — an interrupted
  // migrate, a rollback, a bad merge resolution — passed `verify` clean and then made the
  // next `migrate --slug` emit DDL that fails at apply (`column ... already exists`), which
  // surfaces as a migration that cannot be applied and a history that cannot be reproduced.
  //
  // THE GATE IS CONDITIONED ON metadata==DB, deliberately, and that is what makes it
  // false-positive-free. The snapshot means "the schema the COMMITTED MIGRATIONS land you
  // in" and it advances at GENERATION time, so between `migrate --slug` and applying that
  // migration the snapshot legitimately leads the database. In exactly that window the
  // metadata↔DB drift is non-empty and this check stays silent; when metadata and the DB
  // agree there is no pending work left to explain a difference, so a snapshot that
  // disagrees is stale, full stop.
  //
  // Keying on the drift result rather than on the migration ledger is the load-bearing
  // choice. A ledger-based "are there unapplied migrations?" test looks equivalent and is
  // not: a project that applies its migrations out of band — psql, a CI step, another
  // tool — has no ledger rows at all, so every migration reads as pending and the gate
  // would silently never fire. That is the same class of defect as the one being fixed.
  //
  // Fails OPEN when there is no snapshot on disk (a project that has never generated one
  // offline is not in an error state) and when the file cannot be read or parsed (that is
  // migrate's error to raise, with its own message, not a drift verdict).
  async function checkCommittedSnapshot(
    actual: SchemaSnapshot,
    dialect: Dialect,
    displayUrl: string,
    governed: GovernedScope,
    // Resolved by the caller and threaded through — see the `verify --db` branch: the same
    // run's flyway filter reads this config too, and `tryLoadConfig` does not cache.
    migrateConfig: ResolvedMigrateConfig,
    // Postgres: the snapshot may hold either spelling of an expression (generated, or
    // Postgres's own from a `baseline --from-db`); the database settles which is equal.
    exprCanonProbe?: ExprCanonProbe,
    // ...and a scratch database, when the run has one, settles it first (the probe is the fallback).
    shadowSchema?: ShadowSchemaSource,
  ): Promise<string[]> {
    if (dialect === "d1") return []; // d1 keeps migrations Wrangler-native; no offline snapshot
    // The migrations dir comes from migrate's OWN precedence (flag > config > default)
    // rather than a re-derivation here, so verify can never look somewhere migrate does
    // not write. Only `outDir` and `format` are consumed; the rest of the resolved config
    // is migrate's business.
    const dir = resolvePath(projectRoot, migrateConfig.outDir);
    let snapshot: SchemaSnapshot | null;
    try {
      snapshot = await readSnapshot(snapshotPath(dir, dialect));
    } catch {
      return [];
    }
    if (snapshot === null) return [];
    if (migrateConfig.format === "flyway") snapshot = withoutFlywayHistory(snapshot);

    // Out-of-scope objects leave BOTH sides of this comparison, and the schema pin
    // comes from the scope decision the DRIFT comparison already made — one door
    // (migrate-ts's `excludeFromSnapshot` + `scopedDiffInputs`), not a fifth
    // hand-rolled copy of the three-part contract. `unmanagedNames` suppresses the
    // actual side only, which is right for the metadata↔DB diff (its expected side
    // is already scoped) but not here: the committed snapshot IS the expected side,
    // and a snapshot written before the scope was declared still carries the other
    // owner's tables. Re-deriving the pin from the snapshot is what left an empty
    // (never-migrated) snapshot reaching `diff`'s whole-database fallback.
    const result = await diff({
      ...scopedDiffInputs(excludeFromSnapshot(snapshot, governed), collectUnmanagedNames(root)),
      actual,
      allow: {},
      // #297 — the SAME pipeline `meta migrate` runs, or this gate answers a different
      // question than the one it reports on. `DiffArgs.dialect` is optional, so omitting
      // it was silently accepted: views fell through to comparing our emitted body
      // against the deparser's (never equal, so permanent drift on Postgres), CHECK
      // constraints were skipped entirely, and SQLite type canonicalization no-opped.
      //
      // Note `unmanagedNames` is NOT restated here: `scopedDiffInputs` above supplies it
      // MERGED with the out-of-scope set, and a second key would silently drop that half.
      dialect,
      ...(exprCanonProbe !== undefined ? { exprCanonProbe } : {}),
      ...(shadowSchema !== undefined ? { shadowSchema } : {}),
    });
    // A view recreated only around a table change matches the snapshot (D3) — not a difference.
    const changes = withoutViewRecreates(result.changes);
    if (changes.length === 0) return [];

    return [
      // `meta migrate --from-db` is NOT the repair: it writes a snapshot only when it has
      // changes to EMIT, so on a database that already matches the metadata it reports
      // "no schema changes / nothing to do", writes nothing, and leaves the stale snapshot
      // exactly as it was — so this gate fails again, identically, with the user having
      // been told everything is in sync. `baseline --from-db` rewrites it unconditionally,
      // which is the whole point of the subcommand.
      `the committed schema snapshot disagrees with ${displayUrl} ` +
        `(${changes.length} difference(s)) — the next 'meta migrate' would emit DDL from it ` +
        `and fail at apply. Re-derive it with ` +
        `'meta migrate baseline --from-db --db <url> --dialect ${dialect}'.`,
      ...summarizeDrift(changes),
    ];
  }

  function reportSchemaDrift(driftResult: DriftResult, ledgerDrift: string[], displayUrl: string): number {
    // #208 §8 — make declared-external objects visible: they are excluded from the
    // drift comparison (computeDrift/computeDriftFromActual thread them out), so
    // annotate them as external (declared) rather than let them vanish silently.
    const externalDeclared = collectUnmanagedNames(root);
    if (externalDeclared.length > 0) {
      say(
        `meta verify — ${externalDeclared.length} object(s) external (declared @unmanaged, managed elsewhere): ${externalDeclared.join(", ")}`,
      );
    }

    // Same reasoning for the per-command scope and for imported metadata: an object
    // excluded either way was NOT checked, and silence would misreport it as
    // checked-and-clean. Shared wording with `meta migrate` — one declaration, one
    // sentence about it — and each object named once (`exclusionNotes`).
    for (const note of exclusionNotes("verify", driftResult.outOfScope, driftResult.importedOutOfScope ?? [])) {
      say(note);
    }

    for (const line of schemaAdvisoryLines(driftResult.advisories)) log.warn(`verify: ${line}`);

    // An old name may be deleted from the model once no database needs it, and only the person
    // knows every database: each run answers for the one it was given.
    for (const u of driftResult.renamedFrom) {
      say(
        `meta verify — @renamedFrom of ${u.item} (${u.key}: ${u.oldName}): ${displayUrl} ` +
          (u.needed ? "still needs it; meta migrate renames it there." : "does not need it."),
      );
    }

    const changes = collapseViewPairs(driftResult.changes);
    schemaDrift = {
      changes: changes.map(toSchemaDriftRow),
      findings: ledgerDrift,
      ...(driftResult.renamedFrom.length > 0 ? { renamedFrom: driftResult.renamedFrom } : {}),
    };
    if (changes.length === 0 && ledgerDrift.length === 0) {
      say(`meta verify — schema in sync with ${displayUrl}.`);
      return 0;
    }

    // The header is conditional: #292's snapshot findings arrive through `ledgerDrift`
    // with the metadata↔DB comparison clean, and announcing "schema drift (0 change(s))"
    // above them would contradict the very check that just passed.
    if (changes.length > 0) {
      log.error(`meta verify — schema drift vs ${displayUrl} (${changes.length} change(s)):`);
      for (const line of summarizeDrift(changes)) log.error(`  ${line}`);
    }
    for (const line of ledgerDrift) log.error(`  ${line}`);
    return 1;
  }

  // -- codegen drift (ADR-0021 D2) -------------------------------------------
  // Gated on --codegen. Regenerates to a temp dir and diffs against the
  // committed output (config outDir / per-target outDirs). Requires a config:
  // without one, there's no committed-output location to diff against, so it
  // errors clearly (exit 2 — a usage/configuration problem, not a drift result).
  async function runCodegenVerify(): Promise<number> {
    if (forgeConfig === undefined) {
      log.error(
        "verify --codegen: no metaobjects.config.ts found (or it is invalid) — " +
          "cannot locate the committed generated output to diff against. " +
          "Run 'meta init' to scaffold one, or run without --codegen.",
      );
      return 2;
    }

    // The identical predicate `meta gen` applies (Task 12b / design §7 open
    // question 3) — a `gen` that committed under a narrowed scope and a
    // `verify --codegen` that regenerates unscoped would disagree about which
    // files should exist, reporting every out-of-scope entity as drift.
    //
    // The same argument governs the SOURCE SET (#340), and it is the reason this
    // resolves its own collection instead of reusing the outer one: `gen` in a
    // sub-project generates from that package's own sources, so a `--codegen` gate
    // that regenerated from the ancestor's wider set would report every file the
    // ancestor contributes as drift — turning the #340 fix into a broken gate. It is
    // re-resolved rather than hoisted because `verify`'s subverbs COMPOSE: `--db` and
    // `--templates` are answering a question about the whole declared collection, and
    // narrowing the outer `root` would silently change what they check.
    const genCollection = await resolveGenCollection(collection, genConfigDir);
    let codegenRoot = root;
    if (genCollection !== collection) {
      try {
        codegenRoot = await loadMemory(genCollection.configDir, {
          ...collectionLoadOptions(genCollection),
          ...configLoadOptions,
          strict: !flags.lax,
        });
      } catch (err) {
        // The second door onto the same strict load, and it must carry the same provenance
        // as the first: the ADR-0009 code, the FILE and json path the message cannot name,
        // and the loader's own remedies. It printed a bare message plus a hand-rolled
        // suggestions read — the half-true rule this file's sibling comment warns about.
        reportLoadError(log, "verify --codegen: failed to load this package's metadata", err);
        return wrongExit;
      }
    }

    // A 1.0 `docs` block configured a command that no longer exists; regenerating without it
    // would check no documentation and pass. Refused before anything is written, as `meta gen`
    // refuses it.
    if (hasLegacyDocsBlock(forgeConfig)) {
      log.error(legacyDocsConfigMessage("meta verify"));
      return 2;
    }
    const config = forgeConfig;
    // The schema page describes the schema `meta gen` would, so it takes this package's settings.
    // A conventions preset that does not resolve fails here as it does in `meta gen`.
    let codegenSchema: SchemaBuildOptions;
    try {
      codegenSchema = schemaBuildOptions(genCollection, config);
    } catch (err) {
      if (!isUnknownSchemaConventionsError(err)) throw err;
      log.error(`verify --codegen: ${err.message}`);
      return 2;
    }
    // The explorer's requirement ledger, built only if the docs site asks for it.
    const requirementLedger = () => requirementPayload(codegenRoot, genCollection);

    // ADR-0064 §4 — locally, a key that still matches the last successful `meta gen` (the
    // loaded model and every generator input) and a manifest whose every file still hashes to
    // its record answer "no drift" without rendering. Never in CI (it renders and compares
    // everything, which is the guard against a key that missed an input), and never with --full.
    // --new-only and --write-advisory-baseline render too: the self-cleanup advisory groups the
    // output by the render's generators, and a baseline must be compared on the same footing.
    if (!flags.full && !flags.newOnly && !flags.writeAdvisoryBaseline && !isCi()) {
      const inputs = withModel(computeGenInputs(genConfigDir, collection, genCollection, {
        entities: [], generators: undefined, strict: false, baseline: "default",
      }), modelHashTree(codegenRoot));
      const verdict = decideVerifyNoDrift(inputs);
      if (verdict.skip) {
        say(
          `meta verify — nothing changed since the last \`meta gen\`, and all ${verdict.recorded.length} ` +
            "generated file(s) match their record (no codegen drift; --full renders and compares).",
        );
        return 0;
      }
    }

    let result;
    try {
      result = await computeCodegenDrift(config, codegenRoot, genConfigDir, genCollection.inScope, genCollection.ownFiles, {
        sourceRoots: sourceRootsOf(genCollection),
        agentSchema: () => codegenSchema === undefined ? undefined : buildAgentSchemaInput(
          codegenRoot,
          config.dialect,
          (m) => log.warn(`verify --codegen: [agent-docs] ${m}`),
          codegenSchema,
          genCollection.migrateDialect !== undefined,
        ),
        schemaSettings: codegenSchema,
        requirementLedger,
        inLedger: genCollection.inLedger,
        imported: genCollection.imported,
      });
      codegenRenderedBy = result.renderedBy;
    } catch (err) {
      log.error(`verify --codegen: regeneration failed: ${describeError(err)}`);
      if (isUnexpectedRuntimeFault(err, genConfigDir)) log.error(UNEXPECTED_FAULT_NOTICE);
      // A model a generator refuses is wrong; any other failure means the check could not run.
      return isModelRefusal(err) ? wrongExit : 1;
    }

    if (result.error !== undefined) {
      log.error(result.error);
      return 2;
    }

    // ADR-0019 Amendment 2: committed output generated under another `wire` setting is drift
    // that regenerating would "fix" by changing the JSON the API writes. Name the setting.
    const stale = result.driftedFiles.length - result.handEditedNames.length -
      result.editedOrphans.length - result.outdatedNotes.length;
    // Only the files that differ are rendered again; a setting that explains those is then
    // confirmed over the complete output. `wire` changes content, never which files exist, so a
    // missing or left-over file means no setting can match and nothing is rendered again.
    if (stale > 0 && result.onlyContentDiffers) {
      const used = codegenRoot.wireFormat;
      const drift = result;
      const outdated = new Set(drift.outdatedNotes);
      const differing = drift.driftedFiles.filter((file) => !outdated.has(file));
      const committed = await matchingWire(used, async (wire) => {
        codegenRoot.wireFormat = wire;
        try {
          const probeArgs: Parameters<typeof computeCodegenDrift> = [
            config, codegenRoot, genConfigDir, genCollection.inScope, genCollection.ownFiles, {
              sourceRoots: sourceRootsOf(genCollection),
              agentSchema: () => buildAgentSchemaInput(codegenRoot, config.dialect, () => {}, codegenSchema, genCollection.migrateDialect !== undefined),
              schemaSettings: codegenSchema,
              requirementLedger,
              inLedger: genCollection.inLedger,
              imported: genCollection.imported,
            },
          ];
          if (!(await generatorsReproduce(differing, drift, ...probeArgs))) return false;
          const probe = await computeCodegenDrift(...probeArgs);
          return probe.error === undefined && probe.driftedFiles.length === probe.outdatedNotes.length;
        } finally {
          codegenRoot.wireFormat = used;
        }
      });
      if (committed !== undefined) {
        log.error(wireDiffersMessage(committed, used));
        return wrongExit;
      }
    }

    // Hand edits are not drift, but they must never be INVISIBLE: a validator weakened
    // inside a generated file used to pass this gate with "every file's generated
    // contribution is current" and nothing else. Reported on every run; fails the build when
    // the run's policy is `fail` (verify.handEdits, or --forbid-hand-edits).
    const handEditExit = reportHandEdits(result.handEdited);
    // Say how much documentation was NOT checked, on the pass and the fail line alike, so a
    // gate that compared two pages of 589 cannot read as one that compared all of them.
    if (result.docsIgnored > 0) {
      say(`meta verify — ${result.docsIgnored} generated documentation page(s) are git-ignored and were not checked.`);
    }
    for (const dir of result.docsIgnoredDirs) {
      say(`meta verify — ${dir}: the repository git-ignores every documentation page generated there, so they were not compared.`);
    }
    if (result.docsIgnoreUnavailable !== undefined) {
      say(`meta verify — git could not say which documentation pages are ignored (${result.docsIgnoreUnavailable}), so every page was checked.`);
    }

    if (result.clean) {
      // Says what it CHECKED, not more. Since 0.24.3 this gate asks whether each file's
      // GENERATED contribution is current — a hand edit `meta gen` preserves is exempt —
      // so "output is in sync with the metadata" claimed a stronger property than it had
      // verified, and did so over a file whose committed content contradicted the model.
      say("meta verify — every file's generated contribution is current (no codegen drift).");
      return handEditExit;
    }

    if (result.outdatedNotes.length > 0) {
      log.error(
        `meta verify — ${result.outdatedNotes.length} generated file(s) carry the note from an earlier ` +
          "version of MetaObjects. Nothing else in the generated code changed. Run 'meta gen' once and commit:",
      );
      for (const file of result.outdatedNotes) log.error(`  ~ ${file}`);
    }
    if (result.driftedFiles.length === result.outdatedNotes.length) return wrongExit;
    log.error(
      `meta verify — codegen drift (${result.driftedFiles.length - result.outdatedNotes.length} file(s) differ from a fresh regen):`,
    );
    for (const line of result.lines) log.error(`  ${line}`);
    // The remedy is PER CONVICTION KIND, not one line for the whole gate. `meta gen`
    // fixes stale generated output; it cannot fix a hand-edited names artifact, because
    // it MERGES the edit and exits 0 — so prescribing it there was the unbreakable loop
    // the hand-edit exemption exists to end, reintroduced for the one file the exemption
    // deliberately excludes. Both lines print when the drift set holds both kinds.
    if (stale > 0) {
      log.error("Run 'meta gen' to regenerate, then commit the result.");
    }
    // A hand-edited orphan is the other kind `meta gen` cannot fix: it deletes an untouched
    // file no generator emits any more, and refuses an edited one.
    if (result.editedOrphans.length > 0) {
      log.error(
        "For the file(s) above that no generator emits any more and that were edited by hand, " +
          "'meta gen' will NOT delete them. Delete each one, or move your edits into a file of " +
          "your own first.",
      );
    }
    if (result.handEditedNames.length > 0) {
      log.error(
        "For the names artifact(s) above, 'meta gen' will NOT help — it preserves a hand " +
          "edit by design. Revert the edit (or delete the file and re-run 'meta gen' to " +
          "re-emit it), and keep constants of your own in a file of your own.",
      );
    }
    return wrongExit;
  }

  /**
   * Print the hand-edit notice, or the failure when the run's policy is `fail`; return its exit
   * code. The policy is the run's flag when one is passed, else `verify.handEdits` in
   * `.metaobjects/config.json`, else `notice` (what a project that predates the key has always had).
   */
  function reportHandEdits(handEdited: readonly string[]): number {
    if (handEdited.length === 0) return 0;
    const policy = handEditPolicy(flags, collection.handEdits);
    const fail = policy.policy === "fail";
    const [header, ...rest] = handEditNotice(handEdited, policy);
    const paths = rest.slice(0, handEdited.length);
    const footer = rest.slice(handEdited.length);
    if (fail) {
      // A failure lists every path: truncating the list a build failed on hides the cause.
      for (const line of [header!, ...paths, ...footer]) log.error(line);
      return wrongExit;
    }
    log.warn(header!);
    warnCapped(paths, flags.limit, { structured });
    for (const line of footer) log.warn(line);
    return 0;
  }

  // -- dependency drift (Task 15, FR-023) --------------------------------------
  // Gated on --deps. Re-resolves each declared dependency exactly as `meta deps
  // check` does — never part of the bare-verify default (it needs the publisher
  // reachable, which CI may not have).
  async function runDepsVerify(): Promise<number> {
    // Read RAW declared specs (never `collection.dependencies`, which is the
    // already-`ResolvedDependency[]` the LOCK produced — it carries no
    // transport info, so it cannot be re-resolved). A project with no
    // config.json at all declares no dependencies.
    let depSpecs: readonly DependencySpec[] = [];
    try {
      const cfg = await loadConfig(join(collection.configDir, DEFAULT_METAOBJECTS_DIR));
      depSpecs = cfg.dependencies;
    } catch {
      depSpecs = [];
    }

    if (depSpecs.length === 0) {
      say("verify --deps: no dependencies declared — nothing to check.");
      return 0;
    }

    let lock: Awaited<ReturnType<typeof readLockOrThrow>>;
    try {
      lock = await readLockOrThrow(collection.configDir);
    } catch (err) {
      log.error(`verify --deps: ${describeError(err)}`);
      return 2;
    }

    const results = await checkDependencies(collection.configDir, depSpecs, lock);
    const failing = results.filter((r) => r.status !== "current");

    for (const r of results) {
      if (r.status === "current") say(formatCheckLine(r));
      else log.error(formatCheckLine(r));
    }

    if (failing.length > 0) {
      log.error(
        `verify --deps: ${failing.length} of ${results.length} dependenc` +
          `${results.length === 1 ? "y" : "ies"} drifted or unresolved (${ERR_DEPENDENCY_UPSTREAM_DRIFT}).`,
      );
      return 1;
    }
    say("verify --deps: every dependency's installed artifact matches the lock.");
    return 0;
  }
}

/**
 * Migration-history ledger reconciliation hook (Unit 3 — not yet built).
 *
 * When the ledger lands, this will read it and report any recorded-but-unapplied
 * migration as drift. Until then it is a deliberate no-op: returning an empty
 * array means "no ledger-derived drift", and crucially it does NOT touch any
 * ledger table (which doesn't exist yet) so a fresh DB never trips on it.
 */
async function reconcileLedger(): Promise<string[]> {
  return [];
}

// Per-kind glyph (+ add / - drop / ~ change) and noun for the drift summary.
// The detail string itself comes from the shared `describeChange`.
const DRIFT_PRESENTATION: Record<Change["kind"], { glyph: string; noun: string }> = {
  "create-table": { glyph: "+", noun: "table" },
  "drop-table": { glyph: "-", noun: "table" },
  "rename-table": { glyph: "~", noun: "table" },
  "rename-constraints": { glyph: "~", noun: "constraint name" },
  "add-column": { glyph: "+", noun: "column" },
  "drop-column": { glyph: "-", noun: "column" },
  "rename-column": { glyph: "~", noun: "column" },
  "change-column-type": { glyph: "~", noun: "column" },
  "change-column-nullable": { glyph: "~", noun: "column" },
  "change-column-default": { glyph: "~", noun: "column" },
  "change-column-identity": { glyph: "~", noun: "column" },
  "change-comment": { glyph: "~", noun: "comment" },
  "alter-sequence": { glyph: "~", noun: "sequence" },
  "add-index": { glyph: "+", noun: "index" },
  "drop-index": { glyph: "-", noun: "index" },
  "add-fk": { glyph: "+", noun: "fk" },
  "drop-fk": { glyph: "-", noun: "fk" },
  "add-check": { glyph: "+", noun: "check" },
  "drop-check": { glyph: "-", noun: "check" },
  "create-view": { glyph: "+", noun: "view" },
  "replace-view": { glyph: "~", noun: "view" },
  "drop-view": { glyph: "-", noun: "view" },
};

/**
 * A changed view is planned as a DROP VIEW / CREATE VIEW pair when it cannot be replaced in
 * place, and a pair reads as a view removed and a different one added. For a drift report it
 * is one change: fold each pair that names the same view into the `~` entry the replaceable
 * case already renders, keeping the reason that says what differs.
 */
export function collapseViewPairs(changes: readonly Change[]): Change[] {
  const key = (schema: string | undefined, name: string): string => `${schema ?? ""}\u0000${name}`;
  const created = new Map<string, Extract<Change, { kind: "create-view" }>>();
  const dropped = new Set<string>();
  for (const c of changes) {
    if (c.kind === "create-view") created.set(key(c.schema, c.view.name), c);
    else if (c.kind === "drop-view") dropped.add(key(c.schema, c.view));
  }
  const out: Change[] = [];
  for (const c of changes) {
    if (c.kind === "create-view" && dropped.has(key(c.schema, c.view.name))) continue;   // folded into its drop
    const make = c.kind === "drop-view" ? created.get(key(c.schema, c.view)) : undefined;
    if (c.kind !== "drop-view" || make === undefined) { out.push(c); continue; }
    out.push({
      kind: "replace-view", view: make.view, status: make.status,
      ...(make.schema !== undefined ? { schema: make.schema } : {}),
      ...(c.restore !== undefined ? { restore: c.restore } : {}),
      ...(make.reason !== undefined ? { reason: make.reason } : {}),
    });
  }
  return out;
}

/** Human-readable one-line-per-change drift summary (table/column/index/fk/view). */
function summarizeDrift(changes: Change[]): string[] {
  return changes.map((c) => {
    const p = DRIFT_PRESENTATION[c.kind];
    return `${p.glyph} ${p.noun} ${describeChange(c)}`;
  });
}

/** One schema difference in the structured payload — the same text the stderr summary prints. */
interface SchemaDriftRow {
  kind: Change["kind"];
  object: string;
  detail: string;
}

/**
 * The schema gate's findings in the structured payload. An adopter whose `verify --db` failed
 * on views could not tell from `--format json` what differed (D3): the payload carried the
 * verdict only. `changes` is the metadata↔database comparison; `findings` are the
 * migration-ledger and committed-snapshot lines, which are text by construction.
 */
interface SchemaDriftSection {
  changes: SchemaDriftRow[];
  findings: string[];
  /** Each `@renamedFrom` entry, and whether this database still needs it. Absent when none. */
  renamedFrom?: readonly RenamedFromUse[];
}

function toSchemaDriftRow(c: Change): SchemaDriftRow {
  return { kind: c.kind, object: DRIFT_PRESENTATION[c.kind].noun, detail: describeChange(c) };
}

// ---------------------------------------------------------------------------
// structured output (--format toon|json)
// ---------------------------------------------------------------------------

/** One gate's verdict. `ran: false` is NOT a pass — it is "not selected". */
interface VerifyGateRow {
  gate: string;
  ran: boolean;
  ok: boolean;
}

/**
 * The hand-edit report for `verify --codegen`: a header with the count, one indented line
 * per path, then how to see an edit. Exported for its test.
 *
 * The recipe regenerates rather than diffing against `.gen-state`, because the snapshot
 * BODIES are gitignored — on a fresh clone or a CI runner only the hashes exist, which
 * prove a file was edited but cannot show the edit. Deleting a generated file and
 * re-running `meta gen` re-emits its pristine generation; git then shows the difference.
 */
/** A `wire` setting as the block that declares it in `.metaobjects/config.json`. */
export function wireBlock(wire: WireFormat): string {
  return `"wire": { "${WIRE_KEY_DECIMALS}": "${wire.decimals}", "${WIRE_KEY_NULL_MEMBERS}": "${wire.nullMembers}", "${WIRE_KEY_DURATIONS}": "${wire.durations}" }`;
}

/**
 * ADR-0019 Amendment 2: the other `wire` setting under which `reproduces` says the generators
 * write the committed output exactly, or `undefined` when none does. Probes decimals {native,
 * string} x nullMembers {native, emit, omit} x durations {native, iso}, skipping the setting this
 * run used.
 */
export async function matchingWire(
  used: WireFormat,
  reproduces: (wire: WireFormat) => Promise<boolean>,
): Promise<WireFormat | undefined> {
  for (const decimals of WIRE_DECIMALS) {
    for (const nullMembers of WIRE_NULL_MEMBERS) {
      for (const durations of WIRE_DURATIONS) {
        if (decimals === used.decimals && nullMembers === used.nullMembers && durations === used.durations) continue;
        const wire: WireFormat = { decimals, nullMembers, durations };
        if (await reproduces(wire)) return wire;
      }
    }
  }
  return undefined;
}

/** The verify failure for committed output that another `wire` setting reproduces. */
export function wireDiffersMessage(committed: WireFormat, used: WireFormat): string {
  return (
    `The committed output was generated with ${wireBlock(committed)}; this run used ${wireBlock(used)} ` +
    "(.metaobjects/config.json; each key defaults to native). Do not regenerate: that changes the JSON " +
    "your API writes for decimals, durations or a value object's null members. Declare " +
    `${wireBlock(committed)} in .metaobjects/config.json, and 'meta gen' and 'meta verify --codegen' both read it.`
  );
}

/** Where a run's hand-edit policy came from: a flag on this run, the project's config, or neither. */
export type HandEditPolicySource = "--forbid-hand-edits" | "--allow-hand-edits" | "config" | "default";

/** The hand-edit policy one `meta verify --codegen` run applies, and what decided it. */
export function handEditPolicy(
  flags: Pick<VerifyFlags, "forbidHandEdits" | "allowHandEdits">,
  configured: HandEditsPolicy | undefined,
): { policy: HandEditsPolicy; source: HandEditPolicySource } {
  if (flags.forbidHandEdits) return { policy: "fail", source: "--forbid-hand-edits" };
  if (flags.allowHandEdits) return { policy: "notice", source: "--allow-hand-edits" };
  if (configured !== undefined) return { policy: configured, source: "config" };
  return { policy: "notice", source: "default" };
}

const HAND_EDITS_KEY = `"verify": { "handEdits": … } in .metaobjects/config.json`;

/**
 * The hand-edit report: a header, one line per file, then how to see an edit and the two ways
 * forward — drop it (the change belongs in the metadata) or keep it on purpose.
 */
export function handEditNotice(
  paths: readonly string[],
  run: { policy: HandEditsPolicy; source: HandEditPolicySource },
): string[] {
  const n = `${paths.length} generated file(s) carry hand edits`;
  let header: string;
  switch (run.source) {
    case "--forbid-hand-edits":
      header = `meta verify — ${n}, and --forbid-hand-edits is set:`;
      break;
    case "--allow-hand-edits":
      header = `meta verify — ${n} (notice — --allow-hand-edits is set, so this run does not fail on them):`;
      break;
    case "config":
      header = run.policy === "fail"
        ? `meta verify — ${n}, and verify.handEdits is "fail" in .metaobjects/config.json:`
        : `meta verify — ${n} (notice — verify.handEdits is "notice" in .metaobjects/config.json, so this does not fail the build):`;
      break;
    default:
      header = `meta verify — ${n} (notice — 'meta gen' preserves them by design; does not fail the build — ` +
        `set "verify": { "handEdits": "fail" } in .metaobjects/config.json, or pass --forbid-hand-edits, to make it):`;
  }
  const keep = run.policy === "fail"
    ? `To keep an edit on purpose: pass --allow-hand-edits for one run, or set "handEdits": "notice" (${HAND_EDITS_KEY}).`
    : `To keep an edit on purpose: nothing to do while hand edits are a notice; a project that wants them to fail sets "handEdits": "fail" (${HAND_EDITS_KEY}).`;
  return [
    header,
    ...paths.map((p) => `  ${p}`),
    "To see an edit: delete the file and run 'meta gen' (it re-emits the pristine generation), " +
      "then 'git diff -R -- <file>' shows the edit and 'git checkout -- <file>' restores it.",
    "To drop an edit: delete the file, run 'meta gen' and commit the regenerated file; if the edit " +
      "changed a rule the model declares (a length, a range, a required field), make that change in " +
      "the metadata instead, so the database and every port follow it.",
    keep,
  ];
}

/** The flag that selects each gate, for the "not run" note. `requirements` always runs. */
const GATE_SELECTOR: Record<string, string> = {
  templates: "--templates",
  schema: "--db <url>",
  codegen: "--codegen",
  deps: "--deps",
  replay: "--replay",
};

/**
 * One line naming every gate this run did NOT run, each with the flag that selects it —
 * undefined when every gate ran. Exported for its test.
 */
export function notRunNote(
  gates: readonly VerifyGateRow[],
  opts: { bare?: boolean; uuidValues?: boolean } = {},
): string | undefined {
  const skipped = gates.filter((g) => !g.ran);
  if (skipped.length === 0) return undefined;
  const named = skipped.map((g) => {
    // Under --uuid-values the --db connection serves that scan alone, so naming --db as the
    // schema gate's selector would tell the reader to pass a flag they already passed.
    const flag = opts.uuidValues === true && g.gate === "schema"
      ? "a separate 'meta verify --db <url>' run"
      : GATE_SELECTOR[g.gate];
    return flag !== undefined ? `${g.gate} (${flag})` : g.gate;
  });
  const tail = opts.bare === true
    ? " — a bare 'meta verify' runs the codegen and template gates (plus the requirement ledger); " +
      "name each gate to run it"
    : "";
  return `meta verify — not run: ${named.join(", ")}${tail}`;
}

/**
 * Format one `Diagnostic` as a printed TEXT line. Named `formatDiagnostic`, not
 * `fmt`: `fmt` is this command's OUTPUT FORMAT parameter, and a shadow of it
 * anywhere near this code is how a structured run quietly reverts to text.
 * Shared by the requirement gate/lint AND the overlay lint — every advisory or
 * gate pass that speaks in `Diagnostic` prints it identically.
 */
function formatDiagnostic(d: Diagnostic): string {
  return `  ${d.code}${d.path !== undefined ? ` [${d.path}]` : ""}: ${d.message}`;
}

/** Project a requirement diagnostic into a payload row. */
function toDiagnosticRow(d: Diagnostic, source: "gate" | "lint"): AdvisoryDiagnosticRow {
  return {
    code: d.code,
    // "" rather than omitted: a tabular encoder (TOON) needs every row to carry the
    // same keys, and an absent column would silently shift the rest.
    path: d.path ?? "",
    severity: d.severity,
    source,
    message: d.message,
  };
}

/**
 * What `--format json|toon` puts on stdout.
 *
 * The rule this shape is built to keep: **anything not represented here is
 * STATED, not silently dropped.** A half-payload that looks complete is the very
 * defect being fixed — an agent read a run carrying 233 advisory findings as "all
 * green across the board", because the findings were on stderr as text and the
 * payload mentioned none of them.
 *
 * So: every gate's verdict, every advisory finding (uncapped), and an explicit
 * `notRepresented` list naming what stays on stderr as text.
 */
function buildVerifyPayload(input: {
  gates: VerifyGateRow[];
  exitCode: number;
  requirements: AdvisorySection<RequirementDiagnosticRow>;
  requirementCounts: RequirementCounts | undefined;
  requirementLedger?: RequirementLedgerRow[] | undefined;
  /** `meta gen`'s "requirements and no tests" advisory, when it stands. */
  requirementTestsAdvice?: string;
  antiPatterns: AdvisorySection<AdvisoryFindingRow>;
  overlays: AdvisorySection<AdvisoryDiagnosticRow>;
  names: AdvisorySection<AdvisoryDiagnosticRow>;
  deprecations: AdvisorySection<AdvisoryDiagnosticRow>;
  fields: AdvisorySection<AdvisoryDiagnosticRow>;
  /** Old names no tool here renames (ADR-0076): never affects the exit code. */
  renames: AdvisorySection<AdvisoryDiagnosticRow>;
  /** The business-rules gate (ADR-0066), only when the model declares operations or transitions. */
  rules?: AdvisorySection<AdvisoryDiagnosticRow>;
  rulesCounts?: RulesSummary;
  /** The model-rules gate, only when a provider registers a whole-model rule. */
  modelRules?: AdvisorySection<AdvisoryDiagnosticRow>;
  modelRulesCounts?: ModelRulesSummary;
  /** What the schema gate found, when it compared anything. */
  schemaDrift?: SchemaDriftSection;
  /** What the uuid-values scan found, one row per field.uuid place, when it ran. */
  uuidValues?: readonly UuidColumnResult[];
  /** Gates that could not run at all (an unreachable database) — failures, not drift. */
  errors?: readonly { gate: string; error: string }[];
}): Record<string, unknown> {
  const ran = input.gates.filter((g) => g.ran);
  const failed = ran.filter((g) => !g.ok);
  const errors = input.errors ?? [];
  const drifted = failed.filter((g) => !errors.some((e) => e.gate === g.gate));
  const parts: string[] = failed.length === 0
    ? [`${ran.length} gate(s) ran, all clean`]
    : [
        ...(drifted.length > 0
          ? [`${drifted.length} of ${ran.length} gate(s) failed (${drifted.map((g) => g.gate).join(", ")})`]
          : []),
        ...(errors.length > 0
          ? [`${errors.length} gate(s) could not run (${errors.map((e) => e.gate).join(", ")})`]
          : []),
      ];
  if (input.antiPatterns.status === "ran" && input.antiPatterns.total > 0) {
    // "advisory", not "anti-pattern": the section also carries unindexed foreign keys, a
    // missing baseUrl and the other non-scanner rows — `help` breaks the count down by kind.
    parts.push(`${input.antiPatterns.total} advisory finding(s)`);
  }
  if (input.requirements.total > 0) {
    parts.push(`${input.requirements.total} requirement diagnostic(s)`);
  }
  if (input.overlays.status === "ran" && input.overlays.total > 0) {
    parts.push(`${input.overlays.total} overlay authoring finding(s)`);
  }
  if (input.names.status === "ran" && input.names.total > 0) {
    parts.push(`${input.names.total} name authoring finding(s)`);
  }
  if (input.deprecations.status === "ran" && input.deprecations.total > 0) {
    parts.push(`${input.deprecations.total} deprecated-reference finding(s)`);
  }
  if (input.fields.status === "ran" && input.fields.total > 0) {
    parts.push(`${input.fields.total} field authoring finding(s)`);
  }
  if (input.renames.status === "ran" && input.renames.total > 0) {
    parts.push(`${input.renames.total} rename finding(s)`);
  }
  const rulesTotal = input.rules?.total ?? 0;
  if (rulesTotal > 0) {
    parts.push(`${rulesTotal} rules finding(s)`);
  }
  const modelRulesTotal = input.modelRules?.total ?? 0;
  if (modelRulesTotal > 0) {
    parts.push(`${modelRulesTotal} model-rules finding(s)`);
  }

  const help: string[] = errors.map((e) =>
    `the ${e.gate} gate could not run, which is not drift: ${e.error} — fix the connection and re-run`);
  if (drifted.some((g) => g.gate === "schema") && input.schemaDrift !== undefined) {
    help.push(
      `the schema gate's differences are in schemaDrift — changes[] (metadata vs database, one row per change) and findings[] (migration ledger and committed snapshot)`,
    );
  }
  if (drifted.some((g) => g.gate === "uuid-values") && input.uuidValues !== undefined) {
    help.push(
      `the uuid-values scan's findings are in uuidValues[] — one row per field.uuid place, with its status, a reason for each place not read, the count of stored values that are not canonical uuids and up to ${UUID_SAMPLE_LIMIT} of them; rewrite them to canonical uuids or declare the field field.string`,
    );
  }
  if (drifted.some((g) => g.gate !== "schema" && g.gate !== "uuid-values")) {
    help.push(
      `the failing gate's drift DETAIL is printed as text on stderr — this payload carries the verdict only`,
    );
  }
  if (input.antiPatterns.total > 0) {
    help.push(...advisoryHelpLines(input.antiPatterns.rows));
  }
  if (input.overlays.total > 0) {
    help.push(
      `${input.overlays.total} unflagged cross-file redeclaration(s) — see overlays.rows[]; add overlay: true so a renamed or removed target fails loudly instead of silently becoming a new object`,
    );
  }
  if (input.names.total > 0) {
    help.push(
      `${input.names.total} node name(s) containing whitespace — see names.rows[]; rename each node, and pin @column on a field whose physical column must keep its name`,
    );
  }
  if (input.deprecations.total > 0) {
    help.push(
      `${input.deprecations.total} reference(s) to a deprecated node — see deprecations.rows[]; each names the deprecated target and, where declared, its replacement`,
    );
  }
  if (input.fields.total > 0) {
    help.push(
      `${input.fields.total} field authoring finding(s) — see fields.rows[]; each names a reference identity listing a field its object lacks, a field name declared twice in one children list, an unlinked copy of another field, or differing @maxLength for one field name`,
    );
  }
  if (input.renames.total > 0) {
    help.push(
      `${input.renames.total} rename(s) with something left to do by hand — see renames.rows[]; each names an old name MetaObjects does not change where it is used: another store, stored JSON, or a permission already granted`,
    );
  }
  if (rulesTotal > 0) {
    help.push(
      `${rulesTotal} business-rules finding(s) — see rules.rows[]; each names a lifecycle state or transition nothing can reach, a lifecycle that cannot move, or a permission name the model derived instead of declaring`,
    );
  }
  if (modelRulesTotal > 0) {
    help.push(
      `${modelRulesTotal} model-rules finding(s) — see modelRules.rows[]; each comes from a whole-model rule a provider registered, and its code says which`,
    );
  }
  if (input.requirementTestsAdvice !== undefined) help.push(input.requirementTestsAdvice);
  if (
    failed.length === 0 &&
    input.requirementTestsAdvice === undefined &&
    rulesTotal === 0 &&
    modelRulesTotal === 0 &&
    input.antiPatterns.total === 0 &&
    input.requirements.total === 0 &&
    input.overlays.total === 0 &&
    input.names.total === 0 &&
    input.deprecations.total === 0 &&
    input.fields.total === 0
  ) {
    help.push("no drift and nothing advisory to answer — nothing to do");
  }

  return {
    verify: input.gates,
    ...(errors.length > 0 ? { errors } : {}),
    exitCode: input.exitCode,
    summary: parts.join("; "),
    help,
    antiPatterns: input.antiPatterns,
    requirements: input.requirements,
    overlays: input.overlays,
    names: input.names,
    deprecations: input.deprecations,
    fields: input.fields,
    renames: input.renames,
    ...(input.rules !== undefined ? { rules: input.rules } : {}),
    ...(input.rulesCounts !== undefined ? { rulesCounts: input.rulesCounts } : {}),
    ...(input.modelRules !== undefined ? { modelRules: input.modelRules } : {}),
    ...(input.modelRulesCounts !== undefined ? { modelRulesCounts: input.modelRulesCounts } : {}),
    ...(input.requirementCounts !== undefined ? { requirementCounts: input.requirementCounts } : {}),
    ...(input.requirementLedger !== undefined ? { requirementLedger: input.requirementLedger } : {}),
    ...(input.schemaDrift !== undefined ? { schemaDrift: input.schemaDrift } : {}),
    ...(input.uuidValues !== undefined ? { uuidValues: input.uuidValues } : {}),
    // The honest boundary. Everything named here is REACHABLE — it is printed as
    // text on stderr — but it is not in this document, and a reader must not have
    // to discover that by its absence.
    notRepresented: [
      "per-gate drift detail for every gate but schema (which template variable drifted, which generated file differs, which migration failed to replay) — printed as text on stderr; this payload carries each gate's pass/fail verdict, and the schema gate's differences in schemaDrift",
      "the loader's own warnings and the agent-context/manifest advisories — printed as text on stderr",
    ],
  };
}

/** An FK whose target is not a unique key, refused by name on every `--db` path. */
function refuseFkTarget(err: Error): number {
  log.error(`verify: ${err.message}`);
  log.error("verify: declare an identity.secondary on the target entity with exactly the referenced fields, or reference its primary key");
  log.error("verify: if the database already holds a unique index there that the metadata does not declare, set migrate.foreignKeyTargets to \"warn\" in .metaobjects/config.json");
  return 1;
}

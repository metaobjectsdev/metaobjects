import { withLightReactImports } from "./light-react-imports.js";
import { CodegenError } from "./errors.js";
import type { SchemaBuildSettings } from "@metaobjectsdev/migrate-ts";
import { join, relative, resolve, isAbsolute, dirname, sep } from "node:path";
import { warnMissingPromptGenerators } from "./prompt-generator-gate.js";
import { runEmitsEntityModule, runEmitsHonoRoutes, runEmitsQueries, runEmitsRestRoutes, runEmitsUiTier, runRoutesExpose } from "./ui-tier-gate.js";
import { warnRetiredCodegenAttrs } from "./retired-codegen-attrs.js";
import { warnFlattenedJsonNames } from "./flattened.js";
import { removeTree, removeTreeAtExit, scratchRoot, sweepDeadProcessDirs } from "./scratch-dir.js";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { existsSync, readFileSync } from "node:fs";
import type { MetaData, MetaObject } from "@metaobjectsdev/metadata";
import {
  isMetaRoot, isMetaObject, refTarget,
  FIELD_SUBTYPE_TIMESTAMP, FIELD_ATTR_FILTERABLE,
  FIELD_SUBTYPE_OBJECT, FIELD_SUBTYPE_MAP, FIELD_ATTR_OBJECT_REF,
  OBJECT_SUBTYPE_VALUE, TYPE_SOURCE, SOURCE_ATTR_PARAMETER_REF,
  TYPE_TEMPLATE, TEMPLATE_ATTR_PAYLOAD_REF, TEMPLATE_ATTR_RESPONSE_REF,
  composeRegistry, coreProviders, physicalNamingOf,
} from "@metaobjectsdev/metadata";
import { assertNoCollectionNameCollisions } from "./naming/collection-name-collision.js";
import { NameClaims } from "./naming/name-claims.js";
import { dbEmittingObjects, missingDialectMessage } from "./db-emitting.js";
import { generatableObjects, hasAnyRdbSource, isReport } from "./source-detect.js";
import { servesReadApi } from "./api-surface.js";
import { tenantScopedClassOf } from "./service-tenancy.js";
import { providesOf, removedGeneratorMarkers, REMOVED_GENERATOR_MARKERS, undeclaredProvides, type Generator, type GenContext, type EmittedFile, type RunOutputFile } from "./generator.js";
import type { MetaobjectsGenConfig } from "./metaobjects-config.js";
import { normalizeConfig, assertCodegenDialect, DEFAULT_TARGET_NAME } from "./metaobjects-config.js";
import type { ResolvedTarget } from "./import-path.js";
import { buildPkMap } from "./pk-resolver.js";
import { buildRelationMap } from "./relation-resolver.js";
import { makeRenderContext } from "./render-context.js";
import { sweepOrphans, type OrphanJob } from "./orphan-sweep.js";
import { refusedOrphanMessage } from "./reconcile-orphans.js";
import { effectivePackage } from "./docs-paths.js";
import {
  decideAndWrite,
  lacksMergeBase,
  previewWriteStatus,
  hasHashManifest,
  listGeneratedPaths,
  loadEngineVersion,
  saveEngineVersion,
  recordGeneratedProvenance,
  withManifestBatch,
  listGeneratedProvenance,
  type GeneratedProvenance,
  type WriteResult,
  type MergeStrategy,
  type BaselineMode,
  type DecideAndWriteOpts,
  type HandEdits,
} from "./overwrite-policy.js";
import {
  stableNameIndex, warnUnsatisfiedRequires, warnMixedApiFrameworks, warnLibrarySelectionMismatch,
} from "./catalog-gates.js";
import { generatorsOffNote, generatorsOffUnmatchedWarning, partitionGeneratorsOff } from "./generators-off.js";
import { libraryManifests, splitLayerToken } from "@metaobjectsdev/metadata/library";
import { generatorRegistry, type GeneratorRegistryEntry } from "./generator-registry.js";
import { IAM_POLICY_STABLE_NAME } from "./iam-policy-walk.js";
import { DOCS_TARGET_NAME, docsRunFacts, onceAgentSchema, type DocsRunFacts } from "./docs-run.js";
import type { AgentSchemaInput } from "./generators/agent-schema-input.js";

/** JS-identifier-shape only. Prevents filesystem traversal when metadata comes
 *  from untrusted sources (e.g. MCP). Mirrors the guard in legacy generate.ts. */
const VALID_ENTITY_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** The owner the run-wide orphan cleanup reports under: it acts for the run, not for one
 *  generator. */
const RUN_WIDE_SWEEP = "meta gen";

function isNestedIn(path: string, dir: string): boolean {
  const rel = relative(dir, path);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}


/** What JavaScript writes for an object turned into text without a `toString` of its own. */
const STRINGIFIED_OBJECT = "[object Object]";
/** {@link STRINGIFIED_OBJECT} anywhere but as the exact quoted string literal. */
const STRINGIFIED_OBJECT_RE = /(?<!")\[object Object\](?!")/;

/**
 * True when a string value the model declares contains `text`, so output carrying it may be
 * the model's own prose (an `@description`, a requirement counterexample). Walks every node's
 * own attrs (ADR-0039: each node is visited, so an inherited value is read on its declaring node).
 */
function modelMentions(node: MetaData, text: string): boolean {
  for (const value of node.ownAttrs().values()) {
    if ((typeof value === "string" ? value : (JSON.stringify(value) ?? "")).includes(text)) return true;
  }
  return node.ownChildren().some((child) => modelMentions(child, text));
}

export interface RunGenOpts {
  config: MetaobjectsGenConfig;
  metadata: MetaData;
  /** Optional whitelist of entity names. */
  entityFilter?: string[];
  /** Overwrite strategy passed to decideAndWrite. Defaults to "overwrite". */
  mergeStrategy?: MergeStrategy;
  /** Project root (used to derive the .gen-state/ snapshot directory and to
   *  key snapshots by project-relative output path). When omitted, falls back
   *  to process.cwd(). */
  projectRoot?: string;
  /** Override the snapshot directory location. Defaults to
   *  `<projectRoot>/.metaobjects/.gen-state/`. */
  genStateDir?: string;
  /** First-time-on-existing-file behavior. Defaults to "default" (write-if-
   *  different). "fresh" → overwrite and re-baseline (the `--baseline=fresh`
   *  CLI flag). */
  baseline?: BaselineMode;
  /**
   * Rebuilds the last generated output, by absolute path, for a machine with no snapshot
   * bodies (a fresh clone, CI). Called at most once, and only when a hand-edited file would
   * otherwise be refused for want of a merge base. Each text is used only if it hashes to
   * the committed manifest's record for that file; `undefined`, a missing path or any other
   * text leaves the refusal as it is. The CLI supplies it (it needs git and the loader).
   */
  rebuildMergeBase?: () => Promise<ReadonlyMap<string, string> | undefined>;
  /**
   * Preview only — render and report, touching NOTHING on disk (no output files,
   * no `.gen-state/` snapshot). Backs `meta gen --dry-run`.
   *
   * Until 0.21.x the flag existed only in the CLI's *display* object and was never
   * passed here, so `--dry-run` wrote every file exactly like a real run — while the
   * website, `meta init`'s next-steps and the CLI help all called it "preview without
   * writing". A fresh adopter found it by deleting a generated file, running
   * `--dry-run`, and watching it reappear.
   */
  dryRun?: boolean;
  /**
   * The catalog the `requires` / api-framework gates check against.
   *
   * Injected because the COMPOSITION lives in the CLI: `codegen-ts` cannot import its
   * own dependents, so it cannot see the react and tanstack registry slices. Defaults
   * to this package's own slice, which keeps a programmatic embedder that never
   * composes correct — it simply has nothing to say about client-tier generators.
   */
  catalog?: Record<string, GeneratorRegistryEntry>;
  /**
   * Output scope — an object is generated only when this predicate returns true
   * for its fully-qualified name (`obj.resolutionKey()`, `<package>::<name>`).
   * Intersects with `entityFilter`: both must pass. Absent ⇒ every object is
   * in scope (byte-identical to a project with no `scope` declared).
   *
   * The collection metadata always loads in FULL regardless of this predicate —
   * scope filters OUTPUT, never input (design §4.3). So an in-scope object may
   * reference an out-of-scope one (an FK target, a relationship `@objectRef`, a
   * projection's base) and resolve perfectly at load time, while the code
   * emitted FOR the in-scope object still imports/names a symbol that was never
   * generated. This is left silent by design, not auto-widened: the adopter
   * declared the scope precisely because something else (another consumer,
   * another codegen run) owns those objects, and the reference is real. Warning
   * on it correctly would require walking every reference kind (identity.reference,
   * every relationship.* @objectRef, projection extends bases, field.object
   * @objectRef) FQN-resolved against the SAME scope — genuinely new machinery,
   * not a fit for the existing `warnings: string[]` channel at this seam. If an
   * adopter hits it, the failure is a plain compiler error in the generated
   * code (an unresolved import) — loud, at build time, not silent at runtime.
   *
   * Deliberately a PLAIN PREDICATE, not the `include`/`exclude` pattern strings
   * `@metaobjectsdev/sdk`'s `scope.ts` compiles. `codegen-ts` must not depend on
   * `@metaobjectsdev/sdk` — the dependency runs the other way (`cli` depends on
   * both) — so it cannot import `matchesScope`/`CompiledScope` itself. The
   * design's "package patterns, never a predicate function" rule (§4.3 of the
   * metadata-source-resolution design doc) governs CONFIG SURFACES that must
   * port identically to a `pom.xml` / `metaobjects.config.yaml` in every
   * language port; it says nothing about internal plumbing between two
   * TypeScript packages in this one repo. Do not "fix" this into a config
   * shape — `cli`'s `gen`/`verify` commands are the only callers, and a
   * `Collection` already exposes exactly this predicate as `inScope`, which
   * they pass straight through.
   */
  scope?: ((fqn: string) => boolean) & { excluded?: (fqn: string) => boolean };
  /** Is this object a dependency's (`Collection.imported`)? Such an object is not the
   *  project's own: a model holding only those still runs its generators. */
  imported?: (fqn: string) => boolean;
  /**
   * FR-023 — which requirements are this project's ledger, read with `<package>::<path>`
   * (`Collection.inLedger`, passed straight through like `scope`). Threaded onto
   * `GenContext.inLedger`. Undefined ⇒ every loaded requirement.
   */
  inLedger?: (fqn: string) => boolean;
  /**
   * FR-023 §4.3 — the collection's own source files (`Collection.ownFiles`; never
   * a dependency's snapshot artifact), threaded onto `GenContext.sourceFiles` for
   * `sharedModelFile()`'s default `files` selection. The CLI's `gen` command
   * always passes `genCollection.ownFiles`; a programmatic caller that never
   * wires `sharedModelFile()` (or always passes that generator's own `files`
   * option explicitly) can omit this with no behavior change elsewhere.
   */
  sourceFiles?: readonly string[];
  /**
   * Checks every file this run emitted before any of it is written or compared, and returns
   * one problem per file that fails (empty when all pass). A non-empty result fails the run
   * and writes nothing. The CLI passes a parse check of emitted TypeScript
   * (`emittedTypeScriptProblems`), because neither the three-way merge, the zero-write regen
   * nor `verify --codegen` reads the output as code: a generator that emits text that does
   * not parse passed all three. codegen-ts carries no parser at runtime, so the caller that
   * has one supplies it.
   */
  checkEmitted?: (files: readonly { fullPath: string; content: string; generatedBy: string }[]) => string[];
  /**
   * The collection's metadata source directories, with each dependency artifact's directory,
   * threaded onto `GenContext.sourceRoots` for a generator that runs a loader of its own over
   * whole directories (`docsSiteFile()`). The CLI's `gen` command always passes them.
   */
  sourceRoots?: readonly string[];
  /**
   * Builds the physical schema `agent/schema.md` describes, with the project's dialect and
   * column naming. codegen-ts cannot build it (the schema builder is `migrate-ts`'s), so the
   * caller that can supplies it; the runner calls it at most once, and only when a generator
   * asks (`ctx.docs.agentSchema`). Absent: `agentDocsFile()` writes the model-only
   * `agent/schema.md` built from the docs view, and the view's physical storage facts stay null.
   */
  agentSchema?: () => AgentSchemaInput | undefined;
  /** Threaded onto `GenContext.schemaSettings`; see there. */
  schemaSettings?: SchemaBuildSettings;
  /**
   * Narrow this run to the declared generators with these stable names (`meta gen
   * --generators docs,api-docs`). Only the generators named run; every run-level fact (the
   * markers aggregated across the suite, the docs cross-links, the selection audits) is still
   * read from the WHOLE declared list, so a narrowed run writes what a full run writes for
   * those generators. A name no declared generator carries is refused: a narrowing never adds
   * a generator (ADR-0034 Amendment 9). See {@link declaredGeneratorNames}.
   */
  generatorNames?: readonly string[];
  /**
   * The real project directory, threaded onto `GenContext.inputRoot` for a generator that
   * READS the project's own files (the nearest `package.json`, a version file, anything an
   * owned generator resolves against the project). Defaults to `projectRoot`, and for
   * `meta gen` the two are the same directory.
   *
   * They differ for `meta verify --codegen`, which regenerates into a throwaway tree:
   * `projectRoot` is that tree, because output paths, gen-state and the import paths a
   * generator computes between an output directory and the project are all keyed under it,
   * and this is the project the tree mirrors. Without it a generator that reads the
   * project reads an empty temp directory, and the drift gate reports a difference `meta
   * gen` would never produce.
   */
  inputRoot?: string;
  /**
   * FR-043 §6 — the project's shipped-library selection TOKENS (`Collection.libraries`,
   * e.g. `["ai", "ai/db"]`), resolved to manifests and threaded onto
   * `GenContext.libraries`, and read by the post-selection audit.
   *
   * Omitted means the caller never said; `[]` means it looked and this project opted
   * into none. The two differ for a generator keying on a library anchor — see
   * `GenContext.libraries`.
   */
  libraries?: readonly string[];
  /**
   * The requirement ledger as `meta verify --format json` states it, threaded onto
   * `GenContext.requirementLedger` for the docs site's model explorer. codegen-ts cannot
   * compute it (the requirement gate is the CLI's), so the caller that can supplies it; the
   * runner calls it at most once, and only when a generator asks. Absent: the explorer
   * shows no ledger.
   */
  requirementLedger?: () => unknown;
  /**
   * Directories inside `projectRoot` that stand in for output directories OUTSIDE the real
   * project. `meta verify --codegen` regenerates into a temp tree and moves an out-of-tree
   * target into a slot under it; a file written there is treated as outside the project, as
   * `meta gen` treats the real one: written, never recorded, and absent from `ctx.runOutput`.
   */
  untrackedOutDirs?: readonly string[];
}

export interface RunGenResult {
  files: WriteResult[];
  warnings: string[];
  /** Subset of `files` with status "conflict" — surfaced separately so the
   *  CLI can print the end-of-run summary. */
  conflicts: WriteResult[];
  /**
   * Where this run discards hand edits (`Generator.handEdits: "overwrite"`): the absolute
   * paths emitted by a generator that says so. `verify --codegen` reads it to tell a hand
   * edit `meta gen` keeps from one it replaces.
   */
  handEditsOverwrite?: { paths: ReadonlySet<string> };
  /**
   * The absolute paths emitted by a generator that declares its files are meant to be
   * filled in by a person (`Generator.handFilled`). `verify --codegen` reads it so the
   * hand-edit rule does not judge an edit to one: writing the body IS the instruction.
   */
  handFilledPaths?: ReadonlySet<string>;
  /** The jobs the orphan sweep ran (or, on a dry run, would run) with, so a caller can
   *  classify an orphan by `orphanVerdict` exactly as the sweep does. */
  orphanSweepJobs?: readonly OrphanJob[];
  /** On a dry run only: every rendered file's absolute path and content, so a caller can
   *  compare the output with disk in memory (`verify --codegen`, ADR-0064) with no temp tree. */
  rendered?: ReadonlyMap<string, string>;
  /** On a dry run only: every rendered file's absolute path and the generator that rendered it
   *  (its implementation name), so a caller can group the output by category. */
  renderedBy?: ReadonlyMap<string, string>;
  /** The absolute paths this run wrote outside the project root. The manifest records none of
   *  them, so the stored skip key lists them and a later skip needs each to exist (ADR-0064). */
  outsidePaths?: readonly string[];
  /** True when the orphan sweep kept an edited orphan. Such a run is incomplete: it stores no
   *  skip key, so the next run repeats the warning (ADR-0064). */
  sweepRefused?: boolean;
}

/**
 * codegen-ts's own published version, for the #232 gen-state engine stamp. Read from
 * this package's package.json (one level above `dist/` or `src/`); undefined when it
 * can't be resolved (e.g. inside a compiled standalone binary with no on-disk
 * package.json) — the stamp is informational, so an unknown version simply skips it.
 */
function engineVersion(): string | undefined {
  try {
    const pkgPath = join(dirname(fileURLToPath(import.meta.url)), "..", "package.json");
    const pkg = JSON.parse(readFileSync(pkgPath, "utf-8")) as { version?: unknown };
    return typeof pkg.version === "string" ? pkg.version : undefined;
  } catch {
    return undefined;
  }
}

/** The release in which `$apiPrefix` left the generated entity descriptor. */
const BASE_URL_MOVE_VERSION = "0.25.0";

/** `N.N.N` only. Anything else — a prerelease tag, a sentinel — is deliberately unordered. */
function orderable(v: string | undefined): [number, number, number] | undefined {
  if (v === undefined) return undefined;
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(v);
  return m === null ? undefined : [Number(m[1]), Number(m[2]), Number(m[3])];
}

/** True when `a` sorts strictly before `b` under `[major, minor, patch]` order. The
 *  shared comparison the two "did we just cross a release boundary" predicates below
 *  reduce to once both sides are `orderable()` — their SILENCE rules (what makes a
 *  boundary crossing worth noting at all) stay separate; only this pure ordering is
 *  common between them. */
function versionBefore(a: readonly [number, number, number], b: readonly [number, number, number]): boolean {
  for (let i = 0; i < 3; i++) {
    const ai = a[i] as number;
    const bi = b[i] as number;
    if (ai !== bi) return ai < bi;
  }
  return false;
}

/**
 * True exactly on the FIRST gen after upgrading past the release that moved the API base
 * URL out of the entity descriptor, and only for a project that actually had a prefix to
 * move. Exported for test.
 *
 * Keyed on the #232 engine stamp rather than on `apiPrefix` alone so the note is
 * self-extinguishing: whether the app passed `baseUrl` to its provider is runtime code
 * `meta gen` cannot see, so a prefix-only trigger would nag for ever with no way to
 * satisfy it — the cry-wolf failure that got the `timestampMode` warning deleted from
 * this file (see `codegen-ts-tanstack/src/data-grid-gate.ts`).
 *
 * Silence is the default for an absent or unorderable recorded version. That is the
 * OPPOSITE call to the 0.24.5 agent-context staleness nudge, and deliberately: there an
 * unknown version meant "cannot prove it is fresh, so nudge"; here it means "no gen
 * history, so nothing to migrate", and a false nag costs more than a missed one when the
 * compile break already routes the adopter to the same line.
 */
export function shouldNoteBaseUrlMove(
  apiPrefix: string,
  recordedEngine: string | undefined,
  moveVersion: string = BASE_URL_MOVE_VERSION,
): boolean {
  if (apiPrefix === "") return false;
  const was = orderable(recordedEngine);
  const move = orderable(moveVersion);
  if (was === undefined || move === undefined) return false;
  return versionBefore(was, move);
}

/** The release in which `<Entity>Names` became the way a physical name is spelled once. */
const NAMES_ARTIFACT_VERSION = "1.0.0";

/**
 * True exactly on the FIRST gen after crossing into the release that made
 * `<Entity>Names` the doctrine, for a project that has DB-backed objects and has not
 * wired `namesFile()`. Exported for test.
 *
 * The problem it addresses was reported from three separate adopter estates: on
 * TypeScript `generators: [...]` IS the complete suite — there is no default set to
 * inherit — so an EXISTING project emits no names artifact until the line is added, and
 * `meta gen` said nothing about it. One estate carried ~200 physical names as string
 * literals in hand-written SQL and the whole run contained zero occurrences of the word
 * "names". `meta init` scaffolds the generator, so the gap is only ever for projects that
 * already exist — which is exactly the population that cannot be reached by a scaffold.
 *
 * Keyed on the #232 engine stamp for the same reason `shouldNoteBaseUrlMove` is: whether
 * an adopter has DECIDED against the artifact is not something `meta gen` can see, so a
 * condition-only trigger would nag for ever with no way to satisfy it — the cry-wolf
 * failure that got the `timestampMode` warning deleted from this file. Crossing the
 * version boundary is an event that happens once.
 *
 * Silence is the default for an absent or unorderable recorded version, matching
 * `shouldNoteBaseUrlMove`: no gen history means nothing has been generated the old way,
 * and a project generating for the first time under 1.0 is not migrating.
 */
export function shouldNoteNamesArtifactAbsent(
  namesWired: boolean,
  hasDbBackedObject: boolean,
  recordedEngine: string | undefined,
  sinceVersion: string = NAMES_ARTIFACT_VERSION,
): boolean {
  if (namesWired) return false;
  // Nothing with a physical name to spell — an all-value / sourceless model has no
  // artifact to miss, and saying so would be noise rather than a finding.
  if (!hasDbBackedObject) return false;
  const was = orderable(recordedEngine);
  const since = orderable(sinceVersion);
  if (was === undefined || since === undefined) return false;
  return versionBefore(was, since);
}

/** What a generator reads as `dbImport` when the config declares none. Emitting it means the
 *  generator needed a db module path; the runner then fails naming that generator. */
const DB_IMPORT_UNSET = "__METAOBJECTS_DB_IMPORT_UNSET__";

/** Scratch-root directory names a run owns, each followed by the owning process's PID. */
const GEN_STATE_PREFIX = "meta-gen-state-";
const UNTRACKED_PREFIX = "meta-gen-untracked-";

export async function runGen(opts: RunGenOpts): Promise<RunGenResult> {
  const warnings: string[] = [];
  const strategy = opts.mergeStrategy ?? "overwrite";
  const baseline = opts.baseline ?? "default";
  // When projectRoot is not supplied we DON'T fall back to process.cwd() —
  // that would leak .gen-state/ into whatever directory happens to be cwd
  // (e.g. the package dir during a unit-test run). Instead, fall back to a
  // process-isolated tmpdir, which gives the new-write semantics every call
  // (the snapshot exists only for the current process). The CLI's
  // `genCommand` always passes a real projectRoot, so this fallback only
  // affects programmatic callers (tests, library embedding).
  const projectRoot = opts.projectRoot !== undefined
    ? (isAbsolute(opts.projectRoot) ? opts.projectRoot : resolve(opts.projectRoot))
    : undefined;
  // Where a generator reads the project's own files (`ctx.inputRoot`). See `RunGenOpts.inputRoot`.
  const inputRoot = opts.inputRoot !== undefined
    ? (isAbsolute(opts.inputRoot) ? opts.inputRoot : resolve(opts.inputRoot))
    : projectRoot;
  const genStateDir = opts.genStateDir !== undefined
    ? (isAbsolute(opts.genStateDir)
        ? opts.genStateDir
        : resolve(projectRoot ?? process.cwd(), opts.genStateDir))
    : (projectRoot !== undefined
        ? join(projectRoot, ".metaobjects", ".gen-state")
        : join(scratchRoot(), `${GEN_STATE_PREFIX}${process.pid}`));
  // A run with no project keeps its state for this process's later runs only. The exit handler
  // never fires in a `bun test` process or one killed by a signal, so the first such run in a
  // process also removes what dead processes left behind.
  if (opts.genStateDir === undefined && projectRoot === undefined) {
    removeTreeAtExit(genStateDir);
    sweepDeadProcessDirs(GEN_STATE_PREFIX);
  }
  // A file written OUTSIDE the project has no place in the project's gen-state: its
  // manifest key would be `../..`-relative, committed into the hash manifest, and its snapshot
  // body — stored at `<gen-state>/<key>` — would walk out of `.gen-state/` and land a second
  // copy of the output in the project tree. Such files get the process-isolated state a run
  // with no project gets: written, never recorded.
  // Unique to THIS run, not just this process: a second runGen in one process (an embedder,
  // a watch loop, a test) would otherwise find the first run's snapshot and three-way merge,
  // which is exactly the record-keeping an untracked file does not have.
  // Removed when the run ends; a run killed mid-way leaves it for the sweep.
  sweepDeadProcessDirs(UNTRACKED_PREFIX);
  const untrackedGenStateDir = join(scratchRoot(), `${UNTRACKED_PREFIX}${process.pid}-${randomUUID()}`);
  const untrackedOutDirs = opts.untrackedOutDirs ?? [];
  const outsideProject = (fullPath: string): boolean => {
    if (projectRoot === undefined) return false;
    const rel = relative(projectRoot, fullPath);
    if (rel.startsWith("..") || isAbsolute(rel)) return true;
    return untrackedOutDirs.some((dir) => isNestedIn(fullPath, dir));
  };
  let untrackedCount = 0;
  const outsidePaths: string[] = [];
  let rebuiltBases: ReadonlyMap<string, string> | undefined;
  const policyFor = (fullPath: string, handEdits?: HandEdits): DecideAndWriteOpts => {
    if (outsideProject(fullPath)) {
      untrackedCount++;
      outsidePaths.push(fullPath);
      // With no record to consult, the default baseline REFUSES any existing file that
      // differs from fresh output — so a second run over its own earlier output refused
      // every changed file, the opposite of the warning below. Such a file is overwritten
      // unchecked ("fresh"), as that warning says; --baseline=adopt keeps its meaning.
      return { strategy, genStateDir: untrackedGenStateDir, baseline: baseline === "adopt" ? "adopt" : "fresh" };
    }
    const o: DecideAndWriteOpts = { strategy, genStateDir, baseline };
    if (handEdits !== undefined) o.handEdits = handEdits;
    if (projectRoot !== undefined) o.outputRelPath = relative(projectRoot, fullPath);
    const rebuiltBase = rebuiltBases?.get(fullPath);
    if (rebuiltBase !== undefined) o.rebuiltBase = rebuiltBase;
    return o;
  };
  const noteUntracked = (): void => {
    // The per-run state held nothing anyone reads again; do not leave it in the tmpdir.
    removeTree(untrackedGenStateDir);
    if (untrackedCount === 0) return;
    warnings.push(
      `${untrackedCount} generated file(s) were written outside the project root and are not ` +
      `recorded in .metaobjects/.gen-state/.hashes/, so hand-edit protection does not apply ` +
      `to them: a later run overwrites them without checking for edits.`,
    );
  };

  // #232 — make an unexplained regen diff explained: if the codegen engine changed
  // since the last gen, note it (generated output may legitimately differ). Purely
  // informational — the version file is separate from the hash manifest and never
  // affects the merge. Only fires when a prior stamp exists AND differs.
  // Captured BEFORE any write, because the first write creates the manifest — read
  // it afterwards and every project looks migrated.
  const hadHashManifest = hasHashManifest(genStateDir);
  const relativeForDisplay = (p: string): string =>
    projectRoot !== undefined ? relative(projectRoot, p) : p;

  const hasPersistentGenState = opts.projectRoot !== undefined || opts.genStateDir !== undefined;
  const installedEngine = hasPersistentGenState ? engineVersion() : undefined;
  const recordedEngine = hasPersistentGenState ? loadEngineVersion(genStateDir) : undefined;
  if (
    installedEngine !== undefined &&
    recordedEngine !== undefined &&
    recordedEngine !== installedEngine
  ) {
    warnings.push(
      `codegen engine ${recordedEngine} → ${installedEngine} since last gen — ` +
        `generated output may differ; see CHANGELOG.`,
    );
  }

  // loadMemory now returns MetaRoot; guard here also covers callers that pass a
  // plain MetaData (e.g. test helpers that build trees programmatically).
  // isMetaRoot, not `instanceof`: a consumer embedding runGen() programmatically
  // never runs the CLI's @metaobjectsdev/metadata alias, so a split tree would
  // reject the very root the caller just loaded.
  if (!isMetaRoot(opts.metadata)) {
    throw new Error("runGen: opts.metadata must be a loaded MetaRoot.");
  }
  const root = opts.metadata;

  // 1. Resolve entities (entityFilter + scope + safety check). This is the
  // single choke point for entity selection — scope INTERSECTS entityFilter
  // (an object must pass both), matched against the object's
  // fully-qualified name (resolutionKey(), never the bare name — two
  // packages may declare the same short name).
  const allObjects = root.objects();
  const entityFilter = opts.entityFilter;
  const entityNarrowed = entityFilter !== undefined && entityFilter.length > 0;
  const afterEntityFilter = entityFilter
    ? allObjects.filter((o) => entityFilter.includes(o.name))
    : allObjects;
  // Reference nodes (declared only by `{ "path": …, "reference": true }` sources) load
  // so references resolve against them, and another run owns their generated types — so
  // they leave the selection here, at the single choke point, and `select` (which every
  // whole-root render reads) excludes them too. With no reference source this is
  // `opts.scope` unchanged.
  const referenceNodes = root.referenceNodes;
  const scope: ((fqn: string) => boolean) | undefined =
    referenceNodes.size === 0
      ? opts.scope
      : (fqn: string): boolean => !referenceNodes.has(fqn) && (opts.scope?.(fqn) ?? true);
  const filtered = scope
    ? afterEntityFilter.filter((o) => scope(o.resolutionKey()))
    : afterEntityFilter;
  // Set when the run carries on with no entities (below).
  let noEntities: string | undefined;
  if (filtered.length === 0) {
    // Name the REAL cause. When `scope` is absent, this is byte-identical to
    // the pre-scope two-way branch (kept as its own arm, rather than folded
    // into the scope-aware logic below, so an unscoped project's warning text
    // — including its quirky edge case: an empty root with entityFilter set
    // still blames entityFilter — is untouched). Only when `scope` is
    // present does a THIRD reason become reachable: "root has no object
    // children" for a scoped-out model, or "...entityFilter" for a scope
    // that admitted everything entityFilter then excluded, are both false
    // statements that send the reader to the wrong file.
    let reason: string;
    if (scope === undefined) {
      // Byte-identical to the pre-scope branch, quirk included: an EMPTY root
      // with an entityFilter set still blames the filter. Wrong, and untouched
      // — changing what an unscoped project reads is a behaviour change, and
      // this is a shape change.
      reason = entityFilter
        ? "no object children match the provided entityFilter"
        : "root has no object children";
    } else if (allObjects.length === 0) {
      reason = "root has no object children";
    } else if (afterEntityFilter.length === 0) {
      reason = "no object children match the provided entityFilter";
    } else if (afterEntityFilter.every((o) => referenceNodes.has(o.resolutionKey()))) {
      // Only reference nodes remained: name the reference sources, not a `scope` the
      // project may never have written.
      reason = "every object is declared only in a reference source";
    } else {
      reason = "no object children match the configured scope";
    }
    noEntities = `No entities to generate — ${reason}.`;
    // A model with no object of the project's own can still hold what some generator
    // publishes: requirements, for one, through sharedModelFile(). That run carries on, and
    // says "no entities" only if nothing was generated (below the generator loop). A run whose
    // own objects the filter or the scope left out stops here, and so does an empty model.
    const isOwn = (fqn: string): boolean => !referenceNodes.has(fqn) && !(opts.imported?.(fqn) ?? false);
    if (entityFilter !== undefined || root.children().length === 0 || allObjects.some((o) => isOwn(o.resolutionKey()))) {
      warnings.push(noEntities);
      return { files: [], warnings, conflicts: [] };
    }
  }

  // FR-044: a served report (Table A) is generated from its read model, which the
  // projection generators emit as a keyless read-only object. Every other report
  // generates nothing. A selection made only of unserved reports gets the same
  // "nothing to generate" warning as an empty one.
  const generatable = generatableObjects(filtered, root);
  // `meta gen <Entity>` narrows what is WRITTEN per entity, never what a whole-model file
  // sees: a barrel, an index or a shared schema rendered from the named entities alone
  // dropped every other entity's export. So every generator gets the whole (scoped) model
  // in `ctx.entities`, and the entity filter reaches it only as `ctx.selected`.
  // Keyed by the generated object (a served report generates as its read model) and by
  // the declared one, so either names the selection.
  const selectedKeys = new Set([...filtered, ...generatable].map((o) => o.resolutionKey()));
  const isSelected = (o: MetaObject): boolean => selectedKeys.has(o.resolutionKey());
  const wholeModel = scope ? allObjects.filter((o) => scope(o.resolutionKey())) : allObjects;
  // The names generator is the one that writes a file for a report no view serves.
  const namesReports = opts.config.generators.some((g) => (typeof g === "string" ? g === "names" : g.provides?.names === true)) &&
    filtered.some((o) => isReport(o) && o.isAbstract !== true);
  if (generatable.length === 0 && noEntities === undefined && !namesReports) {
    warnings.push(
      "No entities to generate — every selected object is an object.report that is not " +
        "served (it is abstract, or its read source is not a `source.rdb @kind: view`), " +
        "which generates nothing.",
    );
    return { files: [], warnings, conflicts: [] };
  }

  const objs = entityNarrowed ? generatableObjects(wholeModel, root) : generatable;
  let select = scope;
  if (opts.imported) {
    const imp = opts.imported;
    const reached = new Set<string>();
    const visit = (via: string, n: MetaData, a: string): void => {
      const t = refTarget(n, a);
      if (!t || !isMetaObject(t) || t.subType !== OBJECT_SUBTYPE_VALUE || hasAnyRdbSource(t)) return;
      const k = t.resolutionKey();
      if (referenceNodes.has(k) || !imp(k)) return;
      if (opts.scope?.excluded?.(k)) throw new CodegenError(`field "${via}" reaches "${k}" (ruled out by scope.exclude)`);
      if (reached.has(k) || objs.includes(t)) return;
      reached.add(k);
      objs.push(t);
    };
    for (const c of root.children()) if (c.type === TYPE_TEMPLATE) {
      const p = c.resolutionKey();
      if (!scope || scope(p)) for (const a of [TEMPLATE_ATTR_PAYLOAD_REF, TEMPLATE_ATTR_RESPONSE_REF]) visit(`${p}.${a}`, c, a);
    }
    for (const o of objs) {
      const p = o.resolutionKey();
      for (const f of o.fields()) if (f.subType === FIELD_SUBTYPE_OBJECT || f.subType === FIELD_SUBTYPE_MAP) visit(`${p}.${f.name}`, f, FIELD_ATTR_OBJECT_REF);
      for (const s of o.children()) if (s.type === TYPE_SOURCE) visit(`${p}.${s.name}`, s, SOURCE_ATTR_PARAMETER_REF);
    }
    if (scope && reached.size) select = (k) => scope(k) || reached.has(k);
  }

  const safeEntities: MetaObject[] = [];
  for (const entity of objs) {
    if (!VALID_ENTITY_NAME.test(entity.name)) {
      if (isSelected(entity)) {
        warnings.push(
          `Skipping entity with unsafe name "${entity.name}" — must match /^[A-Za-z_][A-Za-z0-9_]*$/.`,
        );
      }
      continue;
    }
    safeEntities.push(entity);
  }
  // The entities this run writes per-entity output for: all of them, or the ones named.
  const selectedEntities = entityNarrowed ? safeEntities.filter(isSelected) : safeEntities;
  if (selectedEntities.length === 0 && noEntities === undefined && !namesReports) {
    return { files: [], warnings, conflicts: [] };
  }


  // #194 — dbImport / dialect are optional config, BUT a model that declares a
  // source.rdb genuinely needs `dialect`. Only a sourced object emits database
  // artifacts (schema / query / route code), and every generator below gates
  // that emission on hasAnyRdbSource — the #248 R2 source-based predicate — so a
  // sourceless object (a value object, or a sourceless projection) emits zero DB
  // code. Guard BEFORE normalizeConfig fills its inert defaults, so a DB project
  // that forgot it gets a clear error naming the objects, never
  // silently-defaulted output (a Postgres project quietly emitting sqlite).
  //
  // `dbImport` is NOT part of this check, and the difference is where the answer
  // is needed. A dialect is a property of the MODEL: every sourced object is
  // lowered to SQL, and a wrong default is silently wrong everywhere. A dbImport
  // is a property of a GENERATOR: only one that emits `import { db } from …` can
  // read it, and a project whose generated queries take `db` as a parameter has
  // no singleton to name. Demanding it from the model convicted exactly those
  // projects — the error even told them their model "generates database code"
  // that in fact imported nothing. It is demanded below at the point of USE, by
  // the generator that reads it, which the runner names in the thrown message.
  // An UNKNOWN dialect is refused before the missing-dialect check: it is present but wrong.
  assertCodegenDialect(opts.config.dialect);
  const dbEmitting = dbEmittingObjects(safeEntities);
  if (dbEmitting.length > 0 && opts.config.dialect === undefined) {
    throw new Error(missingDialectMessage(dbEmitting));
  }

  /** Did the AUTHOR declare a dbImport reachable by this target? Tracked, never
   *  inferred by comparing against DEFAULT_DB_IMPORT — `meta init` scaffolds a
   *  relative path and a project may legitimately write the default's own string,
   *  which a value comparison would then read as absent. */
  const dbImportUndeclaredFor = (targetName: string): boolean =>
    (opts.config.targets?.[targetName]?.dbImport ?? opts.config.dbImport) === undefined;

  // `generatorsOff`: a category turned off runs as if undeclared, so its earlier output is
  // swept like any generator taken out of the list. Applied before anything reads the list.
  const offSplit = partitionGeneratorsOff(
    opts.config.generators,
    opts.config.generatorsOff,
    opts.catalog ?? generatorRegistry,
  );
  if (offSplit.off.length > 0) warnings.push(generatorsOffNote(offSplit.off));
  if (offSplit.unmatched.length > 0) warnings.push(generatorsOffUnmatchedWarning(offSplit.unmatched));

  // 2. Resolve targets + entity-module target.
  const config = normalizeConfig(
    offSplit.off.length > 0 ? { ...opts.config, generators: offSplit.on } : opts.config,
  );

  // FR-043 §6 — the opted-in manifests, resolved once per run. A token names its
  // library whether or not it carries a layer, and an unknown name contributes nothing
  // (the config reader is what refuses a typo, by name — see `knownLibraryTokens`).
  const selectedManifests =
    opts.libraries === undefined
      ? undefined
      : [...new Set(opts.libraries.map((t) => splitLayerToken(t)[0]))]
          .map((name) => libraryManifests()[name])
          .filter((m): m is NonNullable<typeof m> => m !== undefined);

  // FR-023 §4.3 — the run's composed registry, threaded onto every GenContext.
  // Mirrors sdk's `loadMemory` exactly (`defaultLoadMemoryProviders` = core
  // providers, then the project's own `config.providers` appended) so
  // `sharedModelFile()`'s standalone re-load of a `files` subset sees the SAME
  // vocabulary `opts.metadata` was originally loaded with.
  const registry = composeRegistry([...coreProviders, ...(config.providers ?? [])]);

  // The compile break (`value` → `fetcher` on the provider) sends an adopter to the right
  // line; this names the value to put there, once, for the projects that had one.
  if (shouldNoteBaseUrlMove(config.apiPrefix, recordedEngine)) {
    warnings.push(
      `apiPrefix ${JSON.stringify(config.apiPrefix)} no longer reaches the client — ` +
        `generated hooks and services emit entity-relative paths. Supply it once at the ` +
        `provider: <EntityFetcherProvider fetcher={...} baseUrl=${JSON.stringify(config.apiPrefix)}> ` +
        `(Angular: provideEntityFetcher({ fetcher, baseUrl: ${JSON.stringify(config.apiPrefix)} })). ` +
        `Server routes still mount under apiPrefix and are unaffected. ` +
        `See docs/features/migrations/api-base-url-leaves-the-entity-descriptor.md`,
    );
  }

  // (Historical: a warning stood here for a @filterable timestamp under
  // timestampMode:"date", which used to throw at REQUEST time in runtime-ts's
  // filter parser. That limitation is fixed — the generated allowlist now carries
  // `dateValues: true` for a Date-mode timestamp column and the parser coerces with
  // `new Date(...)` — so the warning was removed rather than left to cry wolf.)

  const catalog = opts.catalog ?? generatorRegistry;
  const stableNames = stableNameIndex(catalog);
  const targets = config.targets;
  // A documentation generator is known by its registry layer, so an owned copy that sets
  // no `target` (a 1.0 copy) writes to the `docs` target as the packaged factory does.
  const isDocsGenerator = (g: Generator): boolean =>
    catalog[stableNames.get(g.name) ?? ""]?.layer === "docs";
  const targetOf = (g: Generator): ResolvedTarget => {
    const name = g.target ?? (isDocsGenerator(g) ? DOCS_TARGET_NAME : DEFAULT_TARGET_NAME);
    const t = targets[name];
    if (!t && name === DOCS_TARGET_NAME) {
      // ADR-0034 Amendment 9: documentation is never written into the code's output
      // directory by default, so a docs generator with no `docs` target is refused by name.
      throw new Error(
        `Generator "${g.name}" writes documentation to the "${DOCS_TARGET_NAME}" target, and ` +
        `metaobjects.config.ts declares no targets.${DOCS_TARGET_NAME}. Documentation is never ` +
        `written into the code's output directory by default: add ` +
        `\`targets: { ${DOCS_TARGET_NAME}: { outDir: "./docs/generated" } }\`, or give the ` +
        `generator a \`target\` that is declared.`,
      );
    }
    if (!t) {
      throw new Error(
        `Generator "${g.name}" references unknown target "${name}". ` +
        `Valid targets: ${Object.keys(targets).join(", ")}.`,
      );
    }
    return t;
  };
  // Validate all target references up front.
  for (const g of config.generators) targetOf(g);
  // An owned copy from 1.2 or earlier declares what it provides through markers 1.3.0 removed.
  // Run as it is, the fact would be silently lost (the api reference, `agent/ui.md` and the
  // cross-target imports read `provides` alone), so it is refused by name instead. Every such
  // generator is named in the one refusal: an estate with several owned copies would otherwise
  // find them one failed run at a time.
  const markerRefusals = config.generators
    .map((g) => ({ name: g.name, markers: removedGeneratorMarkers(g) }))
    .filter((r) => r.markers.length > 0)
    .map((r) => removedMarkersMessage(r.name, r.markers));
  if (markerRefusals.length > 0) throw new Error(markerRefusals.join(" "));
  for (const g of config.generators) {
    // Older still: a copy with a shipped generator's name and no declaration at all. It runs,
    // so this warns rather than refuses, but the fact it should state is otherwise lost silently.
    const missing = undeclaredProvides(g);
    if (missing !== undefined) {
      warnings.push(
        `Generator "${g.name}" declares no \`provides.${missing}\`, which the shipped "${g.name}" does. ` +
          "It is probably an owned copy ejected before `provides` existed, and what it emits is left out " +
          "of the api reference, agent/ui.md and the cross-target imports. Add the declaration beside " +
          `\`name:\`, or re-eject it with \`meta eject ${g.name} --force\`.`,
      );
    }
  }

  const entityGens = config.generators.filter((g) => providesOf(g).entityModule === true);
  const entityGen = entityGens[0];
  const services = config.generators.flatMap((g) => providesOf(g).service ?? []);
  // Which modules declare `<Entity>InsertWithNullsSchema`. An owned entity or contract generator from
  // before it existed declares nothing, and what imports from its modules keeps `InsertSchema`.
  const entityCreateBody = entityGens.length > 0 && entityGens.every((g) => providesOf(g).createBody === true);
  const contractCreateBody = config.generators.some((g) => {
    const p = providesOf(g);
    return p.createBody === true && p.entityModule !== true;
  });
  // The entity modules this run writes, as the union of the entity-module generators' filters.
  const entityModuleCovers = (e: MetaObject): boolean => entityGens.some((g) => g.filter?.(e) ?? true);
  // A generator whose output imports the entity module (the queries and the CRUD routes) covers
  // only the objects whose module this run writes. One that another generator's filter kept out
  // (a projection, typically, when `entityFile()` is narrowed to entities) would import a file
  // nothing writes (`TS2307`), so it is skipped with a warning naming the object and both remedies.
  // Read here, not in each generator, so an owned copy that declares `provides` gets it too.
  const skippedForModule = new Set<string>();
  const matchesFor = (generator: Generator): ((e: MetaObject) => boolean) => {
    const own = (e: MetaObject): boolean => generator.filter?.(e) ?? true;
    const p = providesOf(generator);
    if (entityGens.length === 0 || p.entityModule || (!p.queries && p.routes === undefined)) return own;
    return (e) => {
      if (!own(e)) return false;
      if (entityModuleCovers(e)) return true;
      const key = `${generator.name} ${e.resolutionKey()}`;
      if (!skippedForModule.has(key)) {
        skippedForModule.add(key);
        warnings.push(
          `[${generator.name}] skipped "${e.resolutionKey()}": no generator in this run emits its entity module, which ` +
            `this generator's output imports. Widen the entity-module generator's filter to include it, or ` +
            `narrow this generator's filter to exclude it.`,
        );
      }
      return false;
    };
  };
  const entityModuleTarget = entityGen ? targetOf(entityGen) : targets[DEFAULT_TARGET_NAME]!;

  // Refuse before any generator runs: a name two objects claim in the scope it lives in
  // (the entity modules' directory, by the layout they are written in; the one app's routes),
  // and only for the names this run emits. A docs-only run emits neither set, so it refuses
  // neither: a run-wide rule over names nothing writes would refuse for no reason.
  assertNoCollectionNameCollisions(safeEntities, {
    layout: entityModuleTarget.outputLayout,
    modules: runEmitsEntityModule(config.generators) || runEmitsQueries(config.generators) || runEmitsUiTier(config.generators),
    routes: runEmitsRestRoutes(config.generators) || runEmitsHonoRoutes(config.generators),
  });

  // NO eager importBase check here, deliberately.
  //
  // There used to be one: "any generator on a non-entity target ⇒ the entity
  // target must have importBase". It asked the wrong question — target placement,
  // not whether anything actually imports across targets — so it convicted every
  // multi-target project whose second target imports nothing, and the only way
  // out was to set a value that is provably inert. An adopter hit this with a
  // requirement-test target that imports no entity modules at all.
  //
  // `crossTargetEntityPath` (import-path.ts) is the SOLE consumer of importBase
  // and already throws when it is missing, naming the resolution that needed it —
  // and every cross-target entry point (`entityModuleSpecifier`,
  // `barrelModuleSpecifier`) routes through it. That throw happens inside phase 4,
  // before the write phase, and the runner tags it with the generator name, so
  // the diagnostic is strictly better than the one removed here.
  //
  // The trade, stated: a generator whose cross-target import is CONDITIONAL now
  // fails when a model change first makes it real, rather than at config time.
  // That is the correct moment — it is also the only moment the answer is known.

  // 3. Build shared render state once.
  const pkMap = buildPkMap(root);
  const relationMap = buildRelationMap(root, (m) => warnings.push(m));
  // The run's one claim registry: every generator claims each name it emits into a shared
  // scope, so a real collision is refused naming both claimants, and only for what is wired.
  const claims = new NameClaims();

  // Auto-detect: is the OPT-IN Hono routes generator in the active suite? If so,
  // surface it on every generator's ctx.config so api-docs documents the Hono
  // CRUD surface it actually emits (rather than silently omitting it).
  // The explicit config key WINS over the marker aggregation. The key is settable because
  // `MetaobjectsGenConfig extends Omit<ResolvedGenConfig,…>`, and it is the escape hatch for
  // an owned generator whose marker was dropped.
  const includeHonoRoutes = config.includeHonoRoutes ?? runEmitsHonoRoutes(config.generators);
  // The api reference documents the entity module, the query helpers and the REST routes only
  // when something in the run writes them. Run-scoped, like the Hono flag, and settable the same way.
  const includeEntityModule = config.includeEntityModule ?? runEmitsEntityModule(config.generators);
  const includeQueries = config.includeQueries ?? runEmitsQueries(config.generators);
  const includeRestRoutes = config.includeRestRoutes ?? runEmitsRestRoutes(config.generators);
  const includeServiceRoutes = config.generators.some(
    (g) => g.name === "service-routes" || g.name === "service-routes-hono",
  );
  const includeIamPolicy = config.generators.some((g) => g.name === IAM_POLICY_STABLE_NAME);

  // Same auto-detection for the CLIENT UI tier. `agent/ui.md` describes forms, grids
  // and the endpoints their hooks call; whether any of that is emitted is a generator
  // fact, and the page's own gate could only see metadata. Run-scoped like
  // includeHonoRoutes — the page asks "is this surface in the run?", never "does it
  // land in my target?".
  const includeUiTier = config.includeUiTier ?? runEmitsUiTier(config.generators);
  const includeUiTierExplicit = config.includeUiTier !== undefined;

  // The `expose` option each routes surface was built with, so the api reference lists only
  // the verbs the routes files mount. Run-scoped, read off the whole declared list.
  const routesExpose = runRoutesExpose(config.generators, entityGens.length > 0 ? entityModuleCovers : undefined);

  // Per-target scoping for the report-export generator: the routes import `./<Report>.export`
  // relative to themselves, so the module must land in the route file's own target.
  const exportGenerators = config.generators.filter((g) => providesOf(g).reportExport === true);
  const reportExportTargets = new Set(exportGenerators.map((g) => targetOf(g).name));
  // The objects a wired export generator writes a module for, in one target or in any.
  const exportedLists = (targetName?: string): ((obj: MetaObject) => boolean) => {
    const names = new Set(
      exportGenerators
        .filter((g) => targetName === undefined || targetOf(g).name === targetName)
        .flatMap((g) => safeEntities
          .filter(matchesFor(g))
          .filter((o) => isReport(o)
            || (providesOf(g).listExport === true && servesReadApi(o) && tenantScopedClassOf(o, root) === undefined))
          .map((o) => o.fqn())),
    );
    return (obj) => names.has(obj.fqn());
  };
  // §A6 — same auto-detection for the OPT-IN names generator. The entity tier may only
  // REFERENCE `<Entity>Names` when something in this run actually emits it; the names
  // generator is opt-in under ADR-0034 (meta gen runs the adopter's own copies), so an
  // unconditional import would break every project that has not added it. Surfaced BOTH
  // on ctx.config (the field reference/names.ts documents, and the shape a third-party
  // generator reads) and on every RenderContext below (what the templates can actually
  // see) — one aggregation, two consumers.
  //
  // Scoped BY TARGET, unlike includeHonoRoutes, because the two flags are read for
  // different reasons: api-docs asks "is this surface in the run?", while a template
  // referencing these constants emits a RELATIVE import at its own target's path. The
  // names artifact is not a registered cross-target module (there is no importBase route
  // to it), so `entityFile({ target: "db" })` beside a default-target `namesFile()` would
  // otherwise emit `./<Entity>.names` from a directory that does not hold one.
  const namesTargets = new Set(
    config.generators.filter((g) => providesOf(g).names === true).map((g) => targetOf(g).name),
  );

  // A declared template.prompt with no prompt generator wired emits nothing and, before
  // this, said nothing — while `meta verify` reported the template "clean". See
  // prompt-generator-gate.ts. Self-extinguishing; warning only.
  //
  // A generator writes documentation when its registry layer says so, wherever its
  // `target` points (`docsSiteFile({ target: "site" })` is still documentation), or when it
  // writes to the `docs` target. A run of only those emitted no code at all.
  warnMissingPromptGenerators(
    root,
    config.generators,
    (g) => isDocsGenerator(g) || targetOf(g).name === DOCS_TARGET_NAME,
    (m) => warnings.push(m),
  );

  // Codegen is opt-in, so `meta gen` is the post-selection audit: the two ways a legal
  // selection still surprises you. Warnings only — see catalog-gates.ts.
  warnUnsatisfiedRequires(config.generators, catalog, (m) => warnings.push(m), root);
  warnMixedApiFrameworks(config.generators, catalog, (m) => warnings.push(m));
  // FR-043 §6 — only when the caller actually told us what was selected. A programmatic
  // caller that never threads `libraries` gets no library warnings at all, rather than
  // "you opted into nothing", which would be a claim we cannot support.
  if (opts.libraries !== undefined) {
    warnLibrarySelectionMismatch(
      config.generators, catalog, libraryManifests(), opts.libraries, (m) => warnings.push(m),
    );
  }

  // <Entity>Names is opt-in on TypeScript and an existing project gets no signal that
  // it exists. Fires ONCE, on the first gen after crossing the release that made it the
  // doctrine — see shouldNoteNamesArtifactAbsent for why it is keyed on the engine stamp
  // rather than on the condition alone.
  if (
    shouldNoteNamesArtifactAbsent(
      namesTargets.size > 0,
      safeEntities.some((e) => hasAnyRdbSource(e)),
      recordedEngine,
    )
  ) {
    warnings.push(
      `no <Entity>Names artifact: namesFile() is not in this run's generators, so every ` +
        `physical table/column name your hand-written SQL, upserts and fixtures spell is a ` +
        `string literal that nothing checks against the metadata. Add it — ` +
        `import { namesFile } from "@metaobjectsdev/codegen-ts/generators" (or the copy ` +
        `'meta eject names' writes) — then reference <Entity>Names instead of the literals. ` +
        `A typed ORM handle already in a name position is CORRECT and should stay; the ` +
        `constants are for where no handle exists (raw SQL, excluded.<column>). ` +
        `This note appears once.`,
    );
  }

  // A retired `@emit*` codegen flag still sitting in the metadata suppresses nothing now.
  // Named here rather than left to be discovered as a file that reappeared. Scoped to
  // the run's own entity set (the same set every generator sees), so `meta gen <entity>`
  // reports on what it just generated rather than on objects it was told to skip.
  // See retired-codegen-attrs.ts. Self-extinguishing; warning only.
  warnRetiredCodegenAttrs(selectedEntities, (m) => warnings.push(m));
  warnFlattenedJsonNames(selectedEntities, (m) => warnings.push(m));

  // What the documentation generators in one target must agree on (docs-run.ts), built from
  // the generators the run declares for that target. The schema builder is shared by all
  // targets and runs at most once.
  const agentSchema = opts.agentSchema !== undefined ? onceAgentSchema(opts.agentSchema) : undefined;
  const docsFactsByTarget = new Map<string, DocsRunFacts>();
  const docsFactsFor = (targetName: string): DocsRunFacts => {
    let facts = docsFactsByTarget.get(targetName);
    if (facts === undefined) {
      facts = docsRunFacts(agentSchema);
      docsFactsByTarget.set(targetName, facts);
    }
    return facts;
  };

  // `--generators`: the declared generators this run executes.
  let selected: readonly Generator[] = config.generators;
  if (opts.generatorNames !== undefined) {
    const wanted = new Set(opts.generatorNames);
    const declared = config.generators.map((g) => stableGeneratorName(g, catalog));
    const unknown = [...wanted].filter((n) => !declared.includes(n));
    if (unknown.length > 0) throw new Error(undeclaredGeneratorsMessage(unknown, declared, offSplit.off));
    selected = config.generators.filter((_, i) => wanted.has(declared[i]!));
  }
  // A generator that reads the run's output runs after every one that writes it, each group in
  // declared order, so the list it reads is complete.
  selected = [...selected.filter((g) => g.readsRunOutput !== true), ...selected.filter((g) => g.readsRunOutput === true)];
  const requirementLedger = opts.requirementLedger !== undefined ? once(opts.requirementLedger) : undefined;

  // 4. Run each generator with a per-target render context; collect with full path.
  const emitted: {
    fullPath: string;
    content: string;
    generatedBy: string;
    handEdits?: HandEdits;
    handFilled?: boolean;
    sourceNode?: string;
  }[] = [];
  // FR-038 §8 — generators that opted into orphan reconciliation, paired with the
  // directory their policy's relative paths are measured from. Collected here
  // because `writeOutDir` is resolved per generator inside this loop.
  const orphanJobs: OrphanJob[] = [];
  // Every directory a generator of this run wrote to. The run-wide sweep covers each
  // one: a file `meta gen` recorded writing there and no generator emits any more is
  // stale output, whichever generator once produced it. This is the jurisdiction
  // `meta verify --codegen` already convicts on (codegen-drift.ts, the orphan branch),
  // so `gen` now removes exactly what the gate reports and the gate's remedy works.
  const runOutDirs = new Set<string>();
  // Per directory: whether every generator writing into it sets `handEdits: "overwrite"`.
  const outDirOverwrites = new Map<string, boolean>();
  // The generators (and the run-wide job) whose forced deletions are `handEdits` discards.
  const overwriteOwners = new Set<string>();
  const handEditsOverwrite = (): NonNullable<RunGenResult["handEditsOverwrite"]> => ({
    paths: new Set(emitted.filter((f) => f.handEdits === "overwrite").map((f) => f.fullPath)),
  });
  // The files a generator declares meant to be filled in by a person (`Generator.handFilled`):
  // a requirement-test stub's body is the person's to write, so `verify --codegen`'s
  // hand-edit rule does not judge an edit to one.
  const handFilledPaths = (): ReadonlySet<string> =>
    new Set(emitted.filter((f) => f.handFilled === true).map((f) => f.fullPath));
  // Generators that ran and produced no file. See the note at the `files.length === 0`
  // check below. A Set because a generator may run once per target.
  const emptyGenerators = new Set<string>();
  // `ctx.runOutput`: what this run has generated so far, keyed as the manifest keys it. A run
  // narrowed with `--generators` or to some entities adds what the committed manifest records
  // for the rest — the declared generators it did not run, and the objects it did not render —
  // so a narrowed run reads what a full run reads. A record for a generator no longer declared,
  // or for a file no longer on disk, is stale and stays out.
  const runOutputFiles = (): RunOutputFile[] => {
    const out = new Map<string, RunOutputFile>();
    const keyOf = (fullPath: string): string | undefined => {
      if (projectRoot === undefined) return fullPath.split(sep).join("/");
      if (outsideProject(fullPath)) return undefined;
      return relative(projectRoot, fullPath).split(sep).join("/");
    };
    if (opts.generatorNames !== undefined || entityNarrowed) {
      const ranNames = new Set(selected.map((g) => g.name));
      const declaredNames = new Set(config.generators.map((g) => g.name));
      const renderedNodes = new Set(selectedEntities.map((e) => e.resolutionKey()));
      for (const rec of listGeneratedProvenance(genStateDir)) {
        if (!declaredNames.has(rec.generatedBy)) continue;
        // A generator that ran states its own output, except for the objects an entity
        // filter kept it from.
        if (ranNames.has(rec.generatedBy) && (!entityNarrowed || rec.sourceNode === undefined || renderedNodes.has(rec.sourceNode))) continue;
        if (projectRoot !== undefined && !existsSync(join(projectRoot, rec.path))) continue;
        out.set(rec.path, rec);
      }
    }
    for (const file of emitted) {
      const path = keyOf(file.fullPath);
      if (path === undefined) continue;
      out.set(path, {
        path,
        generatedBy: file.generatedBy,
        ...(file.sourceNode !== undefined && { sourceNode: file.sourceNode }),
      });
    }
    return [...out.values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  };

  const wholeKeys = new Set(safeEntities.map((e) => e.resolutionKey()));
  // The generators with a `checkRunOutput`, and the files each emitted: checked after the loop.
  const checked: { generator: Generator; own: { fullPath: string; content: string }[] }[] = [];
  for (const generator of selected) {
    const selfTarget = targetOf(generator);
    // Resolve the WRITE-time location against projectRoot when outDir is
    // relative and projectRoot is known — otherwise a relative outDir (the
    // common, portable, `meta init`-scaffolded shape) silently resolves
    // against the ambient process.cwd() instead of the project the CLI's
    // `--cwd` flag says to run as. Import-path math below intentionally keeps
    // using selfTarget.outDir as configured (relative paths between targets
    // are compared to each other, not to projectRoot).
    const writeOutDir = projectRoot !== undefined && !isAbsolute(selfTarget.outDir)
      ? resolve(projectRoot, selfTarget.outDir)
      : selfTarget.outDir;
    runOutDirs.add(writeOutDir);
    // A directory's run-wide cleanup may discard an edited orphan only when EVERY generator
    // writing into it says `handEdits: "overwrite"`: the manifest does not record which
    // generator wrote a file, so one `keep` writer protects the whole directory.
    const overwrites = generator.handEdits === "overwrite";
    if (overwrites) overwriteOwners.add(generator.name);
    outDirOverwrites.set(writeOutDir, (outDirOverwrites.get(writeOutDir) ?? true) && overwrites);
    if (generator.orphanPolicy !== undefined) {
      orphanJobs.push({
        generatorName: generator.name,
        writeOutDir,
        policy: overwrites && generator.orphanPolicy.keep !== true
          ? { ...generator.orphanPolicy, force: true }
          : generator.orphanPolicy,
      });
    }
    const renderContext = makeRenderContext({
      dialect: config.dialect,
      loadedRoot: root,
      outDir: selfTarget.outDir,
      dbImport: selfTarget.dbImport,
      extStyle: config.extStyle,
      columnNamingStrategy: physicalNamingOf(root).columns,
      pluralizeCollections: config.pluralizeCollections,
      collectionNameOverrides: config.collectionNameOverrides,
      timestampMode: config.timestampMode,
      clientDirective: config.clientDirective,
      apiPrefix: config.apiPrefix,
      emitAbstractShapes: config.emitAbstractShapes,
      outputLayout: selfTarget.outputLayout,
      includeNames: namesTargets.has(selfTarget.name),
      includeReportExport: reportExportTargets.has(selfTarget.name),
      exportsList: exportedLists(selfTarget.name),
      pkMap,
      relationMap,
      selfTarget,
      entityModuleTarget,
      entityCreateBody,
      contractCreateBody,
      ...(config.providedEnumModule !== undefined && { providedEnumModule: config.providedEnumModule }),
      ...(opts.schemaSettings !== undefined && { schemaSettings: opts.schemaSettings }),
    });
    const ctx: GenContext = {
      entities: safeEntities,
      ...(entityNarrowed && { selected: isSelected }),
      loadedRoot: root,
      matches: matchesFor(generator),
      // The run-level fact a service-layer generator reads: the entity modules this run writes.
      ...(entityGens.length > 0 && { entityModuleCovers }),
      services,
      // FR-023 §11.1 item 2 — the SAME `scope` predicate that already narrowed
      // `entities` above, re-exposed for a template that renders once over the
      // WHOLE loaded root (the shared-enums module, so far the only one) rather
      // than per matched entity, where `matches` never runs. Absent scope ⇒ no
      // `select` at all, byte-identical to a project with no `scope` declared.
      ...(select !== undefined && { select }),
      ...(opts.inLedger !== undefined && { inLedger: opts.inLedger }),
      config: {
        outDir: selfTarget.outDir,
        extStyle: config.extStyle,
        dbImport: selfTarget.dbImport,
        dialect: config.dialect,
        outputLayout: selfTarget.outputLayout,
        includeHonoRoutes,
        includeEntityModule,
        includeQueries,
        includeRestRoutes,
        ...(includeServiceRoutes && { includeServiceRoutes }),
        ...(includeIamPolicy && { includeIamPolicy }),
        includeNames: namesTargets.has(selfTarget.name),
        includeReportExport: reportExportTargets.has(selfTarget.name),
        reportExportInRun: reportExportTargets.size > 0,
        exportsListInRun: exportedLists(),
        includeUiTier,
        includeUiTierExplicit,
        ...(routesExpose !== undefined && { routesExpose }),
      },
      renderContext,
      ...(projectRoot !== undefined && { projectRoot }),
      ...(inputRoot !== undefined && { inputRoot }),
      registry,
      ...(opts.sourceFiles !== undefined && { sourceFiles: opts.sourceFiles }),
      ...(opts.sourceRoots !== undefined && { sourceRoots: opts.sourceRoots }),
      ...(config.providers !== undefined && { providers: config.providers }),
      docs: docsFactsFor(selfTarget.name),
      ...(opts.schemaSettings !== undefined && { schemaSettings: opts.schemaSettings }),
      ...(selectedManifests !== undefined && { libraries: selectedManifests }),
      ...(generator.readsRunOutput === true && { runOutput: runOutputFiles }),
      ...(requirementLedger !== undefined && { requirementLedger }),
      claim: (scope, name, claimant, remedy) => claims.claim(scope, name, claimant, remedy),
      entryLabel: `#${config.generators.indexOf(generator) + 1}`,
      generators: config.generators,
      warn: (msg) => warnings.push(`[${generator.name}] ${msg}`),
    };

    // The point of USE for an undeclared dbImport (see the guard above). The value a
    // generator reads is a MARKER, and the demand fires only if the marker reaches the
    // OUTPUT — that is what proves this generator emits a db-singleton import. It used to
    // be a throwing getter, which fired on any read: the reference generators copy the
    // render context with an object spread, and a spread reads every property, so
    // `entityFile()` demanded a dbImport it never emits. A marker survives the spread
    // (and any path arithmetic, being a bare specifier) and is checked after generate.
    const dbImportUndeclared = dbImportUndeclaredFor(selfTarget.name);
    if (dbImportUndeclared) {
      Object.defineProperty(renderContext, "dbImport", { value: DB_IMPORT_UNSET, configurable: true, enumerable: true, writable: true });
      Object.defineProperty(ctx.config, "dbImport", { value: DB_IMPORT_UNSET, configurable: true, enumerable: true, writable: true });
    }

    let files: EmittedFile[];
    try {
      files = await generator.generate(ctx);
      if (config.splitFormLibrary) {
        files = files.map((f) => ({ ...f, content: withLightReactImports(f.content) }));
      }
      // A generator the author DELIBERATELY WIRED that matched nothing is a fact
      // worth one line. `namesFile()` on a model with no DB-backed object once emitted
      // zero files with no line, no count and no warning, and an adopter could not
      // tell that from a run that had done the work. 0.21.4 gave `tanstackGrid()`
      // a self-extinguishing warning for exactly this shape.
      //
      // Collected rather than warned per generator: one aggregated line names every
      // silent generator, so a suite with several inapplicable ones costs one line,
      // not five. Emitting nothing is often CORRECT — a form generator on a model
      // with no forms — so this reports, it never fails.
      if (files.length === 0) emptyGenerators.add(generator.name);
      if (dbImportUndeclared && files.some((f) => f.content.includes(DB_IMPORT_UNSET) || f.path.includes(DB_IMPORT_UNSET))) {
        throw new Error(
          `codegen config is missing dbImport — this generator emits ` +
            `\`import { db } from …\` and needs the module to import it from. Set dbImport in ` +
            `metaobjects.config.ts (or on this generator's target). A project whose generated ` +
            `queries take \`db\` as a parameter never needs it.`,
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      // `cause` preserves the original throw. Without it a `runGen` caller sees a
      // plain Error carrying only the prefixed message, so it cannot tell a
      // CodegenError (a metadata/config problem it can report) from a genuine bug
      // in a generator, and every stack trace stops at this line.
      throw new Error(`[${generator.name}] ${msg}`, { cause: err });
    }

    if (generator.checkRunOutput !== undefined) {
      checked.push({ generator, own: files.map((f) => ({ fullPath: join(writeOutDir, f.path), content: f.content })) });
    }
    for (const file of files) {
      // A file rendered from one object the entity filter did not name is not this run's
      // to write: `perEntity` already skips those, and this holds a generator that renders
      // per object by other means to the same rule.
      if (entityNarrowed && file.sourceNode !== undefined && wholeKeys.has(file.sourceNode) && !selectedKeys.has(file.sourceNode)) continue;
      const fullPath = join(writeOutDir, file.path);
      const collision = emitted.find((prev) => prev.fullPath === fullPath);
      if (collision) {
        // #266 — identical bytes at the same path are not a conflict: either
        // emission produces exactly the same file, so keep the first and move on.
        // This is what makes a SHARED artifact rendered from the whole loaded root
        // (the shared `enums.ts`, emitted by every entityFile() instance) work in a
        // config that runs more than one instance against one target — previously
        // the build failed on an emission colliding with a copy of itself. Content
        // that genuinely DIFFERS is still a hard error: the outcome would depend on
        // generator order, which is exactly the ambiguity this guard exists to catch.
        if (collision.content === file.content) continue;
        throw new CodegenError(
          `Output path collision: "${fullPath}" emitted by both ` +
          `"${collision.generatedBy}" and "${generator.name}". ` +
          `Adjust one generator's filter or output path.`,
        );
      }
      emitted.push({
        fullPath,
        content: file.content,
        generatedBy: generator.name,
        ...(generator.handEdits !== undefined && { handEdits: generator.handEdits }),
        ...(generator.handFilled === true && { handFilled: true }),
        ...(file.sourceNode !== undefined && { sourceNode: file.sourceNode }),
      });
    }
  }

  // Nothing in a model with no object of its own was for any wired generator: the answer an
  // empty model gets, and no write phase, so what an earlier run wrote is left alone.
  if (noEntities !== undefined && emitted.length === 0) {
    warnings.push(noEntities);
    return { files: [], warnings, conflicts: [] };
  }

  // One line for every wired generator that matched nothing — see the note at the
  // collection site. Deliberately AFTER the loop so the message is a single line
  // naming all of them, and deliberately a warning: emitting nothing is frequently
  // the correct outcome, and a gate that failed on it would be wrong more often
  // than right.
  if (emptyGenerators.size > 0) {
    const names = [...emptyGenerators].sort();
    warnings.push(
      `${names.length} wired generator(s) matched nothing and wrote no file: ` +
        `${names.join(", ")}. That is often correct — a generator whose metadata this ` +
        `model does not declare has nothing to emit. It is reported because a run that ` +
        `emitted nothing and a run that did the work otherwise look identical.`,
    );
  }

  // 4b. Output checks (`Generator.checkRunOutput`): after every generator, so a check sees what
  // the generators after its own emitted; before the write, so a failed check writes nothing.
  if (checked.length > 0) {
    const byPath = new Map(emitted.map((f) => [f.fullPath, f.content]));
    const swept = projectRoot !== undefined && opts.generatorNames === undefined && baseline !== "adopt" && !entityNarrowed
      ? new Set(listGeneratedPaths(genStateDir).map((p) => resolve(projectRoot, p)))
      : new Set<string>();
    const read = (fullPath: string): string | undefined => {
      const mine = byPath.get(fullPath);
      if (mine !== undefined) return mine;
      if (swept.has(resolve(fullPath))) return undefined;
      try {
        return readFileSync(fullPath, "utf8");
      } catch {
        return undefined;
      }
    };
    for (const { generator, own } of checked) {
      const problems = generator.checkRunOutput!({ own, read });
      if (problems.length > 0) throw new Error(`[${generator.name}] ${problems.join("; ")}`);
    }
  }

  // 4c. Text a generator built by stringifying an object (a template literal or `+` over a
  // fragment, a writer piece or a model node) reads `[object Object]` where the code should be.
  // It compiles often enough to slip through, so it is refused by name here, before the write,
  // in gen and in verify alike. Written as the exact string literal `"[object Object]"` it is
  // code on purpose (an emitted query-string encoder mirroring JavaScript's), so that is allowed,
  // and so is the marker when a string value in the model carries it (prose copied into output).
  const stringified = emitted.filter((f) => STRINGIFIED_OBJECT_RE.test(f.content));
  if (stringified.length > 0 && !modelMentions(root, STRINGIFIED_OBJECT)) {
    const named = stringified.map((f) => `${projectRoot === undefined ? f.fullPath : relative(projectRoot, f.fullPath)} (generator "${f.generatedBy}")`);
    throw new Error(
      `ERR_GEN_STRINGIFIED_OBJECT: generated output contains "${STRINGIFIED_OBJECT}", which no string in the model ` +
        `carries, so none of this run's ` +
        `files were written: ${named.join("; ")}. A generator turned an object into text, most often a ` +
        `fragment (Frag) put in a template literal, joined or added to a string. Splice it into frag(...) ` +
        `or write it with a TsWriter (w.line(..., f), w.fragment(f)) instead.`,
    );
  }

  // 4d. The caller's check of the emitted text (`checkEmitted`): before the write, so a file
  // that does not parse is never written, merged or recorded, and `verify --codegen` (a dry
  // run through here) fails on it instead of reporting the tree in sync.
  if (opts.checkEmitted !== undefined) {
    const problems = opts.checkEmitted(emitted);
    if (problems.length > 0) {
      throw new Error(
        `generated code does not parse, so none of this run's files were written: ${problems.join("; ")}. ` +
          `An owned generator copied in 1.2 or earlier may be composing engine fragments with ts-poet ` +
          `(joinCode), which repeats each fragment's imports; see CHANGELOG "Upgrading from 1.2.0".`,
      );
    }
  }

  // 5. Write phase.
  const writes: WriteResult[] = [];
  const conflicts: WriteResult[] = [];

  // FR-038 §8 — reconcile files a previous run generated that this run does not.
  //
  // Gated on a real `projectRoot` for a load-bearing reason, not caution: without
  // one, `decideAndWrite` keys each snapshot by a hash of its absolute path
  // instead of a project-relative path, so gen-state holds no path to resolve and
  // reconciliation has nothing to reason about. That gate is also what keeps
  // `verify --codegen` inert — it runs against a throwaway root whose gen-state is
  // empty — and what keeps programmatic/test callers from ever deleting a file.
  // Refusals are reported ONE of two ways, and which one matters more than the
  // wording. A project with no manifest at all predates the manifest being
  // committed: every refusal in it has the SAME single cause and the same one-line
  // fix, so N per-file warnings would be a wall that buries the instruction — the
  // hostile-first-contact outcome that gets a tool switched off. A project that DOES
  // have a manifest is refusing because specific files were edited, and there the
  // per-file naming is the actionable part.
  //
  // Self-extinguishing: once the manifest is committed, the aggregate never fires
  // again.
  const MAX_NAMED = 5;
  const reportRefusals = (): void => {
    const refused = writes.filter((w) => w.status === "refused");
    if (refused.length === 0) return;

    if (!hadHashManifest) {
      const names = refused.slice(0, MAX_NAMED).map((w) => relativeForDisplay(w.path));
      const more = refused.length > MAX_NAMED ? `, and ${refused.length - MAX_NAMED} more` : "";
      warnings.push(
        `Refused to overwrite ${refused.length} existing file(s), and this project has ` +
        `no codegen hash manifest — so 'meta gen' cannot tell your edits from its own ` +
        `stale output, and it will not guess. This is the expected first run for a ` +
        `project created before the manifest was committed. ` +
        `ONE-TIME FIX: re-run with --baseline=adopt — it records the files you have as ` +
        `the merge base and writes NOTHING — then commit ` +
        `'.metaobjects/.gen-state/.hashes/' (un-ignore it in .metaobjects/.gitignore ` +
        `with '.gen-state/*' + '!.gen-state/.hashes/') and run 'meta gen' again, where ` +
        `the regeneration arrives as its own reviewable diff. Adopting DECLARES these files ` +
        `to be generated output, so an edit already inside one of them is part of the ` +
        `baseline and that regeneration will replace it — commit before you run it. ` +
        `To write fresh output NOW and DISCARD any hand edits in these files, ` +
        `--baseline=fresh does both in one step. Files: ${names.join(", ")}${more}.`,
      );
      return;
    }

    for (const w of refused) {
      warnings.push(
        `Refused to overwrite ${w.path}: ${w.conflictHint ?? "content differs and could not be verified as generated."}`,
      );
    }

    // The recovery, ONCE — for the same reason the no-manifest branch above aggregates:
    // it is the same three commands whether one file refused or sixteen, and repeating
    // it per file buries it.
    //
    // It is stated as a SEQUENCE rather than a menu because there is exactly one way to
    // keep an edit here and it is not obvious: a three-way merge needs a base, the
    // `.gen-state` bodies are gitignored, and this machine has none — so the base has to
    // be manufactured first. `--baseline=fresh` writes fresh output AND seeds the missing
    // snapshot; restoring the file from git then puts the edit back with a base now
    // present, and the next run merges it. Verified end to end (refused → overwrite →
    // merged, edit intact).
    //
    // Two remedies were removed from the per-file hint and are not restored here as
    // universal advice. "Move the edit into a non-generated file" holds only where the
    // edit CAN live elsewhere — a `requirementTests()` stub's body cannot, because the
    // test name is the link to the requirement and the stub's own header forbids renaming
    // it. "--baseline=fresh" alone is a discard, and is named as one.
    warnings.push(
      `To KEEP your version of the file(s) above, the edit must be committed first — ` +
      `then: 'meta gen --baseline=fresh' (writes fresh output over them and seeds the ` +
      `missing .gen-state snapshot), 'git checkout -- <paths>' to bring your version back, ` +
      `then 'meta gen' again — the snapshot now exists, so the edit merges. ` +
      `To DISCARD your version instead, '--baseline=fresh' on its own is the whole answer. ` +
      `Moving the edit into a non-generated file works only where the edit can live outside ` +
      `the generated one; a requirementTests() stub's body cannot, since the test name is ` +
      `its link to the requirement.`,
    );
  };

  // `--baseline=adopt` — the counterpart of the aggregate above, and aggregated for the
  // same reason: every adopted file has one cause and one next step. Reported even though
  // nothing failed, because a run that writes nothing and exits 0 is otherwise
  // indistinguishable from a no-op, and the file it DID produce (the hash manifest) is the
  // one the adopter now has to commit.
  const reportAdoptions = (): void => {
    const adopted = writes.filter((w) => w.status === "adopted");
    if (adopted.length === 0) return;
    const names = adopted.slice(0, MAX_NAMED).map((w) => relativeForDisplay(w.path));
    const more = adopted.length > MAX_NAMED ? `, and ${adopted.length - MAX_NAMED} more` : "";
    warnings.push(
      `Recorded ${adopted.length} existing file(s) as the codegen baseline and wrote ` +
      `nothing. NEXT: commit '.metaobjects/.gen-state/.hashes/' (un-ignore it in ` +
      `.metaobjects/.gitignore with '.gen-state/*' + '!.gen-state/.hashes/'), then run ` +
      `'meta gen' — these files regenerate normally from here, as their own reviewable ` +
      `diff. Adopting DECLARED them to be generated output: an edit already inside one is ` +
      `part of the baseline and that regeneration will replace it, so check the diff ` +
      `against git. Edits you make FROM NOW ON merge, because the base now exists. ` +
      `Files: ${names.join(", ")}${more}.`,
    );
  };

  // The run-wide jobs, AFTER every opt-in policy job: the first decision on a path wins,
  // and a policy that sets `force` must get to decide before this job refuses the path.
  //
  // Only a run of the WHOLE declared list sweeps run-wide. `--generators` leaves the other
  // entries' output unproduced by construction, so all of it would look orphaned. The opt-in
  // policy jobs are scoped to their own generator's namespace and keep running there.
  // `--baseline=adopt` writes nothing, so it deletes nothing either.
  //
  // It covers every declared outDir, written this run or not, as `meta verify --codegen`
  // walks every declared outDir: a directory whose generators were all moved or removed
  // still holds their recorded output, and the gate tells the user `meta gen` deletes it.
  const sweepDirs = [...new Set([
    ...runOutDirs,
    ...Object.values(targets)
      .filter((t) => t.outDir.length > 0)
      .map((t) => (projectRoot !== undefined && !isAbsolute(t.outDir) ? resolve(projectRoot, t.outDir) : t.outDir)),
  ])];
  const sweepJobs: OrphanJob[] =
    opts.generatorNames === undefined && baseline !== "adopt"
      ? [
          ...orphanJobs,
          ...sweepDirs.map((writeOutDir) => {
            const nested = sweepDirs.filter((other) => isNestedIn(other, writeOutDir));
            const owns = (rel: string): boolean => {
              const full = resolve(writeOutDir, rel);
              return !nested.some((inner) => isNestedIn(full, inner) || full === inner);
            };
            return {
              generatorName: RUN_WIDE_SWEEP,
              writeOutDir,
              policy: outDirOverwrites.get(writeOutDir) === true
                ? { owns, force: true }
                : { owns },
            };
          }),
        ]
      : orphanJobs;

  let sweepRefused = false;
  const sweep = (dryRun: boolean): void => {
    if (projectRoot === undefined || sweepJobs.length === 0) return;

    // NEVER reconcile a PARTIAL run. `meta gen <entity>` narrows the object set, so
    // `emitted` is a subset of the full output BY CONSTRUCTION — every path belonging
    // to an unselected entity looks exactly like an orphan, and the untouched ones get
    // deleted. The shipped `requirementTests()` escapes only by accident (it walks
    // `ctx.loadedRoot` and ignores `ctx.matches`); any app generator that honours
    // `ctx.matches` — the documented, encouraged composition — would wipe every
    // non-selected entity's output on a routine filtered run.
    //
    // The runner is the ONLY layer that knows the run was partial: a generator sees a
    // narrowed entity list and cannot tell it from a model that genuinely has one
    // entity. So the guard has to live here.
    if (opts.entityFilter !== undefined && opts.entityFilter.length > 0) {
      // Say it only when something was ACTUALLY withheld. With no previously-generated
      // path outside this run's own output there are no orphan candidates at all, so
      // the sweep provably no-ops and there is nothing to report. `meta gen <entity>`
      // is a routine command; warning on every one of them teaches the reader to skim
      // the message, which is how the real one gets skimmed too.
      //
      // Note the manifest is NOT empty here even on a first run — the writes above have
      // already recorded this run's own paths in it — so the emitted set has to come
      // out before counting. Computing the candidate set is safe on a filtered run;
      // what must never happen is ACTING on it.
      //
      // A non-empty candidate set is the FLOOR, not proof that a specific file would
      // have been removed: whether one falls inside an opting-in generator's namespace
      // is the reconcile's answer, and running that is the thing being skipped.
      const emittedRel = new Set(emitted.map((f) => relative(projectRoot, f.fullPath)));
      const withheld = listGeneratedPaths(genStateDir).filter((p) => !emittedRel.has(p));
      if (withheld.length > 0) {
        warnings.push(
          `Skipped orphan cleanup: this run generated only ${opts.entityFilter.join(", ")}, ` +
          `so it cannot tell a file belonging to an unselected entity from one that is no ` +
          `longer generated. Run 'meta gen' with no entity filter to reconcile deletions.`,
        );
      }
      return;
    }
    const result = sweepOrphans({
      genStateDir,
      projectRoot,
      emittedRelPaths: emitted.map((f) => relative(projectRoot, f.fullPath)),
      jobs: sweepJobs,
      dryRun,
    });
    // Both kinds are the same file outcome — gone. What differs is what it cost,
    // which is what the warning below is for.
    for (const relPath of [...result.removed, ...result.forced]) {
      writes.push({ path: join(projectRoot, relPath), status: "removed" });
    }
    if (result.refused.length > 0) {
      sweepRefused = true;
      // Grouped by the generator that refused, so each message names a generator the
      // project actually registered. `orphanPolicy` is generic and apps are encouraged
      // to compose their own, so one blanket message naming `requirement-tests` would
      // be wrong for precisely the users the seam exists for.
      const byGenerator = new Map<string, string[]>();
      for (const relPath of result.refused) {
        const owner = result.refusedBy.get(relPath) ?? "orphan cleanup";
        const list = byGenerator.get(owner);
        if (list === undefined) byGenerator.set(owner, [relPath]);
        else list.push(relPath);
      }
      for (const [owner, paths] of byGenerator) {
        warnings.push(refusedOrphanMessage(paths, owner, root));
      }
    }
    // `handEdits: "overwrite"` asked for these, so each is named on its own line: a
    // discarded edit is never silent.
    const discarded = result.forced.filter((relPath) => {
      const by = result.forcedBy.get(relPath);
      return by === RUN_WIDE_SWEEP || (by !== undefined && overwriteOwners.has(by));
    });
    for (const relPath of discarded) {
      warnings.push(
        `${dryRun ? "would delete" : "deleted"} hand-edited ${relPath}, which no generator emits any more ` +
          `(handEdits: "overwrite")`,
      );
    }
    const policyForced = result.forced.filter((relPath) => !discarded.includes(relPath));
    if (policyForced.length > 0) {
      warnings.push(
        `Deleted ${policyForced.length} hand-edited generated file(s) because a ` +
        `generator's orphanPolicy sets force: ${policyForced.join(", ")}. ` +
        `Hand-written content in them is gone — recover from version control.`,
      );
    }
  };

  // Asked here, before either branch below, so a preview and the run it previews decide alike.
  if (opts.rebuildMergeBase !== undefined) {
    const refusedForWantOfBase = emitted.some((f) =>
      !outsideProject(f.fullPath) && lacksMergeBase(f.fullPath, f.content, policyFor(f.fullPath, f.handEdits)));
    if (refusedForWantOfBase) rebuiltBases = await opts.rebuildMergeBase();
  }

  // --dry-run: report what WOULD be written and touch nothing — no output files
  // and no .gen-state/ snapshot (writing the snapshot would silently re-baseline
  // the merge base, so a later real run could skip a genuinely-needed write).
  if (opts.dryRun === true) {
    for (const file of emitted) {
      // Ask the same policy the real run asks, in a read-only mode. This used to be
      // `existsSync(...) ? "overwrite" : "new"`, which previewed a hand-edited file
      // as "overwrite" while the real run refused it — the one case the preview most
      // needs to be right about. A merge outcome is still coarse (see
      // previewWriteStatus), because clean-vs-conflicted is unknowable without merging.
      const policyOpts = policyFor(file.fullPath, file.handEdits);
      writes.push({
        path: file.fullPath,
        status: previewWriteStatus(file.fullPath, file.content, policyOpts),
      });
    }
    reportRefusals();
    noteUntracked();
    reportAdoptions();
    // A preview that hides a pending deletion is worse than no preview at all, so
    // the sweep still runs — in decide-and-report mode, touching nothing.
    sweep(true);
    return {
      files: writes,
      warnings,
      conflicts,
      handEditsOverwrite: handEditsOverwrite(),
      handFilledPaths: handFilledPaths(),
      orphanSweepJobs: sweepJobs,
      rendered: new Map(emitted.map((f) => [f.fullPath, f.content])),
      renderedBy: new Map(emitted.map((f) => [f.fullPath, f.generatedBy])),
    };
  }

  // The whole write phase shares one in-memory manifest, written once at its end — the
  // writes, the provenance and the sweep all record into it. See `withManifestBatch`.
  withManifestBatch(genStateDir, () => {
    for (const file of emitted) {
      // Key the snapshot by project-relative path so multi-target projects keep
      // distinct entries (e.g. `database/Post.ts` vs `web/Post.queries.ts`).
      // Without an explicit projectRoot we let decideAndWrite derive a stable
      // hash-of-path key — fine for ephemeral test runs.
      const result = decideAndWrite(file.fullPath, file.content, policyFor(file.fullPath, file.handEdits));
      writes.push(result);
      if (result.discardedEdit === true) {
        warnings.push(
          `overwrote hand-edited ${relativeForDisplay(file.fullPath)} with fresh output ` +
            `(handEdits: "overwrite" on ${file.generatedBy})`,
        );
      }
      if (result.status === "conflict") {
        conflicts.push(result);
        warnings.push(
          `Merge conflict in ${file.fullPath}: resolve diff3 markers and re-run ` +
          `'meta gen' to advance the canonical state.`,
        );
      }
      // Refusals are reported together after the loop (see reportRefusals) so a
      // whole-project cause can be stated once instead of once per file.
    }

    reportRefusals();
    noteUntracked();
    reportAdoptions();

    // G3 — which node each recorded file came from, beside its hash. Only with a real
    // projectRoot: without one the manifest is keyed by path hashes, not paths.
    if (projectRoot !== undefined) {
      const provenance = new Map<string, GeneratedProvenance>();
      for (const file of emitted) {
        if (outsideProject(file.fullPath)) continue;
        // The same key policyFor gives the write, so the two always name one entry.
        provenance.set(relative(projectRoot, file.fullPath), {
          generatedBy: file.generatedBy,
          ...(file.sourceNode !== undefined && { sourceNode: file.sourceNode }),
        });
      }
      recordGeneratedProvenance(genStateDir, provenance);
    }

    // Sweep AFTER the writes: writing is the primary job, and a deletion that runs
    // first would be unrecoverable if a later write threw. Ordering cannot change
    // the decision — a path this run emitted is never an orphan either way.
    sweep(false);
  }, root.objects().map((o) => ({ name: o.name, package: effectivePackage(o) ?? "" })));

  // #232 — stamp the engine version that produced this snapshot, so the NEXT gen can
  // detect an engine change. Written after a successful run only, and only by a run that
  // declared a generator: a config that declares nothing writes nothing (ADR-0034
  // Amendment 9), tool state included.
  if (installedEngine !== undefined && config.generators.length > 0) saveEngineVersion(genStateDir, installedEngine);

  return {
    files: writes, warnings, conflicts, handEditsOverwrite: handEditsOverwrite(), handFilledPaths: handFilledPaths(), orphanSweepJobs: sweepJobs,
    outsidePaths, sweepRefused,
  };
}

/**
 * The stable (registry) name of a generator: the catalog entry whose factory builds a
 * generator of the same implementation name, or the implementation name itself when no entry
 * does (a generator of the project's own). An owned copy keeps its packaged implementation
 * name, so it answers to the same stable name.
 */
export function stableGeneratorName(
  generator: Generator,
  catalog: Record<string, GeneratorRegistryEntry>,
): string {
  for (const entry of Object.values(catalog)) {
    if (entry.factory().name === generator.name) return entry.name;
  }
  return generator.name;
}

/** The stable names of the generators a config declares, in order. */
export function declaredGeneratorNames(
  config: MetaobjectsGenConfig,
  catalog: Record<string, GeneratorRegistryEntry> = generatorRegistry,
): string[] {
  const on = partitionGeneratorsOff(config.generators, config.generatorsOff, catalog).on;
  return normalizeConfig({ ...config, generators: on }).generators.map((g) => stableGeneratorName(g, catalog));
}

/** The categories a config turns off with `generatorsOff` that it also declares, in that order. */
export function offGeneratorNames(
  config: MetaobjectsGenConfig,
  catalog: Record<string, GeneratorRegistryEntry> = generatorRegistry,
): string[] {
  return partitionGeneratorsOff(config.generators, config.generatorsOff, catalog).off;
}

/** The refusal for `--generators` naming a generator the config does not declare, or turns off. */
export function undeclaredGeneratorsMessage(
  unknown: readonly string[],
  declared: readonly string[],
  off: readonly string[] = [],
): string {
  const offNamed = unknown.filter((n) => off.includes(n));
  const missing = unknown.filter((n) => !off.includes(n));
  const parts: string[] = [];
  if (missing.length > 0) {
    parts.push(
      `--generators names ${missing.map((n) => `"${n}"`).join(", ")}, which metaobjects.config.ts does ` +
        "not declare. --generators narrows a run to declared entries and never adds one: declare it " +
        "in `generators` first.",
    );
  }
  if (offNamed.length > 0) {
    parts.push(
      `--generators names ${offNamed.map((n) => `"${n}"`).join(", ")}, which generatorsOff turns off. ` +
        "Remove the name from generatorsOff in metaobjects.config.ts to turn the category back on.",
    );
  }
  return parts.join(" ") + " Declared: " + (declared.length > 0 ? declared.join(", ") : "none") + ".";
}

/** Memoize a zero-argument callback: called at most once, and only when first asked. */
function once<T>(fn: () => T): () => T {
  let done = false;
  let value: T | undefined;
  return () => {
    if (!done) {
      value = fn();
      done = true;
    }
    return value as T;
  };
}

/** What the runner says about a generator that still sets markers 1.3.0 removed. */
export function removedMarkersMessage(name: string, markers: readonly string[]): string {
  const each = markers.map((m) => `\`${m}\` → ${REMOVED_GENERATOR_MARKERS[m] ?? "(removed)"}`).join("; ");
  return (
    `Generator "${name}" sets ${markers.length === 1 ? "a marker" : "markers"} 1.3.0 removed: ${each}. ` +
    `It is an owned copy from 1.2 or earlier. Replace ${markers.length === 1 ? "it" : "them"} with the ` +
    `\`provides\` declaration shown, or re-eject it with \`meta eject <generator> --force\`.`
  );
}

// server/typescript/packages/sdk/src/collection.ts
//
// Phase-1 metadata-source-resolution — the single authority.
//
// `resolveCollection()` composes discovery (`discovery.ts`), config
// (`config.ts`), source resolution (`sources.ts`) and the scope engine
// (`scope.ts`) into one function that decides where a project's metadata
// lives. `metaobjects/` is the DEFAULT value of `sources`, never a
// requirement — a project that declares nothing still resolves exactly as
// today (`DEFAULT_SOURCES` in `sources.ts`); a project that declares
// `sources` can point anywhere. No other call site may assume the directory
// name — this is where that assumption is allowed to live, exactly once.
import { dirname, extname, join, relative, resolve, sep } from "node:path";
import { readdir, readFile } from "node:fs/promises";
import {
  ParseError,
  codeSource,
  packageOfResolutionKey,
  SUBTYPE_ROOT,
  TYPE_METADATA,
  DEFAULT_PHYSICAL_NAMING,
  type PhysicalNaming,
  type WireFormat,
  DEFAULT_WIRE_FORMAT,
  DEFAULT_RULES_SETTINGS,
  type RulesSettings,
  type EnumDefaults,
  type ApiGuardMode,
  type ApiRowCheckMode,
  type TenancySettings,
  type ApiPagination,
  type UnknownFieldsMode,
  DEFAULT_ENUM_DEFAULTS,
} from "@metaobjectsdev/metadata";
import { appendOnlyFromConfig, apiGuardFromConfig, apiRowCheckFromConfig, apiPaginationFromConfig, apiUnknownFieldsFromConfig, CONFIG_FILE, enumDefaultsFromConfig, loadConfig, physicalNamingFromConfig, rulesSettingsFromConfig, tenancyFromConfig, tenancyGlobalKeysFromConfig, wireFormatFromConfig, type Config, type HandEditsPolicy } from "./config.js";
import { discoverCollectionRoot, exists, isDir } from "./discovery.js";
import { compileScope, matchesScope, type Scope } from "./scope.js";
import { DEFAULT_METADATA_DIR, DEFAULT_METAOBJECTS_DIR, isMetadataFile } from "./metadata-files.js";
import {
  explicitlyIncludes,
  importedNodesOf,
  importedPackagesOf,
  readLock,
  verifySnapshot,
  type DependencySpec,
  type ResolvedDependency,
} from "./dependencies.js";
import {
  DEFAULT_SOURCES,
  orderedPathSpecs,
  resolveSpecPath,
  resolveSources,
  type ResolvedSource,
  type SourceSpec,
} from "./sources.js";

/** The `FileSource` id prefix of a reference source's file (`ref:<config-relative path>`). */
export const REFERENCE_ID_PREFIX = "ref:";

export interface Collection {
  /** Directory whose config declared this collection (or the resolved start
   *  directory, when nothing was discovered and the default applies). */
  readonly configDir: string;
  /** Canonically-ordered absolute metadata file paths — see `resolveSources`.
   *  Canonical, not sorted: within a directory source the walk order the
   *  toolchain has always used is preserved, because it survives into
   *  generated output.
   *
   *  FR-023: a project with dependencies leads with their snapshot ARTIFACTS,
   *  in dependency-name order, then its own files ({@link ownFiles}) — the
   *  bases a consumer's `extends` and `overlay: true` resolve against must be
   *  in the tree before the declarations that amend them. A project with no
   *  dependencies gets exactly the list it always got. */
  readonly files: readonly string[];
  /** Same set, carrying the contributing spec for provenance. */
  readonly sources: readonly ResolvedSource[];
  /** The distinct roots the declared source specs resolve to, absolute, in the
   *  same canonical (content) order `files` uses. Derived from the DECLARED
   *  specs, not from the resolved files, so a source directory that legitimately
   *  holds no metadata still appears — a consumer listing "where this model
   *  comes from" (the docs site, `docsSiteFile()`, groups its pages by source root) must not
   *  silently lose a declared source because it happens to be empty today. */
  readonly sourceRoots: readonly string[];
  /** FR-023 — the project's OWN metadata files: `files` without the dependency
   *  artifacts it leads with. Identical to `files` when nothing is imported. */
  readonly ownFiles: readonly string[];
  /** FR-023 — the resolved dependencies, in dependency-NAME order (never the
   *  config's declaration order), each verified against `.metaobjects/deps.lock.json`
   *  before this resolves. Empty for a project that declares none. */
  readonly dependencies: readonly ResolvedDependency[];
  /** FR-043 — the shipped-library selection this project declares, as authored.
   *  Path-like tokens (`"iam"`, `"iam/db"`). Empty for a project that names none,
   *  which is every project that has not asked for one. */
  readonly libraries: readonly string[];
  /** ADR-0058 — the project's physical-naming rules (`naming` in `.metaobjects/config.json`),
   *  defaults applied. `loadMemory` sets them on the loaded root, so every resolver reads them. */
  readonly physicalNaming: PhysicalNaming;
  /** The `wire` block of the project config (ADR-0019 Amendment 2), default when absent. */
  readonly wireFormat: WireFormat;
  /** The `rules` and `verify` blocks of the project config (ADR-0066), each absent key at its default. */
  readonly rulesSettings: RulesSettings;
  /** The `enums` block of the project config (string-stored enum defaults), none when absent.
   *  Optional so a hand-built Collection from before the block existed still type-checks. */
  readonly enumDefaults?: EnumDefaults | undefined;
  /** The `api.pagination` block of the project config; undefined when the project declares none.
   *  Optional so a hand-built Collection from before the block existed still type-checks. */
  readonly apiPagination?: ApiPagination | undefined;
  /** `api.unknownFields`, undefined when the config declares none (the default, `reject`). */
  readonly apiUnknownFields?: UnknownFieldsMode | undefined;
  /** `api.guard`, undefined when the config declares none (behaves as `open`, with `WARN_ROUTES_UNGUARDED`). */
  readonly apiGuard?: ApiGuardMode | undefined;
  /** `api.rowCheck` (ADR-0073), undefined when the config declares none (behaves as `off`). */
  readonly apiRowCheck?: ApiRowCheckMode | undefined;
  /** Tenant scoping (`tenancy`, ADR-0072); undefined when the project declares none. */
  readonly tenancy?: TenancySettings | undefined;
  /** The append-only objects (`appendOnly`, ADR-0074); undefined when the project lists none. */
  readonly appendOnly?: readonly string[] | undefined;
  /** `verify.tenancy.globalKeys`: the keys unique across tenants on purpose. */
  readonly tenancyGlobalKeys?: readonly string[] | undefined;
  /** `migrate.dialect` of the project config, when set: the project chose `meta migrate` (the
   *  reference migration helper), so the agent pages give its steps. */
  readonly migrateDialect: string | undefined;
  /** `migrate.conventions` of the project config — a schema-conventions preset name — when set. */
  readonly schemaConventions: string | undefined;
  /** `migrate.checks.skipRedundant` of the project config: leave out the validator CHECKs a
   *  column type already enforces. False when absent. */
  readonly skipRedundantChecks: boolean;
  /** `migrate.foreignKeyIndexes` in `.metaobjects/config.json`: index every foreign key the
   *  conventions leave without one. Absent = false. Read by every expected-schema build and by
   *  the mapping generators. */
  readonly foreignKeyIndexes: boolean;
  /** `migrate.foreignKeyTargets` in `.metaobjects/config.json`: `refuse` (the default) stops a
   *  migrate or a database verify on a foreign key whose target is not a unique key; `warn`
   *  reports it and carries on. */
  readonly foreignKeyTargets: "refuse" | "warn";
  /** `verify.handEdits` in `.metaobjects/config.json`: whether `meta verify --codegen` FAILS on a
   *  hand-edited generated file (`fail`) or lists it as a notice (`notice`). Undefined when the
   *  project does not say, which behaves as `notice`. */
  readonly handEdits: HandEditsPolicy | undefined;
  /** FR-023 — the `FileSource` id each file loads under, for the dependency
   *  ARTIFACTS only (`dep:<name>/<artifact>`); own files are absent and keep the
   *  default `basename(path)`. Threaded to `loadMemory` so every node an artifact
   *  contributed carries provenance naming the dependency rather than a filename
   *  that reads like a local file. */
  readonly fileIds: ReadonlyMap<string, string>;
  /** The `FileSource` ids of the project's REFERENCE files (`{ "path": …, "reference": true }`
   *  sources): `ref:<config-relative path>`, also present in {@link fileIds}. A top-level node
   *  every one of whose declarations came from these ids is a reference node — it loads and
   *  resolves, and no generator here emits it (`MetaRoot.referenceNodes`). Empty when the
   *  project declares no reference source. */
  readonly referenceIds: ReadonlySet<string>;
  /** FR-023 — the sorted union of every dependency's `packages`: THE exclusion
   *  key (DESIGN §11.5). Package-keyed, not node-keyed. */
  readonly importedPackages: readonly string[];
  /** FR-023 — the union of every dependency's `nodes`. Read by ONE consumer, the
   *  `ERR_DEPENDENCY_PACKAGE_NOT_OWNED` refusal, which needs it to tell an
   *  overlay of an imported node from a new local declaration in its package. NOT
   *  the exclusion key. */
  readonly importedNodes: ReadonlySet<string>;
  /** FR-023 — is `fqn` in a package one of this project's dependencies owns?
   *  Imported metadata is loaded so the project's own model can RESOLVE against
   *  it, and excluded from every action surface unless the project's own scope
   *  names its package (DESIGN §11.1 item 2). */
  readonly imported: (fqn: string) => boolean;
  /**
   * Output filter for codegen: does this fully-qualified name survive the
   * collection's `scope`? Always defined — an unconfigured project compiles to
   * an empty include/exclude, which admits everything, so callers pass this
   * through unconditionally rather than branching.
   *
   * A PREDICATE rather than the `CompiledScope` it closes over, because nothing
   * consumes a compiled scope as a compiled scope: every consumer immediately
   * wrapped it in exactly this lambda, and `migrateScopePatterns` exists
   * precisely because the compiled form cannot be shown to a human.
   * `compileScope`/`matchesScope` stay exported for the conformance corpus.
   */
  readonly inScope: (fqn: string) => boolean;
  /**
   * True when `fqn` matches any pattern in `scope.exclude`. Read by codegen to
   * refuse generating when `scope.exclude` rules out a dependency's value object
   * that generated code reaches. Optional so hand-built test collections stay valid.
   */
  readonly excludedByScope?: (fqn: string) => boolean;
  /**
   * Requirement-coverage filter: only the dependency-import rule of `inScope`.
   * An entity from a dependency's snapshot is not this project's to claim unless
   * `scope.include` names its package; the project's own `scope` patterns narrow
   * codegen output and never the coverage denominator (T18 ruling, all ports).
   */
  readonly inCoverage: (fqn: string) => boolean;
  /**
   * FR-023 — is the requirement at `fqn` (its effective package, `::`, its dotted path) part
   * of this project's ledger? Its own requirements always are; a dependency's are only when
   * `requirements.inherit` NAMES the dependency's package (the `explicitlyIncludes` rule).
   * Read by the requirement gate, its summary and lint, and the requirement-tests generator.
   */
  readonly inLedger: (fqn: string) => boolean;
  /** Output filter for migrate/verify --db (`migrate.scope`). Undefined => the
   *  command governs everything loaded, and that undefined is load-bearing: it
   *  is what leaves the expected schema untouched (migrate-ts `scope.ts`). */
  readonly inMigrateScope: ((fqn: string) => boolean) | undefined;
  /** The patterns `inMigrateScope` was compiled FROM, for diagnostics only —
   *  `compileScope` produces RegExps, and a regex source is not something to
   *  show an author who wrote `acme::platform::**`. Carried so the "your scope
   *  matched nothing" refusal can name the patterns that missed. Always in
   *  lockstep with `inMigrateScope`: both undefined, or both present. */
  readonly migrateScopePatterns: readonly string[] | undefined;
  /** FR-023 — the user's declared `migrate.scope` ALONE, before the imported
   *  suppression `inMigrateScope` composes onto it. In lockstep with
   *  `migrateScopePatterns` (both undefined, or both present), which is what
   *  keeps the "your migrate.scope matched nothing" refusal reading the DECLARED
   *  scope rather than the composed one. */
  readonly declaredMigrateScope: ((fqn: string) => boolean) | undefined;
}

/** The canonical-JSON document root key (`metadata.root`) and the sigil-free
 *  YAML root mapping key (`metadata:`, at column 0 — ADR-0006), built from the
 *  metamodel constants rather than spelled out. */
const JSON_ROOT_KEY = `${TYPE_METADATA}.${SUBTYPE_ROOT}`;
const YAML_ROOT_KEY = new RegExp(`^${TYPE_METADATA}\\s*:`, "m");

/** Bound on the sniff below: one hit is enough to diagnose, and this runs only
 *  on a path that has already failed. */
const MAX_SNIFFED_FILES = 20;

/**
 * Cheap "is this file a metadata DOCUMENT?" sniff — for a diagnostic, never for
 * loading. It decides whether to change an error MESSAGE; nothing downstream
 * reads its answer, and a false negative costs only the generic message.
 *
 * A file-EXTENSION test cannot answer this: `package.json` and `tsconfig.json`
 * carry a recognized metadata extension ({@link isMetadataFile}), so every JS
 * project root that has no metadata yet would be misdiagnosed as a metadata
 * directory — a confidently wrong hint, which is worse than the generic one it
 * would replace. The document root is `metadata.root` in canonical JSON and the
 * sigil-free `metadata:` key in YAML authoring (ADR-0006), so those are what
 * this looks for.
 */
async function sniffsAsMetadataDocument(file: string): Promise<boolean> {
  const text = await readFile(file, "utf8").catch(() => undefined);
  if (text === undefined) return false;
  if (extname(file).toLowerCase() !== ".json") {
    // YAML: the root mapping key, at column 0. Not a parse — this package has
    // no YAML parser, and acquiring one to improve an error message would be a
    // dependency bought with nothing.
    return YAML_ROOT_KEY.test(text);
  }
  try {
    const doc: unknown = JSON.parse(text);
    return typeof doc === "object" && doc !== null && JSON_ROOT_KEY in doc;
  } catch {
    return false;
  }
}

/**
 * Does `dir` hold metadata but carry no project marker — i.e. is it the
 * METADATA directory, handed to a command whose directory argument is the
 * PROJECT ROOT? (#344)
 *
 * That mistake is predictable rather than careless: the sibling `docs`
 * positionals in the Python and C# ports ARE the metadata directory, and all
 * three are spelled the same way. The generic diagnostic then advises declaring
 * `sources`, which from inside the metadata directory is a dead end.
 *
 * Only the top level is scanned. A metadata directory has metadata files in it;
 * recursing would walk `node_modules/` on the very input this must NOT
 * misdiagnose.
 */
async function holdsMetadataButIsNoRoot(dir: string, hasConfig: boolean): Promise<boolean> {
  // A directory carrying the marker IS a project root, by the only definition
  // of one there is (`discovery.ts`). Nothing to diagnose.
  if (hasConfig) return false;
  const entries = await readdir(dir).catch(() => [] as string[]);
  for (const entry of entries.filter(isMetadataFile).slice(0, MAX_SNIFFED_FILES)) {
    if (await sniffsAsMetadataDocument(join(dir, entry))) return true;
  }
  return false;
}

/** Narrow the zod-inferred `Config["scope"]` (whose `.optional()` fields are
 *  typed `T | undefined` even when present) down to `Scope`'s
 *  exactOptionalPropertyTypes-safe shape — a key is omitted entirely rather
 *  than assigned `undefined`. */
function toScope(spec: Config["scope"]): Scope {
  return {
    ...(spec?.include !== undefined && { include: spec.include }),
    ...(spec?.exclude !== undefined && { exclude: spec.exclude }),
  };
}

/**
 * THE single authority on where metadata lives. Every read path routes
 * through this — `metaobjects/` is the DEFAULT value of `sources`, never an
 * assumption baked into a call site.
 *
 * Resolution order: an explicit `opts.explicitDir` wins outright; otherwise
 * `discoverCollectionRoot` walks up from `startDir` for the nearest directory
 * carrying `.metaobjects/config.json` — the ONLY project marker (`discovery.ts`
 * says why a directory that merely holds metadata is not one) — falling back to
 * `startDir` itself when none is found. When the resolved directory carries a
 * config, its declared `sources`/`scope`/`migrate.scope` govern. Only a
 * genuinely ABSENT `config.json` falls through to `DEFAULT_SOURCES` — the same
 * directory the pre-source-resolution toolchain always read; a config.json
 * that EXISTS but fails to load (malformed JSON, schema violation) is the
 * author's error and propagates rather than silently degrading — a source
 * that fails to resolve must never look like one that was never declared.
 * Throws `ERR_COLLECTION_NOT_FOUND` only when BOTH have failed: no
 * `sources` were declared AND the default source directory does not exist
 * either.
 *
 * A declared source that fails to resolve is a different, louder failure —
 * `resolveSources` throws `ERR_SOURCE_UNRESOLVED` for that case; only the
 * DEFAULT is allowed to be silently absent.
 */
export async function resolveCollection(
  startDir: string,
  opts?: { explicitDir?: string },
): Promise<Collection> {
  const explicit = opts?.explicitDir;

  // Whether `configDir` carries a `config.json` — threaded through rather
  // than re-`stat`'d below. On the non-explicit path, `discoverCollectionRoot`
  // already proved it either way: it reports `hasConfig` from the same
  // `.metaobjects/config.json` probe that decided where to stop, and reports
  // false only after confirming that file is absent at every directory it
  // examined, `resolve(startDir)` included. A second `stat` of the identical
  // file would just re-prove what discovery established. The check is only
  // load-bearing on the `explicitDir` path, where discovery never runs at all.
  let configDir: string;
  let hasConfig: boolean;
  if (explicit !== undefined) {
    configDir = resolve(explicit);
    hasConfig = await exists(join(configDir, DEFAULT_METAOBJECTS_DIR, CONFIG_FILE));
  } else {
    ({ dir: configDir, hasConfig } = await discoverCollectionRoot(startDir));
  }

  let specs: readonly SourceSpec[] = DEFAULT_SOURCES;
  let scopeSpec: Config["scope"];
  let migrateSpec: string[] | undefined;
  let inheritSpec: string[] | undefined;
  let dependencySpecs: readonly DependencySpec[] = [];
  let libraries: readonly string[] = [];
  let physicalNaming: PhysicalNaming = DEFAULT_PHYSICAL_NAMING;
  let wireFormat: WireFormat = DEFAULT_WIRE_FORMAT;
  let rulesSettings: RulesSettings = DEFAULT_RULES_SETTINGS;
  let enumDefaults: EnumDefaults = DEFAULT_ENUM_DEFAULTS;
  let apiPagination: ApiPagination | undefined;
  let apiUnknownFields: UnknownFieldsMode | undefined;
  let apiGuard: ApiGuardMode | undefined;
  let apiRowCheck: ApiRowCheckMode | undefined;
  let tenancy: TenancySettings | undefined;
  let appendOnly: readonly string[] | undefined;
  let tenancyGlobalKeys: readonly string[] = [];
  let migrateDialect: string | undefined;
  let schemaConventions: string | undefined;
  let skipRedundantChecks = false;
  let foreignKeyIndexes = false;
  let foreignKeyTargets: "refuse" | "warn" = "refuse";
  let handEdits: HandEditsPolicy | undefined;

  if (hasConfig) {
    // No try/catch here: a config.json that EXISTS but fails to load
    // (malformed JSON, a ConfigSchema violation) propagates. Swallowing it
    // would make a typo'd config behave identically to no config at all —
    // silently generating from a possibly-stale `metaobjects/` with no
    // diagnostic, which is a worse failure than the one this design exists
    // to remove.
    const cfg = await loadConfig(join(configDir, DEFAULT_METAOBJECTS_DIR));
    if (cfg.sources.length > 0) specs = cfg.sources;
    scopeSpec = cfg.scope;
    migrateSpec = cfg.migrate?.scope;
    inheritSpec = cfg.requirements?.inherit;
    dependencySpecs = cfg.dependencies;
    libraries = cfg.libraries;
    physicalNaming = physicalNamingFromConfig(cfg);
    wireFormat = wireFormatFromConfig(cfg);
    rulesSettings = rulesSettingsFromConfig(cfg);
    enumDefaults = enumDefaultsFromConfig(cfg);
    apiPagination = apiPaginationFromConfig(cfg);
    apiUnknownFields = apiUnknownFieldsFromConfig(cfg);
    apiGuard = apiGuardFromConfig(cfg);
    apiRowCheck = apiRowCheckFromConfig(cfg);
    tenancy = tenancyFromConfig(cfg);
    appendOnly = appendOnlyFromConfig(cfg);
    tenancyGlobalKeys = tenancyGlobalKeysFromConfig(cfg);
    migrateDialect = cfg.migrate?.dialect;
    schemaConventions = cfg.migrate?.conventions;
    skipRedundantChecks = cfg.migrate?.checks?.skipRedundant === true;
    foreignKeyIndexes = cfg.migrate?.foreignKeyIndexes === true;
    foreignKeyTargets = cfg.migrate?.foreignKeyTargets ?? "refuse";
    handEdits = cfg.verify?.handEdits;
    // An unknown token is a hard config error naming the valid ones, while
    // `librarySources` keeps skipping one silently for a programmatic caller. The two
    // are deliberately different: an API caller asking for a library this version does
    // not ship should still be able to load its own metadata, but a token a HUMAN typed
    // into a config file is a mistake worth failing on — skipped, it resurfaces later as
    // ERR_UNRESOLVED_SUPER pointing at the adopter's own metadata, which is the wrong
    // place to send someone looking.
    //
    // The available list is TOKENS, not library names, so an adopter who typed
    // `iam/database` is shown `iam/db` rather than only the half they got right.
    if (libraries.length > 0) {
      const { knownLibraryTokens } = await import("@metaobjectsdev/metadata/library");
      const available = knownLibraryTokens();
      const unknown = libraries.filter((n) => !available.includes(n));
      if (unknown.length > 0) {
        throw new ParseError(
          `.metaobjects/config.json in ${configDir}: 'libraries' names unknown ` +
            `librar${unknown.length === 1 ? "y" : "ies"} ${JSON.stringify(unknown)}; ` +
            `available: ${JSON.stringify(available)}.`,
          { code: "ERR_UNKNOWN_LIBRARY", source: { format: "code", caller: "resolveCollection" } },
        );
      }
    }
  }

  // Only the DEFAULT is allowed to be absent — an explicitly declared source
  // that does not resolve is `resolveSources`'s ERR_SOURCE_UNRESOLVED, not this.
  //
  // This re-`stat`s a directory the non-explicit discovery walk may already
  // have probed, and that redundancy is intentional: it exists to produce the
  // friendlier `ERR_COLLECTION_NOT_FOUND` diagnostic below rather than the raw
  // `ERR_SOURCE_UNRESOLVED` `resolveSources` would throw on a genuinely missing
  // default directory. Trading that clearer error for one syscall is a bad
  // trade. It is also load-bearing outright on the `explicitDir` path and
  // whenever a discovered config declares no `sources`, where nothing has
  // probed it at all.
  if (specs === DEFAULT_SOURCES && !(await isDir(join(configDir, DEFAULT_METADATA_DIR)))) {
    // #344 — name the one wrong answer worth naming before falling back to the
    // generic advice. Told "declare sources" while standing in the metadata
    // directory, an author declares the metadata FILES, and the config schema
    // then rejects a bare string (a `sources` entry is `{ "path": … }`) — two
    // dead ends in a row for a caller whose only mistake was passing the
    // directory the sibling ports' `docs` positional wants.
    if (await holdsMetadataButIsNoRoot(configDir, hasConfig)) {
      const parent = dirname(configDir);
      const near = await discoverCollectionRoot(parent);
      const suggested = near.hasConfig ? near.dir : parent;
      throw new ParseError(
        `${configDir} looks like a metadata directory, not a project root — it holds metadata ` +
          `files but carries no ${DEFAULT_METAOBJECTS_DIR}/${CONFIG_FILE}. A directory argument here is ` +
          `the PROJECT ROOT that CONTAINS your metadata; where the metadata lives is then the root's ` +
          `"sources" (default: the "${DEFAULT_METADATA_DIR}" directory beneath it). Try ${suggested} instead.`,
        { code: "ERR_COLLECTION_NOT_FOUND", source: codeSource("resolveCollection") },
      );
    }
    throw new ParseError(
      `no metadata sources declared in ${configDir} and no default "${DEFAULT_METADATA_DIR}" directory found. ` +
        `Declare "sources" in ${DEFAULT_METAOBJECTS_DIR}/${CONFIG_FILE} — each entry is an OBJECT, ` +
        `e.g. "sources": [{ "path": "model" }] — or run 'meta init' to scaffold.`,
      { code: "ERR_COLLECTION_NOT_FOUND", source: codeSource("resolveCollection") },
    );
  }

  const ownSources = await resolveSources(configDir, specs);

  // FR-023 — the dependency snapshot, verified against the lock (DESIGN §4.2).
  // It resolves BEFORE the predicates below because every one of them closes
  // over what it returns. A project that declares no dependencies AND has no
  // lock file takes the short-circuit: nothing is read, nothing is verified,
  // and everything below collapses to exactly its pre-FR-023 behaviour.
  const lock = await readLock(configDir);
  const dependencies =
    dependencySpecs.length === 0 && lock === undefined
      ? []
      : await verifySnapshot(configDir, dependencySpecs, lock);

  // The exclusion key is the lock's `packages`; `nodes` is carried for the
  // ownership refusal alone (DESIGN §11.5).
  const importedPackages = importedPackagesOf(dependencies);
  const importedNodes = importedNodesOf(dependencies);
  const imported = (fqn: string): boolean => importedPackages.has(packageOfResolutionKey(fqn));

  // The artifacts LEAD the file list, in dependency-name order — see `files`.
  // They carry `dependency`/`id` rather than a declared spec, which is what
  // distinguishes them from a file some `sources` entry contributed.
  const dependencySources: readonly ResolvedSource[] = dependencies.map((d) => ({
    file: d.artifactPath,
    spec: { path: d.artifactPath },
    dependency: d.name,
    id: d.sourceId,
  }));
  const ownFiles = ownSources.map((s) => s.file);
  // A reference file loads under `ref:<config-relative path>` — a prefixed id, like a
  // dependency artifact's `dep:`, so its provenance can never be mistaken for (or collide
  // by basename with) one of the project's own files.
  const referenceFileIds = new Map(
    ownSources
      .filter((s) => s.reference === true)
      .map((s): [string, string] => [s.file, `${REFERENCE_ID_PREFIX}${relative(configDir, s.file).split(sep).join("/")}`]),
  );

  const scope = compileScope(toScope(scopeSpec));
  const excludeOnly =
    scopeSpec?.exclude !== undefined && scopeSpec.exclude.length > 0
      ? compileScope({ exclude: scopeSpec.exclude })
      : undefined;
  const excludedByScope = (fqn: string): boolean =>
    excludeOnly !== undefined && !matchesScope(fqn, excludeOnly);
  const inCoverage = (fqn: string): boolean => {
    const pkg = packageOfResolutionKey(fqn);
    return !importedPackages.has(pkg) || explicitlyIncludes(scopeSpec?.include, pkg);
  };
  const migrateScope =
    migrateSpec === undefined ? undefined : compileScope({ include: migrateSpec });
  const declaredMigrateScope =
    migrateScope === undefined
      ? undefined
      : (fqn: string): boolean => matchesScope(fqn, migrateScope);

  return {
    configDir,
    files: [...dependencySources.map((s) => s.file), ...ownFiles],
    ownFiles,
    sources: [...dependencySources, ...ownSources],
    dependencies,
    libraries,
    physicalNaming,
    wireFormat,
    rulesSettings,
    enumDefaults,
    apiPagination,
    apiUnknownFields,
    apiGuard,
    apiRowCheck,
    tenancy,
    appendOnly,
    tenancyGlobalKeys,
    migrateDialect,
    schemaConventions,
    skipRedundantChecks,
    foreignKeyIndexes,
    foreignKeyTargets,
    handEdits,
    fileIds: new Map([
      ...dependencies.map((d): [string, string] => [d.artifactPath, d.sourceId]),
      ...referenceFileIds,
    ]),
    referenceIds: new Set(referenceFileIds.values()),
    importedPackages: [...importedPackages].sort(),
    importedNodes,
    imported,
    // Canonical (content) order, from `resolveSources`'s own ordering — so this
    // list is a pure function of the source SET, exactly like `files`.
    // DECLARED sources only: a dependency's artifact is not a source root, and
    // listing one would put another project's tree in "where this model comes
    // from" (the docs site, `docsSiteFile()`, groups its pages by these).
    sourceRoots: [
      ...new Set(orderedPathSpecs(specs).map((spec) => resolveSpecPath(configDir, spec))),
    ],
    // The declared scope, AND the default exclusion of imported metadata
    // (DESIGN §11.1 item 2): a dependency's node survives only when the
    // project's own `scope.include` NAMES its package. A wildcard reaches it
    // and does not name it — see `explicitlyIncludes`.
    inScope: (fqn: string): boolean => matchesScope(fqn, scope) && inCoverage(fqn),
    excludedByScope,
    inCoverage,
    // An imported requirement joins the ledger only when `requirements.inherit` names its
    // package; a wildcard reaches it and does not name it, as for `scope.include`.
    inLedger: (fqn: string): boolean => {
      const pkg = packageOfResolutionKey(fqn);
      return !importedPackages.has(pkg) || explicitlyIncludes(inheritSpec, pkg);
    },
    // Undefined ONLY when the project declares no `migrate.scope` AND imports
    // nothing — migrate-ts reads that undefined as "govern everything loaded",
    // and it is what leaves the expected schema untouched. With a dependency
    // present the predicate must exist even with no declared scope, because the
    // publisher's tables are in the loaded tree and nobody here declared them.
    inMigrateScope:
      migrateSpec === undefined && dependencies.length === 0
        ? undefined
        : (fqn: string): boolean => {
            if (!(declaredMigrateScope?.(fqn) ?? true)) return false;
            const pkg = packageOfResolutionKey(fqn);
            return !importedPackages.has(pkg) || explicitlyIncludes(migrateSpec, pkg);
          },
    migrateScopePatterns: migrateSpec,
    declaredMigrateScope,
  };
}

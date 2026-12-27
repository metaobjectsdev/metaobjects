import {
  codeSource,
  composeRegistry,
  coreProviders,
  MetaDataLoader,
  packageOfResolutionKey,
  ParseError,
  TYPE_OBJECT,
  TYPE_REQUIREMENT,
  TYPE_TEMPLATE,
  type ErrorSource,
  type MetaData,
  type LoaderError,
  type LoadResult,
  type TypeRegistry,
  validateAttrSchema,
  type MetaDataTypeProvider,
  type MetaRoot,
  type PhysicalNaming,
  type WireFormat,
  type EnumDefaults,
  type ApiGuardMode,
  type ApiRowCheckMode,
  type TenancySettings,
  type TimersConfig,
  type ApiPagination,
  type UnknownFieldsMode,
  type RulesSettings,
} from "@metaobjectsdev/metadata";
import { FileSource } from "@metaobjectsdev/metadata/core";
// FR-043 — a node-only subpath (it reaches the filesystem), which is why it is imported
// separately from the browser-safe barrel above. Static here rather than the dynamic
// import the library SOURCES use: this module already resolves it on every load that
// names a library, and the guard runs after the load either way.
import {
  isLibraryFileId, libraryManifests, splitLayerToken,
} from "@metaobjectsdev/metadata/library";
import { resolveCollection } from "./collection.js";

/**
 * Options for {@link loadMemory}. Consumers can supply additional
 * {@link MetaDataTypeProvider}s to extend the metamodel with their own
 * subtypes/attrs (e.g. a `template.toolcall` subtype).
 */
export interface LoadMemoryOptions {
  /**
   * Consumer-supplied providers. Composed AFTER the default core providers
   * (core-types + db + documentation + forge) unless `replaceDefaults: true`
   * is set. Use this to register additional subtypes or extend existing
   * ones without forking the loader.
   */
  providers?: readonly MetaDataTypeProvider[];
  /**
   * Skip the default core providers; supply your own full set. Advanced —
   * use only when you need to compose a custom metamodel from scratch.
   * Throws if `providers` is absent or empty.
   */
  replaceDefaults?: boolean;
  /**
   * ADR-0023 strict-attr load. When `true`, an authored own `@-attr` matching
   * no registered per-type schema and no commonAttr is `ERR_UNKNOWN_ATTR`.
   * Defaults `false` (legacy open-attr policy) so a downstream app loads lax;
   * the `meta verify` command opts in to `true` (strict-by-default, #96).
   */
  strict?: boolean;
  /**
   * An already-resolved, absolute metadata file list — normally
   * `resolveCollection(...).files`. When supplied, `loadMemory` loads exactly
   * these files and resolves nothing itself.
   *
   * Omitting it is not a different WAY of finding metadata, only a different
   * place the same resolution happens: `loadMemory` then calls
   * `resolveCollection(repoRoot)` itself. Passing it saves the second
   * resolution when the caller already holds a collection (every routed CLI
   * command does) and lets a caller load a file set it computed some other
   * way; it can no longer diverge from what the config declares.
   */
  files?: readonly string[];
  /**
   * FR-023 — the `FileSource` id to load a given path under, normally
   * `resolveCollection(...).fileIds`. A dependency's snapshot artifact is a
   * file on the consumer's own disk, so without this its provenance would read
   * like a local file; mapped, every node it contributes carries
   * `dep:<name>/<artifact>` (ADR-0009). Paths absent from the map keep the
   * default `basename(path)`.
   *
   * Read only on the caller-supplied-`files` arm — with no `files`, the
   * collection this function resolves supplies its own.
   */
  fileIds?: ReadonlyMap<string, string>;
  /**
   * FR-023 — the packages this project's dependencies own
   * (`resolveCollection(...).importedPackages`). With {@link importedNodes},
   * enables the post-load ownership refusal: a top-level object declared into
   * one of these packages that the dependency does not export is
   * `ERR_DEPENDENCY_PACKAGE_NOT_OWNED`. Omitted (or empty), nothing is checked.
   *
   * Read only on the caller-supplied-`files` arm, same as {@link fileIds}.
   */
  importedPackages?: readonly string[];
  /**
   * FR-023 — every fully-qualified node those dependencies export
   * (`resolveCollection(...).importedNodes`). It is what tells an OVERLAY of an
   * imported node (its key is in here; it merged, and passes) from a new local
   * declaration in the dependency's package (refused).
   */
  importedNodes?: ReadonlySet<string>;
  /**
   * The `FileSource` ids of the project's reference files
   * (`resolveCollection(...).referenceIds`). A top-level node all of whose declarations
   * come from these ids lands in `MetaRoot.referenceNodes`, which every generator skips.
   * Read only on the caller-supplied-`files` arm, same as {@link fileIds}.
   */
  referenceIds?: ReadonlySet<string>;
  /**
   * MetaObjects-shipped library packages to load ALONGSIDE the project's own files
   * (e.g. `["ai"]` for `metaobjects::ai::LlmCallBase`). Prepended, so an
   * `extends: "metaobjects::ai::LlmCallBase"` in project metadata resolves.
   *
   * Opt-in rather than always-on: a library package registers real top-level nodes, and
   * a project that never references one should not have them appear in its model, its
   * generated output or its docs. Without this the CLI could not load the metadata that
   * shipped generators like `trace-helper` exist to consume, so the generator was
   * reachable from the command line while its input was not (#333).
   */
  libraries?: readonly string[];
  /**
   * ADR-0058 — the project's physical-naming rules, set on the loaded root so every name
   * resolver reads them. With no `files` the collection supplies them; a caller passing
   * `files` passes them too (`resolveCollection(...).physicalNaming`), or gets the default.
   */
  physicalNaming?: PhysicalNaming;
  /** The project wire format; defaults to the collection's (`resolveCollection(...).wireFormat`) when `files` is not passed. */
  wireFormat?: WireFormat;
  /** The project's enum storage defaults; defaults to the collection's (`resolveCollection(...).enumDefaults`) when `files` is not passed. */
  enumDefaults?: EnumDefaults;
  /** The project's list page size (`api.pagination`); defaults to the collection's when `files` is not passed. */
  apiPagination?: ApiPagination | undefined;
  /** `api.unknownFields`; on the no-`files` arm the collection supplies it. */
  apiUnknownFields?: UnknownFieldsMode | undefined;
  /** `api.guard`; on the no-`files` arm the collection supplies it. */
  apiGuard?: ApiGuardMode | undefined;
  /** `api.rowCheck`; on the no-`files` arm the collection supplies it. */
  apiRowCheck?: ApiRowCheckMode | undefined;
  /** Tenant scoping (`tenancy`, ADR-0072), set on the loaded root. */
  tenancy?: TenancySettings | undefined;
  /** The append-only objects (`appendOnly`, ADR-0074), set on the loaded root. */
  appendOnly?: readonly string[] | undefined;
  /** Generated-code timers setting (`timers`), set on the loaded root. */
  timers?: TimersConfig | undefined;
  /** The business-rules settings (`rules`, `verify.lifecycle`); on the no-`files` arm the collection supplies them. */
  rulesSettings?: RulesSettings | undefined;
}

/** Default provider bundle threaded by {@link loadMemory} when no options
 *  override is supplied. Exposed for tests/inspection; callers shouldn't need
 *  to spread this manually — `loadMemory(root, { providers: [mine] })`
 *  composes `[...defaultLoadMemoryProviders, mine]` automatically.
 *
 *  `coreProviders` and nothing else. `forgeTypesProvider` used to be here, and that
 *  made TypeScript the only port that accepted `@forgeConfidence` and the `decision` /
 *  `principle` / `convention` / `glossary` / `failure` types: no C#, Python, Java or
 *  Kotlin registry registers any of it, and `expected-registry.json` — the manifest all
 *  five ports byte-match — carries none of it either, so the cross-port gate never had
 *  jurisdiction. One document therefore had two verdicts depending on which toolchain
 *  read it, which is the defect the 0.25.0 line was spent on, and 1.0 would have frozen
 *  it. It is registered vocabulary in no port now.
 *
 *  `forgeTypesProvider` is still EXPORTED. A project that wants the vocabulary opts in
 *  the chartered way — `loadMemory(root, { providers: [forgeTypesProvider] })` — which
 *  is ADR-0023's consumer-provider path and carries its own consequences knowingly,
 *  rather than every TypeScript consumer getting it and no other port agreeing. */
export const defaultLoadMemoryProviders: readonly MetaDataTypeProvider[] = [...coreProviders];

/**
 * Load a project's metadata into a single MetaData tree.
 *
 * Which files those are is `resolveCollection`'s decision, never this
 * function's: with no {@link LoadMemoryOptions.files} it calls
 * `resolveCollection(repoRoot)` — nearest-ancestor `.metaobjects/config.json`,
 * then that config's declared `sources`, falling back to the default source
 * directory only when a project declares none. `loadMemory` names no directory
 * of its own, so a caller cannot end up loading from somewhere the rest of the
 * toolchain does not.
 *
 * Excludes `_pending/`. Registers metaobjects core types plus Meta Forge's
 * descriptive top-level types (decision, principle, etc.) so mixed content
 * parses without warnings. Consumer-supplied providers (via
 * {@link LoadMemoryOptions.providers}) are composed AFTER the defaults so
 * they may depend on core/forge ids.
 *
 * Throws `ERR_COLLECTION_NOT_FOUND` when nothing resolves (callers should run
 * `meta init`), unless `options.files` is supplied.
 *
 * @param repoRoot Where resolution STARTS — the working directory, typically
 *   `process.cwd()`. The walk goes up from here for the governing config, so
 *   this need not be the project root itself.
 *   **Ignored entirely when `options.files` is supplied**: that list is already
 *   resolved, so nothing reads this path. Every routed CLI command passes both,
 *   and the argument is inert at all of them.
 * @param options Optional {@link LoadMemoryOptions} — supply additional
 *   providers or replace the default bundle entirely.
 */
export async function loadMemory(
  repoRoot: string,
  options?: LoadMemoryOptions,
): Promise<MetaRoot> {
  return finishLoad(await loadCollectionRaw(repoRoot, options, options?.strict === true));
}

/**
 * {@link loadMemory} and {@link unknownAttributeFindings} from ONE load: the root, and the
 * ADR-0023 unknown-attribute findings a strict load of the same collection would raise.
 * For a command that loads leniently and must name those findings (`meta gen`), without
 * loading the model three times to do it.
 *
 * A strict load (`options.strict`) has no findings: it throws on the first one instead.
 * Otherwise the attribute-schema check runs strictly over the lenient tree, which is all
 * a strict load adds for an `@attr`. A bare key (`isAbstrakt`) is the one thing the lenient
 * tree cannot locate (the parser drops it, warning without a file), so only when the load
 * reported one is the collection parsed strictly again, for the file and path. The same
 * holds for a downgraded attribute conversion — an unquoted comma in a one-line YAML
 * record (`description: hello, world`) splits the value, and the trailing fragment becomes
 * an attr whose value cannot convert: the lenient load drops it behind a WARN_LEGACY
 * warning, the strict load refuses it (`ERR_BAD_ATTR_VALUE`), and only the strict re-parse
 * locates it with a file.
 */
export async function loadMemoryWithFindings(
  repoRoot: string,
  options?: LoadMemoryOptions,
): Promise<{ root: MetaRoot; unknownAttributes: readonly (Error & LoaderError)[] }> {
  const strict = options?.strict === true;
  const run = await loadCollectionRaw(repoRoot, options, strict);
  const root = finishLoad(run);
  if (strict) return { root, unknownAttributes: [] };
  let unknownAttributes: readonly (Error & LoaderError)[];
  try {
    unknownAttributes = await findingsFrom(repoRoot, options, run);
  } catch {
    // The lenient load succeeded; a strict re-parse that cannot complete has nothing more
    // precise to say, and must never turn an advisory into a failure.
    unknownAttributes = [];
  }
  return { root, unknownAttributes };
}

type RawLoad = Awaited<ReturnType<typeof loadCollectionRaw>>;

/** The checks {@link loadMemory} makes after the loader, and the root they leave. */
function finishLoad(run: RawLoad): MetaRoot {
  const { result, importedPackages, importedNodes, referenceIds, libraries, physicalNaming, wireFormat, enumDefaults, apiPagination, apiUnknownFields, apiGuard, apiRowCheck, tenancy, appendOnly, timers, rulesSettings } = run;

  if (result.errors.length > 0) {
    const first = result.errors[0]!;
    throw first;
  }

  // AFTER the loader's own errors, never before — the ordering is the whole
  // mechanism. A local `overlay: true` whose target the upstream removed fails
  // during load with ERR_OVERLAY_NO_TARGET, and the merged tree drops the
  // overlay flag, so this walk cannot tell an overlay from a new declaration.
  // Only an UNFLAGGED new declaration survives to here.
  refuseUnownedPackages(result.root, importedPackages, importedNodes);
  // FR-043 §3.4 / §3.5 — the same rule for a shipped LIBRARY's package, where the two
  // ways to get it wrong are opposite: a node the library also declares (an ejected
  // copy, still opted in) and one it does not (a new node in someone else's package).
  refuseLibraryPackageMisuse(result.root, libraries);

  if (referenceIds !== undefined && referenceIds.size > 0) {
    result.root.referenceNodes = referenceNodesOf(result.root, referenceIds);
  }
  if (importedPackages !== undefined && importedPackages.length > 0) {
    result.root.importedPackages = new Set(importedPackages);
  }
  if (physicalNaming !== undefined) result.root.physicalNaming = physicalNaming;
  if (wireFormat !== undefined) result.root.wireFormat = wireFormat;
  if (enumDefaults !== undefined) result.root.enumDefaults = enumDefaults;
  if (apiPagination !== undefined) result.root.apiPagination = apiPagination;
  if (apiUnknownFields !== undefined) result.root.apiUnknownFields = apiUnknownFields;
  if (apiGuard !== undefined) result.root.apiGuard = apiGuard;
  if (apiRowCheck !== undefined) result.root.apiRowCheck = apiRowCheck;
  if (tenancy !== undefined) result.root.tenancy = tenancy;
  if (appendOnly !== undefined) result.root.appendOnly = appendOnly;
  if (timers !== undefined) result.root.timers = timers;
  if (rulesSettings !== undefined) result.root.rulesSettings = rulesSettings;
  return result.root;
}

/**
 * Every error the same load as {@link loadMemory} records, in loader order, or none when
 * it loads — for a caller that must judge the whole set, where `loadMemory` throws only
 * the first. The ownership and library refusals `loadMemory` raises after a clean load
 * are not included.
 */
export async function loadErrors(
  repoRoot: string,
  options?: LoadMemoryOptions,
): Promise<readonly Error[]> {
  const { result } = await loadCollectionRaw(repoRoot, options, options?.strict === true);
  return result.errors;
}

/** The ADR-0009 code a strict load raises for an authored attribute no provider declares. */
const ERR_UNKNOWN_ATTR = "ERR_UNKNOWN_ATTR";

/** The ADR-0009 code a strict load raises for an attr whose value cannot be converted —
 *  the code a lenient load downgrades to a WARN_LEGACY warning. The comma case: an
 *  unquoted comma in a one-line YAML record (`description: hello, world`) splits the
 *  value, and the trailing fragment materializes as an attr with no convertible value. */
const ERR_BAD_ATTR_VALUE = "ERR_BAD_ATTR_VALUE";

/** The message prefix parser-core's `reportProblem` gives a failed attribute conversion —
 *  the trace a lenient load leaves, and what the strict-reparse gate keys off (the legacy
 *  warning channel carries no code, so the message is the only handle). */
const CONVERT_ATTR_WARNING = "Failed to convert attribute";

/**
 * The ADR-0023 unknown-attribute findings a STRICT load of the same collection raises —
 * for a command that loads LENIENTLY (`meta gen`) and must not stay silent about them —
 * plus the attr conversions a strict load refuses and the lenient one downgrades
 * (`ERR_BAD_ATTR_VALUE`; the unquoted-comma case).
 *
 * A lenient load accepts `@requird: true` or a bare `isAbstrakt: true` without a word,
 * while `meta verify` rejects the very same file with `ERR_UNKNOWN_ATTR`; the typo then
 * quietly changes what is generated (an abstract base gets a table). An unquoted comma in
 * a one-line YAML record is the same gap from the value side: the lenient load drops the
 * unconvertible attr behind a WARN_LEGACY warning, the strict load refuses it.
 * `unknownAttributeFindings` runs the load again with `strict: true` (only when the
 * lenient load left a trace of either kind) and returns those findings, each with the
 * loader's own envelope (message naming the attribute and node, `source.files`,
 * `jsonPath`), so the caller can print them as warnings. It never throws for them; a load
 * that fails for any OTHER reason has already been reported by the caller's own lenient
 * load, so every other error is ignored here.
 */
export async function unknownAttributeFindings(
  repoRoot: string,
  options?: LoadMemoryOptions,
): Promise<readonly (Error & LoaderError)[]> {
  // Two passes, because a strict load stops at the first door it fails. An unknown BARE
  // key (`isAbstrakt`) is refused while PARSING, and a parse error ends the load before
  // the attribute-schema pass — so the strict load alone would hide every misspelt
  // `@attr` behind the first bare-key typo. The second pass runs that attribute-schema
  // check, strictly, over the lenient tree, where both kinds of typo are still present.
  return findingsFrom(repoRoot, options, await loadCollectionRaw(repoRoot, options, false));
}

/** The prefix the parser gives an unknown bare key's message (`parser-core.ts`), which a
 *  lenient load records as a warning with no file or path. */
const UNKNOWN_BARE_KEY = "Unknown key '";

async function findingsFrom(
  repoRoot: string,
  options: LoadMemoryOptions | undefined,
  lenientRun: RawLoad,
): Promise<readonly (Error & LoaderError)[]> {
  const bareKey = lenientRun.result.warnings.some((w) => w.message.startsWith(UNKNOWN_BARE_KEY));
  // The comma case, second gate: a lenient load downgrades a failed attribute conversion
  // to a WARN_LEGACY warning and DROPS the attr, so neither the schema check nor the
  // lenient tree can locate it — the strict re-parse is what locates it with a file.
  const downgradedAttr = lenientRun.result.warnings.some((w) => w.message.startsWith(CONVERT_ATTR_WARNING));
  const strictErrors = (bareKey || downgradedAttr)
    ? (await loadCollectionRaw(repoRoot, options, true)).result.errors
    : [];
  const found = [
    ...strictErrors,
    ...validateAttrSchema(lenientRun.result.root, lenientRun.registry, true).errors,
  ].filter(isAttrRejection);
  const seen = new Set<string>();
  return found.filter((e) => {
    const key = `${e.message}\u0000${JSON.stringify(e.source)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** The two rejections a lenient load downgrades: an authored attr no provider declares
 *  (`ERR_UNKNOWN_ATTR`), and an attr whose value cannot be converted (`ERR_BAD_ATTR_VALUE`
 *  — the unquoted-comma case). Everything else a strict load raises is the caller's own
 *  lenient load's problem, already reported. */
function isAttrRejection(e: Error): e is Error & LoaderError {
  const code = (e as { code?: unknown }).code;
  return code === ERR_UNKNOWN_ATTR || code === ERR_BAD_ATTR_VALUE;
}

/** The shared load behind {@link loadMemory} and {@link unknownAttributeFindings}. */
async function loadCollectionRaw(
  repoRoot: string,
  options: LoadMemoryOptions | undefined,
  strict: boolean,
): Promise<{
  result: LoadResult;
  registry: TypeRegistry;
  importedPackages: readonly string[] | undefined;
  importedNodes: ReadonlySet<string> | undefined;
  referenceIds: ReadonlySet<string> | undefined;
  libraries: readonly string[] | undefined;
  physicalNaming: PhysicalNaming | undefined;
  wireFormat: WireFormat | undefined;
  enumDefaults: EnumDefaults | undefined;
  apiPagination: ApiPagination | undefined;
  apiUnknownFields: UnknownFieldsMode | undefined;
  apiGuard: ApiGuardMode | undefined;
  apiRowCheck: ApiRowCheckMode | undefined;
  tenancy: TenancySettings | undefined;
  appendOnly: readonly string[] | undefined;
  timers: TimersConfig | undefined;
  rulesSettings: RulesSettings | undefined;
}> {
  const extra = options?.providers ?? [];
  let providers: readonly MetaDataTypeProvider[];
  if (options?.replaceDefaults === true) {
    if (extra.length === 0) {
      throw new Error(
        "loadMemory: `replaceDefaults: true` requires at least one provider in `providers`.",
      );
    }
    providers = extra;
  } else {
    providers = [...defaultLoadMemoryProviders, ...extra];
  }
  const registry = composeRegistry(providers);

  // Both arms are `resolveCollection`'s answer — one already computed by the
  // caller, one computed here. There is no third way to find metadata, and
  // that is the whole of this line's design: the previous no-`files` arm
  // scanned `<repoRoot>/<default dir>` directly, so a caller that copied the
  // routed shape but forgot `files` silently loaded from a directory the
  // project's config may never have mentioned.
  let paths: string[];
  let fileIds: ReadonlyMap<string, string> | undefined;
  let importedPackages: readonly string[] | undefined;
  let importedNodes: ReadonlySet<string> | undefined;
  let referenceIds: ReadonlySet<string> | undefined;
  let libraries: readonly string[] | undefined = options?.libraries;
  let physicalNaming: PhysicalNaming | undefined = options?.physicalNaming;
  let wireFormat: WireFormat | undefined = options?.wireFormat;
  let enumDefaults: EnumDefaults | undefined = options?.enumDefaults;
  let apiPagination: ApiPagination | undefined = options?.apiPagination;
  let apiUnknownFields: UnknownFieldsMode | undefined = options?.apiUnknownFields;
  let apiGuard: ApiGuardMode | undefined = options?.apiGuard;
  let apiRowCheck: ApiRowCheckMode | undefined = options?.apiRowCheck;
  let tenancy: TenancySettings | undefined = options?.tenancy;
  let appendOnly: readonly string[] | undefined = options?.appendOnly;
  let timers: TimersConfig | undefined = options?.timers;
  let rulesSettings: RulesSettings | undefined = options?.rulesSettings;
  if (options?.files !== undefined) {
    paths = [...options.files];
    fileIds = options.fileIds;
    importedPackages = options.importedPackages;
    importedNodes = options.importedNodes;
    referenceIds = options.referenceIds;
  } else {
    // FR-023: on this arm the COLLECTION is the authority for all of these, never
    // the caller — an embedder calling `loadMemory(repoRoot)` with no `files`
    // passes none of them, and must still get the dependency artifacts' source
    // ids and the ownership refusal that the routed CLI commands get. FR-043 moved
    // the library selection into the same config, so it comes from here too: without
    // it every reference into an opted-in library failed to resolve on this arm alone.
    const collection = await resolveCollection(repoRoot);
    paths = [...collection.files];
    fileIds = collection.fileIds;
    importedPackages = collection.importedPackages;
    importedNodes = collection.importedNodes;
    referenceIds = collection.referenceIds;
    libraries ??= collection.libraries;
    physicalNaming ??= collection.physicalNaming;
    wireFormat ??= collection.wireFormat;
    enumDefaults ??= collection.enumDefaults;
    apiPagination ??= collection.apiPagination;
    apiUnknownFields ??= collection.apiUnknownFields;
    apiGuard ??= collection.apiGuard;
    apiRowCheck ??= collection.apiRowCheck;
    tenancy ??= collection.tenancy;
    appendOnly ??= collection.appendOnly;
    timers ??= collection.timers;
    rulesSettings ??= collection.rulesSettings;
  }

  const loader = new MetaDataLoader({
    registry,
    ...(strict ? { strict: true } : {}),
  });

  // Library sources are imported lazily and only when asked for — the same reason
  // `MetaDataLoader.fromDirectory` does it. `library-sources.ts` reads `node:fs`, so a
  // static import from a root-reachable module drags Node built-ins into every consumer's
  // graph; that is the #287 bundle defect, and the `./library` subpath exists for exactly
  // the reason `./constants` does. Prepended, so a project's `extends` onto a
  // library-shipped abstract base resolves — super resolution is order-independent, but
  // prepending is the deterministic choice and matches `fromDirectory`.
  const libSources =
    libraries !== undefined && libraries.length > 0
      ? (await import("@metaobjectsdev/metadata/library")).librarySources([...libraries])
      : [];
  const result = await loader.load([
    ...libSources,
    ...paths.map((p) => {
      const id = fileIds?.get(p);
      return id === undefined ? new FileSource(p) : new FileSource(p, { id });
    }),
  ]);
  return { result, registry, importedPackages, importedNodes, referenceIds, libraries, physicalNaming, wireFormat, enumDefaults, apiPagination, apiUnknownFields, apiGuard, apiRowCheck, tenancy, appendOnly, timers, rulesSettings };
}

/** Every source file that contributed to a node, across the envelope variants that
 *  name files at all (`code` and `database` name none). */
function contributingFiles(source: ErrorSource): readonly string[] {
  return "files" in source ? source.files : [];
}

/**
 * FR-043 — refuse the two ways an adopter's own file lands in a shipped library's
 * package while that library is opted in.
 *
 * Both are SILENT today, and they fail in opposite directions:
 *
 *   **The ejected copy.** `meta eject iam` hands you the library's YAML to own, and the
 *   next step it prints is to remove `iam` from `libraries`. Skip that and both trees
 *   load: the copy merges into the shipped node, so ADDITIONS take and DELETIONS do not
 *   — you delete a field from your copy and it is still there, because the library still
 *   declares it. Nothing says so. That is `ERR_LIBRARY_PACKAGE_COLLISION`.
 *
 *   **The new node.** Declaring something of your own into `metaobjects::iam` makes the
 *   library's package yours to break: the next release of the library may ship a node of
 *   that name and merge into it. Own a package and `extends`, or say `overlay: true` and
 *   mean it.
 *
 * An `overlay: true` redeclaration is the documented adaptation door (§3.4) and is
 * deliberately untouched — `isMerge` is the loader's own record that the flag was
 * honoured, so this cannot mistake the two.
 *
 * No-op for a project that opts into no library, which is every project today.
 */
function refuseLibraryPackageMisuse(
  root: MetaRoot,
  selection: readonly string[] | undefined,
): void {
  if (selection === undefined || selection.length === 0) return;
  const manifests = libraryManifests();
  const owner = new Map<string, string>();
  for (const token of selection) {
    const library = splitLayerToken(token)[0];
    for (const pkg of manifests[library]?.packages ?? []) owner.set(pkg, library);
  }
  if (owner.size === 0) return;

  // ADR-0039 SANCTIONED own-accessor case: a root-level scan, exactly as
  // `refuseUnownedPackages` does — `MetaRoot` has no super, and the question is
  // "what did this tree declare at the top level".
  for (const node of root.ownChildren()) {
    const key = node.resolutionKey();
    const library = owner.get(packageOfResolutionKey(key));
    if (library === undefined) continue;

    const files = contributingFiles(node.source);
    if (!files.some((f) => !isLibraryFileId(f))) continue; // library's own, untouched
    if (node.isMerge) continue;                            // a marked overlay — the door

    const collision = files.some(isLibraryFileId);
    throw new ParseError(
      collision
        ? `"${key}" is declared by your own metadata AND by the shipped library ` +
          `"${library}", which this project opts into. The two merge silently: ` +
          `additions in your copy take effect and DELETIONS do not, because the library ` +
          `still declares what you removed.`
        : `"${key}" is declared here, but the package "${packageOfResolutionKey(key)}" ` +
          `belongs to the shipped library "${library}", which this project opts into. ` +
          `The next release of that library may ship a node of this name and merge into ` +
          `yours.`,
      {
        code: collision ? "ERR_LIBRARY_PACKAGE_COLLISION" : "ERR_LIBRARY_PACKAGE_NOT_OWNED",
        source: node.source,
        node: { type: node.type, subtype: node.subType, name: node.name, fqn: key },
        suggestions: collision
          ? [
              `Remove "${library}" from 'libraries' in .metaobjects/config.json — you own the metadata now, which is what 'meta eject ${library}' told you to do.`,
              `Or delete your copy and keep tracking the library, amending it with 'overlay: true' on the nodes you want to change.`,
            ]
          : [
              `Declare it in a package this project owns, and 'extends' the library's node if it needs its shape.`,
              `If it was meant to AMEND a library node, give it that node's name and 'overlay: true'.`,
              `If you want to own this design outright, run 'meta eject ${library}' and remove "${library}" from 'libraries'.`,
            ],
      },
    );
  }
}

/**
 * FR-023 §11.5 — a consumer may not declare a NEW top-level node into a package
 * one of its dependencies owns.
 *
 * This is what keeps the package-keyed exclusion rule from failing silently.
 * Imported-ness is decided by PACKAGE, so such a node would be excluded from
 * this project's own codegen, migrate and ledger — producing no output and no
 * error. An overlay of the dependency's own node is untouched: its resolution
 * key is in `importedNodes`, because the node it merged into came from the
 * artifact.
 *
 * No-op when nothing is imported, which is every project that declares no
 * dependencies.
 */
function refuseUnownedPackages(
  root: MetaRoot,
  importedPackages: readonly string[] | undefined,
  importedNodes: ReadonlySet<string> | undefined,
): void {
  if (importedPackages === undefined || importedPackages.length === 0) return;
  const packages = new Set(importedPackages);
  const nodes = importedNodes ?? new Set<string>();

  // ADR-0039 SANCTIONED own-accessor case: a root-level scan. `MetaRoot` has no
  // super, so own and effective children are the same set here — and the
  // question asked is precisely "what did this tree declare at the top level",
  // which is the own layer by definition. Requirements too: a publisher may export its
  // ledger, and a new requirement in its package would be the publisher's, not this
  // project's, to every gate that reads the ledger by package.
  for (const node of [...root.ownChildrenOfType(TYPE_OBJECT), ...root.ownChildrenOfType(TYPE_REQUIREMENT)]) {
    const key = node.resolutionKey();
    const pkg = packageOfResolutionKey(key);
    if (!packages.has(pkg) || nodes.has(key)) continue;
    throw new ParseError(
      `"${key}" is declared here, but the package "${pkg}" belongs to a metadata dependency ` +
        `this project imports — and "${key}" is not one of the nodes that dependency exports. ` +
        `A node in an imported package would be excluded from this project's own codegen and ` +
        `schema with no output and no error, so it is refused instead.`,
      {
        code: "ERR_DEPENDENCY_PACKAGE_NOT_OWNED",
        // The offending node's own provenance — the file and json path the
        // message itself cannot name.
        source: node.source,
        node: { type: node.type, subtype: node.subType, name: node.name, fqn: key },
        suggestions: [
          `Declare it in a package this project owns, and 'extends' the dependency's node if it needs its shape.`,
          `If it was meant to AMEND the dependency's node, give it that node's name and 'overlay: true'.`,
          `If this project really does own "${pkg}", name that package in 'scope.include' and stop importing it.`,
        ],
      },
    );
  }
}

/**
 * The top-level nodes only reference files declare: every file in a node's provenance
 * (`source.files`, which lists every contributor of a merged overlay) is one of
 * `referenceIds`. One declaration in an ordinary file makes the node the project's own.
 *
 * A `template.*` here is refused (`ERR_REFERENCE_SOURCE_TEMPLATE`): a reference source
 * carries shapes another run generates, and nothing here could honour a prompt in one —
 * its parser and payload type would be generated by nobody.
 */
export function referenceNodesOf(root: MetaData, referenceIds: ReadonlySet<string>): ReadonlySet<string> {
  const out = new Set<string>();
  // ADR-0039: own — the metadata root has no super chain, so its own children are its nodes.
  for (const node of root.ownChildren()) {
    const files = node.source !== undefined && "files" in node.source ? node.source.files : [];
    if (files.length === 0 || !files.every((f) => referenceIds.has(f))) continue;
    if (node.type === TYPE_TEMPLATE) {
      throw new ParseError(
        `template "${node.resolutionKey()}" is declared only in a reference source (${files.join(", ")}). ` +
          `A reference source holds shapes another run generates; declare the prompt in one of the ` +
          `project's own sources, where its parser and payload are generated.`,
        { code: ERR_REFERENCE_SOURCE_TEMPLATE, source: node.source! },
      );
    }
    out.add(node.resolutionKey());
  }
  return out;
}

/** A `template.*` is declared only in a reference source. */
export const ERR_REFERENCE_SOURCE_TEMPLATE = "ERR_REFERENCE_SOURCE_TEMPLATE";

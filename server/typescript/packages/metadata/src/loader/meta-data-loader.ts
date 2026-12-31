// MetaDataLoader — loader with full load pipeline.
//
// Owns the load pipeline contract, lifecycle state, and accessor members.
// The load() method sequences MetaDataSource reads into one accumulating tree,
// using the parser's `intoRoot` param for merge-during-parse.
//
// Java MetaDataLoader lifecycle phases: UNINITIALIZED → LOADING → LOADED → ERROR.
// Reads call _checkStateForRead() to enforce "loaded before read."

import type { MetaData } from "../shared/meta-data.js";
import { MetaRoot } from "../shared/meta-root.js";
import { TypeId, TypeRegistry } from "../registry.js";
import { coreProviders } from "../core-types.js";
import { composeRegistry } from "../provider.js";
import { TYPE_METADATA, SUBTYPE_ROOT } from "../shared/base-types.js";
import {
  PACKAGE_SEPARATOR,
  RESERVED_KEY_CHILDREN,
  RESERVED_KEY_NAME,
  RESERVED_KEY_OVERLAY,
  RESERVED_KEY_PACKAGE,
  TYPE_SUBTYPE_SEPARATOR,
} from "../shared/structural.js";
import { ParseError } from "../errors.js";
import type { LoaderWarning } from "../source.js";
import { codeSource, resolvedSource } from "../source.js";
import { parseJson } from "../parser-json.js";
import { validateDataGridSortFields, validateFilterableHasIndex, validateFilterableHasSupportedOps, validateSortableHasSupportedSubtype, validateOriginPaths, validateDerivedFieldProvidability, validateDataGridFilterValues, validateFieldObjectStorage, validateFieldMap,
  validateEnumMaxLength, validateIdentitySequence, validateCrossFieldValidators, validateDbCheck, validateDbDefault, validateTemplatePayloadRefs, validateFieldDefaults, validateRelationships, validateOneSideReferenceResolution, validateM2MJunctionPairing, validateIndexLookupFields, validateProjectionFilter, validateOriginSegmentsAndCorrelation, validateProjectionUnionAndGrain, validateDerivedCycles, validateExtenderSubtypeScope, validateRetiredRequirementLinks, validateColumnNameCollisions, validateJsonNameCollisions } from "./validation-passes.js";
import { validateReporting } from "./reporting-validation.js";
import { validateCredentials, validateTokenHolds } from "./credential-validation.js";
import { validateRules } from "./rules-validation.js";
import { runRegisteredValidation } from "./validation-registry.js";
import { validateSourceRoles } from "../persistence/source/validate-source-roles.js";
import { validateSourceEscapes } from "../persistence/source/validate-source-escapes.js";
import { validateSourcePhysicalNames } from "../persistence/source/validate-source-physical-names.js";
import { validateSourceParameterRef } from "../persistence/source/validate-source-parameter-ref.js";
import { validateFieldMutability } from "../core/field/validate-field-mutability.js";
import { validateEnumNormalizeAmbiguity, validateEnumNormalizeCollision } from "../core/field/validate-enum-normalize-ambiguity.js";
import { validateDiscriminator } from "../core/object/validate-discriminator.js";
import { validateGroups } from "../presentation/screens/validate-groups.js";
import { validatePlaces } from "../presentation/screens/places.js";
import { resolveDeferredSupers, EXTENDS_TARGET_MISMATCH_RULE } from "../super-resolve.js";
import { resolveReferences } from "./resolve-references.js";
import { validateSubtypeRules } from "../subtype-rules.js";
import { validateMaxOccurs } from "../validate-max-occurs.js";
import { validateIdentityPassthrough } from "../core/identity/validate-identity-passthrough.js";
import { validateAttrSchema } from "../attr-schema-validate.js";
import { formerNameHints, validateRenamedFrom } from "../core/renames/renamed-from.js";
import type { MetaDataFormat, MetaDataSource } from "./meta-data-source.js";
import { InMemoryStringSource } from "./meta-data-source.js";
import type { ParseOptions, ParseResult, PendingOverlay } from "../parser-core.js";
import { expandPackageForPath, applyPendingOverlays } from "../parser-core.js";
import { didYouMeanSuperHint } from "../naming-refs.js";

// Local mirror of DirectorySource's options shape. Deliberately inlined here
// (instead of `import type`'d from ./sources/directory-source.js) so the
// browser-safety crawler — which walks every `import|export from` it sees,
// type-only or not — never follows a path into a node:fs-using file.
// Keep field-for-field in sync with `DirectoryOptions` in `./sources/directory-source.ts`.
export type DirectoryFactoryOptions = {
  exclude?: string[];
  recurse?: boolean;
  /**
   * Opt-in library packages to prepend before the directory's own sources.
   * Library sources are prepended so `extends` references to library-shipped
   * abstract bases are resolvable from app metadata files.
   *
   * Example: `{ libraries: ["ai"] }` prepends the `metaobjects::ai` library
   * (LlmCallBase etc.) so app entities may use `extends: "metaobjects::ai::LlmCallBase"`.
   */
  libraries?: string[];
};

// YAML parser and node:fs-backed Source impls are loaded lazily (dynamic
// import) inside the methods that need them. Reason: the package root
// (src/index.ts) re-exports MetaDataLoader and must stay browser-safe —
// the browser-safety test asserts that no file reachable from index.ts
// statically imports `yaml` or `node:fs(/promises)`.

// ---------------------------------------------------------------------------
// Public API types
// ---------------------------------------------------------------------------

/** Loader lifecycle state. Mirrors Java's MetaDataLoader phase enum. */
export type LoadingState = "uninitialized" | "loading" | "loaded" | "error";

export interface LoadOptions {
  /** TypeRegistry to use; defaults to a fresh registry pre-populated via composeRegistry(coreProviders). */
  registry?: TypeRegistry;
  /** Freeze the loaded tree after parsing. Default true. */
  freeze?: boolean;
  /** Strict parsing mode — passed through to parser. Default false. */
  strict?: boolean;
}

export interface LoadResult {
  root: MetaRoot;
  /** Cross-port-aligned warning envelopes per ADR-0009.
   *  FR5a creates the channel; FR5c (overlay-merge duplicate detection)
   *  will be the first feature to populate it. Legacy string warnings
   *  collected during parse/validation are wrapped at the loader boundary
   *  with `code: "WARN_LEGACY"` and `source: { format: "code" }` so the
   *  channel always presents the envelope shape to consumers. */
  warnings: LoaderWarning[];
  errors: Error[];
}

// ---------------------------------------------------------------------------
// Synthetic empty root (used when all sources fail to parse)
// ---------------------------------------------------------------------------

function makeSyntheticRoot(): MetaRoot {
  return new MetaRoot(new TypeId(TYPE_METADATA, SUBTYPE_ROOT), "");
}

// ---------------------------------------------------------------------------
// declaredTopLevelKeys — structural pre-parse walk (#160, generalized)
// ---------------------------------------------------------------------------

/** One root-level declaration as `declaredTopLevelKeys` structurally scans it —
 *  before registry-driven parsing, super resolution, or merge. */
export interface DeclaredTopLevelKey {
  /** The wrapper key's TYPE segment (e.g. "object" for "object.entity"). A bare
   *  wrapper key with no "." is its own type — this walk never consults the
   *  registry for a default subType, because it never needs the subType. */
  type: string;
  /** The resolution key the declaration would carry once parsed: the child's
   *  own `package` if set (expanded against the root's `package` via
   *  `expandPackageForPath` when it's a relative, `::`-prefixed path — e.g.
   *  root `acme` + own `::garage` → `acme::garage`), else the root's
   *  `package` verbatim, then `::`, then its `name`. Exactly
   *  `rootChildResolutionKey` (parser-core.ts) — including the relative-path
   *  expansion, reusing `expandPackageForPath` rather than reimplementing it,
   *  because a second copy is exactly how this walk and the real parser
   *  silently disagreed on a relative package (task 17 fix-round-1: this
   *  function used to return `::garage::Garage` for a fixture the real
   *  loader resolves to `acme::garage::Garage`). */
  key: string;
  /** Whether the declaration's body carries `overlay: true`. */
  overlay: boolean;
}

/**
 * Structurally scan a source's raw content (JSON via `JSON.parse`; sigil-free
 * authoring YAML via the raw YAML walker — `overlay: true` is a bare key
 * before desugar) and report every top-level declaration under
 * `metadata.root.children`: its type, the resolution key it would carry once
 * parsed, and whether it carries `overlay: true`.
 *
 * A declaration with no (string, non-empty) `name` is skipped — a resolution
 * key can't be computed for it, and the real parser will report it as a
 * loader error rather than silently reusing or creating a node. Malformed
 * root shapes (root missing, not an object, `children` absent or not an
 * array) return `[]` rather than throwing — the real parse loop is where a
 * genuine structural error surfaces; this walk must never crash a caller
 * that is only trying to answer "what does this file declare".
 *
 * Written for the #160 overlay-only source partition, which ADR-0055 retired —
 * overlays are now applied in a post-parse pass, so no ordering decision needs
 * this walk. Its callers are the `meta verify` overlay authoring lint and the
 * SDK's pre-merge dependency ownership refusal, which both need per-file
 * declaration provenance precisely because the MERGED tree has already lost which
 * file contributed which declaration.
 */
export async function declaredTopLevelKeys(
  content: string,
  format: MetaDataFormat,
): Promise<ReadonlyArray<DeclaredTopLevelKey>> {
  // Strip UTF-8 BOM if present (mirrors parseJson / parseYaml).
  const normalized = content.charCodeAt(0) === 0xfeff ? content.slice(1) : content;
  let parsed: unknown;
  if (format === "json") {
    parsed = JSON.parse(normalized);
  } else if (format === "yaml") {
    const { parseYamlWithPositions } = await import("../core/yaml-positions-walker.js");
    parsed = parseYamlWithPositions(normalized).value;
  } else {
    return [];
  }
  return declaredTopLevelKeysFromParsedRoot(parsed);
}

/** The structural walk `declaredTopLevelKeys` performs once content is
 *  structurally parsed — split out so it takes no format/BOM concerns. */
function declaredTopLevelKeysFromParsedRoot(parsed: unknown): ReadonlyArray<DeclaredTopLevelKey> {
  if (typeof parsed !== "object" || parsed === null) return [];
  const parsedRecord = parsed as Record<string, unknown>;
  // Canonical JSON always fuses the subType onto the root wrapper key
  // ("metadata.root"); sigil-free YAML authoring writes the bare type
  // ("metadata") and leaves the default subType to the registry — this
  // structural walk runs BEFORE desugar/registry resolution, so it must
  // accept both spellings rather than only ever matching JSON's.
  const explicitRootKey = `${TYPE_METADATA}${TYPE_SUBTYPE_SEPARATOR}${SUBTYPE_ROOT}`; // "metadata.root"
  const rootBody = parsedRecord[explicitRootKey] ?? parsedRecord[TYPE_METADATA];
  if (typeof rootBody !== "object" || rootBody === null) return [];
  const rawRootPkg = (rootBody as Record<string, unknown>)[RESERVED_KEY_PACKAGE];
  const rootPkg = typeof rawRootPkg === "string" ? rawRootPkg : "";
  const children = (rootBody as Record<string, unknown>)[RESERVED_KEY_CHILDREN];
  if (!Array.isArray(children)) return [];

  const declared: DeclaredTopLevelKey[] = [];
  for (const child of children) {
    if (typeof child !== "object" || child === null) continue;
    // Each child is a single-key wrapper: { "object.entity": { ... } }.
    for (const [wrapperKey, rawBody] of Object.entries(child as Record<string, unknown>)) {
      const body = typeof rawBody === "string" ? { [RESERVED_KEY_NAME]: rawBody } : rawBody;
      if (typeof body !== "object" || body === null) continue;
      const bodyRecord = body as Record<string, unknown>;
      const name = bodyRecord[RESERVED_KEY_NAME];
      if (typeof name !== "string" || name === "") continue;
      const dotIdx = wrapperKey.indexOf(TYPE_SUBTYPE_SEPARATOR);
      const type = dotIdx < 0 ? wrapperKey : wrapperKey.slice(0, dotIdx);
      const rawOwnPkg = bodyRecord[RESERVED_KEY_PACKAGE];
      const pkg =
        typeof rawOwnPkg === "string" && rawOwnPkg !== ""
          ? expandPackageForPath(rootPkg, rawOwnPkg)
          : rootPkg;
      const key = pkg !== "" ? `${pkg}${PACKAGE_SEPARATOR}${name}` : name;
      declared.push({ type, key, overlay: bodyRecord[RESERVED_KEY_OVERLAY] === true });
    }
  }
  return declared;
}

// ---------------------------------------------------------------------------
// MetaDataLoader class
// ---------------------------------------------------------------------------

export class MetaDataLoader {
  private readonly _registry: TypeRegistry;
  private readonly _freeze: boolean;
  private readonly _strict: boolean;

  private _state: LoadingState = "uninitialized";
  private _root: MetaRoot | undefined;

  constructor(opts?: LoadOptions) {
    this._registry = opts?.registry ?? MetaDataLoader._defaultRegistry();
    this._freeze = opts?.freeze !== false; // default true
    this._strict = opts?.strict === true;  // default false
  }

  private static _defaultRegistry(): TypeRegistry {
    // FR-033 — validate the library's own metamodel at bootstrap: a contradictory
    // core provider set fails fast here (the real metamodel must be contradiction-free).
    return composeRegistry(coreProviders, { validate: true });
  }

  // ---------------------------------------------------------------------------
  // Static factories — the 99% case (cross-language consistent)
  // ---------------------------------------------------------------------------

  /**
   * Load every supported file (`.json` / `.yaml` / `.yml`) under `dir` in
   * deterministic ordinal-basename order. Recurses by default.
   *
   * Convenience for the typical "load a directory of metadata" path. The
   * `DirectorySource` impl is loaded lazily to keep the package root
   * browser-safe (the underlying source uses node:fs).
   *
   * A missing/unreadable directory is surfaced as a collected entry in
   * `result.errors`; the loader returns a synthetic empty root rather than
   * throwing — preserves the `meta export` CLI exit-code contract.
   */
  static async fromDirectory(
    dir: string,
    opts?: DirectoryFactoryOptions & LoadOptions,
  ): Promise<LoadResult> {
    const { exclude, recurse, libraries, ...loaderOpts } = opts ?? {};
    // Conditional spreads honor exactOptionalPropertyTypes — only forward keys
    // when the caller supplied a value, so DirectorySource's own defaults apply.
    const dirOpts: DirectoryFactoryOptions = {
      ...(exclude !== undefined && { exclude }),
      ...(recurse !== undefined && { recurse }),
    };
    const { DirectorySource } = await import("./sources/directory-source.js");
    const loader = new MetaDataLoader(loaderOpts);
    try {
      const dirSources = await new DirectorySource(dir, dirOpts).expand();
      // Library sources are loaded lazily and conditionally to keep the import
      // path away from the browser-safe entry (library-sources.ts uses node:fs)
      // and to avoid the import cost when no libraries are requested.
      let libSources: MetaDataSource[] = [];
      if (libraries?.length) {
        const { librarySources } = await import("../library/library-sources.js");
        libSources = librarySources(libraries);
      }
      // Prepend library sources so `extends` refs to library-shipped abstract
      // bases are resolvable when the merged root is built. Super resolution is
      // deferred (order-independent), but prepending is the deterministic choice.
      return loader.load([...libSources, ...dirSources]);
    } catch (err) {
      // Match the pre-unification contract: a missing/unreadable directory is
      // surfaced as a collected error on the LoadResult, not a throw. The
      // pipeline still completes with a synthetic empty root.
      const emptyResult = await loader.load([]);
      const expandErr =
        err instanceof Error
          ? err
          : new Error(`MetaDataLoader.fromDirectory: ${String(err)}`);
      return { ...emptyResult, errors: [expandErr, ...emptyResult.errors] };
    }
  }

  /**
   * Load each URI as a {@link UriSource}. Supports `file://`, `http://`,
   * `https://` schemes. The source impl is loaded lazily to keep the package
   * root browser-safe.
   */
  static async fromUris(uris: string[], opts?: LoadOptions): Promise<LoadResult> {
    const { UriSource } = await import("./sources/uri-source.js");
    const sources = uris.map((u) => new UriSource(u));
    return new MetaDataLoader(opts).load(sources);
  }

  /** Load a single in-memory string of the given format. */
  static async fromString(
    content: string,
    format: MetaDataFormat,
    opts?: LoadOptions,
  ): Promise<LoadResult> {
    return new MetaDataLoader(opts).load([new InMemoryStringSource(content, { format })]);
  }

  // ---------------------------------------------------------------------------
  // Lifecycle
  // ---------------------------------------------------------------------------

  /** Current loading state. */
  get state(): LoadingState {
    return this._state;
  }

  /**
   * The TypeRegistry this MetaDataLoader uses to look up type definitions.
   * Either the one passed in via constructor, or the default registry
   * pre-populated with core types via composeRegistry(coreProviders).
   *
   * Exposed for downstream consumers (codegen, runtime libraries) that
   * need to introspect registered types.
   */
  get registry(): TypeRegistry {
    return this._registry;
  }

  /**
   * Returns the loaded root MetaRoot.
   * Accessible once load() has completed, in either "loaded" or "error" state.
   * Throws only before or during loading (state "uninitialized" or "loading").
   */
  get root(): MetaRoot {
    this._checkStateForRead();
    return this._root!;
  }

  /**
   * Guards read accessors — throws only when loading has not yet completed
   * (state "uninitialized" or "loading"). Both "loaded" and "error" states
   * are valid for reads: load() always sets _root before returning.
   */
  private _checkStateForRead(): void {
    if (this._state === "uninitialized" || this._state === "loading") {
      throw new Error(
        `MetaDataLoader.root accessed before loading has completed (state: "${this._state}"). ` +
        `Call load() first.`,
      );
    }
  }

  // ---------------------------------------------------------------------------
  // Convenience accessors (mirror Java's MetaDataLoader getChildOfType etc.)
  // ---------------------------------------------------------------------------

  /**
   * Returns the first child of the root with the given name, or undefined.
   * Throws if not yet loaded.
   */
  findByName(name: string): MetaData | undefined {
    this._checkStateForRead();
    // ADR-0039: own — the tree root has no super chain (never `extends`),
    // so its own children ARE its effective children.
    return this._root!.ownChildByName(name);
  }

  /**
   * Returns the first child of the root with the given (type, name), or undefined.
   * Throws if not yet loaded.
   */
  findByTypeAndName(type: string, name: string): MetaData | undefined {
    this._checkStateForRead();
    // ADR-0039: own — the tree root has no super chain (never `extends`).
    return this._root!.ownChildByTypeAndName(type, name);
  }

  /**
   * Returns all direct children of the root with the given type.
   * Throws if not yet loaded.
   */
  childrenOfType(type: string): MetaData[] {
    this._checkStateForRead();
    // ADR-0039: own — the tree root has no super chain (never `extends`).
    return this._root!.ownChildrenOfType(type);
  }

  // ---------------------------------------------------------------------------
  // parseSource — overridable format dispatch seam
  // ---------------------------------------------------------------------------

  /**
   * Parse one source's raw content into a ParseResult. Dispatches on the
   * source's declared `format` — `"json"` runs the canonical JSON parser,
   * `"yaml"` desugars the authoring YAML into canonical JSON via parseYaml.
   * Cross-language consistent: the same format vocabulary is honored by the
   * Java / C# / Python MetaDataLoaders.
   *
   * The YAML parser is loaded lazily so the browser-safe root entry never
   * statically pulls in the `yaml` dependency — see the module-header comment.
   * `parseYaml` is preloaded inside `load()` if any source declares YAML
   * format so the call here can stay synchronous.
   */
  protected parseSource(
    content: string,
    source: MetaDataSource,
    parseOpts: ParseOptions,
  ): ParseResult {
    if (source.format === "json") {
      return parseJson(content, parseOpts);
    }
    if (source.format === "yaml") {
      const fn = MetaDataLoader._yamlParser;
      if (fn === undefined) {
        throw new Error(
          `MetaDataLoader: YAML parser was not preloaded — this is an internal bug. ` +
            `Source "${source.id}" declares format "yaml".`,
        );
      }
      return fn(content, parseOpts);
    }
    throw new Error(
      `MetaDataLoader: unsupported source format "${source.format}" ` +
        `on source "${source.id}"`,
    );
  }

  // Cached lazy YAML parser — populated by _ensureYamlParser() before
  // parseSource is invoked on a YAML source. Module-level cache (one import
  // per process) keeps the per-load cost negligible.
  private static _yamlParser:
    | ((content: string, opts: ParseOptions) => ParseResult)
    | undefined;

  private static async _ensureYamlParser(): Promise<void> {
    if (MetaDataLoader._yamlParser !== undefined) return;
    const mod = await import("../core/parser-yaml.js");
    MetaDataLoader._yamlParser = mod.parseYaml;
  }

  // ---------------------------------------------------------------------------
  // load — async pipeline over MetaDataSource[]
  // ---------------------------------------------------------------------------

  /**
   * Load metadata from one or more MetaDataSource instances. Sources are read
   * in order; each source's content is parsed and merged into the accumulating
   * root using the parser's `intoRoot` mechanism.
   *
   * Source read failures are collected in errors[] — no throw. If all sources
   * fail (read or parse), a synthetic empty root is returned.
   *
   * This is a one-shot pipeline — calling load() again on the same loader
   * after it has completed (state "loaded" or "error") throws.
   */
  async load(sources: MetaDataSource[]): Promise<LoadResult> {
    // Disallow re-use after a completed load (matches Java MetaDataLoader's
    // INITIALIZED-once contract). Loader is a one-shot pipeline.
    if (this._state === "loaded" || this._state === "error") {
      throw new Error(
        "MetaDataLoader cannot be reused after load completes. Construct a new MetaDataLoader for additional loads.",
      );
    }

    this._state = "loading";
    const warnings: string[] = [];
    const errors: Error[] = [];
    // FR5c — envelope-shaped warnings (WARN_DUPLICATE_DECLARATION et al.)
    // surface here untouched. Distinct from the legacy `warnings: string[]`
    // channel: those are wrapped in a WARN_LEGACY envelope at the boundary,
    // while these already carry their own code + source.
    const envelopeWarnings: LoaderWarning[] = [];

    // Pre-load the YAML parser via dynamic import if any source declares
    // YAML format. This keeps `parseSource` synchronous and the package root
    // (src/index.ts) browser-safe — yaml is never statically imported from a
    // file reachable from the package entry. See `_ensureYamlParser`.
    if (sources.some((s) => s.format === "yaml")) {
      await MetaDataLoader._ensureYamlParser();
    }

    // ADR-0055 — sources are parsed in the order given. Overlays are not applied
    // during the walk: each parse QUEUES its `overlay: true` declarations and the
    // loader applies them below, once every base exists. That retired the #160
    // overlay-only source partition, whose file-level predicate could not rescue a
    // MIXED file (plain + overlay declarations together) and therefore left the
    // load order-dependent — and divergent across ports, since every port's
    // directory walk orders files differently.
    let root: MetaRoot | undefined;
    // ADR-0055 — every source's queue, concatenated in parse order, which is
    // already "source order, then declaration order within a source" (G2).
    const pendingOverlays: PendingOverlay[] = [];

    // Parse all sources with super resolution DEFERRED so cross-file super
    // refs work — one source may declare a super target that's defined in a
    // source parsed later. A second pass (resolveDeferredSupers) resolves
    // everything against the fully-merged root.
    for (const source of sources) {
      let content: string;
      try {
        content = await source.read();
      } catch (err) {
        errors.push(
          err instanceof Error
            ? err
            : new Error(`Failed to read source "${source.id}": ${String(err)}`),
        );
        continue;
      }

      // Build parser options, honoring exactOptionalPropertyTypes — only include
      // sourceName / intoRoot keys when defined.
      const parseOpts: Parameters<typeof parseJson>[1] = {
        registry: this._registry,
        strict: this._strict,
        deferSuperResolution: true,
        // ADR-0055 — queue overlays; this loader drains them after every source
        // is parsed. Without it each document would drain its own queue and an
        // overlay could still not reach a base declared in a later source.
        deferOverlays: true,
        sourceName: source.id,
      };
      if (root !== undefined) parseOpts.intoRoot = root;

      try {
        const parseResult = this.parseSource(content, source, parseOpts);
        warnings.push(...parseResult.warnings);
        errors.push(...parseResult.errors);
        // FR5c — collect envelope-shaped warnings (already carry code +
        // source). The legacy `warnings` channel still flows into the
        // WARN_LEGACY-wrapping path below for unchanged behavior.
        envelopeWarnings.push(...parseResult.envelopeWarnings);
        pendingOverlays.push(...parseResult.pendingOverlays);
        root = parseResult.root;
      } catch (err) {
        errors.push(
          err instanceof Error
            ? err
            : new Error(`Parse error in "${source.id}": ${String(err)}`),
        );
      }
    }

    // ADR-0055 — apply every queued overlay now: all plain declarations from all
    // sources are in the tree (G1), so a base/overlay relation no longer depends
    // on file order (G4). This runs BEFORE super resolution so a node an overlay
    // contributes is visible to every `extends` (G5) — the ordering #160's
    // partition was reaching for, now guaranteed rather than approximated.
    if (root !== undefined && pendingOverlays.length > 0) {
      const applied = applyPendingOverlays(pendingOverlays, {
        registry: this._registry,
        strict: this._strict,
      });
      warnings.push(...applied.warnings);
      errors.push(...applied.errors);
      envelopeWarnings.push(...applied.envelopeWarnings);
    }

    // Second pass: resolve every deferred super ref against the full tree.
    // Unresolved refs are always errors (matches the original eager-throw
    // behavior — broken metadata is broken regardless of strict mode).
    if (root !== undefined) {
      const failures = resolveDeferredSupers(root);
      for (const failure of failures) {
        // FR5d — emit format=resolved with referrer + target. The referrer's
        // parse-time source supplies files + jsonPath (the location of the
        // broken `extends:` on disk); referrer = the declaring node's FQN;
        // target = the unresolved supertype ref.
        if (failure.kind === "target-mismatch") {
          // FR-024 — a dotted child-targeting ref resolved, but the target's
          // type/subtype differs from the extending node's. Dotted-only check.
          const r = failure.referrer;
          const t = failure.target;
          errors.push(
            new ParseError(
              `the extends target '${failure.ref}' is ${t?.type}.${t?.subType} but the extending node '${failure.nodeFqn}' is ${r?.type}.${r?.subType} — ${EXTENDS_TARGET_MISMATCH_RULE}`,
              {
                code: "ERR_EXTENDS_TARGET_MISMATCH",
                source: resolvedSource(failure.source, failure.nodeFqn, failure.ref),
              },
            ),
          );
          continue;
        }
        if (failure.kind === "over-drop") {
          // ADR-0059 R2 — `..::` dropped more segments than the package has.
          errors.push(
            new ParseError(
              `the extends ref '${failure.ref}' on ${failure.nodeFqn} climbs above the root package — each '..::' drops one segment of the declaring package`,
              {
                code: "ERR_BAD_ATTR_VALUE",
                source: resolvedSource(failure.source, failure.nodeFqn, failure.ref),
              },
            ),
          );
          continue;
        }
        errors.push(
          new ParseError(
            `the SuperClass '${failure.ref}' does not exist (referenced by ${failure.nodeFqn})${failure.memberHint ?? didYouMeanSuperHint(root, failure.ref)}`,
            {
              code: "ERR_UNRESOLVED_SUPER",
              source: resolvedSource(failure.source, failure.nodeFqn, failure.ref),
            },
          ),
        );
      }

      // Third pass: subtype rule validation (entity should have primary identity,
      // value must not have one).
      const ruleResult = validateSubtypeRules(root);
      errors.push(...ruleResult.errors);
      warnings.push(...ruleResult.warnings);

      // maxOccurs enforcement (config-driven singleton constraint, e.g. one
      // identity.primary per entity) — the safety complement to defaultName.
      errors.push(...validateMaxOccurs(root, this._registry));

      // FR-024 B3 — projection identity pass-through + key correspondence
      // (ERR_PROJECTION_IDENTITY_NOT_EXTENDED / ERR_IDENTITY_KEY_MISMATCH).
      errors.push(...validateIdentityPassthrough(root));

      // Fourth pass: data-grid @defaultSortField cross-reference validation.
      errors.push(...validateDataGridSortFields(root));

      // Fifth pass: @filterable without index drift warning.
      warnings.push(...validateFilterableHasIndex(root));
      // rc.21 part B (I2): an extender whose view widened with the identity-anchor rule.
      warnings.push(...validateExtenderSubtypeScope(root));

      // SP-H Unit9 — @filterable on a subtype with no operator band → error
      // (would silently generate a filter that rejects every request).
      errors.push(...validateFilterableHasSupportedOps(root));

      // #335 Half B — @sortable on an array field or a subtype with no operator
      // band → error (would silently emit a sort entry no dialect can execute).
      errors.push(...validateSortableHasSupportedSubtype(root));

      // Sixth pass: origin path validation — validates passthrough.@from,
      // aggregate.@of, and .@via relationship chains.
      errors.push(...validateOriginPaths(root));

      // FR-024 B6 — derived-field providability: an entity field carrying an
      // origin.* is derived (read-only) and must be providable by at least one
      // read-only-kind source on the entity (spec §7 multi-source pattern);
      // projections and object.value hosts are exempt.
      errors.push(...validateDerivedFieldProvidability(root));

      // Seventh pass: @filter value validation — fields filterable + ops allowed per subtype.
      errors.push(...validateDataGridFilterValues(root));

      // #207 — a projection's row-scope @filter (view-level WHERE) must reference the
      // projection's own declared, WHERE-addressable fields (passthrough/computed/plain);
      // an aggregate-derived or dangling ref is fail-closed (ERR_BAD_ATTR_FILTER).
      errors.push(...validateProjectionFilter(root));
      errors.push(...validateOriginSegmentsAndCorrelation(root));
      // rc.21 part B — @union shapes and @grain projections.
      errors.push(...validateProjectionUnionAndGrain(root));
      // rc.21 part B fix round 2 (N3): a derived field that depends on itself has no SQL.
      errors.push(...validateDerivedCycles(root));

      // FR-044 — reporting vocabulary cross-node rules (dimensions, measures,
      // segments, reports, relative-date filter values).
      errors.push(...validateReporting(root));

      // ADR-0066 — business rules: operations (slice A) and lifecycles (slice B).
      errors.push(...validateRules(root));

      // ADR-0070 Amendment 3 — a credential has one issuer; its @maxAge is a duration.
      errors.push(...validateCredentials(root));
      // ADR-0070 Amendment 9 — a role.service @holds a token only when its @heldBy names that role's system.
      errors.push(...validateTokenHolds(root));

      // FR-017 — M:N relationship validation (deferred-resolution): @through names a
      // junction declaring two identity.reference children; @sourceRefField matches one;
      // @symmetric is self-join-only + mutually exclusive with @sourceRefField; M:N attrs
      // are invalid on a 1:N relationship.
      errors.push(...validateRelationships(root));

      // Rule (e) — #368: a `@cardinality: one` relationship must resolve to
      // exactly one identity.reference when its declaring entity holds more
      // than one onto the same target; an unresolvable case is a load error
      // naming the candidates (ADR-0029 §5).
      errors.push(...validateOneSideReferenceResolution(root));

      // Rule (f) — a M:N junction must PAIR: one identity.reference to the
      // navigating entity, one to the @objectRef target. Rule (d) checks only
      // that there are TWO references, never what they point at, so an
      // unpairable junction loaded clean and then failed differently in every
      // port's codegen — a silent missing route in TS/C#, a failed build in
      // Java/Kotlin/Python.
      errors.push(...validateM2MJunctionPairing(root));

      // index.lookup @fields resolution — each index.lookup must name ≥1 field,
      // and every field must exist in the entity's effective (resolved) field set
      // (ADR-0039: resolving accessor, so inherited fields via extends are visible).
      errors.push(...validateIndexLookupFields(root));

      // Two fields of one stored object resolving to the same physical column.
      errors.push(...validateColumnNameCollisions(root));

      // ADR-0077: non-empty @jsonName and per-object JSON name uniqueness.
      errors.push(...validateJsonNameCollisions(root));

      // FR-039 — a retired requirement carries no @implementedBy (refused, not
      // exempted, so the dangling-ref class is unreachable) and @supersededBy is
      // legal only on `retired`.
      errors.push(...validateRetiredRequirementLinks(root));

      // Phase 2 — validation DERIVED FROM THE TYPE REGISTRY: each node's TypeDefinition
      // carries its reference descriptors + imperative validator, run as one recursive walk
      // over a built-once symbol table. A downstream provider's custom type validates itself
      // simply by being in this registry — no separate wiring.
      errors.push(...runRegisteredValidation(root, this._registry));

      // template.* validation — @payloadRef resolves to a known object;
      // @requiredSlots are real fields on it (FR-004 Plan #3, T2).
      errors.push(...validateTemplatePayloadRefs(root));

      // Eighth pass: attribute-schema validation (Phase A3) — checks each
      // node's @-attributes against its (type, subType) AttrSchema: required
      // attrs present, declared attrs well-typed, allowedValues honored.
      const attrSchemaResult = validateAttrSchema(root, this._registry, this._strict);
      errors.push(...attrSchemaResult.errors);
      warnings.push(...attrSchemaResult.warnings);

      // ADR-0076 — @renamedFrom: legal keys, full old names, none in use, none claimed twice,
      // a member's old name in its own object.
      errors.push(...validateRenamedFrom(root, this._registry));

      // Ninth pass: @storage cross-attribute validation — @storage requires
      // @objectRef, and @storage "flattened" forbids isArray=true.
      errors.push(...validateFieldObjectStorage(root));

      // field.map — exactly one of @valueType (scalar) or @objectRef (VO), and
      // @valueType (when set) must name a known scalar subtype.
      errors.push(...validateFieldMap(root));

      // field.enum @maxLength — every member fits; refused with @intValueMap.
      errors.push(...validateEnumMaxLength(root));

      // identity.primary @sequenceStart / @sequenceName need @generation "increment".
      errors.push(...validateIdentitySequence(root));

      // Cross-field validators: atLeastOne @max in range, exactlyOne names two or more fields; @condition names real fields.
      errors.push(...validateCrossFieldValidators(root, this._strict));

      // @dbCheck: false with @constraintName names a CHECK that is never created.
      errors.push(...validateDbCheck(root));

      // @default (a value) and @dbDefault (a SQL expression) may not sit on one field.
      errors.push(...validateDbDefault(root));

      // Tenth pass: one-primary multi-source rule — if an object has ≥1 source,
      // exactly one must carry role "primary" (ERR_SOURCE_NO_PRIMARY /
      // ERR_SOURCE_MULTIPLE_PRIMARY).
      errors.push(...validateSourceRoles(root));

      // #208 — DDL-ownership escape valves: source.rdb @sql / @unmanaged
      // fail-closed rules (ERR_SQL_BODY_WITH_UNMANAGED / ERR_SQL_BODY_ON_WRITABLE_KIND /
      // ERR_BAD_ATTR_VALUE / ERR_ORIGIN_UNDER_SQL_BODY / WARN_ORIGIN_UNDER_UNMANAGED).
      const sourceEscapeResult = validateSourceEscapes(root);
      errors.push(...sourceEscapeResult.errors);
      envelopeWarnings.push(...sourceEscapeResult.warnings);

      // FR-016 / ADR-0018 — per-kind physical-name alias validation on
      // source.rdb (kind-matching alias, no multiples, legacy @table warning).
      const physicalNameResult = validateSourcePhysicalNames(root);
      errors.push(...physicalNameResult.errors);
      envelopeWarnings.push(...physicalNameResult.warnings);

      // FR-037 R1 — field-level @mutability cross-attribute rules
      // (ERR_MUTABILITY_AUTOSET_CONFLICT / ERR_MUTABILITY_DOWNGRADE /
      // ERR_READONLY_ASSIGNED_PRIMARY / WARN_MUTABILITY_VALUE_OBJECT /
      // WARN_MUTABILITY_READONLY_HOST).
      const mutabilityResult = validateFieldMutability(root);
      errors.push(...mutabilityResult.errors);
      envelopeWarnings.push(...mutabilityResult.warnings);

      // Authoring guard — a field.enum vocabulary that is ambiguous under the
      // default `@normalize: strip` (a member equal to the concatenation of
      // others), which would silently coerce delimited input to a wrong-but-valid
      // member. WARN_ENUM_NORMALIZE_AMBIGUOUS.
      envelopeWarnings.push(...validateEnumNormalizeAmbiguity(root).warnings);
      // Two members folding to the same key under `strip` — ERR_ENUM_NORMALIZE_COLLISION.
      errors.push(...validateEnumNormalizeCollision(root));

      // FR-015 — source.rdb @parameterRef typed-input validation.
      errors.push(...validateSourceParameterRef(root));

      // FR-014 — TPH discriminator (@discriminator / @discriminatorValue)
      // cross-attribute validation.
      errors.push(...validateDiscriminator(root));

      // ADR-0075 — view groups (`group.views`): extends target,
      // extends cycle, unresolved or ambiguous @views entries, and section nesting cycles.
      errors.push(...validateGroups(root));

      // Screens flows — places (`place.page`) and `@opens` on places, link views and actions.
      errors.push(...validatePlaces(root));

      // Eleventh pass: per-type @default coercibility — a field's @default value
      // must coerce to the field's type (int/long → integer, double/float/decimal →
      // finite number, boolean → true|false). Enum @default membership is validated
      // by validateAttrSchema (Check 5). Cross-port parity with Java/Python/C#.
      errors.push(...validateFieldDefaults(root));

      // ADR-0059 R5 — after the last validation pass, before freeze: resolve every
      // reference once, record its target and rewrite it to its canonical spelling.
      resolveReferences(root, this._registry);

      // ADR-0076 — an error that quotes a former name says what the item is called now.
      if (errors.length > 0) {
        const hint = formerNameHints(root);
        for (const e of errors) e.message += hint(e.message);
      }
    }

    // If nothing parsed successfully, synthesize an empty root so callers
    // always get a valid MetaData. The state captures whether errors occurred.
    if (root === undefined) {
      root = makeSyntheticRoot();
      this._state = errors.length > 0 ? "error" : "loaded";
    } else {
      this._state = "loaded";
    }

    // The providers' whole-model rules ride on the root, for `meta verify` to run.
    root.modelRules = this._registry.modelRules();

    // Freeze applies to BOTH paths — synthetic-root callers shouldn't get a
    // mutable model just because their inputs failed.
    if (this._freeze) {
      root.freeze();
    }

    this._root = root;
    // Wrap legacy string warnings collected from parser-core / validators in
    // LoaderWarning envelopes at the loader boundary. The parser/validator
    // surface keeps its `string[]` shape internally (parser-core is shared
    // with parseJson() / parseYaml() callers who consume string warnings
    // directly). FR5c-onward sites emit proper envelopes via parseResult.
    // envelopeWarnings (collected above) — those surface unchanged.
    const wrappedLegacy: LoaderWarning[] = warnings.map((msg) => ({
      code: "WARN_LEGACY",
      message: msg,
      source: codeSource("MetaDataLoader"),
    }));
    return {
      root,
      warnings: [...envelopeWarnings, ...wrappedLegacy],
      errors,
    };
  }
}

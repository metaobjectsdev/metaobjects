// MetaDataLoader — core loader pipeline.
//
// Ported from typescript/packages/metadata/src/loader/meta-data-loader.ts
//
// Owns the load pipeline contract, lifecycle state, and accessor members.
// Load() sequences IMetaDataSource reads into one accumulating tree using the
// parser's IntoRoot param for merge-during-parse.
//
// Lifecycle phases: "uninitialized" → "loading" → "loaded" | "error"
// (mirrors Java MetaDataLoader's UNINITIALIZED → LOADING → LOADED → ERROR).
//
// This is a one-shot pipeline: calling Load() again after completion throws.

using System.IO;
using System.Text.Json.Nodes;
using MetaObjects.Meta;
using MetaObjects.Shared;
using MetaObjects.Source;
using YamlDotNet.RepresentationModel;

namespace MetaObjects.Loader;

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/// <summary>The result of a load run.</summary>
/// <param name="EnvelopeWarnings">
/// FR5c — envelope-shaped warnings (e.g. <c>WARN_DUPLICATE_DECLARATION</c>)
/// produced during the parse/merge pipeline. Distinct from the legacy
/// <see cref="Warnings"/> string channel: those messages get wrapped in a
/// <c>WARN_LEGACY</c> envelope at the loader boundary, while envelope warnings
/// already carry their own code + source and are surfaced unchanged. Default
/// is an empty list when no envelope warnings were emitted.
/// </param>
public sealed record LoadResult(
    MetaRoot Root,
    IReadOnlyList<string> Warnings,
    IReadOnlyList<MetaError> Errors,
    string State = "loaded",
    IReadOnlyList<LoaderWarning>? EnvelopeWarnings = null);

/// <summary>
/// Core metadata loader pipeline. Consumes a list of
/// <see cref="IMetaDataSource"/> instances, reads and parses each in order,
/// and merges them into one <see cref="MetaRoot"/>.
/// </summary>
public class MetaDataLoader
{
    private readonly TypeRegistry _registry;
    /// <summary>Whether to freeze the tree after loading. Visible to subclasses for synthetic-root paths.</summary>
    protected readonly bool Freeze;
    private readonly bool _strict;

    private string _state = "uninitialized";
    private MetaRoot? _root;

    // -------------------------------------------------------------------------
    // Constructors
    // -------------------------------------------------------------------------

    /// <summary>Construct with the default core-types registry, freeze=true, strict=false.</summary>
    public MetaDataLoader()
        : this(DefaultRegistry()) { }

    /// <summary>Full constructor — registry required; freeze and strict configurable (defaults: freeze=true, strict=false).</summary>
    public MetaDataLoader(TypeRegistry registry, bool freeze = true, bool strict = false)
    {
        _registry = registry;
        Freeze = freeze;
        _strict = strict;
    }

    // #265 — the library's own default provider set (core + db + ui + prompt) and its
    // derived provider-id set now live on CoreTypes (CoreTypes.LibraryProviders /
    // CoreTypes.LibraryProviderIds) — a peer of Registry/Provider, not here — so
    // Registry.cs::ApplyStrictAttrScoping can consult the id set without a
    // Registry → Loader back-reference (Loader → Registry/Provider/CoreTypes is the
    // sole pre-existing dependency direction).
    internal static TypeRegistry DefaultRegistry() =>
        Provider.ComposeRegistry(CoreTypes.LibraryProviders);

    // -------------------------------------------------------------------------
    // Static factories (the 99% case, cross-language consistent)
    // -------------------------------------------------------------------------

    /// <summary>
    /// Convenience: build a <see cref="DirectorySource"/> for <paramref name="directory"/>
    /// and load all discovered files in deterministic order. <paramref name="strict"/>
    /// (default false / lax) makes an undeclared own <c>@attr</c> an
    /// <c>ERR_UNKNOWN_ATTR</c> load error (ADR-0023) — <c>verify</c> opts into strict.
    /// </summary>
    public static LoadResult FromDirectory(string directory, DirectorySource.Options? opts = null, bool strict = false)
        => FromDirectory(directory, DefaultRegistry(), opts, strict);

    /// <summary>
    /// <see cref="FromDirectory(string, DirectorySource.Options?, bool)"/> plus an opt-in list
    /// of MetaObjects-shipped library packages, loaded BEFORE the directory's own files so that
    /// an <c>extends</c> onto a library base resolves (#332 / #333).
    ///
    /// <para>Mirrors the TypeScript <c>fromDirectory(dir, { libraries })</c>, the Python
    /// <c>libraries=</c> keyword and the Java overload — same names, same semantics, same
    /// order. An unrecognised package contributes no sources rather than raising; see
    /// <see cref="Library.LibrarySources.Resolve"/> for why that asymmetry is deliberate.</para>
    /// </summary>
    public static LoadResult FromDirectory(string directory, IEnumerable<string>? libraries,
        DirectorySource.Options? opts = null, bool strict = false)
        => FromDirectory(directory, DefaultRegistry(), libraries, opts, strict);

    /// <summary>
    /// Registry-aware overload: build a <see cref="DirectorySource"/> and load
    /// using the supplied <paramref name="registry"/>. A directory-read failure
    /// is surfaced as a collected <see cref="MetaError"/> on a synthetic empty
    /// root (no throw) — mirrors the TS <c>loadDirectory</c> behavior.
    /// </summary>
    public static LoadResult FromDirectory(string directory, TypeRegistry registry, DirectorySource.Options? opts = null, bool strict = false)
        => FromDirectory(directory, registry, null, opts, strict);

    /// <summary>
    /// Registry-aware overload carrying the library opt-in. Library sources are PREPENDED:
    /// super resolution is deferred and order-independent, so this is determinism rather than
    /// correctness — but a load order that differs per port is the kind of difference that only
    /// shows up in someone else's bug report.
    /// </summary>
    public static LoadResult FromDirectory(string directory, TypeRegistry registry,
        IEnumerable<string>? libraries, DirectorySource.Options? opts = null, bool strict = false)
        => FromDirectory(directory, registry, libraries, null, opts, strict);

    /// <summary>
    /// <see cref="FromDirectory(string, TypeRegistry, IEnumerable{string}?, DirectorySource.Options?, bool)"/>
    /// plus <paramref name="leading"/> sources (FR-023: a dependency's committed snapshot artifacts)
    /// loaded AFTER the libraries and BEFORE the directory's own files. Internal: a host reaches this
    /// through <see cref="Config.ResolvedMetadata.Load"/>, which also records what was imported.
    /// </summary>
    internal static LoadResult FromDirectory(string directory, TypeRegistry registry,
        IEnumerable<string>? libraries, IReadOnlyList<IMetaDataSource>? leading,
        DirectorySource.Options? opts = null, bool strict = false)
    {
        var src = new DirectorySource(directory, opts);
        List<IMetaDataSource> sources;
        try
        {
            sources = src.Expand().Cast<IMetaDataSource>().ToList();
        }
        catch (Exception ex)
        {
            // Directory-read failure: synthesize an error result directly so
            // state reflects "error" (calling Load([]) would set state to
            // "loaded" because no errors had been collected yet at that point).
            var loader = new MetaDataLoader(registry, strict: strict);
            loader.SetState("error");
            var root = MakeSyntheticRoot();
            if (loader.Freeze)
            {
                root.Freeze();
            }
            var errors = new List<MetaError>
            {
                new($"Failed to read directory \"{directory}\": {ex.Message}", ErrorCode.ERR_UNKNOWN),
            };
            return new LoadResult(root, Array.Empty<string>(), errors.AsReadOnly(), "error");
        }
        if (leading is { Count: > 0 }) sources.InsertRange(0, leading);
        var libSources = Library.LibrarySources.Resolve(libraries);
        if (libSources.Count > 0) sources.InsertRange(0, libSources);
        var result = new MetaDataLoader(registry, strict: strict).Load(sources);
        // ADR-0058: the project's `naming` applies to a directory load too, as the JVM
        // fromDirectory does. Without this, a host that composes its own registry (the
        // documented way to add a provider) silently got snake_case whatever the project says.
        if (Config.MetadataLocation.ConfigFor(directory) is { } cfg)
        {
            result.Root.PhysicalNaming = cfg.Naming;
            result.Root.WireFormat = cfg.Wire;
            result.Root.Api = cfg.Api;
            result.Root.Timers = cfg.Timers;
            result.Root.TenancySet = cfg.TenancySet;
            result.Root.EnumDefaults = cfg.Enums;
        }
        return result;
    }

    /// <summary>
    /// Convenience: wrap each URI in a <see cref="UriSource"/> and load in order.
    /// </summary>
    public static LoadResult FromUris(IReadOnlyList<Uri> uris)
        => FromUris(uris, DefaultRegistry());

    /// <summary>
    /// Convenience: as above, with <paramref name="strict"/> (ADR-0023) — see
    /// <see cref="FromDirectory(string, DirectorySource.Options?, bool)"/>.
    /// </summary>
    public static LoadResult FromUris(IReadOnlyList<Uri> uris, bool strict)
        => FromUris(uris, DefaultRegistry(), strict);

    /// <summary>
    /// <see cref="FromUris(IReadOnlyList{Uri}, bool)"/> plus an opt-in list of
    /// MetaObjects-shipped library packages, loaded BEFORE the URI sources — same
    /// names, same semantics, same order as
    /// <see cref="FromDirectory(string, IEnumerable{string}?, DirectorySource.Options?, bool)"/>.
    /// Exists because the CLI's <c>.metaobjects/config.json</c> ladder path loads via
    /// <c>FromUris</c> (an already-resolved, <c>_pending</c>-excluded file list), never
    /// <c>FromDirectory</c> — without this overload that path had no way to honor a
    /// declared <c>libraries</c> selection at all.
    /// </summary>
    public static LoadResult FromUris(IReadOnlyList<Uri> uris, IEnumerable<string>? libraries, bool strict = false)
        => FromUris(uris, DefaultRegistry(), libraries, strict);

    /// <summary>
    /// Registry-aware overload: wrap each URI in a <see cref="UriSource"/> and
    /// load using the supplied <paramref name="registry"/>.
    /// </summary>
    public static LoadResult FromUris(IReadOnlyList<Uri> uris, TypeRegistry registry, bool strict = false)
        => FromUris(uris, registry, null, strict);

    /// <summary>
    /// Registry-aware overload carrying the library opt-in — see
    /// <see cref="FromUris(IReadOnlyList{Uri}, IEnumerable{string}?, bool)"/>.
    /// </summary>
    public static LoadResult FromUris(
        IReadOnlyList<Uri> uris, TypeRegistry registry, IEnumerable<string>? libraries, bool strict = false)
        => FromUris(uris, registry, libraries, null, strict);

    /// <summary>
    /// <see cref="FromUris(IReadOnlyList{Uri}, TypeRegistry, IEnumerable{string}?, bool)"/> plus
    /// <paramref name="leading"/> sources — see the directory twin above.
    /// </summary>
    internal static LoadResult FromUris(
        IReadOnlyList<Uri> uris, TypeRegistry registry, IEnumerable<string>? libraries,
        IReadOnlyList<IMetaDataSource>? leading, bool strict = false)
    {
        var loader = new MetaDataLoader(registry, strict: strict);
        var sources = uris.Select(u => (IMetaDataSource)new UriSource(u)).ToList();
        if (leading is { Count: > 0 }) sources.InsertRange(0, leading);
        var libSources = Library.LibrarySources.Resolve(libraries);
        if (libSources.Count > 0) sources.InsertRange(0, libSources);
        return loader.Load(sources);
    }

    /// <summary>
    /// Convenience: load a single in-memory string of the given format.
    /// </summary>
    public static LoadResult FromString(string content, MetaDataFormat format)
        => FromString(content, format, DefaultRegistry());

    /// <summary>
    /// Registry-aware overload: load a single in-memory string of the given
    /// format using the supplied <paramref name="registry"/>.
    /// </summary>
    public static LoadResult FromString(string content, MetaDataFormat format, TypeRegistry registry)
    {
        var loader = new MetaDataLoader(registry);
        return loader.Load(new IMetaDataSource[] { new InMemoryStringSource(content, format: format) });
    }

    // -------------------------------------------------------------------------
    // Public properties
    // -------------------------------------------------------------------------

    /// <summary>Current lifecycle state: "uninitialized" | "loading" | "loaded" | "error".</summary>
    public string State => _state;

    /// <summary>The TypeRegistry this loader uses to resolve type definitions.</summary>
    public TypeRegistry Registry => _registry;

    /// <summary>
    /// The loaded root. Accessible once Load() has completed ("loaded" or "error"
    /// state). Throws if called before or during loading.
    /// </summary>
    public MetaRoot Root
    {
        get
        {
            CheckStateForRead();
            return _root!;
        }
    }

    private void CheckStateForRead()
    {
        if (_state == "uninitialized" || _state == "loading")
        {
            throw new InvalidOperationException(
                $"MetaDataLoader.Root accessed before loading has completed (state: \"{_state}\"). " +
                "Call Load() first.");
        }
    }

    // -------------------------------------------------------------------------
    // ParseSource — overridable format-dispatch seam
    // -------------------------------------------------------------------------

    /// <summary>
    /// Parse one source's raw content into a <see cref="ParseResult"/>. Dispatches by
    /// <see cref="IMetaDataSource.Format"/>:
    /// <list type="bullet">
    ///   <item><see cref="MetaDataFormat.Json"/> → <see cref="Parser.ParseJson"/></item>
    ///   <item><see cref="MetaDataFormat.Yaml"/> → <see cref="ParserYaml.ParseYaml"/></item>
    /// </list>
    /// </summary>
    protected virtual ParseResult ParseSource(
        string content,
        IMetaDataSource source,
        ParseOptions parseOpts)
    {
        return source.Format switch
        {
            MetaDataFormat.Json => Parser.ParseJson(content, parseOpts),
            MetaDataFormat.Yaml => ParserYaml.ParseYaml(content, parseOpts),
            _ => throw new InvalidOperationException(
                $"MetaDataLoader: unsupported format \"{source.Format}\" for source \"{source.Id}\""),
        };
    }


    // -------------------------------------------------------------------------
    // Load — synchronous pipeline over IReadOnlyList<IMetaDataSource>
    // -------------------------------------------------------------------------

    /// <summary>
    /// Load metadata from one or more <see cref="IMetaDataSource"/> instances.
    /// Sources are read in order; each source is parsed and merged into the
    /// accumulating root. Source read failures are collected as errors — no throw.
    /// <para>
    /// This is a one-shot pipeline. Calling Load() again after completion throws.
    /// </para>
    /// </summary>
    public LoadResult Load(IReadOnlyList<IMetaDataSource> sources)
    {
        if (_state == "loaded" || _state == "error")
        {
            throw new InvalidOperationException(
                "MetaDataLoader cannot be reused after Load() completes. " +
                "Construct a new MetaDataLoader for additional loads.");
        }

        _state = "loading";
        var warnings = new List<string>();
        var errors = new List<MetaError>();
        // FR5c — envelope-shaped warnings (WARN_DUPLICATE_DECLARATION et al.)
        // surface here untouched. Distinct from the legacy `warnings: string[]`
        // channel: those are wrapped in a WARN_LEGACY envelope at the boundary,
        // while these already carry their own code + source.
        var envelopeWarnings = new List<LoaderWarning>();

        MetaRoot? root = null;

        // ADR-0055 — sources are parsed in the order given. Overlays are not applied
        // during the walk: each parse QUEUES its `overlay: true` declarations and they
        // are applied below, once every base exists. That retired the #160 overlay-only
        // source partition, whose file-level predicate could not rescue a MIXED file
        // (plain + overlay declarations together) and therefore left the load
        // order-dependent — and divergent across ports, since every port's directory
        // walk orders files differently.
        //
        // ADR-0055 — every source's queue, concatenated in parse order, which is already
        // "source order, then declaration order within a source" (G2).
        var pendingOverlays = new List<PendingOverlay>();

        // Parse all sources with super resolution DEFERRED so cross-file super
        // refs work — one source may declare a super target defined in a later
        // source. A second pass (Task 5.1) resolves everything against the
        // fully-merged root.
        foreach (IMetaDataSource source in sources)
        {
            string content;
            try
            {
                content = source.Read();
            }
            catch (Exception ex)
            {
                // FR5a / ADR-0009: a read failure has a file but no JSONPath yet.
                var envelope = new JsonSource(new[] { source.Id }, "$");
                errors.Add(new MetaError(
                    $"Failed to read source \"{source.Id}\": {ex.Message}",
                    ErrorCode.ERR_UNKNOWN,
                    source.Id,
                    Envelope: envelope));
                continue;
            }

            var parseOpts = new ParseOptions(_registry)
            {
                Strict = _strict,
                SourceName = source.Id,
                DeferSuperResolution = true,
                // ADR-0055 — queue overlays; this loader drains them after every source is
                // parsed. Without it each document would drain its own queue and an overlay
                // could still not reach a base declared in a later source.
                DeferOverlays = true,
                IntoRoot = root,  // null on first source; accumulating root thereafter
            };

            try
            {
                ParseResult parseResult = ParseSource(content, source, parseOpts);
                warnings.AddRange(parseResult.Warnings);
                errors.AddRange(parseResult.Errors);
                // FR5c — collect envelope-shaped warnings (already carry code +
                // source). Also surface their messages on the legacy string
                // channel so existing consumers (e.g. the conformance runner's
                // expected-warnings.json check) see the same messages.
                if (parseResult.EnvelopeWarnings is { Count: > 0 } parseEnvelopeWarnings)
                {
                    envelopeWarnings.AddRange(parseEnvelopeWarnings);
                    foreach (LoaderWarning w in parseEnvelopeWarnings)
                    {
                        warnings.Add(w.Message);
                    }
                }
                if (parseResult.PendingOverlays is { Count: > 0 } parsePending)
                {
                    pendingOverlays.AddRange(parsePending);
                }
                root = parseResult.Root;
            }
            catch (ParseException ex)
            {
                errors.Add(new MetaError(ex.Message, ex.Code, ex.SourceFile, ex.NodePath, ex.Envelope));
            }
        }

        // After the merge loop, BEFORE freeze — validation passes.
        if (root is not null)
        {
            // ADR-0055 — apply every queued overlay now: all plain declarations from all
            // sources are in the tree (G1), so a base/overlay relation no longer depends on
            // file order (G4). Runs BEFORE super resolution so a node an overlay contributes
            // is visible to every `extends` (G5).
            if (pendingOverlays.Count > 0)
            {
                var applied = Parser.ApplyPendingOverlays(pendingOverlays, _registry, _strict);
                warnings.AddRange(applied.Warnings);
                errors.AddRange(applied.Errors);
                envelopeWarnings.AddRange(applied.EnvelopeWarnings);
                foreach (LoaderWarning w in applied.EnvelopeWarnings)
                {
                    warnings.Add(w.Message);
                }
            }

            // Pass 1: resolveDeferredSupers — resolve cross-file extends refs against the full merged root.
            var failures = SuperResolve.ResolveDeferredSupers(root);
            foreach (var failure in failures)
            {
                // FR5d — emit format=resolved with referrer + target. The
                // referrer's parse-time source supplies files + jsonPath (the
                // location of the broken `extends:` on disk); referrer = the
                // declaring node's FQN; target = the unresolved supertype ref.
                ErrorSource envelope = failure.Node is not null
                    ? ResolvedSource.From(failure.Node.Source, failure.NodeFqn, failure.Ref)
                    : new ResolvedSource(
                        Files: Array.Empty<string>(),
                        Referrer: failure.NodeFqn,
                        Target: failure.Ref);
                if (failure.Kind == SuperResolve.SuperFailureKind.OverDrop)
                {
                    // ADR-0059 R2 — `..::` dropped more segments than the package has.
                    errors.Add(new MetaError(
                        $"the extends ref '{failure.Ref}' on {failure.NodeFqn} climbs above the root package — each '..::' drops one segment of the declaring package",
                        ErrorCode.ERR_BAD_ATTR_VALUE,
                        Envelope: envelope));
                    continue;
                }
                if (failure.Kind == SuperResolve.SuperFailureKind.TargetMismatch)
                {
                    // FR-024 — a dotted child-targeting ref resolved, but the target's
                    // type/subtype differs from the extending node's. Dotted-only check.
                    SuperResolve.TypeIdentity? r = failure.Referrer;
                    SuperResolve.TypeIdentity? t = failure.Target;
                    errors.Add(new MetaError(
                        $"the extends target '{failure.Ref}' is {t?.Type}.{t?.SubType} but the extending node '{failure.NodeFqn}' is {r?.Type}.{r?.SubType} — {SuperResolve.EXTENDS_TARGET_MISMATCH_RULE}",
                        ErrorCode.ERR_EXTENDS_TARGET_MISMATCH,
                        Envelope: envelope));
                    continue;
                }
                errors.Add(new MetaError(
                    $"the SuperClass '{failure.Ref}' does not exist (referenced by {failure.NodeFqn}){failure.MemberHint ?? NamingRefs.DidYouMeanSuperHint(root, failure.Ref)}",
                    ErrorCode.ERR_UNRESOLVED_SUPER,
                    Envelope: envelope));
            }

            // Pass 2: subtype rules (FR-024 value-purity / projection-licensing /
            // identity-name-required; entity should have a primary identity)
            var subtypeResult = ValidationPasses.ValidateSubtypeRules(root);
            errors.AddRange(subtypeResult.Errors);
            warnings.AddRange(subtypeResult.Warnings);

            // Pass 2b: FR-024 B3 — projection identity pass-through + key correspondence
            errors.AddRange(ValidationPasses.ValidateIdentityPassthrough(root));

            // Pass 3: dataGrid @defaultSortField cross-reference
            errors.AddRange(ValidationPasses.ValidateDataGridSortFields(root));

            // Pass 4: filterable-without-index drift warning
            warnings.AddRange(ValidationPasses.ValidateFilterableHasIndex(root));
            // rc.21 part B (I2): an extender whose view widened with the identity-anchor rule.
            warnings.AddRange(ValidationPasses.ValidateExtenderSubtypeScope(root));

            // Pass 4b: @filterable on a subtype with no operator band, or an array → error (SP-H Unit9 / #335)
            errors.AddRange(ValidationPasses.ValidateFilterableHasSupportedOps(root));

            // Pass 4c: @sortable on a subtype with no operator band, or an array → error (#335 Half B)
            errors.AddRange(ValidationPasses.ValidateSortableHasSupportedSubtype(root));

            // Pass 5: origin path validation (FR-024 B5/B6 — @via inference,
            // cardinality, extends/origin agreement)
            errors.AddRange(ValidationPasses.ValidateOriginPaths(root));

            // ADR-0042 — the cross-package ambiguity pass (ERR_AMBIGUOUS_REF) is RETIRED. A bare
            // ref now resolves package-locally at every ref site via NamingRefs.ResolveObjectRef,
            // so ambiguity is unreachable; an unresolved ref fails closed with its per-attr code.

            // Pass 5b: FR-024 B6 — derived-field providability on entities
            errors.AddRange(ValidationPasses.ValidateDerivedFieldProvidability(root));

            // Pass 6: attribute-schema validation. Under strict load (ADR-0023) an
            // own @-attr declared by no provider -> ERR_UNKNOWN_ATTR (Check 0).
            var attrResult = ValidationPasses.ValidateAttrSchema(root, _registry, _strict);
            errors.AddRange(attrResult.Errors);
            warnings.AddRange(attrResult.Warnings);

            // ADR-0076 — @renamedFrom: legal keys, full old names, none in use, none claimed
            // twice, a member's old name in its own object.
            errors.AddRange(MetaObjects.Core.Renames.RenamedFrom.Validate(root, _registry));

            // Pass 6b: generic singleton-cardinality (MaxOccurs) enforcement —
            // ERR_TOO_MANY_OCCURRENCES (e.g. two identity.primary on one object).
            errors.AddRange(ValidationPasses.ValidateMaxOccurs(root, _registry));

            // Pass 7: dataGrid @filter value validation (field filterable + op allowed)
            errors.AddRange(ValidationPasses.ValidateDataGridFilterValues(root));

            // Pass 7b (#207): projection view-level @filter — a dangling or
            // aggregate-derived field-ref fails closed with ERR_BAD_ATTR_FILTER.
            errors.AddRange(ValidationPasses.ValidateProjectionFilter(root));
            errors.AddRange(ValidationPasses.ValidateOriginSegmentsAndCorrelation(root));
            // rc.21 part B — @union shapes and @grain projections.
            errors.AddRange(ValidationPasses.ValidateProjectionUnionAndGrain(root));
            // rc.21 part B fix round 2 (N3): a derived field that depends on itself has no SQL.
            errors.AddRange(ValidationPasses.ValidateDerivedCycles(root));

            // Pass 7c (FR-044): reporting vocabulary cross-node rules (dimensions, measures,
            // segments, reports, relative-date filter values).
            errors.AddRange(ValidationPasses.ValidateReporting(root, _registry));

            // Pass 7d (ADR-0066): business rules — operations (slice A) and lifecycles (slice B).
            errors.AddRange(ValidationPasses.ValidateRules(root));

            // Pass 7e (ADR-0070 Amendment 3): a credential has one issuer; its @maxAge is a duration.
            errors.AddRange(ValidationPasses.ValidateCredentials(root));
            // Pass 7f (ADR-0070 Amendment 9): a role.service @holds a token only when its @heldBy names that role's system.
            errors.AddRange(ValidationPasses.ValidateTokenHolds(root));

            // Pass 7f (ADR-0075): view groups (`group.views`).
            errors.AddRange(ValidationPasses.ValidateGroups(root));

            // Pass 7g: screens places (`place.page`) and `@opens`.
            errors.AddRange(ValidationPasses.ValidatePlaces(root));

            // Pass 8: @storage cross-attribute validation on field.object
            errors.AddRange(ValidationPasses.ValidateFieldObjectStorage(root));

            // Pass 8b: field.map — exactly one of @valueType (scalar) or @objectRef (VO),
            // and @valueType (when set) must name a known scalar subtype.
            errors.AddRange(ValidationPasses.ValidateFieldMap(root));
            errors.AddRange(ValidationPasses.ValidateEnumMaxLength(root));
            errors.AddRange(ValidationPasses.ValidateIdentitySequence(root));
            errors.AddRange(ValidationPasses.ValidateCrossFieldValidators(root, _strict));
            errors.AddRange(ValidationPasses.ValidateDbCheck(root));
            errors.AddRange(ValidationPasses.ValidateDbDefault(root));

            // Pass 9: template @payloadRef / @requiredSlots resolution
            errors.AddRange(ValidationPasses.ValidateTemplatePayloadRefs(root));

            // Pass 10: enum @values content rules (non-empty, identifier-safe, no duplicates)
            errors.AddRange(ValidationPasses.ValidateEnumValues(root));

            // Pass 10b: generalized @default per-type coercibility (Phase B) — non-enum fields'
            // @default must coerce to the field's type (ASCII-only numeric gate, Java parity).
            errors.AddRange(ValidationPasses.ValidateFieldDefaults(root));

            // Pass 11: source-v2 one-primary rule — an object with ≥1 source must
            // have exactly one with role "primary" (own-only).
            errors.AddRange(ValidationPasses.ValidateOnePrimarySource(root));

            // Pass 11b (#208): DDL-ownership escape valves on source.rdb — @sql /
            // @unmanaged fail-closed rules (R1–R6). Wired AFTER the source-roles pass.
            var escapeResult = ValidationPasses.ValidateSourceEscapes(root);
            errors.AddRange(escapeResult.Errors);
            if (escapeResult.Warnings.Count > 0)
            {
                envelopeWarnings.AddRange(escapeResult.Warnings);
                foreach (var w in escapeResult.Warnings)
                {
                    warnings.Add(w.Message);
                }
            }

            // Pass 12: @dbColumnType physical column-type validation (R6 Plan 2b) —
            // own-only closed-value + (subtype × value) pairing check.
            errors.AddRange(ValidationPasses.ValidateDbColumnType(root));

            // Pass 13 (FR-016 / ADR-0018): per-kind physical-name aliases on source.rdb.
            // Validates empty-string, multi-alias, kind-mismatch; emits
            // WARN_LEGACY_PHYSICAL_NAME_ALIAS on the @table-for-non-table-kind
            // legacy spelling. The canonical serializer rewrites legacy on round-trip.
            var physResult = ValidationPasses.ValidateSourcePhysicalNames(root);
            errors.AddRange(physResult.Errors);
            if (physResult.Warnings.Count > 0)
            {
                envelopeWarnings.AddRange(physResult.Warnings);
                foreach (var w in physResult.Warnings)
                {
                    warnings.Add(w.Message);
                }
            }

            // FR-037 R1: field-level @mutability cross-attribute rules.
            var roResult = ValidationPasses.ValidateFieldMutability(root);
            errors.AddRange(roResult.Errors);
            if (roResult.Warnings.Count > 0)
            {
                envelopeWarnings.AddRange(roResult.Warnings);
                foreach (var w in roResult.Warnings)
                {
                    warnings.Add(w.Message);
                }
            }

            // Authoring guard: a field.enum vocabulary ambiguous under the default
            // @normalize: strip. WARN_ENUM_NORMALIZE_AMBIGUOUS.
            var enumAmbiguity = ValidationPasses.ValidateEnumNormalizeAmbiguity(root);
            if (enumAmbiguity.Count > 0)
            {
                envelopeWarnings.AddRange(enumAmbiguity);
                foreach (var w in enumAmbiguity)
                {
                    warnings.Add(w.Message);
                }
            }

            // Two members folding to one key under `strip` — ERR_ENUM_NORMALIZE_COLLISION.
            errors.AddRange(ValidationPasses.ValidateEnumNormalizeCollision(root));

            // FR-014: TPH discriminator cross-attribute rules.
            errors.AddRange(ValidationPasses.ValidateDiscriminator(root));

            // FR-015: source.rdb @parameterRef typed-input rules.
            errors.AddRange(ValidationPasses.ValidateSourceParameterRef(root));

            // Pass 14 (FR-017): M:N relationship slim-vocabulary validation —
            // symmetric-self-join-only / symmetric⊕sourceRefField (ERR_BAD_ATTR_VALUE);
            // junction-two-references / sourceRefField-match / M:N-attr-on-1:N
            // (ERR_INVALID_RELATIONSHIP). Deferred-resolution, iterating the
            // EFFECTIVE relationship set (own + inherited via extends), deduped by
            // the relationship node's own identity (ADR-0039 / #368).
            errors.AddRange(ValidationPasses.ValidateRelationships(root));

            // Rule (e) (#368) — registered alongside ValidateRelationships (the
            // M:N slim-vocabulary pass, above): a @cardinality: one relationship
            // must resolve to exactly one identity.reference candidate on the
            // EFFECTIVE entity; ambiguity is a load error naming the candidates
            // (ERR_INVALID_RELATIONSHIP). No dedupe — the candidate set is a
            // property of the effective entity, so a parent and a child can both
            // be genuinely, independently ambiguous.
            errors.AddRange(ValidationPasses.ValidateOneSideReferenceResolution(root));

            // Rule (f) — a M:N junction must PAIR: one identity.reference to the
            // navigating entity, one to the @objectRef target. Rule (d) checks only
            // that there are TWO references, never what they point at, so an
            // unpairable junction loaded clean and then failed differently in every
            // port's codegen — a silent missing route in TS/C#, a failed build in
            // Java/Kotlin/Python. Runs the real M2MDerivation so the loader and
            // codegen cannot drift apart.
            errors.AddRange(ValidationPasses.ValidateM2MJunctionPairing(root));

            // index.lookup @fields resolution — every index.lookup must name ≥1 field,
            // and each must exist in the entity's effective field set (ERR_INVALID_INDEX).
            errors.AddRange(ValidationPasses.ValidateIndexLookupFields(root));

            // Two fields of one stored object resolving to the same physical column.
            errors.AddRange(ValidationPasses.ValidateColumnNameCollisions(root));

            // ADR-0079: non-empty @jsonName and per-object JSON name uniqueness.
            errors.AddRange(ValidationPasses.ValidateJsonNameCollisions(root));

            // FR-039 — a retired requirement carries no @implementedBy (refused, not
            // exempted, so the dangling-ref class is unreachable) and @supersededBy is
            // legal only there.
            errors.AddRange(ValidationPasses.ValidateRetiredRequirementLinks(root));

            // Phase 2 — validation DERIVED FROM THE TYPE REGISTRY: each node's TypeDefinition
            // carries its reference descriptors (relationship @objectRef, identity.reference
            // @references for core; a downstream provider's type carries its own) + validator,
            // run as one recursive walk over a built-once symbol table.
            errors.AddRange(MetaObjects.Validation.RegisteredValidation.Run(root, _registry));

            // ADR-0059 R5 — after the last validation pass, before freeze: resolve every
            // reference once, record its target and rewrite it to its canonical spelling.
            ResolveReferences.Run(root, _registry);

            // ADR-0076 — an error that quotes a former name says what the item is called now.
            if (errors.Count > 0)
            {
                var hint = MetaObjects.Core.Renames.RenamedFrom.FormerNameHints(root);
                for (int i = 0; i < errors.Count; i++)
                    errors[i] = errors[i] with { Message = errors[i].Message + hint(errors[i].Message) };
            }
        }

        // If nothing parsed successfully, synthesize an empty root so callers
        // always get a valid MetaData tree.
        if (root is null)
        {
            root = MakeSyntheticRoot();
            _state = errors.Count > 0 ? "error" : "loaded";
        }
        else
        {
            _state = "loaded";
        }

        // The registry's model rules ride on the root, for verify's model-rules gate to run.
        root.ModelRules = _registry.ModelRules();

        // Freeze applies to both paths.
        if (Freeze)
        {
            root.Freeze();
        }

        _root = root;
        return new LoadResult(
            root,
            warnings.AsReadOnly(),
            errors.AsReadOnly(),
            _state,
            envelopeWarnings.AsReadOnly());
    }

    /// <summary>
    /// Internal state setter — used by static factories (e.g. FromDirectory)
    /// that need to short-circuit the pipeline on pre-Load failures and still
    /// report state == "error".
    /// </summary>
    internal void SetState(string state) => _state = state;

    // -------------------------------------------------------------------------
    // Helpers
    // -------------------------------------------------------------------------

    private static MetaRoot MakeSyntheticRoot() =>
        new MetaRoot(new TypeId(TYPE_METADATA, SUBTYPE_ROOT), "");
}

// Registry-driven canonical JSON parser.
//
// Ported from:
//   typescript/packages/metadata/src/parser-json.ts  (BOM strip + JSON.parse front-end)
//   typescript/packages/metadata/src/parser-core.ts  (the shared buildTree pipeline)
//
// buildTree() turns a canonical-shaped JSON document into a typed MetaData tree.
//
// Node encoding: every node is a single-key map { "<type>.<subType>": <body> }.
// The wrapper key FUSES type and subType into one dotted token (object.entity,
// field.long, metadata.root). The body is a map of reserved structural keys
// (name/package/extends/abstract/overlay/isArray/children), `@`-prefixed
// attributes, and the children list.
//
// PROVIDER-DRIVEN INVARIANT: the parser never branches on a concrete type name.
// Every type/subtype decision goes through opts.Registry. The only metamodel
// strings referenced are the structural reserved keys/separators in Constants
// plus the four type names parser-core.ts itself special-cases
// (TYPE_ATTR / TYPE_FIELD / TYPE_OBJECT / TYPE_VALIDATOR).

using System.Text.Json;
using MetaObjects.Loader;
using MetaObjects.Meta;
using MetaObjects.Source;

namespace MetaObjects;

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/// <summary>
/// Options controlling a parse run. Mirrors the TS <c>ParseOptions</c> interface.
/// </summary>
public sealed class ParseOptions(TypeRegistry registry)
{
    /// <summary>Registry — types must be registered.</summary>
    public TypeRegistry Registry { get; } = registry;

    /// <summary>Throw on parsing problems? Default false.</summary>
    public bool Strict { get; init; }

    /// <summary>For error messages, e.g. "fishstore.json".</summary>
    public string? SourceName { get; init; }

    /// <summary>
    /// Loader's accumulating root. If provided, parse merges nodes into it.
    /// If null, creates a new root from the JSON's root node.
    /// </summary>
    public MetaRoot? IntoRoot { get; init; }

    /// <summary>
    /// ADR-0055 — if true, <c>overlay: true</c> declarations are QUEUED as the walk
    /// meets them and returned on <see cref="ParseResult.PendingOverlays"/> for the
    /// loader to apply once every source is parsed. Exactly the shape
    /// <see cref="DeferSuperResolution"/> uses for <c>extends</c>, and for the same
    /// reason: the target may be declared in a source parsed later, or later in this
    /// same document. When false, <c>BuildTree</c> drains its own queue before
    /// returning, so a standalone parse is order-independent within its one document.
    /// </summary>
    public bool DeferOverlays { get; init; }

    /// <summary>
    /// If true, super refs that don't resolve at parse time are NOT a parse error;
    /// the model retains its raw <c>SuperRef</c> and a second pass resolves them
    /// after all input files are parsed.
    /// </summary>
    public bool DeferSuperResolution { get; init; }

    /// <summary>
    /// FR5b — source-format discriminant. Default <see cref="MetaDataFormat.Json"/>;
    /// <see cref="ParserYaml.ParseYaml"/> sets this to <see cref="MetaDataFormat.Yaml"/>
    /// so the parser stamps <c>yamlPosition</c> on <c>source</c> envelopes when
    /// <see cref="YamlPositionsByPath"/> has a position for the current canonical JSONPath.
    /// </summary>
    public MetaDataFormat SourceFormat { get; init; } = MetaDataFormat.Json;

    /// <summary>
    /// FR5b — flat JSONPath-keyed map of YAML positions, populated by ParserYaml
    /// from the desugar's per-node position maps. Null when parsing JSON.
    /// </summary>
    public IReadOnlyDictionary<string, YamlPosition>? YamlPositionsByPath { get; init; }
}

/// <summary>The result of a parse run.</summary>
/// <param name="EnvelopeWarnings">
/// FR5c — envelope-shaped warnings (e.g. <c>WARN_DUPLICATE_DECLARATION</c>)
/// produced during the parse/merge pipeline. Distinct from the legacy
/// <see cref="Warnings"/> string channel: those messages get wrapped in a
/// <c>WARN_LEGACY</c> envelope at the loader boundary, while envelope warnings
/// already carry their own code + source and are surfaced unchanged. Defaults
/// to an empty list when no envelope warnings were emitted.
/// </param>
public sealed record ParseResult(
    MetaRoot Root,
    IReadOnlyList<string> Warnings,
    IReadOnlyList<MetaError> Errors,
    IReadOnlyList<LoaderWarning>? EnvelopeWarnings = null,
    IReadOnlyList<PendingOverlay>? PendingOverlays = null);

/// <summary>
/// ADR-0055 — one <c>overlay: true</c> declaration met during the walk and deferred.
///
/// <para>
/// A deferred super hangs on its node as <c>SuperRef</c>; a deferred overlay has NO
/// node — nothing was created — so everything needed to apply it, and to report
/// against its own location long after the walk unwound, travels with it.
/// </para>
/// <para>
/// <b>JsonElement lifetime.</b> <c>ParseJson</c> disposes the <c>JsonDocument</c> as
/// soon as <c>BuildTree</c> returns, while a queued element outlives that — so
/// <see cref="NodeData"/> holds a detached <c>Clone()</c>, not a view into a
/// document that is about to go away.
/// </para>
/// </summary>
public sealed class PendingOverlay
{
    /// <summary>Wrapper-key type. The lookup is by (type, name).</summary>
    public required string Type { get; init; }
    /// <summary>Wrapper-key subType — diagnostics only; never consulted when matching.</summary>
    public required string SubType { get; init; }
    public required string Name { get; init; }
    /// <summary>The declaration body, DETACHED from its parse document.</summary>
    public required JsonElement NodeData { get; init; }
    /// <summary>
    /// The node the target is sought under — the accumulating root for a top-level
    /// overlay, the enclosing PLAIN node for a nested one. A live reference: the tree
    /// is mutated in place and nodes are never replaced.
    /// </summary>
    public required MetaData Parent { get; init; }
    /// <summary>Accumulating root, for super resolution of anything the overlay adds.</summary>
    public required MetaData AccumRoot { get; init; }
    /// <summary>Effective context package at the declaration site.</summary>
    public required string InheritedContextPkg { get; init; }
    /// <summary>Source id in force when this was queued.</summary>
    public required string? Source { get; init; }
    /// <summary>FR5b — source format discriminant at queue time.</summary>
    public required MetaDataFormat SourceFormat { get; init; }
    /// <summary>FR5b — JSONPath-keyed YAML position lookup, when parsing YAML.</summary>
    public required IReadOnlyDictionary<string, YamlPosition>? YamlPositionsByPath { get; init; }
    /// <summary>JSONPath stack at queue time, re-seeded before the declaration is applied.</summary>
    public required JsonPathBuilder.Capture Path { get; init; }
    /// <summary>ADR-0009 parse-time envelope of the declaration itself.</summary>
    public required ErrorSource Envelope { get; init; }
}

// ---------------------------------------------------------------------------
// Parser
// ---------------------------------------------------------------------------

/// <summary>
/// The registry-driven canonical JSON parser. Entry point: <see cref="ParseJson"/>.
/// </summary>
public static class Parser
{
    // -----------------------------------------------------------------------
    // parseJson — thin front-end (BOM strip + JSON parse + buildTree)
    // -----------------------------------------------------------------------

    /// <summary>
    /// Parse a canonical JSON metadata document into a typed MetaData tree.
    /// </summary>
    /// <exception cref="ParseException">
    /// On malformed JSON (<see cref="ErrorCode.ERR_MALFORMED_JSON"/>) or a
    /// top-level structural failure the TS parser also throws on.
    /// </exception>
    public static ParseResult ParseJson(string content, ParseOptions opts)
    {
        // Strip UTF-8 BOM if present (Java-authored files often have it).
        string normalized = content.Length > 0 && content[0] == '﻿'
            ? content[1..]
            : content;

        JsonDocument document;
        try
        {
            document = JsonDocument.Parse(normalized);
        }
        catch (JsonException err)
        {
            // FR5a / ADR-0009: pre-BuildTree errors can't reach the parser's
            // per-run JsonPathBuilder (BuildTree hasn't started yet); build a
            // minimal $-rooted JsonSource envelope so cross-port callers see a
            // consistent shape. Mirrors TS parser-json.ts:25-29.
            var envelope = new JsonSource(
                new[] { opts.SourceName ?? "<unknown>" },
                "$");
            throw new ParseException(
                $"Invalid JSON: {err.Message}",
                ErrorCode.ERR_MALFORMED_JSON,
                opts.SourceName,
                "$",
                envelope);
        }

        // The JsonDocument must stay alive while buildTree walks it.
        using (document)
        {
            return BuildTree(document.RootElement, opts);
        }
    }

    // -----------------------------------------------------------------------
    // Internal parse state — carried through the recursion instead of a long
    // parameter list. Holds the immutable run config + mutable warning/error
    // accumulators. _deferSuperResolution is part of this state (no module-level
    // mutable flag, unlike the TS).
    // -----------------------------------------------------------------------

    private sealed class ParseState
    {
        public required TypeRegistry Registry { get; init; }
        public required bool Strict { get; init; }
        public required string? Source { get; init; }
        public required bool DeferSuperResolution { get; init; }
        /// <summary>ADR-0055 — queue overlays rather than applying them in the walk.</summary>
        public required bool DeferOverlays { get; init; }
        /// <summary>
        /// ADR-0055 — true while <see cref="Parser.ApplyPendingOverlays"/> is walking a
        /// queued unit. A nested overlay inside that unit resolves find-or-fail right
        /// there: its parent is complete by then and there is no later pass to defer to.
        /// </summary>
        public bool ApplyingOverlays { get; init; }
        /// <summary>ADR-0055 — overlays deferred out of the walk, in encounter order.</summary>
        public List<PendingOverlay> PendingOverlays { get; } = new();
        /// <summary>FR5b — source-format discriminant (set from <see cref="ParseOptions"/>).</summary>
        public required MetaDataFormat SourceFormat { get; init; }
        /// <summary>FR5b — JSONPath-keyed YAML position lookup (set when parsing YAML input).</summary>
        public required IReadOnlyDictionary<string, YamlPosition>? YamlPositionsByPath { get; init; }
        public List<string> Warnings { get; } = new();
        public List<MetaError> Errors { get; } = new();
        /// <summary>
        /// FR5c — envelope-shaped warnings (e.g. <c>WARN_DUPLICATE_DECLARATION</c>)
        /// emitted during the merge phase. Distinct from the legacy
        /// <see cref="Warnings"/> string channel: these already carry their own
        /// code + source.
        /// </summary>
        public List<LoaderWarning> EnvelopeWarnings { get; } = new();
        /// <summary>FR5a / ADR-0009 — canonical JSONPath of the currently-walked node.</summary>
        public JsonPathBuilder Builder { get; } = new();

        /// <summary>
        /// Build the source envelope for the current location.
        /// When <see cref="Source"/> is null (parser invoked without a source id,
        /// e.g. from a string buffer in tests), fall back to <see cref="CodeSource"/>
        /// — emitting a JsonSource with an empty file list would violate the
        /// FR5a length-1 invariant and produce an envelope shape no other port
        /// emits. Matches the TS reference (parser-core.ts:104-114).
        ///
        /// <para>
        /// FR5b finalized 2026-05-27 — when <see cref="SourceFormat"/> is
        /// <see cref="MetaDataFormat.Yaml"/>, emits a <see cref="YamlSource"/>
        /// (format <c>"yaml"</c>) carrying the optional <see cref="YamlPosition"/>
        /// when the desugar's position map covers the current JSONPath. Otherwise
        /// emits a <see cref="JsonSource"/>.
        /// </para>
        /// </summary>
        public ErrorSource CurrentSource()
        {
            if (Source is null) return CodeSource.Default;
            string path = Builder.ToString();
            if (SourceFormat == MetaDataFormat.Yaml)
            {
                YamlPosition? pos = null;
                if (YamlPositionsByPath is not null &&
                    YamlPositionsByPath.TryGetValue(path, out YamlPosition? found))
                {
                    pos = found;
                }
                return new YamlSource(new[] { Source }, path, pos);
            }
            return new JsonSource(new[] { Source }, path);
        }
    }

    // -----------------------------------------------------------------------
    // reportProblem — throw in strict mode, push warning otherwise
    // -----------------------------------------------------------------------

    private static void ReportProblem(
        string msg,
        ParseState st,
        ErrorCode? code = null)
    {
        if (st.Strict)
        {
            throw new ParseException(
                msg,
                code ?? ErrorCode.ERR_UNKNOWN,
                st.Source,
                st.Builder.ToString(),
                st.CurrentSource());
        }
        st.Warnings.Add(msg);
    }

    // -----------------------------------------------------------------------
    // splitTypeKey — split a fused wrapper key into (type, subType, explicit).
    //
    // Canonical JSON always writes the full type.subType. An omitted subType
    // (bare type key, no ".") resolves to the type's registry default.
    // -----------------------------------------------------------------------

    private readonly record struct SplitKey(string Type, string SubType, bool Explicit);

    /// <summary>
    /// The subType a BARE wrapper key (<c>{"object": …}</c>) resolves to: the type's DECLARED
    /// default, or <c>null</c> when it declares none.
    /// <para>
    /// <see cref="TypeRegistry.DefaultSubTypeOf"/> is the same accessor the YAML desugar
    /// consults, and the shared corpus already pins the contract
    /// (<c>fixtures/yaml-conformance/yaml-bare-default-subtypes</c>: bare <c>object:</c>
    /// becomes <c>object.entity</c>). This used to GUESS instead — <c>AllSubTypesOf()[0]</c>,
    /// i.e. registration order, falling back to <c>base</c> — so the two layers answered the
    /// same question two different ways, and registration order put the abstract anchor first.
    /// A name resolved twice by two different functions is a name that can disagree with
    /// itself.
    /// </para>
    /// </summary>
    private static string? DefaultSubTypeFor(string type, TypeRegistry registry) =>
        registry.DefaultSubTypeOf(type);

    // The one message for an authored `<type>.base`, so both doors say the same thing.
    //
    // Every registered `base` subtype is an ABSTRACT REGISTRY ANCHOR: the shared root that
    // concrete subtypes inherit their attrs and child rules from. It has no runtime
    // semantics and no concrete representation — spec/metamodel/object.json says so in as
    // many words ("Has no runtime semantics of its own; not authored directly"), and every
    // `base` entry's description opens with "Abstract".
    //
    // The JVM enforced this by accident (its impl classes are `public abstract`, so
    // instantiation fails); TypeScript, C# and Python accepted it. The same document
    // therefore loaded on three ports and failed to load on two — the cross-port
    // conformance gap the corpora exist to catch, and it survived because every `*.base`
    // subtype sits in the registry corpus's own `untestedSubTypes` list.
    /// <summary>
    /// Is <c>&lt;type&gt;.base</c> an ABSTRACT ANCHOR for this type — i.e. does the type
    /// register at least one OTHER subtype for it to anchor?
    /// <para>
    /// Registry-driven, not name-driven, and the distinction is load-bearing. All ten core
    /// anchors have concrete siblings (<c>object.base</c> beside entity/value/projection,
    /// <c>source.base</c> beside rdb, …), so the rule catches every one. A third-party
    /// provider may register <c>base</c> as a type's ONLY member, and there it anchors
    /// nothing: refusing it would leave the type unauthorable, a capability removal the
    /// contract never asked for. The manifest describes the CORE registry; this is how that
    /// scope is expressed without hardcoding the core's type list.
    /// </para>
    /// </summary>
    private static bool IsAbstractAnchorFor(string type, TypeRegistry registry) =>
        registry.AllSubTypesOf(type).Any(sub => sub != SUBTYPE_BASE);

    /// <summary>
    /// How a (type, subType) pair is named back to the author in an error.
    /// <para>
    /// A bare wrapper key for an UNREGISTERED type has no subType to resolve, so the naive
    /// <c>type.subType</c> renders <c>"madeup."</c> — a trailing dot that reads like the
    /// author wrote one. Print the type alone in that case; it is what they actually wrote.
    /// </para>
    /// </summary>
    private static string TypeDisplayName(string type, string subType) =>
        subType.Length == 0 ? type : $"{type}{TYPE_SUBTYPE_SEPARATOR}{subType}";

    /// <summary>
    /// The JSON kind of a value, for an error that has to say what the author wrote instead.
    /// </summary>
    private static string DescribeJsonKind(JsonElement value) => value.ValueKind switch
    {
        JsonValueKind.Null or JsonValueKind.Undefined => "null",
        JsonValueKind.Array => "an array",
        JsonValueKind.String => "a string",
        JsonValueKind.Number => "a number",
        JsonValueKind.True or JsonValueKind.False => "a boolean",
        _ => "a non-object value",
    };

    private static string AbstractSubtypeMessage(string type) =>
        $"\"{type}.{SUBTYPE_BASE}\" may not be authored — every \"{SUBTYPE_BASE}\" subtype " +
        "is an abstract registry anchor that concrete subtypes inherit from, with no " +
        $"runtime semantics of its own. Declare a concrete {type} subtype instead.";

    // The same rule reached by the OTHER spelling: a BARE wrapper key (`{"field": …}`, no
    // fused subType) whose registry default resolves to the abstract anchor. The author did
    // not type `.base`, so this is a MISSING subtype rather than an authored-anchor error —
    // and ERR_MISSING_SUBTYPE is the shared code already chartered for it ("a node omits
    // subType and the type has no default subType").
    //
    // Python has always emitted it here; C#, TypeScript and the JVM did not, so a bare key
    // was a SECOND way one document got two verdicts: C# and TS resolved it to the anchor and
    // loaded, the JVM resolved it identically and then failed to instantiate. Closing the
    // authored spelling alone would have left the rule half true, reachable by dropping four
    // characters.
    //
    // Scoped to "the default IS the anchor", never to bare keys as such: a type that declares
    // a CONCRETE default keeps resolving through it.
    private static string MissingSubtypeMessage(string type) =>
        $"type \"{type}\" has no default subType; write the full \"{type}.<subType>\"";

    private static SplitKey SplitTypeKey(string key, TypeRegistry registry)
    {
        int dotIdx = key.IndexOf(TYPE_SUBTYPE_SEPARATOR, StringComparison.Ordinal);
        if (dotIdx < 0)
        {
            // Bare type, no fused subType — resolve via the registry default.
            return new SplitKey(key, DefaultSubTypeFor(key, registry) ?? "", false);
        }
        string type = key[..dotIdx];
        string subType = key[(dotIdx + TYPE_SUBTYPE_SEPARATOR.Length)..];
        // Malformed keys are not validated here — they fall through to the
        // downstream registry.Has() check which reports them.
        return new SplitKey(type, subType, true);
    }

    // -----------------------------------------------------------------------
    // expandPackageForPath — expand a relative package path against a base.
    //
    //   Absolute path (::foo::bar) → prepended with base: "acme" + "::foo" →
    //                                "acme::foo::bar"
    //   No leading :: → used as-is
    // -----------------------------------------------------------------------

    private static string ExpandPackageForPath(string basePkg, string pkgPath)
    {
        if (basePkg.Length == 0 ||
            !pkgPath.StartsWith(PACKAGE_SEPARATOR, StringComparison.Ordinal))
        {
            return pkgPath;
        }
        return basePkg + pkgPath;
    }

    /// <summary>
    /// The resolution key a ROOT-LEVEL declaration would carry once parsed:
    /// <c>&lt;pkg&gt;::&lt;name&gt;</c> where pkg is the node's own <c>package</c>
    /// (expanded against the file context, same as ApplyReservedKeys) when
    /// declared, else the file's context package. Bare name when neither exists.
    /// Matches <see cref="MetaData.ResolutionKey"/> on the already-parsed side,
    /// so the root-level merge lookup can compare identity BEFORE the new node
    /// is constructed.
    /// </summary>
    private static string RootChildResolutionKey(
        JsonElement nodeData, string inheritedContextPkg, string name)
    {
        string? rawPkg = TryGetString(nodeData, RESERVED_KEY_PACKAGE);
        string pkg = !string.IsNullOrEmpty(rawPkg)
            ? ExpandPackageForPath(inheritedContextPkg, rawPkg)
            : inheritedContextPkg;
        return pkg.Length != 0 ? $"{pkg}{PACKAGE_SEPARATOR}{name}" : name;
    }

    // -----------------------------------------------------------------------
    // buildTree — the shared registry-driven tree-builder.
    //
    // Throws ParseException for top-level structural problems; collects
    // content-level problems into the result.
    // -----------------------------------------------------------------------

    private static string RootNotMetadataMessage(string file, string rootKey, bool isYaml)
    {
        if (isYaml)
        {
            return $"{file}: missing top-level \"metadata:\" wrapper — found \"{rootKey}\" at the top level instead. "
                + "Start the file with \"metadata:\" and put declarations under \"children:\", for example:\n"
                + $"metadata:\n  children:\n    - {rootKey}:";
        }
        return $"{file}: missing top-level \"metadata.root\" wrapper — found \"{rootKey}\" at the top level instead. "
            + "Start the file with \"metadata.root\" (or \"metadata\") and put declarations under \"children\", for example:\n"
            + $"{{ \"metadata.root\": {{ \"children\": [{{ \"{rootKey}\": {{ ... }} }}] }} }}";
    }

    private static ParseResult BuildTree(JsonElement parsed, ParseOptions opts)
    {
        var st = new ParseState
        {
            Registry = opts.Registry,
            Strict = opts.Strict,
            Source = opts.SourceName,
            DeferSuperResolution = opts.DeferSuperResolution,
            DeferOverlays = opts.DeferOverlays,
            SourceFormat = opts.SourceFormat,
            YamlPositionsByPath = opts.YamlPositionsByPath,
        };

        if (parsed.ValueKind != JsonValueKind.Object)
        {
            throw new ParseException(
                "Top-level metadata must be an object",
                ErrorCode.ERR_TOP_LEVEL_NOT_OBJECT, st.Source, st.Builder.ToString(),
                st.CurrentSource());
        }

        // --- Find the wrapper key (skip $schema) ---
        var wrapperKeys = new List<string>();
        foreach (JsonProperty prop in parsed.EnumerateObject())
        {
            if (prop.Name != JSON_KEY_SCHEMA)
            {
                wrapperKeys.Add(prop.Name);
            }
        }

        if (wrapperKeys.Count == 0)
        {
            throw new ParseException(
                "Top-level metadata object has no type wrapper key",
                ErrorCode.ERR_TOP_LEVEL_NOT_OBJECT, st.Source, st.Builder.ToString(),
                st.CurrentSource());
        }
        if (wrapperKeys.Count > 1)
        {
            throw new ParseException(
                $"Top-level metadata object must have exactly one wrapper key (found: {string.Join(", ", wrapperKeys)})",
                ErrorCode.ERR_TOP_LEVEL_NOT_OBJECT, st.Source, st.Builder.ToString(),
                st.CurrentSource());
        }

        string rootKey = wrapperKeys[0];
        JsonElement rootData = parsed.GetProperty(rootKey);

        // Push the root wrapper key onto the canonical-JSONPath builder. The
        // builder now reflects the location of every error / node-source from
        // here on.
        st.Builder.PushKey(rootKey);

        SplitKey rootSplit = SplitTypeKey(rootKey, opts.Registry);
        string rootType = rootSplit.Type;
        string rootSubType = rootSplit.SubType;

        // A `<type>.base` node may not be AUTHORED — see AbstractSubtypeMessage. This is
        // the ROOT door; the child door is in the child loop below. One rule, both doors:
        // a check on one of two entry points is a rule that is only half true.
        // AllSubTypesOf(...).Count > 0 first: an UNREGISTERED type has no default either, so
        // without this guard a typo'd root key is reported as a registered type that merely
        // lacks a default, instead of as the unknown type it is. The registration check below
        // owns that case and phrases it correctly.
        if (opts.Registry.AllSubTypesOf(rootType).Count > 0
            && ((rootSubType == SUBTYPE_BASE && IsAbstractAnchorFor(rootType, opts.Registry))
                || (!rootSplit.Explicit && rootSubType.Length == 0)))
        {
            throw rootSplit.Explicit
                ? new ParseException(
                    AbstractSubtypeMessage(rootType),
                    ErrorCode.ERR_ABSTRACT_SUBTYPE_AUTHORED, st.Source, st.Builder.ToString(),
                    st.CurrentSource())
                : new ParseException(
                    MissingSubtypeMessage(rootType),
                    ErrorCode.ERR_MISSING_SUBTYPE, st.Source, st.Builder.ToString(),
                    st.CurrentSource());
        }

        // Check root type is registered (always throw — can't skip the root).
        if (!opts.Registry.Has(rootType, rootSubType))
        {
            ErrorCode rootTypeCode = opts.Registry.AllSubTypesOf(rootType).Count > 0
                ? ErrorCode.ERR_UNKNOWN_SUBTYPE
                : ErrorCode.ERR_UNKNOWN_TYPE;
            throw new ParseException(
                $"Unknown root type \"{TypeDisplayName(rootType, rootSubType)}\" — not registered",
                rootTypeCode, st.Source, st.Builder.ToString(),
                st.CurrentSource());
        }

        // --- The top-level wrapper must be metadata / metadata.root ---
        // Checked before body shape and before both merge and fresh-root paths
        // so a file starting with e.g. `object.entity` is refused cleanly instead
        // of throwing InvalidCastException when casting MetaObject to MetaRoot.
        if (rootType != TYPE_METADATA || rootSubType != SUBTYPE_ROOT)
        {
            throw new ParseException(
                RootNotMetadataMessage(
                    string.IsNullOrEmpty(st.Source) ? "<unknown>" : st.Source,
                    rootKey,
                    st.SourceFormat == MetaDataFormat.Yaml),
                ErrorCode.ERR_ROOT_NOT_METADATA, st.Source, st.Builder.ToString(),
                st.CurrentSource());
        }

        // --- The root wrapper's BODY must be an object ---
        // AFTER the key resolves — the same order as the CHILD door (see the child loop
        // below). One rule, both doors, in the same order at both: until 1.0.5 this door ran
        // the body check first, the child door ran it first too but under a DIFFERENT code,
        // and the JVM root door ran it last with no error code at all.
        if (rootData.ValueKind != JsonValueKind.Object)
        {
            throw new ParseException(
                $"Top-level wrapper \"{rootKey}\" must contain an object, and holds "
                + DescribeJsonKind(rootData),
                ErrorCode.ERR_TOP_LEVEL_NOT_OBJECT, st.Source, st.Builder.ToString(),
                st.CurrentSource());
        }

        if (opts.IntoRoot is not null)
        {
            // --- Merge mode: parse root's attrs/children into the existing root ---
            // The JSON root's own package/super/reserved-keys are not re-applied
            // to the existing root. BUT: children from the NEW JSON should inherit
            // from the NEW root's package, not the existing root's.
            // ADR-0059 R10: the default package is per file — a document with no `package`
            // declares root-level nodes, whatever was loaded before it.
            string contextPkg = TryGetString(rootData, RESERVED_KEY_PACKAGE) ?? "";
            ParseNodeInto(rootData, opts.IntoRoot, opts.IntoRoot, contextPkg, st);
            return Finish(st, opts, opts.IntoRoot);
        }

        // --- Fresh root mode: create a new root from the JSON ---
        // The cast is safe within the core provider: `metadata.root` is the only
        // registered `metadata` subtype, and its factory unconditionally produces
        // a MetaRoot.
        MetaData root = ParseNodeFresh(
            rootType, rootSubType, rootData,
            accumRoot: null,
            inheritedContextPkg: "",
            st,
            parentType: null, parent: null);

        return Finish(st, opts, (MetaRoot)root);
    }

    // -----------------------------------------------------------------------
    // parseNodeFresh — create a NEW node for this metadata node.
    //
    // accumRoot is the root of the accumulating tree (for super resolution).
    // When parsing the root node itself, accumRoot is null on first call; the
    // newly created root is passed as accumRoot for its children.
    //
    // inheritedContextPkg is the effective package from the nearest ancestor
    // with an explicit package.
    // -----------------------------------------------------------------------

    private static MetaData ParseNodeFresh(
        string type,
        string subType,
        JsonElement nodeData,
        MetaData? accumRoot,
        string inheritedContextPkg,
        ParseState st,
        string? parentType,
        MetaData? parent)
    {
        // --- Look up type in registry ---
        if (!st.Registry.Has(type, subType))
        {
            if (st.Registry.Has(type, SUBTYPE_BASE))
            {
                subType = SUBTYPE_BASE;
            }
            else
            {
                string msg = $"Unknown type \"{type}.{subType}\" — not registered";
                string path = st.Builder.ToString();
                st.Errors.Add(new MetaError(msg, ErrorCode.ERR_UNKNOWN_TYPE, st.Source, path,
                    st.CurrentSource()));
                string fallbackName = TryGetString(nodeData, RESERVED_KEY_NAME) ?? "";
                var fallback = new MetaRoot(new TypeId(type, subType), fallbackName);
                fallback.SetSource(st.CurrentSource());
                return fallback;
            }
        }

        // --- Determine name ---
        string name = TryGetString(nodeData, RESERVED_KEY_NAME) ?? "";

        // --- Create the model ---
        TypeDefinition def = st.Registry.Find(type, subType)!;

        // Config-driven default name for a singleton type: when the type definition
        // declares MaxOccurs == 1 with a DefaultName, a name-less node is named from
        // config and SERIALIZED with that name (e.g. identity.primary → "primary").
        // Generic registry rule — not a per-type loader special-case. Two such
        // singletons trip the MaxOccurs enforcement pass (ERR_TOO_MANY_OCCURRENCES).
        if (name == "" && def.MaxOccurs == 1 && def.DefaultName is not null)
        {
            name = def.DefaultName;
        }

        MetaData model = def.Factory(def.TypeId, name);
        // FR5a / ADR-0009: attach the JSON-source envelope at construction time.
        model.SetSource(st.CurrentSource());

        // --- Apply reserved keys (package, extends, abstract, isArray) ---
        ApplyReservedKeys(model, nodeData, st, inheritedContextPkg);

        // --- Inherit package from context if not explicitly set ---
        // Java rule (BaseMetaDataParser.shouldInheritPackageFromParent):
        // - Fields within objects: no package (simple names)
        // - Fields NOT within objects: inherit parent's package
        // - Validators within fields: inherit the field's package ONLY if the
        //   field's FQN contains "::"
        // - Objects and other types: don't inherit
        if (model.Package is null && inheritedContextPkg != "")
        {
            bool shouldInherit = false;

            if (type == TYPE_FIELD && parentType != TYPE_OBJECT)
            {
                shouldInherit = true;
            }
            else if (type == TYPE_VALIDATOR &&
                     parentType == TYPE_FIELD && parent is not null)
            {
                shouldInherit = parent.Fqn().Contains(PACKAGE_SEPARATOR, StringComparison.Ordinal);
            }

            if (shouldInherit)
            {
                model.SetPackage(inheritedContextPkg);
            }
        }

        // --- Capture the file-default package for resolution ---
        // The effective package of the DECLARING file (inheritedContextPkg)
        // captured at parse time, so super resolution can match this node by its
        // EFFECTIVE qualified key <fileDefaultPackage>::<name> even after the
        // node merges (with no own package) into an accumulating root carrying a
        // DIFFERENT file's package. Mirrors the TS parser's setFileDefaultPackage.
        // Recorded even when empty: "" says the file declares no package (ADR-0059 R10),
        // which is not the same as a node built in code with no file at all.
        model.SetFileDefaultPackage(inheritedContextPkg);

        // --- Determine the effective context package for super resolution ---
        string effectivePkg = model.Package ?? inheritedContextPkg;

        // --- Resolve super IMMEDIATELY against the accumulating root ---
        // (Skipped when DeferSuperResolution is true.)
        if (model.SuperRef is not null && accumRoot is not null && !st.DeferSuperResolution)
        {
            // FR-024: thread the referrer's type so dotted `Entity.child` refs resolve
            // type-scoped — kept consistent with the deferred path (SuperResolve.cs).
            MetaData? superModel;
            try
            {
                superModel = SuperResolve.ResolveSuperRef(
                    model.SuperRef, effectivePkg, accumRoot, new SuperResolve.ReferrerScope(model.Type));
            }
            catch (RefOverDropException)
            {
                // ADR-0059 R2 — `..::` dropped more segments than the package has.
                throw new ParseException(
                    $"the extends ref '{model.SuperRef}' on {model.Fqn()} climbs above the root package — each '..::' drops one segment of the declaring package",
                    ErrorCode.ERR_BAD_ATTR_VALUE, st.Source, st.Builder.ToString(),
                    ResolvedSource.From(st.CurrentSource(), model.Fqn(), model.SuperRef));
            }
            if (superModel is not null)
            {
                // FR-024 — a dotted child-targeting ref must resolve to a node of the
                // SAME type and subtype as the extending node. Dotted-only check; the
                // shipped top-level extends behavior is unchanged.
                // The predicate is SHARED with SuperResolve's deferred path, not restated:
                // the two doors previously held independent copies of the boolean, so a
                // change to one left the other enforcing the old rule.
                if (SuperResolve.IsChildTargetingRef(model.SuperRef) &&
                    !SuperResolve.ExtendsTargetCompatible(model, superModel))
                {
                    throw new ParseException(
                        $"the extends target '{model.SuperRef}' is {superModel.Type}.{superModel.SubType} but the extending node '{model.Fqn()}' is {model.Type}.{model.SubType} — {SuperResolve.EXTENDS_TARGET_MISMATCH_RULE}",
                        ErrorCode.ERR_EXTENDS_TARGET_MISMATCH, st.Source, st.Builder.ToString(),
                        ResolvedSource.From(st.CurrentSource(), model.Fqn(), model.SuperRef));
                }
                model.SetSuperResolved(superModel);
            }
            else
            {
                // FR5d — emit format=resolved with referrer + target.
                // referrer = the declaring node's FQN (already built above);
                // target = the unresolved supertype ref string.
                throw new ParseException(
                    $"the SuperClass '{model.SuperRef}' does not exist in file '{st.Source ?? "<unknown>"}'{NamingRefs.DidYouMeanSuperHint(accumRoot, model.SuperRef)}",
                    ErrorCode.ERR_UNRESOLVED_SUPER, st.Source, st.Builder.ToString(),
                    ResolvedSource.From(st.CurrentSource(), model.Fqn(), model.SuperRef));
            }
        }
        else if (model.SuperRef is not null && accumRoot is null)
        {
            // Root node has a super ref — not resolvable against itself.
            ReportProblem(
                $"super on root node ('{model.SuperRef}') is not supported and will be ignored",
                st, ErrorCode.ERR_UNRESOLVED_SUPER);
        }

        // --- Process inline attributes and other keys ---
        ApplyInlineAttrsAndUnknownKeys(model, nodeData, st);

        // --- Process children ---
        // For the root node we use itself as the accumRoot for its children.
        MetaData childAccumRoot = accumRoot ?? model;
        string childInheritedContextPkg = model.Package ?? inheritedContextPkg;
        ProcessChildren(model, nodeData, childAccumRoot, childInheritedContextPkg, st);

        return model;
    }

    // -----------------------------------------------------------------------
    // parseNodeInto — merge a JSON node's attrs/children into an EXISTING model.
    //
    // Used for intoRoot mode, overlay: true nodes, and the default same-name
    // reuse path. Does NOT re-apply reserved keys.
    //
    // FR5c — this is the overlay-merge attribution hub:
    //   1. Snapshot pre-merge state (canonical shape + own attrs).
    //   2. Detect per-attr conflicts (same @attr, different non-empty values)
    //      → emit ERR_MERGE_CONFLICT with a `format: "merged"` envelope.
    //   3. Run the merge (last-writer-wins overlay semantics).
    //   4. Compare pre/post canonical (byte-identical → no semantic change,
    //      since canonicalSerialize sorts attrs / omits source / is deterministic):
    //        - Changed → upgrade target.Source to MergedSource with contributors[].
    //        - Unchanged → emit WARN_DUPLICATE_DECLARATION via the envelope-
    //          warnings channel; target.Source stays unchanged.
    // -----------------------------------------------------------------------

    private static void ParseNodeInto(
        JsonElement nodeData,
        MetaData target,
        MetaData accumRoot,
        string inheritedContextPkg,
        ParseState st)
    {
        // FR5c — capture pre-merge state so we can decide whether this contribution
        // produced any semantic change. The "new contributor" is the file currently
        // being parsed (st.Source). The "base contributor" is whichever file(s) the
        // existing target already records on its source envelope.
        string newContributorFile = st.Source ?? "<unknown>";
        bool targetIsRoot = target is MetaRoot && target.Type == TYPE_METADATA;
        // The root is a synthetic accumulator: it is not a metadata-author node —
        // every file declares { "metadata.root": ... } and the loader merges into
        // a single root. We don't run FR5c diagnostics on the root itself; the
        // merge attribution applies to author-meaningful nodes (object/field/etc).
        bool fr5cActive = !targetIsRoot && target.Name != "";

        string? preMergeShape = null;
        Dictionary<string, object?>? preMergeAttrSnapshot = null;
        if (fr5cActive)
        {
            preMergeShape = SerializerJson.CanonicalSerialize(target);
            // ADR-0039: OwnAttrs — this IS the overlay/merge machinery. The conflict check must
            // compare the target's OWN declared attrs (not extends-resolved) so ERR_MERGE_CONFLICT
            // fires only when a new contribution overwrites an attr THIS node already declared to a
            // different non-empty value.
            preMergeAttrSnapshot = new Dictionary<string, object?>(target.OwnAttrs(), StringComparer.Ordinal);
        }

        // FR5c — detect attribute-level merge conflicts: for each @-prefixed inline
        // attr in nodeData, if the target already has an own attr of that name
        // with a non-empty value, AND the new value differs from the existing
        // value (both sides non-empty), emit ERR_MERGE_CONFLICT with a
        // `format: "merged"` envelope. Last-writer-wins is preserved for
        // non-conflicting cases (one side unset, same value, etc.) — those carry
        // through to the existing ApplyInlineAttrsAndUnknownKeys logic below.
        //
        // FR-043 Amendment 2 — `overlay: true` LICENSES the override. The conflict error
        // exists to catch two files that collided without knowing about each other; the
        // flag is the author saying "I know about the other declaration and I mean to
        // change it". The loader already treats it specially (find-or-throw versus
        // create-or-find), so honouring it here makes it mean ONE thing rather than two.
        // Per NODE: a nested overlay marks its own ancestors too, and each is judged on
        // its own flag.
        if (fr5cActive
            && preMergeAttrSnapshot is not null
            && TryGetBool(nodeData, RESERVED_KEY_OVERLAY) != true)
        {
            DetectAttrMergeConflicts(target, nodeData, preMergeAttrSnapshot, newContributorFile, st);
        }

        // Apply inline attrs (not reserved keys — those stay on the existing model).
        ApplyInlineAttrsAndUnknownKeys(target, nodeData, st);

        // The effective package for children: use inheritedContextPkg (from the
        // new JSON's root) — not target.Package, because target is the existing
        // model being merged into.
        ProcessChildren(target, nodeData, accumRoot, inheritedContextPkg, st);

        // FR5c — after merge: compare pre/post shape. If no semantic change → emit
        // WARN_DUPLICATE_DECLARATION (the new contribution declared the same thing
        // the target already had). If there was a change → upgrade the target's
        // source envelope to MergedSource with both contributors listed.
        if (fr5cActive && preMergeShape is not null)
        {
            // Canonical serialization is deterministic: attrs sorted, children
            // in order, source omitted. Byte-identical pre/post → no semantic
            // change (matches TS's semanticDiff which is the equivalent check
            // on the parsed JSON shape).
            string postMergeShape = SerializerJson.CanonicalSerialize(target);
            bool changed = !string.Equals(preMergeShape, postMergeShape, StringComparison.Ordinal);

            // Pull the existing contributor file(s) off the target's current source
            // envelope (set at parse-fresh time or by a previous merge).
            ErrorSource existing = target.Source;
            IReadOnlyList<string> existingFiles = existing switch
            {
                JsonSource js => js.Files,
                YamlSource ys => ys.Files,
                MergedSource ms => ms.Files,
                _ => Array.Empty<string>(),
            };
            string? existingJsonPath = existing switch
            {
                JsonSource js => js.JsonPath,
                YamlSource ys => ys.JsonPath,
                MergedSource ms => ms.JsonPath,
                _ => null,
            };

            if (changed)
            {
                // Real overlay — upgrade source to merged with contributors.
                IReadOnlyList<string> allFiles = SortedUnion(existingFiles, newContributorFile);
                IReadOnlyList<Contributor> contributors = BuildContributors(allFiles);
                target.SetSource(new MergedSource(
                    Files: allFiles,
                    JsonPath: existingJsonPath ?? st.Builder.ToString(),
                    Contributors: contributors));
            }
            else if (existingFiles.Count > 0 && !existingFiles.Contains(newContributorFile, StringComparer.Ordinal))
            {
                // Identical re-declaration from a different file → warn.
                IReadOnlyList<string> allFiles = SortedUnion(existingFiles, newContributorFile);
                IReadOnlyList<Contributor> contributors = BuildContributors(allFiles);
                var warnSource = new MergedSource(
                    Files: allFiles,
                    JsonPath: existingJsonPath ?? st.Builder.ToString(),
                    Contributors: contributors);
                st.EnvelopeWarnings.Add(new LoaderWarning(
                    Code: WarningCodes.WARN_DUPLICATE_DECLARATION,
                    Message: $"duplicate declaration of {target.Name} with no semantic change",
                    Source: warnSource));
            }
        }
    }

    /// <summary>
    /// FR5c — alphabetically sort the union of an existing file list and a new
    /// contributor file (deduplicating). Sort order matches the cross-port
    /// alphabetical load-order contract from <c>DirectorySource</c>, giving
    /// deterministic <c>files[]</c> output across ports.
    /// </summary>
    private static IReadOnlyList<string> SortedUnion(IReadOnlyList<string> existing, string newFile)
    {
        var set = new SortedSet<string>(existing, StringComparer.Ordinal) { newFile };
        return set.ToList();
    }

    /// <summary>
    /// FR5c — build a <see cref="Contributor"/> list from an alphabetically-
    /// sorted file list. The first file is <c>overlay-base</c>; later files
    /// are <c>overlay-extension</c>.
    /// </summary>
    private static IReadOnlyList<Contributor> BuildContributors(IReadOnlyList<string> sortedFiles)
    {
        var list = new List<Contributor>(sortedFiles.Count);
        for (int i = 0; i < sortedFiles.Count; i++)
        {
            list.Add(new Contributor(sortedFiles[i], i == 0 ? "overlay-base" : "overlay-extension"));
        }
        return list;
    }

    /// <summary>
    /// FR5c — for every @-prefixed inline attr in <paramref name="nodeData"/>,
    /// check whether the target already declares the same attr (in
    /// <paramref name="preAttrs"/>) with a different non-empty value. If so,
    /// emit <see cref="ErrorCode.ERR_MERGE_CONFLICT"/> with a
    /// <see cref="MergedSource"/> envelope naming both contributors.
    ///
    /// <para>
    /// The merge itself proceeds (existing last-writer-wins) so the loader sees
    /// one canonical tree; the error surfaces the conflict so a consumer can
    /// fix the metadata.
    /// </para>
    /// </summary>
    private static void DetectAttrMergeConflicts(
        MetaData target,
        JsonElement nodeData,
        IReadOnlyDictionary<string, object?> preAttrs,
        string newContributorFile,
        ParseState st)
    {
        IReadOnlyList<string> existingFiles = target.Source switch
        {
            JsonSource js => js.Files,
            YamlSource ys => ys.Files,
            MergedSource ms => ms.Files,
            _ => Array.Empty<string>(),
        };

        foreach (JsonProperty prop in nodeData.EnumerateObject())
        {
            string key = prop.Name;
            if (!key.StartsWith(ATTR_PREFIX, StringComparison.Ordinal)) continue;
            if (RESERVED_KEYS.Contains(key)) continue;
            string attrName = key[ATTR_PREFIX.Length..];
            if (RESERVED_KEYS.Contains(attrName)) continue;

            if (!preAttrs.TryGetValue(attrName, out object? existingVal)) continue;

            object? newValRaw;
            try
            {
                newValRaw = DataConverter.ToAttrValue(prop.Value);
            }
            catch (FormatException)
            {
                // Conversion failures surface through the regular apply-attrs path;
                // skip conflict-detection here so we don't double-report.
                continue;
            }

            if (IsEmptyAttrValue(newValRaw, attrName) || IsEmptyAttrValue(existingVal, attrName)) continue;
            // Both sides set a non-empty value — compare. If equal, last-writer-wins
            // is a no-op; if different, that's a conflict.
            if (AttrValuesEqual(existingVal, newValRaw)) continue;

            IReadOnlyList<string> allFiles = SortedUnion(existingFiles, newContributorFile);
            IReadOnlyList<Contributor> contributors = BuildContributors(allFiles);
            string jsonPath = $"{st.Builder}.{ATTR_PREFIX}{attrName}";
            var conflictSource = new MergedSource(
                Files: allFiles,
                JsonPath: jsonPath,
                Contributors: contributors);
            string msg = $"attr '{ATTR_PREFIX}{attrName}' conflicts: existing value " +
                $"{FormatAttrForMsg(existingVal)} differs from new value " +
                $"{FormatAttrForMsg(newValRaw)} on {target.Fqn()}";
            st.Errors.Add(new MetaError(
                msg,
                ErrorCode.ERR_MERGE_CONFLICT,
                st.Source,
                jsonPath,
                conflictSource));
        }
    }

    /// <summary>Attrs whose empty string is a meaningful value rather than "not set" (FR5c).</summary>
    private static readonly HashSet<string> EmptyStringIsAValue =
        new(StringComparer.Ordinal) { MetaObjects.Persistence.Db.DbConstants.FIELD_ATTR_FLATTENED_COLUMN_PREFIX };

    private static bool IsEmptyAttrValue(object? v, string attrName)
    {
        if (v is null) return true;
        if (v is string s && s == "") return !EmptyStringIsAValue.Contains(attrName);
        if (v is System.Collections.ICollection col && col.Count == 0) return true;
        return false;
    }

    internal static bool AttrValuesEqual(object? a, object? b)
    {
        if (ReferenceEquals(a, b)) return true;
        if (a is null || b is null) return false;
        // Scalars (string/long/double/bool/decimal/...): default equality is fine.
        if (a is string sa && b is string sb) return string.Equals(sa, sb, StringComparison.Ordinal);
        if (a is System.Collections.IList la && b is System.Collections.IList lb)
        {
            if (la.Count != lb.Count) return false;
            for (int i = 0; i < la.Count; i++)
            {
                if (!AttrValuesEqual(la[i], lb[i])) return false;
            }
            return true;
        }
        if (a is System.Collections.IDictionary da && b is System.Collections.IDictionary db)
        {
            if (da.Count != db.Count) return false;
            foreach (object? k in da.Keys)
            {
                if (!db.Contains(k)) return false;
                if (!AttrValuesEqual(da[k], db[k])) return false;
            }
            return true;
        }
        return a.Equals(b);
    }

    private static string FormatAttrForMsg(object? v)
    {
        if (v is null) return "null";
        if (v is string s) return $"\"{s}\"";
        return v.ToString() ?? "null";
    }

    // -----------------------------------------------------------------------
    // createOrFindMetaData — per-node merge logic.
    //
    //   overlay: true → find-or-throw
    //   default       → find-or-create (silently reuse if found)
    // -----------------------------------------------------------------------

    private static MetaData? CreateOrFindMetaData(
        string type,
        string subType,
        JsonElement nodeData,
        MetaData parent,
        MetaData accumRoot,
        string inheritedContextPkg,
        ParseState st)
    {
        // Only `overlay: true` re-opens an existing node.
        bool isOverlayNode = TryGetBool(nodeData, RESERVED_KEY_OVERLAY) == true;

        // Determine name (needed for the lookup). Lookup key is (type, name).
        string name = TryGetString(nodeData, RESERVED_KEY_NAME) ?? "";

        // Look up an existing child with (type, name). Skip unnamed nodes —
        // they are always distinct (e.g. inline validators, anonymous attrs).
        // One lookup shared with overlay targeting, so "which node does this
        // declaration merge into" cannot drift between the walk and the
        // deferred overlay pass.
        MetaData? existing = FindOverlayTarget(parent, type, name, nodeData, inheritedContextPkg);

        if (isOverlayNode)
        {
            if (!st.ApplyingOverlays)
            {
                // ADR-0055 — an overlay is ALWAYS queued, never applied during the walk,
                // and deliberately not conditioned on whether its target happens to exist
                // yet. Applying it when the base is already present and queueing only on a
                // miss is the "retry-on-miss" variant the ADR rejected: output would still
                // depend on whether a base had been parsed yet. G1 — every plain
                // declaration precedes every overlay — only holds if the queue is
                // unconditional.
                //
                // This node is the OUTERMOST overlay on this branch and we do not descend
                // into it, so its whole subtree (nested overlays included) is applied as
                // one unit (G3). Returning null keeps the caller from adding a node that
                // was never created.
                st.PendingOverlays.Add(new PendingOverlay
                {
                    Type = type,
                    SubType = subType,
                    Name = name,
                    // Detached: ParseJson disposes the JsonDocument as soon as BuildTree
                    // returns, and this element is read long after that.
                    NodeData = nodeData.Clone(),
                    Parent = parent,
                    AccumRoot = accumRoot,
                    InheritedContextPkg = inheritedContextPkg,
                    Source = st.Source,
                    SourceFormat = st.SourceFormat,
                    YamlPositionsByPath = st.YamlPositionsByPath,
                    Path = st.Builder.Snapshot(),
                    Envelope = st.CurrentSource(),
                });
                return null;
            }

            // Applying a queued unit: a nested overlay inside it resolves here (§2.2).
            if (existing is null)
            {
                st.Errors.Add(new MetaError(
                    OverlayNoTargetMessage(type, name),
                    ErrorCode.ERR_OVERLAY_NO_TARGET,
                    st.Source,
                    Envelope: st.CurrentSource()));
                return null;
            }
            existing.SetIsMerge(true);
            ParseNodeInto(nodeData, existing, accumRoot, inheritedContextPkg, st);
            return existing;
        }

        // Inside a system a name is used once per type (ADR-0070,
        // spec/metamodel-definitions.md): a same-subtype redeclaration merges, but a sibling
        // of another subtype with the same name would be merged into the first one silently.
        // Outside a system (two fields of one name) the field lint reports it instead.
        if (existing is not null && existing.SubType != subType && parent.Type == TYPE_SYSTEM)
        {
            st.Errors.Add(new MetaError(
                $"{type}.{subType} \"{name}\" shares its name with {existing.Type}.{existing.SubType} \"{name}\" "
                    + "under the same parent: names are unique per type within one parent, so rename one of them.",
                ErrorCode.ERR_DUPLICATE_NAME,
                st.Source,
                Envelope: st.CurrentSource()));
            return null;
        }

        // Default: no operator → silently reuse existing or create new.
        if (existing is not null)
        {
            ParseNodeInto(nodeData, existing, accumRoot, inheritedContextPkg, st);
            return existing;
        }

        // Not found (or unnamed) → create new.
        return ParseNodeFresh(
            type, subType, nodeData, accumRoot, inheritedContextPkg, st,
            parent.Type, parent);
    }

    // -----------------------------------------------------------------------
    // ADR-0055 — deferred overlay application.
    // -----------------------------------------------------------------------

    /// <summary>The one wording for a missing overlay target, so the in-walk door and
    /// the deferred pass cannot drift.</summary>
    private static string OverlayNoTargetMessage(string type, string name) =>
        $"Overlay operation requested for [{type}:{name}] but no existing metadata found to merge into";

    /// <summary>
    /// The node an <c>overlay: true</c> declaration re-opens, or null.
    ///
    /// <para>
    /// ADR-0039 sanctioned own read: an overlay targets the AUTHORED declaration layer.
    /// ROOT-LEVEL lookups are PACKAGE-QUALIFIED — two files declaring the same
    /// (type, name) under different packages are distinct root nodes, never a merge
    /// pair. Nested children stay bare-name matched.
    /// </para>
    /// </summary>
    private static MetaData? FindOverlayTarget(
        MetaData parent, string type, string name, JsonElement nodeData, string inheritedContextPkg)
    {
        if (parent is MetaRoot)
        {
            if (name == "") return null;
            // The first root child of this (type, name) whose resolution key is the candidate's:
            // the first same-name hit when its package matches, else the first exact
            // package-qualified match (several packages may declare this name). Answered from the
            // root's top-level index, which stays correct as this walk appends root children.
            string candidateKey = RootChildResolutionKey(nodeData, inheritedContextPkg, name);
            return TopLevelIndex.FindByKey(parent, OverlayTargetView, OverlayTargetKey(type, name, candidateKey),
                () => parent.OwnChildren().FirstOrDefault(
                    c => c.Type == type && c.Name == name && c.ResolutionKey() == candidateKey));
        }
        return name != "" ? parent.OwnChildByTypeAndName(type, name) : null;
    }

    /// <summary>Root-level overlay targets are keyed by (type, name, resolution key).</summary>
    private static string OverlayTargetKey(string type, string name, string resolutionKey) =>
        $"{type}\0{name}\0{resolutionKey}";

    private static readonly TopLevelView OverlayTargetView =
        new("overlay-target", static c => c.Name != "", static c => OverlayTargetKey(c.Type, c.Name, c.ResolutionKey()));

    /// <summary>The declaration's own address, for the resolved envelope's referrer.</summary>
    private static string OverlayReferrer(PendingOverlay item) =>
        item.Parent is MetaRoot
            ? RootChildResolutionKey(item.NodeData, item.InheritedContextPkg, item.Name)
            // ADR-0029 addressing — a nested overlay is named relative to its parent.
            : $"{item.Parent.Name}.{item.Name}";

    /// <summary>
    /// ADR-0055 — apply queued <c>overlay: true</c> declarations against the complete tree.
    ///
    /// <para>
    /// Called once, after every source is parsed and BEFORE deferred super resolution
    /// (G5), with every source's queue concatenated in parse order — already "source
    /// order, then declaration order within a source" (G2).
    /// </para>
    /// <para>
    /// Each element is applied independently: a missing target is recorded and the
    /// element skipped, so one bad overlay no longer takes its whole source down with
    /// it the way the eager throw did.
    /// </para>
    /// </summary>
    public static (IReadOnlyList<string> Warnings, IReadOnlyList<MetaError> Errors, IReadOnlyList<LoaderWarning> EnvelopeWarnings)
        ApplyPendingOverlays(IReadOnlyList<PendingOverlay> pending, TypeRegistry registry, bool strict)
    {
        var warnings = new List<string>();
        var errors = new List<MetaError>();
        var envelopeWarnings = new List<LoaderWarning>();

        foreach (PendingOverlay item in pending)
        {
            // Re-enter the walk state this declaration was queued under, so anything
            // constructed now carries the declaration's own provenance and any error
            // names its location — the walk that built them has long unwound.
            var st = new ParseState
            {
                Registry = registry,
                Strict = strict,
                Source = item.Source,
                // Anything the overlay adds may `extends` a node in any source; the
                // loader resolves every ref after this pass.
                DeferSuperResolution = true,
                DeferOverlays = false,
                ApplyingOverlays = true,
                SourceFormat = item.SourceFormat,
                YamlPositionsByPath = item.YamlPositionsByPath,
            };
            st.Builder.Restore(item.Path);

            try
            {
                MetaData? target = FindOverlayTarget(
                    item.Parent, item.Type, item.Name, item.NodeData, item.InheritedContextPkg);
                if (target is null)
                {
                    // ADR-0009 FR5d — a reference that did not resolve, reported with the
                    // declaration's own files/jsonPath.
                    errors.Add(new MetaError(
                        OverlayNoTargetMessage(item.Type, item.Name),
                        ErrorCode.ERR_OVERLAY_NO_TARGET,
                        item.Source,
                        Envelope: ResolvedSource.From(
                            item.Envelope, OverlayReferrer(item), $"{item.Type}:{item.Name}")));
                    continue; // ParseNodeInto never entered — no partial state to unwind
                }
                target.SetIsMerge(true);
                ParseNodeInto(item.NodeData, target, item.AccumRoot, item.InheritedContextPkg, st);
            }
            catch (ParseException ex)
            {
                // Per-element, as the loader already does per-source: a strict-mode
                // problem must not abandon the remaining queue.
                errors.Add(new MetaError(ex.Message, ex.Code, item.Source, Envelope: ex.Envelope));
            }
            finally
            {
                warnings.AddRange(st.Warnings);
                errors.AddRange(st.Errors);
                envelopeWarnings.AddRange(st.EnvelopeWarnings);
            }
        }

        return (warnings, errors, envelopeWarnings);
    }

    /// <summary>
    /// ADR-0055 — a caller that is not deferring gets its own queue drained here, so
    /// "queue, then apply" is the only path through the parser and a single document is
    /// order-independent on its own.
    /// </summary>
    private static ParseResult Finish(ParseState st, ParseOptions opts, MetaRoot root)
    {
        if (!opts.DeferOverlays && st.PendingOverlays.Count > 0)
        {
            var drained = ApplyPendingOverlays(st.PendingOverlays, opts.Registry, opts.Strict);
            st.Warnings.AddRange(drained.Warnings);
            st.Errors.AddRange(drained.Errors);
            st.EnvelopeWarnings.AddRange(drained.EnvelopeWarnings);
            st.PendingOverlays.Clear();
        }
        return new ParseResult(root, st.Warnings, st.Errors, st.EnvelopeWarnings, st.PendingOverlays);
    }

    // -----------------------------------------------------------------------
    // applyReservedKeys — apply package, extends, abstract, isArray to a model.
    //
    // Called only when CREATING a new model.
    // -----------------------------------------------------------------------

    private static void ApplyReservedKeys(
        MetaData model,
        JsonElement nodeData,
        ParseState st,
        string contextPkg)
    {
        string Path() => st.Builder.ToString();

        // package
        if (nodeData.TryGetProperty(RESERVED_KEY_PACKAGE, out JsonElement rawPkg))
        {
            if (rawPkg.ValueKind != JsonValueKind.String)
            {
                ReportProblem(
                    $"\"{RESERVED_KEY_PACKAGE}\" must be a string at {Path()}",
                    st, ErrorCode.ERR_BAD_ATTR_VALUE);
            }
            else
            {
                model.SetPackage(ExpandPackageForPath(contextPkg, rawPkg.GetString()!));
            }
        }

        // extends — store the raw supertype ref; resolution happens after this call.
        if (nodeData.TryGetProperty(RESERVED_KEY_EXTENDS, out JsonElement rawExtends))
        {
            if (rawExtends.ValueKind != JsonValueKind.String)
            {
                ReportProblem(
                    $"\"{RESERVED_KEY_EXTENDS}\" must be a string at {Path()}",
                    st, ErrorCode.ERR_UNRESOLVED_SUPER);
            }
            else
            {
                model.SetSuper(rawExtends.GetString()!);
            }
        }

        // abstract — structural key (true → abstract node)
        if (nodeData.TryGetProperty(RESERVED_KEY_ABSTRACT, out JsonElement rawAbstract))
        {
            if (rawAbstract.ValueKind != JsonValueKind.True && rawAbstract.ValueKind != JsonValueKind.False)
            {
                ReportProblem(
                    $"\"{RESERVED_KEY_ABSTRACT}\" must be a boolean at {Path()}",
                    st, ErrorCode.ERR_BAD_ATTR_VALUE);
            }
            else
            {
                model.SetIsAbstract(rawAbstract.GetBoolean());
            }
        }

        // isArray — structural key (true → array node)
        if (nodeData.TryGetProperty(RESERVED_KEY_IS_ARRAY, out JsonElement rawIsArray))
        {
            if (rawIsArray.ValueKind != JsonValueKind.True && rawIsArray.ValueKind != JsonValueKind.False)
            {
                ReportProblem(
                    $"\"{RESERVED_KEY_IS_ARRAY}\" must be a boolean at {Path()}",
                    st, ErrorCode.ERR_BAD_ATTR_VALUE);
            }
            else
            {
                model.SetIsArray(rawIsArray.GetBoolean());
            }
        }
    }

    // -----------------------------------------------------------------------
    // stringArray desugar — normalize a bare-string value for a declared
    // stringArray-typed @-attr into a one-element array.
    //
    // Only a string value is wrapped. Already-list values are left as-is;
    // non-string scalars are left as-is. Undeclared attrs are left as-is.
    // -----------------------------------------------------------------------

    private static object? NormalizeStringArrayAttr(
        string type,
        string subType,
        string attrName,
        object? value,
        TypeRegistry registry)
    {
        if (value is not string s) return value;
        // Per-type wins, common attrs (e.g. doc attrs) fill the rest.
        AttrSchema? spec = registry.FindAttrSchema(type, subType, attrName);
        // Array-ness is the orthogonal IsArray flag (the retired `stringarray`
        // subtype); also tolerate a legacy stringarray valueType token.
        bool isArray = spec is not null
            && (spec.IsArray || spec.ValueType == ATTR_SUBTYPE_STRINGARRAY);
        if (!isArray) return value;
        return new List<string> { s }.AsReadOnly();
    }

    // -----------------------------------------------------------------------
    // filter desugar — normalize an attr.filter value to canonical
    // { field: { op: value } } form at parse time. Three rules:
    //   scalar v    → { eq: v }
    //   array  [..] → { in: [..] }
    //   null        → { isNull: true }
    // Explicit { op: value } clauses pass through. or/and composition keys
    // recurse into their sub-filter arrays.
    //
    // Mirrors normalizeFilterAttr / desugarFilterObject / desugarClause in
    // typescript/packages/metadata/src/parser-core.ts.
    // -----------------------------------------------------------------------

    private static object? NormalizeFilterAttr(
        string type,
        string subType,
        string attrName,
        object? value,
        TypeRegistry registry)
    {
        AttrSchema? spec = registry.AttrsOf(type, subType).FirstOrDefault(a => a.Name == attrName);
        if (spec is null || spec.ValueType != ATTR_SUBTYPE_FILTER) return value;
        // Only IReadOnlyDictionary (an already-parsed object) gets desugared.
        // A string (legacy form) is returned as-is for attr-schema to reject.
        if (value is not IReadOnlyDictionary<string, object?> filterObj) return value;
        return DesugarFilterObject(filterObj);
    }

    private static IReadOnlyDictionary<string, object?> DesugarFilterObject(
        IReadOnlyDictionary<string, object?> filter)
    {
        var out_ = new Dictionary<string, object?>(StringComparer.Ordinal);
        foreach (var (key, raw) in filter)
        {
            if (key == FILTER_COMPOSE_OR || key == FILTER_COMPOSE_AND)
            {
                // Recurse into each sub-filter in the array.
                if (raw is IReadOnlyList<object?> subList)
                {
                    var desugaredList = new List<object?>(subList.Count);
                    foreach (var sub in subList)
                    {
                        if (sub is IReadOnlyDictionary<string, object?> subFilter)
                            desugaredList.Add(DesugarFilterObject(subFilter));
                        else
                            desugaredList.Add(sub);
                    }
                    out_[key] = desugaredList.AsReadOnly();
                }
                else
                {
                    out_[key] = raw;
                }
                continue;
            }
            out_[key] = DesugarClause(raw);
        }
        return out_.AsReadOnly();
    }

    private static IReadOnlyDictionary<string, object?> DesugarClause(object? raw)
    {
        // null → { isNull: true }
        if (raw is null)
            return new Dictionary<string, object?>(StringComparer.Ordinal)
                { [FILTER_OP_IS_NULL] = true }.AsReadOnly();

        // array → { in: [...] }
        if (raw is IReadOnlyList<object?> arr)
            return new Dictionary<string, object?>(StringComparer.Ordinal)
                { [FILTER_OP_IN] = raw }.AsReadOnly();

        // FR-044 F2: an object carrying a `now` key is a relative-date VALUE, never an
        // op map (`now` is not an operator). Shorthand `{ f: { now: "-P7D" } }` therefore
        // means `eq` like every other shorthand value, and survives as an opaque operand;
        // validation then refuses it (`eq` is not a range op) instead of reading `now` as
        // an op. An explicit-op clause `{ f: { gte: { now: ... } } }` passes through below.
        if (raw is IReadOnlyDictionary<string, object?> relative && relative.ContainsKey(FILTER_RELATIVE_NOW))
            return new Dictionary<string, object?>(StringComparer.Ordinal)
                { [FILTER_OP_EQ] = raw }.AsReadOnly();

        // already-object → pass through (explicit op clause)
        if (raw is IReadOnlyDictionary<string, object?> obj)
            return obj;

        // scalar (string/bool/long/double) → { eq: value }
        return new Dictionary<string, object?>(StringComparer.Ordinal)
            { [FILTER_OP_EQ] = raw }.AsReadOnly();
    }

    // -----------------------------------------------------------------------
    // applyInlineAttrsAndUnknownKeys — apply @-prefixed attrs, warn on unknowns.
    //
    // Called for both fresh creates AND merge-into-existing paths. Does NOT
    // process reserved structural keys.
    // -----------------------------------------------------------------------

    private static void ApplyInlineAttrsAndUnknownKeys(
        MetaData model,
        JsonElement nodeData,
        ParseState st)
    {
        // PARENT-PATH SCOPE: errors raised from this loop use the parent node's
        // canonical path (the path of the node that owns these inline attrs), NOT
        // a key-deeper path. Mirrors TS parser-core.ts:626-690, which never pushes
        // the attr key onto _currentPath inside this loop — `path` is the parent's.
        // This is the FR5a contract: ERR_RESERVED_ATTR / ERR_UNKNOWN_ATTR /
        // ERR_BAD_ATTR_VALUE all surface at the parent (the node body that
        // contains the bad key). The previous C# code threaded one level deeper,
        // which produced cross-port envelope drift on error-reserved-word-as-attr.
        string path = st.Builder.ToString();
        foreach (JsonProperty prop in nodeData.EnumerateObject())
        {
            string key = prop.Name;

            // Skip all reserved structural keys.
            if (RESERVED_KEYS.Contains(key)) continue;

            if (!key.StartsWith(ATTR_PREFIX, StringComparison.Ordinal))
            {
                string displayName = model.Name != ""
                    ? $"{model.Type}.{model.SubType} '{model.Name}'"
                    : $"{model.Type}.{model.SubType}";
                ReportProblem(
                    $"Unknown key '{key}' on {displayName} at {path} (must be reserved or {ATTR_PREFIX}-prefixed)",
                    st, ErrorCode.ERR_UNKNOWN_ATTR);
                continue;
            }

            // Inline attribute (@-prefixed).
            string attrName = key[ATTR_PREFIX.Length..];
            JsonElement rawVal = prop.Value;

            // ERR_RESERVED_ATTR: any @-prefixed reserved structural key (e.g. "@isArray",
            // "@name") is always a metadata-author error and is reported as a hard
            // error regardless of strict mode — downstream code must never see a
            // bogus MetaAttr named after a reserved word. Mirrors the TS
            // parser-core.ts (errors-sink-direct in lax mode, throw in strict) and
            // Java CanonicalJsonParser. The YAML desugar layer has its own pre-check
            // that fires first when authoring in YAML; the canonical parser is the
            // last-line cross-language gate.
            if (RESERVED_KEYS.Contains(attrName))
            {
                string displayName = model.Name != ""
                    ? $"{model.Type}.{model.SubType} '{model.Name}'"
                    : $"{model.Type}.{model.SubType}";
                string msg = $"Reserved structural key '{attrName}' must not be " +
                             $"{ATTR_PREFIX}-prefixed on {displayName} at {path} (write it bare)";
                if (st.Strict)
                {
                    throw new ParseException(msg, ErrorCode.ERR_RESERVED_ATTR, st.Source, path,
                        st.CurrentSource());
                }
                st.Errors.Add(new MetaError(msg, ErrorCode.ERR_RESERVED_ATTR, st.Source, path,
                    st.CurrentSource()));
                continue;
            }

            AttrSchema? attrSpec = st.Registry
                .AttrsOf(model.Type, model.SubType)
                .FirstOrDefault(a => a.Name == attrName);

            // An UNDECLARED @-attr whose value is a JSON object is the registered
            // `attr.properties` bag — materialize it exactly as the explicit
            // `{"attr.properties": {...}}` child form does (structural attr child +
            // SetAttr map entry), so the strict-attr pass exempts it. Mirrors TS
            // parser-core inferUndeclaredAttrSubType.
            if (attrSpec is null
                && rawVal.ValueKind == JsonValueKind.Object
                && st.Registry.Find(TYPE_ATTR, ATTR_SUBTYPE_PROPERTIES) is { } bagDef)
            {
                object bag = DataConverter.ToAttrObject(rawVal);
                MetaData bagModel = bagDef.Factory(bagDef.TypeId, attrName);
                st.Builder.PushKey(key);
                bagModel.SetSource(st.CurrentSource());
                st.Builder.Pop();
                bagModel.SetAttr(RESERVED_KEY_VALUE, bag);
                model.AddChild(bagModel);
                model.SetAttr(attrName, bag);
                continue;
            }

            object? value;
            try
            {
                if (attrSpec is not null && attrSpec.ValueType is not null)
                {
                    // Declared attr with a concrete value-type — convert toward
                    // that DataType.
                    DataType dataType = st.Registry.Find(TYPE_ATTR, attrSpec.ValueType)?.DataType
                        ?? DataType.String;
                    value = DataConverter.ConvertToDataType(dataType, rawVal);
                }
                else
                {
                    // Undeclared @-attr OR declared-but-untyped — store the value
                    // type-preserved, exactly as the JSON author wrote it.
                    value = DataConverter.ToAttrValue(rawVal);
                }
            }
            catch (FormatException err)
            {
                ReportProblem(
                    $"Failed to convert attribute \"{ATTR_PREFIX}{attrName}\" at {path}: {err.Message}",
                    st, ErrorCode.ERR_BAD_ATTR_VALUE);
                continue;
            }

            // A bare string for a declared stringArray attr → one-element array.
            object? normalized = NormalizeStringArrayAttr(
                model.Type, model.SubType, attrName, value, st.Registry);
            // An object-valued filter attr → canonical { field: { op: value } } form.
            normalized = NormalizeFilterAttr(
                model.Type, model.SubType, attrName, normalized, st.Registry);
            model.SetAttr(attrName, normalized);
        }
    }

    // -----------------------------------------------------------------------
    // processChildren — parse the "children" array of a node
    // -----------------------------------------------------------------------

    private static void ProcessChildren(
        MetaData parent,
        JsonElement nodeData,
        MetaData accumRoot,
        string inheritedContextPkg,
        ParseState st)
    {
        if (!nodeData.TryGetProperty(RESERVED_KEY_CHILDREN, out JsonElement rawChildren))
        {
            return;
        }

        if (rawChildren.ValueKind != JsonValueKind.Array)
        {
            // Reuses ERR_TOP_LEVEL_NOT_OBJECT per TS parity — the code is overloaded
            // for "structural shape violation" generally, not just the root level.
            ReportProblem(
                $"\"{RESERVED_KEY_CHILDREN}\" must be an array at {st.Builder}",
                st, ErrorCode.ERR_TOP_LEVEL_NOT_OBJECT);
            return;
        }

        // Push "children" onto the canonical-JSONPath builder for the whole array.
        st.Builder.PushKey(RESERVED_KEY_CHILDREN);
        try
        {
            int i = 0;
            foreach (JsonElement childEntry in rawChildren.EnumerateArray())
            {
                int childIndex = i++;
                st.Builder.PushIndex(childIndex);
                try
                {
                    string childPath = st.Builder.ToString();

                    if (childEntry.ValueKind != JsonValueKind.Object)
                    {
                        ReportProblem(
                            $"Child at {childPath} must be an object",
                            st, ErrorCode.ERR_TOP_LEVEL_NOT_OBJECT);
                        continue;
                    }

                    string? childKey = null;
                    int keyCount = 0;
                    foreach (JsonProperty p in childEntry.EnumerateObject())
                    {
                        childKey ??= p.Name;
                        keyCount++;
                        if (keyCount > 1) break;
                    }

                    if (keyCount != 1)
                    {
                        string msg;
                        if (keyCount == 0)
                        {
                            msg = $"Child at {childPath} has no type wrapper key";
                        }
                        else
                        {
                            // keyCount > 1: collect all keys only on this rare error path.
                            var allKeys = new List<string>();
                            foreach (JsonProperty p in childEntry.EnumerateObject())
                                allKeys.Add(p.Name);
                            msg = $"Child at {childPath} has multiple keys ({string.Join(", ", allKeys)}) — each child must have exactly one wrapper key";
                        }
                        ReportProblem(msg, st, ErrorCode.ERR_TOP_LEVEL_NOT_OBJECT);
                        continue;
                    }

                    // keyCount == 1 guarantees childKey was assigned above (null-forgiving is safe).
                    string singleChildKey = childKey!;
                    JsonElement childData = childEntry.GetProperty(singleChildKey);
                    st.Builder.PushKey(singleChildKey);
                    try
                    {
                        string childNodePath = st.Builder.ToString();

                        SplitKey childSplit = SplitTypeKey(singleChildKey, st.Registry);
                        string childType = childSplit.Type;
                        string childSubType = childSplit.SubType;
                        bool explicitSubType = childSplit.Explicit;

                        // A `<type>.base` may not be AUTHORED, and a bare key for a type with
                        // no declared default is a MISSING subType. BEFORE the registered-type
                        // check below, matching the root door and the JVM: run it after, and a
                        // bare key for a type registering no `base` at all (identity, index,
                        // requirement) falls into that check's else-arm first and is reported
                        // as an UNKNOWN TYPE — a message asserting the type does not exist,
                        // about a type that does. Order is the whole rule here.
                        //
                        // Registration first, exactly as the ROOT door does it: an
                        // UNREGISTERED type has no declared default either, so without this
                        // guard a typo'd child key (`madeup`) lands in this branch and is
                        // told to "write the full `madeup.<subType>`" — advice about a type
                        // that does not exist. The child door never carried the guard its
                        // root door has, in this port, TypeScript and Java alike, while
                        // Python reported ERR_UNKNOWN_TYPE. The registration check below owns
                        // the unregistered case and phrases it correctly.
                        if (st.Registry.AllSubTypesOf(childType).Count > 0
                            && ((childSubType == SUBTYPE_BASE
                                    && IsAbstractAnchorFor(childType, st.Registry))
                                || (!explicitSubType && childSubType.Length == 0)))
                        {
                            st.Errors.Add(explicitSubType
                                ? new MetaError(
                                    AbstractSubtypeMessage(childType),
                                    ErrorCode.ERR_ABSTRACT_SUBTYPE_AUTHORED, st.Source,
                                    childNodePath, st.CurrentSource())
                                : new MetaError(
                                    MissingSubtypeMessage(childType),
                                    ErrorCode.ERR_MISSING_SUBTYPE, st.Source,
                                    childNodePath, st.CurrentSource()));
                            continue; // skip this child
                        }

                        // --- Check if this child type is registered ---
                        // An EXPLICIT unknown subType (fused into the key) is an error —
                        // never silently downgraded to base. An OMITTED subType that resolves
                        // to an unregistered default falls back to base.
                        if (!st.Registry.Has(childType, childSubType))
                        {
                            if (!explicitSubType && st.Registry.Has(childType, SUBTYPE_BASE))
                            {
                                childSubType = SUBTYPE_BASE;
                            }
                            else
                            {
                                ErrorCode childTypeCode =
                                    explicitSubType && st.Registry.AllSubTypesOf(childType).Count > 0
                                        ? ErrorCode.ERR_UNKNOWN_SUBTYPE
                                        : ErrorCode.ERR_UNKNOWN_TYPE;
                                st.Errors.Add(new MetaError(
                                    $"Unknown type \"{TypeDisplayName(childType, childSubType)}\" — not registered",
                                    childTypeCode, st.Source, childNodePath,
                                    st.CurrentSource()));
                                continue; // skip this child
                            }
                        }

                        // --- The wrapper's BODY must be an object ---
                        // AFTER the key resolves, deliberately. A child is one
                        // `{ "<type>.<subType>": { …body… } }` pair, so a string/number/
                        // boolean/array/null body carries no node to read — but running this
                        // check FIRST answers `{ "$comment": "prose" }` with "must contain an
                        // object", which sends the author to wrap prose that was never a node
                        // in the first place. Key first, body second.
                        //
                        // A hard ERROR, not ReportProblem's lax warning (1.0.5). Under a
                        // warning the child was DROPPED and the load still succeeded — a
                        // declared field simply not there. See docs/compatibility-policy.md,
                        // "Correcting input we wrongly accepted".
                        if (childData.ValueKind != JsonValueKind.Object)
                        {
                            st.Errors.Add(new MetaError(
                                $"Child wrapper \"{singleChildKey}\" at {childNodePath} must contain an object — "
                                + "a child is one { \"<type>.<subType>\": { …node body… } } pair, and this one holds "
                                + $"{DescribeJsonKind(childData)}. Give it a node body, or remove the entry.",
                                ErrorCode.ERR_CHILD_NOT_OBJECT, st.Source, childNodePath,
                                st.CurrentSource()));
                            continue; // skip this child
                        }

                        // A `<type>.base` child may not be AUTHORED — the CHILD door (the
                        // root door is above). Gated on Explicit, deliberately: `base` is
                        // also this parser's fallback for an OMITTED subType whose registry
                        // default is unregistered (the branch directly above), and refusing
                        // that would break every node relying on the default. Placed before
                        // the attr branch so `attr.base` is covered by the same rule — an
                        // authored untyped attr is the same mistake as an authored untyped
                        // field.
                        // --- Special handling for "attr" child nodes ---
                        if (childType == TYPE_ATTR)
                        {
                            ParseAttrChild(parent, childType, childSubType, childData, st);
                        }
                        else
                        {
                            MetaData? childModel = CreateOrFindMetaData(
                                childType, childSubType, childData, parent, accumRoot,
                                inheritedContextPkg, st);

                            // ADR-0039: OwnChildren — overlay/merge dedup. Overlay and same-name-reuse
                            // paths in CreateOrFindMetaData return an existing child already in parent's
                            // OWN children; only AddChild for freshly created nodes to avoid duplicates.
                            // (Must be own — a node is never added to an inherited/super child list.)
                            var owned = parent.OwnChildren();
                            if (childModel is not null && !owned.Contains(childModel))
                                parent.AddChild(childModel);
                        }
                    }
                    finally
                    {
                        st.Builder.Pop(); // singleChildKey
                    }
                }
                finally
                {
                    st.Builder.Pop(); // child index
                }
            }
        }
        finally
        {
            st.Builder.Pop(); // "children"
        }
    }

    // -----------------------------------------------------------------------
    // parseAttrChild — dual-storage: structural child + parent.SetAttr.
    //
    // A typed attr is encoded as { "attr.<subType>": { "name": ..., "value": ... } }
    // inside a node's children array. Stores BOTH a structural attr node and the
    // value on the parent via SetAttr.
    // -----------------------------------------------------------------------

    private static void ParseAttrChild(
        MetaData parent,
        string attrType,
        string attrSubType,
        JsonElement attrData,
        ParseState st)
    {
        string path = st.Builder.ToString();
        string? attrName = TryGetString(attrData, RESERVED_KEY_NAME);
        bool hasValue = attrData.TryGetProperty(RESERVED_KEY_VALUE, out JsonElement attrValue);

        if (string.IsNullOrEmpty(attrName))
        {
            ReportProblem(
                $"attr child at {path} requires a non-empty \"{RESERVED_KEY_NAME}\" string",
                st, ErrorCode.ERR_MISSING_REQUIRED_ATTR);
            return;
        }

        if (!hasValue)
        {
            ReportProblem(
                $"attr child \"{attrName}\" at {path} is missing \"{RESERVED_KEY_VALUE}\"",
                st, ErrorCode.ERR_MISSING_REQUIRED_ATTR);
            return;
        }

        // Resolve the attr node's own subtype (fall back to base if unregistered).
        string resolvedSubType =
            st.Registry.Has(attrType, attrSubType) || !st.Registry.Has(attrType, SUBTYPE_BASE)
                ? attrSubType
                : SUBTYPE_BASE;
        TypeDefinition? attrDef = st.Registry.Find(attrType, resolvedSubType);

        object? value;
        try
        {
            // SUBTYPE_BASE is the polymorphic/unconstrained marker — store
            // type-preserved. For all other subtypes, convert toward the
            // DataType of the registered subtype.
            if (resolvedSubType == SUBTYPE_BASE)
            {
                value = DataConverter.ToAttrValue(attrValue);
            }
            else
            {
                DataType dataType = attrDef?.DataType ?? DataType.String;
                value = DataConverter.ConvertToDataType(dataType, attrValue);
            }
        }
        catch (FormatException err)
        {
            ReportProblem(
                $"Failed to convert attr child \"{attrName}\" value at {path}: {err.Message}",
                st, ErrorCode.ERR_BAD_ATTR_VALUE);
            return;
        }

        MetaData attrModel = attrDef is not null
            ? attrDef.Factory(attrDef.TypeId, attrName)
            : new MetaRoot(new TypeId(attrType, resolvedSubType), attrName);
        attrModel.SetSource(st.CurrentSource());

        // A bare string for a declared stringArray attr → one-element array.
        // An object-valued filter attr → canonical { field: { op: value } } form.
        object? normalized = NormalizeStringArrayAttr(
            parent.Type, parent.SubType, attrName, value, st.Registry);
        normalized = NormalizeFilterAttr(
            parent.Type, parent.SubType, attrName, normalized, st.Registry);

        attrModel.SetAttr(RESERVED_KEY_VALUE, normalized);
        parent.AddChild(attrModel);
        parent.SetAttr(attrName, normalized);
    }

    // -----------------------------------------------------------------------
    // JsonElement helpers — mirror the TS `typeof x === "string"` / boolean
    // narrowing on a Record<string, unknown>.
    // -----------------------------------------------------------------------

    /// <summary>The string value of property <paramref name="name"/>, or null
    /// if absent or not a JSON string. Mirrors TS <c>typeof v === "string" ? v : ""</c>
    /// (callers apply the <c>?? ""</c> fallback).</summary>
    private static string? TryGetString(JsonElement obj, string name) =>
        obj.TryGetProperty(name, out JsonElement v) && v.ValueKind == JsonValueKind.String
            ? v.GetString()
            : null;

    /// <summary>The boolean value of property <paramref name="name"/>, or null
    /// if absent or not a JSON boolean.</summary>
    private static bool? TryGetBool(JsonElement obj, string name)
    {
        if (!obj.TryGetProperty(name, out JsonElement v)) return null;
        return v.ValueKind switch
        {
            JsonValueKind.True => true,
            JsonValueKind.False => false,
            _ => null,
        };
    }
}

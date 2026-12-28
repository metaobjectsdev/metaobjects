// ConformanceAdapter — C# port adapter.
//
// Ports the contract of conformance/src/adapter.ts + test/conformance/adapter.ts.
// Maps provider ids to IMetaDataTypeProvider objects, composes the registry,
// runs the loader, and exposes canonical serialization.
//
// Navigate / Invoke (capability script) are added in Slice 7.

using MetaObjects;
using MetaObjects.Core.Documentation;
using MetaObjects.Loader;
using MetaObjects.Meta;
using MetaObjects.Source;
using MetaObjects.Shared;

namespace MetaObjects.Conformance.Tests;

// ---------------------------------------------------------------------------
// Test-only providers exercised by the provider-extension-* fixtures.
//
// These are NOT shipped — they live in test code to verify the cross-port
// composition contract end-to-end. Each adapter (TS / C# / Python) carries
// the same set so fixture-declared provider ids resolve identically.
// ---------------------------------------------------------------------------

// Adds a hypothetical `template.briefing` subtype with @payloadRef + @author
// + @recipient. Fictional — used only by the provider-extension-* fixtures
// to exercise registry.Register without colliding with real core subtypes.
// (Pre-ADR-0011 this was a "toolcall" subtype; toolcall is now core, so the
// test-only one moved to a clearly-fictional name.)
internal sealed class ExampleTemplateBriefingProvider : IMetaDataTypeProvider
{
    public string Id => "example-template-briefing";
    public IReadOnlyList<string> Dependencies => new[] { "metaobjects-core-types" };

    public void RegisterTypes(TypeRegistry registry)
    {
        registry.Register(new TypeDefinition(
            typeId: new TypeId("template", "briefing"),
            description: "Hypothetical briefing template — test-only.",
            childRules: new List<ChildRule>
            {
                new ChildRule(
                    BaseTypes.TYPE_ATTR,
                    Structural.CHILD_RULE_WILDCARD,
                    Structural.CHILD_RULE_WILDCARD),
            },
            factory: (typeId, name) => new MetaTemplate(typeId, name),
            attributes: new List<AttrSchema>
            {
                new AttrSchema("payloadRef", "string", Required: true, Description: "Briefing-input payload reference."),
                new AttrSchema("author",     "string", Required: true, Description: "Author of the briefing."),
                new AttrSchema("recipient",  "string", Required: true, Description: "Intended recipient role."),
            }));
    }
}

// Test-only — a project's own vocabulary: layout.picker + field.string attrs. Mirrors the TS
// reference (`exampleCustomVocabularyProvider`) and the shape a `csharp.providers` entry supplies.
internal sealed class ExampleCustomVocabularyProvider : IMetaDataTypeProvider
{
    public string Id => "example-custom-vocabulary";
    public IReadOnlyList<string> Dependencies => new[] { "metaobjects-core-types" };

    public void RegisterTypes(TypeRegistry registry)
    {
        registry.Register(new TypeDefinition(
            typeId: new TypeId("layout", "picker"),
            description: "A picker that chooses one row of the owning object — test-only.",
            childRules: new List<ChildRule>
            {
                new ChildRule(BaseTypes.TYPE_ATTR, Structural.CHILD_RULE_WILDCARD, Structural.CHILD_RULE_WILDCARD),
            },
            factory: (typeId, name) => new MetaLayout(typeId, name),
            attributes: new List<AttrSchema>
            {
                new AttrSchema("displayField", "string", Required: false, Description: "Field shown for each choice."),
                new AttrSchema("optionNotes", "properties", Required: false, Description: "Optional note per option value."),
            }));
        registry.Extend("field", "string", attributes: new List<AttrSchema>
        {
            new AttrSchema("searchable", "boolean", Required: false, Description: "Offer this field in search."),
            new AttrSchema("valueLabels", "string", Required: false, Description: "Display labels for the field's values.", IsArray: true),
        });
    }
}

internal sealed class ExampleAppNode(TypeId typeId, string name) : MetaData(typeId, name);

// Test-only — a downstream project's own group.fields and action.delete beside metaobjects-screens.
internal sealed class ExampleAppOwnGroupsProvider : IMetaDataTypeProvider
{
    public string Id => "example-app-own-groups";
    public IReadOnlyList<string> Dependencies => new[] { "metaobjects-core-types" };

    public void RegisterTypes(TypeRegistry registry)
    {
        registry.Register(new TypeDefinition(
            typeId: new TypeId(BaseTypes.TYPE_GROUP, "fields"),
            description: "Application-owned field list group — test-only.",
            childRules: new List<ChildRule>
            {
                new ChildRule(BaseTypes.TYPE_ATTR, Structural.CHILD_RULE_WILDCARD, Structural.CHILD_RULE_WILDCARD),
            },
            factory: (typeId, name) => new ExampleAppNode(typeId, name),
            attributes: new List<AttrSchema>
            {
                new AttrSchema("fields", "string", Required: false, Description: "Field names.", IsArray: true),
            }));
        registry.Register(new TypeDefinition(
            typeId: new TypeId("action", "delete"),
            description: "Application-owned delete action — test-only.",
            childRules: new List<ChildRule>
            {
                new ChildRule(BaseTypes.TYPE_ATTR, Structural.CHILD_RULE_WILDCARD, Structural.CHILD_RULE_WILDCARD),
            },
            factory: (typeId, name) => new ExampleAppNode(typeId, name),
            attributes: new List<AttrSchema>
            {
                new AttrSchema("confirm", "string", Required: false, Description: "Confirmation prompt."),
            }));
        foreach (TypeId tid in registry.AllTypes().Where(t => t.Type == BaseTypes.TYPE_OBJECT).ToList())
        {
            registry.Extend(tid.Type, tid.SubType, childRules: new List<ChildRule>
            {
                new ChildRule(BaseTypes.TYPE_GROUP, Structural.CHILD_RULE_WILDCARD, Structural.CHILD_RULE_WILDCARD, Min: 0, Max: null, MaxIsNull: true),
                new ChildRule("action", Structural.CHILD_RULE_WILDCARD, Structural.CHILD_RULE_WILDCARD, Min: 0, Max: null, MaxIsNull: true),
            });
        }
    }
}

// Test-only — a project's own provider that marks an attribute as a name (ADR-0076,
// renamed-from-provider-marked-attr): source.topic with @topic, whose names facet makes
// `topic` a legal @renamedFrom key.
internal sealed class ExampleMarkedNameProvider : IMetaDataTypeProvider
{
    public string Id => "example-marked-name";
    public IReadOnlyList<string> Dependencies => new[] { "metaobjects-core-types" };

    public void RegisterTypes(TypeRegistry registry)
    {
        registry.Register(new TypeDefinition(
            typeId: new TypeId(BaseTypes.TYPE_SOURCE, "topic"),
            description: "A message topic an object is read from — test-only.",
            childRules: new List<ChildRule>(),
            factory: (typeId, name) => new MetaSource(typeId, name),
            attributes: new List<AttrSchema>
            {
                new AttrSchema("topic", "string", Required: true, Description: "The topic's name.",
                    Names: new MetaObjects.Validation.NameFacet("topic")),
            }));
    }
}

internal sealed class NoopTestProvider(string id, params string[] deps) : IMetaDataTypeProvider
{
    public string Id { get; } = id;
    public IReadOnlyList<string> Dependencies { get; } = deps;
    public void RegisterTypes(TypeRegistry registry) { }
}

/// <summary>
/// Cross-port envelope record surfaced by <see cref="LoadOutcome.Errors"/>.
/// Mirrors the TS <c>ErrorEnvelopeRecord</c> shape so the C# runner can do
/// the same per-error envelope assertion the TS runner does. FR5d —
/// <c>Referrer</c> and <c>Target</c> are populated for <c>format=resolved</c>
/// envelopes (reference-resolution errors).
/// </summary>
public sealed record ErrorEnvelopeRecord(
    string Code,
    string Format,
    IReadOnlyList<string> Files,
    string? JsonPath,
    string? Referrer = null,
    string? Target = null,
    string? Message = null);

/// <summary>
/// Result of loading a fixture's input directory.
/// </summary>
/// <param name="Tree">The loaded metadata tree.</param>
/// <param name="ErrorCodes">Error code strings collected during loading.</param>
/// <param name="Warnings">Warning strings collected during loading.</param>
/// <param name="Errors">Full envelope records (FR5a / ADR-0009). Populated alongside <see cref="ErrorCodes"/>.</param>
/// <param name="WarningEnvelopes">
/// FR5c-finalize — full warning envelopes (same shape as <see cref="Errors"/>).
/// When present AND the fixture's expected-errors.json declares envelope-shape
/// warnings, the runner asserts per-warning envelope alignment (mirrors the
/// error-side assertion). When absent, the runner falls back to comparing
/// <see cref="Warnings"/> as a flat string list against expected-warnings.json.
/// </param>
public sealed record LoadOutcome(
    MetaRoot Tree,
    IReadOnlyList<string> ErrorCodes,
    IReadOnlyList<string> Warnings,
    IReadOnlyList<ErrorEnvelopeRecord> Errors,
    IReadOnlyList<ErrorEnvelopeRecord> WarningEnvelopes);

/// <summary>
/// Adapter that bridges the conformance test infrastructure to the C# MetaObjects library.
/// </summary>
public static class ConformanceAdapter
{
    /// <summary>
    /// Provider-id → provider. The fixture corpus names providers by stable id;
    /// this maps them to provider objects. An unknown id throws (parity with the TS adapter).
    /// Test-only providers (provider-extension-* fixtures) live alongside the
    /// shipped ones — they are guarded by the fixture's providers.json so they
    /// never feed a production code path.
    /// </summary>
    private static readonly IReadOnlyDictionary<string, IMetaDataTypeProvider> Providers =
        new Dictionary<string, IMetaDataTypeProvider>(StringComparer.Ordinal)
        {
            ["metaobjects-core-types"]    = CoreTypes.CoreTypesProvider,
            ["metaobjects-documentation"] = DocumentationTypes.DocTypesProvider,
            // The shared db-attr fixtures (@column / @db.indexed / @dbColumnType) declare a
            // "metaobjects-db" provider. These DB-domain field attrs are registered onto every
            // field subtype by DbMetaDataProvider (matching the TS dbProvider / Java
            // CoreDBMetaDataProvider end-state) — NOT on core FieldSchema — so the fixture must
            // compose the real provider for those attrs to be known under strict loading
            // (ADR-0023). The @dbColumnType subtype×value pairing validation additionally fires
            // in the always-on loader pass (ValidationPasses.ValidateDbColumnType).
            ["metaobjects-db"]            = MetaObjects.Persistence.Db.DbMetaDataProvider.Instance,
            // FR-033 concern providers — the UI / query-surface attrs (@filterable / @sortable
            // / view.currency @locale / layout.dataGrid) and the prompt / extract attrs
            // (@xmlText / @example / @instruction / enum overlays / object.value @normalize)
            // are re-homed out of core into dedicated data-driven providers (reading
            // spec/metamodel/ui.json + prompt.json), matching the TS provider split.
            // template.*'s OWN attrs (@payloadRef / @textRef / @toolName / ...) are NOT
            // among them — they register with the template type itself in core-types
            // (TemplateSchema), never in a provider that can be composed out.
            ["metaobjects-ui"]            = MetaObjects.Presentation.Ui.UiMetaDataProvider.Instance,
            // View.textarea @rows and the view.image attrs (ui-web.json).
            ["metaobjects-ui-web"]        = MetaObjects.Presentation.Ui.UiWebMetaDataProvider.Instance,
            // Business rules (api/operation/binding/transition) and view expressions
            // (origin.function, @union/@grain): their own packs, outside core-types.
            ["metaobjects-rules"]         = MetaObjects.Core.Rules.RulesMetaDataProvider.Instance,
            ["metaobjects-view-expressions"] = MetaObjects.Persistence.ViewExpressions.ViewExpressionsMetaDataProvider.Instance,
            ["metaobjects-reporting"]     = MetaObjects.Core.Reporting.ReportingMetaDataProvider.Instance,
            ["metaobjects-requirements"]  = MetaObjects.Core.Requirement.RequirementsMetaDataProvider.Instance,
            ["metaobjects-systems-core"]  = MetaObjects.Core.Systems.SystemsMetaDataProvider.Instance,
            ["metaobjects-screens"]       = MetaObjects.Presentation.Screens.ScreensMetaDataProvider.Instance,
            ["metaobjects-renames"]       = MetaObjects.Core.Renames.RenamesMetaDataProvider.Instance,
            ["metaobjects-prompt"]        = MetaObjects.Template.PromptMetaDataProvider.Instance,
            // Back-compat alias: pre-rename fixtures (and other ports' fixtures) still name the
            // provider "metaobjects-template"; map it to the renamed prompt provider — the same
            // alias TS / Java / Python keep.
            ["metaobjects-template"]      = MetaObjects.Template.PromptMetaDataProvider.Instance,
            // Test-only — provider-extension-* fixtures.
            ["example-template-briefing"] = new ExampleTemplateBriefingProvider(),
            ["example-custom-vocabulary"] = new ExampleCustomVocabularyProvider(),
            ["example-app-own-groups"]    = new ExampleAppOwnGroupsProvider(),
            ["example-marked-name"]       = new ExampleMarkedNameProvider(),
            ["cycle-a"]                   = new NoopTestProvider("cycle-a", "cycle-b"),
            ["cycle-b"]                   = new NoopTestProvider("cycle-b", "cycle-a"),
            ["depends-on-missing"]        = new NoopTestProvider("depends-on-missing", "does-not-exist"),
            ["duplicate-x"]               = new NoopTestProvider("duplicate-x"),
            // Same `.Id` as duplicate-x — surfaces ERR_PROVIDER_DUPLICATE_ID at compose time.
            ["duplicate-x-clone"]         = new NoopTestProvider("duplicate-x"),
        };

    /// <summary>
    /// Load a fixture's input directory using the specified provider ids.
    /// </summary>
    public static LoadOutcome LoadFixture(string inputDir, IReadOnlyList<string> providers)
        => LoadFixtureCore(inputDir, providers, sources: null);

    /// <summary>
    /// ADR-0059 gates — load in-memory texts (in order) instead of a directory, so the same
    /// document can be read as JSON or as YAML without touching disk. Strict, like
    /// <see cref="LoadFixture"/>.
    /// </summary>
    public static LoadOutcome LoadSources(
        IReadOnlyList<IMetaDataSource> sources, IReadOnlyList<string> providers)
        => LoadFixtureCore("", providers, sources);

    private static LoadOutcome LoadFixtureCore(
        string inputDir, IReadOnlyList<string> providers, IReadOnlyList<IMetaDataSource>? sources)
    {
        var resolved = providers
            .Select(id => Providers.TryGetValue(id, out var p)
                ? p
                : throw new ArgumentException($"Unknown provider id \"{id}\""))
            .ToList();

        // Provider composition errors (duplicate id / missing dep / cycle) are
        // first-class fixture outcomes: surface them as a code-only LoadOutcome
        // so the cross-port runner can compare expected-errors.json directly.
        TypeRegistry registry;
        try
        {
            registry = Provider.ComposeRegistry(resolved);
        }
        catch (MetaModelException ex)
        {
            var codeStr = ex.Code.ToString();
            var compErr = new ErrorEnvelopeRecord(codeStr, "code", Array.Empty<string>(), null);
            return new LoadOutcome(
                Tree: null!,
                ErrorCodes: new[] { codeStr },
                Warnings: Array.Empty<string>(),
                Errors: new[] { compErr },
                WarningEnvelopes: Array.Empty<ErrorEnvelopeRecord>());
        }
        // ADR-0023 — the library (and its conformance corpora) load strict: an
        // authored @-attr declared by no registered provider -> ERR_UNKNOWN_ATTR.
        // The public Strict option stays default-false so downstream can loosen.
        var result = sources is null
            ? MetaDataLoader.FromDirectory(inputDir, registry, strict: true)
            : new MetaDataLoader(registry, strict: true).Load(sources);

        // FR5a — surface the full envelope per error. Normalize files[] to
        // be relative to inputDir (the harness's portable file token).
        var envelopes = result.Errors.Select(e => BuildEnvelope(e, inputDir)).ToList();

        // FR5c-finalize — surface warning envelopes (same envelope shape as
        // errors). The loader's EnvelopeWarnings list carries envelope-shaped
        // warnings (e.g. WARN_DUPLICATE_DECLARATION) with full LoaderWarning
        // provenance. Mirror the error-side normalization so the cross-port
        // runner can assert per-warning envelope alignment.
        var warningEnvelopes = (result.EnvelopeWarnings ?? Array.Empty<LoaderWarning>())
            .Select(w => BuildWarningEnvelope(w, inputDir))
            .ToList();

        return new LoadOutcome(
            result.Root,
            result.Errors.Select(e => e.CodeName).ToList(),
            result.Warnings.ToList(),
            envelopes,
            warningEnvelopes);
    }

    private static ErrorEnvelopeRecord BuildEnvelope(MetaError err, string inputDir) =>
        BuildEnvelopeFromSource(err.CodeName, err.Envelope, inputDir) with { Message = err.Message };

    private static ErrorEnvelopeRecord BuildWarningEnvelope(LoaderWarning w, string inputDir) =>
        BuildEnvelopeFromSource(w.Code, w.Source, inputDir);

    private static ErrorEnvelopeRecord BuildEnvelopeFromSource(string code, ErrorSource? envelope, string inputDir)
    {
        IReadOnlyList<string> Rel(IEnumerable<string> files) =>
            files.Select(f => RelativizeFile(f, inputDir)).ToList();
        return envelope switch
        {
            JsonSource js     => new ErrorEnvelopeRecord(code, "json",     Rel(js.Files), js.JsonPath),
            YamlSource ys     => new ErrorEnvelopeRecord(code, "yaml",     Rel(ys.Files), ys.JsonPath),
            MergedSource ms   => new ErrorEnvelopeRecord(code, "merged",   Rel(ms.Files), ms.JsonPath),
            // FR5d — surface Referrer + Target so the cross-port runner can assert them.
            ResolvedSource rs => new ErrorEnvelopeRecord(code, "resolved", Rel(rs.Files), rs.JsonPath, rs.Referrer, rs.Target),
            CodeSource        => new ErrorEnvelopeRecord(code, "code",     new List<string>(), null),
            // Pre-FR5a fallback: no envelope. Synthesize a minimal $-rooted JSON shape.
            _                 => new ErrorEnvelopeRecord(code, "json",     new List<string>(), "$"),
        };
    }

    private static string RelativizeFile(string filePath, string inputDir)
    {
        if (inputDir.Length > 0 && filePath.StartsWith(inputDir, StringComparison.Ordinal))
        {
            var rel = System.IO.Path.GetRelativePath(inputDir, filePath);
            return rel.Replace('\\', '/');
        }
        return filePath.Replace('\\', '/');
    }

    /// <summary>
    /// Produce the canonical serialization of a loaded tree.
    /// </summary>
    public static string CanonicalSerialize(MetaRoot tree) =>
        SerializerJson.CanonicalSerialize(tree);

    /// <summary>
    /// Produce the effective (super-resolved) canonical serialization of a loaded tree.
    /// </summary>
    public static string CanonicalSerializeEffective(MetaRoot tree) =>
        SerializerJson.CanonicalSerializeEffective(tree);

    /// <summary>
    /// Navigate a path from the tree root, returning the resolved node or
    /// <see langword="null"/> if any segment does not match.
    /// </summary>

    public static MetaData? Navigate(MetaRoot tree, IReadOnlyList<string> path) =>
        Navigator.Navigate(tree, path);

    /// <summary>
    /// Invoke a capability on a node. Throws <see cref="UnknownCapabilityException"/>
    /// for an unbound capability-id.
    /// </summary>
    public static NormalizedResult Invoke(
        MetaData node,
        string capabilityId,
        IReadOnlyDictionary<string, object?> args) =>
        CapabilityBinding.Invoke(node, capabilityId, args);
}

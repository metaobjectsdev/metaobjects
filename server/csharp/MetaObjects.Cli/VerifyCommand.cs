// `dotnet meta verify` — the build-time template drift gate (FR-004 Plan #3, T6;
// extended to template.output by FR6, ADR-0010).
//
// Loads metadata from a directory; for each template node derives the
// @payloadRef view-object's field tree, resolves every renderable body ref via a
// filesystem provider, and runs the engine's Verify on each (template variable ↔
// payload field drift, unresolved partials, and — prompts only — missing output
// tags). The body refs are subtype-/kind-aware, mirroring the gen-time
// render-helper so verify and gen agree (#193):
//
//   template.prompt                    — @textRef (WITH @requiredSlots/@requiredTags).
//   template.output document (default) — @textRef.
//   template.output @kind=email        — @subjectRef + @htmlBodyRef + optional @textBodyRef.
//
// Runs at the last fixed point before serve, never on the request path.

using System.Globalization;
using System.Text.Json;
using MetaObjects.Codegen;
using MetaObjects.Core.Requirement;
using MetaObjects.Core.Transition;
using MetaObjects.Loader;
using MetaObjects.Render;
using static MetaObjects.Core.Requirement.RequirementConstants;
using static MetaObjects.Shared.BaseTypes;
using static MetaObjects.Template.TemplateConstants;

namespace MetaObjects.Cli;

/// <summary>The verify command's pure logic — no console I/O, so it is testable.</summary>
public static class VerifyCommand
{
    /// <summary><c>Kind</c> distinguishes prompt vs. output drift findings (ADR-0010).</summary>
    public sealed record Drift(string Template, string Kind, string Code, string Path);

    public sealed record Outcome(
        IReadOnlyList<string> LoadErrors,
        IReadOnlyList<Drift> Errors,
        IReadOnlyList<Drift> Warnings,
        IReadOnlyList<string> UnresolvedText)
    {
        /// <summary>Clean iff no load errors, no drift errors, and every @textRef resolved.</summary>
        public bool Ok => LoadErrors.Count == 0 && Errors.Count == 0 && UnresolvedText.Count == 0;
    }

    /// <summary>Drift-finding kind constant — set on every <see cref="Drift"/>.</summary>
    public const string KIND_PROMPT = "prompt";
    /// <summary>Drift-finding kind constant — set on every <see cref="Drift"/>.</summary>
    public const string KIND_OUTPUT = "output";

    /// <summary>A drift error code emitted when a template's @payloadRef does not resolve
    /// to a loaded object.value. Both subtypes raise this; the codegen would otherwise
    /// fail at gen time, but verify catches it at the build-time fixed point.</summary>
    public const string ERR_PAYLOAD_REF_UNRESOLVED = "ERR_PAYLOAD_REF_UNRESOLVED";

    // ------------------------------------------------------------------------
    // ADR-0021 D2 — explicit verify subverbs (--templates / --codegen / --db).
    // ------------------------------------------------------------------------

    /// <summary>The message printed when <c>--db</c> is requested in the C# port.</summary>
    public const string DB_NOT_SUPPORTED =
        "verify --db: schema drift is not supported in the C# port; schema verify is the " +
        "migrate engine (the TypeScript `meta verify --db`). Use 'dotnet meta verify --codegen' " +
        "for generated-output drift, or '--templates' for template/prompt drift.";

    /// <summary>
    /// Actionable hint (#96 / ADR-0023) printed when a strict load rejects an
    /// undeclared own <c>@attr</c> (<c>ERR_UNKNOWN_ATTR</c>) — names the three exits.
    /// </summary>
    public const string UNKNOWN_ATTR_HINT = MetaObjects.Codegen.CodegenCli.UnknownAttrHint;

    /// <summary>The one-line note bare <c>verify</c> prints advertising the subverbs.</summary>
    public const string SUBVERB_NOTE =
        "dotnet meta verify — running --templates --codegen (default). Explicit subverbs: " +
        "--templates (prompt drift), --codegen (regen-vs-committed drift); " +
        "--db is not supported in the C# port.";

    /// <summary>Parsed verify subverb selection + inputs (no console I/O).</summary>
    public sealed record Options
    {
        /// <summary>Metadata directory (positional arg).</summary>
        public required string MetadataDir { get; init; }
        /// <summary>
        /// When set, the ALREADY-RESOLVED (and <c>_pending</c>-draft-excluded) file list
        /// the CLI's <c>.metaobjects/config.json</c> ladder path computed
        /// (<c>Program.cs</c>'s <c>ResolveMetadataDirOrExit</c>) — both subverb gates load
        /// from this via <c>MetaDataLoader.FromUris</c> instead of re-walking
        /// <see cref="MetadataDir"/> via <c>FromDirectory</c>, which would both duplicate
        /// the walk already done to resolve it AND silently lose the exclusion
        /// (<c>FromDirectory</c>'s own default is to include <c>_pending</c>). Null when
        /// <see cref="MetadataDir"/> came from an explicit CLI argument instead.
        /// </summary>
        public IReadOnlyList<string>? MetadataFiles { get; init; }
        /// <summary>
        /// FR-043 — the project's <c>.metaobjects/config.json</c> <c>libraries</c>
        /// selection (e.g. <c>["iam", "iam/db"]</c>), read regardless of whether
        /// <see cref="MetadataDir"/> came from the ladder or an explicit CLI argument
        /// (<c>Program.cs</c>'s <c>ResolveMetadataDirOrExit</c>). Empty when none declared.
        /// </summary>
        public IReadOnlyList<string> Libraries { get; init; } = Array.Empty<string>();
        /// <summary>
        /// FR-023 — the project's resolved metadata dependencies, from the same
        /// <c>.metaobjects/config.json</c> as <see cref="Libraries"/>. Their committed snapshots load
        /// first, so an <c>extends</c> onto an imported node resolves, and the loaded root records what
        /// was imported so the <c>--codegen</c> gate regenerates exactly what <c>gen</c> wrote. Null: none.
        /// </summary>
        public MetaObjects.Config.ImportScope? Imports { get; init; }
        /// <summary>The reference files among <see cref="MetadataFiles"/> (<c>{ "path": ..., "reference": true }</c> sources); the load records the nodes only they declare so the <c>--codegen</c> gate skips them as <c>gen</c> does.</summary>
        public IReadOnlySet<string>? ReferenceFiles { get; init; }
        /// <summary><c>csharp.providers</c>, instantiated; composed with the core providers on every load. Null: core only.</summary>
        public IReadOnlyList<IMetaDataTypeProvider>? Providers { get; init; }
        /// <summary>
        /// ADR-0058 — the project's physical-naming rules, read from the SAME
        /// <c>.metaobjects/config.json</c> as <see cref="Libraries"/> (<c>Program.cs</c>'s
        /// <c>ResolveMetadataDirOrExit</c>). Set on the loaded root by <see cref="LoadMetadata"/>
        /// so the <c>--codegen</c> gate's regen agrees with whatever rule <c>gen</c> used,
        /// without either command being passed a strategy value. Defaults to
        /// <see cref="MetaObjects.Meta.PhysicalNaming.Default"/> for a caller that builds
        /// <see cref="Options"/> directly and names no project.
        /// </summary>
        public MetaObjects.Meta.PhysicalNaming Naming { get; init; } = MetaObjects.Meta.PhysicalNaming.Default;
        /// <summary>
        /// ADR-0019 Amendment 2 — the project's wire-format setting, from the same file as
        /// <see cref="Naming"/> and set on the loaded root beside it. Defaults to native.
        /// </summary>
        public MetaObjects.Meta.WireFormat Wire { get; init; } = MetaObjects.Meta.WireFormat.Default;
        /// <summary>ADR-0066 — the business-rules settings, from the same file; defaults when none is read.</summary>
        public MetaObjects.Config.RulesSettings Rules { get; init; } = MetaObjects.Config.RulesSettings.Default;
        /// <summary>The project's <c>api</c> block, set on the loaded root beside <see cref="Wire"/>.</summary>
        public MetaObjects.Meta.ApiSettings Api { get; init; } = MetaObjects.Meta.ApiSettings.Default;

        /// <summary>ADR-0072 — whether the project sets <c>tenancy</c>.</summary>
        public bool TenancySet { get; init; }

        /// <summary>ADR-0074 — whether the project lists <c>appendOnly</c> objects.</summary>
        public bool AppendOnlySet { get; init; }
        /// <summary>Templates root for the <c>--templates</c> gate (<c>--templates &lt;root&gt;</c>).</summary>
        public string? TemplatesRoot { get; init; }
        /// <summary>The committed output dir for the <c>--codegen</c> gate (<c>--out &lt;dir&gt;</c>).</summary>
        public string? OutDir { get; init; }
        /// <summary><c>--namespace</c> for the codegen regen; null falls back to
        /// <see cref="ConfiguredNamespace"/>, as <c>gen</c> does.</summary>
        public string? Namespace { get; init; }
        /// <summary><c>csharp.namespace</c> from <c>.metaobjects/config.json</c>, or null.</summary>
        public string? ConfiguredNamespace { get; init; }
        /// <summary>Generator selection for the <c>--codegen</c> regen. There is no default suite: name the ones <c>gen</c> ran.</summary>
        public IReadOnlyList<string>? Generators { get; init; }
        /// <summary>Template root for render-helper/template generators in the codegen regen.</summary>
        public string? TemplateRoot { get; init; }

        /// <summary><c>--templates</c> requested.</summary>
        public bool Templates { get; init; }
        /// <summary><c>--codegen</c> requested.</summary>
        public bool Codegen { get; init; }
        /// <summary><c>--db</c> requested (rejected in C#).</summary>
        public bool Db { get; init; }

        /// <summary>
        /// Strict metadata load (ADR-0023 / #96). Default <c>true</c>: an undeclared or
        /// typo'd own <c>@attr</c> is <c>ERR_UNKNOWN_ATTR</c> and verify fails — matching
        /// Java's force-strict Maven goal and the strict TS/Python verify CLIs. <c>--lax</c>
        /// sets this <c>false</c> to restore the legacy open-attr load. Only <c>verify</c>
        /// defaults strict; <c>gen</c>/<c>docs</c>/<c>agent-docs</c> stay lax.
        /// </summary>
        public bool Strict { get; init; } = true;

        /// <summary>True when <c>--codegen</c> was requested but ran in an ejected
        /// project's owned runner instead (<see cref="CodegenHandoff"/>). It still counts
        /// as an explicit subverb: without it, <c>verify --codegen</c> in an ejected project
        /// fell through to the bare-verify templates default with no templates root.</summary>
        public bool CodegenHandedOff { get; init; }

        /// <summary>True when no explicit subverb flag was passed (bare verify).</summary>
        public bool NoExplicitSubverb => Bare || (!Templates && !Codegen && !Deps && !Db && !CodegenHandedOff);

        /// <summary>True when the user named no subverb. A bare verify runs the codegen gate too, in
        /// the owned runner or here, so <see cref="Codegen"/>/<see cref="CodegenHandedOff"/> may be
        /// set without the run having stopped being bare.</summary>
        public bool Bare { get; init; }

        /// <summary><c>--deps</c> was named: the dependency gate ran in Program.cs, so this is not a bare verify.</summary>
        public bool Deps { get; init; }
    }

    /// <summary>The aggregate outcome of a subverb dispatch (pure; no console I/O).</summary>
    public sealed record SubverbResult
    {
        /// <summary>Aggregate exit code: max across selected modes (non-zero on ANY drift).</summary>
        public int ExitCode { get; init; }
        /// <summary>True when the templates gate ran (selected, or the bare-verify default).</summary>
        public bool RanTemplates { get; init; }
        /// <summary>True when the codegen gate ran.</summary>
        public bool RanCodegen { get; init; }
        /// <summary>True when bare-verify defaulted to templates and the subverb note applies.</summary>
        public bool EmittedDefaultNote { get; init; }
        /// <summary>The templates-gate outcome (null when not run).</summary>
        public Outcome? Templates { get; init; }
        /// <summary>The codegen-gate outcome (null when not run).</summary>
        public Codegen.CodegenDrift.Result? Codegen { get; init; }
        /// <summary>Set when <c>--db</c> was requested (rejection message).</summary>
        public string? DbRejectionMessage { get; init; }
        /// <summary>
        /// True when a gate that ran in THIS process loaded the metadata, found that it did not load,
        /// and put that in its own outcome for the caller to print. False when no gate here reached
        /// a load at all: <c>--codegen</c> handed off to an owned <c>codegen/</c> project, or stopped
        /// for want of <c>--out</c>, or only <c>--db</c> was asked for. The requirement gate reads
        /// this to report a failed load once, and never zero times.
        /// </summary>
        public bool LoadFailureReported { get; init; }
        /// <summary>Non-failing advisories (never part of <see cref="ExitCode"/>); printed to stderr.</summary>
        public IReadOnlyList<string> Advisories { get; init; } = [];
    }

    /// <summary>
    /// Dispatch the requested verify subverbs and aggregate the exit code (ADR-0021 D2).
    /// Each selected mode runs; the overall exit is the MAX (non-zero on any drift).
    /// A bare <c>verify</c> (no explicit flag) runs the default gate set, <c>--templates</c> plus
    /// <c>--codegen</c> when the caller could configure it, and flags <see cref="SubverbResult.EmittedDefaultNote"/> so the caller prints the
    /// subverb note. <c>--db</c> is rejected with exit 2 (schema verify = the migrate engine).
    /// Pure logic — no console I/O — so it is testable.
    /// </summary>
    public static SubverbResult RunSubverbs(Options opts)
    {
        // Bare verify runs the templates gate (the codegen gate joins it in Program.cs when it can run) + a one-line subverb note.
        var defaulted = opts.NoExplicitSubverb;
        var runTemplates = opts.Templates || defaulted;
        var runCodegen = opts.Codegen;

        int exit = 0;

        // Whether a gate below loaded the metadata, found it did not load, and reported that.
        var loadFailureReported = false;

        Outcome? templatesOutcome = null;
        if (runTemplates)
        {
            templatesOutcome = Run(LoadMetadata(opts), opts.TemplatesRoot ?? "");
            if (!templatesOutcome.Ok) exit = Math.Max(exit, 1);
            if (templatesOutcome.LoadErrors.Count > 0) loadFailureReported = true;
        }

        var advisories = new List<string>();
        Codegen.CodegenDrift.Result? codegenResult = null;
        if (runCodegen)
        {
            codegenResult = RunCodegenDrift(opts, advisories, out var codegenLoadFailed);
            if (codegenLoadFailed) loadFailureReported = true;
            // usage error (nothing to diff against) → exit 2; metadata that does not load →
            // exit 1, the code every port's gen/verify/fmt uses for it; drift → 1; clean → 0.
            int codegenExit = codegenResult.Error is null
                ? (codegenResult.Clean ? 0 : 1)
                : (codegenLoadFailed ? 1 : 2);
            exit = Math.Max(exit, codegenExit);
        }

        string? dbMsg = null;
        if (opts.Db)
        {
            dbMsg = DB_NOT_SUPPORTED;
            exit = Math.Max(exit, 2);
        }

        return new SubverbResult
        {
            ExitCode = exit,
            RanTemplates = runTemplates,
            RanCodegen = runCodegen,
            EmittedDefaultNote = defaulted,
            Templates = templatesOutcome,
            Codegen = codegenResult,
            DbRejectionMessage = dbMsg,
            LoadFailureReported = loadFailureReported,
            Advisories = advisories,
        };
    }

    /// <summary>
    /// Loads <paramref name="opts"/>'s metadata once, the same way for both subverb
    /// gates: via the pre-resolved <see cref="Options.MetadataFiles"/> (config-ladder
    /// path — <c>MetaDataLoader.FromUris</c>, no re-walk, <c>_pending</c> already
    /// excluded) when present, else <c>FromDirectory(opts.MetadataDir)</c> (an
    /// explicit CLI argument — the legacy, unfiltered directory load).
    /// </summary>
    private static LoadResult LoadMetadata(Options opts)
    {
        // The same load `gen` runs (ResolvedMetadata.Load): libraries, then the dependency snapshots, then the
        // project's own files; ADR-0058 naming and the wire format set on the root; the imports recorded on it.
        return new MetaObjects.Config.ResolvedMetadata(
            opts.MetadataDir, opts.MetadataFiles, opts.Libraries, opts.Naming, opts.Wire, null, opts.Imports, null, opts.Providers) { Api = opts.Api, TenancySet = opts.TenancySet, AppendOnlySet = opts.AppendOnlySet, ReferenceFiles = opts.ReferenceFiles }
            .Load(opts.Strict);
    }

    // ------------------------------------------------------------------------
    // The requirement gate (ADR-0057) — runs on EVERY verify, with no subverb.
    // ------------------------------------------------------------------------

    /// <summary>Raises <c>WARN_REQUIREMENT_NOTHING_IMPLEMENTS</c> to an error, beside <c>--require-implementers</c>.</summary>
    public const string REQUIRE_IMPLEMENTERS_ENV = "META_REQUIRE_IMPLEMENTERS";

    /// <summary>Raises <c>WARN_REQUIREMENT_LIVE_NOT_VERIFIED</c> to an error, beside <c>--require-verified</c>.</summary>
    public const string REQUIRE_VERIFIED_ENV = "META_REQUIRE_VERIFIED";

    /// <summary>The command prefix the gate's summary, recorded-gaps and error-count lines carry.</summary>
    private const string RequirementPrefix = "dotnet meta verify — requirements: ";

    /// <summary>
    /// The requirement (capability) gate: reads the <c>requirement.*</c> nodes of the loaded model and
    /// reports what the loader cannot. <c>requirement.*</c> is metadata, so a model declaring none is
    /// not in drift: the exit code is unchanged and no line is printed but the absent-ledger advisory.
    ///
    /// <para>Prints the summary line on every run that has a requirement, clean or not (a gate that
    /// says nothing when it passes cannot be told apart from one that checked nothing), then every
    /// finding, uncapped, to <paramref name="output"/>. Returns 1 when any finding is an error.</para>
    ///
    /// <para>Returns 1 when the metadata did not load: an unloadable model is not a model with no
    /// requirement. The load errors are printed here unless <paramref name="loadFailureReported"/>
    /// says a gate that ran in this process already put them in front of the user
    /// (<see cref="SubverbResult.LoadFailureReported"/>). No gate did when <c>--codegen</c> was handed
    /// off to an owned <c>codegen/</c> project, stopped for want of <c>--out</c>, or only <c>--db</c>
    /// was asked for: then this load is the only one in the process, and what it finds is the only
    /// report there will be. Any other exception surfaces, so a gate that broke cannot read as a gate
    /// that passed.</para>
    /// </summary>
    public static int RunRequirementGate(
        Options opts,
        bool requireImplementers,
        TextWriter output,
        bool loadFailureReported,
        IReadOnlyList<string>? requirementResults = null,
        bool requireVerified = false)
    {
        var load = LoadMetadata(opts);
        if (load.Errors.Count > 0)
        {
            if (!loadFailureReported)
            {
                foreach (var e in load.Errors) output.WriteLine($"  load error: {e.CodeName}: {e.Message}");
                if (opts.Strict && load.Errors.Any(e => e.Code == ErrorCode.ERR_UNKNOWN_ATTR))
                    output.WriteLine($"  hint: {UNKNOWN_ATTR_HINT}");
                output.WriteLine("dotnet meta verify: FAILED (metadata did not load cleanly)");
            }
            return 1;
        }

        IReadOnlyDictionary<string, TestOutcome>? testResults = null;
        if (requirementResults is { Count: > 0 })
        {
            try
            {
                testResults = RequirementResults.ReadJUnitResults(requirementResults);
            }
            catch (RequirementResultsException ex)
            {
                output.WriteLine(RequirementPrefix + ex.Message);
                return 1;
            }
        }

        var effectiveRequireVerified =
            requireVerified
            || Environment.GetEnvironmentVariable(REQUIRE_VERIFIED_ENV) == "1"
            || opts.Rules.RequirementsVerified == "required";

        var scan = RequirementCheck.Scan(
            load.Root,
            requireImplementers: requireImplementers || Environment.GetEnvironmentVariable(REQUIRE_IMPLEMENTERS_ENV) == "1",
            requirementsMissing: opts.Rules.RequirementsMissing,
            testResults: testResults,
            requireVerified: effectiveRequireVerified);
        var summary = RequirementCheck.Summarise(load.Root, scan);
        if (summary is null)
        {
            // No requirement: no summary line, but the absent-ledger advisory may still apply.
            foreach (var d in RequirementCheck.Check(load.Root, scan)) output.WriteLine(FormatRequirementDiagnostic(d));
            return 0;
        }

        var files = opts.MetadataFiles?.Count ?? new DirectorySource(opts.MetadataDir).Expand().Count();
        output.WriteLine(RequirementPrefix + SummaryText(summary, files));
        if (summary.Undecided > 0)
        {
            output.WriteLine(RequirementPrefix + string.Create(CultureInfo.InvariantCulture,
                $"{summary.Undecided} recorded gap(s) with no @disposition. These are known problems nobody has ") +
                "ruled on — set 'accepted' or 'deferred' to close the question.");
        }

        var diagnostics = RequirementCheck.Check(load.Root, scan);
        var errors = diagnostics.Where(d => d.Severity == RequirementCheck.SeverityError).ToList();
        var warnings = diagnostics.Where(d => d.Severity != RequirementCheck.SeverityError).ToList();
        foreach (var d in errors) output.WriteLine(FormatRequirementDiagnostic(d));
        foreach (var d in warnings) output.WriteLine(FormatRequirementDiagnostic(d));
        if (errors.Count == 0) return 0;

        output.WriteLine(RequirementPrefix + string.Create(CultureInfo.InvariantCulture, $"{errors.Count} error(s)."));
        return 1;
    }

    // ------------------------------------------------------------------------
    // The business-rules gate (ADR-0066) — runs on EVERY verify, with no subverb.
    // ------------------------------------------------------------------------

    /// <summary>The command prefix the rules gate's summary and error-count lines carry.</summary>
    private const string RulesPrefix = "dotnet meta verify — rules: ";

    /// <summary>
    /// The business-rules gate: reads the declared operations and lifecycles of the loaded model and
    /// reports what loads clean but is almost certainly not what the author meant. A model declaring no
    /// operation and no transition is silent: no line is printed and the exit code is unchanged.
    /// Returns 1 when any finding is an error, or when the metadata does not load (that failure is
    /// reported by the requirement gate, which loads first, so it is not printed twice).
    /// </summary>
    public static int RunRulesGate(Options opts, TextWriter output)
    {
        var load = LoadMetadata(opts);
        if (load.Errors.Count > 0) return 0; // reported once, by the requirement gate (which returns 1)
        var result = RulesCheck.Check(load.Root, opts.Rules);
        if (result.Summary is not { } summary) return 0;

        output.WriteLine(RulesPrefix + string.Create(CultureInfo.InvariantCulture,
            $"{summary.Operations} operation(s), {summary.Lifecycles} lifecycle(s) with {summary.Transitions} transition(s)."));
        var errors = result.Diagnostics.Where(d => d.Severity == RulesCheck.SeverityError).ToList();
        var warns = result.Diagnostics.Where(d => d.Severity != RulesCheck.SeverityError).ToList();
        foreach (var d in errors) output.WriteLine(FormatRulesDiagnostic(d));
        foreach (var d in warns) output.WriteLine(FormatRulesDiagnostic(d));
        if (errors.Count == 0) return 0;

        output.WriteLine(RulesPrefix + string.Create(CultureInfo.InvariantCulture, $"{errors.Count} error(s)."));
        return 1;
    }

    // ------------------------------------------------------------------------
    // The model-rules gate (round 2 call 16(a)) — runs on EVERY verify, with no subverb.
    // ------------------------------------------------------------------------

    /// <summary>The command prefix the model-rules gate's summary and error-count lines carry.</summary>
    private const string ModelRulesPrefix = "dotnet meta verify — model rules: ";

    /// <summary>
    /// The model-rules gate: runs each whole-model rule a provider registered once over the loaded model
    /// (<see cref="ModelRulesCheck"/>; the bundled systems provider registers three, ADR-0070 Amendment 5).
    /// Prints the summary line whenever a rule is registered, then errors and advice. A load with no
    /// registered rule prints nothing. Returns 1 when any finding is an error, or when the metadata does
    /// not load (that failure is reported by the requirement gate, which loads first, so it is not
    /// printed twice). This port reads no deploy settings (ADR-0070), so a rule sees none.
    /// </summary>
    public static int RunModelRulesGate(Options opts, TextWriter output)
    {
        var load = LoadMetadata(opts);
        if (load.Errors.Count > 0) return 0; // reported once, by the requirement gate (which returns 1)
        var result = ModelRulesCheck.Check(load.Root);
        if (result.Summary is not { } summary) return 0;

        output.WriteLine(ModelRulesPrefix + string.Create(CultureInfo.InvariantCulture,
            $"{summary.Rules} rule(s) from {summary.Providers} provider(s)."));
        var errors = result.Diagnostics.Where(d => d.Severity == ModelRuleSeverity.Error).ToList();
        var warns = result.Diagnostics.Where(d => d.Severity != ModelRuleSeverity.Error).ToList();
        foreach (var d in errors) output.WriteLine(FormatRulesDiagnostic(d));
        foreach (var d in warns) output.WriteLine(FormatRulesDiagnostic(d));
        if (errors.Count == 0) return 0;

        output.WriteLine(ModelRulesPrefix + string.Create(CultureInfo.InvariantCulture, $"{errors.Count} error(s)."));
        return 1;
    }

    /// <summary>A diagnostic line, with no command prefix: <c>  &lt;code&gt; [&lt;path&gt;]: &lt;message&gt;</c>.</summary>
    private static string FormatRulesDiagnostic(RequirementDiagnostic d) =>
        $"  {d.Code}{(d.Path is null ? "" : $" [{d.Path}]")}: {d.Message}";

    /// <summary>The summary line, minus its command prefix. Statuses in the closed enum's order, zero counts omitted.</summary>
    private static string SummaryText(RequirementSummary summary, int files)
    {
        var parts = new List<string>();
        foreach (var s in REQUIREMENT_STATUSES)
        {
            var n = summary.ByStatus.GetValueOrDefault(s);
            if (n <= 0) continue;
            if (s != REQUIREMENT_STATUS_LIVE)
            {
                parts.Add(string.Create(CultureInfo.InvariantCulture, $"{n} {s}"));
                continue;
            }
            var details = new List<string>
            {
                string.Create(CultureInfo.InvariantCulture, $"{summary.LiveLinked} linked"),
            };
            if (summary.VerificationMeasured)
            {
                details.Add(string.Create(CultureInfo.InvariantCulture, $"{summary.LiveVerified ?? 0} verified"));
                var notVerified = summary.LiveNotVerified ?? 0;
                if (notVerified > 0)
                {
                    var breakdown = new List<string>();
                    if (summary.UntouchedStubs > 0)
                    {
                        var noun = summary.UntouchedStubs == 1 ? "stub" : "stubs";
                        breakdown.Add(string.Create(CultureInfo.InvariantCulture, $"{summary.UntouchedStubs} untouched {noun}"));
                    }
                    if ((summary.LiveFailed ?? 0) > 0)
                        breakdown.Add(string.Create(CultureInfo.InvariantCulture, $"{summary.LiveFailed} failed"));
                    if ((summary.LiveSkipped ?? 0) > 0)
                        breakdown.Add(string.Create(CultureInfo.InvariantCulture, $"{summary.LiveSkipped} skipped"));
                    if ((summary.LiveMissing ?? 0) > 0)
                        breakdown.Add(string.Create(CultureInfo.InvariantCulture, $"{summary.LiveMissing} not in results"));
                    details.Add(string.Create(CultureInfo.InvariantCulture, $"{notVerified} not verified ({string.Join(", ", breakdown)})"));
                }
            }
            else if (summary.UntouchedStubs > 0)
            {
                var noun = summary.UntouchedStubs == 1 ? "stub" : "stubs";
                details.Add(string.Create(CultureInfo.InvariantCulture, $"verified: not measured ({summary.UntouchedStubs} untouched {noun})"));
            }
            else
            {
                details.Add("verified: not measured");
            }
            parts.Add(string.Create(CultureInfo.InvariantCulture, $"{n} live: {string.Join(", ", details)}"));
        }
        var statuses = string.Join(", ", parts);
        var coverage = summary.EntitiesTotal is null
            // The absence of the ratio is the statement that the project authored no requirement of its own.
            ? "coverage: not measured (no project-authored requirements)."
            // The file count is the denominator's provenance: the total is only ever taken over what loaded.
            : string.Create(CultureInfo.InvariantCulture, $"{summary.EntitiesClaimed}/{summary.EntitiesTotal} entities claimed, counted over {files} metadata file(s).");
        return string.Create(CultureInfo.InvariantCulture,
                   $"{summary.Total} entries ({summary.Functional} functional, {summary.Architectural} architectural) — ") +
               $"{statuses}; {coverage}";
    }

    /// <summary>A diagnostic line, with no command prefix: <c>  &lt;code&gt; [&lt;path&gt;]: &lt;message&gt;</c>.</summary>
    private static string FormatRequirementDiagnostic(RequirementDiagnostic d) =>
        $"  {d.Code}{(d.Path is null ? "" : $" [{d.Path}]")}: {d.Message}";

    /// <summary>
    /// Run the codegen-drift gate: load metadata, resolve the generator suite (default
    /// or the <c>--generators</c> selection), and diff a fresh regen against the
    /// committed <c>--out</c> dir. Loader / unknown-generator problems surface as a
    /// drift <see cref="Codegen.CodegenDrift.Result.Error"/>, never a throw;
    /// <paramref name="loadFailed"/> says the metadata itself did not load (exit 1, not
    /// the usage exit 2 a missing <c>--out</c> or an unknown generator gets).
    /// </summary>
    private static Codegen.CodegenDrift.Result RunCodegenDrift(Options opts, List<string> advisories, out bool loadFailed)
    {
        loadFailed = false;
        if (opts.OutDir is null)
            return new Codegen.CodegenDrift.Result
            {
                Clean = false,
                Error = "verify --codegen: no --out <dir> given — cannot locate the committed " +
                        "generated output to diff against.",
            };

        var load = LoadMetadata(opts);
        loadFailed = load.Errors.Count > 0;
        if (loadFailed)
            return new Codegen.CodegenDrift.Result
            {
                Clean = false,
                Error = "verify --codegen: metadata did not load cleanly (" +
                        string.Join("; ", load.Errors.Select(e => e.CodeName + ": " + e.Message)) + ").",
            };

        var names = opts.Generators ?? [];
        IReadOnlyList<IGenerator> generators;
        try
        {
            // The same default `gen` applies when no --template-root is named: prompts/
            // when it exists, else templates/. Resolved ONCE and shared by both halves
            // below, because `gen` and this regen have to agree about where template
            // bodies are — disagree, and render-helper regenerates against a different
            // directory and verify convicts the committed helpers of being stale, with a
            // remedy that loops.
            var templateRoot = opts.TemplateRoot ?? GenCommand.DefaultTemplateRoot();
            var resolved = GeneratorRegistry
                .Resolve(names, new GeneratorBuildContext(templateRoot))
                .ToList();
            // The declarative template generators, resolved by the SAME rule `gen` uses.
            // Without this, verify regenerated only the built-in suite and then convicted
            // every spec-emitted file as "committed but a fresh regen would not emit it" —
            // on a tree `gen` had just produced, with a remedy that loops. `verify` takes
            // no --template-spec flag, so discovery is the whole mechanism here.
            resolved.AddRange(GenCommand.TemplateSpecGenerators(
                GenCommand.ProjectRootFor(opts.MetadataDir), null, templateRoot));
            generators = resolved;
        }
        catch (Exception ex) when (ex is ArgumentException or IOException
                                      or UnauthorizedAccessException or JsonException)
        {
            return new Codegen.CodegenDrift.Result { Clean = false, Error = $"verify --codegen: {ex.Message}" };
        }

        // `verify --codegen` re-runs the SELECTION and compares. With no default suite and
        // nothing selected there is nothing to compare against, so it says so rather than
        // convicting every committed file as missing. A discovered template-spec.json IS a
        // selection: this check used to run before discovery, so a project generating only
        // from a spec passed verify without anything being checked.
        if (generators.Count == 0)
            return new Codegen.CodegenDrift.Result
            {
                Clean = true,
                Lines =
                [
                    "verify --codegen: no generators selected, so there is no generated " +
                    "output to check. Pass --generators <a,b,c> (dotnet meta gen --list " +
                    "is the catalog).",
                ],
            };

        // C1 — same presence gate `gen` computes (GeneratorRegistry.IncludesNames over
        // the SAME resolved `names` list above), or a regen under a `--generators`
        // selection that excludes `names` would reference `<Entity>Names.*` while `gen`
        // itself emits the literal for that identical selection — spurious drift in one
        // direction, a false-clean pass in the other.
        var neutralConfig = MetaObjects.Config.NeutralConfig.Read(GenCommand.ProjectRootFor(opts.MetadataDir), validateNaming: false);
        var config = new GenConfig
        {
            OutDir = opts.OutDir, Namespace = opts.Namespace ?? opts.ConfiguredNamespace,
            IncludeNames = GeneratorRegistry.IncludesNames(names),
            // ADR-0058 — one project setting, read from the loaded root: `gen` produced
            // --out reading the SAME root's naming.columns, so this regen agrees with it
            // by construction rather than needing a flag told to match.
            ColumnNamingStrategy = load.Root.PhysicalNaming.Columns,
            // The manifest gen keeps: an extra file is classified by what gen recorded writing.
            GenStateDir = Path.Combine(GenCommand.ProjectRootFor(opts.MetadataDir), ".metaobjects", ".gen-state"),
            ProjectRoot = GenCommand.ProjectRootFor(opts.MetadataDir),
            // The dialect gen read: without it a Postgres project's identity start and its design-time
            // services read as drift.
            Dialect = neutralConfig?.MigrateDialect,
            SkipRedundantChecks = neutralConfig?.MigrateSkipRedundantChecks ?? false,
            // The foreign-key indexes gen declared, so the regen indexes what gen indexed.
            ForeignKeyIndexes = neutralConfig?.MigrateForeignKeyIndexes ?? false,
            SchemaConventions = neutralConfig?.MigrateConventions,
        }.WithCSharpLayout(neutralConfig);
        // The committed output imports the helper runtime package its project may not reference (1.3.0).
        advisories.AddRange(HelperRuntimeReference.ForRun(config, generators, config.ProjectRoot)
            .Select(w => $"warning: {w}"));
        // Object-typed fields the entity generator leaves off a view-mapped class: said once, here.
        advisories.AddRange(Codegen.Generators.EntityGenerator.UnemittedObjectFields(load.Root, generators.Select(g => g.Unwrap()))
            .Select(w => $"warning: {w}"));
        // Advisory (ADR-0066 Amendment 1): routes or service-routes wired with no api.guard setting.
        if (Codegen.CodegenCli.UnguardedRoutesWarning(load.Root, generators) is { } guardWarning)
            advisories.Add($"warning: {guardWarning}");
        return Codegen.CodegenDrift.Compute(config, load.Root, generators);
    }

    /// <summary>Coerce a string-array attr (array, or a single string) into a string list.</summary>
    private static IReadOnlyList<string> AsStringList(object? attr) => attr switch
    {
        IReadOnlyList<string> ss => ss.ToList(),
        IReadOnlyList<object?> os => os.OfType<string>().ToList(),
        string s => [s],
        _ => [],
    };

    /// <summary>Append a non-blank string attr value to a ref list.</summary>
    private static void AddIfPresent(List<string> refs, object? attr)
    {
        if (attr is string s && s.Length > 0) refs.Add(s);
    }

    public static Outcome Run(
        string metadataDir, string templatesRoot, bool strict = true, IReadOnlyList<IMetaDataTypeProvider>? providers = null)
        => Run(MetaDataLoader.FromDirectory(
            metadataDir, Provider.ComposeRegistry(MetaObjects.Config.ProviderLoader.Compose(providers)), strict: strict), templatesRoot);

    /// <summary>
    /// Same as the <c>metadataDir</c> overload above, but starting from an
    /// ALREADY-LOADED <paramref name="load"/> — see <see cref="LoadMetadata"/> /
    /// <see cref="GenCommand"/>'s identical overload for why.
    /// </summary>
    public static Outcome Run(LoadResult load, string templatesRoot)
    {
        var loadErrors = load.Errors.Select(e => e.CodeName).ToList();

        var provider = new FilesystemProvider(templatesRoot);
        var errors = new List<Drift>();
        var warnings = new List<Drift>();
        var unresolved = new List<string>();

        foreach (var tmpl in load.Root.OwnChildren().Where(c => c.Type == TYPE_TEMPLATE))
        {
            // The reply (`@responseRef`): its field tree, and an xml prompt's tag contract against it.
            // Independent of the payload check below, so it runs first.
            foreach (var f in ResponseVerify.Findings(tmpl))
            {
                var finding = new Drift(tmpl.Name, KIND_PROMPT, f.Code, f.Path);
                if (f.IsError) errors.Add(finding); else warnings.Add(finding);
            }

            // ADR-0039: @payloadRef may be inherited via an abstract template (templates
            // CAN extend) → resolving Attr, not OwnAttr. Missing is a load error already.
            if (tmpl.Attr(TEMPLATE_ATTR_PAYLOAD_REF) is not string payloadRef)
                continue;

            var isOutput = tmpl.SubType == TEMPLATE_SUBTYPE_OUTPUT;
            var kind = isOutput ? KIND_OUTPUT : KIND_PROMPT;

            // Both subtypes: @payloadRef must resolve to a loaded object.value (=>
            // non-empty derived field tree). Catches a renamed VO before codegen.
            // ADR-0042/#228: a bare @payloadRef resolves in the template's OWN package FIRST —
            // never whichever same-short-named object.value another package happens to declare
            // (the loader validates @payloadRef package-locally too; verify must agree).
            var payloadShape = global::MetaObjects.NamingRefs.RefTarget(tmpl, TEMPLATE_ATTR_PAYLOAD_REF);
            var fields = payloadShape is null ? [] : PayloadFieldTree.Build(payloadShape);
            if (fields.Count == 0)
            {
                errors.Add(new Drift(tmpl.Name, kind, ERR_PAYLOAD_REF_UNRESOLVED, payloadRef));
                continue;
            }

            // Collect every renderable body ref, mirroring the gen-time render-helper
            // gate so verify and gen agree (#193):
            //   template.prompt                    → @textRef (WITH required slots/tags).
            //   template.output document (default) → @textRef.
            //   template.output @kind=email        → @subjectRef + @htmlBodyRef + optional @textBodyRef.
            var refs = new List<string>();
            IReadOnlyList<string> requiredSlots = [];
            IReadOnlyList<string> requiredTags = [];
            if (isOutput)
            {
                var outKind = ((tmpl.Attr(TEMPLATE_ATTR_KIND) as string) ?? TEMPLATE_KIND_DEFAULT).ToLowerInvariant();
                if (outKind == TEMPLATE_KIND_EMAIL)
                {
                    AddIfPresent(refs, tmpl.Attr(TEMPLATE_ATTR_SUBJECT_REF));
                    AddIfPresent(refs, tmpl.Attr(TEMPLATE_ATTR_HTML_BODY_REF));
                    AddIfPresent(refs, tmpl.Attr(TEMPLATE_ATTR_TEXT_BODY_REF));
                }
                else
                {
                    AddIfPresent(refs, tmpl.Attr(TEMPLATE_ATTR_TEXT_REF));
                }
            }
            else
            {
                AddIfPresent(refs, tmpl.Attr(TEMPLATE_ATTR_TEXT_REF));
                // Slot/tag requirements are a template.prompt concept; the email/document
                // gate does NOT apply them per part (they would false-flag a slot as
                // unused in each part). So only the prompt path carries them.
                requiredSlots = AsStringList(tmpl.Attr(TEMPLATE_ATTR_REQUIRED_SLOTS));
                requiredTags = AsStringList(tmpl.Attr(TEMPLATE_ATTR_REQUIRED_TAGS));
            }

            // No renderable body ref present — a loader-schema concern, not verify's
            // (a well-formed output always carries one; document→@textRef, email→subject+html).
            if (refs.Count == 0) continue;

            var verifyOptions = new VerifyOptions
            {
                Provider = provider,
                RequiredSlots = requiredSlots,
                RequiredTags = requiredTags,
            };
            foreach (var reference in refs)
            {
                string? text;
                try
                {
                    text = provider.Resolve(reference);
                }
                catch (RenderException e) when (TemplateEngines.IsEngineRefusal(e))
                {
                    // ADR-0061: a Jinja-only body is refused by name (this port renders Mustache only).
                    errors.Add(new Drift(tmpl.Name, kind, TemplateEngines.ErrTemplateEngineUnsupported, reference));
                    continue;
                }
                if (text is null)
                {
                    unresolved.Add($"template \"{tmpl.Name}\": ref \"{reference}\" did not resolve under {templatesRoot}");
                    continue;
                }
                foreach (var e in Verify.Check(text, fields, verifyOptions))
                {
                    var drift = new Drift(tmpl.Name, kind, e.Code, e.Path);
                    if (e.Code == Verify.ERR_REQUIRED_SLOT_UNUSED) warnings.Add(drift);
                    else errors.Add(drift);
                }
            }
        }

        return new Outcome(loadErrors, errors, warnings, unresolved);
    }
}

// Model rules — whole-model checks a provider registers (round 2 call 16(a)).
//
// A per-node validator (`TypeDefinition` validation) sees one node and can only fail the load.
// Some checks need the whole model at once (an API nothing carries, an extract chain whose shapes
// disagree) and some findings are advice, not errors. A model rule is that check: a provider
// registers it beside its vocabulary, `dotnet meta verify` runs it once over the loaded model and
// reports each finding at its severity. The loader never runs it, so a rule can never make a
// model fail to load.
//
// The registry keeps each rule with the provider whose turn registered it, the loader copies the
// list onto the root, and the runner (ModelRulesCheck below) reads it from there. The shared case
// format is fixtures/model-rules-conformance/.
//
// TypeScript is the reference: server/typescript/packages/metadata/src/model-rules.ts and
// server/typescript/packages/cli/src/lib/model-rules-check.ts. The codes, the summary and the
// hook's own diagnostic message are the same text.

using MetaObjects.Core.Requirement;
using MetaObjects.Core.Transition;
using MetaObjects.Meta;

namespace MetaObjects;

/// <summary>The two severities a model-rule finding may have. <c>error</c> fails <c>verify</c>; <c>warn</c> is advice and never does.</summary>
public static class ModelRuleSeverity
{
    public const string Error = "error";
    public const string Warn = "warn";

    /// <summary>The two severities, for a runner that checks a finding's severity.</summary>
    public static readonly IReadOnlyList<string> All = [Error, Warn];
}

/// <summary>
/// One finding of a model rule. <paramref name="Code"/> is <c>ERR_&lt;NAME&gt;</c> or <c>WARN_&lt;NAME&gt;</c>, upper
/// case; a <c>WARN_</c> code may be reported at <c>error</c>. <paramref name="Node"/> is the node the finding is
/// about (the runner prints its package-qualified address); <paramref name="Path"/> is the address when the
/// finding is about something that is not a node (a settings key). At most one of the two.
/// </summary>
public sealed record ModelRuleFinding(string Severity, string Code, string Message, MetaData? Node = null, string? Path = null);

/// <summary>
/// What a rule may read beside the model. TypeScript passes the project's deploy settings
/// (<c>.metaobjects/settings.json</c>, ADR-0070), which only TypeScript reads; this port passes none, so a
/// rule here never sees settings.
/// </summary>
public sealed record ModelRuleContext
{
    /// <summary>The project's settings. Always null in this port (ADR-0070: settings are read by TypeScript only).</summary>
    public object? Settings { get; init; }

    /// <summary>The context with nothing beside the model.</summary>
    public static readonly ModelRuleContext Empty = new();
}

/// <summary>A whole-model check. <see cref="Check"/> runs once per <c>verify</c>, over the loaded model.</summary>
public interface IModelRule
{
    /// <summary>Names the rule in the runner's own diagnostics (a rule that throws). Unique within its provider.</summary>
    string Id { get; }

    string? Description => null;

    IEnumerable<ModelRuleFinding> Check(MetaRoot root, ModelRuleContext context);
}

/// <summary>A rule as the registry keeps it: with the provider whose turn registered it (null outside any provider's turn).</summary>
public sealed record RegisteredModelRule(IModelRule Rule, string? ProviderId);

/// <summary>What <c>verify</c> prints on every run that has a rule to run.</summary>
/// <param name="Rules">Rules run.</param>
/// <param name="Providers">Providers that registered them; a rule registered outside a provider counts as none.</param>
public sealed record ModelRulesSummary(int Rules, int Providers);

/// <summary>The model-rules gate's result. <see cref="Summary"/> is null when no rule is registered.</summary>
public sealed record ModelRulesCheckResult(IReadOnlyList<RequirementDiagnostic> Diagnostics, ModelRulesSummary? Summary);

/// <summary>
/// The model-rules gate: runs each registered rule once over the loaded model, in registration order, and
/// reports its findings at the two severities every other gate uses. Its one diagnostic of its own:
/// <c>ERR_MODEL_RULE_FAILED</c>, when a rule throws or returns a finding whose severity is not <c>error</c> or
/// <c>warn</c>; that rule's other findings are dropped and the other rules still run.
/// </summary>
public static class ModelRulesCheck
{
    public const string ERR_MODEL_RULE_FAILED = "ERR_MODEL_RULE_FAILED";

    /// <summary>How a registered rule is named in a diagnostic about the rule itself.</summary>
    private static string RuleName(RegisteredModelRule r) =>
        r.ProviderId is null ? $"\"{r.Rule.Id}\"" : $"\"{r.Rule.Id}\" of provider \"{r.ProviderId}\"";

    /// <summary>A string as <c>JSON.stringify</c> writes it; <c>undefined</c> for null, as TypeScript prints an absent severity.</summary>
    private static string JsonOf(string? s) => s is null ? "undefined" : System.Text.Json.JsonSerializer.Serialize(s);

    private static RequirementDiagnostic ToDiagnostic(ModelRuleFinding f)
    {
        var path = f.Node is not null ? RulesCheck.Address(f.Node) : f.Path;
        return new RequirementDiagnostic(f.Severity, f.Code, string.IsNullOrEmpty(path) ? null : path, f.Message);
    }

    /// <summary>Run every model rule registered on <paramref name="root"/> once, in registration order.</summary>
    public static ModelRulesCheckResult Check(MetaRoot root, ModelRuleContext? context = null) =>
        Check(root, root.ModelRules, context);

    /// <summary>Run <paramref name="registered"/> once over <paramref name="root"/>, in order.</summary>
    public static ModelRulesCheckResult Check(MetaRoot root, IReadOnlyList<RegisteredModelRule> registered, ModelRuleContext? context = null)
    {
        if (registered.Count == 0) return new ModelRulesCheckResult([], null);
        var ctx = context ?? ModelRuleContext.Empty;
        var diagnostics = new List<RequirementDiagnostic>();
        foreach (var r in registered)
        {
            var findings = new List<RequirementDiagnostic>();
            string? why = null;
            try
            {
                foreach (var f in r.Rule.Check(root, ctx))
                {
                    if (f is null || !ModelRuleSeverity.All.Contains(f.Severity))
                    {
                        why = $"returned a finding with severity {JsonOf(f?.Severity)}; a finding's severity is \"error\" or \"warn\"";
                        break;
                    }
                    findings.Add(ToDiagnostic(f));
                }
            }
            catch (Exception ex)
            {
                why = $"threw: {ex.Message}";
            }
            if (why is not null)
            {
                diagnostics.Add(new RequirementDiagnostic(
                    ModelRuleSeverity.Error,
                    ERR_MODEL_RULE_FAILED,
                    null,
                    $"model rule {RuleName(r)} {why}. Its findings are not reported; fix the rule or leave its provider out."));
                continue;
            }
            diagnostics.AddRange(findings);
        }
        var providers = registered.Where(r => r.ProviderId is not null).Select(r => r.ProviderId!).Distinct(StringComparer.Ordinal).Count();
        return new ModelRulesCheckResult(diagnostics, new ModelRulesSummary(registered.Count, providers));
    }
}

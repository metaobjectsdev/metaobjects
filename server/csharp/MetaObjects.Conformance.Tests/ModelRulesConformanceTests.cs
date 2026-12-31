using System.Text.Json;
using System.Text.RegularExpressions;
using MetaObjects.Loader;
using MetaObjects.Meta;
using Xunit;

namespace MetaObjects.Conformance.Tests;

/// <summary>
/// Cross-port model-rules hook corpus (round 2 call 16(a)): <c>fixtures/model-rules-conformance/</c>. The
/// corpus pins the hook, not any rule: each case names probe rules from the README's catalogue, which this
/// runner implements, registers them under the providers the case names, loads the input strict and
/// compares what the hook reports. Mirrors the TypeScript reference (<c>model-rules-conformance.test.ts</c>);
/// a mismatch here is a bug in THIS port's hook, never in the fixture.
/// </summary>
public class ModelRulesConformanceTests
{
    private static readonly string CorpusDir = ResolveCorpusDir();

    private static string ResolveCorpusDir()
    {
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        while (dir is not null)
        {
            var candidate = Path.Combine(dir.FullName, "fixtures", "model-rules-conformance");
            if (Directory.Exists(candidate)) return candidate;
            dir = dir.Parent;
        }
        throw new DirectoryNotFoundException(
            "Could not locate fixtures/model-rules-conformance/ by walking up from " + AppContext.BaseDirectory);
    }

    private static List<string> Cases() =>
        Directory.GetDirectories(CorpusDir).Select(d => Path.GetFileName(d)!).OrderBy(n => n, StringComparer.Ordinal).ToList();

    public static IEnumerable<object[]> Fixtures() => Cases().Select(n => new object[] { n });

    private static List<string> DocumentedCases()
    {
        var readme = File.ReadAllText(Path.Combine(CorpusDir, "README.md"));
        var section = Regex.Split(readme, "^## ", RegexOptions.Multiline).FirstOrDefault(s => s.StartsWith("Cases\n", StringComparison.Ordinal));
        Assert.NotNull(section);
        return Regex.Matches(section!, @"^\| `([^`]+)` \|", RegexOptions.Multiline).Select(m => m.Groups[1].Value).ToList();
    }

    // ---- the README's probe catalogue ----------------------------------------------------------

    private sealed class Probe(string id, Func<MetaRoot, IEnumerable<ModelRuleFinding>> check) : IModelRule
    {
        public string Id => id;
        public IEnumerable<ModelRuleFinding> Check(MetaRoot root, ModelRuleContext context) => check(root);
    }

    private static IEnumerable<ModelRuleFinding> LowerCase(MetaRoot root, string severity) =>
        root.Objects()
            .Where(o => o.Name.Length > 0 && char.IsAsciiLetterLower(o.Name[0]))
            .Select(o => new ModelRuleFinding(severity, "WARN_PROBE_OBJECT_NAME_CASE", $"object \"{o.Name}\" starts with a lower-case letter", o));

    private static Func<MetaRoot, IEnumerable<ModelRuleFinding>> ProbeCheck(string rule) => rule switch
    {
        "none" => _ => [],
        "objects-without-fields" => root => root.Objects()
            .Where(o => o.Fields().Count == 0)
            .Select(o => new ModelRuleFinding(ModelRuleSeverity.Error, "ERR_PROBE_OBJECT_NO_FIELDS", $"object \"{o.Name}\" declares no field", o)),
        "lower-case-objects" => root => LowerCase(root, ModelRuleSeverity.Warn),
        "lower-case-objects-promoted" => root => LowerCase(root, ModelRuleSeverity.Error),
        "settings-path" => _ => [new ModelRuleFinding(ModelRuleSeverity.Warn, "WARN_PROBE_SETTING", "the probe setting is read", Path: "settings.probe")],
        "throws" => _ => throw new InvalidOperationException("probe failure"),
        _ => throw new InvalidOperationException($"options.json names an unknown probe rule \"{rule}\""),
    };

    private sealed class ProbeProvider(string id, IReadOnlyList<IModelRule> rules) : IMetaDataTypeProvider
    {
        public string Id => id;
        public IReadOnlyList<string> Dependencies => ["metaobjects-core-types"];
        public void RegisterTypes(TypeRegistry registry)
        {
            foreach (var r in rules) registry.RegisterModelRule(r);
        }
    }

    private static List<IMetaDataTypeProvider> ProvidersFor(JsonElement options)
    {
        var byProvider = new List<(string Id, List<IModelRule> Rules)>();
        foreach (var r in options.GetProperty("rules").EnumerateArray())
        {
            var provider = r.GetProperty("provider").GetString()!;
            var rule = r.GetProperty("rule").GetString()!;
            var entry = byProvider.FirstOrDefault(p => p.Id == provider);
            if (entry.Id is null)
            {
                entry = (provider, []);
                byProvider.Add(entry);
            }
            entry.Rules.Add(new Probe(rule, ProbeCheck(rule)));
        }
        return byProvider.Select(p => (IMetaDataTypeProvider)new ProbeProvider(p.Id, p.Rules)).ToList();
    }

    // ---- the cases ------------------------------------------------------------------------------

    [Fact]
    public void Discovers_the_corpus() => Assert.NotEmpty(Cases());

    [Fact]
    public void Every_case_on_disk_is_documented_in_the_readme_and_nothing_else_is() =>
        Assert.Equal(Cases(), DocumentedCases().Order(StringComparer.Ordinal).ToList());

    [Theory]
    [MemberData(nameof(Fixtures))]
    public void Fixture(string name)
    {
        var caseDir = Path.Combine(CorpusDir, name);
        using var expected = JsonDocument.Parse(File.ReadAllText(Path.Combine(caseDir, "expected.json")));
        using var options = JsonDocument.Parse(File.ReadAllText(Path.Combine(caseDir, "options.json")));
        var probes = ProvidersFor(options.RootElement);
        var registry = Provider.ComposeRegistry([.. FullCoreRegistry.Providers, .. probes]);

        // Strict; the files load in ascending file-name order.
        var load = MetaDataLoader.FromDirectory(Path.Combine(caseDir, "input"), registry, strict: true);
        Assert.Empty(load.Errors.Select(e => e.Code + ": " + e.Message));

        // The corpus pins the hook over the rules a case names. The rules this port's own core
        // registers (the systems provider's, held by fixtures/systems-conformance/) are set aside
        // (the README, "The bundled providers").
        var probeIds = probes.Select(p => p.Id).ToHashSet(StringComparer.Ordinal);
        var named = load.Root.ModelRules.Where(r => r.ProviderId is not null && probeIds.Contains(r.ProviderId)).ToList();
        var result = ModelRulesCheck.Check(load.Root, named);

        var actual = result.Diagnostics.Select(d => (d.Severity, d.Code, d.Path ?? "", d.Message)).ToList();
        var wanted = expected.RootElement.GetProperty("diagnostics").EnumerateArray()
            .Select(d => (
                d.GetProperty("severity").GetString()!,
                d.GetProperty("code").GetString()!,
                d.TryGetProperty("path", out var p) ? p.GetString()! : "",
                d.GetProperty("message").GetString()!))
            .ToList();
        Assert.Equal(wanted, actual);

        var summary = expected.RootElement.GetProperty("summary");
        if (summary.ValueKind == JsonValueKind.Null)
        {
            Assert.Null(result.Summary);
        }
        else
        {
            Assert.Equal(
                new ModelRulesSummary(summary.GetProperty("rules").GetInt32(), summary.GetProperty("providers").GetInt32()),
                result.Summary);
        }
        Proof.File(caseDir);
    }

    [Fact]
    public void A_finding_with_an_unknown_severity_fails_its_rule_and_the_next_rule_still_runs()
    {
        var root = MetaDataLoader.FromDirectory(Path.Combine(CorpusDir, "clean-rules", "input"), strict: true).Root;
        var bad = new Probe("loud", _ => [new ModelRuleFinding("info", "WARN_PROBE", "dropped")]);
        var good = new Probe("quiet", _ => [new ModelRuleFinding(ModelRuleSeverity.Warn, "WARN_PROBE", "kept", Path: "settings.x")]);
        var result = ModelRulesCheck.Check(root, [new RegisteredModelRule(bad, "p"), new RegisteredModelRule(good, null)]);
        Assert.Equal(
            [
                (ModelRuleSeverity.Error, ModelRulesCheck.ERR_MODEL_RULE_FAILED, (string?)null,
                    "model rule \"loud\" of provider \"p\" returned a finding with severity \"info\"; a finding's severity is \"error\" or \"warn\". Its findings are not reported; fix the rule or leave its provider out."),
                (ModelRuleSeverity.Warn, "WARN_PROBE", "settings.x", "kept"),
            ],
            result.Diagnostics.Select(d => (d.Severity, d.Code, d.Path, d.Message)).ToList());
        // A rule registered outside a provider counts as no provider.
        Assert.Equal(new ModelRulesSummary(2, 1), result.Summary);
    }

    [Fact]
    public void The_bundled_providers_register_their_rules_in_order()
    {
        var root = MetaDataLoader.FromDirectory(Path.Combine(CorpusDir, "no-rules", "input"), strict: true).Root;
        Assert.Equal(
            [
                ("credential-by-view", "metaobjects-core-types"),
                ("append-only-cascade-delete", "metaobjects-core-types"),
                ("default-is-expression", "metaobjects-db"),
                ("apis", "metaobjects-systems-core"),
                ("extracts", "metaobjects-systems-core"),
                ("schedules", "metaobjects-systems-core"),
                ("security", "metaobjects-systems-core"),
                ("triggers", "metaobjects-systems-core"),
            ],
            root.ModelRules.Select(r => (r.Rule.Id, r.ProviderId)).ToList());
    }

    [Fact]
    public void The_append_only_cascade_delete_rule_flags_exactly_the_shared_cases()
    {
        using var shared = JsonDocument.Parse(File.ReadAllText(Path.Combine(CorpusDir, "append-only-cascade-delete.json")));
        var loaded = MetaDataLoader.FromString(shared.RootElement.GetProperty("model").GetRawText(), MetaDataFormat.Json);
        Assert.Empty(loaded.Errors);
        Assert.Equal(
            shared.RootElement.GetProperty("findings").EnumerateArray().Select(e => e.GetString()!).ToList(),
            MetaObjects.Core.Object.AppendOnlyCascadeDeleteRule.Instance.Check(loaded.Root, ModelRuleContext.Empty)
                .Select(f => f.Node is not null
                    ? $"{f.Node.Parent!.Name}.{f.Node.Name}"
                    : f.Path!.Split("::").Last())
                .OrderBy(n => n, StringComparer.Ordinal)
                .ToList());
    }
}

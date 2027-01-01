using System.Text.Json;
using MetaObjects.Config;
using MetaObjects.Core.Transition;
using MetaObjects.Meta;
using Xunit;
using YamlDotNet.RepresentationModel;

namespace MetaObjects.Conformance.Tests;

/// <summary>
/// The rules arms of the Quillhaven systems corpus (<c>fixtures/systems-conformance/quillhaven/</c>,
/// ADR-0070 Amendment 5): arm 4 (each repository, loaded from its own root, raises no model-rule finding and
/// no business-rules-gate finding, the gate (ADR-0066) run under that repository's own <c>rules</c> and
/// <c>verify</c> settings read from its <c>.metaobjects/config.json</c>) and the <c>"stage": "verify"</c> and
/// <c>"stage": "rules"</c> cases of arm 5 (one change to a scratch copy of one repository; the load is clean
/// and the model rules, or for a <c>"rules"</c> case the business-rules gate under the repository's settings,
/// report exactly <c>expectFindings</c>, as (severity, code, path)).
///
/// <para>The publish, reader and packages arms and the <c>"load"</c> cases are the corpus's own runner's,
/// which this port does not have yet; they are not run here. Mirrors the TypeScript reference
/// (<c>systems-conformance.test.ts</c>); the corpus README is the contract.</para>
/// </summary>
public sealed class SystemsRulesConformanceTests : IDisposable
{
    private const string StageLoad = "load";
    private const string StageVerify = "verify";
    private const string StageRules = "rules";

    private static readonly string Corpus = ResolveCorpus();
    private static readonly string Repos = Path.Combine(Corpus, "repos");

    private readonly string _scratch = Directory.CreateTempSubdirectory("mo-systems-rules-").FullName;

    public void Dispose()
    {
        try { Directory.Delete(_scratch, recursive: true); } catch { /* best effort */ }
    }

    private static string ResolveCorpus()
    {
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        while (dir is not null)
        {
            var candidate = Path.Combine(dir.FullName, "fixtures", "systems-conformance", "quillhaven");
            if (Directory.Exists(candidate)) return candidate;
            dir = dir.Parent;
        }
        throw new DirectoryNotFoundException(
            "Could not locate fixtures/systems-conformance/quillhaven/ by walking up from " + AppContext.BaseDirectory);
    }

    private static List<(string Severity, string Code, string Path)> ExpectedBaseFindings(string repo)
    {
        using var doc = JsonDocument.Parse(File.ReadAllText(Path.Combine(Corpus, "expected", "base-findings.json")));
        return doc.RootElement.GetProperty(repo).EnumerateArray()
            .Select(e => (
                e.GetProperty("severity").GetString()!,
                e.GetProperty("code").GetString()!,
                e.TryGetProperty("path", out var p) ? p.GetString()! : ""))
            .ToList();
    }

    private static List<JsonElement> AllCases()
    {
        using var doc = JsonDocument.Parse(File.ReadAllText(Path.Combine(Corpus, "cases.json")));
        return doc.RootElement.GetProperty("cases").EnumerateArray().Select(c => c.Clone()).ToList();
    }

    private static JsonElement CaseNamed(string name) => AllCases().Single(c => c.GetProperty("name").GetString() == name);

    public static IEnumerable<object[]> RepoNames() =>
        Directory.GetDirectories(Repos).Select(d => Path.GetFileName(d)!).Order(StringComparer.Ordinal).Select(n => new object[] { n });

    public static IEnumerable<object[]> VerifyCases() =>
        AllCases()
            .Where(c => c.GetProperty("stage").GetString() is StageVerify or StageRules && !c.TryGetProperty("knownGap", out _))
            .Select(c => new object[] { c.GetProperty("name").GetString()! });

    /// <summary>Load a repository from its own root: its config, lock and dependency snapshots, as a project loads.</summary>
    private static MetaRoot Load(string repoDir)
    {
        var result = MetadataLocation.Resolve(null, repoDir).Load();
        Assert.Empty(result.Errors.Select(e => $"{e.CodeName}: {e.Message}"));
        return result.Root;
    }

    private static List<(string Severity, string Code, string Path)> Findings(MetaRoot root) =>
        ModelRulesCheck.Check(root).Diagnostics.Select(d => (d.Severity, d.Code, d.Path ?? "")).ToList();

    /// <summary>The business-rules gate's findings over a loaded root, under the repository's own config settings.</summary>
    private static List<(string Severity, string Code, string Path)> RulesFindings(MetaRoot root, string repoDir)
    {
        var settings = NeutralConfig.Read(repoDir)?.Rules ?? RulesSettings.Default;
        return RulesCheck.Check(root, settings).Diagnostics.Select(d => (d.Severity, d.Code, d.Path ?? "")).ToList();
    }

    // ---- case application ---------------------------------------------------------------------

    private static bool StepMatches(string key, YamlNode body, string step, Dictionary<string, int> index)
    {
        var hash = step.IndexOf('#');
        if (hash != -1)
        {
            var fused = step[..hash];
            if (key != fused) return false;
            var seen = index.GetValueOrDefault(fused);
            index[fused] = seen + 1;
            return seen == int.Parse(step[(hash + 1)..], System.Globalization.CultureInfo.InvariantCulture);
        }
        var colon = step.IndexOf(':');
        return key == step[..colon]
            && body is YamlMappingNode map
            && map.Children.TryGetValue(new YamlScalarNode("name"), out var n)
            && n is YamlScalarNode s && s.Value == step[(colon + 1)..];
    }

    private static YamlSequenceNode ChildrenOf(YamlMappingNode body, bool create = false)
    {
        var key = new YamlScalarNode("children");
        if (body.Children.TryGetValue(key, out var c)) return (YamlSequenceNode)c;
        var seq = new YamlSequenceNode();
        if (create) body.Children[key] = seq;
        return seq;
    }

    private static (YamlMappingNode Body, YamlSequenceNode Parent, int At) FindNode(YamlMappingNode doc, IReadOnlyList<string> path)
    {
        var children = ChildrenOf((YamlMappingNode)doc.Children[new YamlScalarNode("metadata")]);
        (YamlMappingNode, YamlSequenceNode, int)? found = null;
        foreach (var step in path)
        {
            var index = new Dictionary<string, int>(StringComparer.Ordinal);
            var at = -1;
            for (var i = 0; i < children.Children.Count; i++)
            {
                var entry = ((YamlMappingNode)children.Children[i]).Children.First();
                if (StepMatches(((YamlScalarNode)entry.Key).Value!, entry.Value, step, index)) { at = i; break; }
            }
            if (at == -1) throw new InvalidOperationException($"no node at step \"{step}\" of [{string.Join(" / ", path)}]");
            var body = (YamlMappingNode)((YamlMappingNode)children.Children[at]).Children.First().Value;
            found = (body, children, at);
            children = ChildrenOf(body);
        }
        return found ?? throw new InvalidOperationException("a node path names at least one step");
    }

    private static YamlNode ToYaml(JsonElement value) => value.ValueKind switch
    {
        JsonValueKind.Array => new YamlSequenceNode(value.EnumerateArray().Select(ToYaml)),
        JsonValueKind.Object => new YamlMappingNode(value.EnumerateObject().Select(p =>
            new KeyValuePair<YamlNode, YamlNode>(new YamlScalarNode(p.Name), ToYaml(p.Value)))),
        JsonValueKind.String => new YamlScalarNode(value.GetString()) { Style = YamlDotNet.Core.ScalarStyle.DoubleQuoted },
        _ => new YamlScalarNode(value.GetRawText()),
    };

    private static void EditFile(string repoDir, string file, Action<YamlMappingNode> edit)
    {
        var path = Path.Combine(repoDir, file);
        var stream = new YamlStream();
        using (var reader = new StringReader(File.ReadAllText(path))) stream.Load(reader);
        edit((YamlMappingNode)stream.Documents[0].RootNode);
        using var writer = new StringWriter();
        stream.Save(writer, assignAnchors: false);
        File.WriteAllText(path, writer.ToString());
    }

    private static void Apply(string repoDir, JsonElement change)
    {
        var op = change.GetProperty("op").GetString();
        List<string> NodePath() => change.GetProperty("node").EnumerateArray().Select(s => s.GetString()!).ToList();
        var file = change.TryGetProperty("file", out var f) ? f.GetString()! : "";
        switch (op)
        {
            case "set":
                EditFile(repoDir, file, doc =>
                    FindNode(doc, NodePath()).Body.Children[new YamlScalarNode(change.GetProperty("attr").GetString())] = ToYaml(change.GetProperty("value")));
                return;
            case "unset":
                EditFile(repoDir, file, doc =>
                {
                    var body = FindNode(doc, NodePath()).Body;
                    var attr = change.GetProperty("attr").GetString()!;
                    if (!body.Children.Remove(new YamlScalarNode(attr))) throw new InvalidOperationException($"no \"{attr}\" to unset");
                });
                return;
            case "addChild":
                EditFile(repoDir, file, doc => ChildrenOf(FindNode(doc, NodePath()).Body, create: true).Add(ToYaml(change.GetProperty("child"))));
                return;
            case "removeNode":
                EditFile(repoDir, file, doc =>
                {
                    var (_, parent, at) = FindNode(doc, NodePath());
                    parent.Children.RemoveAt(at);
                });
                return;
            case "deleteFile":
                File.Delete(Path.Combine(repoDir, file));
                return;
            default:
                // addDependency is a load-stage change (it needs the publish arm's lock entry); no verify case uses it.
                throw new InvalidOperationException($"a verify case uses change op \"{op}\", which this runner does not apply");
        }
    }

    private static void CopyTree(string from, string to)
    {
        foreach (var dir in Directory.GetDirectories(from, "*", SearchOption.AllDirectories))
            Directory.CreateDirectory(Path.Combine(to, Path.GetRelativePath(from, dir)));
        foreach (var file in Directory.GetFiles(from, "*", SearchOption.AllDirectories))
            File.Copy(file, Path.Combine(to, Path.GetRelativePath(from, file)));
    }

    // ---- the arms -------------------------------------------------------------------------------

    [Fact]
    public void The_corpus_has_repositories_and_verify_cases_and_every_stage_is_known()
    {
        Assert.Equal(6, RepoNames().Count());
        Assert.NotEmpty(VerifyCases());
        Assert.All(AllCases(), c => Assert.Contains(c.GetProperty("stage").GetString(), new[] { StageLoad, StageVerify, StageRules }));
    }

    [Theory]
    [MemberData(nameof(RepoNames))]
    public void Rules_each_repository_raises_no_error_and_matches_expected_base_findings(string repo)
    {
        var dir = Path.Combine(Repos, repo);
        var root = Load(dir);
        var got = Findings(root);
        Assert.DoesNotContain(got, f => f.Severity == "error");
        Assert.Equal(ExpectedBaseFindings(repo), got);
        Assert.Empty(RulesFindings(root, dir));
        Proof.File(dir);
    }

    [Theory]
    [MemberData(nameof(VerifyCases))]
    public void Case(string name)
    {
        var c = CaseNamed(name);
        var copy = Path.Combine(_scratch, name);
        CopyTree(Repos, copy);
        var repoDir = Path.Combine(copy, c.GetProperty("repo").GetString()!);
        foreach (var change in c.GetProperty("changes").EnumerateArray()) Apply(repoDir, change);

        var stage = c.GetProperty("stage").GetString();
        var loaded = Load(repoDir);
        var got = stage == StageRules ? RulesFindings(loaded, repoDir) : Findings(loaded);
        if (c.TryGetProperty("expectError", out var code)) Assert.Contains(code.GetString(), got.Select(g => g.Code));
        var wanted = c.GetProperty("expectFindings").EnumerateArray()
            .Select(e => (
                e.GetProperty("severity").GetString()!,
                e.GetProperty("code").GetString()!,
                e.TryGetProperty("path", out var p) ? p.GetString()! : ""))
            .ToList();
        Assert.Equal(wanted, got);
        Proof.Case($"systems-conformance/quillhaven/cases#{name}");
    }
}

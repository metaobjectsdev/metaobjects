// Cross-port security-tests conformance runner (C# port).
// Runs every case in `fixtures/security-tests-conformance/` against `SecurityTestsWalk.PlanOf`
// and asserts exact JSON equality with `expected.json` (including `route_inventory`).

using System.Text.Json;
using System.Text.Json.Nodes;
using MetaObjects.Codegen;
using MetaObjects.Config;
using MetaObjects.Loader;
using Xunit;

namespace MetaObjects.Codegen.Tests;

public sealed class SecurityTestsConformanceTests
{
    private static string CorpusDir() =>
        Path.Combine(CorpusPaths.RepoRoot(), "fixtures", "security-tests-conformance");

    public static TheoryData<string> Cases()
    {
        var data = new TheoryData<string>();
        foreach (var dir in Directory.GetDirectories(CorpusDir()).OrderBy(d => d, StringComparer.Ordinal))
            data.Add(Path.GetFileName(dir));
        return data;
    }

    [Fact]
    public void Corpus_is_non_empty()
    {
        var dirs = Directory.GetDirectories(CorpusDir());
        Assert.True(dirs.Length >= 5, $"expected at least 5 conformance cases, found {dirs.Length}");
    }

    [Theory]
    [MemberData(nameof(Cases))]
    public void Conformance_case_matches_reference(string caseName)
    {
        var dir = Path.Combine(CorpusDir(), caseName);
        var metaPath = Path.Combine(dir, "meta.json");
        var loaded = new MetaDataLoader().Load([new FileSource(metaPath)]);
        Assert.Empty(loaded.Errors);

        var cfg = NeutralConfig.Read(dir);
        if (cfg is not null)
        {
            loaded.Root.PhysicalNaming = cfg.Naming;
            loaded.Root.WireFormat = cfg.Wire;
            loaded.Root.Api = cfg.Api;
            loaded.Root.Rules = cfg.Rules;
        }

        string apiPrefix = "";
        IReadOnlyList<string>? expose = null;
        var optsPath = Path.Combine(dir, "options.json");
        if (File.Exists(optsPath))
        {
            using var doc = JsonDocument.Parse(File.ReadAllText(optsPath));
            if (doc.RootElement.TryGetProperty("apiPrefix", out var p) && p.ValueKind == JsonValueKind.String)
                apiPrefix = p.GetString()!;
            if (doc.RootElement.TryGetProperty("expose", out var e) && e.ValueKind == JsonValueKind.Array)
                expose = e.EnumerateArray().Select(x => x.GetString()!).ToList();
        }

        var plan = SecurityTestsWalk.PlanOf(loaded.Root, new SecurityTestsWalk.PlanOptions(
            ApiPrefix: apiPrefix,
            Expose: expose,
            Surface: SecurityTestsWalk.Surface.All));

        var actualNode = JsonNode.Parse(SecurityTestsWalk.ToConformanceJson(plan))!;
        var expectedNode = JsonNode.Parse(File.ReadAllText(Path.Combine(dir, "expected.json")))!;
        Assert.True(
            JsonNode.DeepEquals(expectedNode, actualNode),
            $"conformance mismatch on case `{caseName}`:\nExpected:\n{expectedNode.ToJsonString(new JsonSerializerOptions { WriteIndented = true })}\nActual:\n{actualNode.ToJsonString(new JsonSerializerOptions { WriteIndented = true })}");
        Proof.File(dir);
    }
}

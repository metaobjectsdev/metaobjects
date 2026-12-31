using System.Text.Json;
using System.Text.RegularExpressions;
using MetaObjects.Config;
using MetaObjects.Core.Renames;
using MetaObjects.Loader;
using Xunit;

namespace MetaObjects.Conformance.Tests;

/// <summary>
/// Cross-port renames advisory corpus (ADR-0076): <c>fixtures/renamed-from-check-conformance/</c>.
/// Every case is loaded strict first, then checked. <c>options.json</c> holds the <c>rules</c> and
/// <c>api</c> config blocks, read through this port's config reader, and named test providers.
/// A mismatch is a bug in THIS port's check, never in the fixture.
/// </summary>
public class RenamedFromCheckConformanceTests
{
    private static readonly string CorpusDir = Path.GetFullPath(Path.Combine(CorpusRoot.Path, "..", "renamed-from-check-conformance"));

    private static List<string> Cases() =>
        Directory.GetDirectories(CorpusDir).Select(d => Path.GetFileName(d)!).OrderBy(n => n, StringComparer.Ordinal).ToList();

    public static IEnumerable<object[]> Fixtures() => Cases().Select(n => new object[] { n });

    [Fact]
    public void Every_case_on_disk_is_documented_in_the_readme_and_nothing_else_is()
    {
        var readme = File.ReadAllText(Path.Combine(CorpusDir, "README.md"));
        var section = Regex.Split(readme, "^## ", RegexOptions.Multiline).Single(s => s.StartsWith("Cases\n", StringComparison.Ordinal));
        var documented = Regex.Matches(section, @"^\| `([^`]+)` \|", RegexOptions.Multiline).Select(m => m.Groups[1].Value);
        Assert.NotEmpty(Cases());
        Assert.Equal(Cases(), documented.Order(StringComparer.Ordinal).ToList());
    }

    /// <summary>The config blocks through the port's reader, and the providers the case names.</summary>
    private static (RulesSettings Rules, MetaObjects.Meta.ApiSettings Api, List<IMetaDataTypeProvider> Providers) Options(string caseDir)
    {
        var merged = new Dictionary<string, object> { ["schema_version"] = 1 };
        var providers = new List<IMetaDataTypeProvider>();
        var file = Path.Combine(caseDir, "options.json");
        if (File.Exists(file))
        {
            using var doc = JsonDocument.Parse(File.ReadAllText(file));
            foreach (var p in doc.RootElement.EnumerateObject())
            {
                if (p.Name != "providers") { merged[p.Name] = p.Value.Clone(); continue; }
                foreach (var id in p.Value.EnumerateArray())
                {
                    Assert.Equal("example-marked-name", id.GetString());
                    providers.Add(new ExampleMarkedNameProvider());
                }
            }
        }
        var dir = Directory.CreateTempSubdirectory("mo-renames-config-").FullName;
        try
        {
            Directory.CreateDirectory(Path.Combine(dir, ".metaobjects"));
            File.WriteAllText(Path.Combine(dir, ".metaobjects", "config.json"), JsonSerializer.Serialize(merged));
            var config = NeutralConfig.Read(dir)!;
            return (config.Rules, config.Api, providers);
        }
        finally
        {
            Directory.Delete(dir, recursive: true);
        }
    }

    [Theory]
    [MemberData(nameof(Fixtures))]
    public void Fixture(string name)
    {
        var caseDir = Path.Combine(CorpusDir, name);
        using var doc = JsonDocument.Parse(File.ReadAllText(Path.Combine(caseDir, "expected.json")));
        var (rules, api, providers) = Options(caseDir);

        var registry = Provider.ComposeRegistry([.. CoreTypes.LibraryProviders, .. providers]);
        var load = MetaDataLoader.FromDirectory(Path.Combine(caseDir, "input"), registry, strict: true);
        Assert.Empty(load.Errors.Select(e => e.Code + ": " + e.Message));
        load.Root.Api = api;

        var actual = RenamesCheck.Check(load.Root, rules)
            .Select(d => (d.Severity, d.Code, d.Path ?? "", d.Message))
            .Order().ToList();
        var wanted = doc.RootElement.GetProperty("diagnostics").EnumerateArray()
            .Select(d => (
                d.GetProperty("severity").GetString()!,
                d.GetProperty("code").GetString()!,
                d.TryGetProperty("path", out var p) ? p.GetString()! : "",
                d.GetProperty("message").GetString()!))
            .Order().ToList();
        Assert.Equal(wanted, actual);
        Proof.File(caseDir);
    }
}

// ADR-0078: a user who asks `dotnet meta` for a feature that only another language has is told so. This
// asks the tool for every entry of its message file and checks that the answer names the feature, the
// language and its row of the public page.
using System.Text.Json;
using System.Text.RegularExpressions;
using MetaObjects.Codegen;
using MetaObjects.Config;
using Xunit;

namespace MetaObjects.Cli.Tests;

public sealed class PortGapsTests : IDisposable
{
    private const string Model = """
        { "metadata.root": { "package": "acme::shop", "children": [
          { "object.entity": { "name": "Item", "children": [
            { "source.rdb": { "@table": "items" } },
            { "field.long": { "name": "id" } },
            { "identity.primary": { "name": "pk", "@fields": "id" } }
          ]}}
        ]}}
        """;

    /// <summary>What a project writes to ask for each setting.</summary>
    private static readonly Dictionary<string, string> Settings = new()
    {
        ["timers.generate"] = """ "timers": { "generate": true } """,
        ["tenancy"] = """ "tenancy": { "tenant": "acme::shop::Item" }, "verify": { "tenancy": { "globalKeys": [] } } """,
        ["api.rowCheck"] = """ "api": { "guard": "required", "rowCheck": "on" } """,
    };

    private readonly string _root = Path.Combine(Path.GetTempPath(), "mo-port-gaps-" + Guid.NewGuid().ToString("N"));

    public PortGapsTests()
    {
        Directory.CreateDirectory(Path.Combine(_root, "metaobjects"));
        Directory.CreateDirectory(Path.Combine(_root, ".metaobjects"));
        File.WriteAllText(Path.Combine(_root, "metaobjects", "meta.shop.json"), Model);
    }

    public void Dispose() { try { Directory.Delete(_root, recursive: true); } catch { } }

    [Fact]
    public void Every_feature_another_language_has_gets_a_clear_answer()
    {
        using var file = JsonDocument.Parse(File.ReadAllText(Path.Combine(CsharpRoot(), "MetaObjects.Codegen", "port-gaps.json")));
        string[] Names(string part) => [.. file.RootElement.GetProperty(part).EnumerateObject().Select(p => p.Name)];
        var rows = new HashSet<string>();
        void Clear(string asked, string answer)
        {
            Assert.Contains($"\"{asked}\"", answer);
            Assert.Contains("available in C#.", answer);
            var row = Regex.Match(answer, @"/docs/features/language-differences\.md#([a-z0-9-]+)");
            Assert.True(row.Success, answer);
            rows.Add(row.Groups[1].Value);
        }

        Assert.NotEmpty(Names("generators"));
        foreach (var name in Names("generators"))
        {
            Clear(name, Assert.Throws<ArgumentException>(() => GeneratorRegistry.Resolve([name])).Message);
            CodegenCli.SelectDeclared([], [name], "templates", out var notDeclared);
            Clear(name, notDeclared!);
            var eject = EjectCommand.Run([name], _root, force: false);
            Assert.Equal(2, eject.ExitCode);
            Clear(name, string.Join("\n", eject.Err));
        }
        Assert.NotEmpty(Names("commands"));
        foreach (var name in Names("commands"))
        {
            var (exit, _, stderr) = CliProcess.Run(_root, name);
            Assert.Equal(2, exit);
            Clear(name, stderr);
        }
        foreach (var name in Names("settings"))
        {
            var outcome = Gen(Settings[name], "entity");
            Assert.True(outcome.Ok, string.Join("; ", outcome.LoadErrors));
            Clear(name, Assert.Single(outcome.Result!.Warnings, w => w.Contains(name)));
        }
        foreach (var name in Names("stops"))
        {
            var outcome = Gen(Settings[name], "entity", "routes");
            Assert.False(outcome.Ok);
            Clear(name, Assert.Single(outcome.LoadErrors));
            Assert.Contains("Stopped: routes-generator.", outcome.LoadErrors[0]);
        }
        // No word of a model asks for something C# lacks. A new one needs a check of the model here,
        // as Java, Python and Rust have it.
        Assert.Empty(file.RootElement.GetProperty("words").EnumerateArray());
        foreach (var row in rows) Proof.Case($"asks/{row}");
    }

    [Fact]
    public void A_misspelled_name_keeps_the_plain_answer()
    {
        Assert.Contains("unknown generator \"entitty\"", Assert.Throws<ArgumentException>(() => GeneratorRegistry.Resolve(["entitty"])).Message);
        Assert.Contains("unknown command \"migrat\"", CliProcess.Run(_root, "migrat").Stderr);
    }

    [Fact]
    public void A_setting_that_is_off_says_nothing() =>
        Assert.DoesNotContain(Gen(""" "timers": { "generate": false } """, "entity").Result!.Warnings, w => w.Contains("timers.generate"));

    private CodegenCli.GenOutcome Gen(string setting, params string[] generators)
    {
        File.WriteAllText(Path.Combine(_root, ".metaobjects", "config.json"), $$"""{ "schema_version": 1, {{setting}} }""");
        var load = MetadataLocation.Resolve(Path.Combine(_root, "metaobjects"), _root).Load(strict: true);
        Assert.Empty(load.Errors);
        return CodegenCli.RunGen(load, Path.Combine(_root, "out"), "Acme.Shop", false, GeneratorRegistry.Resolve(generators), _root);
    }

    private static string CsharpRoot()
    {
        var at = new DirectoryInfo(AppContext.BaseDirectory);
        while (at is not null && !Directory.Exists(Path.Combine(at.FullName, "MetaObjects.Codegen"))) at = at.Parent;
        return at?.FullName ?? throw new InvalidOperationException("no MetaObjects.Codegen above " + AppContext.BaseDirectory);
    }
}

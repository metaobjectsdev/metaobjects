// RealApisConformanceTests — C# lane of fixtures/real-apis-conformance:
// loads the seven published vendor API models, generates (Names, Entity, DbContext,
// FilterAllowlist, RulesNames, ContractTypes, Service, ServiceRoutes), compiles with Roslyn, and verifies that adding calls-with-path-key.json
// refuses exactly those calls by name with ERR_BINDING_PATH_MISMATCH.

using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using MetaObjects.Codegen.Generators;
using MetaObjects.Loader;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Xunit;

namespace MetaObjects.Codegen.Tests;

public class RealApisConformanceTests
{
    private static readonly string Corpus = Path.Combine(CorpusPaths.RepoRoot(), "fixtures", "real-apis-conformance");

    public static TheoryData<string> Apis =>
        new() { "gmail", "calendar", "resend", "openai", "slack", "github", "stripe" };

    private static CSharpCompilation Compile(string api, IEnumerable<EmittedFile> files) => CSharpCompilation.Create(
        $"real_apis_{api}_" + Guid.NewGuid().ToString("N"),
        files.Select(f => CSharpSyntaxTree.ParseText(
            f.Content,
            new CSharpParseOptions(LanguageVersion.CSharp12),
            path: f.Path)),
        DbContextCompileTests.BuildReferences(),
        new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary));

    private static List<string> LoadKnownFaults(string api)
    {
        var doc = JsonNode.Parse(File.ReadAllText(Path.Combine(Corpus, "known-faults.json")))!.AsObject();
        var faults = doc["faults"]!.AsArray();
        return faults
            .Select(n => n!.AsObject())
            .Where(o => o["language"]!.GetValue<string>() == "csharp" && o["api"]!.GetValue<string>() == api)
            .Select(o => o["error"]!.GetValue<string>())
            .Order(StringComparer.Ordinal)
            .ToList();
    }

    private static List<string> KeyedOperations(string api)
    {
        var doc = JsonNode.Parse(File.ReadAllText(Path.Combine(Corpus, api, "calls-with-path-key.json")))!.AsObject();
        var children = doc["metadata.root"]!["children"]!.AsArray();
        var result = new List<string>();
        foreach (var child in children)
        {
            foreach (var kv in child!.AsObject())
            {
                if (!kv.Key.StartsWith("api.", StringComparison.Ordinal)) continue;
                var apiObj = kv.Value!.AsObject();
                var apiName = apiObj["name"]?.GetValue<string>() ?? "";
                if (apiObj["children"] is not JsonArray calls) continue;
                foreach (var call in calls)
                {
                    foreach (var ckv in call!.AsObject())
                    {
                        if (!ckv.Key.StartsWith("operation.", StringComparison.Ordinal)) continue;
                        var opName = ckv.Value!.AsObject()["name"]?.GetValue<string>() ?? "";
                        result.Add($"{apiName}.{opName}");
                    }
                }
            }
        }
        result.Sort(StringComparer.Ordinal);
        return result;
    }

    private static string NamedOperation(string message)
    {
        var m = Regex.Match(message, @"; ""([^""]+)"" addresses no row by key");
        if (m.Success) return m.Groups[1].Value;
        m = Regex.Match(message, @"on ""([^""]+)""");
        return m.Success ? m.Groups[1].Value : "";
    }

    [Theory]
    [MemberData(nameof(Apis))]
    public void Vendor_model_loads_generates_and_compiles(string api)
    {
        var modelPath = Path.Combine(Corpus, api, "meta.vendor.json");
        var loaded = new MetaDataLoader().Load([new InMemoryStringSource(File.ReadAllText(modelPath), id: "meta.vendor.json")]);
        Assert.Empty(loaded.Errors.Select(e => $"{e.Code}: {e.Message}"));

        var config = PackageBindingResolver.WithDerivedHome(
            new GenConfig { OutDir = "/unused", OutputLayout = OutputLayout.Package }, loaded.Root);
        var ctx = new GenContext
        {
            Entities = loaded.Root.Objects().Where(o => !o.IsReport()).ToList(),
            Root = loaded.Root,
            Config = config,
        };

        var found = new List<string>();
        var files = new List<EmittedFile>();
        try
        {
            files.AddRange(new NamesGenerator().Generate(ctx));
            files.AddRange(new EntityGenerator().Generate(ctx));
            files.AddRange(new DbContextGenerator().Generate(ctx));
            files.AddRange(new FilterAllowlistGenerator().Generate(ctx));
            files.AddRange(new RulesNamesGenerator().Generate(ctx));
            files.AddRange(new ContractTypesGenerator().Generate(ctx));
            files.AddRange(new ServiceGenerator().Generate(ctx));
            files.AddRange(new ServiceRoutesGenerator().Generate(ctx));
        }
        catch (Exception ex)
        {
            found.Add($"{ex.GetType().Name}: {ex.Message}");
        }

        if (found.Count == 0)
        {
            Assert.NotEmpty(files);
            var compilation = Compile(api, files);
            found.AddRange(compilation.GetDiagnostics()
                .Where(d => d.Severity == DiagnosticSeverity.Error)
                .Select(d => $"{d.Id}: {d.GetMessage()}"));
        }

        found.Sort(StringComparer.Ordinal);
        var expected = LoadKnownFaults(api);
        Assert.Equal(expected, found);
    }

    [Theory]
    [MemberData(nameof(Apis))]
    public void Calls_with_path_key_are_refused_by_name(string api)
    {
        var vendorPath = Path.Combine(Corpus, api, "meta.vendor.json");
        var keyedPath = Path.Combine(Corpus, api, "calls-with-path-key.json");
        var loaded = new MetaDataLoader().Load([
            new InMemoryStringSource(File.ReadAllText(vendorPath), id: "meta.vendor.json"),
            new InMemoryStringSource(File.ReadAllText(keyedPath), id: "calls-with-path-key.json"),
        ]);

        var want = KeyedOperations(api);
        Assert.Equal(want.Select(_ => ErrorCode.ERR_BINDING_PATH_MISMATCH).ToList(), loaded.Errors.Select(e => e.Code).ToList());
        var actual = loaded.Errors.Select(e => NamedOperation(e.Message)).Order(StringComparer.Ordinal).ToList();
        Assert.Equal(want, actual);
    }
}

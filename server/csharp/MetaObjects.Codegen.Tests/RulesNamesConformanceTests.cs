// RulesNamesConformanceTests — C# lane of fixtures/rules-names-conformance: the generated names of
// operations, permissions, errors, lifecycles, jobs and resources, and a renamed node breaks the
// code that used its constant.

using System.Reflection;
using System.Text.Json;
using MetaObjects.Codegen.Generators;
using MetaObjects.Loader;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Xunit;

namespace MetaObjects.Codegen.Tests;

public class RulesNamesConformanceTests
{
    private static readonly string Corpus = Path.Combine(CorpusPaths.RepoRoot(), "fixtures", "rules-names-conformance");

    private static readonly JsonElement Expected =
        JsonDocument.Parse(File.ReadAllText(Path.Combine(Corpus, "expected.json"))).RootElement;

    private static readonly GenConfig Packages = new()
    {
        OutDir = "/unused", Namespace = "Generated", PackageNamespacesFromMetadata = true, OutputLayout = OutputLayout.Package,
    };

    private static (List<EmittedFile> Files, List<string> Warnings) Generate(GenConfig config, Func<string, string>? edit = null)
    {
        var sources = Directory.GetFiles(Path.Combine(Corpus, "model")).OrderBy(p => p, StringComparer.Ordinal)
            .Select(p => new InMemoryStringSource((edit ?? (s => s))(File.ReadAllText(p)), id: Path.GetFileName(p)));
        var loaded = new MetaDataLoader().Load([.. sources]);
        Assert.Empty(loaded.Errors.Select(e => $"{e.Code}: {e.Message}"));
        var warnings = new List<string>();
        var ctx = new GenContext { Entities = loaded.Root.Objects(), Root = loaded.Root, Config = config, Warn = warnings.Add };
        return (new RulesNamesGenerator().Generate(ctx).ToList(), warnings);
    }

    private static CSharpCompilation Compile(IEnumerable<string> sources) => CSharpCompilation.Create(
        "rules_names_" + Guid.NewGuid().ToString("N"),
        sources.Select(s => CSharpSyntaxTree.ParseText(s, new CSharpParseOptions(LanguageVersion.CSharp12))),
        DbContextCompileTests.BuildReferences(),
        new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary));

    private static List<string> Errors(CSharpCompilation compilation) => compilation.GetDiagnostics()
        .Where(d => d.Severity >= DiagnosticSeverity.Warning).Select(d => d.GetMessage()).ToList();

    private static string Ns(string package) => string.Join('.', package.Split("::").Select(CSharpNaming.Pascal));

    /// <summary>Every constant the fixture calls for, by the path code reads it at.</summary>
    private static SortedDictionary<string, string> ExpectedConstants()
    {
        var all = new SortedDictionary<string, string>(StringComparer.Ordinal);
        static string S(JsonElement e, string key) => e.GetProperty(key).GetString()!;
        static string P(string name) => CSharpNaming.PascalToken(name);

        foreach (var code in Expected.GetProperty("shellErrors").EnumerateArray())
            all[$"Generated.RuleErrorCodes.{P(code.GetString()!)}"] = code.GetString()!;
        foreach (var l in Expected.GetProperty("lifecycles").EnumerateArray())
        {
            var at = $"{Ns(S(l, "package"))}.{S(l, "entity")}Rules.{P(S(l, "field"))}";
            all[$"{at}.Field"] = S(l, "field");
            all[$"{at}.Initial"] = S(l, "initial");
            foreach (var s in l.GetProperty("states").EnumerateArray()) all[$"{at}.States.{P(s.GetString()!)}"] = s.GetString()!;
            foreach (var t in l.GetProperty("transitions").EnumerateArray())
            {
                all[$"{at}.Transitions.{P(S(t, "name"))}"] = S(t, "name");
                if (t.GetProperty("permission").GetString() is { } permission) all[$"{at}.Permissions.{P(S(t, "name"))}"] = permission;
            }
        }
        foreach (var api in Expected.GetProperty("apis").EnumerateArray())
        {
            var at = $"{Ns(S(api, "package"))}.{S(api, "name")}Operations";
            all[$"{at}.ApiFullName"] = S(api, "fullName");
            foreach (var op in api.GetProperty("operations").EnumerateArray())
            {
                all[$"{at}.{P(S(op, "name"))}.Name"] = S(op, "name");
                if (op.GetProperty("permission").GetString() is { } permission) all[$"{at}.{P(S(op, "name"))}.Permission"] = permission;
                foreach (var e in op.GetProperty("errors").EnumerateArray())
                    all[$"{at}.{P(S(op, "name"))}.Errors.{P(e.GetString()!)}"] = e.GetString()!;
            }
        }
        foreach (var system in Expected.GetProperty("systems").EnumerateArray())
        {
            var at = $"{Ns(S(system, "package"))}.{S(system, "name")}";
            foreach (var job in system.GetProperty("jobs").EnumerateArray())
                foreach (var key in new[] { "name", "schedule", "timeZone", "fullName" })
                    all[$"{at}Jobs.{P(S(job, "name"))}.{P(key)}"] = S(job, key);
            foreach (var resource in system.GetProperty("resources").EnumerateArray())
                foreach (var key in new[] { "name", "kind", "fullName" })
                    all[$"{at}Resources.{P(S(resource, "name"))}.{P(key)}"] = S(resource, key);
        }
        return all;
    }

    [Fact]
    public void Every_name_in_the_model_has_its_constant_and_nothing_else_does()
    {
        var (files, warnings) = Generate(Packages);
        Assert.Empty(warnings);
        var compilation = Compile(files.Select(f => f.Content));
        Assert.Empty(Errors(compilation));
        using var stream = new MemoryStream();
        Assert.True(compilation.Emit(stream).Success);

        var constants = new SortedDictionary<string, string>(StringComparer.Ordinal);
        foreach (var type in Assembly.Load(stream.ToArray()).GetTypes())
            foreach (var field in type.GetFields(BindingFlags.Public | BindingFlags.Static).Where(f => f.IsLiteral))
                constants[$"{type.FullName!.Replace('+', '.')}.{field.Name}"] = (string)field.GetRawConstantValue()!;
        Assert.Equal(ExpectedConstants(), constants);
        Proof.Case("rules-names-conformance/expected");
    }

    [Fact]
    public void Renaming_an_operation_a_job_or_a_resource_breaks_code_that_used_its_constant()
    {
        const string consumer = """
            public static class Consumer
            {
                public static readonly string[] Used =
                [
                    Acme.Shipping.ShippingOperations.PriceCheck.Name,
                    Acme.Shipping.WarehouseJobs.NightlyExport.FullName,
                    Acme.Shipping.WarehouseResources.Drops.FullName,
                ];
            }
            """;
        List<string> ErrorsWith(Func<string, string>? edit) =>
            Errors(Compile(Generate(Packages, edit).Files.Select(f => f.Content).Append(consumer)));

        Assert.Empty(ErrorsWith(null));
        var renamed = ErrorsWith(s => s
            .Replace("\"priceCheck\"", "\"quotePrice\"")
            .Replace("\"drops\"", "\"uploads\"")
            .Replace("\"nightlyExport\"", "\"eveningExport\""));
        Assert.Equal(3, renamed.Count);
        foreach (var old in new[] { "PriceCheck", "NightlyExport", "Drops" })
            Assert.Contains(renamed, m => m.Contains($"'{old}'"));
    }

    [Fact]
    public void A_resources_file_never_takes_the_name_of_an_object()
    {
        var (files, warnings) = Generate(Packages, s => s.Replace("\"Shipment\"", "\"WarehouseResources\"").Replace("\"Shipment.", "\"WarehouseResources."));
        Assert.Equal(["acme/shipping/returns/WarehouseResources.g.cs"],
            files.Select(f => f.Path).Where(p => p.EndsWith("WarehouseResources.g.cs")));
        Assert.Contains("acme::shipping::WarehouseResources already gives the name", Assert.Single(warnings));
    }
}

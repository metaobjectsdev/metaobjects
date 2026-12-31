// JsonNameConformanceTests — C# lane of fixtures/json-name-conformance (ADR-0077):
// loads, generates (Names, Entity, DbContext, FilterAllowlist), compiles with Roslyn,
// reads and writes JSON with @jsonName keys (content-type, @type, resolved clashes,
// inherited created_at), checks database columns stay derived from model field names,
// checks filter/sort allowlists use @jsonName, and verifies duplicate JSON names fail
// at load with ERR_JSON_NAME_COLLISION naming both fields.

using System.Reflection;
using System.Text.Json;
using System.Text.Json.Nodes;
using MetaObjects.Codegen.Generators;
using MetaObjects.Loader;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Xunit;

namespace MetaObjects.Codegen.Tests;

public class JsonNameConformanceTests
{
    private static readonly string Corpus = Path.Combine(CorpusPaths.RepoRoot(), "fixtures", "json-name-conformance");

    private static readonly JsonSerializerOptions WireJsonOptions = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
    };

    private static CSharpCompilation Compile(IEnumerable<string> sources) => CSharpCompilation.Create(
        "json_name_" + Guid.NewGuid().ToString("N"),
        sources.Select(s => CSharpSyntaxTree.ParseText(s, new CSharpParseOptions(LanguageVersion.CSharp12))),
        DbContextCompileTests.BuildReferences(),
        new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary));

    [Fact]
    public void Loads_generates_compiles_and_round_trips_json_names()
    {
        var modelPath = Path.Combine(Corpus, "model", "meta.json-name.json");
        var loaded = new MetaDataLoader().Load([new InMemoryStringSource(File.ReadAllText(modelPath), id: "meta.json-name.json")]);
        Assert.Empty(loaded.Errors.Select(e => $"{e.Code}: {e.Message}"));

        var config = new GenConfig { OutDir = "/unused", OutputLayout = OutputLayout.Package, Namespace = "Acme.JsonName" };
        var ctx = new GenContext
        {
            Entities = loaded.Root.Objects().Where(o => !o.IsReport()).ToList(),
            Root = loaded.Root,
            Config = config,
        };

        var files = new List<EmittedFile>();
        files.AddRange(new NamesGenerator().Generate(ctx));
        files.AddRange(new EntityGenerator().Generate(ctx));
        files.AddRange(new DbContextGenerator().Generate(ctx));
        files.AddRange(new FilterAllowlistGenerator().Generate(ctx));

        var compilation = Compile(files.Select(f => f.Content));
        var errors = compilation.GetDiagnostics()
            .Where(d => d.Severity == DiagnosticSeverity.Error)
            .Select(d => d.ToString())
            .ToList();
        Assert.Empty(errors);

        using var stream = new MemoryStream();
        var emit = compilation.Emit(stream);
        Assert.True(emit.Success, string.Join('\n', emit.Diagnostics));
        var assembly = Assembly.Load(stream.ToArray());

        var payload = JsonNode.Parse(File.ReadAllText(Path.Combine(Corpus, "payload.json")))!.AsObject();
        var envJson = payload["ApiEnvelope"]!.AsObject();
        var recJson = payload["ApiRecord"]!.AsObject();
        var expectedCols = payload["expectedColumns"]!.AsObject();

        // Read and write JSON on ApiEnvelope.
        var envType = assembly.GetType("Acme.JsonName.ApiEnvelope", throwOnError: true)!;
        var envObj = JsonSerializer.Deserialize(envJson.ToJsonString(), envType, WireJsonOptions)!;
        var envRoundTrip = JsonNode.Parse(JsonSerializer.Serialize(envObj, envType, WireJsonOptions))!.AsObject();
        Assert.True(JsonNode.DeepEquals(envJson, envRoundTrip),
            $"ApiEnvelope JSON round-trip mismatch:\nexpected: {envJson.ToJsonString()}\nactual:   {envRoundTrip.ToJsonString()}");

        // Read and write JSON on ApiRecord (including inherited created_at).
        var recType = assembly.GetType("Acme.JsonName.ApiRecord", throwOnError: true)!;
        var recObj = JsonSerializer.Deserialize(recJson.ToJsonString(), recType, WireJsonOptions)!;
        var recRoundTrip = JsonNode.Parse(JsonSerializer.Serialize(recObj, recType, WireJsonOptions))!.AsObject();
        Assert.True(JsonNode.DeepEquals(recJson, recRoundTrip),
            $"ApiRecord JSON round-trip mismatch:\nexpected: {recJson.ToJsonString()}\nactual:   {recRoundTrip.ToJsonString()}");

        // Database columns stay derived from model field names (or @column), never @jsonName.
        var recNamesType = assembly.GetType("Acme.JsonName.ApiRecordNames", throwOnError: true)!;
        var colsByField = (IReadOnlyDictionary<string, string>)recNamesType.GetField("ColumnsByField")!.GetValue(null)!;
        foreach (var kv in expectedCols)
        {
            Assert.Equal(kv.Value!.GetValue<string>(), colsByField[kv.Key]);
        }

        // Filter and sort allowlists use @jsonName.
        var filterType = assembly.GetType("Acme.JsonName.ApiRecordFilterAllowlist", throwOnError: true)!;
        var opsByField = (System.Collections.IDictionary)filterType.GetField("OpsByField")!.GetValue(null)!;
        foreach (var f in payload["expectedFilterFields"]!.AsArray())
        {
            Assert.True(opsByField.Contains(f!.GetValue<string>()), $"missing filter field {f}");
        }
        var sortFields = (System.Collections.IDictionary)filterType.GetField("Sort")!.GetValue(null)!;
        foreach (var s in payload["expectedSortFields"]!.AsArray())
        {
            Assert.True(sortFields.Contains(s!.GetValue<string>()), $"missing sort field {s}");
        }
    }

    [Fact]
    public void Rejects_duplicate_json_names_at_load_naming_both_fields()
    {
        var collisionPath = Path.Combine(Corpus, "collisions", "duplicate-json-name.json");
        var loaded = new MetaDataLoader().Load([new InMemoryStringSource(File.ReadAllText(collisionPath), id: "duplicate-json-name.json")]);
        var err = Assert.Single(loaded.Errors, e => e.Code == ErrorCode.ERR_JSON_NAME_COLLISION);
        Assert.Contains("code", err.Message);
        Assert.Contains("statusCode", err.Message);
    }
}

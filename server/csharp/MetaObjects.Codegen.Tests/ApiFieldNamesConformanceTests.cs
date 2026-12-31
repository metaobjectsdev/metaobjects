// ApiFieldNamesConformanceTests — C# lane of fixtures/api-field-names-conformance:
// loads, generates (Names, Entity, DbContext, FilterAllowlist), compiles with Roslyn,
// checks database column names, round-trips JSON preserving original wire names,
// and refuses post-escape property collisions naming both fields.

using System.Reflection;
using System.Text.Json;
using System.Text.Json.Nodes;
using MetaObjects.Codegen.Generators;
using MetaObjects.Loader;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Xunit;

namespace MetaObjects.Codegen.Tests;

public class ApiFieldNamesConformanceTests
{
    private static readonly string Corpus = Path.Combine(CorpusPaths.RepoRoot(), "fixtures", "api-field-names-conformance");

    private static readonly JsonSerializerOptions WireJsonOptions = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
    };

    private static CSharpCompilation Compile(IEnumerable<string> sources) => CSharpCompilation.Create(
        "api_field_names_" + Guid.NewGuid().ToString("N"),
        sources.Select(s => CSharpSyntaxTree.ParseText(s, new CSharpParseOptions(LanguageVersion.CSharp12))),
        DbContextCompileTests.BuildReferences(),
        new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary));

    [Fact]
    public void Loads_generates_compiles_and_round_trips_original_wire_names()
    {
        var modelPath = Path.Combine(Corpus, "model", "meta.api-fields.json");
        var loaded = new MetaDataLoader().Load([new InMemoryStringSource(File.ReadAllText(modelPath), id: "meta.api-fields.json")]);
        Assert.Empty(loaded.Errors.Select(e => $"{e.Code}: {e.Message}"));

        var config = new GenConfig { OutDir = "/unused", OutputLayout = OutputLayout.Package, Namespace = "Acme.Api" };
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
        var itemJson = payload["Item"]!.AsObject();
        var recordJson = payload["Record"]!.AsObject();
        var expectedCols = payload["expectedColumns"]!.AsObject();

        // Value object Item (including _links, item -> Item_, and all reserved words)
        var itemType = assembly.GetType("Acme.Api.Item", throwOnError: true)!;
        var itemObj = JsonSerializer.Deserialize(itemJson.ToJsonString(), itemType, WireJsonOptions)!;
        var itemRoundTrip = JsonNode.Parse(JsonSerializer.Serialize(itemObj, itemType, WireJsonOptions))!.AsObject();
        Assert.True(JsonNode.DeepEquals(itemJson, itemRoundTrip),
            $"Item JSON round-trip mismatch:\nexpected: {itemJson.ToJsonString()}\nactual:   {itemRoundTrip.ToJsonString()}");

        // Stored entity Record (including _links, record -> Record_, and all reserved words)
        var recordType = assembly.GetType("Acme.Api.Record", throwOnError: true)!;
        var recordObj = JsonSerializer.Deserialize(recordJson.ToJsonString(), recordType, WireJsonOptions)!;
        var recordRoundTrip = JsonNode.Parse(JsonSerializer.Serialize(recordObj, recordType, WireJsonOptions))!.AsObject();
        Assert.True(JsonNode.DeepEquals(recordJson, recordRoundTrip),
            $"Record JSON round-trip mismatch:\nexpected: {recordJson.ToJsonString()}\nactual:   {recordRoundTrip.ToJsonString()}");

        // Database columns stay as written.
        var recordNamesType = assembly.GetType("Acme.Api.RecordNames", throwOnError: true)!;
        var colsByField = (IReadOnlyDictionary<string, string>)recordNamesType.GetField("ColumnsByField")!.GetValue(null)!;
        foreach (var kv in expectedCols)
        {
            Assert.Equal(kv.Value!.GetValue<string>(), colsByField[kv.Key]);
        }
        Proof.Case("api-field-names-conformance/payload");
    }

    [Fact]
    public void Refuses_post_escape_member_collision_naming_both_fields()
    {
        var collisionPath = Path.Combine(Corpus, "collisions", "same-as-class-collision.json");
        var loaded = new MetaDataLoader().Load([new InMemoryStringSource(File.ReadAllText(collisionPath), id: "same-as-class-collision.json")]);
        Assert.Empty(loaded.Errors);

        var ctx = new GenContext
        {
            Entities = loaded.Root.Objects().ToList(),
            Root = loaded.Root,
            Config = new GenConfig { OutDir = "/unused", OutputLayout = OutputLayout.Package },
        };

        var ex = Assert.Throws<ModelRefusedException>(() => new EntityGenerator().Generate(ctx).ToList());
        Assert.Contains("\"item\"", ex.Message);
        Assert.Contains("\"item_\"", ex.Message);
        Assert.Contains("property \"Item_\"", ex.Message);
        Assert.Contains(
            "Rename one if the names are yours. If they come from an outside API, rename one field in the model and set @jsonName on it to keep its JSON name.",
            ex.Message);
    }
}

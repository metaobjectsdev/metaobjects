// FullNameConformanceTests — C# lane of fixtures/full-name-conformance: every object's generated
// names file carries the object's own full name, and a renamed object breaks the code that used it.

using System.Reflection;
using System.Text.Json;
using MetaObjects.Codegen.Generators;
using MetaObjects.Loader;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Xunit;

namespace MetaObjects.Codegen.Tests;

public class FullNameConformanceTests
{
    private sealed record Expected(
        string FullName, string Name, string Package, string SubType, string Form, string? Physical, string[] Fields);

    private static readonly string Corpus = Path.Combine(CorpusPaths.RepoRoot(), "fixtures", "full-name-conformance");

    private static readonly JsonElement ExpectedJson =
        JsonDocument.Parse(File.ReadAllText(Path.Combine(Corpus, "expected.json"))).RootElement;

    private static readonly Expected[] Objects = ExpectedJson.GetProperty("objects")
        .Deserialize<Expected[]>(new JsonSerializerOptions(JsonSerializerDefaults.Web))!;

    private static readonly GenConfig Packages = new() { OutDir = "/unused", OutputLayout = OutputLayout.Package };

    private static (List<EmittedFile> Files, List<string> Warnings) Generate(
        GenConfig config, Func<string, string>? edit = null, NamesGenerator? generator = null)
    {
        var sources = Directory.GetFiles(Path.Combine(Corpus, "model")).OrderBy(p => p, StringComparer.Ordinal)
            .Select(p => new InMemoryStringSource((edit ?? (s => s))(File.ReadAllText(p)), id: Path.GetFileName(p)));
        var loaded = new MetaDataLoader().Load([.. sources]);
        Assert.Empty(loaded.Errors.Select(e => $"{e.Code}: {e.Message}"));
        var warnings = new List<string>();
        var ctx = new GenContext
        {
            Entities = loaded.Root.Objects().Where(o => !o.IsReport()).ToList(),
            Root = loaded.Root, Config = config, Warn = warnings.Add,
        };
        return ((generator ?? new NamesGenerator()).Generate(ctx).ToList(), warnings);
    }

    private static string PathOf(string fullName) => fullName.Replace("::", "/") + "Names.g.cs";

    private static CSharpCompilation Compile(IEnumerable<string> sources) => CSharpCompilation.Create(
        "full_names_" + Guid.NewGuid().ToString("N"),
        sources.Select(s => CSharpSyntaxTree.ParseText(s, new CSharpParseOptions(LanguageVersion.CSharp12))),
        DbContextCompileTests.BuildReferences(),
        new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary));

    private static List<string> Errors(CSharpCompilation compilation) => compilation.GetDiagnostics()
        .Where(d => d.Severity >= DiagnosticSeverity.Warning).Select(d => d.GetMessage()).ToList();

    [Fact]
    public void Every_object_names_itself()
    {
        var (files, warnings) = Generate(Packages);
        Assert.Empty(warnings);
        // Exactly one file per listed object, so an object the corpus says has no file has none.
        Assert.Equal(Objects.Select(o => PathOf(o.FullName)).Order(StringComparer.Ordinal),
            files.Select(f => f.Path).Order(StringComparer.Ordinal));

        var compilation = Compile(files.Select(f => f.Content));
        Assert.Empty(Errors(compilation));
        using var stream = new MemoryStream();
        Assert.True(compilation.Emit(stream).Success);
        var assembly = Assembly.Load(stream.ToArray());

        foreach (var o in Objects)
        {
            var ns = string.Join('.', o.Package.Split("::").Select(CSharpNaming.Pascal));
            var type = assembly.GetType($"{ns}.{o.Name}Names", throwOnError: true)!;
            const BindingFlags declared = BindingFlags.Public | BindingFlags.Static | BindingFlags.DeclaredOnly;
            var own = type.GetFields(declared).Where(f => f.IsLiteral)
                .ToDictionary(f => f.Name, f => (string)f.GetRawConstantValue()!);
            var all = type.GetFields(BindingFlags.Public | BindingFlags.Static | BindingFlags.FlattenHierarchy)
                .Where(f => f.IsLiteral).Select(f => f.Name).ToHashSet();

            Assert.Equal(o.Name, own["Name"]);
            Assert.Equal(o.FullName, own["FullName"]);
            Assert.Equal(o.SubType, own["SubType"]);
            foreach (var field in o.Fields) Assert.Contains($"{CSharpNaming.Pascal(field)}Field", all);
            if (o.Form == "names")
            {
                // Only what is true of an object with no table: no empty source, column or key member.
                Assert.Equal(
                    o.Fields.Select(f => $"{CSharpNaming.Pascal(f)}Field").Concat(["Type", "SubType", "Name", "FullName"]).Order(),
                    own.Keys.Order());
                Assert.Null(type.GetField("ColumnsByField"));
            }
            else if (o.Form == "fragment")
            {
                Assert.DoesNotContain(all, name => name.StartsWith("Source", StringComparison.Ordinal));
            }
            else
            {
                Assert.Contains(o.Physical, own.Where(m => m.Key.StartsWith("SourcePrimary", StringComparison.Ordinal)).Select(m => m.Value));
            }
        }
        Proof.Case("full-name-conformance/expected");
    }

    [Fact]
    public void Renaming_an_object_breaks_code_that_used_its_constant()
    {
        const string consumer = """
            public static class Consumer
            {
                public static readonly string[] Used =
                    [Acme.Shipping.ShipmentNames.FullName, Acme.Shipping.AddressNames.FullName];
            }
            """;
        List<string> ErrorsWith(Func<string, string>? edit) =>
            Errors(Compile(Generate(Packages, edit).Files.Select(f => f.Content).Append(consumer)));

        Assert.Empty(ErrorsWith(null));
        var renamed = ErrorsWith(s => s
            .Replace("\"Shipment\"", "\"Consignment\"").Replace("\"Shipment.", "\"Consignment.")
            .Replace("\"Address\"", "\"PostalAddress\""));
        Assert.Contains(renamed, m => m.Contains("ShipmentNames"));
        Assert.Contains(renamed, m => m.Contains("AddressNames"));
    }

    [Fact]
    public void Two_value_objects_with_one_short_name_in_one_place_warn_and_neither_overwrites_the_other()
    {
        var generator = new NamesGenerator { Include = o => o.Name == "Address" };
        var (files, warnings) = Generate(new GenConfig { OutDir = "/unused", Namespace = "Acme.Generated" }, generator: generator);
        Assert.Equal("AddressNames.g.cs", Assert.Single(files).Path);
        var warning = Assert.Single(warnings);
        Assert.Contains("acme::shipping::", warning);
        Assert.Contains("csharp.outputLayout", warning);
    }

    [Fact]
    public void An_object_that_is_itself_called_AddressNames_keeps_its_name()
    {
        // The value object's class would be generated under the name of the other object's class.
        var generator = new NamesGenerator { Include = o => o.Name == "Address" };
        var (files, warnings) = Generate(Packages, s => s.Replace("\"ReturnLabel\"", "\"AddressNames\""), generator);
        Assert.Equal("acme/shipping/returns/AddressNames.g.cs", Assert.Single(files).Path);
        Assert.Contains("acme::shipping::AddressNames already gives the name", Assert.Single(warnings));
    }

    [Fact]
    public void A_concrete_value_object_a_stored_object_extends_keeps_its_columns_whatever_the_entry_includes()
    {
        const string model = """
            { "metadata.root": { "package": "acme::probe", "children": [
              { "object.value": { "name": "Audit", "children": [ { "field.string": { "name": "createdBy" } } ] } },
              { "object.entity": { "name": "Order", "extends": "Audit", "children": [
                { "source.rdb": { "@table": "orders" } },
                { "field.long": { "name": "id" } },
                { "identity.primary": { "name": "pk", "@fields": "id" } } ] } } ] } }
            """;
        var loaded = new MetaDataLoader().Load([new InMemoryStringSource(model, id: "probe.json")]);
        Assert.Empty(loaded.Errors);
        var ctx = new GenContext { Entities = loaded.Root.Objects(), Root = loaded.Root, Config = Packages };
        string Audit(NamesGenerator g) => g.Generate(ctx).Single(f => f.Path.EndsWith("AuditNames.g.cs")).Content;

        var whole = Audit(new NamesGenerator());
        Assert.Contains("CreatedByColumn = \"created_by\";", whole);
        Assert.Equal(whole, Audit(new NamesGenerator { Include = o => o.Name == "Audit" }));
    }
}

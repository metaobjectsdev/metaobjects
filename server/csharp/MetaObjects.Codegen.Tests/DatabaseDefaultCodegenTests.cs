// What the generated C# does with a starting value the DATABASE works out (@dbDefault, and the few old
// spellings of @default) against one that is plain text. The stored value is proven on a live Postgres by
// EfModelGapsTests; this pins the emission.

using MetaObjects.Codegen;
using MetaObjects.Codegen.Generators;
using MetaObjects.Loader;
using Xunit;

namespace MetaObjects.Codegen.Tests;

public class DatabaseDefaultCodegenTests
{
    private const string Model = """
    { "metadata.root": { "package": "acme::defaults", "children": [
      { "object.entity": { "name": "Doc", "children": [
        { "source.rdb":      { "@table": "docs" } },
        { "field.long":      { "name": "id" } },
        { "field.string":    { "name": "title", "@required": true, "@maxLength": 40, "@default": "Untitled()" } },
        { "field.timestamp": { "name": "madeAt", "@required": true, "@dbDefault": "CURRENT_TIMESTAMP(3)" } },
        { "field.int":       { "name": "rank", "@required": true, "@dbDefault": "1 + 1" } },
        { "field.string":    { "name": "slug", "@dbDefault": "md5(\"x\")" } },
        { "field.enum":      { "name": "stage", "@values": ["Draft", "Live"], "@required": true, "@dbDefault": "lower('Draft')" } },
        { "field.timestamp": { "name": "oldAt", "@required": true, "@default": "now()" } },
        { "field.string":    { "name": "owner", "@required": true, "@maxLength": 40 } },
        { "identity.primary": { "@fields": "id", "@generation": "increment" } }
      ]}}
    ]}}
    """;

    private static string Emit(IGenerator generator, string file)
    {
        var r = new MetaDataLoader().Load([new InMemoryStringSource(Model, id: "input.json")]);
        Assert.Empty(r.Errors);
        var ctx = new GenContext
        {
            Entities = r.Root.Objects(),
            Root = r.Root,
            Config = new GenConfig { OutDir = "/tmp", Namespace = "Acme.Generated" },
        };
        return generator.Generate(ctx).Single(f => f.Path == file).Content;
    }

    [Fact]
    public void Text_that_looks_like_a_call_is_the_propertys_first_value()
    {
        Assert.Contains("Title { get; set; } = \"Untitled()\";", Emit(new EntityGenerator(), "Doc.g.cs"));
        var context = Emit(new DbContextGenerator(), "AppDbContext.g.cs");
        Assert.Contains("HasDefaultValue(\"Untitled()\")", context);
        Assert.DoesNotContain("HasDefaultValueSql(\"Untitled()\")", context);
    }

    [Fact]
    public void A_database_filled_property_can_say_not_supplied()
    {
        // Non-null int/DateTime could not tell "0 on purpose" from "not supplied", so EF would hand a
        // deliberate 0 to the database. The nullable property can, and .IsRequired() keeps the column NOT NULL.
        var entity = Emit(new EntityGenerator(), "Doc.g.cs");
        Assert.Matches(@"\? MadeAt \{ get; set; \}", entity);
        Assert.Contains("int? Rank { get; set; }", entity);
        Assert.Matches(@"\? Stage \{ get; set; \}", entity);
        // The old spelling keeps the property type it has always had.
        Assert.DoesNotMatch(@"\? OldAt \{ get; set; \}", entity);
    }

    [Fact]
    public void The_expression_reaches_the_ef_model_as_written()
    {
        var context = Emit(new DbContextGenerator(), "AppDbContext.g.cs");
        Assert.Contains("HasDefaultValueSql(\"CURRENT_TIMESTAMP(3)\")", context);
        Assert.Contains("HasDefaultValueSql(\"1 + 1\")", context);
        Assert.Contains("HasDefaultValueSql(\"md5(\\\"x\\\")\")", context);
        Assert.Contains("HasDefaultValueSql(\"lower('Draft')\")", context);
        Assert.Contains("HasDefaultValueSql(\"now()\")", context);
        var rank = context.Split('\n').Single(l => l.Contains("HasDefaultValueSql(\"1 + 1\")"));
        Assert.Contains(".IsRequired()", rank);
        var slug = context.Split('\n').Single(l => l.Contains("HasDefaultValueSql(\"md5("));
        Assert.DoesNotContain(".IsRequired()", slug);
    }

    [Fact]
    public void A_create_does_not_ask_for_a_value_the_database_fills()
    {
        var src = Emit(new RoutesGenerator(), "DocRoutes.g.cs");
        var req = src[src.IndexOf("foreach (var __req in", StringComparison.Ordinal)..];
        req = req[..req.IndexOf('\n')];
        Assert.Contains("\"owner\"", req);
        foreach (var filled in new[] { "madeAt", "rank", "stage", "oldAt" }) Assert.DoesNotContain($"\"{filled}\"", req);
    }
}

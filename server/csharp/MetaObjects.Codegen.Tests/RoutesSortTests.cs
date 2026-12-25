using MetaObjects.Loader;
using MetaObjects.Meta;
using MetaObjects.Codegen.Generators;
using Xunit;

namespace MetaObjects.Codegen.Tests;

/// <summary><c>RoutesGenerator.Sort</c>: every scalar field by default, only the marked ones under Declared.</summary>
public sealed class RoutesSortTests
{
    private const string Orders = """
    { "metadata.root": { "package": "acme", "children": [
      { "object.entity": { "name": "Order", "children": [
        { "source.rdb": { "@table": "orders" } },
        { "field.long":   { "name": "id" } },
        { "field.string": { "name": "code", "@filterable": true } },
        { "field.int":    { "name": "rank", "@sortable": true } },
        { "field.string": { "name": "memo", "@filterable": true, "@sortable": false } },
        { "field.string": { "name": "region" } },
        { "field.enum":   { "name": "state", "@values": ["OPEN", "DONE"], "@sortable": true } },
        { "field.string": { "name": "secret", "@sortable": true, "children": [ { "view.password": {} } ] } },
        { "identity.primary": { "@fields": "id" } }
      ]}}
    ]}}
    """;

    private const string Unmarked = """
    { "metadata.root": { "package": "acme", "children": [
      { "object.entity": { "name": "Note", "children": [
        { "source.rdb": { "@table": "notes" } },
        { "field.long":   { "name": "id" } },
        { "field.string": { "name": "body" } },
        { "identity.primary": { "@fields": "id" } }
      ]}}
    ]}}
    """;

    private const string Hierarchy = """
    { "metadata.root": { "package": "acme", "children": [
      { "object.entity": { "name": "Pay", "@discriminator": "kind", "children": [
        { "source.rdb": { "@table": "pays" } },
        { "field.long":   { "name": "id" } },
        { "field.enum":   { "name": "kind", "@values": ["CARD"] } },
        { "field.string": { "name": "ref", "@filterable": true } },
        { "field.string": { "name": "note" } },
        { "identity.primary": { "@fields": "id" } }
      ]}},
      { "object.entity": { "name": "Card", "extends": "Pay", "@discriminatorValue": "CARD", "children": [
        { "field.string": { "name": "brand", "@sortable": true } },
        { "field.string": { "name": "holder" } }
      ]}}
    ]}}
    """;

    private static string Routes(string model, RoutesGenerator gen)
    {
        var load = new MetaDataLoader().Load([new InMemoryStringSource(model, id: "model.json")]);
        Assert.Empty(load.Errors);
        var ctx = new GenContext
        {
            Entities = load.Root.Objects(),
            Root = load.Root,
            Config = new GenConfig { OutDir = "/unused", Namespace = "Acme" },
        };
        return Assert.Single(gen.Generate(ctx)).Content;
    }

    // The keys of one emitted sort-rules dictionary, in order.
    private static string[] Keys(string routes, string name)
    {
        var from = routes.IndexOf($" {name} = new(", StringComparison.Ordinal);
        Assert.True(from >= 0, $"no {name} in:\n{routes}");
        var body = routes[from..routes.IndexOf("};", from, StringComparison.Ordinal)];
        return System.Text.RegularExpressions.Regex.Matches(body, "\\[\"(\\w+)\"\\]").Select(m => m.Groups[1].Value).ToArray();
    }

    private static RoutesGenerator Declared => new() { Sort = RoutesSort.Declared };

    [Fact]
    public void By_default_every_scalar_field_sorts() =>
        Assert.Equal(["Id", "Code", "Rank", "Memo", "Region"], Keys(Routes(Orders, new RoutesGenerator()), "SortRules"));

    [Fact]
    public void Declared_keeps_the_marked_fields_and_never_a_credential()
    {
        var routes = Routes(Orders, Declared);
        Assert.Equal(["Code", "Rank", "State"], Keys(routes, "SortRules"));
        Assert.Contains("\"State\" => ", routes);        // each accepted key has a sort arm
        Assert.DoesNotContain("\"Region\" => ", routes);
    }

    [Fact]
    public void Declared_with_nothing_marked_accepts_no_sort() =>
        Assert.Empty(Keys(Routes(Unmarked, Declared), "SortRules"));

    [Fact]
    public void Declared_covers_a_single_table_base_and_each_subtype()
    {
        var routes = Routes(Hierarchy, Declared);
        Assert.Equal(["Ref"], Keys(routes, "SortRules"));
        Assert.Equal(["Brand", "Ref"], Keys(routes, "CardSortRules").Order());

        var wide = Routes(Hierarchy, new RoutesGenerator());
        Assert.Equal(["Id", "Ref", "Note"], Keys(wide, "SortRules"));
        Assert.Contains("Holder", Keys(wide, "CardSortRules"));
    }
}

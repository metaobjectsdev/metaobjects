// `@renamedFrom` (ADR-0076): the grammar of an old name, and a project's own marked attribute.
// The load checks are the *renamed-from-* fixtures in fixtures/conformance.

using MetaObjects.Core.Renames;
using MetaObjects.Loader;
using Xunit;

namespace MetaObjects.Conformance.Tests;

public class RenamedFromTests
{
    [Fact]
    public void ParseOldNames_splits_names_at_commas_and_parts_at_dots()
    {
        var names = RenamedFrom.ParseOldNames("public.customers.email ,  crm.clients.mail")!;
        Assert.Equal(new[] { "public.customers.email", "crm.clients.mail" }, names.Select(n => string.Join('.', n)));
        Assert.All(names, n => Assert.Equal(3, n.Count));
    }

    [Fact]
    public void ParseOldNames_keeps_dots_commas_spaces_and_doubled_quotes_in_a_quoted_part()
    {
        var names = RenamedFrom.ParseOldNames("public.\"a.b, c\".\"say \"\"hi\"\"\"")!;
        Assert.Equal(new[] { "public", "a.b, c", "say \"hi\"" }, Assert.Single(names));
    }

    [Theory]
    [InlineData("")]
    [InlineData(" ")]
    [InlineData("a,")]
    [InlineData(",a")]
    [InlineData("a..b")]
    [InlineData(".a")]
    [InlineData("a.\"b")]
    [InlineData("a.\"b\"c")]
    [InlineData("a.b\"c\"")]
    [InlineData("\"\"")]
    public void ParseOldNames_refuses(string text) => Assert.Null(RenamedFrom.ParseOldNames(text));

    [Theory]
    [InlineData("public", "customers")]
    [InlineData("a.b", "c,d")]
    [InlineData("q\"q", " x ")]
    public void FormatOldName_writes_what_ParseOldNames_reads_back(string first, string second)
    {
        var parts = new[] { first, second };
        Assert.Equal(parts, Assert.Single(RenamedFrom.ParseOldNames(RenamedFrom.FormatOldName(parts))!));
    }

    private static LoadResult Load(string renamedFrom)
    {
        var registry = Provider.ComposeRegistry([.. CoreTypes.LibraryProviders, new ExampleMarkedNameProvider()]);
        string json = $$"""
            { "metadata.root": { "package": "acme", "children": [
              { "object.entity": { "name": "Order", "children": [
                { "source.topic": { "@topic": "orders-v2", "@renamedFrom": {{renamedFrom}} } },
                { "field.string": { "name": "id" } }
              ] } }
            ] } }
            """;
        return new MetaDataLoader(registry).Load([new InMemoryStringSource(json, "meta.acme.json")]);
    }

    [Fact]
    public void A_project_provider_marks_its_own_attribute() =>
        Assert.Empty(Load("""{ "topic": "orders" }""").Errors);

    [Fact]
    public void An_unmarked_key_is_refused_with_the_legal_keys()
    {
        var error = Assert.Single(Load("""{ "column": "orders" }""").Errors);
        Assert.Equal(ErrorCode.ERR_BAD_ATTR_VALUE, error.Code);
        Assert.Equal(
            "source.topic of 'acme::Order' attribute '@renamedFrom' has the key 'column', which is not a name of this item. Legal keys: topic.",
            error.Message);
    }
}

using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using MetaObjects.AspNetCore;
using Xunit;

namespace MetaObjects.Codegen.Tests;

public sealed class EfCoreFilterDispatchTests
{
    private enum Status
    {
        Draft,
        Live,
        Gone,
    }

    private sealed class Item
    {
        public long Id { get; set; }
        public string Sku { get; set; } = "";
        public int Stock { get; set; }
        public int? Score { get; set; }
        public string? Notes { get; set; }
        public Status? State { get; set; }
    }

    private static readonly IReadOnlyDictionary<string, FilterFieldRule> Rules =
        new Dictionary<string, FilterFieldRule>(StringComparer.Ordinal)
        {
            ["sku"] = new FilterFieldRule(FilterValueKind.String, "eq", "ne", "in", "like") { LeadingWildcard = true },
            ["stock"] = new FilterFieldRule(FilterValueKind.Number, "eq", "ne", "gt", "gte", "lt", "lte", "in") { Integer = true },
            ["score"] = new FilterFieldRule(FilterValueKind.Number, "eq", "in", "isNull") { Integer = true },
            ["notes"] = new FilterFieldRule(FilterValueKind.String, "eq", "in", "like", "isNull") { LeadingWildcard = true },
            ["state"] = new FilterFieldRule(FilterValueKind.String, "eq", "in", "isNull") { EnumValues = new[] { "Draft", "Live", "Gone" } },
        };

    private static readonly MethodInfo LikeMatchesMethod =
        typeof(EfCoreFilterDispatch).GetMethod("LikeMatches", BindingFlags.NonPublic | BindingFlags.Static)!;

    private static bool InvokeLikeMatches(string value, string pattern) =>
        (bool)LikeMatchesMethod.Invoke(null, new object[] { value, pattern })!;

    [Theory]
    [InlineData("%abc", "%c", true)]
    [InlineData("%abc", "%abc", true)]
    [InlineData("%abc", "%a%", true)]
    [InlineData("%abc", "%d", false)]
    [InlineData("LIVE", "%iv%", true)]
    [InlineData("a_c", "A_C", true)]
    [InlineData("abc", "a_c", true)]
    [InlineData("ac", "a_c", false)]
    [InlineData("A_10", @"A\_1%", true)]
    [InlineData("AX10", @"A\_1%", false)]
    [InlineData("100%Pure", @"100\%%", true)]
    [InlineData("1000Pure", @"100\%%", false)]
    [InlineData("%off-deal", @"\%off%", true)]
    [InlineData("xoff-deal", @"\%off%", false)]
    [InlineData(@"a\b", @"a\\b", true)]
    [InlineData(@"a\_b", @"a\\\_b", true)]
    [InlineData(@"a\xb", @"a\\\_b", false)]
    [InlineData(@"a\xb", @"a\\_b", true)]
    [InlineData(@"a\xb", @"a\xb", true)]
    [InlineData("axb", @"a\xb", false)]
    [InlineData(@"end\", @"end\", true)]
    public void LikeMatches_handles_literal_percent_in_value_and_wildcards(string value, string pattern, bool expected)
    {
        Assert.Equal(expected, InvokeLikeMatches(value, pattern));
    }

    [Theory]
    [InlineData(@"A\_1%", @"A\_1%")]
    [InlineData(@"\%off%", @"\%off%")]
    [InlineData(@"a\\b", @"a\\b")]
    [InlineData(@"a\xb", @"a\\xb")]
    [InlineData(@"end\", @"end\\")]
    public void NormalizeLikePattern_doubles_only_non_escaping_backslashes(string input, string expected)
    {
        Assert.Equal(expected, EfCoreFilterDispatch.NormalizeLikePattern(input));
    }

    [Fact]
    public void Apply_handles_parameterized_scalar_in_like_and_search_filters_in_memory()
    {
        var items = new[]
        {
            new Item { Id = 1, Sku = "SKU-1", Stock = 10, Score = 100, Notes = "alpha", State = Status.Draft },
            new Item { Id = 2, Sku = "SKU-2", Stock = 20, Score = 200, Notes = null, State = Status.Live },
            new Item { Id = 3, Sku = "SKU-3", Stock = 30, Score = null, Notes = "beta", State = null },
        }.AsQueryable();

        var bySku = EfCoreFilterDispatch.Apply(items, new ListQuery(new FilterLeaf("sku", "eq", "SKU-2"), null, null, null, null), Rules).ToList();
        Assert.Equal(new long[] { 2 }, bySku.Select(i => i.Id));

        var byInScore = EfCoreFilterDispatch.Apply(items, new ListQuery(new FilterLeaf("score", "in", new object[] { 100, 300 }), null, null, null, null), Rules).ToList();
        Assert.Equal(new long[] { 1 }, byInScore.Select(i => i.Id));

        var byInNotes = EfCoreFilterDispatch.Apply(items, new ListQuery(new FilterLeaf("notes", "in", new object[] { "alpha", "beta" }), null, null, null, null), Rules).ToList();
        Assert.Equal(new long[] { 1, 3 }, byInNotes.Select(i => i.Id));

        var byInState = EfCoreFilterDispatch.Apply(items, new ListQuery(new FilterLeaf("state", "in", new object[] { "Live", "Gone" }), null, null, null, null), Rules).ToList();
        Assert.Equal(new long[] { 2 }, byInState.Select(i => i.Id));

        var bySearchEnum = EfCoreFilterDispatch.Apply(items, new ListQuery(null, new ListSearch("iv", new[] { "state" }), null, null, null), Rules).ToList();
        Assert.Equal(new long[] { 2 }, bySearchEnum.Select(i => i.Id));
    }

    [Fact]
    public void ListQueryParser_and_Validate_do_not_allow_null_in_numeric_in_list()
    {
        var parsed = ListQueryParser.Parse(
            "?filter[score][in]=100,null",
            Rules,
            new Dictionary<string, SortFieldRule>());
        Assert.NotNull(parsed.Error);
        Assert.Equal("invalid_filter_value", parsed.Error!.Error);

        var err = EfCoreFilterDispatch.Validate<Item>(
            new ListQuery(new FilterLeaf("score", "in", new object?[] { 100, null }), null, null, null, null));
        Assert.NotNull(err);
        Assert.Equal("invalid_filter_value", err!.Error);
    }
}

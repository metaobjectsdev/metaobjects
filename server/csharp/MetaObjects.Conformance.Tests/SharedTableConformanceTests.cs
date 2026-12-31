using System.Text.Json;
using MetaObjects.Loader;
using MetaObjects.Meta;
using Xunit;

namespace MetaObjects.Conformance.Tests;

/// <summary>
/// The shared <c>fixtures/shared-table-conformance/</c> corpus: when an entity that extends a
/// stored entity keeps its rows in the base's table.
/// </summary>
public class SharedTableConformanceTests
{
    private static readonly string CorpusDir = ResolveCorpusDir();

    private static string ResolveCorpusDir()
    {
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        while (dir is not null)
        {
            var candidate = Path.Combine(dir.FullName, "fixtures", "shared-table-conformance");
            if (Directory.Exists(candidate)) return candidate;
            dir = dir.Parent;
        }
        throw new DirectoryNotFoundException(
            "Could not locate fixtures/shared-table-conformance/ by walking up from " + AppContext.BaseDirectory);
    }

    private static JsonElement CaseList() =>
        JsonDocument.Parse(File.ReadAllText(Path.Combine(CorpusDir, "cases.json"))).RootElement.GetProperty("cases");

    public static TheoryData<string> Cases()
    {
        var names = new TheoryData<string>();
        foreach (var c in CaseList().EnumerateArray()) names.Add(c.GetProperty("name").GetString()!);
        return names;
    }

    [Theory]
    [MemberData(nameof(Cases))]
    public void The_extension_shares_the_table_when_the_corpus_says_so(string name)
    {
        var row = CaseList().EnumerateArray().Single(c => c.GetProperty("name").GetString() == name);
        var listing = "{\"metadata.root\": {\"package\": \"acme\", \"children\": [{\"object.entity\": {"
            + "\"name\": \"OrderListing\", \"extends\": \"Order\", \"children\": "
            + row.GetProperty("children").GetRawText() + "}}]}}";
        var result = new MetaDataLoader().Load([
            new InMemoryStringSource(File.ReadAllText(Path.Combine(CorpusDir, "meta.orders.json")), id: "meta.orders.json"),
            new InMemoryStringSource(listing, id: "meta.listing.json"),
        ]);
        Assert.Empty(result.Errors);

        var obj = result.Root.Objects().Single(o => o.Name == "OrderListing");
        Assert.Equal(row.GetProperty("shares").GetBoolean() ? "Order" : null, SharedTable.BaseOf(obj)?.Name);
        Proof.Case($"shared-table-conformance/cases#{name}");
    }
}

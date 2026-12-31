using System.Text.Json;
using MetaObjects.Loader;
using MetaObjects.Meta;
using MetaObjects.Persistence.Db;
using Xunit;

namespace MetaObjects.Conformance.Tests;

/// <summary>
/// The shared <c>fixtures/default-expression-conformance/</c> corpus: which field defaults are plain values,
/// which are SQL expressions the database works out, and which old spellings draw the advisory.
/// </summary>
public class DefaultExpressionConformanceTests
{
    private static readonly string CorpusDir = ResolveCorpusDir();

    private static string ResolveCorpusDir()
    {
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        while (dir is not null)
        {
            var candidate = Path.Combine(dir.FullName, "fixtures", "default-expression-conformance");
            if (Directory.Exists(candidate)) return candidate;
            dir = dir.Parent;
        }
        throw new DirectoryNotFoundException(
            "Could not locate fixtures/default-expression-conformance/ by walking up from " + AppContext.BaseDirectory);
    }

    private static readonly JsonElement Expected =
        JsonDocument.Parse(File.ReadAllText(Path.Combine(CorpusDir, "expected.json"))).RootElement;

    private static readonly Action Proven = Proof.Together("default-expression-conformance/expected", 4);

    private static MetaRoot Load()
    {
        var result = new MetaDataLoader().Load(
            [new InMemoryStringSource(File.ReadAllText(Path.Combine(CorpusDir, "model.json")), id: "model.json")]);
        Assert.Empty(result.Errors);
        return result.Root;
    }

    private static MetaObject Sample(MetaRoot root) => root.Objects().Single(o => o.Name == "Sample");

    [Fact]
    public void The_list_is_the_shared_one()
    {
        Assert.Equal(Expected.GetProperty("spellings").EnumerateArray().Select(e => e.GetString()!), DatabaseDefault.Spellings);
        Proven();
    }

    [Fact]
    public void Every_field_reads_as_the_corpus_says()
    {
        var sample = Sample(Load());
        foreach (var row in Expected.GetProperty("fields").EnumerateArray())
        {
            var name = row.GetProperty("field").GetString()!;
            var field = sample.Fields().Single(f => f.Name == name);
            Assert.Equal((name, row.GetProperty("expression").GetString()), (name, DatabaseDefault.Expression(field)));
            var plain = row.GetProperty("plain");
            Assert.Equal((name, plain.ValueKind == JsonValueKind.Null ? null : plain.ToString()), (name, DatabaseDefault.Plain(field)?.ToString()));
            Assert.Equal((name, row.GetProperty("startingValue").GetBoolean()), (name, DatabaseDefault.HasStartingValue(field)));
        }
        Proven();
    }

    [Fact]
    public void An_expression_is_never_the_value_of_a_new_object()
    {
        var sample = Sample(Load());
        object? Start(string name) => sample.Fields().Single(f => f.Name == name).DefaultValue();
        Assert.Null(Start("nowCall"));
        Assert.Null(Start("randomUuid"));
        Assert.Equal("Untitled()", Start("titleLooksLikeACall"));
        Proven();
    }

    [Fact]
    public void The_advisory_names_each_old_spelling()
    {
        var root = Load();
        var findings = root.ModelRules.Single(r => r.Rule.Id == DefaultIsExpressionRule.RULE_ID).Rule
            .Check(root, null!).ToList();
        Assert.All(findings, f => Assert.Equal(Expected.GetProperty("advisoryCode").GetString(), f.Code));
        Assert.Equal(
            Expected.GetProperty("advisories").EnumerateArray().Select(a => a.GetProperty("message").GetString()!),
            findings.Select(f => f.Message));
        Proven();
    }
}

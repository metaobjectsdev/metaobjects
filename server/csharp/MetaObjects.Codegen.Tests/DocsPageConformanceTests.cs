using System.Text.Json;
using System.Text.Json.Nodes;
using MetaObjects.Codegen.Docs;
using MetaObjects.Codegen.Generators;
using MetaObjects.Loader;
using MetaObjects.Meta;
using Xunit;

namespace MetaObjects.Codegen.Tests;

/// <summary>
/// fixtures/docs-page-conformance/ — the requirement pages and the model-only schema page, one case
/// at a time. In order: the rows each builder reads off the docs view (rows/), the page data (data/),
/// then the bytes the <c>requirements</c> and <c>agent-docs</c> generators write; and the case expects
/// no file this port does not produce, nor the reverse. TypeScript is the source of the expected bytes.
/// </summary>
public sealed class DocsPageConformanceTests
{
    private static string Corpus => Path.Combine(CorpusPaths.RepoRoot(), "fixtures", "docs-page-conformance", "cases");

    public static IEnumerable<object[]> Cases() =>
        Directory.GetDirectories(Corpus).OrderBy(d => d, StringComparer.Ordinal).Select(d => new object[] { Path.GetFileName(d) });

    private static MetaRoot Load(string inputDir)
    {
        var sources = Directory.GetFiles(inputDir, "meta.*.json").OrderBy(f => f, StringComparer.Ordinal)
            .Select(f => (IMetaDataSource)new InMemoryStringSource(File.ReadAllText(f), id: Path.GetFileName(f))).ToList();
        var load = new MetaDataLoader().Load(sources);
        Assert.Empty(load.Errors.Select(e => e.Code + ": " + e.Message));
        return load.Root;
    }

    /// <summary>The case chose a <c>meta migrate</c> dialect: its config sets <c>migrate.dialect</c>.</summary>
    private static string? Dialect(string inputDir)
    {
        var path = Path.Combine(inputDir, ".metaobjects", "config.json");
        if (!File.Exists(path)) return null;
        using var doc = JsonDocument.Parse(File.ReadAllText(path));
        return doc.RootElement.TryGetProperty("migrate", out var m) && m.TryGetProperty("dialect", out var d) ? d.GetString() : null;
    }

    private static JsonNode? Json(object? data) => JsonSerializer.SerializeToNode(data);

    private static void AssertJson(string file, JsonNode? expected, JsonNode? actual) =>
        Assert.True(JsonNode.DeepEquals(expected, actual), $"{file} differs.\nexpected: {expected?.ToJsonString()}\nactual:   {actual?.ToJsonString()}");

    private static Dictionary<string, string> ExpectedFiles(string dir, Func<string, bool> pick) =>
        Directory.Exists(dir)
            ? Directory.GetFiles(dir, "*", SearchOption.AllDirectories)
                .Select(f => Path.GetRelativePath(dir, f).Replace('\\', '/')).Where(pick)
                .ToDictionary(f => f, f => File.ReadAllText(Path.Combine(dir, f)), StringComparer.Ordinal)
            : [];

    [Fact]
    public void The_corpus_is_not_empty() => Assert.NotEmpty(Cases());

    [Theory]
    [MemberData(nameof(Cases))]
    public void Case_rows_data_and_bytes_equal_the_expected_files(string name)
    {
        string caseDir = Path.Combine(Corpus, name);
        string input = Path.Combine(caseDir, "input");
        string expectedDir = Path.Combine(caseDir, "expected");
        var root = Load(input);
        string? dialect = Dialect(input);
        var view = DocsView.Build(root);

        // 1. The rows.
        var rows = DocsViewPages.RequirementRows(view);
        var expectedRows = ExpectedFiles(expectedDir, f => f.StartsWith("rows/", StringComparison.Ordinal));
        Assert.Equal(rows.Count > 0, expectedRows.ContainsKey("rows/requirements.json"));
        if (rows.Count > 0)
            AssertJson("rows/requirements.json", JsonNode.Parse(expectedRows["rows/requirements.json"]), Json(rows.Select(r => r.ToData()).ToList()));
        var schemaRows = DocsViewPages.SchemaRows(view);
        bool hasSchema = DocsViewPages.AgentSchemaData(view, dialect is not null) is not null;
        Assert.Equal(hasSchema, expectedRows.ContainsKey("rows/schema.json"));
        if (hasSchema) AssertJson("rows/schema.json", JsonNode.Parse(expectedRows["rows/schema.json"]), Json(schemaRows));

        // 2. The page data.
        var expectedData = ExpectedFiles(expectedDir, f => f.StartsWith("data/", StringComparison.Ordinal));
        var data = DocsViewPages.PageData(view, dialect is not null).ToList();
        Assert.Equal(expectedData.Keys.OrderBy(k => k, StringComparer.Ordinal).ToList(),
            data.Select(d => "data/" + d.File).OrderBy(k => k, StringComparer.Ordinal).ToList());
        foreach (var (file, page) in data)
            AssertJson("data/" + file, JsonNode.Parse(expectedData["data/" + file]), Json(page));

        // 3. The bytes, through the generators.
        var ctx = new GenContext
        {
            Entities = root.Objects(),
            Root = root,
            Config = new GenConfig { OutDir = "/tmp", Namespace = "Acme", Dialect = dialect },
        };
        var written = new RequirementsGenerator().Generate(ctx).Concat(new AgentDocsGenerator().Generate(ctx))
            .ToDictionary(f => f.Path, f => f.Content, StringComparer.Ordinal);
        var expectedPages = ExpectedFiles(expectedDir, f => !f.StartsWith("rows/", StringComparison.Ordinal) && !f.StartsWith("data/", StringComparison.Ordinal));
        Assert.Equal(expectedPages.Keys.OrderBy(k => k, StringComparer.Ordinal).ToList(), written.Keys.OrderBy(k => k, StringComparer.Ordinal).ToList());
        foreach (var (path, content) in expectedPages)
            Assert.True(content == written[path], $"bytes differ for {path}");
        Proof.File(caseDir);
    }

    // SubDir names the directory the agent pages land in, in place of agent/, as TypeScript's
    // agentDocsFile({ subDir }), Python's sub_dir and Rust's subDir do: "llm" writes llm/schema.md,
    // never llm/agent/schema.md.
    [Fact]
    public void SubDirReplacesTheAgentDirectory()
    {
        string input = Path.Combine(Corpus, "ledger-and-claims", "input");
        var root = Load(input);
        var ctx = new GenContext
        {
            Entities = root.Objects(),
            Root = root,
            Config = new GenConfig { OutDir = "/tmp", Namespace = "Acme", Dialect = Dialect(input) },
        };
        var expected = new AgentDocsGenerator().Generate(ctx)
            .Select(f => "llm/" + f.Path["agent/".Length..]).OrderBy(p => p, StringComparer.Ordinal).ToList();
        Assert.NotEmpty(expected);
        Assert.Equal(expected, new AgentDocsGenerator { SubDir = "llm" }.Generate(ctx)
            .Select(f => f.Path).OrderBy(p => p, StringComparer.Ordinal).ToList());
    }
}

// FR-044 — what the reporting vocabulary generates in C#, and what it does not.
//
// `dimension.*`, `measure.*` and `segment.*` generate nothing. A report generates its names
// file (`names`) and nothing else, with ONE exception: a report that declares a read-only `source.rdb @kind: view`
// is a database view. C# reads it through a generated keyless row class and its
// `HasNoKey().ToView(...)` mapping plus a DbSet (Plan 2), and serves it through a filter
// allowlist and a read-only routes file (Plan 3). So:
//
//   - a SOURCELESS report (`ProgramEngagement`, `DailyRevenue`, and `ProgramCatalogue`,
//     which declares `@spine` and lists a dimension reached by `@via`) stays inert in every
//     registered generator but `names` and in the api docs, as does a measure `@default`
//     (`avgDaysPerStarter`);
//   - the VIEW-BACKED report (`StoreTotals`) adds its row class, its filter allowlist,
//     its routes file and its names file, exactly its lines in AppDbContext.g.cs, one unit
//     in the api docs, and nothing in any other generator.
//
// The model pair is fixtures/codegen-noop/reporting/{with,without}, shared with the other
// four ports' copies of this test.
//
// Runs through CodegenRunner.Run — the path `dotnet meta gen` takes — not a hand-built
// GenContext, because the report skip lives at the runner's entity-set choke point.

using MetaObjects.Codegen;
using MetaObjects.Codegen.ApiDocs;
using MetaObjects.Loader;
using MetaObjects.Meta;
using Xunit;

namespace MetaObjects.Codegen.Tests;

public class ReportingInertTests
{
    private static readonly Action Proven =
        Proof.Together("codegen-noop/reporting", 7 + ((System.Collections.IEnumerable)GeneratorNames()).Cast<object>().Count());

    /// <summary>The with-model's reports that declare no source: inert in every generator but <c>names</c>.</summary>
    private static readonly string[] SourcelessReports = ["ProgramEngagement", "DailyRevenue", "ProgramCatalogue"];

    private static string Model(string variant) =>
        Path.Combine(CorpusPaths.RepoRoot(), "fixtures", "codegen-noop", "reporting", variant, "meta.shop.json");

    private static MetaRoot Load(string variant)
    {
        var result = new MetaDataLoader().Load([new FileSource(Model(variant))]);
        Assert.True(result.Errors.Count == 0,
            $"{Model(variant)} did not load:\n" + string.Join("\n", result.Errors.Select(e => $"  {e.Code}: {e.Message}")));
        return result.Root;
    }

    /// <summary>
    /// Run a generator suite into a fresh directory and read back every file it wrote:
    /// relative path → contents. A throw is recorded as the single entry "&lt;threw&gt;", so a
    /// generator that cannot run from a bare model must at least fail identically.
    /// </summary>
    private static SortedDictionary<string, string> Emit(MetaRoot root, IReadOnlyList<IGenerator> generators)
    {
        var outDir = Path.Combine(Path.GetTempPath(), "reporting-inert-" + Guid.NewGuid().ToString("N"));
        var files = new SortedDictionary<string, string>(StringComparer.Ordinal);
        try
        {
            var config = new GenConfig
            {
                OutDir = outDir,
                Namespace = "MetaObjects.ReportingInert.Generated",
                ColumnNamingStrategy = ColumnNamingStrategy.SnakeCase,
                IncludeNames = true,
            };
            CodegenRunner.Run(config, root, generators);
            if (Directory.Exists(outDir))
                foreach (var path in Directory.EnumerateFiles(outDir, "*", SearchOption.AllDirectories))
                    files[Path.GetRelativePath(outDir, path)] = File.ReadAllText(path);
        }
        catch (Exception e)
        {
            files.Clear();
            files["<threw>"] = e.Message;
        }
        finally
        {
            if (Directory.Exists(outDir)) Directory.Delete(outDir, recursive: true);
        }
        return files;
    }

    private static IGenerator Build(GeneratorRegistryEntry entry) =>
        entry.Factory(new GeneratorBuildContext(CorpusPaths.FitnessTemplateRoot));

    public static TheoryData<string> GeneratorNames()
    {
        var data = new TheoryData<string>();
        foreach (var name in GeneratorRegistry.Entries.Keys.Where(n => n != SharedModelTestSupport.Name && n != "docs-site")) data.Add(name);
        return data;
    }

    [Fact]
    public void The_with_model_really_carries_the_vocabulary()
    {
        // Else every comparison below is vacuously green.
        var reports = Load("with").Objects().Where(o => o.IsReport()).Select(o => o.Name).OrderBy(n => n).ToList();
        Assert.Equal(["DailyRevenue", "ProgramCatalogue", "ProgramEngagement", "StoreTotals"], reports);
        Assert.DoesNotContain(Load("without").Objects(), o => o.IsReport());
        Proven();
    }

    // The four generators that emit for a view-backed report (ReportRows). Every other
    // registered generator must not notice a report at all.
    private const string EntityGeneratorName = "entity";
    private const string DbContextGeneratorName = "db-context";
    private const string FilterAllowlistGeneratorName = "filter-allowlist";
    private const string RoutesGeneratorName = "routes";
    private const string RowFile = "StoreTotals.g.cs";
    private const string AllowlistFile = "StoreTotalsFilterAllowlist.g.cs";
    private const string RoutesFile = "StoreTotalsRoutes.g.cs";
    private const string NamesFile = "StoreTotalsNames.g.cs";
    private const string DbContextFile = "AppDbContext.g.cs";

    /// <summary>The file each report-aware generator adds for the view-backed report.</summary>
    private static readonly (string Generator, string File)[] ReportFiles =
    [
        (EntityGeneratorName, RowFile),
        (FilterAllowlistGeneratorName, AllowlistFile),
        (RoutesGeneratorName, RoutesFile),
        ("names", NamesFile),
        ("names", "ProgramEngagementNames.g.cs"),
        ("names", "DailyRevenueNames.g.cs"),
        ("names", "ProgramCatalogueNames.g.cs"),
        // api-docs is an entry `gen` runs (ADR-0034 Amendment 9), so the served report's one api
        // page arrives through the runner too; Api_docs_add_one_page_for_the_served_report_and_change_nothing_else
        // pins its content.
        (ApiDocsGeneratorName, ApiDocsReportPage),
        // report-export is standalone and writes one shared writer plus a module per served report.
        ("report-export", ExportWriterFile),
        ("report-export", ExportModuleFile),
    ];

    private const string ExportWriterFile = "ReportExportWriter.g.cs";
    private const string ExportModuleFile = "StoreTotalsExport.g.cs";

    private const string ApiDocsGeneratorName = "api-docs";
    private const string ApiDocsReportPage = "api/csharp/acme/shop/StoreTotals.md";
    /// <summary>The index and the agent page, which gain lines for a served report and lose none.</summary>
    private static readonly string[] ApiDocsSharedPages = ["api/csharp/README.md", "api/csharp/AGENT-API.md"];

    private const string AgentDocsGeneratorName = "agent-docs";
    /// <summary>The model-only schema page, which gains the served report's view and loses no line.</summary>
    private const string AgentSchemaPage = "agent/schema.md";

    // Every derived field is filterable: a count and a sum of a currency take the ordered band.
    private const string ExpectedAllowlist =
        """
        // <auto-generated/>
        // Generated by MetaObjects filter-allowlist-generator. Change the model and run dotnet meta gen. A hand edit here is not merged, and dotnet meta verify --codegen fails on it.
        #nullable enable
        using System.Collections.Generic;
        using MetaObjects.AspNetCore;

        namespace MetaObjects.ReportingInert.Generated;

        /// <summary>
        /// GENERATED — per-entity FR-009 filter allowlist for StoreTotals.
        /// <see cref="Fields"/> lists the filterable field names; <see cref="OpsByField"/>
        /// constrains the operator vocabulary for each field by its subtype.
        /// <see cref="Rules"/>, <see cref="Sort"/> and <see cref="FieldNames"/> are what
        /// <c>ListQueryParser</c> reads a list route's query string against.
        /// </summary>
        public static class StoreTotalsFilterAllowlist
        {
            public static readonly HashSet<string> Fields = new(System.StringComparer.Ordinal)
            {
                "purchases",
                "buyers",
                "revenue",
            };

            public static readonly Dictionary<string, HashSet<string>> OpsByField = new(System.StringComparer.Ordinal)
            {
                ["purchases"] = new(System.StringComparer.Ordinal) { "eq", "ne", "gt", "gte", "lt", "lte", "in", "isNull" },
                ["buyers"] = new(System.StringComparer.Ordinal) { "eq", "ne", "gt", "gte", "lt", "lte", "in", "isNull" },
                ["revenue"] = new(System.StringComparer.Ordinal) { "eq", "ne", "gt", "gte", "lt", "lte", "in", "isNull" },
            };

            /// <summary>Each filterable field's rule: its operators, how its values are typed and checked.</summary>
            public static readonly IReadOnlyDictionary<string, FilterFieldRule> Rules = new Dictionary<string, FilterFieldRule>(System.StringComparer.Ordinal)
            {
                ["purchases"] = new(FilterValueKind.Number, "eq", "ne", "gt", "gte", "lt", "lte", "in", "isNull") { Integer = true },
                ["buyers"] = new(FilterValueKind.Number, "eq", "ne", "gt", "gte", "lt", "lte", "in", "isNull") { Integer = true },
                ["revenue"] = new(FilterValueKind.Number, "eq", "ne", "gt", "gte", "lt", "lte", "in", "isNull") { Integer = true },
            };

            /// <summary>The sortable fields, each with its declared <c>@sortableDefaultOrder</c>.</summary>
            public static readonly IReadOnlyDictionary<string, SortFieldRule> Sort = new Dictionary<string, SortFieldRule>(System.StringComparer.Ordinal)
            {
                ["purchases"] = new(),
                ["buyers"] = new(),
                ["revenue"] = new(),
            };

            /// <summary>Every field of the entity, filterable or not, except a credential.</summary>
            public static readonly IReadOnlySet<string> FieldNames = new HashSet<string>(System.StringComparer.Ordinal)
            {
                "purchases",
                "buyers",
                "revenue",
            };
        }

        """;

    /// <summary>The routes file of the view-backed report: the list GET, a 405 on POST, and
    /// no item address or write verb.</summary>
    private static void AssertReportRoutes(string routes)
    {
        Assert.Contains("public static class StoreTotalsRoutes", routes);
        Assert.Contains("        app.MapGet(prefix + \"/store_totals\", async (HttpContext http, AppDbContext db) =>", routes);
        Assert.Contains("        app.MapPost(prefix + \"/store_totals\", () =>", routes);
        Assert.Contains("message = \"POST is not supported on a report (read-only).\" }, statusCode: 405));", routes);
        Assert.Single(routes.Split('\n'), l => l.Contains("app.MapGet(", StringComparison.Ordinal));
        Assert.Single(routes.Split('\n'), l => l.Contains("app.MapPost(", StringComparison.Ordinal));
        foreach (var absent in new[] { "{id}", "app.MapPatch(", "app.MapPut(", "app.MapDelete(", "StoreTotalsNames" })
            Assert.DoesNotContain(absent, routes);
    }

    // Snake-case is the naming strategy of this suite's GenConfig, so the columns prove the
    // strategy is applied to the DERIVED field name. `revenue` is a sum of a currency:
    // integer minor units, nullable because a sum of nothing is null. A count is never null.
    private const string ExpectedRow =
        """
        // <auto-generated/>
        // Generated by MetaObjects entity-generator. Change the model and run dotnet meta gen. A hand edit here is not merged, and dotnet meta verify --codegen fails on it.
        #nullable enable
        using System;
        using System.Collections.Generic;
        using System.ComponentModel.DataAnnotations;
        using System.ComponentModel.DataAnnotations.Schema;

        namespace MetaObjects.ReportingInert.Generated;

        public class StoreTotals
        {
            [Column("purchases")]
            public long Purchases { get; set; }
            [Column("buyers")]
            public long Buyers { get; set; }
            [Column("revenue")]
            public long? Revenue { get; set; }
        }

        """;

    private static readonly string[] ExpectedDbContextLines =
    [
        "    public DbSet<StoreTotals> StoreTotals { get; set; } = default!;",
        "        modelBuilder.Entity<StoreTotals>().HasNoKey().ToView(\"v_store_totals\");",
    ];

    /// <summary>The lines of <paramref name="actual"/> that <paramref name="expected"/> lacks,
    /// asserting that <paramref name="expected"/> is otherwise an in-order subsequence of it
    /// (so nothing was removed, changed or reordered).</summary>
    private static List<string> AddedLines(string expected, string actual)
    {
        var want = expected.Split('\n');
        var added = new List<string>();
        int i = 0;
        foreach (var line in actual.Split('\n'))
        {
            if (i < want.Length && want[i] == line) i++;
            else added.Add(line);
        }
        Assert.True(i == want.Length, "a file lost or changed a line once a report was declared");
        return added;
    }

    /// <summary>
    /// <paramref name="actual"/> is <paramref name="expected"/> plus exactly what the
    /// view-backed report adds through the generators in <paramref name="selection"/>.
    /// </summary>
    private static void AssertSameExceptTheReportRow(
        SortedDictionary<string, string> expected, SortedDictionary<string, string> actual,
        IReadOnlyCollection<string> selection)
    {
        var allowedNew = ReportFiles.Where(r => selection.Contains(r.Generator) && !expected.ContainsKey(r.File)).Select(r => r.File).ToList();
        Assert.Equal(
            expected.Keys.Concat(allowedNew).OrderBy(k => k, StringComparer.Ordinal).ToList(),
            actual.Keys.ToList());
        if (allowedNew.Contains(RowFile))
            Assert.Equal(ExpectedRow.ReplaceLineEndings("\n"), actual[RowFile].ReplaceLineEndings("\n"));
        if (allowedNew.Contains(AllowlistFile))
            Assert.Equal(ExpectedAllowlist.ReplaceLineEndings("\n"), actual[AllowlistFile].ReplaceLineEndings("\n"));
        if (allowedNew.Contains(RoutesFile))
            AssertReportRoutes(actual[RoutesFile]);

        foreach (var (path, content) in expected)
        {
            if (path == DbContextFile && selection.Contains(DbContextGeneratorName))
            {
                Assert.Equal(ExpectedDbContextLines, AddedLines(content, actual[path]));
                continue;
            }
            if ((ApiDocsSharedPages.Contains(path) && selection.Contains(ApiDocsGeneratorName))
                || (path == AgentSchemaPage && selection.Contains(AgentDocsGeneratorName))
                || (path == "SecurityTests.g.cs" && selection.Contains("security-tests")))
            {
                var added = AddedLines(content, actual[path]);
                Assert.NotEmpty(added);
                Assert.DoesNotContain(added, l => SourcelessReports.Any(r => l.Contains(r, StringComparison.Ordinal)));
                continue;
            }
            Assert.True(content == actual[path], $"{path} differs once reporting nodes are declared");
        }
    }

    [Theory]
    [MemberData(nameof(GeneratorNames))]
    public void Generator_emits_the_same_files_with_and_without_reporting_nodes(string name)
    {
        var entry = GeneratorRegistry.Entries[name];
        var expected = Emit(Load("without"), [Build(entry)]);
        var actual = Emit(Load("with"), [Build(entry)]);
        // For every generator but `entity`, `db-context`, `filter-allowlist`, `routes` and `names`
        // this is plain equality.
        AssertSameExceptTheReportRow(expected, actual, [name]);
        Proven();
    }

    [Fact]
    public void Exactly_these_generators_cannot_run_from_a_bare_model()
    {
        // Each is compared above on its error message alone, which proves nothing about its
        // output. Pinned by name so a generator that starts throwing cannot drop out
        // silently; the list may only shrink.
        var threw = GeneratorRegistry.Entries
            .Where(e => Emit(Load("without"), [Build(e.Value)]).ContainsKey("<threw>"))
            .Select(e => e.Key)
            .OrderBy(n => n, StringComparer.Ordinal)
            .ToList();
        // shared-model publishes the metadata files its options name; a bare model names none, and it writes no
        // code a report could leak into.
        Assert.Equal(new List<string> { SharedModelTestSupport.Name }, threw);
        Proven();
    }

    [Fact]
    public void Every_runnable_generator_in_one_run_emits_the_same_files()
    {
        // docs-site is held by Docs_site_changes_only_its_data_files_for_a_report below.
        var runnable = GeneratorRegistry.Entries
            .Where(e => e.Key != "docs-site" && !Emit(Load("without"), [Build(e.Value)]).ContainsKey("<threw>"))
            .ToList();
        var generators = runnable.Select(e => Build(e.Value)).ToList();
        var expected = Emit(Load("without"), generators);
        var actual = Emit(Load("with"), runnable.Select(e => Build(e.Value)).ToList());
        Assert.False(expected.ContainsKey("<threw>"), expected.GetValueOrDefault("<threw>"));
        Assert.False(actual.ContainsKey("<threw>"), actual.GetValueOrDefault("<threw>"));
        Assert.True(expected.Count > 10, $"only {expected.Count} files — the suite barely ran");
        AssertSameExceptTheReportRow(expected, actual, runnable.Select(e => e.Key).ToList());
        Proven();
    }

    /// <summary>
    /// docs-site documents every node the model declares, a report included, by design; the report
    /// reaches only its data files (the docs view, the model script and the stamp), never the app.
    /// </summary>
    [Fact]
    public void Docs_site_changes_only_its_data_files_for_a_report()
    {
        var entry = GeneratorRegistry.Get("docs-site")!;
        var expected = Emit(Load("without"), [Build(entry)]);
        var actual = Emit(Load("with"), [Build(entry)]);
        Assert.False(actual.ContainsKey("<threw>"), actual.GetValueOrDefault("<threw>"));
        Assert.Equal(expected.Keys.ToList(), actual.Keys.ToList());
        var changed = expected.Keys.Where(k => expected[k] != actual[k]).Select(k => k.Replace('\\', '/')).ToList();
        Assert.Equal(["site/explorer-model.js", "site/explorer-stamp.js", "site/explorer.json"], changed);
        Proven();
    }

    [Fact]
    public void A_report_reaches_no_tier_but_its_row_its_names_its_mapping_its_allowlist_and_its_routes()
    {
        // docs-site documents every node the model declares, a report included, by design: it is held
        // to the docs view corpus (fixtures/explorer-conformance/) instead.
        var files = Emit(Load("with"), GeneratorRegistry.Entries.Values
            .Where(e => e.Name != SharedModelTestSupport.Name && e.Name != "docs-site").Select(Build).ToList());
        Assert.False(files.ContainsKey("<threw>"), files.GetValueOrDefault("<threw>"));

        // The view-backed report: its row, its names, its allowlist and its routes file.
        Assert.Equal(
            [RowFile, ExportModuleFile, AllowlistFile, NamesFile, RoutesFile, ApiDocsReportPage],
            files.Keys.Where(k => k.Contains("StoreTotals", StringComparison.Ordinal)).ToList());
        // A sourceless report: its names file, and no mention in any other.
        foreach (var sourceless in SourcelessReports)
        {
            string[] names = [$"{sourceless}Names.g.cs"];
            Assert.Equal(names, files.Keys.Where(k => k.Contains(sourceless, StringComparison.Ordinal)));
            Assert.Equal(names, files.Where(f => f.Value.Contains(sourceless, StringComparison.Ordinal)).Select(f => f.Key));
        }
        // Outside those files, the DbContext, the api reference and the schema page (its view), no
        // generated file mentions the report.
        var mentions = files.Where(f => f.Value.Contains("StoreTotals", StringComparison.Ordinal))
            .Select(f => f.Key).OrderBy(k => k, StringComparer.Ordinal).ToList();
        Assert.Equal(
            ((string[])[DbContextFile, RowFile, NamesFile, AllowlistFile, RoutesFile, ExportModuleFile, ApiDocsReportPage, AgentSchemaPage, .. ApiDocsSharedPages])
                .OrderBy(k => k, StringComparer.Ordinal).ToList(),
            mentions);
        Proven();
    }

    /// <summary>
    /// The api docs surface (the `api-docs` entry): every unit page, the index and the agent
    /// page, rendered exactly as ApiDocsGenerator renders them. A served report is one unit; a
    /// sourceless report has no generated API to document and gets none.
    /// </summary>
    private static SortedDictionary<string, string> ApiDocs(MetaRoot root)
    {
        var config = new GenConfig { OutDir = "/unused", Namespace = "Shop" };
        var model = new CSharpApiModelBuilder(config).Build(root, "shop");
        var renderer = new CSharpApiDocsRenderer();
        var pages = new SortedDictionary<string, string>(StringComparer.Ordinal);
        foreach (var unit in model.Units)
            pages[DocsPaths.DocPageOutputPath(DocsPaths.Layout.Package, unit.Package, unit.Node)] =
                renderer.RenderUnitPage(unit, null);
        pages["README.md"] = renderer.RenderIndex(model, DocsPaths.Layout.Package);
        pages["AGENT-API.md"] = renderer.RenderAgentApi(model);
        return pages;
    }

    private const string ReportDocPage = "acme/shop/StoreTotals.md";
    private static readonly string[] SharedDocPages = ["README.md", "AGENT-API.md"];

    [Fact]
    public void Api_docs_add_one_page_for_the_served_report_and_change_nothing_else()
    {
        var expected = ApiDocs(Load("without"));
        var actual = ApiDocs(Load("with"));
        Assert.True(expected.Count > 3, $"only {expected.Count} pages — the docs barely ran");

        Assert.Equal(
            expected.Keys.Append(ReportDocPage).OrderBy(k => k, StringComparer.Ordinal).ToList(),
            actual.Keys.ToList());
        foreach (var (path, content) in expected)
        {
            if (SharedDocPages.Contains(path))
            {
                // The index and the agent page gain lines for the report and lose none.
                var added = AddedLines(content, actual[path]);
                Assert.NotEmpty(added);
                Assert.DoesNotContain(added, l => SourcelessReports.Any(r => l.Contains(r, StringComparison.Ordinal)));
                continue;
            }
            Assert.True(content == actual[path], $"{path} differs once reporting nodes are declared");
        }
        // A sourceless report is mentioned nowhere.
        foreach (var sourceless in SourcelessReports)
            Assert.DoesNotContain(actual.Values, c => c.Contains(sourceless, StringComparison.Ordinal));
        Proven();
    }

    [Fact]
    public void The_served_report_is_documented_as_its_row_its_DbSet_the_list_GET_and_its_allowlist()
    {
        var config = new GenConfig { OutDir = "/unused", Namespace = "Shop" };
        var units = new CSharpApiModelBuilder(config).Build(Load("with"), "shop").Units;

        Assert.DoesNotContain(units, u => SourcelessReports.Contains(u.Node));
        var unit = Assert.Single(units, u => u.Node == "StoreTotals");
        Assert.Equal("report", unit.Kind);
        Assert.Equal("acme::shop", unit.Package);
        Assert.Equal(
            [
                (ApiSymbolKind.Model, "StoreTotals"),
                (ApiSymbolKind.DataAccess, "StoreTotals"),
                (ApiSymbolKind.Rest, "GET /api/store_totals"),
                (ApiSymbolKind.Filter, "StoreTotalsFilterAllowlist"),
            ],
            unit.Symbols.Select(s => (s.Kind, s.Name)).ToList());
        Proven();
    }
}

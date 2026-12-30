// ReportRowCodegenTests — the keyless EF Core row a view-backed `object.report` generates
// (FR-044 Plan 2), and the Table A cases that decide whether one is generated at all.
//
// ReportingInertTests holds the shared with/without corpus to "exactly the row and its
// mapping"; this file covers what that corpus does not reach: the `@unmanaged` and `@sql`
// arms, the kinds that stay inert, every Table B row's C# type and nullability, the
// naming strategy on the derived name, and a real compile.

using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using MetaObjects.Codegen;
using MetaObjects.Codegen.Generators;
using MetaObjects.Loader;
using MetaObjects.Meta;
using Xunit;

namespace MetaObjects.Codegen.Tests;

public class ReportRowCodegenTests
{
    private const string Namespace = "MetaObjects.ReportRows.Generated";

    // One entity carrying a dimension or measure for every Table B row, and a to-one
    // relationship for the `@via` case. `<<REPORTS>>` is replaced per test.
    private const string ModelTemplate =
        """
        { "metadata.root": { "package": "acme::shop", "children": [
          { "object.entity": { "name": "Store", "children": [
            { "source.rdb": { "@table": "stores" } },
            { "field.long": { "name": "id", "@required": true } },
            { "field.string": { "name": "region", "@required": true, "@maxLength": 40 } },
            { "identity.primary": { "name": "id", "@fields": ["id"] } }
          ] } },
          { "object.entity": { "name": "Sale", "children": [
            { "source.rdb": { "@table": "sales" } },
            { "field.long": { "name": "id", "@required": true } },
            { "field.long": { "name": "storeId", "@required": true, "@column": "store_fk" } },
            { "field.string": { "name": "channel" } },
            { "field.enum": { "name": "status", "@required": true, "@values": ["OPEN", "PAID"] } },
            { "field.int": { "name": "units", "@required": true } },
            { "field.currency": { "name": "amountCents", "@required": true, "@currency": "USD" } },
            { "field.decimal": { "name": "weight", "@precision": 12, "@scale": 3 } },
            { "field.double": { "name": "score" } },
            { "field.timestamp": { "name": "soldAt", "@required": true } },
            { "field.timestamp": { "name": "bookedAt", "@localTime": true } },
            { "field.date": { "name": "soldOn" } },
            { "identity.primary": { "name": "id", "@fields": ["id"] } },
            { "identity.reference": { "name": "storeRef", "@references": "Store", "@fields": ["storeId"] } },
            { "relationship.association": { "name": "store", "@objectRef": "Store", "@cardinality": "one" } },
            { "dimension.attribute": { "name": "store", "@of": "Sale.storeId" } },
            { "dimension.attribute": { "name": "channel", "@of": "Sale.channel" } },
            { "dimension.attribute": { "name": "status", "@of": "Sale.status" } },
            { "dimension.attribute": { "name": "storeRegion", "@of": "Store.region", "@via": "Sale.store" } },
            { "dimension.time": { "name": "soldAt", "@of": "Sale.soldAt", "@grains": ["hour", "day", "month"] } },
            { "dimension.time": { "name": "bookedAt", "@of": "Sale.bookedAt", "@grains": ["hour"] } },
            { "dimension.time": { "name": "soldOn", "@of": "Sale.soldOn", "@grains": ["week"] } },
            { "measure.aggregate": { "name": "sales", "@agg": "count", "@of": "Sale.id" } },
            { "measure.aggregate": { "name": "channels", "@agg": "count", "@distinct": true, "@of": "Sale.channel" } },
            { "measure.aggregate": { "name": "unitsSold", "@agg": "sum", "@of": "Sale.units" } },
            { "measure.aggregate": { "name": "revenue", "@agg": "sum", "@of": "Sale.amountCents" } },
            { "measure.aggregate": { "name": "totalWeight", "@agg": "sum", "@of": "Sale.weight" } },
            { "measure.aggregate": { "name": "totalScore", "@agg": "sum", "@of": "Sale.score" } },
            { "measure.aggregate": { "name": "avgUnits", "@agg": "avg", "@of": "Sale.units" } },
            { "measure.aggregate": { "name": "avgScore", "@agg": "avg", "@of": "Sale.score" } },
            { "measure.aggregate": { "name": "minUnits", "@agg": "min", "@of": "Sale.units" } },
            { "measure.aggregate": { "name": "lastSoldAt", "@agg": "max", "@of": "Sale.soldAt" } },
            { "measure.aggregate": { "name": "maxWeight", "@agg": "max", "@of": "Sale.weight" } },
            { "measure.ratio": { "name": "unitsPerSale", "@numerator": "unitsSold", "@denominator": "sales" } }
          ] } }
          <<REPORTS>>
        ] } }
        """;

    private const string AllDimensions =
        "\"store\", \"channel\", \"status\", \"storeRegion\", \"soldAt:hour\", \"soldAt:day\", \"soldAt:month\", \"bookedAt:hour\", \"soldOn:week\"";

    private const string AllMeasures =
        "\"sales\", \"channels\", \"unitsSold\", \"revenue\", \"totalWeight\", \"totalScore\", \"avgUnits\", \"avgScore\", \"minUnits\", \"lastSoldAt\", \"maxWeight\", \"unitsPerSale\"";

    private static string Report(string name, string sourceBody, string dims = "", string measures = "\"sales\"")
    {
        string children = sourceBody.Length == 0
            ? ""
            : ", \"children\": [ { \"source.rdb\": { " + sourceBody + " } } ]";
        return ", { \"object.report\": { \"name\": \"" + name + "\", \"@from\": \"Sale\", "
            + "\"@dimensions\": [" + dims + "], \"@measures\": [" + measures + "]" + children + " } }";
    }

    private static LoadResult TryLoad(params string[] reports) =>
        new MetaDataLoader().Load(
            [new InMemoryStringSource(ModelTemplate.Replace("<<REPORTS>>", string.Concat(reports)), id: "meta.shop.json")]);

    private static MetaRoot Load(params string[] reports)
    {
        var json = ModelTemplate.Replace("<<REPORTS>>", string.Concat(reports));
        var result = new MetaDataLoader().Load([new InMemoryStringSource(json, id: "meta.shop.json")]);
        Assert.True(result.Errors.Count == 0,
            "model did not load:\n" + string.Join("\n", result.Errors.Select(e => $"  {e.Code}: {e.Message}")));
        return result.Root;
    }

    private static GenConfig Config(ColumnNamingStrategy? strategy = null, bool includeNames = true) => new()
    {
        OutDir = "/unused",
        Namespace = Namespace,
        ColumnNamingStrategy = strategy ?? ColumnNamingStrategy.Literal,
        IncludeNames = includeNames,
    };

    /// <summary>
    /// The context <see cref="CodegenRunner.Run"/> builds: no report in the entity set.
    /// </summary>
    private static GenContext RunnerContext(MetaRoot root, GenConfig? config = null) => new()
    {
        Entities = root.Objects().Where(o => !o.IsReport()).ToList(),
        Root = root,
        Config = config ?? Config(),
    };

    private static Dictionary<string, string> Emit(GenContext ctx, params IGenerator[] generators) =>
        generators.SelectMany(g => g.Generate(ctx)).ToDictionary(f => f.Path, f => f.Content, StringComparer.Ordinal);

    private static Dictionary<string, string> EmitAll(GenContext ctx) =>
        Emit(ctx, new EntityGenerator(), new DbContextGenerator(), new NamesGenerator(),
            new FilterAllowlistGenerator(), new RoutesGenerator());

    // ---------------------------------------------------------------------
    // Table A — which reports generate a row
    // ---------------------------------------------------------------------

    public static TheoryData<string, string> ViewBackedSources => new()
    {
        { "a managed derived view", "\"@kind\": \"view\", \"@view\": \"v_sales\"" },
        // Migrate never creates or drops it; the view exists all the same (the MySQL case).
        { "an unmanaged view", "\"@kind\": \"view\", \"@view\": \"v_sales\", \"@unmanaged\": true" },
        // The author's body replaces the derived one; Table B still defines the columns.
        { "a hand-written @sql view", "\"@kind\": \"view\", \"@view\": \"v_sales\", \"@sql\": \"SELECT COUNT(id) AS sales FROM sales\"" },
        // The legacy physical-name slot.
        { "a view named by @table", "\"@kind\": \"view\", \"@table\": \"v_sales\"" },
    };

    [Theory]
    [MemberData(nameof(ViewBackedSources))]
    public void A_view_backed_report_generates_its_row_and_mapping(string what, string source)
    {
        var files = EmitAll(RunnerContext(Load(Report("SalesTotal", source))));

        Assert.True(files.ContainsKey("SalesTotal.g.cs"), $"{what}: no row class was generated");
        Assert.Contains("public class SalesTotal", files["SalesTotal.g.cs"]);
        Assert.Contains("    public long Sales { get; set; }", files["SalesTotal.g.cs"]);
        Assert.DoesNotContain("[Key]", files["SalesTotal.g.cs"]);
        Assert.DoesNotContain("[Table(", files["SalesTotal.g.cs"]);

        var ctx = files["AppDbContext.g.cs"];
        Assert.Contains("    public DbSet<SalesTotal> SalesTotals { get; set; } = default!;", ctx);
        Assert.Contains("        modelBuilder.Entity<SalesTotal>().HasNoKey().ToView(\"v_sales\");", ctx);

        // Its read surface (Plan 3): the allowlist and the routes file. And its names.
        Assert.Contains("SourcePrimaryView = \"v_sales\";", files["SalesTotalNames.g.cs"]);
        Assert.Equal(
            ["SalesTotal.g.cs", "SalesTotalFilterAllowlist.g.cs", "SalesTotalNames.g.cs", "SalesTotalRoutes.g.cs"],
            files.Keys.Where(k => k.Contains("SalesTotal", StringComparison.Ordinal))
                .OrderBy(k => k, StringComparer.Ordinal).ToList());
    }

    public static TheoryData<string, string> InertSources => new()
    {
        { "no source", "" },
    };

    [Theory]
    [MemberData(nameof(InertSources))]
    public void A_sourceless_report_generates_its_names_and_nothing_else(string what, string source)
    {
        var with = EmitAll(RunnerContext(Load(Report("SalesTotal", source))));
        var without = EmitAll(RunnerContext(Load()));

        Assert.True(with.Remove("SalesTotalNames.g.cs", out var names), $"{what}: no names artifact");
        Assert.DoesNotContain("Source", names);
        Assert.DoesNotContain("Column", names);
        Assert.True(without.Keys.OrderBy(k => k).SequenceEqual(with.Keys.OrderBy(k => k)), $"{what}: the file set changed");
        foreach (var (path, content) in without)
            Assert.True(content == with[path], $"{what}: {path} changed");
    }

    [Theory]
    [InlineData("\"@kind\": \"materializedView\", \"@materializedView\": \"mv_sales\"", "materializedView")]
    [InlineData("\"@kind\": \"storedProc\", \"@proc\": \"sp_sales\"", "storedProc")]
    [InlineData("\"@kind\": \"tableFunction\", \"@function\": \"fn_sales\"", "tableFunction")]
    public void A_report_over_a_source_that_is_not_a_view_is_refused_at_load(string source, string kind)
    {
        // R10: a report is read through a view, so the loader refuses the other read-only kinds
        // before any generator sees them.
        var error = Assert.Single(TryLoad(Report("SalesTotal", source)).Errors);
        Assert.Equal(ErrorCode.ERR_INVALID_REPORT, error.Code);
        Assert.Contains($"has @kind '{kind}'; a report is read through a view", error.Message);
    }

    [Fact]
    public void A_context_built_from_the_unfiltered_root_generates_the_same_files()
    {
        // Many callers (and most tests) pass `root.Objects()` as the entity set, reports
        // included. The row must come out the same, and the raw report node must not leak
        // into the allowlist or routes tiers as an empty projection.
        var root = Load(
            Report("SalesTotal", "\"@kind\": \"view\", \"@view\": \"v_sales\""),
            Report("Sourceless", ""));
        var unfiltered = new GenContext { Entities = root.Objects(), Root = root, Config = Config() };

        var expected = EmitAll(RunnerContext(root));
        var actual = EmitAll(unfiltered);
        Assert.Equal(expected.Keys.OrderBy(k => k).ToList(), actual.Keys.OrderBy(k => k).ToList());
        foreach (var (path, content) in expected)
            Assert.True(content == actual[path], $"{path} differs for an unfiltered entity set");
        Assert.Equal(["SourcelessNames.g.cs"], actual.Keys.Where(k => k.Contains("Sourceless", StringComparison.Ordinal)));
    }

    // ---------------------------------------------------------------------
    // Plan 3 — the read-only routes file and the filter allowlist
    // ---------------------------------------------------------------------

    /// <summary>fixtures/codegen-noop/reporting/with: `StoreTotals` is view-backed,
    /// `ProgramEngagement`, `DailyRevenue` and `ProgramCatalogue` (a `@spine` report) are
    /// sourceless.</summary>
    private static MetaRoot LoadWithModel()
    {
        string path = Path.Combine(
            CorpusPaths.RepoRoot(), "fixtures", "codegen-noop", "reporting", "with", "meta.shop.json");
        var result = new MetaDataLoader().Load([new FileSource(path)]);
        Assert.True(result.Errors.Count == 0,
            "model did not load:\n" + string.Join("\n", result.Errors.Select(e => $"  {e.Code}: {e.Message}")));
        return result.Root;
    }

    private static int Count(string haystack, string needle)
    {
        int n = 0;
        for (int i = haystack.IndexOf(needle, StringComparison.Ordinal); i >= 0;
             i = haystack.IndexOf(needle, i + needle.Length, StringComparison.Ordinal)) n++;
        return n;
    }

    [Fact]
    public void A_served_report_gets_a_routes_file_with_the_list_route_and_a_405_and_no_item_route()
    {
        var files = Emit(RunnerContext(LoadWithModel()), new RoutesGenerator());

        Assert.True(files.ContainsKey("StoreTotalsRoutes.g.cs"), "no routes file for the view-backed report");
        var routes = files["StoreTotalsRoutes.g.cs"];
        Assert.Equal(1, Count(routes, "app.MapGet("));
        Assert.Equal(1, Count(routes, "app.MapPost("));
        Assert.DoesNotContain("{id}", routes);
        Assert.DoesNotContain("app.MapPatch(", routes);
        Assert.DoesNotContain("app.MapPut(", routes);
        Assert.DoesNotContain("app.MapDelete(", routes);

        // Table B: the segment is the pluralized snake_case name; the 405 says "report".
        Assert.Contains("app.MapGet(prefix + \"/store_totals\",", routes);
        Assert.Contains("app.MapPost(prefix + \"/store_totals\", () =>", routes);
        Assert.Contains(
            "Results.Json(new { error = \"method_not_allowed\", message = \"POST is not supported on a report (read-only).\" }, statusCode: 405));",
            routes);
        Assert.DoesNotContain("projection", routes);
        // It reads the report's own DbSet and names the report's own allowlist.
        Assert.Contains("IQueryable<StoreTotals> q = db.StoreTotals.AsNoTracking();", routes);
        Assert.Contains("ListQueryParser.Parse(http.Request.QueryString.Value, StoreTotalsFilterAllowlist.Rules, SortRules, StoreTotalsFilterAllowlist.FieldNames);", routes);
        Assert.Contains("EfCoreFilterDispatch.Validate<StoreTotals>(listQuery)", routes);
        // Every derived scalar is sortable.
        foreach (var field in new[] { "Purchases", "Buyers", "Revenue" })
            Assert.Contains($"        [\"{field}\"] = new SortFieldRule(property: \"{field}\"),", routes);
    }

    [Fact]
    public void A_served_report_gets_a_filter_allowlist_naming_every_derived_field()
    {
        var files = Emit(RunnerContext(LoadWithModel()), new FilterAllowlistGenerator());

        Assert.True(files.ContainsKey("StoreTotalsFilterAllowlist.g.cs"), "no allowlist for the view-backed report");
        var allowlist = files["StoreTotalsFilterAllowlist.g.cs"];
        // Table C: a count and a sum of a currency take the numeric band.
        foreach (var field in new[] { "purchases", "buyers", "revenue" })
            Assert.Contains(
                $"        [\"{field}\"] = new(System.StringComparer.Ordinal) {{ \"eq\", \"ne\", \"gt\", \"gte\", \"lt\", \"lte\", \"in\", \"isNull\" }},",
                allowlist);
        // The report's own derived fields, never the @from entity's.
        Assert.DoesNotContain("customerEmail", allowlist);
    }

    [Fact]
    public void A_sourceless_report_gets_no_routes_file_and_no_allowlist()
    {
        var files = Emit(RunnerContext(LoadWithModel()), new RoutesGenerator(), new FilterAllowlistGenerator());
        foreach (var sourceless in new[] { "ProgramEngagement", "DailyRevenue", "ProgramCatalogue" })
        {
            Assert.DoesNotContain(files.Keys, k => k.Contains(sourceless, StringComparison.Ordinal));
            Assert.DoesNotContain(files.Values, c => c.Contains(sourceless, StringComparison.Ordinal));
        }
    }

    [Fact]
    public void A_served_report_raises_no_keyless_warning()
    {
        // "no single-column primary key" is a finding on an entity. A report has no identity
        // by definition, so the same sentence about one is noise on every run.
        var root = LoadWithModel();
        var warnings = new List<string>();
        var ctx = new GenContext
        {
            Entities = root.Objects().Where(o => !o.IsReport()).ToList(),
            Root = root,
            Config = Config(),
            Warn = warnings.Add,
        };
        var files = new RoutesGenerator().Generate(ctx).ToList();

        Assert.Contains(files, f => f.Path == "StoreTotalsRoutes.g.cs");
        Assert.DoesNotContain(warnings, w => w.Contains("StoreTotals", StringComparison.Ordinal));
    }

    [Fact]
    public void The_applies_to_predicates_answer_for_a_declared_report_node()
    {
        // The api-docs builder and the integration harness pass DECLARED nodes, not row models.
        var root = LoadWithModel();
        MetaObject Named(string name) => root.Objects().Single(o => o.Name == name);

        Assert.True(RoutesGenerator.AppliesTo(Named("StoreTotals"), root));
        Assert.True(FilterAllowlistGenerator.AppliesTo(Named("StoreTotals")));
        foreach (var sourceless in new[] { "ProgramEngagement", "DailyRevenue", "ProgramCatalogue" })
        {
            Assert.False(RoutesGenerator.AppliesTo(Named(sourceless), root));
            Assert.False(FilterAllowlistGenerator.AppliesTo(Named(sourceless)));
        }
    }

    [Fact]
    public void A_field_with_no_filter_band_is_not_filterable_and_every_other_derived_field_is()
    {
        var allowlist = Emit(RunnerContext(Cube()), new FilterAllowlistGenerator())["SalesCubeFilterAllowlist.g.cs"];
        foreach (var field in new[]
        {
            "store", "channel", "status", "storeRegion", "soldAtHour", "soldAtDay", "soldAtMonth",
            "bookedAtHour", "soldOnWeek", "sales", "channels", "unitsSold", "revenue", "totalWeight",
            "totalScore", "avgUnits", "avgScore", "minUnits", "lastSoldAt", "maxWeight", "unitsPerSale",
        })
            Assert.Contains($"        [\"{field}\"] = ", allowlist);
        // A string dimension takes the string band, a date the ordered band.
        Assert.Contains("[\"channel\"] = new(System.StringComparer.Ordinal) { \"eq\", \"ne\", \"in\", \"like\", \"isNull\" },", allowlist);
        Assert.Contains("[\"soldAtDay\"] = new(System.StringComparer.Ordinal) { \"eq\", \"ne\", \"gt\", \"gte\", \"lt\", \"lte\", \"in\", \"isNull\" },", allowlist);
    }

    [Fact]
    public void An_enum_dimension_of_a_report_is_sortable()
    {
        // Table C: a field with a filter band sorts. The entity sort rule takes C# scalars
        // only, which leaves an enum out; a report's enum dimension is in.
        var routes = Emit(RunnerContext(Cube()), new RoutesGenerator())["SalesCubeRoutes.g.cs"];
        string allowlist = routes[
            routes.IndexOf("SortRules =", StringComparison.Ordinal)..routes.IndexOf("public static IEndpointRouteBuilder", StringComparison.Ordinal)];
        Assert.Contains("        [\"Status\"] = new SortFieldRule(property: \"Status\"),\n", allowlist.ReplaceLineEndings("\n"));
        Assert.Contains("EfCoreFilterDispatch.ApplySort(q, effectiveSort, NonNullProps", routes);
        // Every derived field of the cube is in the sort allowlist, in Table B order.
        var sortable = allowlist.Split('\n').Select(l => l.Trim()).Where(l => l.StartsWith("[\"", StringComparison.Ordinal))
            .Select(l => l[2..l.IndexOf('"', 2)]).ToList();
        Assert.Equal(
            [
                "Store", "Channel", "Status", "StoreRegion", "SoldAtHour", "SoldAtDay", "SoldAtMonth",
                "BookedAtHour", "SoldOnWeek", "Sales", "Channels", "UnitsSold", "Revenue", "TotalWeight",
                "TotalScore", "AvgUnits", "AvgScore", "MinUnits", "LastSoldAt", "MaxWeight", "UnitsPerSale",
            ],
            sortable);
    }

    [Fact]
    public void An_entitys_enum_field_stays_out_of_its_sort_allowlist()
    {
        // The enum case is report-only: an entity's SortRules leave the enum out.
        var routes = Emit(RunnerContext(Cube()), new RoutesGenerator())["SaleRoutes.g.cs"];
        int start = routes.IndexOf("SortRules =", StringComparison.Ordinal);
        string sortRules = routes[start..routes.IndexOf("};", start, StringComparison.Ordinal)];
        Assert.DoesNotContain("\"Status\"", sortRules);
    }

    [Fact]
    public void The_routes_of_a_report_with_an_enum_dimension_compile()
    {
        // The codegen-compile gate leaves the routes tier out (it needs ASP.NET Core), so the
        // sort arm over the enum property is compiled here, with the shared framework added.
        var ctx = RunnerContext(Cube(), Config(includeNames: true));
        var files = new IGenerator[]
            {
                new EntityGenerator(), new DbContextGenerator(), new NamesGenerator(),
                new FilterAllowlistGenerator(), new RoutesGenerator(),
            }
            .SelectMany(g => g.Generate(ctx)).ToList();
        Assert.Contains(files, f => f.Path == "SalesCubeRoutes.g.cs");

        var paths = DbContextCompileTests.BuildReferences()
            .OfType<PortableExecutableReference>().Select(r => r.FilePath!)
            .ToHashSet(StringComparer.OrdinalIgnoreCase);
        string aspNetDir = Path.GetDirectoryName(typeof(Microsoft.AspNetCore.Http.IQueryCollection).Assembly.Location)!;
        foreach (var dll in Directory.GetFiles(aspNetDir, "*.dll")) paths.Add(dll);
        paths.Add(typeof(Microsoft.AspNetCore.Builder.WebApplication).Assembly.Location);
        paths.Add(typeof(Microsoft.AspNetCore.Http.Results).Assembly.Location);
        // The routes import FilterParser and EfCoreFilterDispatch from the codegen package.
        paths.Add(typeof(RoutesGenerator).Assembly.Location);

        var trees = files
            .Select(f => CSharpSyntaxTree.ParseText(f.Content, new CSharpParseOptions(LanguageVersion.CSharp12), path: f.Path))
            .ToList();
        var comp = CSharpCompilation.Create(
            "report_routes_" + Guid.NewGuid().ToString("N"), trees,
            paths.Where(File.Exists).Select(SharedReferences.FromFile).ToList(),
            new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary));
        var errors = comp.GetDiagnostics()
            .Where(d => d.Severity == DiagnosticSeverity.Error)
            .Select(d => $"{d.Location.GetLineSpan().Path}: {d.Id}: {d.GetMessage()}")
            .ToList();
        Assert.True(errors.Count == 0, string.Join("\n", errors));
    }

    // ---------------------------------------------------------------------
    // Table B — the C# type and nullability of every derived field
    // ---------------------------------------------------------------------

    private static string RowOf(MetaRoot root, GenConfig? config = null) =>
        Emit(RunnerContext(root, config), new EntityGenerator())["SalesCube.g.cs"];

    private static MetaRoot Cube() =>
        Load(Report("SalesCube", "\"@kind\": \"view\", \"@view\": \"v_sales_cube\"", AllDimensions, AllMeasures));

    [Theory]
    // Dimensions: the @of field's type; nullable unless @of is @required and every @via hop is a required reference.
    [InlineData("public long Store { get; set; }")]
    [InlineData("public string? Channel { get; set; }")]
    [InlineData("public SalesCubeStatus Status { get; set; }")]
    [InlineData("public string StoreRegion { get; set; } = default!;")] // @required at the source, reached by @via over a required reference (INNER join)
    [InlineData("public DateTimeOffset SoldAtHour { get; set; }")]       // hour of an instant
    [InlineData("public DateOnly SoldAtDay { get; set; }")]              // day or coarser is a date
    [InlineData("public DateOnly SoldAtMonth { get; set; }")]
    [InlineData("public DateTime? BookedAtHour { get; set; }")]          // hour of a @localTime timestamp
    [InlineData("public DateOnly? SoldOnWeek { get; set; }")]
    // Measures.
    [InlineData("public long Sales { get; set; }")]                      // count is never null
    [InlineData("public long Channels { get; set; }")]                   // count distinct
    [InlineData("public long? UnitsSold { get; set; }")]                 // sum of int
    [InlineData("public long? Revenue { get; set; }")]                   // sum of currency: minor units
    [InlineData("public decimal? TotalWeight { get; set; }")]            // sum of decimal
    [InlineData("public double? TotalScore { get; set; }")]              // sum of double
    [InlineData("public decimal? AvgUnits { get; set; }")]               // avg of int
    [InlineData("public double? AvgScore { get; set; }")]                // avg of double
    [InlineData("public int? MinUnits { get; set; }")]                   // min keeps the type, loses @required
    [InlineData("public DateTimeOffset? LastSoldAt { get; set; }")]      // max of a required instant
    [InlineData("public decimal? MaxWeight { get; set; }")]
    [InlineData("public decimal? UnitsPerSale { get; set; }")]           // ratio
    public void A_derived_field_has_the_type_and_nullability_of_its_Table_B_row(string property)
    {
        Assert.Contains("    " + property + "\n", RowOf(Cube()).ReplaceLineEndings("\n"));
    }

    // ---------------------------------------------------------------------
    // R6 (loader rule M0) — an any/all measure with no @of, quantifying its own @filter or
    // @segment over the group. The row still carries a plain nullable bool column: M0 only
    // widens what a measure may omit, DeriveMeasure already typed any/all boolean
    // unconditionally (it never reads @of for them), so no generator change is needed here —
    // this test is the regression guard that OfColumns()[0]/ofField reads elsewhere do not
    // crash when @of is absent.
    // ---------------------------------------------------------------------

    private const string AnyMeasureModel =
        """
        { "metadata.root": { "package": "acme::ops", "children": [
          { "object.entity": { "name": "Call", "children": [
            { "source.rdb": { "@table": "calls" } },
            { "field.long": { "name": "id" } },
            { "field.boolean": { "name": "success", "@required": true } },
            { "identity.primary": { "name": "id", "@fields": ["id"] } },
            { "segment.filter": { "name": "slow", "@filter": { "id": { "gt": 1000 } } } },
            { "measure.aggregate": { "name": "calls", "@agg": "count", "@of": "Call.id" } },
            { "measure.aggregate": { "name": "hasError", "@agg": "any",
                "@filter": { "success": { "eq": false } } } },
            { "measure.aggregate": { "name": "allSlowOrTrue", "@agg": "all", "@default": 1, "@segment": "slow" } }
          ] } },
          { "object.report": { "name": "CallTotals", "@from": "Call",
              "@measures": ["calls", "hasError", "allSlowOrTrue"],
              "children": [ { "source.rdb": { "@kind": "view", "@view": "v_call_totals" } } ] } }
        ] } }
        """;

    private static MetaRoot LoadAnyMeasureModel()
    {
        var result = new MetaDataLoader().Load([new InMemoryStringSource(AnyMeasureModel, id: "meta.ops.json")]);
        Assert.True(result.Errors.Count == 0,
            "model did not load:\n" + string.Join("\n", result.Errors.Select(e => $"  {e.Code}: {e.Message}")));
        return result.Root;
    }

    [Fact]
    public void A_report_row_from_an_any_measure_with_no_of_is_a_plain_nullable_bool()
    {
        string row = Emit(RunnerContext(LoadAnyMeasureModel()), new EntityGenerator())["CallTotals.g.cs"]
            .ReplaceLineEndings("\n");
        Assert.Contains("    public long Calls { get; set; }\n", row);              // count, as elsewhere
        Assert.Contains("    public bool? HasError { get; set; }\n", row);          // any, no @of, no @default
        Assert.Contains("    public bool AllSlowOrTrue { get; set; }\n", row);      // all, no @of, @default: 1
    }

    [Fact]
    public void An_any_measure_with_no_of_still_compiles_through_the_real_compiler()
    {
        var ctx = RunnerContext(LoadAnyMeasureModel(), Config(includeNames: true));
        var files = new IGenerator[]
            {
                new EntityGenerator(), new DbContextGenerator(), new FilterAllowlistGenerator(), new NamesGenerator(),
            }
            .SelectMany(g => g.Generate(ctx)).ToList();
        Assert.Contains(files, f => f.Path == "CallTotals.g.cs");
        var trees = files
            .Select(f => CSharpSyntaxTree.ParseText(f.Content, new CSharpParseOptions(LanguageVersion.CSharp12), path: f.Path))
            .ToList();
        var comp = CSharpCompilation.Create(
            "report_any_rows_" + Guid.NewGuid().ToString("N"), trees,
            DbContextCompileTests.BuildReferences(),
            new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary));
        var errors = comp.GetDiagnostics()
            .Where(d => d.Severity == DiagnosticSeverity.Error)
            .Select(d => $"{d.Location.GetLineSpan().Path}: {d.Id}: {d.GetMessage()}")
            .ToList();
        Assert.True(errors.Count == 0, string.Join("\n", errors));
    }

    // ---------------------------------------------------------------------
    // Table C / Table F (FR-044 @spine and measure @default): no generator change. The
    // shape marks a spine key and a defaulted measure required, and the row types a
    // required field exactly as it types a count today: `long`, not `long?`.
    // ---------------------------------------------------------------------

    // Store.id is the key and is NOT @required: under @spine it is not nullable because it
    // is the spine entity's key (Table C's identity clause).
    private const string SpineModel =
        """
        { "metadata.root": { "package": "acme::shop", "children": [
          { "object.entity": { "name": "Store", "children": [
            { "source.rdb": { "@table": "stores" } },
            { "field.long": { "name": "id" } },
            { "field.string": { "name": "region" } },
            { "identity.primary": { "name": "id", "@fields": ["id"] } }
          ] } },
          { "object.entity": { "name": "Sale", "children": [
            { "source.rdb": { "@table": "sales" } },
            { "field.long": { "name": "id", "@required": true } },
            { "field.long": { "name": "storeId" } },
            { "field.int": { "name": "units", "@required": true } },
            { "field.currency": { "name": "amountCents", "@required": true, "@currency": "USD" } },
            { "identity.primary": { "name": "id", "@fields": ["id"] } },
            { "identity.reference": { "name": "storeRef", "@references": "Store", "@fields": ["storeId"] } },
            { "relationship.association": { "name": "store", "@objectRef": "Store", "@cardinality": "one" } },
            { "dimension.attribute": { "name": "storeKey", "@of": "Store.id", "@via": "Sale.store" } },
            { "dimension.attribute": { "name": "storeRegion", "@of": "Store.region", "@via": "Sale.store" } },
            { "measure.aggregate": { "name": "sales", "@agg": "count", "@of": "Sale.id" } },
            { "measure.aggregate": { "name": "unitsSold", "@agg": "sum", "@of": "Sale.units" } },
            { "measure.aggregate": { "name": "unitsSoldOrZero", "@agg": "sum", "@of": "Sale.units", "@default": 0 } },
            { "measure.aggregate": { "name": "revenue", "@agg": "sum", "@of": "Sale.amountCents" } },
            { "measure.aggregate": { "name": "revenueOrZero", "@agg": "sum", "@of": "Sale.amountCents", "@default": 0 } },
            { "measure.aggregate": { "name": "avgUnitsOrZero", "@agg": "avg", "@of": "Sale.units", "@default": 0 } },
            { "measure.ratio": { "name": "unitsPerSale", "@numerator": "unitsSold", "@denominator": "sales" } },
            { "measure.ratio": { "name": "unitsPerSaleOrZero", "@numerator": "unitsSold", "@denominator": "sales", "@default": 0 } }
          ] } },
          { "object.report": { "name": "StoreSales", "@from": "Sale", "@spine": "Sale.store",
              "@dimensions": ["storeKey", "storeRegion"],
              "@measures": ["sales", "unitsSold", "unitsSoldOrZero", "revenue", "revenueOrZero", "avgUnitsOrZero", "unitsPerSale", "unitsPerSaleOrZero"],
              "children": [ { "source.rdb": { "@kind": "view", "@view": "v_store_sales" } } ] } },
          { "object.report": { "name": "SalesByStore", "@from": "Sale",
              "@dimensions": ["storeKey", "storeRegion"],
              "@measures": ["sales", "unitsSold", "unitsSoldOrZero", "unitsPerSale", "unitsPerSaleOrZero"],
              "children": [ { "source.rdb": { "@kind": "view", "@view": "v_sales_by_store" } } ] } }
        ] } }
        """;

    private static MetaRoot LoadSpineModel()
    {
        var result = new MetaDataLoader().Load([new InMemoryStringSource(SpineModel, id: "meta.shop.json")]);
        Assert.True(result.Errors.Count == 0,
            "model did not load:\n" + string.Join("\n", result.Errors.Select(e => $"  {e.Code}: {e.Message}")));
        return result.Root;
    }

    private static string SpineRow(string report) =>
        Emit(RunnerContext(LoadSpineModel()), new EntityGenerator())[report + ".g.cs"].ReplaceLineEndings("\n");

    [Theory]
    [InlineData("public long StoreKey { get; set; }")]            // the spine key: Store.id, the spine entity's key
    [InlineData("public string? StoreRegion { get; set; }")]      // on the spine, but optional
    [InlineData("public long Sales { get; set; }")]               // a count, as before
    [InlineData("public long? UnitsSold { get; set; }")]          // a sum without @default stays nullable
    [InlineData("public long UnitsSoldOrZero { get; set; }")]     // a defaulted sum is long, not long?
    [InlineData("public long? Revenue { get; set; }")]
    [InlineData("public long RevenueOrZero { get; set; }")]       // a defaulted sum of a currency
    [InlineData("public decimal AvgUnitsOrZero { get; set; }")]   // a defaulted avg
    [InlineData("public decimal? UnitsPerSale { get; set; }")]    // a ratio without @default stays nullable
    [InlineData("public decimal UnitsPerSaleOrZero { get; set; }")] // a defaulted ratio is decimal
    public void A_spine_report_row_types_the_spine_key_and_a_defaulted_measure_as_not_nullable(string property)
    {
        Assert.Contains("    " + property + "\n", SpineRow("StoreSales"));
    }

    [Theory]
    [InlineData("public long? StoreKey { get; set; }")]           // reached by @via, no @spine: nullable as today
    [InlineData("public long UnitsSoldOrZero { get; set; }")]     // @default alone, no @spine
    [InlineData("public long? UnitsSold { get; set; }")]
    [InlineData("public decimal UnitsPerSaleOrZero { get; set; }")]
    [InlineData("public decimal? UnitsPerSale { get; set; }")]
    public void Without_spine_a_key_reached_by_via_stays_nullable_and_a_defaulted_measure_is_not(string property)
    {
        Assert.Contains("    " + property + "\n", SpineRow("SalesByStore"));
    }

    [Fact]
    public void The_spine_report_rows_and_their_mapping_compile()
    {
        var ctx = RunnerContext(LoadSpineModel(), Config(includeNames: true));
        var files = new IGenerator[]
            {
                new EntityGenerator(), new DbContextGenerator(), new FilterAllowlistGenerator(), new NamesGenerator(),
            }
            .SelectMany(g => g.Generate(ctx)).ToList();
        Assert.Contains(files, f => f.Path == "StoreSales.g.cs");
        var trees = files
            .Select(f => CSharpSyntaxTree.ParseText(f.Content, new CSharpParseOptions(LanguageVersion.CSharp12), path: f.Path))
            .ToList();
        var comp = CSharpCompilation.Create(
            "report_spine_rows_" + Guid.NewGuid().ToString("N"), trees,
            DbContextCompileTests.BuildReferences(),
            new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary));
        var errors = comp.GetDiagnostics()
            .Where(d => d.Severity == DiagnosticSeverity.Error)
            .Select(d => $"{d.Location.GetLineSpan().Path}: {d.Id}: {d.GetMessage()}")
            .ToList();
        Assert.True(errors.Count == 0, string.Join("\n", errors));
    }

    [Fact]
    public void Fields_are_emitted_in_Table_B_order()
    {
        var row = RowOf(Cube());
        var order = new[]
        {
            "Store", "Channel", "Status", "StoreRegion", "SoldAtHour", "SoldAtDay", "SoldAtMonth",
            "BookedAtHour", "SoldOnWeek", "Sales", "Channels", "UnitsSold", "Revenue", "TotalWeight",
            "TotalScore", "AvgUnits", "AvgScore", "MinUnits", "LastSoldAt", "MaxWeight", "UnitsPerSale",
        }.Select(p => row.IndexOf($" {p} {{ get; set; }}", StringComparison.Ordinal)).ToList();
        Assert.DoesNotContain(-1, order);
        Assert.Equal(order.OrderBy(i => i).ToList(), order);
    }

    [Fact]
    public void A_column_is_the_naming_strategy_on_the_derived_name_and_never_the_of_fields_column()
    {
        // `Sale.storeId` declares @column: store_fk. The report column is `store`.
        var literal = RowOf(Cube());
        Assert.Contains("[Column(\"store\")]", literal);
        Assert.Contains("[Column(\"soldAtHour\")]", literal);
        Assert.DoesNotContain("store_fk", literal);

        var snake = RowOf(Cube(), Config(ColumnNamingStrategy.SnakeCase));
        Assert.Contains("[Column(\"sold_at_hour\")]", snake);
        Assert.Contains("[Column(\"units_per_sale\")]", snake);
        Assert.DoesNotContain("store_fk", snake);
    }

    [Fact]
    public void A_report_row_binds_by_literal_even_when_the_names_generator_runs()
    {
        // A project may run `entity` without `names`, and an ejected `names` may predate reports.
        var files = EmitAll(RunnerContext(Cube(), Config(includeNames: true)));
        Assert.Contains("SalesCubeNames.g.cs", files.Keys);
        Assert.DoesNotContain("SalesCubeNames", files["SalesCube.g.cs"]);
        Assert.DoesNotContain("SalesCubeNames", files["AppDbContext.g.cs"]);
        // An entity in the same run still binds through its artifact.
        Assert.Contains("[Table(SaleNames.SourcePrimaryTable)]", files["Sale.g.cs"]);
    }

    [Fact]
    public void An_enum_dimension_declares_its_enum_and_reads_it_as_text()
    {
        var files = EmitAll(RunnerContext(Cube()));
        Assert.Contains("    public enum SalesCubeStatus { OPEN, PAID }", files["SalesCube.g.cs"]);
        Assert.Contains(
            "        modelBuilder.Entity<SalesCube>().Property(x => x.Status).HasConversion<string>();",
            files["AppDbContext.g.cs"]);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public void The_row_and_its_mapping_compile(bool includeNames)
    {
        var ctx = RunnerContext(Cube(), Config(includeNames: includeNames));
        var generators = new List<IGenerator> { new EntityGenerator(), new DbContextGenerator(), new FilterAllowlistGenerator() };
        if (includeNames) generators.Add(new NamesGenerator());
        var files = generators.SelectMany(g => g.Generate(ctx)).ToList();

        var trees = files
            .Select(f => CSharpSyntaxTree.ParseText(f.Content, new CSharpParseOptions(LanguageVersion.CSharp12), path: f.Path))
            .ToList();
        var comp = CSharpCompilation.Create(
            "report_rows_" + Guid.NewGuid().ToString("N"), trees,
            DbContextCompileTests.BuildReferences(),
            new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary));
        var errors = comp.GetDiagnostics()
            .Where(d => d.Severity == DiagnosticSeverity.Error)
            .Select(d => $"{d.Location.GetLineSpan().Path}: {d.Id}: {d.GetMessage()}")
            .ToList();
        Assert.True(errors.Count == 0, string.Join("\n", errors));
    }

    // ---------------------------------------------------------------------
    // The runner
    // ---------------------------------------------------------------------

    [Fact]
    public void A_report_whose_DbSet_name_collides_with_an_entitys_is_refused()
    {
        // Report `Sales` and entity `Sale` both claim the DbSet property `Sales`.
        var root = Load(Report("Sales", "\"@kind\": \"view\", \"@view\": \"v_sales\"", measures: "\"revenue\""));
        var outDir = Path.Combine(Path.GetTempPath(), "report-rows-" + Guid.NewGuid().ToString("N"));
        try
        {
            var ex = Assert.Throws<ModelRefusedException>(() =>
                CodegenRunner.Run(Config() with { OutDir = outDir }, root, [new DbContextGenerator()]));
            Assert.Contains("ERR_COLLECTION_NAME_COLLISION", ex.Message);
            Assert.Contains("both generate \"Sales\" in the DbSet properties", ex.Message);
        }
        finally
        {
            if (Directory.Exists(outDir)) Directory.Delete(outDir, recursive: true);
        }
    }

    public static TheoryData<string, string, string, string> RowNameCollisions => new()
    {
        // report name, @dimensions, @measures, the phrase the message must carry
        { "Sales", "", "\"sales\"", "its measure \"sales\"" },
        { "Channel", "\"channel\"", "\"sales\"", "its dimension \"channel\"" },
        // A time dimension collides through its DERIVED name; the message names the item.
        { "SoldAtDay", "\"soldAt:day\"", "\"sales\"", "its dimension \"soldAt\"" },
    };

    [Theory]
    [MemberData(nameof(RowNameCollisions))]
    public void A_report_whose_derived_field_is_named_after_its_row_class_is_refused(
        string report, string dims, string measures, string names)
    {
        // CS0542: a member cannot be named after its enclosing type. `gen` must say so
        // rather than exit 0 and leave it to the adopter's build.
        var root = Load(Report(report, "\"@kind\": \"view\", \"@view\": \"v_x\"", dims, measures));
        foreach (var generator in new IGenerator[] { new EntityGenerator(), new DbContextGenerator() })
        {
            var ex = Assert.Throws<ModelRefusedException>(() => generator.Generate(RunnerContext(root)).ToList());
            Assert.Contains($"report \"{report}\"", ex.Message);
            Assert.Contains(names, ex.Message);
            Assert.Contains("rename the report or the", ex.Message);
        }
    }

    [Fact]
    public void A_sourceless_report_whose_item_is_named_after_it_is_not_refused()
    {
        // It generates no row, so there is no class for the name to collide with.
        var with = EmitAll(RunnerContext(Load(Report("Channel", "", "\"channel\"", "\"sales\""))));
        var without = EmitAll(RunnerContext(Load()));
        Assert.True(with.Remove("ChannelNames.g.cs"));
        Assert.Equal(without.Keys.OrderBy(k => k).ToList(), with.Keys.OrderBy(k => k).ToList());
        foreach (var (path, content) in without)
            Assert.True(content == with[path], $"{path} changed");
    }

    [Fact]
    public void A_sourceless_report_with_a_colliding_name_is_not_refused()
    {
        // It generates nothing, so it claims no name.
        var root = Load(Report("Sales", ""));
        var outDir = Path.Combine(Path.GetTempPath(), "report-rows-" + Guid.NewGuid().ToString("N"));
        try
        {
            var result = CodegenRunner.Run(Config() with { OutDir = outDir }, root, [new EntityGenerator(), new DbContextGenerator()]);
            Assert.DoesNotContain(result.Files, f => f.Path == "Sales.g.cs");
        }
        finally
        {
            if (Directory.Exists(outDir)) Directory.Delete(outDir, recursive: true);
        }
    }

    // ---------------------------------------------------------------------
    // What generates nothing, and what is refused
    // ---------------------------------------------------------------------

    private const string ObjectDimensionModel =
        """
        { "metadata.root": { "package": "acme::shop", "children": [
          { "object.value": { "name": "Address", "children": [
            { "field.string": { "name": "city" } }
          ] } },
          { "object.entity": { "name": "Sale", "children": [
            { "source.rdb": { "@table": "sales" } },
            { "field.long": { "name": "id", "@required": true } },
            { "field.object": { "name": "shipTo", "@objectRef": "Address", "@storage": "jsonb" } },
            { "identity.primary": { "name": "id", "@fields": ["id"] } },
            { "dimension.attribute": { "name": "destination", "@of": "Sale.shipTo" } },
            { "measure.aggregate": { "name": "sales", "@agg": "count", "@of": "Sale.id" } }
          ] } },
          { "object.report": { "name": "SalesByDestination", "@from": "Sale",
              "@dimensions": ["destination"], "@measures": ["sales"]<<SOURCE>> } }
        ] } }
        """;

    private static LoadResult TryLoadObjectDimension(bool viewBacked)
    {
        string source = viewBacked
            ? ", \"children\": [ { \"source.rdb\": { \"@kind\": \"view\", \"@view\": \"v_by_destination\" } } ]"
            : "";
        return new MetaDataLoader().Load(
            [new InMemoryStringSource(ObjectDimensionModel.Replace("<<SOURCE>>", source), id: "meta.shop.json")]);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public void A_dimension_over_a_field_object_is_refused_at_load_naming_the_dimension(bool viewBacked)
    {
        // D5: left alone, the row class silently had no property for the dimension, so the
        // report would read without the column it groups by. The loader refuses it, with or
        // without a source.
        var error = Assert.Single(TryLoadObjectDimension(viewBacked).Errors);
        Assert.Equal(ErrorCode.ERR_INVALID_DIMENSION, error.Code);
        Assert.Contains("dimension 'destination'", error.Message);
        Assert.Contains("a report cannot group by", error.Message);
    }

    [Fact]
    public void An_abstract_report_is_refused_at_load()
    {
        // R11: an abstract object gets no class in this port, and no port reads or serves an
        // abstract report, so the loader refuses it.
        string report = Report("SalesTotal", "\"@kind\": \"view\", \"@view\": \"v_sales\"")
            .Replace("\"name\": \"SalesTotal\",", "\"name\": \"SalesTotal\", \"abstract\": true,");
        Assert.Contains("\"abstract\": true", report);
        var error = Assert.Single(TryLoad(report).Errors);
        Assert.Equal(ErrorCode.ERR_INVALID_REPORT, error.Code);
        Assert.Contains("a report cannot be abstract", error.Message);
    }

    // rc.21 fix round (I3): a dimension over a @stringValueMap enum reads its stored strings — the
    // row model carries the map from its type source, so the row gets the member <-> stored-string
    // converter (which throws on an unknown stored value), not the name-based HasConversion<string>().
    [Fact]
    public void A_string_value_map_enum_dimension_reads_its_stored_strings()
    {
        var model = ModelTemplate.Replace(
            "{ \"field.enum\": { \"name\": \"status\", \"@required\": true, \"@values\": [\"OPEN\", \"PAID\"] } }",
            "{ \"field.enum\": { \"name\": \"status\", \"@required\": true, \"@values\": [\"OPEN\", \"PAID\"], \"@stringValueMap\": { \"OPEN\": \"open_v1\", \"PAID\": \"paid_v1\" } } }")
            .Replace("<<REPORTS>>", Report("SalesCube", "\"@kind\": \"view\", \"@view\": \"v_sales_cube\"", AllDimensions, AllMeasures));
        var load = new MetaDataLoader().Load([new InMemoryStringSource(model, id: "shop.json")]);
        Assert.Empty(load.Errors);
        var context = EmitAll(RunnerContext(load.Root))["AppDbContext.g.cs"];
        var line = context.Split('\n').Single(l => l.Contains("Entity<SalesCube>().Property(x => x.Status)"));
        Assert.Contains("? \"open_v1\" :", line);
        Assert.Contains("UnmappedEnumStoredValue<", line);
    }
}

// ReportGeneratedServerFactory — the C# GENERATED-server lane for the FR-044 report
// corpus.
//
// Runs the real MetaObjects.Codegen generators (Entity + DbContext + FilterAllowlist
// + Routes + Names) on the report model (its base tables and view-backed reports — one of
// them, ProductRevenue, a @spine report with a defaulted measure — and one sourceless
// report), Roslyn-compiles the emitted sources in-memory, and hosts them on Kestrel against
// Testcontainers Postgres (or, for StartSqliteAsync / StartMySqlAsync, a SQLite file / a
// MySQL database) with the views present. The exact sets are `ExpectedRoutedNames`
// and `SourcelessReport` below, not this prose. A failing scenario is a real generator bug
// (RoutesGenerator / DbContextGenerator / FilterAllowlistGenerator / ReportRows), never
// something fixed by hand-editing emitted code.
//
// Mirrors ProjectionGeneratedServerFactory. The routes to mount are chosen by
// RoutesGenerator.AppliesTo over the DECLARED nodes, and must be exactly the entities
// and served reports listed below: the sourceless InvoiceDays sits in the model so that a
// generator which serves every report it finds fails here.
//
// No JSON options are configured on the host. The date wire format under test
// (`issuedOnMonth` as YYYY-MM-DD) is what the generated row's DateOnly property gives by
// default, which is what an adopter mounting these routes gets.

using MetaObjects.Meta;
using System.Reflection;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using MetaObjects.Codegen;
using MetaObjects.Codegen.Generators;
using MetaObjects.IntegrationTests.Runner;
using MetaObjects.Loader;

namespace MetaObjects.IntegrationTests.Api;

internal sealed class ReportGeneratedServerFactory : IAsyncDisposable
{
    private const string GeneratedNamespace = "MetaObjects.ApiContract.ReportGenerated";

    // Compiled once per test run: every scenario still boots a fresh host over a fresh database.
    private static readonly Lazy<(Assembly Assembly, IReadOnlyList<string> RoutedNames)> Compiled = new(CompileGeneratedServer);

    // Ordinal order. InvoiceDays is in the model and declares no source.
    private static readonly string[] ExpectedRoutedNames =
        ["Category", "ExportCells", "ExportLine", "Invoice", "InvoiceCalendar", "InvoiceDisputes", "InvoiceStatusTotals", "InvoiceTotals",
         "InvoicesByMonth", "Product", "ProductRefunds", "ProductRevenue", "Reading", "ReadingLog", "Sale", "SalesByCategory", "SalesBySku", "Ticket", "TicketsByTags"];
    private const string SourcelessReport = "InvoiceDays";

    // The row cap the report routes are built with: ReadingLog has one row more, so the cap
    // scenarios tell "exactly the cap" from "past it" (report/README.md).
    private const int ReportCorpusMaxRows = 60;

    private readonly ScenarioEngine _engine;
    private readonly string _connectionString;
    private readonly WebApplication _app;

    public string BaseUrl { get; }

    private ReportGeneratedServerFactory(ScenarioEngine engine, string connectionString, WebApplication app, string baseUrl)
    {
        _engine = engine;
        _connectionString = connectionString;
        _app = app;
        BaseUrl = baseUrl;
    }

    public static Task<ReportGeneratedServerFactory> StartAsync(PostgresContainer pg) =>
        StartAsync(ScenarioEngine.Postgres, pg.ConnectionString);

    /// <summary>The same generated server over a SQLite database file the caller owns.</summary>
    public static Task<ReportGeneratedServerFactory> StartSqliteAsync(string databasePath) =>
        StartAsync(ScenarioEngine.Sqlite, $"Data Source={databasePath}");

    /// <summary>The same generated server over a MySQL database (a fresh, empty one).</summary>
    public static Task<ReportGeneratedServerFactory> StartMySqlAsync(MySqlDatabase mysql) =>
        StartAsync(ScenarioEngine.MySql, mysql.ConnectionString);

    private static async Task<ReportGeneratedServerFactory> StartAsync(ScenarioEngine engine, string connectionString)
    {
        await ReportFixture.ProvisionSchemaAsync(connectionString, engine);

        var (assembly, routedNames) = Compiled.Value;
        var dbContextType = MetaObjects.IntegrationTests.GeneratedTypes.Find(assembly, $"{GeneratedNamespace}.AppDbContext")
            ?? throw new InvalidOperationException("generated AppDbContext type not found");

        var builder = WebApplication.CreateBuilder();
        LoopbackKestrel.BindAnyPort(builder);
        builder.Logging.ClearProviders();
        // Host concern, not generator output: the generated routes return the row object and
        // the host owns serialization, so an enum dimension (InvoiceStatusTotals.status)
        // reaches the wire as its string symbol only because the host asks for it, exactly
        // as the TPH lane does for its discriminator.
        builder.Services.ConfigureHttpJsonOptions(o =>
            o.SerializerOptions.Converters.Add(new System.Text.Json.Serialization.JsonStringEnumConverter()));
        RegisterGeneratedDbContext(builder.Services, dbContextType, engine, connectionString);

        var app = builder.Build();

        // Mount every generated Map<Name>Routes(app, "/api") — the base entities' writable
        // sets and the served reports' read-only ones. The entities are mounted so the
        // lane also proves the two coexist; only the reports' routes carry scenarios.
        foreach (var name in routedNames)
        {
            var routesType = MetaObjects.IntegrationTests.GeneratedTypes.Find(assembly, $"{GeneratedNamespace}.{name}Routes")
                ?? throw new InvalidOperationException($"generated {name}Routes type not found");
            var mapMethod = routesType.GetMethod($"Map{name}Routes", BindingFlags.Public | BindingFlags.Static)
                ?? throw new InvalidOperationException($"generated Map{name}Routes method not found");
            mapMethod.Invoke(null, new object[] { app, "/api" });
        }

        await app.StartAsync();
        return new ReportGeneratedServerFactory(engine, connectionString, app, LoopbackKestrel.BoundUrl(app));
    }

    public async Task ApplySeedAsync() =>
        await ReportFixture.ApplySeedAsync(_connectionString, ApiContractCorpusPaths.ReportSeedFile, _engine);

    public async ValueTask DisposeAsync()
    {
        try { await _app.StopAsync(); } catch { /* ignored */ }
        try { await _app.DisposeAsync(); } catch { /* ignored */ }
    }

    private static (Assembly Assembly, IReadOnlyList<string> RoutedNames) CompileGeneratedServer()
    {
        var loadResult = new MetaDataLoader().Load([new FileSource(ApiContractCorpusPaths.ReportMetaJson)]);
        // ADR-0058 — the corpus's committed naming rule, not a hardcoded default.
        loadResult.Root.PhysicalNaming = ApiContractCorpusPaths.Naming;
        loadResult.Root.WireFormat = ApiContractCorpusPaths.Wire;
        if (loadResult.Errors.Count != 0)
            throw new InvalidOperationException(
                "report corpus metadata failed to load: " +
                string.Join("; ", loadResult.Errors.Select(e => e.ToString())));

        var root = loadResult.Root;
        // Asked of the DECLARED nodes: exactly `ExpectedRoutedNames` — the base entities and
        // the served reports, and not the sourceless InvoiceDays. So a generator that serves
        // every report it finds (or none) fails here by name instead of as a run of 404s.
        var routedNames = root.Objects()
            .Where(o => RoutesGenerator.AppliesTo(o, root))
            .Select(o => CSharpNaming.Pascal(o.Name))
            .OrderBy(n => n, StringComparer.Ordinal)
            .ToList();
        if (!routedNames.SequenceEqual(ExpectedRoutedNames))
            throw new InvalidOperationException(
                "expected routes for exactly " + string.Join(", ", ExpectedRoutedNames) +
                ", got: " + string.Join(", ", routedNames));

        // The report-export generator is WIRED for this lane: listing it is what puts the `?format=`
        // branch into the report list routes. Its cap is the lane's row cap, so ReadingLog's 61 rows
        // trip export_too_large, and its XML nulls are pinned to xsi:nil (the corpus compares that form).
        var reportExport = new ReportExportGenerator { MaxRows = ReportCorpusMaxRows, XmlNulls = ReportExportXmlNulls.Nil };
        var routes = new RoutesGenerator { ReportMaxRows = ReportCorpusMaxRows };
        var ctx = new GenContext
        {
            Generators = [routes, reportExport],
            Entities = root.Objects(),
            Root = root,
            Config = new GenConfig
            {
                OutDir = "/unused",
                Namespace = GeneratedNamespace,
                ColumnNamingStrategy = ApiContractCorpusPaths.Naming.Columns,
                EmitAbstractShapes = false,
                // The entities bind through their names artifacts; compiling the output proves every
                // <Name>Names class a generated file refers to was emitted.
                IncludeNames = true,
            },
        };

        var files = new EntityGenerator().Generate(ctx)
            .Concat(new DbContextGenerator().Generate(ctx))
            .Concat(new FilterAllowlistGenerator().Generate(ctx))
            .Concat(routes.Generate(ctx))
            .Concat(new NamesGenerator().Generate(ctx))
            .Concat(reportExport.Generate(ctx))
            .ToList();

        // The emitted tree itself: a routes file for each expected name, and only a names
        // file for the sourceless report.
        foreach (var name in ExpectedRoutedNames)
            if (!files.Any(f => Path.GetFileName(f.Path) == name + "Routes.g.cs"))
                throw new InvalidOperationException($"no {name}Routes.g.cs was generated");
        // ...and an export module for each served report and served entity (the shared writer once), none for the sourceless one.
        var exportFiles = files.Where(f => f.Path.EndsWith("Export.g.cs", StringComparison.Ordinal) || Path.GetFileName(f.Path) == "ReportExportWriter.g.cs")
            .Select(f => Path.GetFileName(f.Path)).OrderBy(p => p, StringComparer.Ordinal).ToList();
        var wantExport = ExpectedRoutedNames.Select(n => n + "Export.g.cs").Append("ReportExportWriter.g.cs")
            .OrderBy(p => p, StringComparer.Ordinal).ToList();
        if (!exportFiles.SequenceEqual(wantExport))
            throw new InvalidOperationException(
                "expected export files " + string.Join(", ", wantExport) + ", got: " + string.Join(", ", exportFiles));
        // Every object has names; a report with no view has nothing else.
        var sourcelessFiles = files.Where(f => f.Path.Contains(SourcelessReport, StringComparison.Ordinal))
            .Select(f => Path.GetFileName(f.Path)).ToList();
        if (!sourcelessFiles.SequenceEqual([$"{SourcelessReport}Names.g.cs"]))
            throw new InvalidOperationException(
                $"the sourceless report {SourcelessReport} must generate its names file and nothing else, got: " +
                string.Join(", ", sourcelessFiles));

        var trees = files
            .Select(f => CSharpSyntaxTree.ParseText(f.Content, new CSharpParseOptions(LanguageVersion.CSharp12)))
            .ToArray();

        var refs = BuildReferenceSet();
        var comp = CSharpCompilation.Create(
            "apicontract_report_generated_" + Guid.NewGuid().ToString("N"),
            trees, refs,
            // Item 14: a concurrent Roslyn build inside a test host that is already running the
            // other api-contract servers' builds flaked; one thread per compilation is deterministic.
            new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary, concurrentBuild: false));

        using var ms = new MemoryStream();
        var emit = comp.Emit(ms);
        if (!emit.Success)
        {
            var errors = emit.Diagnostics
                .Where(d => d.Severity == DiagnosticSeverity.Error)
                .Select(d => $"{d.Id}: {d.GetMessage()}")
                .ToList();
            throw new InvalidOperationException(
                "generated report server failed to compile:\n  " + string.Join("\n  ", errors));
        }

        ms.Seek(0, SeekOrigin.Begin);
        return (Assembly.Load(ms.ToArray()), routedNames);
    }

    private static List<MetadataReference> BuildReferenceSet()
    {
        var byFileName = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        var tpa = (string?)AppContext.GetData("TRUSTED_PLATFORM_ASSEMBLIES") ?? "";
        foreach (var path in tpa.Split(Path.PathSeparator))
            if (path.Length > 0 && path.EndsWith(".dll", StringComparison.OrdinalIgnoreCase))
                byFileName[Path.GetFileName(path)] = path;

        var aspNetDir = Path.GetDirectoryName(typeof(WebApplication).Assembly.Location);
        if (aspNetDir is not null && Directory.Exists(aspNetDir))
            foreach (var dll in Directory.EnumerateFiles(aspNetDir, "*.dll"))
                byFileName[Path.GetFileName(dll)] = dll;

        return byFileName.Values
            .Select(loc => (MetadataReference)MetadataReference.CreateFromFile(loc))
            .ToList();
    }

    private static void RegisterGeneratedDbContext(
        IServiceCollection services, Type dbContextType, ScenarioEngine engine, string connString)
    {
        var addDbContext = typeof(EntityFrameworkServiceCollectionExtensions)
            .GetMethods(BindingFlags.Public | BindingFlags.Static)
            .First(m => m.Name == "AddDbContext"
                        && m.IsGenericMethodDefinition
                        && m.GetGenericArguments().Length == 1
                        && m.GetParameters().Length == 4)
            .MakeGenericMethod(dbContextType);

        // Provider choice lives on the engine (ScenarioEngineExtensions.UseEngine) — the one
        // MySqlServerVersion pin too, so the provider and the mysql:8.4 image cannot drift apart.
        Action<DbContextOptionsBuilder> configure = opts => opts.UseEngine(engine, connString);
        addDbContext.Invoke(null, new object?[]
        {
            services, configure, ServiceLifetime.Scoped, ServiceLifetime.Scoped,
        });
    }
}

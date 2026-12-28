// GeneratedAuthorServerFactory — SP-F Unit 3.
//
// Hosts the GENERATED C# ASP.NET minimal-API routes over the GENERATED EF Core
// AppDbContext, on a real ASP.NET Core host (Kestrel), against a Testcontainers
// Postgres backend. Unlike the Java/Kotlin/Python seam ports (in-memory repo),
// C#'s stack is FULLY generated — routes + AppDbContext — so the whole generated
// server is exercised end-to-end, like SP-B's full-stack TS lane.
//
// THE GUARDRAIL: the routes/AppDbContext/entity/filter-allowlist are produced by
// the real MetaObjects.Codegen generators (EntityGenerator + DbContextGenerator +
// FilterAllowlistGenerator + RoutesGenerator) for the api-contract corpus's Author
// entity, compiled in-memory by Roslyn, and hosted UNMODIFIED. No hand-written
// routes. A failing scenario is a real generator bug to fix at the generator.
//
// Hosting mechanism:
//   1. Load fixtures/api-contract-conformance/meta.json (the corpus Author model).
//   2. Run the four generators → C# source strings.
//   3. Roslyn-compile them into an assembly, referencing the loaded runtime
//      assemblies + MetaObjects.Codegen.dll (the FilterParser/EfCoreFilterDispatch
//      runtime helpers the emitted routes call).
//   4. Build a WebApplication, register the generated AppDbContext (Npgsql →
//      Testcontainers PG), and reflectively invoke the generated
//      AuthorRoutes.MapAuthorRoutes(app, "/api") extension. Start Kestrel on a
//      free loopback port.
//   5. Provision the schema (canonical authors DDL) + expose an HttpClient.
//
// The schema DDL here matches the hand-rolled AuthorApiServer's authors table
// (bigserial id, the corpus column types). It is provisioning scaffolding, not the
// artifact under test — the artifact is the generated routes + AppDbContext.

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
using MetaObjects;
using MetaObjects.Codegen;
using MetaObjects.Codegen.Generators;
using MetaObjects.IntegrationTests.Runner;
using MetaObjects.Loader;
using Microsoft.AspNetCore.Http;
using Npgsql;

namespace MetaObjects.IntegrationTests.Api;

/// <summary>
/// Compiles + hosts the GENERATED Author server (routes + AppDbContext) against a
/// Testcontainers Postgres backend. One instance per test (fresh container).
/// </summary>
internal sealed class GeneratedAuthorServerFactory : IAsyncDisposable
{
    private const string GeneratedNamespace = "MetaObjects.ApiContract.Generated";

    // Compiled once per test run: every scenario still boots a fresh host over a fresh database.
    private static readonly Lazy<Assembly> Compiled = new(() => CompileGeneratedServer(RoutesSort.AllScalars));
    private static readonly Lazy<Assembly> CompiledDeclaredSort = new(() => CompileGeneratedServer(RoutesSort.Declared));
    private static readonly Lazy<string> ServedMetaJson = new(LoadServedMetaJson);

    // ISO-8601 without zone — matches the seed/wire format and the hand-rolled
    // AuthorApiServer's formatter (the corpus expects this exact shape).
    private const string TimestampFmt = "yyyy-MM-ddTHH:mm:ss";

    private readonly PostgresContainer _pg;
    private readonly WebApplication _app;

    public string BaseUrl { get; }

    private GeneratedAuthorServerFactory(PostgresContainer pg, WebApplication app, string baseUrl)
    {
        _pg = pg;
        _app = app;
        BaseUrl = baseUrl;
    }

    public static async Task<GeneratedAuthorServerFactory> StartAsync(PostgresContainer pg, RoutesSort sort = RoutesSort.AllScalars)
    {
        // Provision the authors schema on the container (bigserial id so EF's
        // ValueGeneratedOnAdd key convention round-trips create → server-assigned id).
        await using (var c = new NpgsqlConnection(pg.ConnectionString))
        {
            await c.OpenAsync();
            await using var cmd = c.CreateCommand();
            cmd.CommandText = @"
                CREATE TABLE IF NOT EXISTS ""authors"" (
                    id BIGSERIAL PRIMARY KEY,
                    name VARCHAR(100) NOT NULL,
                    bio VARCHAR(1000),
                    -- ADR-0036 Wave 2: a default field.timestamp is an absolute instant →
                    -- the generated EF model binds CreatedAt to DateTimeOffset, which Npgsql
                    -- reads from a `timestamp with time zone` (timestamptz) column.
                    ""createdAt"" TIMESTAMPTZ NOT NULL,
                    -- FR-037 R1: the @mutability ""writeOnce"" column. The GENERATED artifact
                    -- must be the thing that freezes it after create — that is the point of
                    -- this lane (the DbContext emits SetAfterSaveBehavior(Ignore) for it).
                    ""issuedCurrency"" VARCHAR(3),
                    -- Issue #203 / ADR-0045: the @autoSet timestamp columns (onCreate / onUpdate).
                    -- Not @required → nullable DateTimeOffset? in the generated EF model; the
                    -- generated CRUD stamps them (insert stamps both, update bumps autoUpdatedAt).
                    ""autoCreatedAt"" TIMESTAMPTZ,
                    ""autoUpdatedAt"" TIMESTAMPTZ
                )";
            await cmd.ExecuteNonQueryAsync();
        }

        var generatedAssembly = (sort == RoutesSort.Declared ? CompiledDeclaredSort : Compiled).Value;
        var dbContextType = MetaObjects.IntegrationTests.GeneratedTypes.Find(generatedAssembly, $"{GeneratedNamespace}.AppDbContext")
            ?? throw new InvalidOperationException("generated AppDbContext type not found");
        var routesType = MetaObjects.IntegrationTests.GeneratedTypes.Find(generatedAssembly, $"{GeneratedNamespace}.AuthorRoutes")
            ?? throw new InvalidOperationException("generated AuthorRoutes type not found");

        var builder = WebApplication.CreateBuilder();
        LoopbackKestrel.BindAnyPort(builder);
        // Quiet the host (no console spew during the test run).
        builder.Logging.ClearProviders();

        // ADR-0036 Wave 2 — a default field.timestamp binds to DateTimeOffset (timestamptz).
        // The api-contract corpus authors an instant body field with NO offset
        // ("2026-02-01T10:00:00"); System.Text.Json would attach the HOST machine's local
        // offset, and Npgsql rejects a non-UTC DateTimeOffset on a timestamptz write. Interpret
        // an offset-less instant as UTC (the cross-port wire contract for an instant field), so
        // the generated EF write succeeds regardless of the CI host's timezone.
        builder.Services.Configure<Microsoft.AspNetCore.Http.Json.JsonOptions>(o =>
            o.SerializerOptions.Converters.Add(new UtcDateTimeOffsetConverter()));

        // Register the GENERATED AppDbContext, pointed at the Testcontainers PG.
        // AddDbContext<TContext> needs the closed generic type at runtime, so
        // dispatch reflectively to the compiled DbContext type.
        RegisterGeneratedDbContext(builder.Services, dbContextType, pg.ConnectionString);

        var app = builder.Build();

        // Invoke the GENERATED route-registration extension:
        //   AuthorRoutes.MapAuthorRoutes(app, "/api")
        var mapMethod = routesType.GetMethod("MapAuthorRoutes", BindingFlags.Public | BindingFlags.Static)
            ?? throw new InvalidOperationException("generated MapAuthorRoutes method not found");
        mapMethod.Invoke(null, new object[] { app, "/api" });

        var metaBody = ServedMetaJson.Value;
        app.MapGet($"/api{MetaEndpoint.MetaRoutePath}", () => Results.Text(metaBody, "application/json"));

        await app.StartAsync();
        return new GeneratedAuthorServerFactory(pg, app, LoopbackKestrel.BoundUrl(app));
    }

    public async ValueTask DisposeAsync()
    {
        try { await _app.StopAsync(); } catch { /* ignored */ }
        try { await _app.DisposeAsync(); } catch { /* ignored */ }
    }

    // ----- generate + compile -----

    private static string LoadServedMetaJson()
    {
        var loadResult = new MetaDataLoader().Load([new FileSource(ApiContractCorpusPaths.MetaJson)]);
        if (loadResult.Errors.Count != 0)
            throw new InvalidOperationException(
                "corpus metadata failed to load: " +
                string.Join("; ", loadResult.Errors.Select(e => e.ToString())));
        return MetaEndpoint.MetaJson(loadResult.Root);
    }

    /// <summary>
    /// Run the four C# generators on the corpus Author model and Roslyn-compile the
    /// emitted sources into an in-memory assembly. The emitted code is hosted
    /// unmodified — this is the artifact under test.
    /// </summary>
    private static Assembly CompileGeneratedServer(RoutesSort sort)
    {
        var loadResult = new MetaDataLoader().Load(
            [new FileSource(ApiContractCorpusPaths.MetaJson)]);
        // ADR-0058 — the corpus's committed naming rule, not a hardcoded default.
        loadResult.Root.PhysicalNaming = ApiContractCorpusPaths.Naming;
        loadResult.Root.WireFormat = ApiContractCorpusPaths.Wire;
        if (loadResult.Errors.Count != 0)
            throw new InvalidOperationException(
                "corpus metadata failed to load: " +
                string.Join("; ", loadResult.Errors.Select(e => e.ToString())));

        var ctx = new GenContext
        {
            Entities = loadResult.Root.Objects(),
            Root = loadResult.Root,
            // Literal column naming + the canonical /api prefix so the emitted
            // [Column] names address the provisioned schema's exact columns.
            Config = new GenConfig
            {
                OutDir = "/unused",
                Namespace = GeneratedNamespace,
                ColumnNamingStrategy = ApiContractCorpusPaths.Naming.Columns,
                EmitAbstractShapes = false,
                // GenConfig.IncludeNames defaults to false (§A6 task 4); without it
                // here the entity/DbContext output below never references the
                // <Entity>Names constants, and the .Concat(new NamesGenerator()...)
                // a few lines down is dead input the compile never depends on. This
                // is the only lane that proves an <Entity>Names.NAME reference
                // actually RESOLVES against a real EF Core compile.
                IncludeNames = true,
            },
        };

        // The full generated stack: entity + DbContext + filter allowlist + routes +
        // names (§A6, task 4 — the entity/DbContext output now references the names
        // artifact, so it must be part of the same compiled server).
        var files = new EntityGenerator().Generate(ctx)
            .Concat(new DbContextGenerator().Generate(ctx))
            .Concat(new FilterAllowlistGenerator().Generate(ctx))
            .Concat(new RoutesGenerator { Sort = sort }.Generate(ctx))
            .Concat(new NamesGenerator().Generate(ctx))
            .ToList();

        var trees = files
            .Select(f => CSharpSyntaxTree.ParseText(
                f.Content, new CSharpParseOptions(LanguageVersion.CSharp12)))
            .ToArray();

        var refs = BuildReferenceSet();

        var comp = CSharpCompilation.Create(
            "apicontract_generated_" + Guid.NewGuid().ToString("N"),
            trees, refs,
            new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary));

        using var ms = new MemoryStream();
        var emit = comp.Emit(ms);
        if (!emit.Success)
        {
            var errors = emit.Diagnostics
                .Where(d => d.Severity == DiagnosticSeverity.Error)
                .Select(d => $"{d.Id}: {d.GetMessage()}")
                .ToList();
            throw new InvalidOperationException(
                "generated Author server failed to compile:\n  " + string.Join("\n  ", errors));
        }

        ms.Seek(0, SeekOrigin.Begin);
        return Assembly.Load(ms.ToArray());
    }

    // The metadata-reference set the emitted server compiles against. The emitted
    // routes/AppDbContext span the BCL, EF Core, Npgsql, the ASP.NET Core shared
    // framework (minimal-API Results/IResult/IEndpointRouteBuilder/RouteData), and
    // the MetaObjects.Codegen runtime helpers. Union three sources, deduped by file
    // name (last-writer-wins is fine — these are version-matched):
    //   1. TRUSTED_PLATFORM_ASSEMBLIES — BCL + every package/project dep resolved
    //      into this test assembly (EF Core, Npgsql, MetaObjects.Codegen, ...).
    //   2. The ASP.NET Core shared-framework directory — the Microsoft.AspNetCore.*
    //      assemblies are NOT all in TPA and are loaded lazily, so add them all.
    private static List<MetadataReference> BuildReferenceSet()
    {
        var byFileName = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);

        // 1) Trusted platform assemblies (BCL + deps).
        var tpa = (string?)AppContext.GetData("TRUSTED_PLATFORM_ASSEMBLIES") ?? "";
        foreach (var path in tpa.Split(Path.PathSeparator))
            if (path.Length > 0 && path.EndsWith(".dll", StringComparison.OrdinalIgnoreCase))
                byFileName[Path.GetFileName(path)] = path;

        // 2) The ASP.NET Core shared framework — resolve its directory from a loaded
        //    ASP.NET type, then add every assembly in it.
        var aspNetDir = Path.GetDirectoryName(typeof(WebApplication).Assembly.Location);
        if (aspNetDir is not null && Directory.Exists(aspNetDir))
            foreach (var dll in Directory.EnumerateFiles(aspNetDir, "*.dll"))
                byFileName[Path.GetFileName(dll)] = dll;

        return byFileName.Values
            .Select(loc => (MetadataReference)MetadataReference.CreateFromFile(loc))
            .ToList();
    }

    // Register the generated AppDbContext via AddDbContext<TContext>(opts =>
    // opts.UseNpgsql(connString)) — reflectively, because the closed DbContext type
    // is only known at runtime (it lives in the compiled-in-memory assembly).
    private static void RegisterGeneratedDbContext(
        IServiceCollection services, Type dbContextType, string connString)
    {
        // AddDbContext<TContext>(this IServiceCollection, Action<DbContextOptionsBuilder>,
        //                        ServiceLifetime, ServiceLifetime)
        var addDbContext = typeof(EntityFrameworkServiceCollectionExtensions)
            .GetMethods(BindingFlags.Public | BindingFlags.Static)
            .First(m => m.Name == "AddDbContext"
                        && m.IsGenericMethodDefinition
                        && m.GetGenericArguments().Length == 1
                        && m.GetParameters().Length == 4)
            .MakeGenericMethod(dbContextType);

        Action<DbContextOptionsBuilder> configure = opts => opts.UseNpgsql(connString);

        addDbContext.Invoke(null, new object?[]
        {
            services,
            configure,
            ServiceLifetime.Scoped,   // contextLifetime
            ServiceLifetime.Scoped,   // optionsLifetime
        });
    }

    // ----- seed / truncate (provisioning scaffolding; mirrors AuthorApiServer) -----

    public async Task TruncateAsync()
    {
        await using var c = new NpgsqlConnection(_pg.ConnectionString);
        await c.OpenAsync();
        await using var cmd = c.CreateCommand();
        cmd.CommandText = "TRUNCATE TABLE \"authors\" RESTART IDENTITY";
        await cmd.ExecuteNonQueryAsync();
    }

    /// <summary>
    /// Insert each seed row with its explicit id, then bump the bigserial sequence
    /// so the next implicit-id insert lands at max(id)+1 (create-201 depends on a
    /// deterministic next id). Mirrors the hand-rolled lane.
    /// </summary>
    public async Task ApplySeedAsync(IReadOnlyList<Dictionary<string, object?>> rows)
    {
        await TruncateAsync();
        await using var c = new NpgsqlConnection(_pg.ConnectionString);
        await c.OpenAsync();
        foreach (var r in rows)
        {
            await using var ins = c.CreateCommand();
            ins.CommandText =
                "INSERT INTO \"authors\" (id, name, bio, \"createdAt\", \"issuedCurrency\", \"autoCreatedAt\", \"autoUpdatedAt\") "
                + "VALUES (@id, @name, @bio, @ct, @ic, @ac, @au)";
            ins.Parameters.AddWithValue("@id", Convert.ToInt64(r["id"]));
            ins.Parameters.AddWithValue("@name", (string)r["name"]!);
            ins.Parameters.AddWithValue("@bio", r["bio"] is string b ? b : (object)DBNull.Value);
            ins.Parameters.AddWithValue("@ct", ParseTimestamp((string)r["createdAt"]!));
            ins.Parameters.AddWithValue("@ic",
                r.GetValueOrDefault("issuedCurrency") is string ic ? ic : (object)DBNull.Value);
            // Issue #203 / ADR-0045 — seed the OLD @autoSet sentinel via a DIRECT insert (NOT the
            // stamping generated POST) so the seeded row keeps the old value; the generated PATCH
            // then bumps autoUpdatedAt while autoCreatedAt stays old → the asserted divergence.
            ins.Parameters.AddWithValue("@ac",
                r.GetValueOrDefault("autoCreatedAt") is string ac ? ParseTimestamp(ac) : (object)DBNull.Value);
            ins.Parameters.AddWithValue("@au",
                r.GetValueOrDefault("autoUpdatedAt") is string au ? ParseTimestamp(au) : (object)DBNull.Value);
            await ins.ExecuteNonQueryAsync();
        }
        await using var bump = c.CreateCommand();
        bump.CommandText =
            "SELECT setval(pg_get_serial_sequence('authors', 'id'), "
            + "COALESCE((SELECT MAX(id) FROM authors), 1))";
        await bump.ExecuteScalarAsync();
    }

    // ----- helpers -----

    // ADR-0036 Wave 2 — the seed authors' createdAt instant is bound to the timestamptz
    // column as a UTC DateTime (Kind=Utc), the Npgsql write form for `timestamp with time
    // zone`. The naive seed strings (no offset) are interpreted as UTC instants.
    private static DateTime ParseTimestamp(string s) =>
        DateTime.SpecifyKind(
            DateTime.ParseExact(s, TimestampFmt, System.Globalization.CultureInfo.InvariantCulture,
                System.Globalization.DateTimeStyles.None),
            DateTimeKind.Utc);
}

/// <summary>
/// ADR-0036 Wave 2 — deserializes an instant body field to a UTC <see cref="DateTimeOffset"/>.
/// A no-offset ISO string ("2026-02-01T10:00:00") is read as UTC (the cross-port instant wire
/// contract) rather than picking up the host machine's local offset, so the generated EF write
/// onto a timestamptz column succeeds on any CI host. An explicit offset is honored then
/// converted to UTC. Serialization stays the System.Text.Json default (round-trip "o" form).
/// </summary>
internal sealed class UtcDateTimeOffsetConverter : System.Text.Json.Serialization.JsonConverter<DateTimeOffset>
{
    public override DateTimeOffset Read(
        ref System.Text.Json.Utf8JsonReader reader, Type typeToConvert, System.Text.Json.JsonSerializerOptions options)
    {
        string? raw = reader.GetString();
        var dto = DateTimeOffset.Parse(raw!, System.Globalization.CultureInfo.InvariantCulture,
            System.Globalization.DateTimeStyles.AssumeUniversal | System.Globalization.DateTimeStyles.AdjustToUniversal);
        return dto.ToUniversalTime();
    }

    public override void Write(
        System.Text.Json.Utf8JsonWriter writer, DateTimeOffset value, System.Text.Json.JsonSerializerOptions options) =>
        writer.WriteStringValue(value.ToUniversalTime().ToString("o", System.Globalization.CultureInfo.InvariantCulture));
}

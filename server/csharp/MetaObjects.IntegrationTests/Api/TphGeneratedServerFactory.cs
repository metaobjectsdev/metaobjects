// TphGeneratedServerFactory — FR-017: the C# GENERATED-server lane for TPH.
//
// Runs the real MetaObjects.Codegen generators (Entity + DbContext + FilterAllowlist
// + Routes) on the tph corpus model (Auth + Bridge/Coupon/Permit subtypes),
// Roslyn-compiles the emitted sources in-memory, and hosts them on a real ASP.NET
// Core host (Kestrel) against Testcontainers Postgres. The EMITTED AuthRoutes
// (polymorphic GET + per-subtype CRUD) is the artifact under test — a failing
// scenario is a real generator bug to fix in MetaObjects.Codegen, never by
// hand-editing the emitted code.
//
// Mirrors M2mGeneratedServerFactory. The one TPH-specific host concern: register a
// JsonStringEnumConverter so the discriminator enum property (Auth.Type) serializes
// as its string symbol ("Bridge"), matching the cross-port wire contract. This is
// host-level JSON config an adopter sets in their ASP.NET host (the generated routes
// return the entity object; the host owns serialization), NOT generator output.

using System.Collections.Concurrent;
using MetaObjects.Meta;
using System.Reflection;
using System.Text.Json.Serialization;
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

/// <summary>A host variant for the TPH lane: property naming, the host JSON naming policy, a changed
/// corpus model and the DDL it needs (see <see cref="SecretFieldsHost"/>).</summary>
internal sealed record TphHost(
    Func<MetaField, string>? PropertyNaming = null,
    System.Text.Json.JsonNamingPolicy? JsonPolicy = null,
    string? MetaJson = null,
    string? ExtraDdl = null,
    Action<System.Text.Json.JsonSerializerOptions>? ConfigureJson = null);

internal sealed class TphGeneratedServerFactory : IAsyncDisposable
{
    private const string GeneratedNamespace = "MetaObjects.ApiContract.TphGenerated";

    // Compiled once per generated code: every scenario still boots a fresh host over a fresh database.
    // The key is everything of the host that CompileGeneratedServer reads: whether there is one (it
    // sets api.unknownFields), its model and its property resolver. The JSON options and the DDL
    // belong to the host and the database, so hosts that differ only there share an assembly.
    private static readonly ConcurrentDictionary<
        (bool HasHost, string? MetaJson, Func<MetaField, string>? PropertyNaming),
        Lazy<(Assembly Assembly, IReadOnlyList<string> RouteEntities)>> Compiled = new();

    private readonly PostgresContainer _pg;
    private readonly WebApplication _app;

    public string BaseUrl { get; }

    private TphGeneratedServerFactory(PostgresContainer pg, WebApplication app, string baseUrl)
    {
        _pg = pg;
        _app = app;
        BaseUrl = baseUrl;
    }

    public static async Task<TphGeneratedServerFactory> StartAsync(PostgresContainer pg, TphHost? host = null)
    {
        await TphFixture.ProvisionSchemaAsync(pg.ConnectionString, host?.ExtraDdl);

        var (assembly, baseRouteEntities) = Compiled.GetOrAdd(
            (host is not null, host?.MetaJson, host?.PropertyNaming),
            key => new(() => CompileGeneratedServer(key.HasHost, key.MetaJson, key.PropertyNaming))).Value;
        var dbContextType = MetaObjects.IntegrationTests.GeneratedTypes.Find(assembly, $"{GeneratedNamespace}.AppDbContext")
            ?? throw new InvalidOperationException("generated AppDbContext type not found");

        var builder = WebApplication.CreateBuilder();
        LoopbackKestrel.BindAnyPort(builder);
        builder.Logging.ClearProviders();
        // TPH host concern: serialize the discriminator enum as its string symbol.
        builder.Services.ConfigureHttpJsonOptions(o =>
            o.SerializerOptions.Converters.Add(new JsonStringEnumConverter()));
        if (host is not null)
            builder.Services.ConfigureHttpJsonOptions(o =>
            {
                if (host.JsonPolicy is { } policy) o.SerializerOptions.PropertyNamingPolicy = policy;
                host.ConfigureJson?.Invoke(o.SerializerOptions);
            });
        RegisterGeneratedDbContext(builder.Services, dbContextType, pg.ConnectionString);

        var app = builder.Build();

        // Invoke each generated Map<Entity>Routes(app, "/api). For TPH only the BASE
        // entity emits a routes class (subtypes are folded in); the subtypes have no
        // <Sub>Routes type, so the lookup simply skips them.
        foreach (var entity in baseRouteEntities)
        {
            var routesType = MetaObjects.IntegrationTests.GeneratedTypes.Find(assembly, $"{GeneratedNamespace}.{entity}Routes");
            if (routesType is null) continue;
            var mapMethod = routesType.GetMethod($"Map{entity}Routes", BindingFlags.Public | BindingFlags.Static);
            mapMethod?.Invoke(null, new object[] { app, "/api" });
        }

        await app.StartAsync();
        return new TphGeneratedServerFactory(pg, app, LoopbackKestrel.BoundUrl(app));
    }

    public async Task ApplySeedAsync() =>
        await TphFixture.ApplySeedAsync(_pg.ConnectionString, ApiContractCorpusPaths.TphSeedFile);

    public async ValueTask DisposeAsync()
    {
        try { await _app.StopAsync(); } catch { /* ignored */ }
        try { await _app.DisposeAsync(); } catch { /* ignored */ }
    }

    private static (Assembly Assembly, IReadOnlyList<string> RouteEntities) CompileGeneratedServer(
        bool hasHost, string? metaJson, Func<MetaField, string>? propertyNaming)
    {
        var loadResult = new MetaDataLoader().Load([metaJson is { } json
            ? new InMemoryStringSource(json, id: "tph-variant.json")
            : new FileSource(ApiContractCorpusPaths.TphMetaJson)]);
        // ADR-0058 — the corpus's committed naming rule, not a hardcoded default.
        loadResult.Root.PhysicalNaming = ApiContractCorpusPaths.Naming;
        loadResult.Root.WireFormat = ApiContractCorpusPaths.Wire;
        // The host-variant credential tests post every spelling a client could forge for a denied field,
        // most of which are no declared field at all. They pin credential stripping, not unknown-field
        // handling (the default `api.unknownFields: reject` answers those with a 400, covered by the
        // api-contract corpus), so those servers run under `drop`.
        if (hasHost) loadResult.Root.Api = loadResult.Root.Api with { UnknownFields = UnknownFieldsMode.Drop };
        if (loadResult.Errors.Count != 0)
            throw new InvalidOperationException(
                "tph corpus metadata failed to load: " +
                string.Join("; ", loadResult.Errors.Select(e => e.ToString())));

        // Only the entities that actually emit a routes class (the TPH base + any
        // vanilla entity) — subtypes are folded into the base.
        var routeEntities = loadResult.Root.Objects()
            .Where(o => o.IsEntity() && !TphPlanBuilder.IsTphSubtype(o, loadResult.Root))
            .Select(o => CSharpNaming.Pascal(o.Name))
            .ToList();

        var generators = new IGenerator[]
        {
            new EntityGenerator(),
            new DbContextGenerator(),
            new FilterAllowlistGenerator(),
            new ReportExportGenerator(),
            new RoutesGenerator(),
            new NamesGenerator(),
        };
        var ctx = new GenContext
        {
            Entities = loadResult.Root.Objects(),
            Root = loadResult.Root,
            Generators = generators,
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
                PropertyNaming = propertyNaming,
            },
        };

        // §A6 (task 4) -- the entity/DbContext output now references the names artifact.
        var files = generators.SelectMany(g => g.Generate(ctx)).ToList();

        var trees = files
            .Select(f => CSharpSyntaxTree.ParseText(f.Content, new CSharpParseOptions(LanguageVersion.CSharp12)))
            .ToArray();

        var refs = BuildReferenceSet();
        var comp = CSharpCompilation.Create(
            "apicontract_tph_generated_" + Guid.NewGuid().ToString("N"),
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
                "generated TPH server failed to compile:\n  " + string.Join("\n  ", errors));
        }

        ms.Seek(0, SeekOrigin.Begin);
        return (Assembly.Load(ms.ToArray()), routeEntities);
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
        IServiceCollection services, Type dbContextType, string connString)
    {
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
            services, configure, ServiceLifetime.Scoped, ServiceLifetime.Scoped,
        });
    }
}

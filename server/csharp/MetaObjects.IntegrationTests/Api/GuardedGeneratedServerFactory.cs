// GuardedGeneratedServerFactory — the C# GENERATED-server lane for the `guarded/` sub-corpus
// (fixtures/api-contract-conformance/guarded/, ADR-0066 Amendment 1).
//
// Reads the sub-corpus's own .metaobjects/config.json (`api.guard: required`), runs the real
// Entity + DbContext + FilterAllowlist + Service + Routes + Names generators, Roslyn-compiles
// the emitted sources together with the project-side header actor (`x-actor`/`x-grants`) and
// ICatalogPolicy<Actor>, and hosts them on Kestrel against Testcontainers Postgres.

using System.Reflection;
using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Builder;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using MetaObjects.Codegen;
using MetaObjects.Codegen.Generators;
using MetaObjects.Config;
using MetaObjects.IntegrationTests.Runner;
using MetaObjects.Loader;

namespace MetaObjects.IntegrationTests.Api;

internal sealed class GuardedGeneratedServerFactory : IAsyncDisposable
{
    private const string GeneratedNamespace = "MetaObjects.ApiContract.GuardedGenerated";

    private static readonly Lazy<Assembly> Compiled = new(CompileGeneratedServer);

    private readonly PostgresContainer _pg;
    private readonly WebApplication _app;

    public string BaseUrl { get; }

    private GuardedGeneratedServerFactory(PostgresContainer pg, WebApplication app, string baseUrl)
    {
        _pg = pg;
        _app = app;
        BaseUrl = baseUrl;
    }

    public static async Task<GuardedGeneratedServerFactory> StartAsync(PostgresContainer pg, bool scopedPolicy = false)
    {
        await GuardedFixture.ProvisionSchemaAsync(pg.ConnectionString);

        var boot = MetaObjects.IntegrationTests.GeneratedTypes.Find(Compiled.Value, "GuardedHarness.Boot")
            ?? throw new InvalidOperationException("harness Boot type not found");
        var dbContextType = MetaObjects.IntegrationTests.GeneratedTypes.Find(Compiled.Value, $"{GeneratedNamespace}.AppDbContext")
            ?? throw new InvalidOperationException("generated AppDbContext type not found");

        var builder = WebApplication.CreateBuilder();
        LoopbackKestrel.BindAnyPort(builder);
        builder.Logging.ClearProviders();
        builder.Host.UseDefaultServiceProvider(o => { o.ValidateScopes = true; o.ValidateOnBuild = true; });
        RegisterGeneratedDbContext(builder.Services, dbContextType, pg.ConnectionString);
        builder.Services.ConfigureHttpJsonOptions(o =>
            o.SerializerOptions.Converters.Add(new JsonStringEnumConverter()));
        boot.GetMethod("RegisterPolicy", BindingFlags.Public | BindingFlags.Static)!
            .Invoke(null, [builder.Services, scopedPolicy]);

        var app = builder.Build();
        boot.GetMethod("Map", BindingFlags.Public | BindingFlags.Static)!.Invoke(null, [app]);
        await app.StartAsync();
        return new GuardedGeneratedServerFactory(pg, app, LoopbackKestrel.BoundUrl(app));
    }

    /// <summary>Build a host with NO ICatalogPolicy registered and invoke MapItemRoutes: must throw at startup.</summary>
    public static Exception StartWithoutPolicyThrows()
    {
        var boot = MetaObjects.IntegrationTests.GeneratedTypes.Find(Compiled.Value, "GuardedHarness.Boot")
            ?? throw new InvalidOperationException("harness Boot type not found");
        var builder = WebApplication.CreateBuilder();
        LoopbackKestrel.BindAnyPort(builder);
        builder.Logging.ClearProviders();
        using var app = builder.Build();
        try
        {
            boot.GetMethod("Map", BindingFlags.Public | BindingFlags.Static)!.Invoke(null, [app]);
            throw new InvalidOperationException("expected mapping guarded routes without a registered policy to fail at startup");
        }
        catch (TargetInvocationException tie) when (tie.InnerException is not null)
        {
            return tie.InnerException;
        }
    }

    public async Task ApplySeedAsync() =>
        await GuardedFixture.ApplySeedAsync(_pg.ConnectionString, ApiContractCorpusPaths.GuardedSeedFile);

    public async ValueTask DisposeAsync()
    {
        try { await _app.StopAsync(); } catch { /* ignored */ }
        try { await _app.DisposeAsync(); } catch { /* ignored */ }
    }

    private const string Harness = """
        #nullable enable
        using System;
        using System.Collections.Generic;
        using System.Linq;
        using System.Threading;
        using System.Threading.Tasks;
        using Microsoft.AspNetCore.Builder;
        using Microsoft.AspNetCore.Http;
        using Microsoft.Extensions.DependencyInjection;
        using MetaObjects.AspNetCore;
        using MetaObjects.ApiContract.GuardedGenerated;

        namespace GuardedHarness;

        public sealed record Actor(string Name, IReadOnlySet<string> Grants);

        public sealed class Policy : ICatalogPolicy<Actor>
        {
            public Task<bool> AllowsAsync(PermissionRequest<Actor> request, CancellationToken cancellationToken) =>
                Task.FromResult(request.Actor is not null && request.Actor.Grants.Contains(request.Permission));
        }

        public static class Boot
        {
            public static Actor? ReadActor(HttpContext http)
            {
                var name = http.Request.Headers["x-actor"].ToString();
                if (name.Length == 0) return null;
                var grants = http.Request.Headers["x-grants"].ToString()
                    .Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
                return new Actor(name, grants.ToHashSet(StringComparer.Ordinal));
            }

            public static void RegisterPolicy(IServiceCollection services, bool scoped)
            {
                if (scoped) services.AddScoped<ICatalogPolicy<Actor>, Policy>();
                else services.AddSingleton<ICatalogPolicy<Actor>, Policy>();
            }

            public static void Map(WebApplication app)
            {
                app.MapItemRoutes<Actor>(ReadActor, "/api");
                app.MapTagRoutes<Actor>(ReadActor, "/api");
                app.MapItemTagRoutes<Actor>(ReadActor, "/api");
                app.MapItemSummaryRoutes<Actor>(ReadActor, "/api");
                app.MapCategoryTotalsRoutes<Actor>(ReadActor, "/api");
                app.MapAssetRoutes<Actor>(ReadActor, "/api");
            }
        }
        """;

    private static Assembly CompileGeneratedServer()
    {
        var loadResult = new MetaDataLoader().Load([new FileSource(ApiContractCorpusPaths.GuardedMetaJson)]);
        var cfg = NeutralConfig.Read(ApiContractCorpusPaths.GuardedDir)
            ?? throw new InvalidOperationException("guarded corpus has no .metaobjects/config.json");
        loadResult.Root.PhysicalNaming = cfg.Naming;
        loadResult.Root.WireFormat = cfg.Wire;
        loadResult.Root.Api = cfg.Api;
        if (loadResult.Errors.Count != 0)
            throw new InvalidOperationException(
                "guarded corpus metadata failed to load: " +
                string.Join("; ", loadResult.Errors.Select(e => e.ToString())));

        var root = loadResult.Root;
        var generators = new IGenerator[]
        {
            new EntityGenerator(),
            new DbContextGenerator(),
            new FilterAllowlistGenerator(),
            new ServiceGenerator(),
            new RoutesGenerator(),
            new NamesGenerator(),
        };
        var ctx = new GenContext
        {
            Entities = root.Objects(),
            Root = root,
            Generators = generators,
            Config = new GenConfig
            {
                OutDir = "/unused",
                Namespace = GeneratedNamespace,
                ColumnNamingStrategy = cfg.Naming.Columns,
                EmitAbstractShapes = false,
                IncludeNames = true,
            },
        };

        var files = generators.SelectMany(g => g.Generate(ctx)).ToList();
        if (!files.Any(f => f.Path.EndsWith("CatalogService.g.cs", StringComparison.Ordinal)))
            throw new InvalidOperationException(
                "service wrote no CatalogService.g.cs under api.guard: required; it wrote: " +
                string.Join(", ", files.Select(f => f.Path)));

        var parse = new CSharpParseOptions(LanguageVersion.CSharp12);
        var trees = files.Select(f => CSharpSyntaxTree.ParseText(f.Content, parse, path: f.Path))
            .Append(CSharpSyntaxTree.ParseText(Harness, parse, path: "GuardedHarness.cs"))
            .ToArray();
        var comp = CSharpCompilation.Create(
            "apicontract_guarded_generated_" + Guid.NewGuid().ToString("N"),
            trees, BuildReferenceSet(),
            new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary));

        using var ms = new MemoryStream();
        var emit = comp.Emit(ms);
        if (!emit.Success)
        {
            var errors = emit.Diagnostics
                .Where(d => d.Severity == DiagnosticSeverity.Error)
                .Select(d => $"{d.Id}: {d.GetMessage()} at {d.Location.GetLineSpan()}")
                .ToList();
            throw new InvalidOperationException(
                "generated guarded server failed to compile:\n  " + string.Join("\n  ", errors));
        }
        return Assembly.Load(ms.ToArray());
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

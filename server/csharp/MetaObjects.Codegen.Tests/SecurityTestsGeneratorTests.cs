// End-to-end proving tests for the C# `security-tests` generator (ADR-0066 Amendment 1).
//
// Generates real Entity + DbContext + FilterAllowlist + Service + Routes + Names + SecurityTests
// artifacts from `fixtures/api-contract-conformance/guarded/`, compiles them with Roslyn together
// with an adopter-owned `ISecurityHarness` hosting the generated Minimal API routes on loopback
// Kestrel and reading routes from `EndpointDataSource`, and executes every generated xUnit [Fact]:
//   1. Green against the guarded generated routes (401, 403, granted, 400 limit_too_large, route inventory).
//   2. Red with one hand-added unguarded `app.MapGet("/api/x", ...)` — fails route inventory naming `GET /api/x`.
//   3. Green again when `"GET /api/x"` is added to `harness.Allow`.
//   4. Red when the policy ignores the actor (fails 401 unauthenticated).
//   5. Red when the policy grants any authenticated actor regardless of permissions (fails 403 forbidden).

using System.Reflection;
using Microsoft.AspNetCore.Builder;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using MetaObjects.Codegen;
using MetaObjects.Codegen.Generators;
using MetaObjects.Config;
using MetaObjects.Loader;
using Xunit;

namespace MetaObjects.Codegen.Tests;

public sealed class SecurityTestsGeneratorTests
{
    private const string GeneratedNamespace = "MetaObjects.SecurityTestsE2E.Generated";

    private static List<MetadataReference> BuildReferences()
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

    private static Assembly CompileGuardedSuite(
        string extraRouteCode = "",
        string allowExpr = "Array.Empty<string>()",
        string policyAllowsBody = "Task.FromResult(request.Actor is not null && request.Actor.Grants.Contains(request.Permission))")
    {
        var guardedDir = Path.Combine(CorpusPaths.RepoRoot(), "fixtures", "api-contract-conformance", "guarded");
        var metaPath = Path.Combine(guardedDir, "meta.json");
        var loaded = new MetaDataLoader().Load([new FileSource(metaPath)]);
        Assert.Empty(loaded.Errors);
        var cfg = NeutralConfig.Read(guardedDir)!;
        loaded.Root.PhysicalNaming = cfg.Naming;
        loaded.Root.WireFormat = cfg.Wire;
        loaded.Root.Api = cfg.Api;

        var generators = new IGenerator[]
        {
            new EntityGenerator(),
            new DbContextGenerator(),
            new FilterAllowlistGenerator(),
            new ServiceGenerator(),
            new RoutesGenerator(),
            new NamesGenerator(),
            new SecurityTestsGenerator
            {
                TestNamespace = GeneratedNamespace + ".Security",
                HarnessClass = "TestHarness.SecurityHarness",
                ApiPrefix = "/api",
            },
        };
        var ctx = new GenContext
        {
            Entities = loaded.Root.Objects(),
            Root = loaded.Root,
            Generators = generators,
            Config = new GenConfig
            {
                OutDir = "/unused",
                Namespace = GeneratedNamespace,
                ColumnNamingStrategy = cfg.Naming.Columns,
                IncludeNames = true,
            },
        };
        var files = generators.SelectMany(g => g.Generate(ctx)).ToList();
        Assert.Contains(files, f => f.Path == "SecurityTests.g.cs");

        var harnessSource = $$"""
            #nullable enable
            using System;
            using System.Collections.Generic;
            using System.Linq;
            using System.Net;
            using System.Net.Http;
            using System.Threading;
            using System.Threading.Tasks;
            using Microsoft.AspNetCore.Builder;
            using Microsoft.AspNetCore.Hosting;
            using Microsoft.AspNetCore.Hosting.Server;
            using Microsoft.AspNetCore.Hosting.Server.Features;
            using Microsoft.AspNetCore.Http;
            using Microsoft.AspNetCore.Routing;
            using Microsoft.Data.Sqlite;
            using Microsoft.EntityFrameworkCore;
            using Microsoft.Extensions.DependencyInjection;
            using Microsoft.Extensions.Logging;
            using MetaObjects.AspNetCore;
            using {{GeneratedNamespace}};
            using {{GeneratedNamespace}}.Security;

            namespace TestHarness;

            public sealed record Actor(string Name, IReadOnlySet<string> Grants);

            public sealed class TestPolicy : ICatalogPolicy<Actor>
            {
                public Task<bool> AllowsAsync(PermissionRequest<Actor> request, CancellationToken ct) =>
                    {{policyAllowsBody}};
            }

            public sealed class KestrelSecurityApp : ISecurityTestApp
            {
                private readonly WebApplication _app;
                private readonly SqliteConnection _conn;
                public HttpClient Client { get; }

                public KestrelSecurityApp(WebApplication app, SqliteConnection conn, string baseUrl)
                {
                    _app = app;
                    _conn = conn;
                    Client = new HttpClient { BaseAddress = new Uri(baseUrl) };
                }

                public IReadOnlyList<SecurityTestRoute> Routes() =>
                    GeneratedSecurityTests.ReadEndpointDataSource(_app.Services.GetRequiredService<EndpointDataSource>());

                public async ValueTask DisposeAsync()
                {
                    Client.Dispose();
                    try { await _app.StopAsync(); } catch { }
                    try { await _app.DisposeAsync(); } catch { }
                    try { await _conn.DisposeAsync(); } catch { }
                }
            }

            public sealed class SecurityHarness : ISecurityHarness
            {
                public IReadOnlyList<string> Allow => {{allowExpr}};

                private static Actor? ReadActor(HttpContext http)
                {
                    var name = http.Request.Headers["x-actor"].ToString();
                    if (name.Length == 0) return null;
                    var grants = http.Request.Headers["x-grants"].ToString()
                        .Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
                    return new Actor(name, grants.ToHashSet(StringComparer.Ordinal));
                }

                public async Task<ISecurityTestApp> CreateAppAsync()
                {
                    var conn = new SqliteConnection("Data Source=:memory:");
                    await conn.OpenAsync();
                    var dbOpts = new DbContextOptionsBuilder<AppDbContext>().UseSqlite(conn).Options;
                    using (var setup = new AppDbContext(dbOpts))
                    {
                        await setup.Database.EnsureCreatedAsync();
                        await setup.Database.ExecuteSqlRawAsync("CREATE VIEW IF NOT EXISTS \"v_item_summary\" AS SELECT \"id\", \"name\", \"priceCents\" FROM \"items\";");
                        await setup.Database.ExecuteSqlRawAsync("CREATE VIEW IF NOT EXISTS \"v_category_totals\" AS SELECT \"category\", COUNT(\"id\") AS \"items\", SUM(\"priceCents\") AS \"totalPriceCents\" FROM \"items\" GROUP BY \"category\";");
                    }

                    var builder = WebApplication.CreateEmptyBuilder(new WebApplicationOptions());
                    builder.WebHost.UseKestrelCore();
                    builder.WebHost.ConfigureKestrel(o => o.Listen(IPAddress.Loopback, 0));
                    builder.Services.AddRouting();
                    builder.Services.AddSingleton<ICatalogPolicy<Actor>, TestPolicy>();
                    builder.Services.AddScoped(_ => new AppDbContext(dbOpts));
                    var app = builder.Build();
                    app.MapItemRoutes<Actor>(ReadActor, "/api");
                    app.MapTagRoutes<Actor>(ReadActor, "/api");
                    app.MapItemTagRoutes<Actor>(ReadActor, "/api");
                    app.MapItemSummaryRoutes<Actor>(ReadActor, "/api");
                    app.MapCategoryTotalsRoutes<Actor>(ReadActor, "/api");
                    app.MapAssetRoutes<Actor>(ReadActor, "/api");
                    {{extraRouteCode}}
                    await app.StartAsync();
                    var addr = app.Services.GetRequiredService<IServer>().Features.Get<IServerAddressesFeature>()!.Addresses.First();
                    return new KestrelSecurityApp(app, conn, addr);
                }

                public IReadOnlyDictionary<string, string> As(IReadOnlyList<string>? grants) =>
                    grants is null
                        ? new Dictionary<string, string>()
                        : new Dictionary<string, string>
                        {
                            ["x-actor"] = "tester",
                            ["x-grants"] = string.Join(",", grants),
                        };
            }
            """;

        var parse = new CSharpParseOptions(LanguageVersion.CSharp12);
        var trees = files.Select(f => CSharpSyntaxTree.ParseText(f.Content, parse, path: f.Path))
            .Append(CSharpSyntaxTree.ParseText(harnessSource, parse, path: "TestHarness.cs"))
            .ToArray();
        var comp = CSharpCompilation.Create(
            "security_tests_e2e_" + Guid.NewGuid().ToString("N"),
            trees, BuildReferences(),
            new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary, nullableContextOptions: NullableContextOptions.Enable));

        using var ms = new MemoryStream();
        var emit = comp.Emit(ms);
        var errors = emit.Diagnostics.Where(d => d.Severity == DiagnosticSeverity.Error).Select(d => d.ToString()).ToList();
        Assert.True(emit.Success, "generated security suite failed to compile:\n" + string.Join("\n", errors));
        return Assembly.Load(ms.ToArray());
    }

    private static async Task<List<(string Method, Exception Error)>> RunGeneratedFactsAsync(Assembly asm)
    {
        var fixtureType = asm.GetType(GeneratedNamespace + ".Security.GeneratedSecurityFixture", throwOnError: true)!;
        var testType = asm.GetType(GeneratedNamespace + ".Security.GeneratedSecurityTests", throwOnError: true)!;
        var fixture = (IAsyncLifetime)Activator.CreateInstance(fixtureType)!;
        var failures = new List<(string, Exception)>();
        await fixture.InitializeAsync();
        try
        {
            var testInstance = Activator.CreateInstance(testType, fixture)!;
            var facts = testType.GetMethods(BindingFlags.Public | BindingFlags.Instance)
                .Where(m => m.GetCustomAttribute<FactAttribute>() is not null)
                .OrderBy(m => m.Name, StringComparer.Ordinal)
                .ToList();
            Assert.NotEmpty(facts);
            foreach (var fact in facts)
            {
                try
                {
                    var result = fact.Invoke(testInstance, null);
                    if (result is Task task) await task;
                }
                catch (TargetInvocationException tie) when (tie.InnerException is not null)
                {
                    failures.Add((fact.Name, tie.InnerException));
                }
                catch (Exception ex)
                {
                    failures.Add((fact.Name, ex));
                }
            }
        }
        finally
        {
            await fixture.DisposeAsync();
        }
        return failures;
    }

    [Fact]
    public async Task Generated_suite_runs_green_against_guarded_routes_and_EndpointDataSource()
    {
        var asm = CompileGuardedSuite();
        var failures = await RunGeneratedFactsAsync(asm);
        Assert.True(failures.Count == 0,
            $"expected all generated security facts to pass, but {failures.Count} failed:\n" +
            string.Join("\n", failures.Select(f => $"  {f.Method}: {f.Error.Message}")));
    }

    [Fact]
    public async Task Hand_added_unguarded_route_fails_route_inventory_and_allow_restores_green()
    {
        var asmRed = CompileGuardedSuite(extraRouteCode: """app.MapGet("/api/x", () => "leak");""");
        var redFailures = await RunGeneratedFactsAsync(asmRed);
        var invFailure = Assert.Single(redFailures, f => f.Method == "RouteInventory_EveryServedRouteIsDeclaredOrAllowed");
        Assert.Contains("GET /api/x", invFailure.Error.Message);

        var asmGreen = CompileGuardedSuite(
            extraRouteCode: """app.MapGet("/api/x", () => "leak");""",
            allowExpr: """new[] { "GET /api/x" }""");
        var greenFailures = await RunGeneratedFactsAsync(asmGreen);
        Assert.Empty(greenFailures);
    }

    [Fact]
    public async Task Policy_ignoring_actor_fails_unauthenticated_401_checks()
    {
        var asm = CompileGuardedSuite(policyAllowsBody: "Task.FromResult(true)");
        var failures = await RunGeneratedFactsAsync(asm);
        Assert.Contains(failures, f => f.Method.EndsWith("_Unauthenticated_Returns401", StringComparison.Ordinal));
    }

    [Fact]
    public async Task Policy_allowing_any_actor_fails_forbidden_403_checks()
    {
        var asm = CompileGuardedSuite(policyAllowsBody: "Task.FromResult(request.Actor is not null)");
        var failures = await RunGeneratedFactsAsync(asm);
        Assert.Contains(failures, f => f.Method.EndsWith("_Forbidden_Returns403", StringComparison.Ordinal));
    }

    [Fact]
    public void Empty_sourceless_model_emits_nothing()
    {
        var emptyMeta = Path.Combine(CorpusPaths.RepoRoot(), "fixtures", "security-tests-conformance", "empty-sourceless", "meta.json");
        var loaded = new MetaDataLoader().Load([new FileSource(emptyMeta)]);
        Assert.Empty(loaded.Errors);
        var gen = new SecurityTestsGenerator();
        var ctx = new GenContext
        {
            Entities = loaded.Root.Objects(),
            Root = loaded.Root,
            Config = new GenConfig { OutDir = "/unused", Namespace = GeneratedNamespace },
        };
        Assert.Empty(gen.Generate(ctx));
    }
}

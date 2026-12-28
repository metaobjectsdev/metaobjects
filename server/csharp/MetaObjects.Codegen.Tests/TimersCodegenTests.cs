using System.Net;
using System.Reflection;
using System.Text;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;
using Microsoft.AspNetCore.Http;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using MetaObjects.AspNetCore;
using MetaObjects.Codegen.Generators;
using MetaObjects.Config;
using MetaObjects.Loader;
using MetaObjects.Meta;
using Xunit;

namespace MetaObjects.Codegen.Tests;

public class TimersCodegenTests
{
    private const string RichModelYaml = """
        metadata:
          package: acme::shop
          children:
            - object.entity:
                name: Item
                children:
                  - source.rdb: { table: items }
                  - field.long: { name: id }
                  - field.string: { name: name, required: true, maxLength: 100 }
                  - identity.primary: { fields: id, generation: increment }
                  - relationship.association: { name: tags, objectRef: Tag, cardinality: many, through: ItemTag }
            - object.entity:
                name: Tag
                children:
                  - source.rdb: { table: tags }
                  - field.long: { name: id }
                  - field.string: { name: label, required: true }
                  - identity.primary: { fields: id, generation: increment }
            - object.entity:
                name: ItemTag
                children:
                  - source.rdb: { table: item_tags }
                  - field.long: { name: itemId, required: true }
                  - field.long: { name: tagId, required: true }
                  - identity.primary: { fields: [itemId, tagId] }
                  - identity.reference: { name: fkItem, fields: itemId, references: Item }
                  - identity.reference: { name: fkTag, fields: tagId, references: Tag }
            - object.entity:
                name: AuditNote
                appendOnly: true
                children:
                  - source.rdb: { table: audit_notes }
                  - field.long: { name: id }
                  - field.string: { name: text, required: true }
                  - identity.primary: { fields: id, generation: increment }
            - object.projection:
                name: ItemSummary
                children:
                  - source.rdb: { kind: view, view: v_item_summary }
                  - field.long: { name: id, extends: Item.id }
                  - field.string: { name: name, extends: Item.name }
                  - identity.primary: { fields: id, extends: Item.primary }
            - object.entity:
                name: Asset
                discriminator: kind
                children:
                  - source.rdb: { table: assets }
                  - field.long: { name: id }
                  - field.string: { name: kind, required: true }
                  - field.string: { name: title, required: true }
                  - identity.primary: { fields: id, generation: increment }
            - object.entity:
                name: VideoAsset
                extends: Asset
                discriminatorValue: video
                children:
                  - field.int: { name: durationSec }
            - object.value:
                name: RenameInput
                children:
                  - field.string: { name: name, required: true }
            - object.value:
                name: RenameOutput
                children:
                  - field.string: { name: updated, required: true }
            - api.operational:
                name: ShopApi
                children:
                  - operation.command:
                      name: renameItem
                      objectRef: Item
                      keyed: true
                      inputRef: RenameInput
                      outputRef: RenameOutput
                      errors: [locked]
                      public: true
        """;

    private static MetaRoot LoadModel(string? configJson)
    {
        var dir = Path.Combine(Path.GetTempPath(), "mo-timers-gen-" + Guid.NewGuid().ToString("N"));
        try
        {
            Directory.CreateDirectory(Path.Combine(dir, "metaobjects"));
            File.WriteAllText(Path.Combine(dir, "metaobjects", "shop.yaml"), RichModelYaml);
            if (configJson is not null)
            {
                Directory.CreateDirectory(Path.Combine(dir, ".metaobjects"));
                File.WriteAllText(Path.Combine(dir, ".metaobjects", "config.json"), configJson);
            }
            var loaded = MetadataLocation.Resolve(null, dir).Load();
            Assert.Empty(loaded.Errors);
            return loaded.Root;
        }
        finally
        {
            if (Directory.Exists(dir)) Directory.Delete(dir, true);
        }
    }

    private static IReadOnlyDictionary<string, string> GenerateAll(MetaRoot root)
    {
        var ctx = new GenContext
        {
            Entities = root.Objects(),
            Root = root,
            Config = new GenConfig { OutDir = "/tmp", Namespace = "Acme.Shop" },
        };
        IGenerator[] generators =
        [
            new EntityGenerator(),
            new DbContextGenerator(),
            new FilterAllowlistGenerator(),
            new RoutesGenerator(),
            new ServiceGenerator(),
            new ServiceRoutesGenerator(),
        ];
        return generators.SelectMany(g => g.Generate(ctx))
            .ToDictionary(f => f.Path, f => f.Content, StringComparer.Ordinal);
    }

    [Fact]
    public void Off_absent_and_explicit_false_produce_byte_identical_output_with_no_timer_code()
    {
        var noConfig = GenerateAll(LoadModel(null));
        var absentKey = GenerateAll(LoadModel("""{ "schema_version": 1 }"""));
        var explicitFalse = GenerateAll(LoadModel("""{ "schema_version": 1, "timers": { "generate": false } }"""));

        Assert.Equal(noConfig.Keys.OrderBy(k => k), absentKey.Keys.OrderBy(k => k));
        Assert.Equal(noConfig.Keys.OrderBy(k => k), explicitFalse.Keys.OrderBy(k => k));
        foreach (var (path, baseline) in noConfig)
        {
            Assert.Equal(baseline, absentKey[path]);
            Assert.Equal(baseline, explicitFalse[path]);
            Assert.DoesNotContain("CallTimer", baseline, StringComparison.Ordinal);
        }
    }

    [Fact]
    public void On_emits_timer_hooks_on_routes_and_services_with_model_names()
    {
        var files = GenerateAll(LoadModel("""{ "schema_version": 1, "timers": { "generate": true } }"""));
        var itemRoutes = files["ItemRoutes.g.cs"];
        Assert.Contains("new CallTimerEndpointFilter(\"acme::shop::Item\", \"list\")", itemRoutes);
        Assert.Contains("new CallTimerEndpointFilter(\"acme::shop::Item\", \"get\")", itemRoutes);
        Assert.Contains("new CallTimerEndpointFilter(\"acme::shop::Item\", \"create\")", itemRoutes);
        Assert.Contains("new CallTimerEndpointFilter(\"acme::shop::Item\", \"update\")", itemRoutes);
        Assert.Contains("new CallTimerEndpointFilter(\"acme::shop::Item\", \"delete\")", itemRoutes);
        Assert.Contains("new CallTimerEndpointFilter(\"acme::shop::Item\", \"tags\")", itemRoutes);

        // Read-only projection: reads timed, 405 rejects not timed.
        var summaryRoutes = files["ItemSummaryRoutes.g.cs"];
        Assert.Contains("new CallTimerEndpointFilter(\"acme::shop::ItemSummary\", \"list\")", summaryRoutes);
        Assert.Contains("new CallTimerEndpointFilter(\"acme::shop::ItemSummary\", \"get\")", summaryRoutes);
        Assert.DoesNotContain("new CallTimerEndpointFilter(\"acme::shop::ItemSummary\", \"create\")", summaryRoutes);

        // Append-only: list/get/create timed, 405 rejects not timed.
        var auditRoutes = files["AuditNoteRoutes.g.cs"];
        Assert.Contains("new CallTimerEndpointFilter(\"acme::shop::AuditNote\", \"create\")", auditRoutes);
        Assert.DoesNotContain("new CallTimerEndpointFilter(\"acme::shop::AuditNote\", \"delete\")", auditRoutes);

        // Declared operation service: timed once with ServiceRefusal < 500 non-failure guard.
        var service = files["ShopService.g.cs"];
        Assert.Contains("CallTimers.OpenLayer(\"acme::shop::Item\", \"renameItem\")", service);
        Assert.Contains("ServiceRefusal { Status: < 500 }", service);

        // TPH base and subtype routes: each uses its own full model name.
        var assetRoutes = files["AssetRoutes.g.cs"];
        Assert.Contains("new CallTimerEndpointFilter(\"acme::shop::Asset\", \"list\")", assetRoutes);
        Assert.Contains("new CallTimerEndpointFilter(\"acme::shop::Asset\", \"get\")", assetRoutes);
        Assert.Contains("new CallTimerEndpointFilter(\"acme::shop::VideoAsset\", \"list\")", assetRoutes);
        Assert.Contains("new CallTimerEndpointFilter(\"acme::shop::VideoAsset\", \"get\")", assetRoutes);
        Assert.Contains("new CallTimerEndpointFilter(\"acme::shop::VideoAsset\", \"create\")", assetRoutes);
        Assert.Contains("new CallTimerEndpointFilter(\"acme::shop::VideoAsset\", \"update\")", assetRoutes);
        Assert.Contains("new CallTimerEndpointFilter(\"acme::shop::VideoAsset\", \"delete\")", assetRoutes);
    }

    [Fact]
    public async Task Generated_routes_and_service_compile_and_measure_calls_once_per_layer()
    {
        var uniquePkg = "acme::e2e" + Guid.NewGuid().ToString("N")[..8] + "::shop";
        var yaml = RichModelYaml.Replace("acme::shop", uniquePkg, StringComparison.Ordinal);
        var dir = Path.Combine(Path.GetTempPath(), "mo-timers-e2e-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(Path.Combine(dir, "metaobjects"));
        Directory.CreateDirectory(Path.Combine(dir, ".metaobjects"));
        File.WriteAllText(Path.Combine(dir, "metaobjects", "shop.yaml"), yaml);
        File.WriteAllText(Path.Combine(dir, ".metaobjects", "config.json"), """{ "schema_version": 1, "timers": { "generate": true } }""");

        MetaRoot root;
        try
        {
            var loaded = MetadataLocation.Resolve(null, dir).Load();
            Assert.Empty(loaded.Errors);
            root = loaded.Root;
        }
        finally
        {
            if (Directory.Exists(dir)) Directory.Delete(dir, true);
        }

        var files = GenerateAll(root);
        var harness = $$"""
            using System;
            using System.Collections.Generic;
            using System.Linq;
            using System.Net;
            using System.Net.Http;
            using System.Text;
            using System.Threading.Tasks;
            using Microsoft.AspNetCore.Builder;
            using Microsoft.AspNetCore.Hosting;
            using Microsoft.AspNetCore.Hosting.Server;
            using Microsoft.AspNetCore.Hosting.Server.Features;
            using Microsoft.Data.Sqlite;
            using Microsoft.EntityFrameworkCore;
            using Microsoft.Extensions.DependencyInjection;
            using MetaObjects.AspNetCore;
            using Acme.Shop;

            namespace Acme.Shop.Harness;

            public sealed class TestBodies : IShopBodies<string>
            {
                public Task<RenameOutput> RenameItemAsync(RenameInput input, BodyContext<string> ctx)
                {
                    if (input.Name == "refuse") throw ctx.Refuse("locked");
                    if (input.Name == "crash") throw new InvalidOperationException("boom");
                    return Task.FromResult(new RenameOutput { Updated = input.Name });
                }
            }

            public static class Runner
            {
                public static async Task RunAsync()
                {
                    await using var conn = new SqliteConnection("Data Source=:memory:");
                    await conn.OpenAsync();
                    var dbOpts = new DbContextOptionsBuilder<AppDbContext>().UseSqlite(conn).Options;
                    await using (var setup = new AppDbContext(dbOpts))
                        await setup.Database.EnsureCreatedAsync();

                    var builder = WebApplication.CreateEmptyBuilder(new WebApplicationOptions());
                    builder.WebHost.UseKestrelCore();
                    builder.WebHost.ConfigureKestrel(o => o.Listen(IPAddress.Loopback, 0));
                    builder.Services.AddRouting();
                    builder.Services.AddScoped(_ => new AppDbContext(dbOpts));
                    builder.Services.AddSingleton<IShopBodies<string>, TestBodies>();
                    builder.Services.AddSingleton<ShopService<string>>();
                    var app = builder.Build();
                    app.MapItemRoutes("/api");
                    app.MapShopServiceRoutes<string>(_ => "u1", "/api");
                    await app.StartAsync();
                    try
                    {
                        var addr = app.Services.GetRequiredService<IServer>().Features.Get<IServerAddressesFeature>()!.Addresses.First();
                        using var http = new HttpClient { BaseAddress = new Uri(addr) };
                        var createResp = await http.PostAsync("/api/items", new StringContent("{\"name\":\"Box\"}", Encoding.UTF8, "application/json"));
                        createResp.EnsureSuccessStatusCode();
                        (await http.GetAsync("/api/items")).EnsureSuccessStatusCode();
                        (await http.GetAsync("/api/items/1")).EnsureSuccessStatusCode();
                        (await http.PostAsync("/api/items/renameItem", new StringContent("{\"name\":\"Crate\"}", Encoding.UTF8, "application/json"))).EnsureSuccessStatusCode();
                        var refused = await http.PostAsync("/api/items/renameItem", new StringContent("{\"name\":\"refuse\"}", Encoding.UTF8, "application/json"));
                        if ((int)refused.StatusCode != 409) throw new Exception("expected 409");

                        var svc = app.Services.GetRequiredService<ShopService<string>>();
                        try { await svc.RenameItemAsync(new RenameInput { Name = "crash" }, "u1"); }
                        catch (InvalidOperationException) { }

                        // Single-layer dedup: an outer timed layer calling the generated service must not record the inner service call.
                        await CallTimers.TimedAsync("{{uniquePkg}}::Outer", "wrap", () => svc.RenameItemAsync(new RenameInput { Name = "Inside" }, "u1"));
                    }
                    finally
                    {
                        await app.StopAsync();
                        await app.DisposeAsync();
                    }
                }
            }
            """;

        var refs = new Dictionary<string, MetadataReference>(StringComparer.OrdinalIgnoreCase);
        foreach (var r in HelperRuntimeTests.ReferencesWithoutMetaObjects().OfType<PortableExecutableReference>())
            refs[Path.GetFileName(r.FilePath!)] = r;
        var aspCorePath = typeof(CallTimers).Assembly.Location;
        refs[Path.GetFileName(aspCorePath)] = MetadataReference.CreateFromFile(aspCorePath);
        var sqlitePath = typeof(SqliteConnection).Assembly.Location;
        refs[Path.GetFileName(sqlitePath)] = MetadataReference.CreateFromFile(sqlitePath);
        var efSqlitePath = typeof(SqliteDbContextOptionsBuilderExtensions).Assembly.Location;
        refs[Path.GetFileName(efSqlitePath)] = MetadataReference.CreateFromFile(efSqlitePath);

        var parse = new CSharpParseOptions(LanguageVersion.CSharp12);
        var trees = files.Select(kv => CSharpSyntaxTree.ParseText(kv.Value, parse, path: kv.Key))
            .Append(CSharpSyntaxTree.ParseText(harness, parse, path: "TestHarness.cs"))
            .ToArray();
        var comp = CSharpCompilation.Create(
            "timers_e2e_" + Guid.NewGuid().ToString("N"),
            trees,
            refs.Values,
            new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary, nullableContextOptions: NullableContextOptions.Enable));
        using var pe = new MemoryStream();
        var emit = comp.Emit(pe);
        Assert.True(emit.Success, string.Join("\n", emit.Diagnostics.Where(d => d.Severity == DiagnosticSeverity.Error)));
        pe.Position = 0;
        var asm = Assembly.Load(pe.ToArray());
        var runMethod = asm.GetType("Acme.Shop.Harness.Runner")!.GetMethod("RunAsync")!;
        await (Task)runMethod.Invoke(null, null)!;

        var snap = CallTimers.Snapshot();
        var entityName = $"{uniquePkg}::Item";
        Assert.Equal(1, Assert.Single(snap, r => r.Name == entityName && r.Kind == "create").Calls);
        Assert.Equal(1, Assert.Single(snap, r => r.Name == entityName && r.Kind == "list").Calls);
        Assert.Equal(1, Assert.Single(snap, r => r.Name == entityName && r.Kind == "get").Calls);
        var opRow = Assert.Single(snap, r => r.Name == entityName && r.Kind == "renameItem");
        Assert.Equal(3, opRow.Calls);
        Assert.Equal(1, opRow.Failed);
        Assert.Equal(1, Assert.Single(snap, r => r.Name == $"{uniquePkg}::Outer" && r.Kind == "wrap").Calls);
    }

    private sealed class StubFilterContext : EndpointFilterInvocationContext
    {
        public override HttpContext HttpContext { get; } = new DefaultHttpContext();
        public override IList<object?> Arguments { get; } = [];
        public override T GetArgument<T>(int index) => throw new ArgumentOutOfRangeException(nameof(index));
    }

    [Fact]
    public async Task Endpoint_filter_counts_4xx_refusals_as_calls_and_real_exceptions_as_failures()
    {
        var entityName = "acme::filter::" + Guid.NewGuid().ToString("N");
        var filter = new CallTimerEndpointFilter(entityName, "list");
        var ctx = new StubFilterContext();

        var forbidden = ServiceRefusal.Forbidden();
        Assert.Same(forbidden, await Assert.ThrowsAsync<ServiceRefusal>(async () =>
            await filter.InvokeAsync(ctx, _ => ValueTask.FromException<object?>(forbidden))));

        var conflict = ServiceRefusal.Business("locked");
        Assert.Same(conflict, await Assert.ThrowsAsync<ServiceRefusal>(async () =>
            await filter.InvokeAsync(ctx, _ => ValueTask.FromException<object?>(conflict))));

        var badReq = new BadHttpRequestException("malformed", StatusCodes.Status400BadRequest);
        Assert.Same(badReq, await Assert.ThrowsAsync<BadHttpRequestException>(async () =>
            await filter.InvokeAsync(ctx, _ => ValueTask.FromException<object?>(badReq))));

        var after4xx = Assert.Single(CallTimers.Snapshot(), r => r.Name == entityName && r.Kind == "list");
        Assert.Equal(3, after4xx.Calls);
        Assert.Equal(0, after4xx.Failed);

        var boom = new InvalidOperationException("db down");
        Assert.Same(boom, await Assert.ThrowsAsync<InvalidOperationException>(async () =>
            await filter.InvokeAsync(ctx, _ => ValueTask.FromException<object?>(boom))));

        var serverRefusal = new ServiceRefusal(503, new Dictionary<string, object?> { ["error"] = "unavailable" });
        Assert.Same(serverRefusal, await Assert.ThrowsAsync<ServiceRefusal>(async () =>
            await filter.InvokeAsync(ctx, _ => ValueTask.FromException<object?>(serverRefusal))));

        var afterErrors = Assert.Single(CallTimers.Snapshot(), r => r.Name == entityName && r.Kind == "list");
        Assert.Equal(5, afterErrors.Calls);
        Assert.Equal(2, afterErrors.Failed);
    }
}

// OperationsGeneratedServerFactory — the C# GENERATED-server lane for the declared-operations
// corpus (fixtures/api-contract-conformance/operations/).
//
// Runs the real MetaObjects.Codegen generators (Entity for the value objects, then the `service`
// and `service-routes` layer generators) on the corpus model, Roslyn-compiles the emitted sources
// in-memory TOGETHER WITH the project half the subcorpus README specifies — the actor (x-actor /
// x-grants), the policy (allow a permission exactly when the actor holds it) and the operation
// bodies over an in-memory notes store seeded from seed.json — and hosts the result on Kestrel.
//
// The project half is written against the generated types (INotesBodies<Actor>, INotesPolicy<Actor>,
// the value-object POCOs), the way an adopter writes it, so a renamed generated member fails this
// lane's compile. A failing scenario is a real generator bug, never something fixed by hand-editing
// emitted code. No database: the corpus's bodies keep their rows in memory.

using System.Reflection;
using Microsoft.AspNetCore.Builder;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using MetaObjects.Codegen;
using MetaObjects.Codegen.Generators;
using MetaObjects.Loader;

namespace MetaObjects.IntegrationTests.Api;

internal sealed class OperationsGeneratedServerFactory : IAsyncDisposable
{
    private const string GeneratedNamespace = "MetaObjects.ApiContract.OperationsGenerated";

    // Compiled once per test run: every scenario boots a fresh app (a fresh store) over one assembly.
    private static readonly Lazy<Assembly> Compiled = new(CompileGeneratedServer);

    private readonly WebApplication _app;

    public string BaseUrl { get; }

    private OperationsGeneratedServerFactory(WebApplication app, string baseUrl)
    {
        _app = app;
        BaseUrl = baseUrl;
    }

    public static async Task<OperationsGeneratedServerFactory> StartAsync()
    {
        var boot = MetaObjects.IntegrationTests.GeneratedTypes.Find(Compiled.Value, "OperationsHarness.Boot")
            ?? throw new InvalidOperationException("harness Boot type not found");

        var builder = WebApplication.CreateBuilder();
        LoopbackKestrel.BindAnyPort(builder);
        builder.Logging.ClearProviders();
        boot.GetMethod("Register", BindingFlags.Public | BindingFlags.Static)!
            .Invoke(null, [builder.Services, await File.ReadAllTextAsync(ApiContractCorpusPaths.OperationsSeedFile)]);

        var app = builder.Build();
        boot.GetMethod("Map", BindingFlags.Public | BindingFlags.Static)!.Invoke(null, [app]);
        await app.StartAsync();
        return new OperationsGeneratedServerFactory(app, LoopbackKestrel.BoundUrl(app));
    }

    public async ValueTask DisposeAsync()
    {
        try { await _app.StopAsync(); } catch { /* ignored */ }
        try { await _app.DisposeAsync(); } catch { /* ignored */ }
    }

    // The project half, as the subcorpus README specifies it.
    private const string Harness = """
        #nullable enable
        using System;
        using System.Collections.Generic;
        using System.Linq;
        using System.Text.Json;
        using System.Threading;
        using System.Threading.Tasks;
        using Microsoft.AspNetCore.Builder;
        using Microsoft.AspNetCore.Http;
        using Microsoft.Extensions.DependencyInjection;
        using MetaObjects.AspNetCore;
        using MetaObjects.ApiContract.OperationsGenerated;

        namespace OperationsHarness;

        public sealed record Actor(string Name, IReadOnlySet<string> Grants);

        public sealed class Store
        {
            public readonly SortedDictionary<long, (string Title, bool Pinned, string EditKey)> Rows = new();

            public Store(string seedJson)
            {
                using var doc = JsonDocument.Parse(seedJson);
                foreach (var row in doc.RootElement.GetProperty("notes").EnumerateArray())
                    Rows[row.GetProperty("id").GetInt64()] = (row.GetProperty("title").GetString()!, row.GetProperty("pinned").GetBoolean(), row.GetProperty("editKey").GetString()!);
            }
        }

        public sealed class Policy : INotesPolicy<Actor>
        {
            public Task<bool> AllowsAsync(PermissionRequest<Actor> request, CancellationToken cancellationToken) =>
                Task.FromResult(request.Actor is not null && request.Actor.Grants.Contains(request.Permission));
        }

        public sealed class Bodies(Store store) : INotesBodies<Actor>
        {
            public Task<NoteCount> NoteCountAsync(BodyContext<Actor> ctx) =>
                Task.FromResult(new NoteCount { Count = store.Rows.Count, Pinned = store.Rows.Values.Count(r => r.Pinned) });

            public Task<SearchHits> SearchNotesAsync(SearchInput input, BodyContext<Actor> ctx) =>
                Task.FromResult(new SearchHits
                {
                    Hits = store.Rows.Values.Count(r => r.Title.Contains(input.Q, StringComparison.OrdinalIgnoreCase)),
                });

            public Task<MessageReceipt> PostMessageAsync(PostMessageInput input, BodyContext<Actor> ctx)
            {
                if (input.To == "nobody") throw ctx.Refuse("recipient_unknown");
                return Task.FromResult(new MessageReceipt { To = input.To, Length = input.Text.Length });
            }

            public Task ClearDraftsAsync(BodyContext<Actor> ctx) => Task.CompletedTask;

            public Task<NoteDigest> RenameNoteAsync(long key, RenameInput input, BodyContext<Actor> ctx)
            {
                if (!store.Rows.TryGetValue(key, out var row)) throw ctx.NotFound();
                if (row.Title == input.Title) throw ctx.Refuse("title_unchanged");
                store.Rows[key] = (input.Title, row.Pinned, row.EditKey);
                return Task.FromResult(Digest(key));
            }

            public Task<NoteCount> PinNotesAsync(PinNotesInput input, BodyContext<Actor> ctx)
            {
                if (input.NoteIds.Any(id => !store.Rows.ContainsKey(id))) throw ctx.NotFound();
                foreach (var id in input.NoteIds) store.Rows[id] = store.Rows[id] with { Pinned = true };
                return NoteCountAsync(ctx);
            }

            public Task<NoteDigest> NoteDigestAsync(long key, NoteRef input, BodyContext<Actor> ctx)
            {
                if (!store.Rows.ContainsKey(key)) throw ctx.NotFound();
                return Task.FromResult(Digest(key));
            }

            public Task<Note> NoteRecordAsync(long key, NoteRef input, BodyContext<Actor> ctx)
            {
                if (!store.Rows.ContainsKey(key)) throw ctx.NotFound();
                return Task.FromResult(Record(key));
            }

            public Task<IReadOnlyList<Note>> NoteRecordsAsync(IReadOnlyDictionary<string, string> query, BodyContext<Actor> ctx) =>
                Task.FromResult<IReadOnlyList<Note>>(store.Rows.Keys.Select(Record).ToList());

            private Note Record(long id)
            {
                var row = store.Rows[id];
                return new Note { Id = id, Title = row.Title, Pinned = row.Pinned, EditKey = row.EditKey };
            }

            private NoteDigest Digest(long id)
            {
                var title = store.Rows[id].Title;
                return new NoteDigest { Id = id, Title = title, Length = title.Length };
            }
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

            public static void Register(IServiceCollection services, string seedJson)
            {
                services.AddSingleton(new Store(seedJson));
                services.AddSingleton<INotesBodies<Actor>, Bodies>();
                services.AddSingleton<INotesPolicy<Actor>, Policy>();
                services.AddSingleton<NotesService<Actor>>();
            }

            public static void Map(WebApplication app) => app.MapNotesServiceRoutes<Actor>(ReadActor, "/api");
        }
        """;

    private static Assembly CompileGeneratedServer()
    {
        var loadResult = new MetaDataLoader().Load([new FileSource(ApiContractCorpusPaths.OperationsMetaJson)]);
        loadResult.Root.PhysicalNaming = ApiContractCorpusPaths.Naming;
        loadResult.Root.WireFormat = ApiContractCorpusPaths.Wire;
        if (loadResult.Errors.Count != 0)
            throw new InvalidOperationException(
                "operations corpus metadata failed to load: " +
                string.Join("; ", loadResult.Errors.Select(e => e.ToString())));

        var root = loadResult.Root;
        var ctx = new GenContext
        {
            Entities = root.Objects(),
            Root = root,
            Config = new GenConfig
            {
                OutDir = "/unused",
                Namespace = GeneratedNamespace,
                ColumnNamingStrategy = ApiContractCorpusPaths.Naming.Columns,
                EmitAbstractShapes = false,
            },
        };

        var files = new EntityGenerator().Generate(ctx)
            .Concat(new ServiceGenerator().Generate(ctx))
            .Concat(new ServiceRoutesGenerator().Generate(ctx))
            .ToList();
        if (!files.Any(f => f.Path.EndsWith("NotesServiceRoutes.g.cs", StringComparison.Ordinal)))
            throw new InvalidOperationException(
                "service-routes wrote no NotesServiceRoutes.g.cs; it wrote: " + string.Join(", ", files.Select(f => f.Path)));

        var parse = new CSharpParseOptions(LanguageVersion.CSharp12);
        var trees = files.Select(f => CSharpSyntaxTree.ParseText(f.Content, parse))
            .Append(CSharpSyntaxTree.ParseText(Harness, parse))
            .ToArray();
        var comp = CSharpCompilation.Create(
            "apicontract_operations_generated_" + Guid.NewGuid().ToString("N"),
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
                "generated operations server failed to compile:\n  " + string.Join("\n  ", errors));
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
}

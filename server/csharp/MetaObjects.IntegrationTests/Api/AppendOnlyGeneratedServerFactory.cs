// AppendOnlyGeneratedServerFactory — the C# GENERATED-server lane for the ADR-0074
// @appendOnly API contract conformance subcorpus.

using System.Reflection;
using System.Text.Json;
using Microsoft.AspNetCore.Builder;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Npgsql;
using MetaObjects.Codegen;
using MetaObjects.Codegen.Generators;
using MetaObjects.IntegrationTests.Runner;
using MetaObjects.Loader;
using MetaObjects.Meta;

namespace MetaObjects.IntegrationTests.Api;

internal sealed class AppendOnlyGeneratedServerFactory : IAsyncDisposable
{
    private const string GeneratedNamespace = "MetaObjects.ApiContract.AppendOnlyGenerated";

    private static readonly Lazy<(Assembly Assembly, IReadOnlyList<string> RoutedNames)> Compiled = new(CompileGeneratedServer);

    private readonly PostgresContainer _pg;
    private readonly WebApplication _app;

    public string BaseUrl { get; }

    private AppendOnlyGeneratedServerFactory(PostgresContainer pg, WebApplication app, string baseUrl)
    {
        _pg = pg;
        _app = app;
        BaseUrl = baseUrl;
    }

    public static async Task<AppendOnlyGeneratedServerFactory> StartAsync(PostgresContainer pg)
    {
        await using (var conn = new NpgsqlConnection(pg.ConnectionString))
        {
            await conn.OpenAsync();
            await using var cmd = conn.CreateCommand();
            cmd.CommandText = """
                CREATE TABLE IF NOT EXISTS "audit_entries" (
                  "id" bigserial PRIMARY KEY,
                  "actor" varchar(80) NOT NULL,
                  "message" varchar(200) NOT NULL
                );
                CREATE TABLE IF NOT EXISTS "inherited_entries" (
                  "id" bigserial PRIMARY KEY,
                  "source" varchar(60) NOT NULL,
                  "detail" varchar(200) NOT NULL
                );
                CREATE TABLE IF NOT EXISTS "notes" (
                  "id" bigserial PRIMARY KEY,
                  "body" varchar(200) NOT NULL
                );
                """;
            await cmd.ExecuteNonQueryAsync();
        }

        var (assembly, routedNames) = Compiled.Value;
        var dbContextType = MetaObjects.IntegrationTests.GeneratedTypes.Find(assembly, $"{GeneratedNamespace}.AppDbContext")
            ?? throw new InvalidOperationException("generated AppDbContext type not found");

        var builder = WebApplication.CreateBuilder();
        LoopbackKestrel.BindAnyPort(builder);
        builder.Logging.ClearProviders();
        RegisterGeneratedDbContext(builder.Services, dbContextType, pg.ConnectionString);

        var app = builder.Build();
        foreach (var name in routedNames)
        {
            var routesType = MetaObjects.IntegrationTests.GeneratedTypes.Find(assembly, $"{GeneratedNamespace}.{name}Routes")
                ?? throw new InvalidOperationException($"generated {name}Routes type not found");
            var mapMethod = routesType.GetMethod($"Map{name}Routes", BindingFlags.Public | BindingFlags.Static)
                ?? throw new InvalidOperationException($"generated Map{name}Routes method not found");
            mapMethod.Invoke(null, new object[] { app, "/api" });
        }

        await app.StartAsync();
        return new AppendOnlyGeneratedServerFactory(pg, app, LoopbackKestrel.BoundUrl(app));
    }

    public async Task ApplySeedAsync()
    {
        using var doc = JsonDocument.Parse(await File.ReadAllTextAsync(ApiContractCorpusPaths.AppendOnlySeedFile));
        await using var conn = new NpgsqlConnection(_pg.ConnectionString);
        await conn.OpenAsync();
        await using (var trunc = new NpgsqlCommand("TRUNCATE TABLE audit_entries, inherited_entries, notes RESTART IDENTITY;", conn))
            await trunc.ExecuteNonQueryAsync();

        foreach (var r in doc.RootElement.GetProperty("audit_entries").EnumerateArray())
        {
            await using var ins = new NpgsqlCommand("INSERT INTO audit_entries (id, actor, message) VALUES (@id, @a, @m)", conn);
            ins.Parameters.AddWithValue("id", r.GetProperty("id").GetInt64());
            ins.Parameters.AddWithValue("a", r.GetProperty("actor").GetString()!);
            ins.Parameters.AddWithValue("m", r.GetProperty("message").GetString()!);
            await ins.ExecuteNonQueryAsync();
        }
        foreach (var r in doc.RootElement.GetProperty("inherited_entries").EnumerateArray())
        {
            await using var ins = new NpgsqlCommand("INSERT INTO inherited_entries (id, source, detail) VALUES (@id, @s, @d)", conn);
            ins.Parameters.AddWithValue("id", r.GetProperty("id").GetInt64());
            ins.Parameters.AddWithValue("s", r.GetProperty("source").GetString()!);
            ins.Parameters.AddWithValue("d", r.GetProperty("detail").GetString()!);
            await ins.ExecuteNonQueryAsync();
        }
        foreach (var r in doc.RootElement.GetProperty("notes").EnumerateArray())
        {
            await using var ins = new NpgsqlCommand("INSERT INTO notes (id, body) VALUES (@id, @b)", conn);
            ins.Parameters.AddWithValue("id", r.GetProperty("id").GetInt64());
            ins.Parameters.AddWithValue("b", r.GetProperty("body").GetString()!);
            await ins.ExecuteNonQueryAsync();
        }
        await using (var seq = new NpgsqlCommand(
            "SELECT setval(pg_get_serial_sequence('audit_entries','id'), (SELECT MAX(id) FROM audit_entries));" +
            "SELECT setval(pg_get_serial_sequence('inherited_entries','id'), (SELECT MAX(id) FROM inherited_entries));" +
            "SELECT setval(pg_get_serial_sequence('notes','id'), (SELECT MAX(id) FROM notes));", conn))
            await seq.ExecuteNonQueryAsync();
    }

    public async ValueTask DisposeAsync()
    {
        try { await _app.StopAsync(); } catch { /* ignored */ }
        try { await _app.DisposeAsync(); } catch { /* ignored */ }
    }

    private static (Assembly Assembly, IReadOnlyList<string> RoutedNames) CompileGeneratedServer()
    {
        var loadResult = new MetaDataLoader().Load([new FileSource(ApiContractCorpusPaths.AppendOnlyMetaJson)]);
        loadResult.Root.PhysicalNaming = PhysicalNaming.Default;
        loadResult.Root.WireFormat = ApiContractCorpusPaths.Wire;
        if (loadResult.Errors.Count != 0)
            throw new InvalidOperationException(
                "append-only corpus metadata failed to load: " +
                string.Join("; ", loadResult.Errors.Select(e => e.ToString())));

        var root = loadResult.Root;
        var routedNames = root.Objects()
            .Where(o => RoutesGenerator.AppliesTo(o, root))
            .Select(o => CSharpNaming.Pascal(o.Name))
            .ToList();

        var ctx = new GenContext
        {
            Entities = root.Objects(),
            Root = root,
            Config = new GenConfig
            {
                OutDir = "/unused",
                Namespace = GeneratedNamespace,
                ColumnNamingStrategy = PhysicalNaming.Default.Columns,
                EmitAbstractShapes = false,
                IncludeNames = true,
            },
        };

        var files = new EntityGenerator().Generate(ctx)
            .Concat(new DbContextGenerator().Generate(ctx))
            .Concat(new FilterAllowlistGenerator().Generate(ctx))
            .Concat(new RoutesGenerator().Generate(ctx))
            .Concat(new NamesGenerator().Generate(ctx))
            .ToList();

        var trees = files
            .Select(f => CSharpSyntaxTree.ParseText(f.Content, new CSharpParseOptions(LanguageVersion.CSharp12)))
            .ToArray();

        var refs = BuildReferenceSet();
        var comp = CSharpCompilation.Create(
            "apicontract_append_only_generated_" + Guid.NewGuid().ToString("N"),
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
                "generated append-only server failed to compile:\n  " + string.Join("\n  ", errors));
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

// CompositeM2mSqliteTests — shared composite-key M:N fixture
// (fixtures/persistence-conformance/composite-m2m/) driven through:
//   1. M2MResolver.RelateAsync on SQLite (all 10 cases, composite source + target keys),
//   2. Generated EF Core AppDbContext (UsingEntity composite HasForeignKey + Include),
//   3. Generated Minimal-API Routes (MapGet over Kestrel on SQLite for single-id routes),
//   4. Mismatched composite arity warning + skip in M2MNavigationBuilder and DbContextGenerator.

using System.Reflection;
using System.Text.Json;
using System.Text.Json.Nodes;
using MetaObjects.Codegen;
using MetaObjects.Codegen.Generators;
using MetaObjects.Codegen.Runtime;
using MetaObjects.IntegrationTests.Api;
using MetaObjects.IntegrationTests.Runner;
using MetaObjects.Loader;
using MetaObjects.Meta;
using Microsoft.AspNetCore.Builder;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Xunit;

namespace MetaObjects.IntegrationTests;

public sealed class CompositeM2mSqliteTests
{
    private const string Ns = "MetaObjects.CompositeM2m.Generated";

    private static string LocateFixture()
    {
        var cur = new DirectoryInfo(AppContext.BaseDirectory);
        while (cur is not null)
        {
            var cand = Path.Combine(cur.FullName, "fixtures", "persistence-conformance", "composite-m2m");
            if (Directory.Exists(cand)) return cand;
            cur = cur.Parent;
        }
        throw new InvalidOperationException("Cannot locate fixtures/persistence-conformance/composite-m2m");
    }

    private static async Task SeedAsync(SqliteConnection conn, string fixtureDir)
    {
        foreach (var file in new[] { "schema.sql", "seed.sql" })
        {
            foreach (var stmt in (await File.ReadAllTextAsync(Path.Combine(fixtureDir, file))).Split(';'))
            {
                if (string.IsNullOrWhiteSpace(stmt)) continue;
                await using var cmd = conn.CreateCommand();
                cmd.CommandText = stmt.Trim();
                await cmd.ExecuteNonQueryAsync();
            }
        }
    }

    [Fact]
    public async Task Resolver_and_generated_ef_and_routes_match_full_composite_keys()
    {
        var fixtureDir = LocateFixture();
        var loaded = new MetaDataLoader().Load([new FileSource(Path.Combine(fixtureDir, "meta.json"))]);
        Assert.Empty(loaded.Errors);
        var root = loaded.Root;
        var expected = JsonNode.Parse(await File.ReadAllTextAsync(Path.Combine(fixtureDir, "expected.json")))!;

        using var tmpDb = new SqliteTempDatabase("mo-composite-m2m-");
        var connStr = $"Data Source={tmpDb.FilePath}";
        await using (var conn = new SqliteConnection(connStr))
        {
            await conn.OpenAsync();
            await SeedAsync(conn, fixtureDir);

            // 1. M2MResolver: every case in expected.json (composite source + target keys).
            foreach (var c in expected["cases"]!.AsArray())
            {
                var name = c!["name"]!.GetValue<string>();
                var entity = c["entity"]!.GetValue<string>();
                var relation = c["relation"]!.GetValue<string>();
                var by = c["by"]!.AsObject().ToDictionary(
                    kv => kv.Key, kv => (object?)kv.Value!.GetValue<long>(), StringComparer.Ordinal);
                var rows = await M2MResolver.RelateAsync(conn, root, entity, by, relation);
                var got = rows.Select(r => Convert.ToString(r["name"])!).OrderBy(s => s, StringComparer.Ordinal).ToList();
                var want = c["expectNames"]!.AsArray().Select(n => n!.GetValue<string>()).OrderBy(s => s, StringComparer.Ordinal).ToList();
                Assert.Equal(want, got);
            }
        }

        // 2. Compile generated Entity + DbContext + FilterAllowlist + Routes + Names via Roslyn.
        var warnings = new List<string>();
        var ctx = new GenContext
        {
            Entities = root.Objects(),
            Root = root,
            Config = new GenConfig { OutDir = "/unused", Namespace = Ns, EmitAbstractShapes = false },
            Warn = warnings.Add,
        };
        var files = new EntityGenerator().Generate(ctx)
            .Concat(new DbContextGenerator().Generate(ctx))
            .Concat(new FilterAllowlistGenerator().Generate(ctx))
            .Concat(new RoutesGenerator().Generate(ctx))
            .ToList();
        Assert.DoesNotContain(warnings, w => w.Contains("could not be paired") || w.Contains("do not match"));

        var trees = files.Select(f => CSharpSyntaxTree.ParseText(f.Content, new CSharpParseOptions(LanguageVersion.CSharp12))).ToArray();
        var comp = CSharpCompilation.Create(
            "composite_m2m_gen_" + Guid.NewGuid().ToString("N"),
            trees, BuildReferenceSet(), new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary));
        using var ms = new MemoryStream();
        var emit = comp.Emit(ms);
        Assert.True(emit.Success, string.Join("\n", emit.Diagnostics.Where(d => d.Severity == DiagnosticSeverity.Error)));
        ms.Seek(0, SeekOrigin.Begin);
        var asm = Assembly.Load(ms.ToArray());

        var dbCtxType = asm.GetType($"{Ns}.AppDbContext")!;
        var optsBuilderType = typeof(DbContextOptionsBuilder<>).MakeGenericType(dbCtxType);
        var optsBuilder = (DbContextOptionsBuilder)Activator.CreateInstance(optsBuilderType)!;
        optsBuilder.UseSqlite(connStr);

        // 3. EF Core UsingEntity Include over composite keys: Student.Courses & Catalog.Courses.
        using (var db = (DbContext)Activator.CreateInstance(dbCtxType, optsBuilder.Options)!)
        {
            var studentsProp = dbCtxType.GetProperty("Students")!;
            var studentType = asm.GetType($"{Ns}.Student")!;
            var studentsQueryable = (IQueryable)studentsProp.GetValue(db)!;
            var includeMethod = typeof(EntityFrameworkQueryableExtensions)
                .GetMethods(BindingFlags.Public | BindingFlags.Static)
                .First(m => m.Name == "Include" && m.GetParameters().Length == 2 && m.GetParameters()[1].ParameterType == typeof(string))
                .MakeGenericMethod(studentType);
            var included = (IEnumerable<object>)includeMethod.Invoke(null, [studentsQueryable, "Courses"])!;
            var actual = new Dictionary<string, List<string>>();
            foreach (var s in included)
            {
                var sName = (string)studentType.GetProperty("Name")!.GetValue(s)!;
                var courses = ((IEnumerable<object>)studentType.GetProperty("Courses")!.GetValue(s)!)
                    .Select(c => (string)c.GetType().GetProperty("Name")!.GetValue(c)!)
                    .OrderBy(n => n, StringComparer.Ordinal).ToList();
                actual[sName] = courses;
            }
            Assert.Equal(["Algebra"], actual["Ada"]);
            Assert.Equal(["Biology"], actual["Ben"]);
            Assert.Equal(["Chess"], actual["Cy"]);
        }

        // 4. Generated Minimal-API Routes hosted on Kestrel over SQLite for single-id cases.
        var builder = WebApplication.CreateBuilder();
        LoopbackKestrel.BindAnyPort(builder);
        builder.Logging.ClearProviders();
        var addDb = typeof(EntityFrameworkServiceCollectionExtensions)
            .GetMethods(BindingFlags.Public | BindingFlags.Static)
            .First(m => m.Name == "AddDbContext" && m.IsGenericMethodDefinition && m.GetGenericArguments().Length == 1 && m.GetParameters().Length == 4)
            .MakeGenericMethod(dbCtxType);
        Action<DbContextOptionsBuilder> cfg = o => o.UseSqlite(connStr);
        addDb.Invoke(null, [builder.Services, cfg, ServiceLifetime.Scoped, ServiceLifetime.Scoped]);

        var app = builder.Build();
        foreach (var e in root.Objects().Where(o => o.IsEntity()))
        {
            var rt = asm.GetType($"{Ns}.{CSharpNaming.Pascal(e.Name)}Routes");
            rt?.GetMethod($"Map{CSharpNaming.Pascal(e.Name)}Routes", BindingFlags.Public | BindingFlags.Static)
                ?.Invoke(null, [app, "/api"]);
        }
        await app.StartAsync();
        try
        {
            using var http = new HttpClient { BaseAddress = new Uri(LoopbackKestrel.BoundUrl(app)) };
            foreach (var c in expected["cases"]!.AsArray())
            {
                if (c!["singleId"] is null) continue;
                var entity = c["entity"]!.GetValue<string>();
                if (root.FindObject(entity)!.PrimaryIdentity()!.Fields.Count != 1) continue;
                var rel = c["relation"]!.GetValue<string>();
                var id = c["singleId"]!.GetValue<long>();
                var seg = CSharpNaming.Pluralize(entity.ToLowerInvariant());
                var resp = await http.GetAsync($"/api/{seg}/{id}/{rel}");
                var body = await resp.Content.ReadAsStringAsync();
                Assert.True(resp.IsSuccessStatusCode, $"{c["name"]}: HTTP {(int)resp.StatusCode} {body}");
                var got = JsonNode.Parse(body)!.AsArray()
                    .Select(r => r!["name"]!.GetValue<string>())
                    .OrderBy(s => s, StringComparer.Ordinal).ToList();
                var want = c["expectNames"]!.AsArray().Select(n => n!.GetValue<string>()).OrderBy(s => s, StringComparer.Ordinal).ToList();
                Assert.Equal(want, got);
            }

            // Ida is (id=1, tenantId=1); alliance (1, 2, 3, 1) shares id=1 under tenant 2 and must not match.
            var idaResp = await http.GetAsync("/api/members/1/allies");
            var idaBody = await idaResp.Content.ReadAsStringAsync();
            Assert.True(idaResp.IsSuccessStatusCode, $"member-ida-allies: HTTP {(int)idaResp.StatusCode} {idaBody}");
            var idaGot = JsonNode.Parse(idaBody)!.AsArray()
                .Select(r => r!["name"]!.GetValue<string>())
                .OrderBy(s => s, StringComparer.Ordinal).ToList();
            Assert.Equal(["Jo"], idaGot);

            // Composite-PK sources omit single-id item and M:N routes with a comment in the generated file and no warning.
            Assert.Equal(System.Net.HttpStatusCode.NotFound, (await http.GetAsync("/api/persons/1/friends")).StatusCode);
            Assert.Equal(System.Net.HttpStatusCode.NotFound, (await http.GetAsync("/api/students/1/courses")).StatusCode);
            Assert.DoesNotContain(warnings, w => w.Contains("no single-column primary key"));
            foreach (var name in new[] { "PersonRoutes.g.cs", "StudentRoutes.g.cs", "AllocationRoutes.g.cs" })
            {
                var routeFile = files.Single(f => string.Equals(Path.GetFileName(f.Path), name, StringComparison.Ordinal));
                Assert.Contains("Composite primary key (", routeFile.Content);
                Assert.Contains("single-id M:N traversal routes are omitted", routeFile.Content);
            }

            // Three-part primary key entity (Allocation): list works, one-id routes answer 404.
            var allocListResp = await http.GetAsync("/api/allocations");
            Assert.True(allocListResp.IsSuccessStatusCode, await allocListResp.Content.ReadAsStringAsync());
            var allocNames = JsonNode.Parse(await allocListResp.Content.ReadAsStringAsync())!.AsArray()
                .Select(r => r!["name"]!.GetValue<string>()).OrderBy(s => s, StringComparer.Ordinal).ToList();
            Assert.Equal(["East", "North", "South"], allocNames);
            Assert.Equal(System.Net.HttpStatusCode.NotFound, (await http.GetAsync("/api/allocations/1")).StatusCode);
            Assert.Equal(System.Net.HttpStatusCode.NotFound, (await http.DeleteAsync("/api/allocations/1")).StatusCode);
            Assert.Equal(System.Net.HttpStatusCode.NotFound, (await http.GetAsync("/api/allocations/1/courses")).StatusCode);

            // EF Core Find / Update / Delete by all 3 key columns touches only (1, 10, 200), leaving (1, 10, 100) intact.
            using (var db3 = (DbContext)Activator.CreateInstance(dbCtxType, optsBuilder.Options)!)
            {
                var allocType = asm.GetType($"{Ns}.Allocation")!;
                var south = db3.Find(allocType, 1L, 10L, 200L);
                Assert.NotNull(south);
                Assert.Equal("South", allocType.GetProperty("Name")!.GetValue(south));
                allocType.GetProperty("Name")!.SetValue(south, "South-Updated");
                db3.SaveChanges();

                var north = db3.Find(allocType, 1L, 10L, 100L);
                Assert.NotNull(north);
                Assert.Equal("North", allocType.GetProperty("Name")!.GetValue(north));

                db3.Remove(south!);
                db3.SaveChanges();
                Assert.Null(db3.Find(allocType, 1L, 10L, 200L));
                Assert.NotNull(db3.Find(allocType, 1L, 10L, 100L));
            }
        }
        finally
        {
            await app.StopAsync();
            await app.DisposeAsync();
        }
        Proof.Case("persistence-conformance/composite-m2m");
    }

    /// <summary>
    /// A source the junction addresses on MORE THAN ONE column cannot be named by a single
    /// value: the resolver used to bind that one value to the first column only and hand back
    /// every row sharing it — other records' rows. It must refuse instead. Every seeded student
    /// shares tenant 1, so the scalar <c>1</c> used to answer both Ada's and Ben's courses.
    /// </summary>
    [Fact]
    public async Task Resolver_refuses_a_single_value_for_a_multi_column_source_key()
    {
        var fixtureDir = LocateFixture();
        var loaded = new MetaDataLoader().Load([new FileSource(Path.Combine(fixtureDir, "meta.json"))]);
        Assert.Empty(loaded.Errors);
        var root = loaded.Root;

        using var tmpDb = new SqliteTempDatabase("mo-composite-m2m-scalar-");
        await using var conn = new SqliteConnection($"Data Source={tmpDb.FilePath}");
        await conn.OpenAsync();
        await SeedAsync(conn, fixtureDir);

        var refused = await Assert.ThrowsAsync<InvalidOperationException>(async () =>
            await M2MResolver.RelateAsync(conn, root, "Student", 1L, "courses"));
        Assert.Contains("tenantId", refused.Message, StringComparison.Ordinal);
        Assert.Contains("dictionary", refused.Message, StringComparison.Ordinal);

        // The whole key still resolves — and resolves to ONE course each, which is exactly
        // what the single value 1 could not express.
        var ada = await M2MResolver.RelateAsync(conn, root, "Student",
            new Dictionary<string, object?> { ["tenantId"] = 1L, ["id"] = 10L }, "courses");
        Assert.Equal(["Algebra"], Names(ada));
        var ben = await M2MResolver.RelateAsync(conn, root, "Student",
            new Dictionary<string, object?> { ["tenantId"] = 1L, ["id"] = 11L }, "courses");
        Assert.Equal(["Biology"], Names(ben));

        // A three-part source key and a symmetric self-join over a composite key refuse alike.
        await Assert.ThrowsAsync<InvalidOperationException>(async () =>
            await M2MResolver.RelateAsync(conn, root, "Allocation", 1L, "courses"));
        await Assert.ThrowsAsync<InvalidOperationException>(async () =>
            await M2MResolver.RelateAsync(conn, root, "Person", 1L, "friends"));

        // A one-column key is unchanged: the scalar still traverses.
        Assert.Equal(["Biology"], Names(await M2MResolver.RelateAsync(conn, root, "Catalog", 7L, "courses")));
    }

    [Fact]
    public void Mismatched_composite_arity_warns_and_emits_no_relation()
    {
        const string json = """
        {"metadata.root":{"package":"acme","children":[
          {"object.entity":{"name":"Owner","children":[
            {"source.rdb":{"@table":"owners"}},
            {"field.long":{"name":"id"}},
            {"identity.primary":{"name":"pk","@fields":["id"]}},
            {"relationship.association":{"name":"items","@cardinality":"many","@objectRef":"Item","@through":"OwnerItem"}}
          ]}},
          {"object.entity":{"name":"Item","children":[
            {"source.rdb":{"@table":"items"}},
            {"field.long":{"name":"id"}},
            {"identity.primary":{"name":"pk","@fields":["id"]}}
          ]}},
          {"object.entity":{"name":"OwnerItem","children":[
            {"source.rdb":{"@table":"owner_items"}},
            {"field.long":{"name":"ownerId"}},
            {"field.long":{"name":"tenantId"}},
            {"field.long":{"name":"itemId"}},
            {"identity.primary":{"name":"pk","@fields":["ownerId","tenantId","itemId"]}},
            {"identity.reference":{"name":"owner","@fields":["ownerId"],"@references":"Owner"}},
            {"identity.reference":{"name":"item","@fields":["tenantId","itemId"],"@references":"Item"}}
          ]}}
        ]}}
        """;
        var loaded = new MetaDataLoader().Load([new InMemoryStringSource(json)]);
        Assert.Empty(loaded.Errors);
        var owner = loaded.Root.FindObject("Owner")!;
        var warns = new List<string>();
        Assert.Empty(M2MNavigationBuilder.For(owner, loaded.Root, warns.Add));
        Assert.Contains(warns, w => w.Contains("do not match the key"));
    }

    private static List<string> Names(IReadOnlyList<IReadOnlyDictionary<string, object?>> rows) =>
        rows.Select(r => Convert.ToString(r["name"])!)
            .OrderBy(s => s, StringComparer.Ordinal).ToList();

    private static List<MetadataReference> BuildReferenceSet()
    {
        var byFile = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        var tpa = (string?)AppContext.GetData("TRUSTED_PLATFORM_ASSEMBLIES") ?? "";
        foreach (var p in tpa.Split(Path.PathSeparator))
            if (p.EndsWith(".dll", StringComparison.OrdinalIgnoreCase)) byFile[Path.GetFileName(p)] = p;
        var asp = Path.GetDirectoryName(typeof(WebApplication).Assembly.Location);
        if (asp is not null && Directory.Exists(asp))
            foreach (var p in Directory.EnumerateFiles(asp, "*.dll")) byFile[Path.GetFileName(p)] = p;
        return byFile.Values.Select(l => (MetadataReference)MetadataReference.CreateFromFile(l)).ToList();
    }
}

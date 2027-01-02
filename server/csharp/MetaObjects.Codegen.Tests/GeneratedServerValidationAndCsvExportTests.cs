// Generated-and-running C# server tests for cross-field PATCH checks, single-issue missing
// required reporting, and value-object CSV downloads:
//   - validator.comparison on PATCH matches the TypeScript reference (enforced by the DB CHECK
//     constraint when Dialect is configured, returning 400 constraint_violation/check; unrelated
//     PATCH fields continue to succeed).
//   - missing @required field on POST produces exactly ONE validation issue with code
//     "invalid_type" at [wireName], never a second "custom" (or "too_small") duplicate.
//   - value object in ?format=csv entity list download writes compact JSON matching TypeScript,
//     Python, Java, Kotlin, and Rust (not the CLR class name), with null as an empty cell.

using System.Reflection;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using MetaObjects.Codegen.Generators;
using MetaObjects.Loader;
using MetaObjects.Meta;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Xunit;

namespace MetaObjects.Codegen.Tests;

public class GeneratedServerValidationAndCsvExportTests
{
    private const string Ns = "Acme.ServerChecks";

    private const string Model = """
        {
          "metadata.root": {
            "package": "acme::serverchecks",
            "children": [
              { "object.value": {
                "name": "Address",
                "children": [
                  { "field.string": { "name": "street", "@required": true } },
                  { "field.string": { "name": "city", "@required": true } },
                  { "field.enum": { "name": "kind", "@values": ["home", "work"] } }
                ]
              }},
              { "object.entity": {
                "name": "Window",
                "children": [
                  { "source.rdb": { "@table": "windows" } },
                  { "field.long": { "name": "id" } },
                  { "field.int": { "name": "startVal", "@required": true } },
                  { "field.int": { "name": "endVal", "@required": true } },
                  { "field.string": { "name": "label" } },
                  { "identity.primary": { "name": "id", "@fields": "id", "@generation": "increment" } },
                  { "validator.comparison": { "name": "endAfterStart", "@left": "endVal", "@op": "gte", "@right": "startVal" } }
                ]
              }},
              { "object.entity": {
                "name": "Customer",
                "children": [
                  { "source.rdb": { "@table": "customers" } },
                  { "field.long": { "name": "id" } },
                  { "field.string": { "name": "name", "@required": true } },
                  { "field.int": { "name": "priority", "@required": true, "children": [
                    { "validator.numeric": { "name": "minPriority", "@min": 1 } }
                  ] } },
                  { "field.object": { "name": "address", "@objectRef": "Address", "@storage": "jsonb" } },
                  { "identity.primary": { "name": "id", "@fields": "id", "@generation": "increment" } }
                ]
              }}
            ]
          }
        }
        """;

    private sealed class Server : IAsyncDisposable
    {
        public required WebApplication App { get; init; }
        public required SqliteConnection Connection { get; init; }
        public required HttpClient Client { get; init; }

        public async ValueTask DisposeAsync()
        {
            Client.Dispose();
            await App.StopAsync();
            await App.DisposeAsync();
            await Connection.DisposeAsync();
        }
    }

    private static async Task<Server> StartAsync(string? dialect = "sqlite")
    {
        var loaded = new MetaDataLoader().Load([new InMemoryStringSource(Model, id: "server-checks.json")]);
        Assert.Empty(loaded.Errors);
        var root = loaded.Root;
        var generators = new IGenerator[]
        {
            new NamesGenerator(),
            new EntityGenerator(),
            new DbContextGenerator(),
            new FilterAllowlistGenerator(),
            new ReportExportGenerator(),
            new RoutesGenerator(),
        };
        var ctx = new GenContext
        {
            Entities = root.Objects(),
            Root = root,
            Config = new GenConfig
            {
                OutDir = "/unused",
                Namespace = Ns,
                ColumnNamingStrategy = ColumnNamingStrategy.Literal,
                Dialect = dialect,
                IncludeNames = true,
            },
            Generators = generators,
        };
        var files = generators.SelectMany(g => g.Generate(ctx)).Where(f => f.Path.EndsWith(".cs", StringComparison.Ordinal)).ToList();
        var compilation = CSharpCompilation.Create(
            "server_checks_" + Guid.NewGuid().ToString("N"),
            files.Select(f => CSharpSyntaxTree.ParseText(f.Content, new CSharpParseOptions(LanguageVersion.CSharp12))),
            GuardedRoutesCompileTests.AspNetReferences(),
            new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary, nullableContextOptions: NullableContextOptions.Enable));
        using var stream = new MemoryStream();
        var emit = compilation.Emit(stream);
        Assert.True(emit.Success, string.Join("\n", emit.Diagnostics.Where(d => d.Severity == DiagnosticSeverity.Error)));
        var code = Assembly.Load(stream.ToArray());

        var conn = new SqliteConnection("DataSource=:memory:");
        await conn.OpenAsync();
        var builder = WebApplication.CreateBuilder();
        builder.Logging.ClearProviders();
        builder.WebHost.UseUrls("http://127.0.0.1:0");
        builder.Services.ConfigureHttpJsonOptions(o =>
        {
            o.SerializerOptions.PropertyNamingPolicy = JsonNamingPolicy.CamelCase;
            o.SerializerOptions.Converters.Add(new JsonStringEnumConverter());
        });
        var addDbContext = typeof(EntityFrameworkServiceCollectionExtensions).GetMethods()
            .First(m => m.Name == "AddDbContext" && m.IsGenericMethod && m.GetGenericArguments().Length == 1
                        && m.GetParameters().Length == 4
                        && m.GetParameters()[1].ParameterType == typeof(Action<DbContextOptionsBuilder>))
            .MakeGenericMethod(code.GetType($"{Ns}.AppDbContext", true)!);
        Action<DbContextOptionsBuilder> configure = o => o.UseSqlite(conn);
        addDbContext.Invoke(null, [builder.Services, configure, ServiceLifetime.Scoped, ServiceLifetime.Scoped]);

        var app = builder.Build();
        foreach (var type in code.GetTypes().Where(t => t.IsAbstract && t.IsSealed && t.Name.EndsWith("Routes", StringComparison.Ordinal)))
            type.GetMethods(BindingFlags.Public | BindingFlags.Static)
                .Single(m => m.Name.StartsWith("Map", StringComparison.Ordinal) && m.Name.EndsWith("Routes", StringComparison.Ordinal))
                .Invoke(null, [app, "/api"]);
        using (var scope = app.Services.CreateScope())
        {
            var db = (DbContext)scope.ServiceProvider.GetRequiredService(code.GetType($"{Ns}.AppDbContext", true)!);
            await db.Database.EnsureCreatedAsync();
        }
        await app.StartAsync();
        return new Server
        {
            App = app,
            Connection = conn,
            Client = new HttpClient { BaseAddress = new Uri(app.Urls.First()) },
        };
    }

    private static async Task<(int Status, string Body)> SendAsync(HttpClient client, HttpMethod method, string path, object? body = null)
    {
        using var req = new HttpRequestMessage(method, path);
        if (body is not null)
            req.Content = new StringContent(JsonSerializer.Serialize(body), Encoding.UTF8, "application/json");
        using var resp = await client.SendAsync(req);
        return ((int)resp.StatusCode, await resp.Content.ReadAsStringAsync());
    }

    [Fact]
    public async Task Comparison_rule_is_enforced_on_post_and_on_patch_with_db_check_matching_ts_reference()
    {
        await using var server = await StartAsync("sqlite");

        var badPost = await SendAsync(server.Client, HttpMethod.Post, "/api/windows", new { startVal = 10, endVal = 5 });
        Assert.Equal(400, badPost.Status);
        using (var doc = JsonDocument.Parse(badPost.Body))
            Assert.Equal("validation", doc.RootElement.GetProperty("error").GetString());

        var created = await SendAsync(server.Client, HttpMethod.Post, "/api/windows", new { startVal = 10, endVal = 20, label = "ok" });
        Assert.Equal(201, created.Status);
        var id = JsonDocument.Parse(created.Body).RootElement.GetProperty("id").GetInt64();

        // PATCH breaking comparison against stored startVal=10: refused via DB CHECK, matching TypeScript.
        var badPatch = await SendAsync(server.Client, HttpMethod.Patch, $"/api/windows/{id}", new { endVal = 5 });
        Assert.Equal(400, badPatch.Status);
        using (var doc = JsonDocument.Parse(badPatch.Body))
        {
            Assert.Equal("constraint_violation", doc.RootElement.GetProperty("error").GetString());
            Assert.Equal("check", doc.RootElement.GetProperty("constraint").GetString());
        }

        // PATCH touching an unrelated field continues to succeed.
        var unrelated = await SendAsync(server.Client, HttpMethod.Patch, $"/api/windows/{id}", new { label = "renamed" });
        Assert.Equal(200, unrelated.Status);
    }

    [Fact]
    public async Task Missing_required_field_is_reported_once_with_invalid_type()
    {
        await using var server = await StartAsync("sqlite");

        // Missing @required string `name` (while `priority` is valid): exactly one issue, not two.
        var missingName = await SendAsync(server.Client, HttpMethod.Post, "/api/customers", new { priority = 2 });
        Assert.Equal(400, missingName.Status);
        using (var doc = JsonDocument.Parse(missingName.Body))
        {
            Assert.Equal("validation", doc.RootElement.GetProperty("error").GetString());
            var issues = doc.RootElement.GetProperty("issues").EnumerateArray().ToList();
            var only = Assert.Single(issues);
            Assert.Equal("invalid_type", only.GetProperty("code").GetString());
            Assert.Equal(["name"], only.GetProperty("path").EnumerateArray().Select(e => e.GetString()).ToList());
        }

        // Missing @required int `priority` carrying @min: 1: exactly one issue (`invalid_type`), not a second `too_small` on CLR 0.
        var missingPriority = await SendAsync(server.Client, HttpMethod.Post, "/api/customers", new { name = "Ada" });
        Assert.Equal(400, missingPriority.Status);
        using (var doc = JsonDocument.Parse(missingPriority.Body))
        {
            Assert.Equal("validation", doc.RootElement.GetProperty("error").GetString());
            var issues = doc.RootElement.GetProperty("issues").EnumerateArray().ToList();
            var only = Assert.Single(issues);
            Assert.Equal("invalid_type", only.GetProperty("code").GetString());
            Assert.Equal(["priority"], only.GetProperty("path").EnumerateArray().Select(e => e.GetString()).ToList());
        }
    }

    [Fact]
    public async Task Csv_download_writes_value_object_as_compact_json_not_class_name()
    {
        await using var server = await StartAsync("sqlite");

        var withVo = await SendAsync(server.Client, HttpMethod.Post, "/api/customers", new
        {
            name = "Ada",
            priority = 1,
            address = new { street = "1 Main", city = "London", kind = "home" },
        });
        Assert.Equal(201, withVo.Status);

        var withoutVo = await SendAsync(server.Client, HttpMethod.Post, "/api/customers", new
        {
            name = "Grace",
            priority = 2,
        });
        Assert.Equal(201, withoutVo.Status);

        var csv = await SendAsync(server.Client, HttpMethod.Get, "/api/customers?format=csv&sort=id:asc");
        Assert.Equal(200, csv.Status);
        Assert.DoesNotContain("Acme.ServerChecks.Address", csv.Body, StringComparison.Ordinal);
        Assert.Equal(
            "id,name,priority,address\r\n" +
            "1,Ada,1,\"{\"\"street\"\":\"\"1 Main\"\",\"\"city\"\":\"\"London\"\",\"\"kind\"\":\"\"home\"\"}\"\r\n" +
            "2,Grace,2,\r\n",
            csv.Body);
    }
}

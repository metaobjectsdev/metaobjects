// Every case of fixtures/json-name-conformance/doors, run against generated C#: the model is
// generated, compiled and served over SQLite, and each request, parse, render and page is
// compared with what the shared case file says. Routes that exist are compared with routes called.

using System.Data.Common;
using System.Net;
using System.Reflection;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization;
using System.Text.Json.Serialization.Metadata;
using System.Text.RegularExpressions;
using MetaObjects.Codegen.Generators;
using MetaObjects.Loader;
using MetaObjects.Meta;
using MetaObjects.Render;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Xunit;

namespace MetaObjects.Codegen.Tests;

public class JsonNameDoorsTests
{
    private const string Ns = "Acme.Doors";
    private const string ProofPrefix = "json-name-conformance/doors/cases#";

    private static string DoorsDir => Path.Combine(CorpusPaths.RepoRoot(), "fixtures", "json-name-conformance", "doors");

    private static JsonObject Read(string file) => JsonNode.Parse(File.ReadAllText(Path.Combine(DoorsDir, file)))!.AsObject();

    private static IEnumerable<JsonObject> SharedCases() => Read("cases.json")["cases"]!.AsArray().Select(c => c!.AsObject());

    private static IEnumerable<JsonObject> OwnCases() => Read("language.json")["cases"]!.AsArray()
        .Select(c => c!.AsObject()).Where(c => (string?)c["language"] == "csharp");

    /// <summary>The cases this run proves. No shared case is left out.</summary>
    internal static IReadOnlyList<string> CaseNames() =>
        SharedCases().Concat(OwnCases()).Select(c => (string)c["name"]!).ToList();

    [Fact]
    public async Task Every_door_case_passes_and_every_route_is_called()
    {
        var run = new Run();
        var failures = new List<string>();
        foreach (var c in SharedCases().Concat(OwnCases()))
        {
            var name = (string)c["name"]!;
            try
            {
                await run.Case(c);
                Proof.Case(ProofPrefix + name);
            }
            catch (Exception e)
            {
                var message = (e is TargetInvocationException { InnerException: { } inner } ? inner : e).Message;
                failures.Add($"{name}: {(message.Length > 600 ? message[..600] : message)}");
            }
        }
        try { failures.AddRange(await run.UncalledRoutes()); }
        catch (Exception e) { failures.Add("route coverage: " + e.Message); }
        Assert.True(failures.Count == 0, $"{failures.Count} failure(s):\n" + string.Join("\n", failures));
    }

    // ------------------------------------------------------------------------------------------

    private sealed class Run
    {
        private readonly JsonObject _corpus = Read("cases.json");
        private readonly string _templates = Directory.CreateTempSubdirectory("json-name-doors-").FullName;
        private readonly Dictionary<string, Assembly> _apps = new();
        private readonly HashSet<string> _called = new(StringComparer.Ordinal);

        public Run()
        {
            Directory.CreateDirectory(Path.Combine(_templates, "doors"));
            File.Copy(Path.Combine(DoorsDir, "templates", "describe.mustache"),
                Path.Combine(_templates, "doors", "describe.mustache"));
        }

        private static MetaRoot Load(string json)
        {
            var loaded = new MetaDataLoader().Load([new InMemoryStringSource(json, id: "meta.json")]);
            Assert.Empty(loaded.Errors.Select(e => $"{e.Code}: {e.Message}"));
            return loaded.Root;
        }

        private static MetaRoot Model(bool dropUnknown = false)
        {
            var root = Load(File.ReadAllText(Path.Combine(DoorsDir, "meta.json")));
            root.WireFormat = new WireFormat(DecimalWireForm.String, NullMemberForm.Omit);
            if (dropUnknown) root.Api = root.Api with { UnknownFields = UnknownFieldsMode.Drop };
            return root;
        }

        private static List<EmittedFile> Generate(MetaRoot root, IReadOnlyList<IGenerator> generators)
        {
            var config = new GenConfig { OutDir = "/unused", OutputLayout = OutputLayout.Package, Namespace = Ns };
            var ctx = new GenContext { Entities = root.Objects().ToList(), Root = root, Config = config, Generators = generators };
            return generators.SelectMany(g => g.Generate(ctx)).ToList();
        }

        private static Assembly Compile(IEnumerable<string> sources)
        {
            var compilation = CSharpCompilation.Create(
                "doors_" + Guid.NewGuid().ToString("N"),
                sources.Select(s => CSharpSyntaxTree.ParseText(s, new CSharpParseOptions(LanguageVersion.CSharp12))),
                GuardedRoutesCompileTests.AspNetReferences(),
                new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary, nullableContextOptions: NullableContextOptions.Enable));
            using var stream = new MemoryStream();
            var emit = compilation.Emit(stream);
            var errors = emit.Diagnostics.Where(d => d.Severity == DiagnosticSeverity.Error).Select(d => d.ToString()).ToList();
            Assert.True(emit.Success, "compile failed:\n" + string.Join('\n', errors.Take(8)));
            return Assembly.Load(stream.ToArray());
        }

        private static readonly string[] AppGenerators =
        [
            "names", "entity", "db-context", "filter-allowlist", "report-export", "routes", "contract-types",
            "service", "service-routes", "output-parser", "output-prompt", "extractor", "render-helper", "rules-names",
        ];

        // The body of each declared operation: records what it was given and answers its members.
        private const string Bodies = """
            using System.Collections.Generic;
            using System.Threading.Tasks;
            using MetaObjects.AspNetCore;
            namespace Acme.Doors;
            public sealed class RecordingBodies : IDoorsBodies<string>
            {
                public static readonly Dictionary<string, object> Received = new();
                public Task<RelabelResult> RelabelAsync(long key, RelabelInput input, BodyContext<string> ctx)
                {
                    Received["relabel"] = input;
                    return Task.FromResult(new RelabelResult { ItemId = input.ItemId, P = input.P, Q = input.Q });
                }
                public Task<RelabelResult> SearchLabelsAsync(SearchInput input, BodyContext<string> ctx)
                {
                    Received["searchLabels"] = input;
                    return Task.FromResult(new RelabelResult { P = input.P, Q = input.Q });
                }
                public static void Register(Microsoft.Extensions.DependencyInjection.IServiceCollection services)
                {
                    Microsoft.Extensions.DependencyInjection.ServiceCollectionServiceExtensions.AddSingleton<IDoorsBodies<string>, RecordingBodies>(services);
                    Microsoft.Extensions.DependencyInjection.ServiceCollectionServiceExtensions.AddScoped<DoorsService<string>>(services);
                }
                public static void Map(Microsoft.AspNetCore.Routing.IEndpointRouteBuilder app, string prefix) =>
                    app.MapDoorsServiceRoutes<string>(_ => "someone", prefix);
            }
            """;

        private Assembly App(bool dropUnknown = false)
        {
            var key = dropUnknown ? "drop" : "usual";
            if (_apps.TryGetValue(key, out var built)) return built;
            var generators = AppGenerators
                .Select(n => GeneratorRegistry.Entries[n].Factory(new GeneratorBuildContext(_templates))).ToList();
            var files = Generate(Model(dropUnknown), generators).Where(f => f.Path.EndsWith(".cs", StringComparison.Ordinal));
            return _apps[key] = Compile(files.Select(f => f.Content).Append(Bodies));
        }

        private static string Camel(string name) => JsonNamingPolicy.CamelCase.ConvertName(name);

        // Reads and writes a generated object under the MODEL's names: the camel case of each property.
        private static readonly JsonSerializerOptions ModelNames = new()
        {
            Converters = { new JsonStringEnumConverter() },
            DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
            TypeInfoResolver = new DefaultJsonTypeInfoResolver
            {
                Modifiers =
                {
                    info =>
                    {
                        if (info.Kind != JsonTypeInfoKind.Object) return;
                        info.PolymorphismOptions = null;
                        foreach (var p in info.Properties)
                            if (p.AttributeProvider is MemberInfo m) p.Name = Camel(m.Name);
                    },
                },
            },
        };

        private static JsonNode? AsModel(object value) => JsonSerializer.SerializeToNode(value, value.GetType(), ModelNames);

        // ----- the host --------------------------------------------------------------------------

        private sealed class Host : IAsyncDisposable
        {
            public required WebApplication App { get; init; }
            public required SqliteConnection Connection { get; init; }
            public required HttpClient Client { get; init; }
            public required Assembly Code { get; init; }

            public DbContext Db(IServiceScope scope) =>
                (DbContext)scope.ServiceProvider.GetRequiredService(Code.GetType($"{Ns}.AppDbContext", true)!);

            public Dictionary<string, object> Received =>
                (Dictionary<string, object>)Code.GetType($"{Ns}.RecordingBodies", true)!.GetField("Received")!.GetValue(null)!;

            public async ValueTask DisposeAsync()
            {
                Client.Dispose();
                await App.StopAsync();
                await App.DisposeAsync();
                await Connection.DisposeAsync();
            }
        }

        private async Task<Host> Start(Assembly code)
        {
            // The corpus's link rows are rewritten to keys it does not seed, as on a database
            // with no foreign keys.
            var connection = new SqliteConnection("DataSource=:memory:;Foreign Keys=False");
            await connection.OpenAsync();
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
            Action<DbContextOptionsBuilder> configure = o => o.UseSqlite(connection);
            addDbContext.Invoke(null, [builder.Services, configure, ServiceLifetime.Scoped, ServiceLifetime.Scoped]);
            var bodies = code.GetType($"{Ns}.RecordingBodies", true)!;
            bodies.GetMethod("Register")!.Invoke(null, [builder.Services]);

            var app = builder.Build();
            app.Use(async (HttpContext http, RequestDelegate next) =>
            {
                if (http.GetEndpoint() is RouteEndpoint e) _called.Add($"{http.Request.Method} {e.RoutePattern.RawText}");
                await next(http);
            });
            var prefix = (string)_corpus["apiPrefix"]!;
            foreach (var type in code.GetTypes().Where(t => t.IsAbstract && t.IsSealed && t.Name.EndsWith("Routes", StringComparison.Ordinal)
                                                             && !t.Name.EndsWith("ServiceRoutes", StringComparison.Ordinal)))
                type.GetMethods(BindingFlags.Public | BindingFlags.Static)
                    .Single(m => m.Name.StartsWith("Map", StringComparison.Ordinal) && m.Name.EndsWith("Routes", StringComparison.Ordinal))
                    .Invoke(null, [app, prefix]);
            bodies.GetMethod("Map")!.Invoke(null, [app, prefix]);
            await app.StartAsync();
            return new Host
            {
                App = app,
                Connection = connection,
                Code = code,
                Client = new HttpClient { BaseAddress = new Uri(app.Urls.First()) },
            };
        }

        private async Task Seed(Host host)
        {
            using var scope = host.App.Services.CreateScope();
            var db = host.Db(scope);
            await db.Database.EnsureCreatedAsync();
            foreach (var (view, sql) in _corpus["views"]!.AsObject())
                await db.Database.ExecuteSqlRawAsync($"CREATE VIEW {view} AS {(string)sql!}");
            foreach (var (name, rows) in _corpus["seed"]!.AsObject())
            {
                foreach (var row in rows!.AsArray())
                {
                    var type = host.Code.GetType($"{Ns}.{(name == "Asset" ? (string)row!["kind"]! : name)}", true)!;
                    db.Add(row!.Deserialize(type, ModelNames)!);
                }
                await db.SaveChangesAsync();
            }
        }

        private static async Task<JsonNode?> StoredRow(Host host, string @object, long id)
        {
            using var scope = host.App.Services.CreateScope();
            var row = await host.Db(scope).FindAsync(host.Code.GetType($"{Ns}.{@object}", true)!, id);
            return row is null ? null : AsModel(row);
        }

        // ----- one case --------------------------------------------------------------------------

        public async Task Case(JsonObject c)
        {
            switch ((string?)c["kind"] ?? (string)c["name"]!)
            {
                case "http": await Http(c); break;
                case "parse": Parse(c); break;
                case "output-format": OutputFormat(c); break;
                case "render": Render(c); break;
                case "api-pages": ApiPages(c); break;
                case "security-tests": SecurityTests(c); break;
                case "copied-generators": CopiedGenerators(); break;
                case "csharp-names-differ-in-capitals": NamesDifferInCapitals(c); break;
                case "csharp-callable": await Callable(); break;
                default: Assert.Fail($"the runner has no way to run the case {c["name"]}"); break;
            }
        }

        private async Task Http(JsonObject c)
        {
            var drop = (string?)c["settings"]?["api"]?["unknownFields"] == "drop";
            await using var host = await Start(App(drop));
            await Seed(host);
            string? next = null;
            // Every request is sent even after one fails, so each failure is named and every route is reached.
            var wrong = new List<string>();
            foreach (var requestNode in c["requests"]!.AsArray())
            {
                try
                {
                    var request = requestNode!.AsObject();
                    var method = (string)request["method"]!;
                    var path = (string)request["path"]!;
                    if (path.Contains("$next", StringComparison.Ordinal))
                        path = path.Replace("$next", Uri.EscapeDataString(next!), StringComparison.Ordinal);
                    var where = $"{method} {path}";
                    host.Received.Clear();
                    using var message = new HttpRequestMessage(new HttpMethod(method), path);
                    if (request.ContainsKey("body"))
                        message.Content = new StringContent(request["body"]!.ToJsonString(), Encoding.UTF8, "application/json");
                    using var response = await host.Client.SendAsync(message);
                    var text = await response.Content.ReadAsStringAsync();
                    Assert.True((int)response.StatusCode == (int)request["status"]!,
                        $"{where}: status {(int)response.StatusCode}, expected {(int)request["status"]!}: {Short(text)}");

                    if (request["text"] is { } exact) Assert.True((string)exact! == text, $"{where}: text {Short(JsonSerializer.Serialize(text))}");
                    foreach (var part in request["textHas"]?.AsArray() ?? [])
                        Assert.True(text.Contains((string)part!, StringComparison.Ordinal), $"{where}: no {part} in {Short(text)}");

                    var reading = new[] { "reply", "absent", "absentPerRow", "notReply", "ids", "envelope", "keepNext", "paths" };
                    if (reading.Any(request.ContainsKey)) CheckReply(request, JsonNode.Parse(text), where, ref next);

                    if (request["stored"] is JsonObject stored)
                    {
                        var row = await StoredRow(host, (string)stored["object"]!, (long)stored["row"]!["id"]!);
                        Same(stored["row"], row, $"{where}: stored");
                    }
                    if (request["received"] is JsonObject received)
                    {
                        Assert.True(host.Received.TryGetValue((string)received["operation"]!, out var input), $"{where}: no body ran");
                        Same(received["input"], AsModel(input!), $"{where}: received");
                    }
                }
                catch (Exception e) { wrong.Add(e.Message); }
            }
            Assert.True(wrong.Count == 0, string.Join(" | ", wrong.Select(Short)));
        }

        private static void CheckReply(JsonObject request, JsonNode? actual, string where, ref string? next)
        {
            if ((string?)request["anyOrder"] is { } orderKey)
                actual = new JsonArray(actual!.AsArray().OrderBy(r => r![orderKey]!.ToJsonString(), StringComparer.Ordinal)
                    .Select(r => r!.DeepClone()).ToArray());
            var shown = $"{where}: {Short(actual?.ToJsonString() ?? "")}";

            if (request.ContainsKey("reply"))
            {
                var partial = (bool?)request["partial"] == true;
                Assert.True(Matches(request["reply"], actual, partial), $"{where}: reply {Short(actual?.ToJsonString() ?? "")}");
            }
            if (request["absent"] is JsonArray absent)
                foreach (var row in actual is JsonArray many ? many.ToArray() : [actual])
                    foreach (var key in absent)
                        Assert.False(row!.AsObject().ContainsKey((string)key!), $"{key} is in {shown}");
            if (request["absentPerRow"] is JsonArray perRow)
                for (var i = 0; i < perRow.Count; i++)
                    foreach (var key in perRow[i]!.AsArray())
                        Assert.False(actual![i]!.AsObject().ContainsKey((string)key!), $"row {i} has {key}: {shown}");
            foreach (var (key, value) in request["notReply"]?.AsObject() ?? [])
                Assert.False(JsonNode.DeepEquals(value, actual![key]), $"{key} must differ: {shown}");
            if (request["ids"] is JsonArray ids) Ids(ids, actual!.AsArray(), shown);
            if (request["envelope"] is JsonObject envelope)
            {
                Ids(envelope["ids"]!.AsArray(), actual!["rows"]!.AsArray(), shown);
                if (envelope["total"] is { } total) Assert.True(JsonNode.DeepEquals(total, actual["total"]), shown);
            }
            if ((bool?)request["keepNext"] == true)
            {
                next = (string?)actual!["next"];
                Assert.True(next is not null, $"no next in {shown}");
            }
            foreach (var path in request["paths"]?.AsArray() ?? [])
                Assert.True(actual!["issues"]?.AsArray().Any(i => JsonNode.DeepEquals(i!["path"], path)) == true,
                    $"no issue path {path!.ToJsonString()} in {shown}");
        }

        private static void Ids(JsonArray expected, JsonArray rows, string shown)
        {
            var key = (string)expected[0]!;
            var got = new JsonArray(rows.Select(r => r![key]?.DeepClone()).ToArray());
            Assert.True(JsonNode.DeepEquals(expected[1], got), $"{key} {got.ToJsonString()}: {shown}");
        }

        // A null member may be written or left out; "$any" takes any value that is there.
        private static bool Matches(JsonNode? expected, JsonNode? actual, bool partial)
        {
            switch (expected)
            {
                case null: return actual is null;
                case JsonValue v when v.TryGetValue<string>(out var s) && s == "$any": return actual is not null;
                case JsonObject o:
                    return actual is JsonObject a
                        && o.All(m => Matches(m.Value, a[m.Key], false))
                        && (partial || a.All(m => m.Value is null || o.ContainsKey(m.Key)));
                case JsonArray e:
                    return actual is JsonArray got && got.Count == e.Count
                        && e.Select((x, i) => Matches(x, got[i], partial)).All(ok => ok);
                default: return JsonNode.DeepEquals(expected, actual);
            }
        }

        private static void Same(JsonNode? expected, JsonNode? actual, string where) =>
            Assert.True(JsonNode.DeepEquals(expected, actual), $"{where}: {Short(actual?.ToJsonString() ?? "null")}");

        private static string Short(string s) => s.Length > 400 ? s[..400] : s;

        // ----- text doors ------------------------------------------------------------------------

        private void Parse(JsonObject c)
        {
            var name = (string)c["template"]!;
            var code = App();
            var text = (string)c["text"]!;
            // An XML reply has no strict parser: its parser class reads tolerantly only, through the extractor.
            if (code.GetType($"{Ns}.{name}Parser", true)!.GetMethod("Parse", [typeof(string)]) is { } parse)
                Same(c["value"], AsModel(parse.Invoke(null, [text])!), "parser");
            var reply = Model().FindObject("Reply")!;
            var extracted = code.GetType($"{Ns}.{name}Extractor", true)!
                .GetMethod("Extract", [typeof(MetaObject), typeof(string)])!.Invoke(null, [reply, text])!;
            Same(c["value"], AsModel(extracted), "extractor");
        }

        private void OutputFormat(JsonObject c)
        {
            var format = (string)App().GetType($"{Ns}.{(string)c["template"]!}ResponseFormat", true)!
                .GetMethod("RenderFormat", Type.EmptyTypes)!.Invoke(null, [])!;
            foreach (var part in c["has"]!.AsArray())
                Assert.True(format.Contains((string)part!, StringComparison.Ordinal), $"no {part} in {Short(format)}");
            foreach (var part in c["hasNot"]!.AsArray())
                Assert.False(format.Contains((string)part!, StringComparison.Ordinal), $"{part} is in {Short(format)}");
        }

        private void Render(JsonObject c)
        {
            var code = App();
            var payload = c["payload"]!.Deserialize(code.GetType($"{Ns}.Reply", true)!, ModelNames)!;
            var provider = new FilesystemProvider(_templates);
            foreach (var template in c["templates"]!.AsArray())
            {
                var helper = code.GetType($"{Ns}.{(string)template!}RenderHelper", true)!;
                var render = helper.GetMethods().First(m => m.Name == "Render" && m.GetParameters().Length == 2);
                var rendered = (string)render.Invoke(null, [payload, provider])!;
                Assert.True((string)c["text"]! == rendered, $"{template}: {JsonSerializer.Serialize(rendered)}");

                // The generated payload object handed to the renderer itself, with no helper.
                var direct = Renderer.Render(new RenderRequest
                {
                    Ref = "doors/describe", Payload = payload, Provider = provider, Format = "text",
                });
                Assert.True((string)c["text"]! == direct, $"{template} without its helper: {JsonSerializer.Serialize(direct)}");
            }
        }

        // ----- pages, generated tests, copies ----------------------------------------------------

        private static void ApiPages(JsonObject c)
        {
            var page = Generate(Model(), [GeneratorRegistry.Entries["api-docs"].Factory(new GeneratorBuildContext())])
                .Single(f => f.Path.EndsWith($"/{(string)c["object"]!}.md", StringComparison.Ordinal)).Content;
            foreach (var pair in c["names"]!.AsArray())
            {
                var (model, json) = ((string)pair![0]!, (string)pair[1]!);
                Assert.True(page.Split('\n').Any(line => HasWord(line, model) && HasWord(line, json)),
                    $"no line of the page shows both {model} and {json}");
            }
        }

        private static bool HasWord(string line, string word) =>
            Regex.IsMatch(line, $@"(?<![\w.\-]){Regex.Escape(word)}(?![\w\-])");

        private static void SecurityTests(JsonObject c)
        {
            var root = Model();
            var item = root.FindObject((string)c["object"]!)!;
            var plan = SecurityTestsWalk.PlanOf(root);
            var create = plan.Routes.Single(r => r.Method == "POST" && r.Path == $"/{item.Name.ToLowerInvariant()}s");
            var keys = JsonNode.Parse(create.SampleBodyJson!)!.AsObject().Select(m => m.Key).Order(StringComparer.Ordinal).ToList();
            Assert.Equal(c["createBodyKeys"]!.AsArray().Select(k => (string)k!).Order(StringComparer.Ordinal).ToList(), keys);
        }

        // Generators whose output is a test file of the adopter's test project, which this
        // compilation does not reference.
        private static readonly string[] TestFileGenerators = ["security-tests", "requirement-tests"];

        private void CopiedGenerators()
        {
            var entries = EjectableGenerators.Entries();
            var project = Directory.CreateTempSubdirectory("json-name-eject-").FullName;
            // The runtime helpers eject hands over, which the code of the copies uses.
            List<string> helpers;
            Assembly owned;
            try
            {
                var outcome = MetaObjects.Cli.EjectCommand.Run(entries.Select(e => e.Name).ToList(), project, force: false);
                Assert.True(outcome.ExitCode == 0, string.Join("\n", outcome.Err));
                helpers = Directory.GetFiles(project, "*.cs", SearchOption.AllDirectories)
                    .Where(p => p.Replace('\\', '/').Contains("/runtime/", StringComparison.OrdinalIgnoreCase))
                    .Select(File.ReadAllText).ToList();
                // The adopter's project has implicit usings on.
                helpers.Add("global using System; global using System.Collections.Generic; global using System.Linq; "
                    + "global using System.IO; global using System.Net.Http; global using System.Threading; "
                    + "global using System.Threading.Tasks;");
                var usings = "global using System; global using System.Collections.Generic; global using System.IO; "
                    + "global using System.Linq; global using System.Net.Http; global using System.Threading; "
                    + "global using System.Threading.Tasks;";
                var references = DbContextCompileTests.BuildReferences();
                references.Add(SharedReferences.FromFile(typeof(IGenerator).Assembly.Location));
                references.Add(SharedReferences.FromFile(typeof(MetaObject).Assembly.Location));
                references.Add(SharedReferences.FromFile(typeof(FilesystemProvider).Assembly.Location));
                var trees = Directory.GetFiles(Path.Combine(project, "codegen", "generators"), "*.cs")
                    .Order(StringComparer.Ordinal).Select(File.ReadAllText).Append(usings)
                    .Select(s => CSharpSyntaxTree.ParseText(s, new CSharpParseOptions(LanguageVersion.CSharp12)));
                var compilation = CSharpCompilation.Create("owned_doors_" + Guid.NewGuid().ToString("N"), trees, references,
                    new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary));
                using var stream = new MemoryStream();
                var emit = compilation.Emit(stream);
                Assert.True(emit.Success, "the copies do not compile:\n"
                    + string.Join('\n', emit.Diagnostics.Where(d => d.Severity == DiagnosticSeverity.Error).Take(8)));
                owned = Assembly.Load(stream.ToArray());
            }
            finally
            {
                Directory.Delete(project, recursive: true);
            }

            var copies = entries.Select(entry =>
            {
                var packaged = entry.Factory(new GeneratorBuildContext(_templates)).GetType();
                var type = owned.GetType($"{EjectableGenerators.OwnedNamespace}.{packaged.Name}", true)!;
                var constructor = type.GetConstructors().OrderBy(k => k.GetParameters().Length).First();
                var arguments = constructor.GetParameters()
                    .Select(p => p.ParameterType == typeof(string) ? _templates : p.HasDefaultValue ? p.DefaultValue : null)
                    .ToArray();
                var copy = (IGenerator)constructor.Invoke(arguments);
                // The settings the shared-model publisher cannot run without.
                type.GetProperty("ModelName")?.SetValue(copy, "doors");
                type.GetProperty("Version")?.SetValue(copy, "1.0.0");
                foreach (var (option, value) in new[] { ("Include", "acme::doors::**"), ("Files", "meta.json") })
                    if (type.GetProperty(option) is { } list && list.PropertyType.IsAssignableFrom(typeof(string[])))
                        list.SetValue(copy, new[] { value });
                return (entry.Name, Generator: copy);
            }).ToList();
            var root = Model();
            var config = new GenConfig { OutDir = "/unused", OutputLayout = OutputLayout.Package, Namespace = Ns, InputRoot = DoorsDir };
            var ctx = new GenContext
            {
                Entities = root.Objects().ToList(), Root = root, Config = config,
                Generators = copies.Select(k => k.Generator).ToList(),
            };
            var sources = copies
                .SelectMany(k => k.Generator.Generate(ctx).Select(f => (k.Name, File: f)).ToList())
                .Where(f => !TestFileGenerators.Contains(f.Name) && f.File.Path.EndsWith(".cs", StringComparison.Ordinal))
                .Select(f => f.File.Content).ToList();
            Compile(sources.Concat(helpers));
        }

        // ----- C# only ---------------------------------------------------------------------------

        private static void NamesDifferInCapitals(JsonObject c)
        {
            var fields = new JsonArray(c["fields"]!.AsArray().Select(f =>
                (JsonNode)new JsonObject { ["field.string"] = f!.DeepClone() }).ToArray());
            var model = new JsonObject
            {
                ["metadata.root"] = new JsonObject
                {
                    ["package"] = "acme::caps",
                    ["children"] = new JsonArray(new JsonObject
                    {
                        ["object.value"] = new JsonObject { ["name"] = "Caps", ["children"] = fields },
                    }),
                },
            };
            var root = Load(model.ToJsonString());
            var error = Assert.ThrowsAny<Exception>(() => Generate(root, [new EntityGenerator()]));
            foreach (var name in c["error"]!.AsArray())
                Assert.Contains((string)name!, error.Message);
        }

        // Two arguments of one type whose JSON names are each other's model names.
        private const string CallableModel = """
            { "metadata.root": { "package": "acme::call", "children": [
              { "object.value": { "name": "Args", "children": [
                { "field.string": { "name": "second", "@jsonName": "first", "@required": true } },
                { "field.string": { "name": "first", "@jsonName": "second", "@required": true } }
              ]}},
              { "object.projection": { "name": "Answer", "children": [
                { "source.rdb": { "@kind": "storedProc", "@proc": "fn_answer", "@parameterRef": "Args" } },
                { "field.long": { "name": "total" } }
              ]}}
            ]}}
            """;

        private sealed class Sent(IReadOnlyList<object?> values) : Exception
        {
            public IReadOnlyList<object?> Values { get; } = values;
        }

        // Stops the command before it reaches a database and keeps its argument values in order.
        private sealed class Capture : DbCommandInterceptor
        {
            private static Sent Of(DbCommand command) => new(command.Parameters.Cast<DbParameter>().Select(p => p.Value).ToList());

            public override InterceptionResult<DbDataReader> ReaderExecuting(
                DbCommand command, CommandEventData eventData, InterceptionResult<DbDataReader> result) => throw Of(command);

            public override ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(
                DbCommand command, CommandEventData eventData, InterceptionResult<DbDataReader> result,
                CancellationToken cancellationToken = default) => throw Of(command);
        }

        private static async Task Callable()
        {
            var files = Generate(Load(CallableModel), [new EntityGenerator(), new DbContextGenerator(), new CallableGenerator()]);
            var code = Compile(files.Select(f => f.Content));
            var contextType = code.GetType($"{Ns}.AppDbContext", true)!;
            var optionsBuilder = (DbContextOptionsBuilder)Activator.CreateInstance(typeof(DbContextOptionsBuilder<>).MakeGenericType(contextType))!;
            optionsBuilder.UseSqlite("DataSource=:memory:").AddInterceptors(new Capture());
            await using var db = (DbContext)Activator.CreateInstance(contextType, optionsBuilder.Options)!;
            var argsType = code.GetType($"{Ns}.Args", true)!;
            var args = Activator.CreateInstance(argsType)!;
            argsType.GetProperty("Second")!.SetValue(args, "declared-first");
            argsType.GetProperty("First")!.SetValue(args, "declared-second");
            var call = code.GetTypes().SelectMany(t => t.GetMethods(BindingFlags.Public | BindingFlags.Static))
                .Single(m => m.DeclaringType!.Name.Contains("Answer", StringComparison.Ordinal)
                             && m.GetParameters().Any(p => p.ParameterType == argsType));
            var sent = await Assert.ThrowsAsync<Sent>(async () =>
            {
                var given = call.GetParameters().Select(p =>
                    p.ParameterType == argsType ? args : p.ParameterType.IsInstanceOfType(db) ? db
                    : p.HasDefaultValue ? p.DefaultValue : null).ToArray();
                var returned = call.Invoke(null, given)!;
                if (returned is Task task) await task;
                else await ((IQueryable<object>)returned).ToListAsync();
            });
            Assert.Equal(["declared-first", "declared-second"], sent.Values.Cast<string>().ToList());
        }

        // ----- route coverage --------------------------------------------------------------------

        /// <summary>The routes no case called. A route that only answers 405 has no door.</summary>
        public async Task<List<string>> UncalledRoutes()
        {
            await using var host = await Start(App());
            var routes = ((IEndpointRouteBuilder)host.App).DataSources.SelectMany(s => s.Endpoints).OfType<RouteEndpoint>()
                .SelectMany(e => e.Metadata.GetMetadata<HttpMethodMetadata>()!.HttpMethods
                    .Select(m => (Method: m, Pattern: e.RoutePattern.RawText!)))
                .ToList();
            var uncalled = new List<string>();
            var called = _called.ToHashSet(StringComparer.Ordinal);
            foreach (var (method, pattern) in routes.Where(r => !called.Contains($"{r.Method} {r.Pattern}")))
            {
                using var message = new HttpRequestMessage(new HttpMethod(method), Regex.Replace(pattern, @"\{[^}]*\}", "1"));
                using var response = await host.Client.SendAsync(message);
                if (response.StatusCode != HttpStatusCode.MethodNotAllowed) uncalled.Add($"route not called: {method} {pattern}");
            }
            return uncalled;
        }
    }
}

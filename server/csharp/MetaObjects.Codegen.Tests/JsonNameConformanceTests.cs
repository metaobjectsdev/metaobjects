// JsonNameConformanceTests — C# lane of fixtures/json-name-conformance (ADR-0079):
// 1. Baseline corpus (fixtures/json-name-conformance/model/meta.json-name.json) + collision test.
// 2. Full-surface corpus (fixtures/json-name-conformance/full-surface/) exercising all 17 C#
//    surfaces: ContractTypes, Routes (EF Core + ASP.NET Core HTTP: POST required keys, create
//    view-group nested VO validation, view validator error paths, swapped sort rules without CLR
//    fallback, PATCH partial merge without model-name fallback, credential stripping with renamed
//    secret + non-secret field), ReportExport (CSV headers + @provided VO cells), ServiceRoutes
//    (keyed op borrowing renamed PK + credential stripping), OutputParser (RequiredFields),
//    ExtractObject (JSON vs XML swapped fields without fallback), RenderHelper (templates keep
//    model names), SecurityTestsWalk, ValidationIssues (@provided VO WireName + AddJson),
//    EfCoreFilterDispatch (no double-mapping of swapped sort fields), and Fr010FieldMapping.

using System.Collections;
using System.ComponentModel.DataAnnotations;
using System.Net;
using System.Reflection;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization;
using MetaObjects.AspNetCore;
using MetaObjects.Codegen.Generators;
using MetaObjects.Codegen.Runtime;
using MetaObjects.Config;
using MetaObjects.Loader;
using MetaObjects.Meta;
using MetaObjects.Render;
using MetaObjects.Render.Extract;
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

public class JsonNameConformanceTests
{
    private static readonly string Corpus = Path.Combine(CorpusPaths.RepoRoot(), "fixtures", "json-name-conformance");
    private static readonly string FullSurface = Path.Combine(Corpus, "full-surface");

    private static readonly JsonSerializerOptions WireJsonOptions = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        Converters = { new JsonStringEnumConverter() },
    };

    private static MetaRoot LoadModel(string json, string id = "model.json")
    {
        var loaded = new MetaDataLoader().Load([new InMemoryStringSource(json, id: id)]);
        Assert.Empty(loaded.Errors.Select(e => $"{e.Code}: {e.Message}"));
        return loaded.Root;
    }

    private static MetaRoot LoadFullSurfaceModel()
    {
        var modelPath = Path.Combine(FullSurface, "model", "meta.json-name-full.json");
        return LoadModel(File.ReadAllText(modelPath), "meta.json-name-full.json");
    }

    private static JsonObject LoadFullSurfaceCases() =>
        JsonNode.Parse(File.ReadAllText(Path.Combine(FullSurface, "cases.json")))!.AsObject();

    private static Assembly CompileAndLoad(IEnumerable<string> sources, IEnumerable<MetadataReference>? refs = null)
    {
        var compilation = CSharpCompilation.Create(
            "json_name_" + Guid.NewGuid().ToString("N"),
            sources.Select(s => CSharpSyntaxTree.ParseText(s, new CSharpParseOptions(LanguageVersion.CSharp12))),
            refs ?? DbContextCompileTests.BuildReferences(),
            new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary, nullableContextOptions: NullableContextOptions.Enable));

        var errors = compilation.GetDiagnostics()
            .Where(d => d.Severity == DiagnosticSeverity.Error)
            .Select(d => d.ToString())
            .ToList();
        Assert.True(errors.Count == 0, "Roslyn compile failed:\n" + string.Join('\n', errors));

        using var stream = new MemoryStream();
        var emit = compilation.Emit(stream);
        Assert.True(emit.Success, string.Join('\n', emit.Diagnostics));
        return Assembly.Load(stream.ToArray());
    }

    [Fact]
    public void Loads_generates_compiles_and_round_trips_json_names()
    {
        var modelPath = Path.Combine(Corpus, "model", "meta.json-name.json");
        var loaded = new MetaDataLoader().Load([new InMemoryStringSource(File.ReadAllText(modelPath), id: "meta.json-name.json")]);
        Assert.Empty(loaded.Errors.Select(e => $"{e.Code}: {e.Message}"));

        var config = new GenConfig { OutDir = "/unused", OutputLayout = OutputLayout.Package, Namespace = "Acme.JsonName" };
        var ctx = new GenContext
        {
            Entities = loaded.Root.Objects().Where(o => !o.IsReport()).ToList(),
            Root = loaded.Root,
            Config = config,
        };

        var files = new List<EmittedFile>();
        files.AddRange(new NamesGenerator().Generate(ctx));
        files.AddRange(new EntityGenerator().Generate(ctx));
        files.AddRange(new DbContextGenerator().Generate(ctx));
        files.AddRange(new FilterAllowlistGenerator().Generate(ctx));

        var assembly = CompileAndLoad(files.Select(f => f.Content));

        var payload = JsonNode.Parse(File.ReadAllText(Path.Combine(Corpus, "payload.json")))!.AsObject();
        var envJson = payload["ApiEnvelope"]!.AsObject();
        var recJson = payload["ApiRecord"]!.AsObject();
        var expectedCols = payload["expectedColumns"]!.AsObject();

        // Read and write JSON on ApiEnvelope.
        var envType = assembly.GetType("Acme.JsonName.ApiEnvelope", throwOnError: true)!;
        var envObj = JsonSerializer.Deserialize(envJson.ToJsonString(), envType, WireJsonOptions)!;
        var envRoundTrip = JsonNode.Parse(JsonSerializer.Serialize(envObj, envType, WireJsonOptions))!.AsObject();
        Assert.True(JsonNode.DeepEquals(envJson, envRoundTrip),
            $"ApiEnvelope JSON round-trip mismatch:\nexpected: {envJson.ToJsonString()}\nactual:   {envRoundTrip.ToJsonString()}");

        // Read and write JSON on ApiRecord (including inherited created_at).
        var recType = assembly.GetType("Acme.JsonName.ApiRecord", throwOnError: true)!;
        var recObj = JsonSerializer.Deserialize(recJson.ToJsonString(), recType, WireJsonOptions)!;
        var recRoundTrip = JsonNode.Parse(JsonSerializer.Serialize(recObj, recType, WireJsonOptions))!.AsObject();
        Assert.True(JsonNode.DeepEquals(recJson, recRoundTrip),
            $"ApiRecord JSON round-trip mismatch:\nexpected: {recJson.ToJsonString()}\nactual:   {recRoundTrip.ToJsonString()}");

        // Database columns stay derived from model field names (or @column), never @jsonName.
        var recNamesType = assembly.GetType("Acme.JsonName.ApiRecordNames", throwOnError: true)!;
        var colsByField = (IReadOnlyDictionary<string, string>)recNamesType.GetField("ColumnsByField")!.GetValue(null)!;
        foreach (var kv in expectedCols)
        {
            Assert.Equal(kv.Value!.GetValue<string>(), colsByField[kv.Key]);
        }

        // Filter and sort allowlists use @jsonName.
        var filterType = assembly.GetType("Acme.JsonName.ApiRecordFilterAllowlist", throwOnError: true)!;
        var opsByField = (IDictionary)filterType.GetField("OpsByField")!.GetValue(null)!;
        foreach (var f in payload["expectedFilterFields"]!.AsArray())
        {
            Assert.True(opsByField.Contains(f!.GetValue<string>()), $"missing filter field {f}");
        }
        var sortFields = (IDictionary)filterType.GetField("Sort")!.GetValue(null)!;
        foreach (var s in payload["expectedSortFields"]!.AsArray())
        {
            Assert.True(sortFields.Contains(s!.GetValue<string>()), $"missing sort field {s}");
        }
        Proof.Case("json-name-conformance/payload");
    }

    [Fact]
    public void Rejects_duplicate_json_names_at_load_naming_both_fields()
    {
        var collisionPath = Path.Combine(Corpus, "collisions", "duplicate-json-name.json");
        var loaded = new MetaDataLoader().Load([new InMemoryStringSource(File.ReadAllText(collisionPath), id: "duplicate-json-name.json")]);
        var err = Assert.Single(loaded.Errors, e => e.Code == ErrorCode.ERR_JSON_NAME_COLLISION);
        Assert.Contains("code", err.Message);
        Assert.Contains("statusCode", err.Message);
    }

    // -------------------------------------------------------------------------
    // #3 ContractTypesGenerator (Create / Update with @jsonName)
    // -------------------------------------------------------------------------

    [Fact]
    public void FullSurface_ContractTypes_uses_json_names_on_create_and_update()
    {
        var root = LoadFullSurfaceModel();
        var cases = LoadFullSurfaceCases();
        var ns = "Acme.FullContracts";
        var ctx = new GenContext
        {
            Entities = root.Objects().ToList(),
            Root = root,
            Config = new GenConfig { OutDir = "/unused", OutputLayout = OutputLayout.Package, Namespace = ns },
        };

        var files = new IGenerator[] { new EntityGenerator(), new ContractTypesGenerator() }
            .SelectMany(g => g.Generate(ctx)).ToList();
        var asm = CompileAndLoad(files.Select(f => f.Content));

        var createType = asm.GetType($"{ns}.RecordCreate", throwOnError: true)!;
        var createJson = cases["record"]!["createValid"]!.ToJsonString();
        var created = JsonSerializer.Deserialize(createJson, createType, WireJsonOptions)!;
        Assert.Equal("application/json", createType.GetProperty("ContentType")!.GetValue(created));
        Assert.Equal("WebhookEvent", createType.GetProperty("AtType")!.GetValue(created));
        Assert.Equal("v1", createType.GetProperty("DollarTag")!.GetValue(created));
        Assert.Equal(42, createType.GetProperty("Code")!.GetValue(created));
        Assert.Equal("active-label", createType.GetProperty("StatusLabel")!.GetValue(created));

        var updateType = asm.GetType($"{ns}.RecordUpdate", throwOnError: true)!;
        var fieldsSet = (IReadOnlySet<string>)updateType.GetField("Fields")!.GetValue(null)!;
        Assert.Contains("content-type", fieldsSet);
        Assert.Contains("@type", fieldsSet);
        Assert.Contains("$tag", fieldsSet);
        Assert.DoesNotContain("contentType", fieldsSet);

        var fromMethod = updateType.GetMethod("From")!;
        var patchNullDoc = JsonDocument.Parse(cases["record"]!["patchNullRequired"]!.ToJsonString());
        var patchNull = fromMethod.Invoke(null, [patchNullDoc.RootElement, WireJsonOptions])!;
        var hasMethod = updateType.GetMethod("Has")!;
        Assert.True((bool)hasMethod.Invoke(patchNull, ["content-type"])!);
        Assert.False((bool)hasMethod.Invoke(patchNull, ["contentType"])!);

        var results = new List<ValidationResult>();
        var valid = Validator.TryValidateObject(patchNull, new ValidationContext(patchNull), results, validateAllProperties: true);
        Assert.False(valid);
        Assert.Contains(results, r => r.ErrorMessage!.Contains("content-type", StringComparison.Ordinal));
    }

    // -------------------------------------------------------------------------
    // #1 & #2 ReportExportGenerator (CSV headers + @provided VO array/map cells)
    // -------------------------------------------------------------------------

    [Fact]
    public void FullSurface_ReportExport_uses_json_names_for_csv_headers_and_provided_vo_cells()
    {
        var root = LoadFullSurfaceModel();
        var cases = LoadFullSurfaceCases();
        var ns = "Acme.FullExport";
        var ctx = new GenContext
        {
            Entities = root.Objects().ToList(),
            Root = root,
            Config = new GenConfig { OutDir = "/unused", OutputLayout = OutputLayout.Package, Namespace = ns },
        };

        var files = new IGenerator[] { new EntityGenerator(), new ReportExportGenerator() }
            .SelectMany(g => g.Generate(ctx)).ToList();
        var asm = CompileAndLoad(files.Select(f => f.Content));

        var exportType = asm.GetType($"{ns}.RecordExport", throwOnError: true)!;
        var columns = (IReadOnlyList<string>)exportType.GetField("Columns")!.GetValue(null)!;
        foreach (var h in cases["record"]!["csv"]!["expectedHeaders"]!.AsArray())
            Assert.Contains(h!.GetValue<string>(), columns);
        foreach (var forbidden in cases["record"]!["csv"]!["forbiddenHeaders"]!.AsArray())
            Assert.DoesNotContain(forbidden!.GetValue<string>(), columns);

        // #2: @provided VO inside array/map CSV cells must use @jsonName keys via ProvidedJsonNames.Apply.
        const string providedModel = """
        { "metadata.root": { "package": "acme::provexp", "children": [
          { "object.value": { "name": "ExtMeta", "@provided": true, "children": [
            { "field.string": { "name": "mimeType", "@jsonName": "mime-type", "@required": true } }
          ]}},
          { "object.entity": { "name": "Doc", "children": [
            { "source.rdb": { "@table": "docs" } },
            { "field.long": { "name": "id", "@jsonName": "doc_id" } },
            { "field.object": { "name": "items", "@objectRef": "ExtMeta", "@storage": "jsonb", "isArray": true, "@jsonName": "line_items" } },
            { "field.map": { "name": "labels", "@objectRef": "ExtMeta", "@jsonName": "meta_labels" } },
            { "identity.primary": { "@fields": ["id"] } }
          ]}}
        ]}}
        """;
        const string providedVoCode = """
        namespace Acme.ProvExp;
        public sealed class ExtMeta
        {
            public string MimeType { get; set; } = "";
        }
        """;
        var pRoot = LoadModel(providedModel, "provexp.json");
        var pCtx = new GenContext
        {
            Entities = pRoot.Objects().ToList(),
            Root = pRoot,
            Config = new GenConfig
            {
                OutDir = "/unused",
                OutputLayout = OutputLayout.Package,
                Namespace = "Acme.ProvExp",
                PackageNamespaces = new Dictionary<string, string> { ["acme::provexp"] = "Acme.ProvExp" },
            },
        };
        var pFiles = new IGenerator[] { new EntityGenerator(), new ReportExportGenerator() }
            .SelectMany(g => g.Generate(pCtx)).Select(f => f.Content).Append(providedVoCode).ToList();
        var pAsm = CompileAndLoad(pFiles);

        var docType = pAsm.GetType("Acme.ProvExp.Doc", throwOnError: true)!;
        var extMetaType = pAsm.GetType("Acme.ProvExp.ExtMeta", throwOnError: true)!;
        var meta = Activator.CreateInstance(extMetaType)!;
        extMetaType.GetProperty("MimeType")!.SetValue(meta, "text/csv");

        var listType = typeof(List<>).MakeGenericType(extMetaType);
        var list = (IList)Activator.CreateInstance(listType)!;
        list.Add(meta);

        var dictType = typeof(Dictionary<,>).MakeGenericType(typeof(string), extMetaType);
        var dict = (IDictionary)Activator.CreateInstance(dictType)!;
        dict["k1"] = meta;

        var doc = Activator.CreateInstance(docType)!;
        docType.GetProperty("Id")!.SetValue(doc, 7L);
        docType.GetProperty("Items")!.SetValue(doc, list);
        docType.GetProperty("Labels")!.SetValue(doc, dict);

        var docExport = pAsm.GetType("Acme.ProvExp.DocExport", throwOnError: true)!;
        var rowsArr = Array.CreateInstance(docType, 1);
        rowsArr.SetValue(doc, 0);
        using var sw = new StringWriter();
        docExport.GetMethod("WriteCsv")!.Invoke(null, [sw, rowsArr]);
        var csv = sw.ToString();
        Assert.Contains("doc_id,line_items,meta_labels", csv);
        Assert.Contains("mime-type", csv);
        Assert.DoesNotContain("MimeType", csv);
    }

    // -------------------------------------------------------------------------
    // #4, #5, #6, #7, #8, #16 RoutesGenerator (live ASP.NET Core + EF Core SQLite)
    // -------------------------------------------------------------------------

    private static async Task RunRoutesAppAsync(
        MetaRoot root,
        string ns,
        Func<HttpClient, Task> body,
        UnknownFieldsMode? unknownFields = null)
    {
        if (unknownFields is { } mode)
            root.Api = root.Api with { UnknownFields = mode };

        var config = new GenConfig { OutDir = "/unused", OutputLayout = OutputLayout.Package, Namespace = ns };
        var ctx = new GenContext
        {
            Entities = root.Objects().ToList(),
            Root = root,
            Config = config,
        };
        var exportGen = new ReportExportGenerator();
        var gens = new IGenerator[]
        {
            new NamesGenerator(),
            new EntityGenerator(),
            new DbContextGenerator(),
            new FilterAllowlistGenerator(),
            exportGen,
            new RoutesGenerator(),
        };
        ctx = new GenContext
        {
            Entities = root.Objects().ToList(),
            Root = root,
            Config = config,
            Generators = gens,
        };
        var files = gens.SelectMany(g => g.Generate(ctx)).ToList();
        var asm = CompileAndLoad(files.Select(f => f.Content), GuardedRoutesCompileTests.AspNetReferences());

        using var conn = new SqliteConnection("DataSource=:memory:");
        await conn.OpenAsync();

        var dbContextType = asm.GetType($"{ns}.AppDbContext", throwOnError: true)!;
        var builder = WebApplication.CreateBuilder();
        builder.Logging.ClearProviders();
        builder.WebHost.UseUrls("http://127.0.0.1:0");
        builder.Services.ConfigureHttpJsonOptions(o =>
        {
            o.SerializerOptions.PropertyNamingPolicy = JsonNamingPolicy.CamelCase;
            o.SerializerOptions.Converters.Add(new JsonStringEnumConverter());
        });

        var addDbContext = typeof(EntityFrameworkServiceCollectionExtensions)
            .GetMethods()
            .First(m => m.Name == "AddDbContext" && m.IsGenericMethod && m.GetGenericArguments().Length == 1
                        && m.GetParameters().Length == 4
                        && m.GetParameters()[1].ParameterType == typeof(Action<DbContextOptionsBuilder>))
            .MakeGenericMethod(dbContextType);
        Action<DbContextOptionsBuilder> configureDb = opts => opts.UseSqlite(conn);
        addDbContext.Invoke(null, [builder.Services, configureDb, ServiceLifetime.Scoped, ServiceLifetime.Scoped]);

        await using var app = builder.Build();
        using (var scope = app.Services.CreateScope())
        {
            var db = (DbContext)scope.ServiceProvider.GetRequiredService(dbContextType);
            await db.Database.EnsureCreatedAsync();
        }

        foreach (var routesType in asm.GetTypes().Where(t => t.Name.EndsWith("Routes", StringComparison.Ordinal) && t.IsAbstract && t.IsSealed))
        {
            var map = routesType.GetMethods(BindingFlags.Public | BindingFlags.Static)
                .FirstOrDefault(m => m.Name.StartsWith("Map", StringComparison.Ordinal) && m.Name.EndsWith("Routes", StringComparison.Ordinal));
            map?.Invoke(null, [app, "/api"]);
        }

        await app.StartAsync();
        try
        {
            var address = app.Urls.First();
            using var client = new HttpClient { BaseAddress = new Uri(address) };
            await body(client);
        }
        finally
        {
            await app.StopAsync();
        }
    }

    [Fact]
    public async Task FullSurface_Routes_handles_create_read_patch_sort_filter_view_groups_and_credentials()
    {
        var root = LoadFullSurfaceModel();
        var cases = LoadFullSurfaceCases();
        var recCases = cases["record"]!;

        await RunRoutesAppAsync(root, "Acme.FullRoutes", async client =>
        {
            // #4: Missing required fields report @jsonName paths, not model names.
            var missingResp = await client.PostAsync("/api/records",
                new StringContent("{}", Encoding.UTF8, "application/json"));
            Assert.Equal(HttpStatusCode.BadRequest, missingResp.StatusCode);
            var missingJson = JsonNode.Parse(await missingResp.Content.ReadAsStringAsync())!;
            var missingPaths = missingJson["issues"]!.AsArray()
                .Select(i => i!["path"]![0]!.GetValue<string>()).ToList();
            Assert.Contains("content-type", missingPaths);
            Assert.Contains("@type", missingPaths);
            Assert.DoesNotContain("contentType", missingPaths);

            // #4 + #16: Valid POST with @jsonName keys succeeds; response omits @secret secret_key
            // while RETAINING non-secret "class" (publicClass @jsonName:"class")!
            var createResp = await client.PostAsync("/api/records",
                new StringContent(recCases["createValid"]!.ToJsonString(), Encoding.UTF8, "application/json"));
            var createBody = await createResp.Content.ReadAsStringAsync();
            Assert.True(createResp.StatusCode == HttpStatusCode.Created, $"POST failed ({createResp.StatusCode}): {createBody}");
            var created = JsonNode.Parse(createBody)!.AsObject();
            var id = created["record_id"]!.GetValue<long>();
            foreach (var k in recCases["expectedReadKeys"]!.AsArray())
                Assert.True(created.ContainsKey(k!.GetValue<string>()), $"missing read key '{k}' in {createBody}");
            foreach (var k in recCases["forbiddenReadKeys"]!.AsArray())
                Assert.False(created.ContainsKey(k!.GetValue<string>()), $"forbidden key '{k}' in {createBody}");
            Assert.Equal("public-tier", created["class"]!.GetValue<string>());
            Assert.Equal(200, created["status-code"]!.GetValue<int>());

            // Second row so swapped sort order is observable:
            // Row 1: legacy_code=42, code="active-label"
            // Row 2: legacy_code=1,  code="zzz-label"
            var row2 = JsonNode.Parse(recCases["createValid"]!.ToJsonString())!.AsObject();
            row2["legacy_code"] = 1;
            row2["code"] = "zzz-label";
            row2["content-type"] = "text/plain";
            var create2 = await client.PostAsync("/api/records",
                new StringContent(row2.ToJsonString(), Encoding.UTF8, "application/json"));
            Assert.Equal(HttpStatusCode.Created, create2.StatusCode);

            // #7: Swapped sort ?sort=code:asc sorts by statusLabel ("active-label" < "zzz-label"), NOT code (1 < 42)!
            var sortResp = await client.GetAsync("/api/records?sort=code:asc");
            var sortBody = await sortResp.Content.ReadAsStringAsync();
            Assert.True(sortResp.IsSuccessStatusCode, sortBody);
            var sorted = JsonNode.Parse(sortBody)!.AsArray();
            Assert.Equal(2, sorted.Count);
            Assert.Equal("active-label", sorted[0]!["code"]!.GetValue<string>());
            Assert.Equal("zzz-label", sorted[1]!["code"]!.GetValue<string>());

            // #7: Model name in ?sort=contentType:asc is REJECTED with 400 invalid_sort and allowed has ONLY JSON names!
            var badSort = await client.GetAsync("/api/records?sort=contentType:asc");
            var badSortBody = await badSort.Content.ReadAsStringAsync();
            Assert.Equal(HttpStatusCode.BadRequest, badSort.StatusCode);
            var badSortJson = JsonNode.Parse(badSortBody)!;
            Assert.Equal("invalid_sort", badSortJson["error"]!.GetValue<string>());
            var allowed = badSortJson["allowed"]!.AsArray().Select(x => x!.GetValue<string>()).ToList();
            Assert.Contains("content-type", allowed);
            Assert.DoesNotContain("ContentType", allowed);
            Assert.DoesNotContain("contentType", allowed);

            // Filter by swapped string field ?filter[code][eq]=active-label
            var filterResp = await client.GetAsync("/api/records?filter[code][eq]=active-label");
            var filterBody = await filterResp.Content.ReadAsStringAsync();
            Assert.True(filterResp.IsSuccessStatusCode, filterBody);
            var filtered = JsonNode.Parse(filterBody)!.AsArray();
            Assert.Single(filtered);
            Assert.Equal("active-label", filtered[0]!["code"]!.GetValue<string>());

            // CSV export headers use JSON names
            var csvResp = await client.GetAsync("/api/records?format=csv");
            var csvBody = await csvResp.Content.ReadAsStringAsync();
            Assert.True(csvResp.IsSuccessStatusCode, csvBody);
            var headerLine = csvBody.Split("\r\n")[0];
            Assert.Contains("content-type", headerLine);
            Assert.Contains("record_id", headerLine);
            Assert.DoesNotContain("contentType", headerLine);
            Assert.DoesNotContain("secret_key", headerLine);

            // #5 & #6: GroupedRecord explicit `create` view-group validates nested VO with @jsonName AND view validator error paths!
            var badGroupNested = """
            {
              "display_name": "valid-name",
              "api_envelope": {
                "mime-type": "this-mime-type-is-definitely-too-long",
                "@type": "Inner"
              }
            }
            """;
            var groupNestedResp = await client.PostAsync("/api/grouped_records",
                new StringContent(badGroupNested, Encoding.UTF8, "application/json"));
            var groupNestedBody = await groupNestedResp.Content.ReadAsStringAsync();
            Assert.True(groupNestedResp.StatusCode == HttpStatusCode.BadRequest,
                $"Expected 400 for invalid nested VO in create view-group, got {groupNestedResp.StatusCode}: {groupNestedBody}");
            var groupNestedIssues = JsonNode.Parse(groupNestedBody)!["issues"]!.AsArray();
            Assert.Contains(groupNestedIssues, i =>
                i!["path"]!.AsArray().Select(p => p!.ToString()).SequenceEqual(["api_envelope", "mime-type"]));

            var badGroupView = """{ "display_name": "ab" }""";
            var groupViewResp = await client.PostAsync("/api/grouped_records",
                new StringContent(badGroupView, Encoding.UTF8, "application/json"));
            var groupViewBody = await groupViewResp.Content.ReadAsStringAsync();
            Assert.Equal(HttpStatusCode.BadRequest, groupViewResp.StatusCode);
            var groupViewIssues = JsonNode.Parse(groupViewBody)!["issues"]!.AsArray();
            Assert.Contains(groupViewIssues, i =>
                i!["path"]!.AsArray().Select(p => p!.ToString()).SequenceEqual(["display_name"])
                && i["message"]!.GetValue<string>().Contains("display_name", StringComparison.Ordinal));

            // Create valid GroupedRecord, then PATCH tripping update view validator
            var goodGroupResp = await client.PostAsync("/api/grouped_records",
                new StringContent("""{ "display_name": "valid-name" }""", Encoding.UTF8, "application/json"));
            Assert.Equal(HttpStatusCode.Created, goodGroupResp.StatusCode);
            var gid = JsonNode.Parse(await goodGroupResp.Content.ReadAsStringAsync())!["record_id"]!.GetValue<long>();
            var patchGroupResp = await client.PatchAsync($"/api/grouped_records/{gid}",
                new StringContent("""{ "display_name": "x" }""", Encoding.UTF8, "application/json"));
            var patchGroupBody = await patchGroupResp.Content.ReadAsStringAsync();
            Assert.Equal(HttpStatusCode.BadRequest, patchGroupResp.StatusCode);
            var patchGroupIssues = JsonNode.Parse(patchGroupBody)!["issues"]!.AsArray();
            Assert.Contains(patchGroupIssues, i =>
                i!["path"]!.AsArray().Select(p => p!.ToString()).SequenceEqual(["display_name"])
                && i["message"]!.GetValue<string>().Contains("display_name", StringComparison.Ordinal));
        });

        // #8: Under unknownFields: drop, PATCH with model name ("contentType") must NOT mutate ContentType!
        var dropRoot = LoadFullSurfaceModel();
        await RunRoutesAppAsync(dropRoot, "Acme.FullRoutesDrop", async client =>
        {
            var createResp = await client.PostAsync("/api/records",
                new StringContent(recCases["createValid"]!.ToJsonString(), Encoding.UTF8, "application/json"));
            Assert.Equal(HttpStatusCode.Created, createResp.StatusCode);
            var created = JsonNode.Parse(await createResp.Content.ReadAsStringAsync())!;
            var id = created["record_id"]!.GetValue<long>();

            var patchModelName = await client.PatchAsync($"/api/records/{id}",
                new StringContent("""{ "contentType": "mutated-by-model-name", "class": "updated-public-tier" }""", Encoding.UTF8, "application/json"));
            var patchBody = await patchModelName.Content.ReadAsStringAsync();
            Assert.True(patchModelName.IsSuccessStatusCode, patchBody);
            var patched = JsonNode.Parse(patchBody)!;
            Assert.Equal("application/json", patched["content-type"]!.GetValue<string>());
            Assert.Equal("updated-public-tier", patched["class"]!.GetValue<string>());
        }, unknownFields: UnknownFieldsMode.Drop);
        Proof.Case("json-name-conformance/full-surface/cases");
    }

    // -------------------------------------------------------------------------
    // #9 & #16 ServiceRoutesGenerator (keyed op borrowing renamed PK + credential strip)
    // -------------------------------------------------------------------------

    [Fact]
    public void FullSurface_ServiceRoutes_injects_borrowed_key_and_strips_credentials_by_json_name()
    {
        // #9: Full-surface model's keyed command archiveRecord borrows Record.id (@jsonName: "record_id").
        var fullRoot = LoadFullSurfaceModel();
        var fullPkg = Assert.Single(OperationWalk.PackagesOf(fullRoot));
        var fullOp = Assert.Single(fullPkg.Operations);
        Assert.Equal("record_id", fullOp.InputKeyField);

        var fullCtx = new GenContext
        {
            Entities = fullRoot.Objects().ToList(),
            Root = fullRoot,
            Config = new GenConfig { OutDir = "/unused", OutputLayout = OutputLayout.Package, Namespace = "Acme.FullSvc" },
        };
        var fullRoutesSrc = Assert.Single(new ServiceRoutesGenerator().Generate(fullCtx)).Content;
        Assert.Contains("ServiceInput.PutKey(given, \"record_id\", key);", fullRoutesSrc);
        Assert.DoesNotContain("ServiceInput.PutKey(given, \"recordId\", key);", fullRoutesSrc);

        // #16: Query returning an entity with @secret pin (@jsonName:"secret_pin") and non-secret publicPin (@jsonName:"pin")
        // omits ONLY the credential's CLR property name ["Pin"] (resolved to "secret_pin" via SerializerKeys), keeping "pin"!
        const string model = """
        { "metadata.root": { "package": "acme::svc", "children": [
          { "object.entity": { "name": "Order", "children": [
            { "source.rdb": { "@table": "orders" } },
            { "field.long": { "name": "id", "@jsonName": "order_id" } },
            { "field.string": { "name": "pin", "@jsonName": "secret_pin", "@secret": true } },
            { "field.string": { "name": "publicPin", "@jsonName": "pin" } },
            { "identity.primary": { "@fields": ["id"], "@generation": "increment" } }
          ]}},
          { "object.value": { "name": "LookupInput", "children": [
            { "field.long": { "name": "orderId", "extends": "Order.id" } }
          ]}},
          { "api.operational": { "name": "ShopApi", "children": [
            { "operation.query": { "name": "fetchOrder", "@inputRef": "LookupInput", "@outputRef": "Order", "@public": true } }
          ]}}
        ]}}
        """;
        var root = LoadModel(model, "svc.json");
        var pkg = Assert.Single(OperationWalk.PackagesOf(root));
        var op = Assert.Single(pkg.Operations);
        Assert.Equal("order_id", op.InputKeyField);

        var ctx = new GenContext
        {
            Entities = root.Objects().ToList(),
            Root = root,
            Config = new GenConfig { OutDir = "/unused", OutputLayout = OutputLayout.Package, Namespace = "Acme.Svc" },
        };
        var routesSrc = Assert.Single(new ServiceRoutesGenerator().Generate(ctx)).Content;
        Assert.Contains("ServiceInput.PutKey(given, \"order_id\", key);", routesSrc);
        Assert.Contains(", [\"Pin\"]", routesSrc);
        Assert.DoesNotContain("\"secret_pin\"", routesSrc);

        // Compile Entity + Service + ServiceRoutes and verify SerializerKeys.StripBody keeps "pin" while stripping "secret_pin".
        var files = new IGenerator[] { new EntityGenerator(), new ServiceGenerator(), new ServiceRoutesGenerator() }
            .SelectMany(g => g.Generate(ctx)).ToList();
        var asm = CompileAndLoad(files.Select(f => f.Content), GuardedRoutesCompileTests.AspNetReferences());
        var orderType = asm.GetType("Acme.Svc.Order", throwOnError: true)!;
        var order = Activator.CreateInstance(orderType)!;
        orderType.GetProperty("Id")!.SetValue(order, 1L);
        orderType.GetProperty("Pin")!.SetValue(order, "top-secret");
        orderType.GetProperty("PublicPin")!.SetValue(order, "visible-pin");

        var node = JsonSerializer.SerializeToNode(order, orderType, WireJsonOptions)!;
        SerializerKeys.StripBody(node, order, envelope: false, WireJsonOptions, ["Pin"]);
        var obj = node.AsObject();
        Assert.False(obj.ContainsKey("secret_pin"));
        Assert.True(obj.ContainsKey("pin"));
        Assert.Equal("visible-pin", obj["pin"]!.GetValue<string>());
    }

    // -------------------------------------------------------------------------
    // #10 OutputParserGenerator (RequiredFields uses @jsonName)
    // -------------------------------------------------------------------------

    [Fact]
    public void FullSurface_OutputParser_enforces_required_fields_by_json_name()
    {
        var root = LoadFullSurfaceModel();
        var cases = LoadFullSurfaceCases();
        var ns = "Acme.FullParser";
        var ctx = new GenContext
        {
            Entities = root.Objects().ToList(),
            Root = root,
            Config = new GenConfig { OutDir = "/unused", OutputLayout = OutputLayout.Package, Namespace = ns },
        };

        var files = new IGenerator[] { new EntityGenerator(), new OutputParserGenerator() }
            .SelectMany(g => g.Generate(ctx)).ToList();
        var asm = CompileAndLoad(files.Select(f => f.Content));

        var parserType = asm.GetType($"{ns}.SummarizeJsonParser", throwOnError: true)!;
        var tryParse = parserType.GetMethod("TryParse")!;

        object?[] missingArgs = ["{}", null, null];
        Assert.False((bool)tryParse.Invoke(null, missingArgs)!);

        object?[] validArgs = [cases["templatePrompt"]!["jsonReply"]!.GetValue<string>(), null, null];
        Assert.True((bool)tryParse.Invoke(null, validArgs)!);
        var parsed = validArgs[1]!;
        Assert.Equal("text/plain", parsed.GetType().GetProperty("MimeType")!.GetValue(parsed));
        Assert.Equal("Note", parsed.GetType().GetProperty("AtType")!.GetValue(parsed));
        Assert.Equal("ok", parsed.GetType().GetProperty("DollarTag")!.GetValue(parsed));
    }

    // -------------------------------------------------------------------------
    // #11 ExtractObject (JSON vs XML swapped fields without fallback)
    // -------------------------------------------------------------------------

    [Fact]
    public void FullSurface_ExtractObject_separates_json_and_xml_without_fallback()
    {
        const string swapModel = """
        { "metadata.root": { "package": "acme::swap", "children": [
          { "object.value": { "name": "Swap", "children": [
            { "field.string": { "name": "a", "@jsonName": "b" } },
            { "field.string": { "name": "b", "@jsonName": "a" } }
          ]}}
        ]}}
        """;
        var root = LoadModel(swapModel, "swap.json");
        var swapObj = root.FindObject("Swap")!;

        // XML uses model names ONLY (no @jsonName lookup): <a>1</a><b>2</b> => a="1", b="2".
        var xmlRes = ExtractObject.Extract(swapObj, "<Swap><a>1</a><b>2</b></Swap>", Format.Xml);
        var xmlVo = (ValueObject)xmlRes.Data;
        Assert.Equal("1", xmlVo.Get("a"));
        Assert.Equal("2", xmlVo.Get("b"));

        // JSON uses @jsonName ONLY (no fallback to model name): {"a":"from-b"} sets b="from-b", leaves a null!
        var jsonRes = ExtractObject.Extract(swapObj, """{"a":"from-b"}""", Format.Json);
        var jsonVo = (ValueObject)jsonRes.Data;
        Assert.Null(jsonVo.Get("a"));
        Assert.Equal("from-b", jsonVo.Get("b"));
    }

    // -------------------------------------------------------------------------
    // #12 RenderHelperGenerator (templates keep model names even when VO has @jsonName)
    // -------------------------------------------------------------------------

    [Fact]
    public void FullSurface_RenderHelper_renders_model_names_for_generated_vo_with_json_names()
    {
        var root = LoadFullSurfaceModel();
        var cases = LoadFullSurfaceCases();
        var tmplCase = cases["templatePrompt"]!;
        var ns = "Acme.FullRender";

        var tempDir = Path.Combine(Path.GetTempPath(), "mo-json-name-render-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(Path.Combine(tempDir, "prompts"));
        try
        {
            var body = tmplCase["templateBodyModelNames"]!.GetValue<string>();
            File.WriteAllText(Path.Combine(tempDir, "prompts", "summarize.mustache.mustache"), body);
            File.WriteAllText(Path.Combine(tempDir, "prompts", "summarize-xml.mustache.mustache"), body);

            var ctx = new GenContext
            {
                Entities = root.Objects().ToList(),
                Root = root,
                Config = new GenConfig { OutDir = "/unused", OutputLayout = OutputLayout.Package, Namespace = ns },
            };

            var files = new IGenerator[] { new EntityGenerator(), new RenderHelperGenerator(tempDir) }
                .SelectMany(g => g.Generate(ctx)).ToList();
            var asm = CompileAndLoad(files.Select(f => f.Content));

            var payloadType = asm.GetType($"{ns}.PromptPayload", throwOnError: true)!;
            var payload = Activator.CreateInstance(payloadType)!;
            payloadType.GetProperty("ContentType")!.SetValue(payload, tmplCase["payload"]!["contentType"]!.GetValue<string>());
            payloadType.GetProperty("CreatedAt")!.SetValue(payload, tmplCase["payload"]!["createdAt"]!.GetValue<string>());

            var helperType = asm.GetType($"{ns}.SummarizeJsonRenderHelper", throwOnError: true)!;
            var rendered = (string)helperType.GetMethod("Render")!.Invoke(null, [payload, new FilesystemProvider(tempDir)])!;
            Assert.Equal(tmplCase["expectedRendered"]!.GetValue<string>(), rendered);
        }
        finally
        {
            if (Directory.Exists(tempDir)) Directory.Delete(tempDir, recursive: true);
        }
    }

    // -------------------------------------------------------------------------
    // #13 SecurityTestsWalk (sample payloads and queries use @jsonName)
    // -------------------------------------------------------------------------

    [Fact]
    public void FullSurface_SecurityTestsWalk_uses_json_names_in_sample_payload_and_query()
    {
        const string model = """
        { "metadata.root": { "package": "acme::sec", "children": [
          { "object.entity": { "name": "Item", "children": [
            { "source.rdb": { "@table": "items" } },
            { "field.long": { "name": "id", "@jsonName": "item_id" } },
            { "field.string": { "name": "contentType", "@jsonName": "content-type", "@required": true } },
            { "identity.primary": { "@fields": ["id"], "@generation": "increment" } }
          ]}},
          { "object.value": { "name": "SearchInput", "children": [
            { "field.string": { "name": "searchTerm", "@jsonName": "search_term", "@required": true } }
          ]}},
          { "object.value": { "name": "PostInput", "children": [
            { "field.string": { "name": "reasonText", "@jsonName": "reason_text", "@required": true } }
          ]}},
          { "api.operational": { "name": "SecApi", "children": [
            { "operation.query": { "name": "findItems", "@inputRef": "SearchInput" } },
            { "operation.command": { "name": "flagItem", "@inputRef": "PostInput" } }
          ]}}
        ]}}
        """;
        var root = LoadModel(model, "sec.json");
        var plan = SecurityTestsWalk.PlanOf(root);

        var postEntity = plan.Routes.Single(r => r.Method == "POST" && r.Path == "/items");
        var entityBody = JsonNode.Parse(postEntity.SampleBodyJson!)!.AsObject();
        Assert.True(entityBody.ContainsKey("content-type"), postEntity.SampleBodyJson);
        Assert.False(entityBody.ContainsKey("contentType"), postEntity.SampleBodyJson);

        var postOp = plan.Routes.Single(r => r.Method == "POST" && r.Path == "/flagItem");
        var opBody = JsonNode.Parse(postOp.SampleBodyJson!)!.AsObject();
        Assert.True(opBody.ContainsKey("reason_text"), postOp.SampleBodyJson);
        Assert.False(opBody.ContainsKey("reasonText"), postOp.SampleBodyJson);

        var getOp = plan.Routes.Single(r => r.Method == "GET" && r.Path == "/findItems");
        Assert.NotNull(getOp.SampleQuery);
        Assert.True(getOp.SampleQuery!.ContainsKey("search_term"));
        Assert.False(getOp.SampleQuery.ContainsKey("searchTerm"));
    }

    // -------------------------------------------------------------------------
    // #14 ValidationIssues (@provided VO WireName + AddJson consult GetTypeInfo)
    // -------------------------------------------------------------------------

    public enum SampleOrderState { Draft, Active }

    public sealed class ProvidedOrderVo
    {
        public SampleOrderState State { get; set; }
    }

    [Fact]
    public void FullSurface_ValidationIssues_consults_TypeInfoResolver_for_provided_vo_json_names()
    {
        var opts = new JsonSerializerOptions(JsonSerializerDefaults.Web)
        {
            Converters = { new JsonStringEnumConverter() },
            TypeInfoResolver = System.Text.Json.Serialization.Metadata.JsonTypeInfoResolver.WithAddedModifier(
                new System.Text.Json.Serialization.Metadata.DefaultJsonTypeInfoResolver(),
                info =>
                {
                    if (info.Type != typeof(ProvidedOrderVo)) return;
                    foreach (var p in info.Properties)
                        if (p.AttributeProvider is MemberInfo m && m.Name == nameof(ProvidedOrderVo.State))
                            p.Name = "order_state";
                }),
        };

        var stateProp = typeof(ProvidedOrderVo).GetProperty(nameof(ProvidedOrderVo.State))!;
        Assert.Equal("order_state", ValidationIssues.WireName(stateProp, opts));
        Assert.Equal("order_state", ValidationIssues.WireName(typeof(ProvidedOrderVo), nameof(ProvidedOrderVo.State), opts));

        var ex = Assert.Throws<JsonException>(() =>
            JsonSerializer.Deserialize<ProvidedOrderVo>("""{"order_state":"NO_SUCH_STATE"}""", opts));
        var issues = new ValidationIssues();
        issues.AddJson(ex, typeof(ProvidedOrderVo), opts);
        var issue = Assert.Single(issues.Issues);
        Assert.Equal("invalid_value", issue["code"]);
    }

    // -------------------------------------------------------------------------
    // #15 EfCoreFilterDispatch (no double-mapping of swapped sort fields)
    // -------------------------------------------------------------------------

    private sealed class SwappedSortRow
    {
        public long Id { get; set; }
        public string A { get; set; } = "";
        public string B { get; set; } = "";
    }

    [Fact]
    public void FullSurface_EfCoreFilterDispatch_does_not_double_map_canonical_sort_properties()
    {
        // Field `a` has @jsonName "B" (matching field `b`'s CLR property!) and field `b` has @jsonName "c".
        var propertyByField = new Dictionary<string, string>(StringComparer.Ordinal)
        {
            ["B"] = "A",
            ["c"] = "B",
        };
        var sortRules = new Dictionary<string, SortFieldRule>(StringComparer.OrdinalIgnoreCase)
        {
            ["Id"] = new SortFieldRule(property: "Id"),
            ["B"] = new SortFieldRule(property: "A"),
            ["c"] = new SortFieldRule(property: "B"),
        };

        var rows = new[]
        {
            new SwappedSortRow { Id = 1, A = "z", B = "alpha" },
            new SwappedSortRow { Id = 2, A = "a", B = "beta" },
        }.AsQueryable();

        var effectiveSort = ListQueryParser.EffectiveSort([new ListSort("c", "asc")], ["Id"], sortRules);
        Assert.Equal("B", effectiveSort[0].Field);

        // ApplySort must sort by B ("alpha", "beta"), NOT double-map "B" -> "A" ("a", "z")!
        var sorted = EfCoreFilterDispatch.ApplySort(rows, effectiveSort, propertyByField: propertyByField).ToList();
        Assert.Equal(["alpha", "beta"], sorted.Select(r => r.B).ToArray());

        // ListMarker.Encode + TryApplyKeyset must encode and filter by B, NOT A!
        var marker = ListMarker.Encode(sorted[0], effectiveSort, propertyByField);
        var nonNull = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { "Id", "A", "B" };
        Assert.True(ListMarker.TryDecode(marker, effectiveSort, nonNull, out var values, out var decErr), decErr?.Message);
        Assert.Equal("alpha", values[0]);
        Assert.True(EfCoreFilterDispatch.TryApplyKeyset(rows, effectiveSort, values, nonNull, marker, out var afterFirst, out var ksErr, propertyByField: propertyByField), ksErr?.Message);
        var page2 = afterFirst.ToList();
        Assert.Single(page2);
        Assert.Equal(2, page2[0].Id);
    }

    // -------------------------------------------------------------------------
    // #17 Fr010FieldMapping (ExtractMapCall supports @jsonName + C# escaping)
    // -------------------------------------------------------------------------

    [Fact]
    public void FullSurface_Fr010FieldMapping_ExtractMapCall_uses_json_name_and_escapes()
    {
        var root = LoadFullSurfaceModel();
        var rec = root.FindObject("Record")!;
        var contentType = rec.FindField("contentType")!;
        Assert.Equal("ExtractMap.AsString(d, \"content-type\")", Fr010FieldMapping.ExtractMapCall(contentType));
    }

    [Fact]
    public void FieldNamesOf_exposes_model_json_jsonLit_column_and_property_from_one_place()
    {
        var root = LoadFullSurfaceModel();
        var rec = root.FindObject("Record")!;
        var contentType = rec.FindField("contentType")!;
        var fn = CSharpNaming.FieldNamesOf(contentType, new GenConfig { OutDir = "/unused" });
        Assert.Equal("contentType", fn.Model);
        Assert.Equal("content-type", fn.Json);
        Assert.Equal("content-type", fn.JsonLit);
        Assert.Equal("content_type", fn.Column);
        Assert.Equal("ContentType", fn.Property);
    }
}

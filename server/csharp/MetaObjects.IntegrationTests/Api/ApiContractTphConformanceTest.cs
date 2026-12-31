// ApiContractTphConformanceTest — FR-017: the C# TPH api-contract lanes.
//
// Drives the fixtures/api-contract-conformance/tph/ scenarios (polymorphic list/get,
// per-subtype list/create, per-subtype update/delete, cross-subtype 404) over HTTP
// against BOTH lanes:
//   1. the HAND-ROLLED reference server (TphReferenceServer), and
//   2. the GENERATED routes artifact (TphGeneratedServerFactory) — the emitted
//      AuthRoutes (polymorphic GET + per-subtype CRUD) booted unmodified on Kestrel.
//
// One Postgres testcontainer per scenario per lane (full isolation, mirrors the
// single-entity + m2m lanes). The two lanes share the corpus + scenario loader +
// assertion vocabulary. A failing generated-lane scenario is a real generator bug to
// fix in MetaObjects.Codegen, never by hand-editing the emitted code.
//
// Run on-demand (Docker required):
//   dotnet test server/csharp/MetaObjects.IntegrationTests/MetaObjects.IntegrationTests.csproj \
//     --filter "FullyQualifiedName~ApiContractTph"

using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using MetaObjects.IntegrationTests.Runner;
using Xunit;

namespace MetaObjects.IntegrationTests.Api;

public sealed class ApiContractTphConformanceTest
{
    [Theory]
    [MemberData(nameof(Scenarios))]
    public async Task Api_contract_tph_reference(string scenarioPath)
    {
        var scenario = ApiContractScenarioLoader.LoadScenario(scenarioPath);
        await using var pg = await PostgresContainer.StartAsync();
        await using var server = await TphReferenceServer.StartAsync(pg);
        await server.ApplySeedAsync();
        await RunAsync(scenario, server.BaseUrl);
    }

    [Theory]
    [MemberData(nameof(Scenarios))]
    public async Task Api_contract_tph_generated(string scenarioPath)
    {
        var scenario = ApiContractScenarioLoader.LoadScenario(scenarioPath);
        await using var pg = await PostgresContainer.StartAsync();
        await using var server = await TphGeneratedServerFactory.StartAsync(pg);
        await server.ApplySeedAsync();
        await RunAsync(scenario, server.BaseUrl);
        Proof.File(scenarioPath);
    }

    [Fact]
    public async Task Api_contract_tph_list_14_generated()
    {
        var scenarioPath = Path.Combine(ApiContractCorpusPaths.TphDir, "list-query", "tph-list-14.yaml");
        var scenario = ApiContractScenarioLoader.LoadScenario(scenarioPath);
        await using var pg = await PostgresContainer.StartAsync();
        await using var server = await TphGeneratedServerFactory.StartAsync(pg);
        await server.ApplySeedAsync();
        await RunAsync(scenario, server.BaseUrl);
        Proof.File(scenarioPath);
    }

    private static async Task RunAsync(ApiScenario scenario, string baseUrl)
    {
        using var client = new HttpClient { BaseAddress = new Uri(baseUrl) };
        var captured = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var req in scenario.Requests)
        {
            var path = req.Path;
            foreach (var (varName, varVal) in captured)
                path = path.Replace("{{" + varName + "}}", Uri.EscapeDataString(varVal), StringComparison.Ordinal);
            var request = new HttpRequestMessage(new HttpMethod(req.Method), ApiContractWire.VerbatimUri(client, path));
            if (req.Body is not null)
            {
                string json = JsonSerializer.Serialize(req.Body, JsonOpts);
                request.Content = new StringContent(json, Encoding.UTF8, "application/json");
            }
            var response = await client.SendAsync(request);
            string bodyText = Encoding.UTF8.GetString(await response.Content.ReadAsByteArrayAsync());
            ApiContractExportAssertions.AssertHeaders(scenario.Name, req, response);
            if (ApiContractExportAssertions.IsRawBody(req))
            {
                if ((int)response.StatusCode != req.ExpectStatus)
                    throw new Xunit.Sdk.XunitException(
                        $"{scenario.Name} / {req.Id}: expected status {req.ExpectStatus}, got {(int)response.StatusCode}; body: {bodyText}");
                ApiContractExportAssertions.AssertRawBody(scenario.Name, req, bodyText);
                continue;
            }
            object? parsed = string.IsNullOrEmpty(bodyText) ? null : ToObject(JsonNode.Parse(bodyText));
            ApiContractAssertions.AssertResponse(scenario.Name, req, (int)response.StatusCode, parsed);
            if (req.Capture is not null && parsed is Dictionary<string, object?> map)
            {
                foreach (var (field, varName) in req.Capture)
                {
                    if (!map.TryGetValue(field, out var val) || val is not string s || s.Length == 0)
                        throw new Xunit.Sdk.XunitException(
                            $"{scenario.Name} / {req.Id}: capture.{field} missing or not a non-empty string in {bodyText}");
                    captured[varName] = s;
                }
            }
        }
    }

    public static IEnumerable<object[]> Scenarios() =>
        Directory.EnumerateFiles(ApiContractCorpusPaths.TphScenariosDir, "*.yaml", SearchOption.TopDirectoryOnly)
            .OrderBy(p => p, StringComparer.Ordinal)
            .Select(p => new object[] { p });

    private static readonly JsonSerializerOptions JsonOpts = new()
    {
        DefaultIgnoreCondition = System.Text.Json.Serialization.JsonIgnoreCondition.Never,
    };

    private static object? ToObject(JsonNode? node)
    {
        if (node is null) return null;
        if (node is JsonObject obj)
        {
            var d = new Dictionary<string, object?>(StringComparer.Ordinal);
            foreach (var kvp in obj) d[kvp.Key] = ToObject(kvp.Value);
            return d;
        }
        if (node is JsonArray arr)
        {
            var l = new List<object?>(arr.Count);
            foreach (var item in arr) l.Add(ToObject(item));
            return l;
        }
        if (node is JsonValue jv)
        {
            if (jv.TryGetValue<bool>(out var b)) return b;
            if (jv.TryGetValue<long>(out var lv)) return lv;
            if (jv.TryGetValue<decimal>(out var dv)) return dv; // exact: never a double (ADR-0019 Amendment 1)
            if (jv.TryGetValue<string>(out var sv)) return sv;
            return jv.ToString();
        }
        return null;
    }
}

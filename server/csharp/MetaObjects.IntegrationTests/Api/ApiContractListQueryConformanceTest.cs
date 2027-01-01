// ApiContractListQueryConformanceTest — the C# list-query api-contract lane.
//
// Drives the fixtures/api-contract-conformance/list-query/ scenarios over HTTP against the
// GENERATED Part routes booted unmodified on Kestrel against a Postgres testcontainer, over the
// corpus's 60-row seed. Generated lane only, as the corpus README rules. Every scenario in the
// directory runs, so a new one is held to C# by default.

using System.Text.Json;
using System.Text.Json.Nodes;
using MetaObjects.IntegrationTests.Runner;
using Xunit;

namespace MetaObjects.IntegrationTests.Api;

public sealed class ApiContractListQueryConformanceTest
{
    [Theory]
    [MemberData(nameof(Scenarios))]
    public async Task Api_contract_list_query_generated(string scenarioPath)
    {
        var scenario = ApiContractScenarioLoader.LoadScenario(scenarioPath);
        await using var pg = await PostgresContainer.StartAsync();
        await using var server = await ListQueryGeneratedServerFactory.StartAsync(pg);
        await server.ApplySeedAsync();
        await RunAsync(scenario, server.BaseUrl);
        Proof.File(scenarioPath);
        Proof.Case("own/list-query-generated");
    }

    private static IEnumerable<string> AllScenarioPaths() =>
        Directory.EnumerateFiles(ApiContractCorpusPaths.ListQueryScenariosDir, "*.yaml", SearchOption.TopDirectoryOnly)
            .OrderBy(p => p, StringComparer.Ordinal);

    public static IEnumerable<object[]> Scenarios() =>
        AllScenarioPaths().Select(p => new object[] { p });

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
            if (req.RawBody is not null)
                request.Content = new StringContent(req.RawBody, System.Text.Encoding.UTF8, "application/json");
            else if (req.Body is not null)
            {
                string json = JsonSerializer.Serialize(req.Body, JsonOpts);
                request.Content = new StringContent(json, System.Text.Encoding.UTF8, "application/json");
            }
            foreach (var (name, value) in req.Headers ?? new Dictionary<string, string>())
                request.Headers.TryAddWithoutValidation(name, value);
            var response = await client.SendAsync(request);
            string bodyText = System.Text.Encoding.UTF8.GetString(await response.Content.ReadAsByteArrayAsync());
            ApiContractExportAssertions.AssertHeaders(scenario.Name, req, response);
            if (ApiContractExportAssertions.IsRawBody(req))
            {
                if ((int)response.StatusCode != req.ExpectStatus)
                    throw new Xunit.Sdk.XunitException(
                        $"{scenario.Name} / {req.Id}: expected status {req.ExpectStatus}, got {(int)response.StatusCode}; body: {bodyText}");
                ApiContractExportAssertions.AssertRawBody(scenario.Name, req, bodyText);
                continue;
            }
            object? parsed = null;
            if (!string.IsNullOrEmpty(bodyText))
            {
                try { parsed = ToObject(JsonNode.Parse(bodyText)); }
                catch (JsonException) { parsed = bodyText; } // a non-JSON answer fails the body assertion, not the parse
            }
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

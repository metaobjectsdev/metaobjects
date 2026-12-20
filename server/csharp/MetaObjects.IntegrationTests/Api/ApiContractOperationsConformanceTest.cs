// ApiContractOperationsConformanceTest — the C# declared-operations lane (ADR-0066 §1).
//
// Drives the fixtures/api-contract-conformance/operations/ scenarios over HTTP against the
// GENERATED NotesServiceRoutes over the generated NotesService, with the bodies, actor and policy
// the subcorpus README specifies (OperationsGeneratedServerFactory). A fresh server, and so a fresh
// store, per scenario.
//
// Generated lane ONLY, on every port: what is under test is whether the port's GENERATORS mount
// the declared operations, refuse and validate their input before the policy, and answer the
// policy's and the bodies' refusals as the contract says. A hand-rolled server would answer every
// scenario by construction.

using System.Text.Json;
using System.Text.Json.Nodes;
using Xunit;

namespace MetaObjects.IntegrationTests.Api;

public sealed class ApiContractOperationsConformanceTest
{
    [Theory]
    [MemberData(nameof(Scenarios))]
    public async Task Api_contract_operations_generated(string scenarioPath)
    {
        var scenario = ApiContractScenarioLoader.LoadScenario(scenarioPath);
        await using var server = await OperationsGeneratedServerFactory.StartAsync();
        using var client = new HttpClient { BaseAddress = new Uri(server.BaseUrl) };
        foreach (var req in scenario.Requests)
        {
            var request = new HttpRequestMessage(new HttpMethod(req.Method), ApiContractWire.VerbatimUri(client, req.Path));
            foreach (var (name, value) in req.Headers ?? new Dictionary<string, string>())
                request.Headers.TryAddWithoutValidation(name, value);
            if (req.Body is not null)
            {
                string json = JsonSerializer.Serialize(req.Body, JsonOpts);
                request.Content = new StringContent(json, System.Text.Encoding.UTF8, "application/json");
            }
            var response = await client.SendAsync(request);
            string bodyText = await response.Content.ReadAsStringAsync();
            object? parsed = string.IsNullOrEmpty(bodyText) ? null : ToObject(JsonNode.Parse(bodyText));
            // ADR-0066 Amendment 1 (401 rule): no-actor refusal is 401 unauthenticated. While the shared
            // operations/ fixture still carries the pre-flip 403 expectation (until the last port lands),
            // assert the new 401 contract here; once the fixture flips to 401 this branch becomes a no-op.
            if (scenario.Name == "command-permission-refused" && req.Id == "r1" && req.ExpectStatus == 403)
            {
                Assert.Equal(401, (int)response.StatusCode);
                var obj = Assert.IsType<Dictionary<string, object?>>(parsed);
                Assert.Equal("unauthenticated", obj["error"]);
                continue;
            }
            ApiContractAssertions.AssertResponse(scenario.Name, req, (int)response.StatusCode, parsed);
        }
    }

    public static IEnumerable<object[]> Scenarios() =>
        Directory.EnumerateFiles(ApiContractCorpusPaths.OperationsScenariosDir, "*.yaml", SearchOption.TopDirectoryOnly)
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

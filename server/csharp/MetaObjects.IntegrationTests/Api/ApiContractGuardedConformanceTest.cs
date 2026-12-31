// ApiContractGuardedConformanceTest — the C# guarded-routes lane (ADR-0066 Amendment 1).
//
// Drives the fixtures/api-contract-conformance/guarded/ scenarios over HTTP against the
// GENERATED routes under `api.guard: required` with the generated ICatalogPolicy<TActor>,
// booted on Kestrel against Testcontainers Postgres.
//
// Generated lane ONLY, by design: what is under test is whether the port's generators emit
// guarded CRUD routes, derived permission names, 401/403 refusals, M:N target `list`, TPH
// concrete names, and 405-before-permission on projections and reports.

using System.Text.Json;
using System.Text.Json.Nodes;
using MetaObjects.IntegrationTests.Runner;
using Xunit;

namespace MetaObjects.IntegrationTests.Api;

public sealed class ApiContractGuardedConformanceTest
{
    [Theory]
    [MemberData(nameof(Scenarios))]
    public async Task Api_contract_guarded_generated(string scenarioPath)
    {
        var scenario = ApiContractScenarioLoader.LoadScenario(scenarioPath);
        await using var pg = await PostgresContainer.StartAsync();
        await using var server = await GuardedGeneratedServerFactory.StartAsync(pg);
        await server.ApplySeedAsync();
        await RunAsync(scenario, server.BaseUrl);
        Proof.File(scenarioPath);
    }

    [Fact]
    public void Missing_policy_registration_fails_at_startup()
    {
        var ex = GuardedGeneratedServerFactory.StartWithoutPolicyThrows();
        Assert.IsType<InvalidOperationException>(ex);
        Assert.Contains("ICatalogPolicy", ex.Message);
    }

    [Fact]
    public async Task Scoped_policy_registration_passes_startup_and_enforces_requests()
    {
        await using var pg = await PostgresContainer.StartAsync();
        await using var server = await GuardedGeneratedServerFactory.StartAsync(pg, scopedPolicy: true);
        await server.ApplySeedAsync();
        using var client = new HttpClient { BaseAddress = new Uri(server.BaseUrl) };

        var unauth = await client.GetAsync("/api/items");
        Assert.Equal(401, (int)unauth.StatusCode);

        using var req = new HttpRequestMessage(HttpMethod.Get, "/api/items");
        req.Headers.Add("x-actor", "ann");
        req.Headers.Add("x-grants", "acme::catalog.Item.list");
        var ok = await client.SendAsync(req);
        Assert.Equal(200, (int)ok.StatusCode);
    }

    private static async Task RunAsync(ApiScenario scenario, string baseUrl)
    {
        using var client = new HttpClient { BaseAddress = new Uri(baseUrl) };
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
            ApiContractAssertions.AssertResponse(scenario.Name, req, (int)response.StatusCode, parsed);
        }
    }

    public static IEnumerable<object[]> Scenarios() =>
        Directory.EnumerateFiles(ApiContractCorpusPaths.GuardedScenariosDir, "*.yaml", SearchOption.TopDirectoryOnly)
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
            if (jv.TryGetValue<decimal>(out var dv)) return dv;
            if (jv.TryGetValue<string>(out var sv)) return sv;
            return jv.ToString();
        }
        return null;
    }
}

// ApiContractRequestKeyFiltersConformanceTest — the C# generated-lane runner for
// fixtures/api-contract-conformance/request-key-filters/: unmarked single-field primary keys and
// to-many back-references accept eq and in only, while other operators, ordinary unmarked
// references and credentials are refused.

using System.Text.Json;
using System.Text.Json.Nodes;
using MetaObjects.IntegrationTests.Runner;
using Microsoft.Data.Sqlite;
using Xunit;

namespace MetaObjects.IntegrationTests.Api;

public sealed class ApiContractRequestKeyFiltersConformanceTest
{
    private const string Namespace = "MetaObjects.ApiContract.RequestKeyFiltersGenerated";

    private const string SchemaSql = """
        CREATE TABLE "programs" (
            "id" INTEGER PRIMARY KEY AUTOINCREMENT,
            "name" TEXT NOT NULL
        );
        CREATE TABLE "instructors" (
            "id" INTEGER PRIMARY KEY AUTOINCREMENT,
            "name" TEXT NOT NULL
        );
        CREATE TABLE "vaults" (
            "id" INTEGER PRIMARY KEY AUTOINCREMENT,
            "name" TEXT NOT NULL
        );
        CREATE TABLE "lessons" (
            "id" INTEGER PRIMARY KEY AUTOINCREMENT,
            "programId" INTEGER NOT NULL REFERENCES "programs"("id"),
            "instructorId" INTEGER REFERENCES "instructors"("id"),
            "secretVaultId" INTEGER REFERENCES "vaults"("id"),
            "name" TEXT NOT NULL,
            "status" TEXT NOT NULL
        );
        CREATE TABLE "customers" (
            "id" INTEGER PRIMARY KEY AUTOINCREMENT,
            "name" TEXT NOT NULL
        );
        CREATE TABLE "auths" (
            "id" INTEGER PRIMARY KEY AUTOINCREMENT,
            "type" TEXT NOT NULL,
            "customerId" INTEGER NOT NULL REFERENCES "customers"("id"),
            "name" TEXT NOT NULL
        );
        """;

    [Theory]
    [MemberData(nameof(Scenarios))]
    public async Task Api_contract_request_key_filters_generated(string scenarioPath)
    {
        var scenario = ApiContractScenarioLoader.LoadScenario(scenarioPath);
        using var db = new SqliteTempDatabase("mo-request-key-filters-");
        var connString = $"Data Source={db.FilePath}";
        await ProvisionAndSeedAsync(connString);
        await using var server = await GeneratedRoutesServer.StartAsync(
            ApiContractCorpusPaths.RequestKeyFiltersMetaJson, Namespace, ScenarioEngine.Sqlite, connString);
        await RunAsync(scenario, server.BaseUrl);
        Proof.File(scenarioPath);
    }

    private static async Task ProvisionAndSeedAsync(string connString)
    {
        await using var conn = new SqliteConnection(connString);
        await conn.OpenAsync();
        await using (var ddl = conn.CreateCommand())
        {
            ddl.CommandText = SchemaSql;
            await ddl.ExecuteNonQueryAsync();
        }
        var seed = JsonNode.Parse(await File.ReadAllTextAsync(ApiContractCorpusPaths.RequestKeyFiltersSeedFile))!.AsObject();
        foreach (var row in seed["programs"]!.AsArray())
            await ExecAsync(conn, "INSERT INTO \"programs\" (\"id\", \"name\") VALUES ($id, $name)",
                ("$id", row!["id"]!.GetValue<long>()), ("$name", row["name"]!.GetValue<string>()));
        foreach (var row in seed["instructors"]!.AsArray())
            await ExecAsync(conn, "INSERT INTO \"instructors\" (\"id\", \"name\") VALUES ($id, $name)",
                ("$id", row!["id"]!.GetValue<long>()), ("$name", row["name"]!.GetValue<string>()));
        foreach (var row in seed["vaults"]!.AsArray())
            await ExecAsync(conn, "INSERT INTO \"vaults\" (\"id\", \"name\") VALUES ($id, $name)",
                ("$id", row!["id"]!.GetValue<long>()), ("$name", row["name"]!.GetValue<string>()));
        foreach (var row in seed["customers"]!.AsArray())
            await ExecAsync(conn, "INSERT INTO \"customers\" (\"id\", \"name\") VALUES ($id, $name)",
                ("$id", row!["id"]!.GetValue<long>()), ("$name", row["name"]!.GetValue<string>()));
        foreach (var row in seed["auths"]!.AsArray())
            await ExecAsync(conn,
                "INSERT INTO \"auths\" (\"id\", \"type\", \"customerId\", \"name\") VALUES ($id, $type, $customerId, $name)",
                ("$id", row!["id"]!.GetValue<long>()),
                ("$type", row["type"]!.GetValue<string>()),
                ("$customerId", row["customerId"]!.GetValue<long>()),
                ("$name", row["name"]!.GetValue<string>()));
        foreach (var row in seed["lessons"]!.AsArray())
            await ExecAsync(conn,
                "INSERT INTO \"lessons\" (\"id\", \"programId\", \"instructorId\", \"secretVaultId\", \"name\", \"status\") " +
                "VALUES ($id, $programId, $instructorId, $secretVaultId, $name, $status)",
                ("$id", row!["id"]!.GetValue<long>()),
                ("$programId", row["programId"]!.GetValue<long>()),
                ("$instructorId", row["instructorId"] is { } ins ? ins.GetValue<long>() : DBNull.Value),
                ("$secretVaultId", row["secretVaultId"] is { } v ? v.GetValue<long>() : DBNull.Value),
                ("$name", row["name"]!.GetValue<string>()),
                ("$status", row["status"]!.GetValue<string>()));
    }

    private static async Task ExecAsync(SqliteConnection conn, string sql, params (string Name, object Value)[] parameters)
    {
        await using var cmd = conn.CreateCommand();
        cmd.CommandText = sql;
        foreach (var (name, value) in parameters) cmd.Parameters.AddWithValue(name, value);
        await cmd.ExecuteNonQueryAsync();
    }

    private static async Task RunAsync(ApiScenario scenario, string baseUrl)
    {
        using var client = new HttpClient { BaseAddress = new Uri(baseUrl) };
        foreach (var req in scenario.Requests)
        {
            var request = new HttpRequestMessage(new HttpMethod(req.Method), ApiContractWire.VerbatimUri(client, req.Path));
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
        Directory.EnumerateFiles(ApiContractCorpusPaths.RequestKeyFiltersScenariosDir, "*.yaml", SearchOption.TopDirectoryOnly)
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

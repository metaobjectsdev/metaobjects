// KeyTypesFixture — schema + seed for the key-types api-contract GENERATED lane.
using System.Text.Json.Nodes;
using Npgsql;

namespace MetaObjects.IntegrationTests.Api;

internal static class KeyTypesFixture
{
    public const string SchemaDdl = """
        CREATE TABLE "devices" (
          "id"     UUID NOT NULL,
          "label"  VARCHAR(100) NOT NULL,
          CONSTRAINT "devices_pkey" PRIMARY KEY ("id")
        );
        CREATE TABLE "countries" (
          "code"  VARCHAR(3) NOT NULL,
          "name"  VARCHAR(100) NOT NULL,
          CONSTRAINT "countries_pkey" PRIMARY KEY ("code")
        );
        CREATE TABLE "levels" (
          "rank"   INTEGER NOT NULL,
          "title"  VARCHAR(100) NOT NULL,
          CONSTRAINT "levels_pkey" PRIMARY KEY ("rank")
        );
        """;

    public static async Task ProvisionSchemaAsync(string connString)
    {
        await using var c = new NpgsqlConnection(connString);
        await c.OpenAsync();
        await using var cmd = c.CreateCommand();
        cmd.CommandText = SchemaDdl;
        await cmd.ExecuteNonQueryAsync();
    }

    public static async Task ApplySeedAsync(string connString, string seedPath)
    {
        var root = JsonNode.Parse(File.ReadAllText(seedPath)) as JsonObject
            ?? throw new InvalidOperationException($"{seedPath}: top-level must be an object");
        await using var c = new NpgsqlConnection(connString);
        await c.OpenAsync();
        foreach (var row in root["devices"]!.AsArray())
            await InsertAsync(c, "devices", ("id", Guid.Parse(row!["id"]!.GetValue<string>())), ("label", row["label"]!.GetValue<string>()));
        foreach (var row in root["countries"]!.AsArray())
            await InsertAsync(c, "countries", ("code", row!["code"]!.GetValue<string>()), ("name", row["name"]!.GetValue<string>()));
        foreach (var row in root["levels"]!.AsArray())
            await InsertAsync(c, "levels", ("rank", row!["rank"]!.GetValue<int>()), ("title", row["title"]!.GetValue<string>()));
    }

    private static async Task InsertAsync(NpgsqlConnection c, string table, params (string Col, object Val)[] cols)
    {
        await using var ins = c.CreateCommand();
        ins.CommandText = $"INSERT INTO \"{table}\" (" + string.Join(", ", cols.Select(x => "\"" + x.Col + "\""))
            + ") VALUES (" + string.Join(", ", cols.Select((_, i) => "@p" + i)) + ")";
        for (int i = 0; i < cols.Length; i++) ins.Parameters.AddWithValue("@p" + i, cols[i].Val);
        await ins.ExecuteNonQueryAsync();
    }
}

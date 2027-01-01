// ApiContractGeneratedConformanceTest — SP-F Unit 3: the C# GENERATED-server lane.
//
// Mirrors ApiContractConformanceTest (the hand-rolled reference lane) but drives the
// GENERATED minimal-API routes + GENERATED AppDbContext — produced by the real
// MetaObjects.Codegen generators and hosted on a real ASP.NET Core host (Kestrel)
// against Testcontainers Postgres (see GeneratedAuthorServerFactory). The corpus,
// scenario loader, and assertion vocabulary are shared with the hand-rolled lane —
// only the server under test changes.
//
// C#'s API stack is FULLY generated (routes + EF context), so this exercises the
// whole generated server end-to-end, like SP-B's full-stack TS lane.
//
// A failing scenario is a real generator bug — fix it in MetaObjects.Codegen
// (RoutesGenerator / DbContextGenerator / EntityGenerator), never by relaxing the
// assertion or hand-editing the emitted code.
//
// Run on-demand:
//   dotnet test server/csharp/MetaObjects.IntegrationTests/MetaObjects.IntegrationTests.csproj \
//     --filter "FullyQualifiedName~ApiContractGenerated"

using System.Diagnostics;
using System.Text.Json;
using System.Text.Json.Nodes;
using MetaObjects.Codegen.Generators;
using MetaObjects.IntegrationTests.Runner;
using Xunit;
using Xunit.Abstractions;

namespace MetaObjects.IntegrationTests.Api;

public sealed class ApiContractGeneratedConformanceTest
{
    private readonly ITestOutputHelper _output;

    public ApiContractGeneratedConformanceTest(ITestOutputHelper output)
    {
        _output = output;
    }
    private static readonly Lazy<IReadOnlyList<Dictionary<string, object?>>> SeedRows =
        new(LoadSeedRows);

    [Theory]
    [MemberData(nameof(Scenarios))]
    public Task Api_contract_scenario_generated(string scenarioPath) => Run(scenarioPath, RoutesSort.AllScalars);

    // `new RoutesGenerator { Sort = RoutesSort.Declared }` over the same Author model and seed.
    [Theory]
    [MemberData(nameof(DeclaredSortScenarios))]
    public Task Declared_sort_scenario_generated(string scenarioPath) => Run(scenarioPath, RoutesSort.Declared);

    [Fact]
    public async Task Runtime_screen_against_live_generated_server()
    {
        string? bun = FindBunExecutable();
        if (bun is null)
        {
            if (Environment.GetEnvironmentVariable("MO_RUNTIME_SCREEN_EXPECT") == "1")
                Assert.Fail("MO_RUNTIME_SCREEN_EXPECT=1 but `bun` is not on PATH");
            return;
        }

        string corpusDir = Path.GetDirectoryName(ApiContractCorpusPaths.MetaJson)
            ?? throw new InvalidOperationException("could not resolve corpus directory");
        string repoRoot = Path.GetFullPath(Path.Combine(corpusDir, "..", ".."));
        string script = Path.Combine(repoRoot, "examples", "dynamic-grid", "scripts", "prove-runtime-screen.tsx");
        Assert.True(File.Exists(script), $"missing proof script: {script}");

        await using var pg = await PostgresContainer.StartAsync();
        await using var server = await GeneratedAuthorServerFactory.StartAsync(pg, RoutesSort.AllScalars);
        await server.ApplySeedAsync(SeedRows.Value);

        var psi = new ProcessStartInfo(bun)
        {
            WorkingDirectory = repoRoot,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            UseShellExecute = false,
        };
        psi.ArgumentList.Add("run");
        psi.ArgumentList.Add(script);
        psi.Environment["MO_LIVE_BASE_URL"] = $"{server.BaseUrl}/api";
        psi.Environment["MO_LIVE_BACKEND"] = "csharp";

        using var proc = Process.Start(psi) ?? throw new InvalidOperationException("failed to start bun");
        var stdoutTask = proc.StandardOutput.ReadToEndAsync();
        var stderrTask = proc.StandardError.ReadToEndAsync();
        await proc.WaitForExitAsync();
        string stdout = await stdoutTask;
        string stderr = await stderrTask;
        if (!string.IsNullOrWhiteSpace(stdout))
        {
            _output.WriteLine(stdout.Trim());
            Console.WriteLine(stdout.Trim());
        }
        Assert.True(proc.ExitCode == 0, $"runtime screen proof failed (exit={proc.ExitCode}):\nstdout:\n{stdout}\nstderr:\n{stderr}");
        Assert.Contains("[runtime-screen] backend=csharp ", stdout, StringComparison.Ordinal);
    }

    private static string? FindBunExecutable()
    {
        string? pathEnv = Environment.GetEnvironmentVariable("PATH");
        if (string.IsNullOrEmpty(pathEnv)) return null;
        foreach (string dir in pathEnv.Split(Path.PathSeparator, StringSplitOptions.RemoveEmptyEntries))
        {
            string candidate = Path.Combine(dir, OperatingSystem.IsWindows() ? "bun.exe" : "bun");
            if (File.Exists(candidate)) return candidate;
        }
        return null;
    }

    private static async Task Run(string scenarioPath, RoutesSort sort)
    {
        var scenario = ApiContractScenarioLoader.LoadScenario(scenarioPath);
        await using var pg = await PostgresContainer.StartAsync();
        await using var server = await GeneratedAuthorServerFactory.StartAsync(pg, sort);
        if (scenario.Truncate) await server.TruncateAsync();
        else await server.ApplySeedAsync(SeedRows.Value);

        using var client = new HttpClient { BaseAddress = new Uri(server.BaseUrl) };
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
        Proof.File(scenarioPath);
    }

    public static IEnumerable<object[]> Scenarios() => ScenariosIn(ApiContractCorpusPaths.ScenariosDir);

    public static IEnumerable<object[]> DeclaredSortScenarios() => ScenariosIn(ApiContractCorpusPaths.DeclaredSortScenariosDir);

    private static IEnumerable<object[]> ScenariosIn(string dir) =>
        Directory.EnumerateFiles(dir, "*.yaml", SearchOption.TopDirectoryOnly)
            .OrderBy(p => p, StringComparer.Ordinal)
            .Select(p => new object[] { p });

    private static readonly JsonSerializerOptions JsonOpts = new()
    {
        DefaultIgnoreCondition = System.Text.Json.Serialization.JsonIgnoreCondition.Never,
    };

    private static IReadOnlyList<Dictionary<string, object?>> LoadSeedRows()
    {
        string text = File.ReadAllText(ApiContractCorpusPaths.SeedFile);
        var root = JsonNode.Parse(text) as JsonObject
            ?? throw new InvalidOperationException("seed.json: top-level must be an object");
        var rowsNode = root["rows"] as JsonArray
            ?? throw new InvalidOperationException("seed.json: missing 'rows' array");

        var rows = new List<Dictionary<string, object?>>(rowsNode.Count);
        foreach (var row in rowsNode)
        {
            if (row is not JsonObject obj)
                throw new InvalidOperationException("seed.json: each row must be an object");
            var d = new Dictionary<string, object?>(StringComparer.Ordinal);
            foreach (var kvp in obj) d[kvp.Key] = ToObject(kvp.Value);
            rows.Add(d);
        }
        return rows;
    }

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

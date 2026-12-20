// VerifyRoutesGuardTests — ADR-0066 Amendment 1: `dotnet meta verify` emits the non-failing
// advisory WARN_ROUTES_UNGUARDED when `routes` or `service-routes` is wired and `api.guard` is
// absent from `.metaobjects/config.json`. Explicit `"open"` or `"required"` is silent, and a run
// with neither generator is silent.

using MetaObjects.Cli;
using MetaObjects.Codegen;
using MetaObjects.Codegen.Generators;
using MetaObjects.Config;
using MetaObjects.Meta;
using Xunit;

namespace MetaObjects.Cli.Tests;

public sealed class VerifyRoutesGuardTests : IDisposable
{
    private readonly string _root = Path.Combine(Path.GetTempPath(), "mo-verify-guard-" + Guid.NewGuid().ToString("N"));
    private string MetaDir => Path.Combine(_root, "metaobjects");
    private string OutDir => Path.Combine(_root, "out");

    private const string Model = """
        { "metadata.root": { "package": "acme::shop", "children": [
          { "object.entity": { "name": "Item", "children": [
            { "source.rdb": { "@table": "items" } },
            { "field.long": { "name": "id" } },
            { "field.string": { "name": "name", "@required": true } },
            { "identity.primary": { "name": "pk", "@fields": "id", "@generation": "increment" } }
          ]}},
          { "object.value": { "name": "PingOut", "children": [
            { "field.string": { "name": "ok" } }
          ]}},
          { "api.operational": { "name": "Shop", "children": [
            { "operation.query": { "name": "ping", "@outputRef": "PingOut", "@public": true } }
          ]}}
        ]}}
        """;

    public VerifyRoutesGuardTests()
    {
        Directory.CreateDirectory(MetaDir);
        Directory.CreateDirectory(OutDir);
        File.WriteAllText(Path.Combine(MetaDir, "meta.shop.json"), Model);
    }

    public void Dispose() { try { Directory.Delete(_root, recursive: true); } catch { } }

    private void WriteConfig(string? guardJson)
    {
        Directory.CreateDirectory(Path.Combine(_root, ".metaobjects"));
        var apiBlock = guardJson is null ? "" : $", \"api\": {{ \"guard\": {guardJson} }}";
        File.WriteAllText(
            Path.Combine(_root, ".metaobjects", "config.json"),
            $$"""{ "schema_version": 1{{apiBlock}} }""");
    }

    private VerifyCommand.SubverbResult GenerateAndVerify(string? guardJson, params string[] generators)
    {
        WriteConfig(guardJson);
        var resolved = MetadataLocation.Resolve(MetaDir, _root);
        var load = resolved.Load(strict: true);
        Assert.Empty(load.Errors);

        var genList = GeneratorRegistry.Resolve(generators);
        var outcome = CodegenCli.RunGen(load, OutDir, "Acme.Shop", false, genList, _root);
        Assert.True(outcome.Ok, string.Join("; ", outcome.LoadErrors));

        return VerifyCommand.RunSubverbs(new VerifyCommand.Options
        {
            MetadataDir = MetaDir,
            OutDir = OutDir,
            Namespace = "Acme.Shop",
            Generators = generators,
            Codegen = true,
            Api = resolved.Api ?? ApiSettings.Default,
        });
    }

    [Fact]
    public void Absent_api_guard_with_routes_emits_WARN_ROUTES_UNGUARDED_and_exits_zero()
    {
        var result = GenerateAndVerify(null, "entity", "db-context", "filter-allowlist", "routes");
        Assert.Equal(0, result.ExitCode);
        Assert.Contains(result.Advisories, a => a.Contains(CodegenCli.WARN_ROUTES_UNGUARDED, StringComparison.Ordinal));
    }

    [Fact]
    public void Absent_api_guard_with_service_routes_emits_WARN_ROUTES_UNGUARDED_and_exits_zero()
    {
        var result = GenerateAndVerify(null, "entity", "service", "service-routes");
        Assert.Equal(0, result.ExitCode);
        Assert.Contains(result.Advisories, a => a.Contains(CodegenCli.WARN_ROUTES_UNGUARDED, StringComparison.Ordinal));
    }

    [Fact]
    public void Absent_api_guard_without_routes_or_service_routes_is_silent()
    {
        var result = GenerateAndVerify(null, "entity", "db-context");
        Assert.Equal(0, result.ExitCode);
        Assert.DoesNotContain(result.Advisories, a => a.Contains(CodegenCli.WARN_ROUTES_UNGUARDED, StringComparison.Ordinal));
    }

    [Fact]
    public void Explicit_open_api_guard_is_silent()
    {
        var result = GenerateAndVerify("\"open\"", "entity", "db-context", "filter-allowlist", "routes");
        Assert.Equal(0, result.ExitCode);
        Assert.DoesNotContain(result.Advisories, a => a.Contains(CodegenCli.WARN_ROUTES_UNGUARDED, StringComparison.Ordinal));
    }

    [Fact]
    public void Required_api_guard_is_silent()
    {
        var result = GenerateAndVerify("\"required\"", "entity", "db-context", "filter-allowlist", "service", "routes");
        Assert.Equal(0, result.ExitCode);
        Assert.DoesNotContain(result.Advisories, a => a.Contains(CodegenCli.WARN_ROUTES_UNGUARDED, StringComparison.Ordinal));
    }

    [Fact]
    public void CodegenCli_Run_verify_emits_WARN_ROUTES_UNGUARDED_on_stderr_when_api_guard_absent()
    {
        WriteConfig(null);
        var resolved = MetadataLocation.Resolve(MetaDir, _root);
        var load = resolved.Load(strict: true);
        Assert.Empty(load.Errors);
        IGenerator[] suite = [new EntityGenerator(), new DbContextGenerator(), new FilterAllowlistGenerator(), new RoutesGenerator()];
        var outcome = CodegenCli.RunGen(load, OutDir, "Acme.Shop", false, suite, _root);
        Assert.True(outcome.Ok, string.Join("; ", outcome.LoadErrors));

        var err = new StringWriter();
        var prevErr = Console.Error;
        var prevOut = Console.Out;
        try
        {
            Console.SetError(err);
            Console.SetOut(new StringWriter());
            var exit = CodegenCli.Run(["verify", "--codegen", "--full", MetaDir, "--out", OutDir, "--namespace", "Acme.Shop"], suite);
            Assert.Equal(0, exit);
        }
        finally
        {
            Console.SetError(prevErr);
            Console.SetOut(prevOut);
        }
        Assert.Contains(CodegenCli.WARN_ROUTES_UNGUARDED, err.ToString(), StringComparison.Ordinal);
    }
}

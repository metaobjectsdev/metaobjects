// ADR-0072 section 6: this port refuses to generate data access when the project sets `tenancy`,
// ADR-0074 when it lists `appendOnly` objects, and ADR-0073 when `api.rowCheck` is on.

using MetaObjects.Codegen;
using MetaObjects.Config;
using Xunit;

namespace MetaObjects.Cli.Tests;

public sealed class TenancyRefusalTests : IDisposable
{
    private readonly string _root = Path.Combine(Path.GetTempPath(), "mo-tenancy-" + Guid.NewGuid().ToString("N"));
    private string MetaDir => Path.Combine(_root, "metaobjects");
    private string OutDir => Path.Combine(_root, "out");

    private const string Model = """
        { "metadata.root": { "package": "acme::shop", "children": [
          { "object.entity": { "name": "Item", "children": [
            { "source.rdb": { "@table": "items" } },
            { "field.long": { "name": "id" } },
            { "identity.primary": { "name": "pk", "@fields": "id" } }
          ]}}
        ]}}
        """;

    public TenancyRefusalTests()
    {
        Directory.CreateDirectory(MetaDir);
        Directory.CreateDirectory(Path.Combine(_root, ".metaobjects"));
        File.WriteAllText(Path.Combine(MetaDir, "meta.shop.json"), Model);
        File.WriteAllText(
            Path.Combine(_root, ".metaobjects", "config.json"),
            """
            { "schema_version": 1, "tenancy": { "tenant": "acme::shop::Item" }, "verify": { "tenancy": { "globalKeys": [] } } }
            """);
    }

    public void Dispose() { try { Directory.Delete(_root, recursive: true); } catch { } }

    private CodegenCli.GenOutcome Gen(params string[] generators)
    {
        var load = MetadataLocation.Resolve(MetaDir, _root).Load(strict: true);
        Assert.Empty(load.Errors);
        return CodegenCli.RunGen(load, OutDir, "Acme.Shop", false, GeneratorRegistry.Resolve(generators), _root);
    }

    [Theory]
    [InlineData("db-context")]
    [InlineData("routes")]
    [InlineData("callable")]
    [InlineData("service")]
    [InlineData("service-routes")]
    [InlineData("report-export")]
    public void Refuses_a_data_access_generator_and_writes_nothing(string generator)
    {
        var outcome = Gen("entity", generator);
        Assert.False(outcome.Ok);
        Assert.Contains(outcome.LoadErrors, e => e.Contains("the setting \"tenancy\" in .metaobjects/config.json is not available in C#", StringComparison.Ordinal));
        Assert.False(Directory.Exists(OutDir) && Directory.EnumerateFiles(OutDir, "*", SearchOption.AllDirectories).Any());
    }

    private void Configure(string setting) => File.WriteAllText(
        Path.Combine(_root, ".metaobjects", "config.json"), $$"""{ "schema_version": 1, {{setting}} }""");

    [Fact]
    public void Refuses_removed_append_only_config_key_and_names_the_word()
    {
        Configure("\"appendOnly\": [\"acme::shop::Item\"]");
        var ex = Assert.Throws<MetaObjects.MetaModelException>(() => MetadataLocation.Resolve(MetaDir, _root));
        Assert.Contains("appendOnly", ex.Message, StringComparison.Ordinal);
        Assert.Contains("@appendOnly", ex.Message, StringComparison.Ordinal);
    }

    [Fact]
    public void Refuses_empty_append_only_config_key_and_names_the_word()
    {
        Configure("\"appendOnly\": []");
        var ex = Assert.Throws<MetaObjects.MetaModelException>(() => MetadataLocation.Resolve(MetaDir, _root));
        Assert.Contains("@appendOnly", ex.Message, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("db-context")]
    [InlineData("routes")]
    [InlineData("service")]
    public void Refuses_a_data_access_generator_when_the_row_check_is_on(string generator)
    {
        Configure("\"api\": { \"guard\": \"required\", \"rowCheck\": \"on\" }");
        var outcome = Gen("entity", generator);
        Assert.False(outcome.Ok);
        Assert.Contains(outcome.LoadErrors, e => e.Contains("the setting \"api.rowCheck\" in .metaobjects/config.json is not available in C#", StringComparison.Ordinal));
        Assert.True(Gen("entity").Ok);
    }

    [Fact]
    public void A_row_check_that_is_off_refuses_nothing()
    {
        Configure("\"api\": { \"guard\": \"required\", \"rowCheck\": \"off\" }");
        var outcome = Gen("entity", "db-context");
        Assert.True(outcome.Ok, string.Join("; ", outcome.LoadErrors));
    }

    [Fact]
    public void Still_generates_the_entities()
    {
        var outcome = Gen("entity");
        Assert.True(outcome.Ok, string.Join("; ", outcome.LoadErrors));
        Assert.NotEmpty(Directory.EnumerateFiles(OutDir, "*.cs", SearchOption.AllDirectories));
    }
}

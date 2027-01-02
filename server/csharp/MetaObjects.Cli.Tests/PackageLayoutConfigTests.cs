using System.Text.Json.Nodes;
using MetaObjects.Cli;
using MetaObjects.Codegen;
using MetaObjects.Config;
using MetaObjects.Meta;
using Xunit;

namespace MetaObjects.Cli.Tests;

public sealed class PackageLayoutConfigTests : IDisposable
{
    private readonly string _root = Path.Combine(Path.GetTempPath(), "mo-layout-" + Guid.NewGuid().ToString("N"));

    public PackageLayoutConfigTests() => Directory.CreateDirectory(Path.Combine(_root, ".metaobjects"));
    public void Dispose() { try { Directory.Delete(_root, true); } catch (IOException) { } }

    private NeutralConfig Read(string json)
    {
        File.WriteAllText(Path.Combine(_root, ".metaobjects", "config.json"), json);
        return NeutralConfig.Read(_root, validateNaming: false)!;
    }

    [Fact]
    public void Absent_keys_read_as_the_default_layout_and_the_earlier_namespace_rule()
    {
        var cfg = Read("""{ "schema_version": 1, "csharp": { "namespace": "Acme.Gen" } }""");
        Assert.Equal("flat", cfg.OutputLayout);
        Assert.Equal(PackageNamespaceSetting.Off, cfg.PackageNamespaces);
        var gen = new GenConfig { OutDir = "/tmp", Namespace = "Acme.Gen" }.WithCSharpLayout(cfg);
        Assert.Equal(OutputLayout.Flat, gen.OutputLayout);
        Assert.False(gen.PackageNamespacesFromMetadata);
    }

    [Fact]
    public void The_true_form_binds_each_packaged_type_to_its_package_namespace()
    {
        var cfg = Read("""{ "schema_version": 1, "csharp": { "namespace": "Acme.Gen", "outputLayout": "package", "packageNamespaces": true } }""");
        var gen = new GenConfig { OutDir = "/tmp", Namespace = "Acme.Gen" }.WithCSharpLayout(cfg);
        Assert.Equal(OutputLayout.Package, gen.OutputLayout);
        Assert.True(gen.PackageNamespacesFromMetadata);
    }

    [Fact]
    public void The_map_form_is_an_explicit_package_to_namespace_mapping()
    {
        var cfg = Read("""{ "schema_version": 1, "csharp": { "packageNamespaces": { "acme::alpha": "Acme.Alpha" } } }""");
        var gen = new GenConfig { OutDir = "/tmp", Namespace = "Acme.Gen" }.WithCSharpLayout(cfg);
        Assert.False(gen.PackageNamespacesFromMetadata);
        Assert.Equal("Acme.Alpha", gen.PackageNamespaces["acme::alpha"]);
    }

    [Theory]
    [InlineData("""{ "schema_version": 1, "csharp": { "outputLayout": "tree" } }""")]
    [InlineData("""{ "schema_version": 1, "csharp": { "packageNamespaces": "yes" } }""")]
    [InlineData("""{ "schema_version": 1, "csharp": { "packageNamespaces": { "acme": 3 } } }""")]
    public void A_wrong_shaped_value_is_refused(string json) =>
        Assert.Throws<MetaModelException>(() => Read(json));

    private static JsonObject ExpectedInitConfig(string port)
    {
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        string? fixturePath = null;
        while (dir is not null)
        {
            var candidate = Path.Combine(dir.FullName, "fixtures", "init-config.json");
            if (File.Exists(candidate))
            {
                fixturePath = candidate;
                break;
            }
            dir = dir.Parent;
        }
        Assert.True(fixturePath is not null, "Could not locate fixtures/init-config.json by walking up from " + AppContext.BaseDirectory);
        var spec = JsonNode.Parse(File.ReadAllText(fixturePath!))!.AsObject();
        var expected = spec["shared"]!.DeepClone().AsObject();
        var extra = spec["portSpecific"]?[port]?["extra"]?.AsObject();
        if (extra is not null)
        {
            foreach (var kv in extra)
            {
                Assert.False(expected.ContainsKey(kv.Key), $"portSpecific.{port}.extra overlaps shared key {kv.Key}");
                expected[kv.Key] = kv.Value?.DeepClone();
            }
        }
        return expected;
    }

    [Fact]
    public void Init_writes_the_opt_ins_for_a_new_project_and_leaves_an_existing_config_alone()
    {
        var fresh = Path.Combine(_root, "fresh");
        Directory.CreateDirectory(fresh);
        var lines = InitCommand.Run(fresh);
        Assert.Contains(lines, l => l.Contains(".metaobjects/config.json") && l.Contains("verify.requirements.levels \"required\""));
        var cfg = NeutralConfig.Read(fresh, validateNaming: false)!;
        Assert.Equal("package", cfg.OutputLayout);
        Assert.True(cfg.PackageNamespaces.FromMetadata);
        // The same new-project settings TypeScript `meta init` writes, held to the shared
        // fixtures/init-config.json expectation.
        Assert.True(cfg.MigrateForeignKeyIndexes);
        Assert.Equal(new ApiPagination(50, 1000), cfg.Api.Pagination);
        Assert.Equal(ApiGuardMode.Required, cfg.Api.Guard);
        var actual = JsonNode.Parse(File.ReadAllText(Path.Combine(fresh, ".metaobjects", "config.json")))!.AsObject();
        var expected = ExpectedInitConfig("csharp");
        Assert.True(
            JsonNode.DeepEquals(expected, actual),
            $"C# init config differs from fixtures/init-config.json.\nExpected:\n{expected.ToJsonString()}\nActual:\n{actual.ToJsonString()}");

        File.WriteAllText(Path.Combine(fresh, ".metaobjects", "config.json"), "{ \"schema_version\": 1 }");
        InitCommand.Run(fresh);
        Assert.Equal("{ \"schema_version\": 1 }", File.ReadAllText(Path.Combine(fresh, ".metaobjects", "config.json")));
    }

    [Fact]
    public void A_new_project_passes_its_own_verify_command_as_scaffolded()
    {
        var fresh = Path.Combine(_root, "fresh-verify");
        Directory.CreateDirectory(fresh);
        InitCommand.Run(fresh);
        var templates = Path.Combine(fresh, "templates");
        Directory.CreateDirectory(templates);

        var (exitCode, stdout, stderr) = CliProcess.Run(fresh, "verify", "--templates", "--prompts", templates);

        Assert.True(exitCode == 0, $"exit={exitCode}\nstdout={stdout}\nstderr={stderr}");
    }
}

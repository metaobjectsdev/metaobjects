using Xunit;

namespace MetaObjects.Cli.Tests;

/// <summary>
/// <c>verify.requirements.levels</c>, <c>levelOne</c> and <c>answered</c> at the command line (ADR-0057
/// Amendment 3): <c>dotnet meta gen</c> writes, deletes and touches nothing while the requirement gate
/// reports an error, and with none of the three set <c>gen</c> does not ask it.
/// </summary>
[Collection(OwnedRunnerCollection.Name)]
public sealed class GenRequirementSettingsTests : IDisposable
{
    private static readonly string[] Generators = ["entity", "names"];

    private readonly string _tmp = Directory.CreateTempSubdirectory("mo-gen-requirement-settings-").FullName;

    public void Dispose() => Directory.Delete(_tmp, recursive: true);

    private void Model(int? level, string extraField = "title")
    {
        Directory.CreateDirectory(Path.Combine(_tmp, "metaobjects"));
        File.WriteAllText(Path.Combine(_tmp, "metaobjects", "meta.shop.yaml"), $$"""
            metadata:
              package: acme::shop
              children:
                - object.entity:
                    name: Order
                    children:
                      - source.rdb: { table: orders }
                      - field.long: { name: id }
                      - field.string: { name: {{extraField}} }
                      - identity.primary: { name: pk, fields: [id] }
                - object.entity:
                    name: Customer
                    children:
                      - source.rdb: { table: customers }
                      - field.long: { name: id }
                      - identity.primary: { name: pk, fields: [id] }
            """ + (level is null ? "" : $"""

                - requirement.functional:
                    name: Shop
                    level: {level}
                    status: planned
                    statement: Customers buy from the shop.
                    counterexample: A customer cannot place an order.
            """));
    }

    private void Settings(string? requirements)
    {
        Directory.CreateDirectory(Path.Combine(_tmp, ".metaobjects"));
        var verify = requirements is null ? "" : ", \"verify\": { \"requirements\": " + requirements + " }";
        File.WriteAllText(Path.Combine(_tmp, ".metaobjects", "config.json"), "{ \"schema_version\": 1" + verify + " }");
    }

    private (int ExitCode, string Stdout, string Stderr) Gen(params string[] extra) =>
        OwnedRunner.Run(_tmp, Generators, ["gen", "--out", "Generated", "--namespace", "Acme.Shop", .. extra]);

    private Dictionary<string, (DateTime, string)> Snapshot() =>
        Directory.GetFiles(_tmp, "*", SearchOption.AllDirectories)
            .ToDictionary(f => f, f => (File.GetLastWriteTimeUtc(f), File.ReadAllText(f)));

    [Fact]
    public void A_broken_rule_stops_gen_and_every_file_stays_as_it_was()
    {
        Settings("""{ "levels": "required" }""");
        Model(level: 1);
        var first = Gen();
        Assert.True(first.ExitCode == 0, first.Stdout + first.Stderr);

        Model(level: 2, extraField: "reference");
        var before = Snapshot();
        foreach (var extra in new string[][] { [], ["--entities", "Customer"], ["--force"] })
        {
            var (exitCode, _, stderr) = Gen(extra);
            Assert.Equal(1, exitCode);
            Assert.Contains("  ERR_REQUIREMENT_NO_LEVEL_ONE [Shop]: is level 2 and has no parent.", stderr);
            Assert.Contains("dotnet meta gen — requirements: 1 error(s), no file was written.", stderr);
            Assert.Equal(before, Snapshot());
        }

        // Nothing is stuck: the repaired model generates, the changed entity included.
        Model(level: 1, extraField: "reference");
        Assert.Equal(0, Gen().ExitCode);
        Assert.NotEqual(before, Snapshot());
    }

    [Theory]
    [InlineData(null)]
    [InlineData("""{ "levels": "optional" }""")]
    [InlineData("""{ "answered": [] }""")]
    public void With_no_setting_on_the_same_model_generates(string? requirements)
    {
        Settings(requirements);
        Model(level: 2);
        var (exitCode, _, stderr) = Gen();
        Assert.Equal(0, exitCode);
        Assert.DoesNotContain("ERR_REQUIREMENT", stderr);
    }

    [Fact]
    public void A_required_test_result_does_not_stop_gen()
    {
        Settings("""{ "levels": "required", "verified": "required" }""");
        Model(level: 1);
        Assert.Equal(0, Gen().ExitCode);
    }

    [Fact]
    public void A_listed_package_fails_both_commands_when_no_requirement_loaded_at_all()
    {
        Settings(null);
        Model(level: null);
        Directory.CreateDirectory(Path.Combine(_tmp, "templates"));
        string[] verify = ["verify", "--templates", "--prompts", "templates"];
        Assert.Equal(0, Gen().ExitCode);
        Assert.Equal(0, CliProcess.Run(_tmp, verify).ExitCode);

        Settings("""{ "answered": ["acme::defaults"] }""");
        const string finding = "  ERR_REQUIREMENT_UNANSWERED: verify.requirements.answered lists package 'acme::defaults'";
        var gen = Gen();
        Assert.Equal(1, gen.ExitCode);
        Assert.Contains(finding, gen.Stderr);
        var (exitCode, stdout, stderr) = CliProcess.Run(_tmp, verify);
        Assert.Equal(1, exitCode);
        Assert.Contains(finding, stdout + stderr);
    }

    [Theory]
    [InlineData("levels", "\"yes\"")]
    [InlineData("levelOne", "-1")]
    [InlineData("answered", "[\"\"]")]
    public void A_wrong_value_stops_gen_and_names_the_key(string key, string value)
    {
        Settings($"{{ \"{key}\": {value} }}");
        Model(level: 1);
        var (exitCode, stdout, stderr) = Gen();
        Assert.NotEqual(0, exitCode);
        Assert.Contains($"verify.requirements.{key}", stdout + stderr);
    }
}

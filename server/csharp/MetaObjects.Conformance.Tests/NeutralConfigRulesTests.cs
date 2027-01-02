using System.IO;
using MetaObjects.Config;
using Xunit;

namespace MetaObjects.Conformance.Tests;

/// <summary>
/// ADR-0066 — the <c>rules</c> and <c>verify</c> blocks of <c>config.json</c>. An absent key takes
/// its default, which behaves as before the blocks existed; a mistake is refused rather than
/// silently defaulted, because a defaulted typo would change what <c>verify</c> reports.
/// </summary>
public sealed class NeutralConfigRulesTests
{
    private static RulesSettings Read(string extraJson)
    {
        var dir = Path.Combine(Path.GetTempPath(), "neutral-config-rules-" + System.Guid.NewGuid().ToString("N"));
        var cfgDir = Path.Combine(dir, ".metaobjects");
        Directory.CreateDirectory(cfgDir);
        var comma = extraJson.Length == 0 ? "" : ", ";
        File.WriteAllText(Path.Combine(cfgDir, "config.json"), "{ \"schema_version\": 1" + comma + extraJson + " }");
        try
        {
            return NeutralConfig.Read(dir)!.Rules;
        }
        finally
        {
            Directory.Delete(dir, recursive: true);
        }
    }

    [Fact]
    public void AbsentKeys_TakeTheDefaults()
    {
        Assert.Equal(new RulesSettings("derive", "initial", "unclaimed", "warn", "warn"), Read(""));
    }

    [Fact]
    public void EveryKey_IsRead()
    {
        var settings = Read("""
            "rules": { "permissions": { "names": "require" }, "lifecycle": { "create": "any", "commands": "none" } },
            "verify": { "handEdits": "fail", "lifecycle": { "unreachable": "error" }, "requirements": { "missing": "off" } }
            """);
        Assert.Equal(new RulesSettings("require", "any", "none", "error", "off"), settings);
    }

    [Fact]
    public void TheRequirementRules_AreOffWhenAbsent()
    {
        var settings = Read("");
        Assert.Equal("optional", settings.RequirementsLevels);
        Assert.Null(settings.RequirementsLevelOne);
        Assert.Empty(settings.RequirementsAnswered);
        Assert.False(settings.RefusesBeforeGenerating);
        Assert.False(Read("""
            "verify": { "requirements": { "levels": "optional", "answered": [] } }
            """).RefusesBeforeGenerating);
    }

    [Theory]
    [InlineData("1", 1)]
    [InlineData("1.0", 1)]
    [InlineData("0", 0)]
    public void TheRequirementRules_AreRead(string levelOne, long expected)
    {
        var settings = Read($$"""
            "verify": { "requirements": { "levels": "required", "levelOne": {{levelOne}}, "answered": ["acme::defaults", "metaobjects::iam"] } }
            """);
        Assert.Equal("required", settings.RequirementsLevels);
        Assert.Equal(expected, settings.RequirementsLevelOne);
        Assert.Equal(["acme::defaults", "metaobjects::iam"], settings.RequirementsAnswered);
        Assert.True(settings.RefusesBeforeGenerating);
    }

    [Theory]
    [InlineData("levels", "\"yes\"")]
    [InlineData("levels", "true")]
    [InlineData("levelOne", "-1")]
    [InlineData("levelOne", "1.5")]
    [InlineData("levelOne", "\"1\"")]
    [InlineData("levelOne", "true")]
    [InlineData("levelOne", "null")]
    [InlineData("answered", "\"acme::defaults\"")]
    [InlineData("answered", "[\"\"]")]
    [InlineData("answered", "[1]")]
    public void AWrongRequirementRule_IsRefusedNamingItsKey(string key, string value)
    {
        var ex = Assert.Throws<MetaModelException>(() => Read($$"""
            "verify": { "requirements": { "{{key}}": {{value}} } }
            """));
        Assert.Equal(ErrorCode.ERR_BAD_ATTR_VALUE, ex.Code);
        Assert.Contains($"\"verify.requirements.{key}\"", ex.Message);
    }

    [Theory]
    [InlineData("""
        "rules": { "permission": { "names": "advise" } }
        """)]
    [InlineData("""
        "rules": { "lifecycle": { "initial": "any" } }
        """)]
    [InlineData("""
        "rules": { "permissions": { "names": "strict" } }
        """)]
    [InlineData("""
        "rules": { "lifecycle": { "commands": true } }
        """)]
    [InlineData("""
        "rules": "advise"
        """)]
    [InlineData("""
        "verify": { "lifecycle": { "unreachable": "fail" } }
        """)]
    [InlineData("""
        "verify": { "lifecycles": {} }
        """)]
    [InlineData("""
        "verify": { "handEdits": "warn" }
        """)]
    [InlineData("""
        "verify": { "requirements": { "missing": "error" } }
        """)]
    [InlineData("""
        "verify": { "requirements": { "unknown": "warn" } }
        """)]
    [InlineData("""
        "verify": { "requirements": "off" }
        """)]
    public void AMistake_IsRefusedNotDefaulted(string extraJson)
    {
        var ex = Assert.Throws<MetaModelException>(() => Read(extraJson));
        Assert.Equal(ErrorCode.ERR_BAD_ATTR_VALUE, ex.Code);
    }
}

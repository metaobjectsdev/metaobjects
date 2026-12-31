using Xunit;

namespace MetaObjects.Cli.Tests;

public class UnexpectedFaultTests
{
    private const string ExpectedNotice =
        "This looks like a fault in MetaObjects, not in your model. Your agent can prepare a report for you to read. Nothing is sent without your yes.";

    private const string Section1Rule =
        "**When MetaObjects itself is at fault.** You found a fault or a gap in MetaObjects, not in this project. First get this project's own work going again. Then:\n\n" +
        "1. Check that it still happens in the newest version, and that no open issue has it already: https://github.com/metaobjectsdev/metaobjects/issues\n" +
        "2. Make the smallest made-up example that shows it. Use no code, names, data, paths or addresses from this project.\n" +
        "3. Show your person the exact text you would send. Say that it will be public and sent from their GitHub account. Ask: \"May I send this to the MetaObjects project?\"\n" +
        "4. Send it only after a clear yes to that text: an issue, or a pull request if you also have a tested fix. Silence, a general \"go on\", or a yes to something else is not a yes. If the text changes, show it again.\n\n" +
        "Ask once for each fault. After a no, send nothing and do not raise that fault again. If your person says never to ask, write that in this project's agent instructions and follow it.\n\n" +
        "A security fault never goes in a public issue. Prepare it the same way, and after the yes send it privately: https://github.com/metaobjectsdev/metaobjects/security/advisories/new\n\n" +
        "Without a yes, do not open, comment, fork or push anything, even when you are signed in and able to.";

    [Fact]
    public void UnexpectedException_PrintsSection2Notice_AndReturnsOne()
    {
        var err = new StringWriter();
        int code = UnexpectedFault.Run(() => throw new InvalidOperationException("internal bug"), err);
        Assert.Equal(1, code);
        Assert.Contains("internal bug", err.ToString());
        Assert.Contains(ExpectedNotice, err.ToString());
    }

    [Fact]
    public void ModelMistake_DoesNotPrintSection2Notice()
    {
        var err = new StringWriter();
        Assert.Throws<MetaModelException>(() =>
            UnexpectedFault.Run(() => throw new MetaModelException("bad model", ErrorCode.ERR_UNKNOWN_TYPE), err));
        Assert.DoesNotContain(ExpectedNotice, err.ToString());
    }

    [Fact]
    public void CliModelMistake_AndMissingSetting_DoNotPrintSection2Notice()
    {
        var dir = Path.Combine(Path.GetTempPath(), $"mo-cs-fault-{Guid.NewGuid():N}");
        Directory.CreateDirectory(Path.Combine(dir, "metaobjects"));
        try
        {
            // Missing setting / generator list
            var missing = CliProcess.Run(dir, "gen");
            Assert.NotEqual(0, missing.ExitCode);
            Assert.DoesNotContain(ExpectedNotice, missing.Stderr);

            // Broken metadata model
            File.WriteAllText(
                Path.Combine(dir, "metaobjects", "meta.broken.json"),
                """{"metadata.root":{"package":"acme::broken","children":[{"object.entity":{"name":"Thing","children":[{"field.bogus":{"name":"x"}}]}}]}}""");
            var broken = CliProcess.Run(dir, "fmt");
            Assert.NotEqual(0, broken.ExitCode);
            Assert.DoesNotContain(ExpectedNotice, broken.Stderr);
        }
        finally
        {
            Directory.Delete(dir, true);
        }
    }

    [Fact]
    public void AgentDocs_InstallsSection1Rule()
    {
        var dir = Path.Combine(Path.GetTempPath(), $"mo-cs-rule-{Guid.NewGuid():N}");
        Directory.CreateDirectory(dir);
        try
        {
            var outBuf = new StringWriter();
            var errBuf = new StringWriter();
            int code = AgentDocsCommand.Execute(["--out", dir, "--no-wire-root"], outBuf, errBuf);
            Assert.Equal(0, code);
            var agents = File.ReadAllText(Path.Combine(dir, ".metaobjects", "AGENTS.md")).Replace("\r\n", "\n");
            Assert.Contains(Section1Rule, agents);
        }
        finally
        {
            Directory.Delete(dir, true);
        }
    }
}

using Xunit;

namespace MetaObjects.Cli.Tests;

/// <summary>
/// <c>dotnet meta verify</c> — the model-rules gate, end to end (round 2 call 16(a); the systems rules of
/// ADR-0070 Amendment 5). Drives the BUILT CLI, so this proves the wiring: what is printed, where, and what
/// reaches the exit code. The hook's contract is gated cross-port by <c>ModelRulesConformanceTests</c>, the
/// rules' codes and paths by <c>SystemsRulesConformanceTests</c>.
/// </summary>
[Collection(OwnedRunnerCollection.Name)]
public sealed class VerifyModelRulesTests : IDisposable
{
    private readonly string _tmp = Directory.CreateTempSubdirectory("mo-verify-model-rules-").FullName;

    public void Dispose()
    {
        try { Directory.Delete(_tmp, recursive: true); } catch { /* best effort */ }
    }

    private static string Model(string schedule, bool maintain = true) => $$"""
        metadata:
          package: acme
          children:
            - system.software:
                name: Parcels
                children:
                  - resource.rdb:
                      name: db
                      schemas: [reporting]
                  - resource.objectStore:
                      name: drops
                      carries: [Feed]
                  - role.service:
                      name: exporter
                      children:
                        - grant.rdb:
                            resource: db
                            schema: reporting
                            access: read{{(maintain ? "\n                    maintain: true" : "")}}
                  - app.job:
                      name: feedJob
                      runsAs: exporter
                      schedule: "{{schedule}}"
                      extracts: Line
                      provides: [Feed]
            - object.value:
                name: Row
                children:
                  - field.string: { name: code }
            - object.projection:
                name: Line
                children:
                  - source.rdb:
                      resource: Parcels.db
                      schema: reporting
                      kind: materializedView
                      materializedView: line
                  - field.string: { name: code }
            - api.batch:
                name: Feed
                children:
                  - operation.export:
                      name: lines
                      outputRef: Row
                      frequency: daily
                      availableBy: "03:00"
                      children:
                        - binding.file:
                            transport: sftp
                            path: lines/
                            fileName: "lines-{date}.csv"
                            format: csv
        """;

    private string[] Project(string yaml)
    {
        var model = Path.Combine(_tmp, "model");
        Directory.CreateDirectory(model);
        File.WriteAllText(Path.Combine(model, "meta.parcels.yaml"), yaml);
        var templates = Path.Combine(_tmp, "templates");
        Directory.CreateDirectory(templates);
        return ["verify", model, "--templates", "--prompts", templates];
    }

    private static List<string> Lines(string stderr) =>
        stderr.Split('\n', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries).ToList();

    [Fact]
    public void A_model_that_keeps_its_promises_prints_the_summary_and_passes()
    {
        var (exitCode, _, stderr) = CliProcess.Run(_tmp, Project(Model("0 2 * * *")));

        Assert.True(exitCode == 0, $"exit={exitCode}\nstderr={stderr}");
        Assert.Equal(["dotnet meta verify — model rules: 8 rule(s) from 3 provider(s)."],
            Lines(stderr).Where(l => l.Contains("model rules")).ToList());
        Assert.DoesNotContain("ERR_", stderr);
    }

    [Fact]
    public void A_broken_promise_is_an_error_that_fails_the_run()
    {
        var (exitCode, _, stderr) = CliProcess.Run(_tmp, Project(Model("0 4 * * *")));

        Assert.True(exitCode == 1, $"exit={exitCode}\nstderr={stderr}");
        var lines = Lines(stderr);
        Assert.Contains(
            "ERR_SCHEDULE_BREAKS_PROMISE [acme::Parcels.feedJob]: job \"acme::Parcels.feedJob\" runs on \"0 4 * * *\", and export " +
            "\"acme::Feed.lines\" promises a file daily, by 03:00 UTC: it does not run by 03:00 every day. Change the schedule or the promise.",
            lines);
        Assert.Equal("dotnet meta verify — model rules: 1 error(s).", lines[^1]);
    }

    [Fact]
    public void Advice_alone_prints_its_line_and_leaves_the_exit_code_at_0()
    {
        var (exitCode, _, stderr) = CliProcess.Run(_tmp, Project(Model("0 2 * * *", maintain: false)));

        Assert.True(exitCode == 0, $"exit={exitCode}\nstderr={stderr}");
        Assert.Contains(Lines(stderr), l => l.StartsWith("WARN_MATVIEW_NEVER_REFRESHED [acme::Parcels.feedJob]: ", StringComparison.Ordinal));
        Assert.DoesNotContain("model rules: 1 error(s)", stderr);
    }

    [Fact]
    public void Warn_credential_by_view_advises_on_view_password_without_secret_and_exits_0()
    {
        const string yaml = """
            metadata:
              package: acme::auth
              children:
                - object.entity:
                    name: Account
                    children:
                      - field.long: { name: id }
                      - field.string:
                          name: legacyPin
                          children:
                            - view.password: {}
                      - field.string:
                          name: migratedPin
                          secret: true
                          children:
                            - view.password: {}
                      - field.string: { name: apiKey, secret: true }
                      - identity.primary: { name: id, fields: [id] }
                - object.value:
                    name: Grant
                    children:
                      - field.string:
                          name: code
                          children:
                            - view.password: {}
            """;
        var (exitCode, _, stderr) = CliProcess.Run(_tmp, Project(yaml));

        Assert.True(exitCode == 0, $"exit={exitCode}\nstderr={stderr}");
        Assert.Contains(
            "WARN_CREDENTIAL_BY_VIEW [acme::auth::Grant.code]: field \"code\" of value object \"Grant\" uses " +
            "view.password, but its value IS sent: a value object goes into an answer whole, and view.password only " +
            "masks the form input. Move the secret to the entity, as a field of its own, and mark it @secret: true.",
            Lines(stderr));
        Assert.Contains(
            "WARN_CREDENTIAL_BY_VIEW [acme::auth::Account.legacyPin]: field \"legacyPin\" uses " +
            "view.password without @secret: true. Marking a credential through a UI view is deprecated " +
            "and will stop hiding the field at the next major; add @secret: true in the model file and re-run `dotnet meta verify`.",
            Lines(stderr));
        Assert.DoesNotContain("meta upgrade", stderr);
        Assert.DoesNotContain("migratedPin", stderr);
        Assert.DoesNotContain("apiKey", stderr);
    }

    [Fact]
    public void Model_rule_warnings_replace_upgrade_hint()
    {
        const string yaml = """
            metadata:
              package: acme::auth
              children:
                - object.entity:
                    name: Account
                    children:
                      - field.long: { name: id }
                      - field.string:
                          name: legacyPin
                          children:
                            - view.password: {}
                      - field.timestamp: { name: createdAt, default: "now()" }
                      - identity.primary: { name: pk, fields: [id] }
            """;

        var (exitCode, _, stderr) = CliProcess.Run(_tmp, Project(yaml));

        Assert.True(exitCode == 0, $"exit={exitCode}\nstderr={stderr}");
        var lines = Lines(stderr);
        var defaultWarns = lines.Where(l => l.StartsWith("WARN_DEFAULT_IS_EXPRESSION [", StringComparison.Ordinal)).ToList();
        var credWarns = lines.Where(l => l.StartsWith("WARN_CREDENTIAL_BY_VIEW [", StringComparison.Ordinal)).ToList();

        Assert.Single(defaultWarns);
        Assert.Single(credWarns);
        Assert.Contains("in the model file and re-run `dotnet meta verify`", defaultWarns[0]);
        Assert.Contains("in the model file and re-run `dotnet meta verify`", credWarns[0]);
        Assert.DoesNotContain("meta upgrade", stderr);
    }
}

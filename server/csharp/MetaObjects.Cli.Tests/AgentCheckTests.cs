// The end-of-turn check for Claude Code: the shared cases of fixtures/agent-check-conformance/,
// the switch through the real command, and the check end to end on a small generated project.

using System.Text.Json;
using System.Text.Json.Nodes;
using Xunit;

namespace MetaObjects.Cli.Tests;

public sealed class AgentCheckTests : IDisposable
{
    private readonly string _root = Path.Combine(Path.GetTempPath(), "meta-agent-check-" + Guid.NewGuid().ToString("N"));

    public AgentCheckTests() => Directory.CreateDirectory(_root);
    public void Dispose() { try { Directory.Delete(_root, recursive: true); } catch { } }

    private static string RepoRoot()
    {
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        while (dir is not null && !Directory.Exists(Path.Combine(dir.FullName, "fixtures", "agent-check-conformance")))
            dir = dir.Parent;
        return dir?.FullName ?? throw new InvalidOperationException("could not locate the repo root");
    }

    private static JsonNode Fixture(string name) =>
        JsonNode.Parse(File.ReadAllText(Path.Combine(RepoRoot(), "fixtures", "agent-check-conformance", name)))!;

    public static TheoryData<string> SettingsCases() => Names("settings.json");
    public static TheoryData<string> DecisionCases() => Names("decisions.json");

    private static TheoryData<string> Names(string file)
    {
        var data = new TheoryData<string>();
        foreach (var c in Fixture(file)["cases"]!.AsArray()) data.Add((string)c!["name"]!);
        return data;
    }

    private static JsonNode Case(JsonNode fixture, string name) =>
        fixture["cases"]!.AsArray().Single(c => (string)c!["name"]! == name)!;

    [Theory]
    [MemberData(nameof(SettingsCases))]
    public void The_switch_matches_the_shared_cases(string name)
    {
        var fixture = Fixture("settings.json");
        var c = Case(fixture, name);
        var edit = AgentCheck.EditSettings(
            (string?)c["before"], (string)c["to"]! == "on", (string)fixture["command"]!, (string)fixture["marker"]!);

        var expect = c["expect"]!;
        if (expect is JsonObject o)
        {
            Assert.False(edit.Refused);
            Assert.Equal((string)o["write"]!, edit.Write);
        }
        else
        {
            Assert.Null(edit.Write);
            Assert.Equal((string)expect! == "refused", edit.Refused);
        }
        Proof.Case($"agent-check-conformance/settings#{name}");
    }

    [Theory]
    [MemberData(nameof(DecisionCases))]
    public void The_decision_matches_the_shared_cases(string name)
    {
        var json = new JsonSerializerOptions
        {
            PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
            DefaultIgnoreCondition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull,
        };
        var fixture = Fixture("decisions.json");
        var c = Case(fixture, name);
        var state = c["state"].Deserialize<AgentCheck.State>(json)!;
        var now = c["now"].Deserialize<AgentCheck.Now>(json)!;

        if (c["verdict"] is not { } v)
        {
            Assert.False(AgentCheck.NeedsCheck(state, now));
            Assert.Null(c["expect"]);
            Proof.Case($"agent-check-conformance/decisions#{name}");
            return;
        }
        Assert.True(AgentCheck.NeedsCheck(state, now));
        var kind = (string)v["kind"]! switch
        {
            "clean" => AgentCheck.Kind.Clean,
            "wrong" => AgentCheck.Kind.Wrong,
            "could-not-check" => AgentCheck.Kind.CouldNotCheck,
            var other => throw new InvalidOperationException(other),
        };
        var result = AgentCheck.Decide(state, now, new AgentCheck.Verdict(kind, (string?)v["text"] ?? ""),
            (string)fixture["commands"]!["gen"]!, (string)fixture["commands"]!["verify"]!);

        var expect = c["expect"]!;
        var actualState = JsonSerializer.SerializeToNode(result.State, json);
        Assert.True(JsonNode.DeepEquals(expect["state"], actualState), $"state: {actualState}");
        Assert.True(JsonNode.DeepEquals(expect["output"], result.Output), $"output: {result.Output}");
        Proof.Case($"agent-check-conformance/decisions#{name}");
    }

    [Fact]
    public void A_long_failure_is_cut()
    {
        Assert.Equal("abc", AgentCheck.CutText("abc"));
        Assert.EndsWith("\n... (more; run the command to see it all)", AgentCheck.CutText(new string('x', 7000)));
    }

    // -- the switch through the real command ----------------------------------

    private string Settings => Path.Combine(_root, ".claude", "settings.json");

    [Fact]
    public void Agent_docs_switches_the_check_on_and_off()
    {
        var on = CliProcess.Run(_root, "agent-docs", "--end-of-turn-check", "on");
        Assert.True(on.ExitCode == 0, on.Stderr);
        Assert.Contains("End-of-turn check for Claude Code: on (.claude/settings.json).", on.Stdout);
        Assert.Contains("\"command\": \"cd \\\"$CLAUDE_PROJECT_DIR\\\" && dotnet meta agent-check || exit 1\"",
            File.ReadAllText(Settings));
        Assert.Contains(".gen-state/*", File.ReadAllText(Path.Combine(_root, ".metaobjects", ".gitignore")));

        var off = CliProcess.Run(_root, "agent-docs", "--end-of-turn-check", "off");
        Assert.True(off.ExitCode == 0, off.Stderr);
        Assert.Equal("{}\n", File.ReadAllText(Settings));
    }

    [Fact]
    public void A_refused_settings_file_is_left_alone_with_the_entry_to_add()
    {
        Directory.CreateDirectory(Path.GetDirectoryName(Settings)!);
        File.WriteAllText(Settings, "{ // mine\n}");
        var run = CliProcess.Run(_root, "agent-docs", "--end-of-turn-check", "on");
        Assert.Equal(1, run.ExitCode);
        Assert.Contains("Add this to it by hand:", run.Stderr);
        Assert.Contains("dotnet meta agent-check || exit 1", run.Stderr);
        Assert.Equal("{ // mine\n}", File.ReadAllText(Settings));
    }

    [Fact]
    public void Without_the_flag_the_settings_file_is_not_touched_or_read()
    {
        var plain = CliProcess.Run(_root, "agent-docs");
        Assert.True(plain.ExitCode == 0, plain.Stderr);
        Assert.False(File.Exists(Settings));

        if (OperatingSystem.IsWindows()) return;
        Directory.CreateDirectory(Path.GetDirectoryName(Settings)!);
        File.WriteAllText(Settings, "not json");
        File.SetUnixFileMode(Settings, UnixFileMode.None); // any read of it would fail the run
        var again = CliProcess.Run(_root, "agent-docs");
        Assert.True(again.ExitCode == 0, again.Stderr);
        File.SetUnixFileMode(Settings, UnixFileMode.UserRead | UnixFileMode.UserWrite);
        Assert.Equal("not json", File.ReadAllText(Settings));
    }

    [Theory]
    [InlineData("agent-docs", "--end-of-turn-check", "keep")]
    [InlineData("agent-docs", "--end-of-turn-check")]
    [InlineData("agent-check", "--now")]
    [InlineData("verify", "--detailed-exitcode")]
    public void A_bad_flag_is_a_usage_error(params string[] args)
    {
        Assert.Equal(2, CliProcess.Run(_root, args).ExitCode);
        Assert.False(File.Exists(Settings));
    }

    [Fact]
    public void An_unreadable_event_is_one_line_and_exit_0()
    {
        var run = CliProcess.Start(_root, new Dictionary<string, string>(), "not json", "agent-check");
        Assert.Equal(0, run.ExitCode);
        Assert.StartsWith("{\"systemMessage\":\"MetaObjects check skipped: ", run.Stdout);
    }

    // -- end to end -----------------------------------------------------------

    private static readonly Dictionary<string, string> NoBuildServers = new()
    {
        ["MSBUILDDISABLENODEREUSE"] = "1",
        ["DOTNET_CLI_USE_MSBUILD_SERVER"] = "0",
        ["UseSharedCompilation"] = "false",
    };

    private const string Model = """
        { "metadata.root": { "package": "acme", "children": [
          { "object.entity": { "name": "Widget", "children": [
            { "source.rdb": { "@table": "widgets" } },
            { "field.uuid":   { "name": "id", "@required": true } },
            { "field.string": { "name": "label", "@required": true, "@maxLength": 80 } },
            { "identity.primary": { "name": "pk", "@fields": "id", "@generation": "uuid" } }
          ]}}
        ]}}
        """;

    /// <summary>The object the check printed, or null when it said nothing.</summary>
    private JsonNode? Check(string session)
    {
        var stdin = new JsonObject { ["session_id"] = session, ["cwd"] = _root }.ToJsonString();
        var run = CliProcess.Start(_root, NoBuildServers, stdin, "agent-check");
        Assert.Equal(0, run.ExitCode);
        return run.Stdout.Trim().Length == 0 ? null : JsonNode.Parse(run.Stdout);
    }

    private int Verify(params string[] extra) =>
        CliProcess.RunWithEnvironment(_root, NoBuildServers, ["verify", "--codegen", .. extra]).ExitCode;

    [Fact]
    public void The_check_on_a_generated_project()
    {
        var modelPath = Path.Combine(_root, "metaobjects", "meta.acme.json");
        Directory.CreateDirectory(Path.GetDirectoryName(modelPath)!);
        File.WriteAllText(modelPath, Model);
        Directory.CreateDirectory(Path.Combine(_root, ".metaobjects"));
        File.WriteAllText(Path.Combine(_root, ".metaobjects", "config.json"),
            """{ "schema_version": 1, "sources": [], "csharp": { "outDir": "out" } }""");
        Assert.Equal(0, EjectCommand.Run(["entity"], _root, force: false).ExitCode);
        var csproj = Path.Combine(_root, "codegen", "Codegen.csproj");
        var codegen = Path.Combine(RepoRoot(), "server", "csharp", "MetaObjects.Codegen", "MetaObjects.Codegen.csproj");
        File.WriteAllText(csproj, System.Text.RegularExpressions.Regex.Replace(
            File.ReadAllText(csproj), "<PackageReference Include=\"MetaObjects.Codegen\"[^/]*/>",
            $"<ProjectReference Include=\"{codegen}\" />"));

        var gen = CliProcess.RunWithEnvironment(_root, NoBuildServers, "gen");
        Assert.True(gen.ExitCode == 0, gen.Stdout + gen.Stderr);
        var generated = Path.Combine(_root, "out", "acme", "Widget.g.cs");
        if (!File.Exists(generated))
            generated = Directory.GetFiles(Path.Combine(_root, "out"), "Widget.g.cs", SearchOption.AllDirectories).Single();
        var clean = File.ReadAllText(generated);

        // Clean is silent, and unchanged does not run verify: the state is not rewritten.
        Assert.Null(Check("one"));
        var statePath = Path.Combine(_root, ".metaobjects", ".gen-state", "agent-check-csharp.json");
        var state = JsonNode.Parse(File.ReadAllText(statePath))!.AsObject();
        Assert.NotNull(state["clean"]);
        state["untouched"] = true;
        File.WriteAllText(statePath, state.ToJsonString());
        Assert.Null(Check("one"));
        Assert.Contains("untouched", File.ReadAllText(statePath));

        // A hand edit is handed back once; the same failure again is one line.
        File.WriteAllText(generated, clean + "// by hand\n");
        Assert.Equal(1, Verify());
        Assert.Equal(3, Verify("--detailed-exitcode"));
        var blocked = Check("one");
        Assert.Equal("block", (string?)blocked?["decision"]);
        Assert.Contains("Widget.g.cs", (string)blocked!["reason"]!);
        Assert.DoesNotContain("WARN_", (string)blocked["reason"]!);
        // The next stop: one line, and after that nothing until something changes.
        Assert.Contains("still fails", (string)Check("one")!["systemMessage"]!);
        Assert.Null(Check("one"));

        // Out-of-date code: the model moved and gen did not run.
        File.WriteAllText(generated, clean);
        File.WriteAllText(modelPath, Model.Replace("\"@maxLength\": 80", "\"@maxLength\": 90"));
        var stale = Check("two");
        Assert.Equal("block", (string?)stale?["decision"]);
        Assert.Contains("Widget.g.cs", (string)stale!["reason"]!);

        // A model that loads and that a generator refuses: both entities are written to one file.
        File.WriteAllText(modelPath, Model.Replace(
            "{ \"object.entity\": { \"name\": \"Widget\"",
            "{ \"object.entity\": { \"name\": \"widget\", \"children\": [ { \"field.uuid\": { \"name\": \"id\" } } ]}},\n" +
            "{ \"object.entity\": { \"name\": \"Widget\""));
        Assert.Equal(2, Verify());
        Assert.Equal(3, Verify("--detailed-exitcode"));
        Assert.Equal("block", (string?)Check("refused")?["decision"]);

        // A model that does not load.
        File.WriteAllText(modelPath, Model.Replace("field.string", "field.nosuch"));
        var broken = Check("three");
        Assert.Equal("block", (string?)broken?["decision"]);
        Assert.Contains("load error", (string)broken!["reason"]!);
    }
}

// `dotnet meta agent-check` is what the Claude Code Stop hook runs
// (`agent-docs --end-of-turn-check on`). It reads the event on stdin, runs
// `verify --codegen` only when the model or a generated file changed since the last clean
// check, and prints one JSON object or nothing. It always exits 0: whatever goes wrong here
// is one line for the person, never a held agent.

using System.Diagnostics;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using MetaObjects.Codegen;
using MetaObjects.Config;

namespace MetaObjects.Cli;

public static partial class AgentCheckCommand
{
    public const string Usage =
        "usage: dotnet meta agent-check < <Claude Code Stop event JSON>\n" +
        "  the end-of-turn check Claude Code runs as the agent finishes; switch it on with\n" +
        "  `dotnet meta agent-docs --end-of-turn-check on`. Always exits 0.";

    private const string GenCommandLine = "dotnet meta gen";
    private const string VerifyCommandLine = "dotnet meta verify --codegen";
    private const string StateFile = "agent-check-csharp.json";

    /// <summary>`verify --codegen --detailed-exitcode`: the model or the generated code is wrong.</summary>
    public const int ExitWrong = 3;

    private static readonly JsonSerializerOptions StateJson = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        DefaultIgnoreCondition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull,
    };

    // Findings go to stderr, and so do advisories, which never fail a run, and the summaries.
    [GeneratedRegex(@"^ *(warning: )?WARN_|\(advisory — |^dotnet meta verify — (codegen gate skipped|overlays:|names:|deprecations:|rules: \d+ operation|model rules: \d+ rule|requirements: \d+ (?!error))|^  warning:|^ +\(listed in the |^MetaObjects agent context ")]
    private static partial Regex NotAFinding();

    public static int Execute(TextReader stdin, TextWriter stdout)
    {
        try
        {
            using var input = JsonDocument.Parse(stdin.ReadToEnd());
            var root = input.RootElement;
            string? Text(string name) =>
                root.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;
            var here = Directory.GetCurrentDirectory();
            var project = ProjectOf(here, Text("cwd") ?? here);
            var stopHookActive = root.TryGetProperty("stop_hook_active", out var active) && active.ValueKind == JsonValueKind.True;
            if (Check(project, Text("session_id") ?? "", stopHookActive) is { } output) stdout.WriteLine(output.ToJsonString());
        }
        catch (Exception e)
        {
            stdout.WriteLine(AgentCheck.Message($"MetaObjects check skipped: {OneLine(e.Message)}").ToJsonString());
        }
        return 0;
    }

    private static System.Text.Json.Nodes.JsonObject? Check(string project, string session, bool stopHookActive)
    {
        string fingerprint;
        string? unreadable = null;
        try
        {
            fingerprint = Fingerprint(project);
        }
        catch (Exception e)
        {
            // Settings that cannot be read: said once in a session, like any other result.
            unreadable = e.Message;
            fingerprint = AgentCheck.Hash(Encoding.UTF8.GetBytes(unreadable));
        }
        var now = new AgentCheck.Now(session, fingerprint, EjectCommand.ToolVersion(), stopHookActive);
        var toolDir = Path.Combine(project, ".metaobjects");
        var statePath = Path.Combine(toolDir, ".gen-state", StateFile);
        var state = ReadState(statePath);
        if (!AgentCheck.NeedsCheck(state, now)) return null;
        var verdict = unreadable is null
            ? Verify(project)
            : new AgentCheck.Verdict(AgentCheck.Kind.CouldNotCheck, OneLine(unreadable));
        var result = AgentCheck.Decide(state, now, verdict, GenCommandLine, VerifyCommandLine);
        if (Directory.Exists(toolDir))
        {
            Directory.CreateDirectory(Path.GetDirectoryName(statePath)!);
            File.WriteAllText(statePath, JsonSerializer.Serialize(result.State, StateJson) + "\n");
        }
        return result.Output;
    }

    /// <summary>Everything the generated code is made from, and the generated files themselves.</summary>
    private static string Fingerprint(string project)
    {
        var meta = MetadataLocation.Resolve(null, project, validateNaming: false);
        var toolDir = Path.Combine(project, ".metaobjects");
        var genState = Path.Combine(toolDir, ".gen-state");
        var files = new SortedSet<string>(StringComparer.Ordinal);
        foreach (var f in meta.Files ?? []) files.Add(Path.GetFullPath(f, project));

        void AddTree(string dir, params string[] skip)
        {
            if (!Directory.Exists(dir)) return;
            foreach (var f in Directory.EnumerateFiles(dir)) files.Add(f);
            foreach (var sub in Directory.EnumerateDirectories(dir))
                if (!skip.Contains(Path.GetFileName(sub))) AddTree(sub, skip);
        }
        // Settings, dependency snapshots and owned libraries; then the owned generators and templates.
        if (meta.Files is null) AddTree(Path.GetFullPath(meta.Directory, project));
        AddTree(toolDir, ".gen-state");
        AddTree(Path.Combine(project, "codegen"), "bin", "obj");
        AddTree(Path.Combine(project, "prompts"));
        AddTree(Path.Combine(project, "templates"));
        // The generated-file manifests, and every file they list.
        AddTree(Path.Combine(genState, ".hashes"));
        foreach (var rel in HashManifest.Load(genState).Keys) files.Add(Path.GetFullPath(rel, project));

        var all = new StringBuilder();
        foreach (var f in files)
            all.Append(Path.GetRelativePath(project, f)).Append('\0')
               .Append(File.Exists(f) ? AgentCheck.Hash(File.ReadAllBytes(f)) : "absent").Append('\n');
        all.Append(EjectCommand.ToolVersion());
        return AgentCheck.Hash(Encoding.UTF8.GetBytes(all.ToString()));
    }

    /// <summary>The project's own verify, in a process of its own: a crash or a hang there is a
    /// result here.</summary>
    private static AgentCheck.Verdict Verify(string project)
    {
        var psi = new ProcessStartInfo("dotnet")
        {
            WorkingDirectory = project,
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            StandardErrorEncoding = Encoding.UTF8,
        };
        foreach (var a in new[] { typeof(AgentCheckCommand).Assembly.Location, "verify", "--codegen", "--detailed-exitcode" })
            psi.ArgumentList.Add(a);
        psi.Environment["NO_COLOR"] = "1";
        // A build server left behind by `dotnet run` would hold these pipes open after verify ends.
        psi.Environment["MSBUILDDISABLENODEREUSE"] = "1";
        psi.Environment["DOTNET_CLI_USE_MSBUILD_SERVER"] = "0";
        psi.Environment["UseSharedCompilation"] = "false";

        var errors = new List<string>();
        using var drained = new ManualResetEventSlim();
        using var proc = new Process { StartInfo = psi };
        proc.OutputDataReceived += (_, _) => { };
        proc.ErrorDataReceived += (_, e) =>
        {
            if (e.Data is null) drained.Set();
            else lock (errors) errors.Add(e.Data);
        };
        try
        {
            proc.Start();
        }
        catch (System.ComponentModel.Win32Exception)
        {
            return new(AgentCheck.Kind.CouldNotCheck, $"{VerifyCommandLine} could not start");
        }
        proc.StandardInput.Close();
        proc.BeginOutputReadLine();
        proc.BeginErrorReadLine();
        if (!proc.WaitForExit(AgentCheck.VerifyTimeoutMs))
        {
            proc.Kill(entireProcessTree: true);
            return new(AgentCheck.Kind.CouldNotCheck, $"{VerifyCommandLine} took too long");
        }
        drained.Wait(TimeSpan.FromSeconds(5));
        if (proc.ExitCode == 0) return new(AgentCheck.Kind.Clean);

        string text;
        lock (errors)
            text = string.Join('\n', errors.Select(l => l.TrimEnd()).Where(l => l.Length > 0 && !NotAFinding().IsMatch(l)));
        if (proc.ExitCode == ExitWrong) return new(AgentCheck.Kind.Wrong, AgentCheck.CutText(text));
        return new(AgentCheck.Kind.CouldNotCheck,
            OneLine(text.Length > 0 ? text : $"{VerifyCommandLine} exited {proc.ExitCode}"));
    }

    /// <summary>The project to check. The hook runs in the directory Claude Code was started in and
    /// stays there when the agent moves to another worktree of the same repository; the event's
    /// <c>cwd</c> moves.</summary>
    private static string ProjectOf(string hookDir, string eventDir)
    {
        if (WorktreeOf(hookDir) is not { } from || WorktreeOf(eventDir) is not { } to
            || from.Top == to.Top || from.Repository != to.Repository)
            return hookDir;
        var moved = Path.GetFullPath(Path.Combine(to.Top, Path.GetRelativePath(from.Top, hookDir)));
        return Directory.Exists(moved) ? moved : hookDir;
    }

    private static (string Top, string Repository)? WorktreeOf(string dir)
    {
        var psi = new ProcessStartInfo("git") { RedirectStandardOutput = true, RedirectStandardError = true };
        foreach (var a in new[] { "-C", dir, "rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir" })
            psi.ArgumentList.Add(a);
        try
        {
            using var proc = Process.Start(psi)!;
            var lines = proc.StandardOutput.ReadToEnd().Split('\n', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
            proc.WaitForExit();
            return proc.ExitCode == 0 && lines.Length >= 2 ? (lines[0], lines[1]) : null;
        }
        catch (System.ComponentModel.Win32Exception)
        {
            return null; // no git on this machine: check where the hook runs
        }
    }

    private static AgentCheck.State ReadState(string path)
    {
        try
        {
            return JsonSerializer.Deserialize<AgentCheck.State>(File.ReadAllText(path), StateJson) ?? new();
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or JsonException)
        {
            return new();
        }
    }

    /// <summary>The first line, and the next one too when the first only introduces it.</summary>
    private static string OneLine(string text)
    {
        var lines = text.Split('\n');
        var first = lines[0].Trim();
        if (first.EndsWith(':') && lines.Length > 1) first = $"{first} {lines[1].Trim()}";
        return first.Length > 200 ? first[..200] : first;
    }

    /// <summary><c>agent-docs --end-of-turn-check on|off</c>: the one entry in
    /// .claude/settings.json under <paramref name="dir"/>. 0 done, 1 the file was left alone.</summary>
    public static int Switch(string dir, bool on, TextWriter stdout, TextWriter stderr)
    {
        var path = Path.Combine(dir, AgentCheck.SettingsFile);
        var before = File.Exists(path) ? File.ReadAllText(path) : null;
        var edit = AgentCheck.EditSettings(before, on, AgentCheck.Command, AgentCheck.Marker);
        if (edit.Refused)
        {
            stderr.WriteLine(
                $"{AgentCheck.SettingsFile} is not valid JSON, or its hooks have a shape this version does not know, so it was left alone. " +
                (on
                    ? $"Add this to it by hand:\n{AgentCheck.SettingsByHand(AgentCheck.Command)}"
                    : $"Remove the Stop hook that runs \"{AgentCheck.Marker}\" by hand."));
            return 1;
        }
        if (edit.Write is not null)
        {
            Directory.CreateDirectory(Path.GetDirectoryName(path)!);
            File.WriteAllText(path, edit.Write);
        }
        if (on) InitCommand.WriteStateIgnore(dir);
        stdout.WriteLine($"End-of-turn check for Claude Code: {(on ? "on" : "off")} ({AgentCheck.SettingsFile}).");
        return 0;
    }
}

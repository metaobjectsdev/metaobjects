// The end-of-turn check for Claude Code: the switch in .claude/settings.json, and what to say
// when the agent finishes. Pure text in, text out; AgentCheckCommand does the reading, the
// running and the writing. Every port has the same two functions, held to
// fixtures/agent-check-conformance/.

using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace MetaObjects.Cli;

public static class AgentCheck
{
    public const string SettingsFile = ".claude/settings.json";

    /// <summary>How this port's entry is recognised: a hook command that contains it is ours.</summary>
    public const string Marker = "dotnet meta agent-check";

    /// <summary><c>|| exit 1</c>: exit 2 from a Stop hook holds the agent, and an older tool
    /// answers an unknown command with 2.</summary>
    public const string Command = "cd \"$CLAUDE_PROJECT_DIR\" && " + Marker + " || exit 1";

    /// <summary>Seconds Claude Code gives the hook, and the shorter time the check gives verify.</summary>
    public const int HookTimeoutSeconds = 300;
    public const int VerifyTimeoutMs = 280_000;

    /// <summary>Different failures handed back in a row, without a clean check between them.</summary>
    private const int MostHandBacks = 3;

    /// <summary>Claude Code cuts a hook's answer at 10,000 characters.</summary>
    private const int MostText = 6000;

    // -- the switch -----------------------------------------------------------

    /// <summary><see cref="Write"/> is the file's new text, or null when there is nothing to write.
    /// <see cref="Refused"/>: the file is not ours to rewrite (invalid JSON, or a shape this version
    /// does not know).</summary>
    public sealed record SettingsEdit(string? Write, bool Refused = false);

    public static SettingsEdit EditSettings(string? before, bool on, string command, string marker)
    {
        try
        {
            var root = string.IsNullOrWhiteSpace(before)
                ? new JsonObject()
                : JsonNode.Parse(before) as JsonObject;
            if (root is null) return new SettingsEdit(null, Refused: true);
            var hooksNode = root["hooks"];
            if (hooksNode is not (null or JsonObject)) return new SettingsEdit(null, Refused: true);
            var hooks = hooksNode as JsonObject;
            var stopNode = hooks?["Stop"];
            if (stopNode is not (null or JsonArray)) return new SettingsEdit(null, Refused: true);
            var stop = stopNode as JsonArray;
            var groups = new List<(JsonObject Group, JsonArray Entries)>();
            foreach (var g in stop ?? [])
            {
                if (g is not JsonObject group || group["hooks"] is not JsonArray entries || entries.Any(h => h is not JsonObject))
                    return new SettingsEdit(null, Refused: true);
                groups.Add((group, entries));
            }

            bool IsOurs(JsonNode? h) =>
                h!["command"] is JsonValue v && v.TryGetValue<string>(out var text) && text.Contains(marker, StringComparison.Ordinal);
            var hasOurs = groups.Any(g => g.Entries.Any(IsOurs));

            if (!on)
            {
                if (!hasOurs) return new SettingsEdit(null);
                foreach (var (group, entries) in groups)
                {
                    var ours = entries.Where(IsOurs).ToList();
                    if (ours.Count == 0) continue;
                    foreach (var h in ours) entries.Remove(h);
                    if (entries.Count == 0) stop!.Remove(group);
                }
                if (stop!.Count == 0) hooks!.Remove("Stop");
                if (hooks!.Count == 0) root.Remove("hooks");
            }
            else
            {
                // An entry that is there is the person's: the command may need a path in front.
                if (hasOurs) return new SettingsEdit(null);
                if (hooks is null) root["hooks"] = hooks = new JsonObject();
                if (stop is null) hooks["Stop"] = stop = new JsonArray();
                stop.Add((JsonNode)StopEntry(command));
            }
            return new SettingsEdit(Indented(root) + "\n");
        }
        // ArgumentException: a key written twice, which JsonNode reports on first use.
        catch (Exception e) when (e is JsonException or ArgumentException)
        {
            return new SettingsEdit(null, Refused: true);
        }
    }

    /// <summary>What to add by hand to a settings file that is left alone.</summary>
    public static string SettingsByHand(string command) =>
        Indented(new JsonObject { ["hooks"] = new JsonObject { ["Stop"] = new JsonArray(StopEntry(command)) } });

    private static JsonObject StopEntry(string command) => new()
    {
        ["hooks"] = new JsonArray(new JsonObject
        {
            ["type"] = "command",
            ["command"] = command,
            ["timeout"] = HookTimeoutSeconds,
        }),
    };

    /// <summary>Two-space JSON as the other ports write it: keys in order, nothing escaped that
    /// JSON does not require. System.Text.Json's encoders all escape some printable characters.</summary>
    private static string Indented(JsonNode? node, string indent = "")
    {
        var inner = indent + "  ";
        string Block(char open, char close, IEnumerable<string> items)
        {
            var body = string.Join(",\n", items.Select(i => inner + i));
            return body.Length == 0 ? $"{open}{close}" : $"{open}\n{body}\n{indent}{close}";
        }
        return node switch
        {
            null => "null",
            JsonObject o => Block('{', '}', o.Select(p => $"{LintText.Quote(p.Key)}: {Indented(p.Value, inner)}")),
            JsonArray a => Block('[', ']', a.Select(v => Indented(v, inner))),
            JsonValue v when v.TryGetValue<string>(out var s) => LintText.Quote(s),
            _ => node.ToJsonString(),
        };
    }

    // -- the decision ---------------------------------------------------------

    /// <summary>Kept in <c>.metaobjects/.gen-state/</c>, git-ignored, one file per port.</summary>
    public sealed record State
    {
        /// <summary>The MetaObjects version of the last check that gave a verdict.</summary>
        public string? Tool { get; init; }
        /// <summary>The fingerprint of the last clean check.</summary>
        public string? Clean { get; init; }
        /// <summary><c>&lt;session&gt; &lt;fingerprint&gt;</c> of what was already said.</summary>
        public string? Settled { get; init; }
        /// <summary>The session of <see cref="Handed"/>.</summary>
        public string? Session { get; init; }
        /// <summary>The failures handed back in this session since the last clean check.</summary>
        public IReadOnlyList<string>? Handed { get; init; }
    }

    public sealed record Now(string Session, string Fingerprint, string Tool, bool StopHookActive = false);

    public enum Kind
    {
        Clean,
        /// <summary>The model or the generated code is wrong, a model that does not load included.</summary>
        Wrong,
        /// <summary>The check itself could not run.</summary>
        CouldNotCheck,
    }

    public sealed record Verdict(Kind Kind, string Text = "");

    /// <summary><see cref="Output"/> is what the hook prints, or null to say nothing.</summary>
    public sealed record Result(State State, JsonObject? Output);

    /// <summary>False when nothing changed since the last clean check, or since the last thing said.</summary>
    public static bool NeedsCheck(State state, Now now) =>
        state.Clean != now.Fingerprint && state.Settled != $"{now.Session} {now.Fingerprint}";

    public static Result Decide(State state, Now now, Verdict verdict, string gen, string verify)
    {
        var settled = $"{now.Session} {now.Fingerprint}";
        if (verdict.Kind == Kind.Clean)
            return new Result(new State { Tool = now.Tool, Clean = now.Fingerprint }, null);
        if (verdict.Kind == Kind.CouldNotCheck)
            return new Result(state with { Settled = settled }, Message($"MetaObjects check skipped: {verdict.Text}"));

        // A new version of MetaObjects can make every generated file out of date, or refuse a
        // model the old one loaded. The agent did not cause that.
        if (state.Tool is not null && state.Tool != now.Tool)
            return new Result(
                new State { Tool = now.Tool, Settled = settled },
                Message(
                    $"MetaObjects check fails after an upgrade from {state.Tool} to {now.Tool}. " +
                    $"Run `{verify}` to see why. If only generated files are out of date, run `{gen}` once and commit the result."));

        var handed = state.Session == now.Session ? state.Handed ?? [] : [];
        var failure = Hash(Encoding.UTF8.GetBytes(verdict.Text));
        var taken = now.StopHookActive && state.Session is not null && state.Session != now.Session;
        if (taken || handed.Contains(failure) || handed.Count >= MostHandBacks)
            return new Result(
                state with { Tool = now.Tool, Settled = settled },
                Message(
                    "MetaObjects check still fails, and the agent was already asked to repair it. " +
                    $"Run `{verify}` to see why."));
        return new Result(
            new State { Tool = now.Tool, Session = now.Session, Handed = [.. handed, failure] },
            new JsonObject
            {
                ["decision"] = "block",
                ["reason"] =
                    "The MetaObjects check fails: the model or the generated code is wrong. Repair it before you finish.\n\n" +
                    $"{verdict.Text}\n\n" +
                    "Generated files follow the model: undo any hand edit in them, make the change in the model, " +
                    $"then run `{gen}`. Do not change `verify.handEdits` to make this pass unless the person asked for that. " +
                    "If you cannot repair it, say plainly what is wrong and finish: this same failure is not handed back again.",
            });
    }

    public static JsonObject Message(string text) => new() { ["systemMessage"] = text };

    public static string Hash(byte[] bytes) => Convert.ToHexString(SHA256.HashData(bytes)).ToLower(CultureInfo.InvariantCulture);

    /// <summary>A failure's text as it is handed back: no longer than the agent needs.</summary>
    public static string CutText(string text) =>
        text.Length > MostText ? $"{text[..MostText]}\n... (more; run the command to see it all)" : text;
}

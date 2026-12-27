package com.metaobjects.mojo;

import com.google.gson.Gson;
import com.google.gson.GsonBuilder;
import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.stream.JsonReader;
import com.google.gson.stream.JsonToken;

import java.io.IOException;
import java.io.StringReader;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.Objects;

/**
 * The end-of-turn check for Claude Code: the switch in {@code .claude/settings.json}, and what to
 * say when the agent finishes. Pure text in, text out; {@link AgentCheckMojo} does the reading,
 * the running and the writing. Held to {@code fixtures/agent-check-conformance/}, as every port is.
 */
final class AgentCheck {

    static final String SETTINGS_FILE = ".claude/settings.json";

    /** How this port's entry is recognised: a hook command that contains it is ours. */
    static final String MARKER = "metaobjects:agent-check";

    /** {@code || exit 1}: exit 2 from a Stop hook holds the agent, so no failure may give it. */
    static final String COMMAND = "cd \"$CLAUDE_PROJECT_DIR\" && mvn -q " + MARKER + " || exit 1";

    /** Seconds Claude Code gives the hook. */
    static final int HOOK_TIMEOUT_SECONDS = 300;

    /** Different failures handed back in a row, without a clean check between them. */
    private static final int MOST_HAND_BACKS = 3;

    /** Claude Code cuts a hook's answer at 10,000 characters. */
    private static final int MOST_TEXT = 6000;

    private static final Gson PRETTY = new GsonBuilder().setPrettyPrinting().disableHtmlEscaping().serializeNulls().create();

    private AgentCheck() {}

    // -- the switch -----------------------------------------------------------

    /** @param write the file's new text, or null when there is nothing to write
     *  @param refused the file is not ours to rewrite: invalid JSON, or an unknown shape */
    record Edit(String write, boolean refused) {
        static final Edit UNCHANGED = new Edit(null, false);
        static final Edit REFUSED = new Edit(null, true);
    }

    static Edit editSettings(String before, boolean on, String command, String marker) {
        JsonElement settings = before == null || before.isBlank() ? new JsonObject() : parse(before);
        if (settings == null || !settings.isJsonObject()) return Edit.REFUSED;
        JsonObject root = settings.getAsJsonObject();
        JsonElement hooksElement = root.get("hooks");
        if (hooksElement != null && !hooksElement.isJsonNull() && !hooksElement.isJsonObject()) return Edit.REFUSED;
        JsonObject hooks = hooksElement == null || hooksElement.isJsonNull() ? null : hooksElement.getAsJsonObject();
        JsonElement stopElement = hooks == null ? null : hooks.get("Stop");
        if (stopElement != null && !stopElement.isJsonNull() && !stopElement.isJsonArray()) return Edit.REFUSED;
        JsonArray stop = stopElement == null || stopElement.isJsonNull() ? new JsonArray() : stopElement.getAsJsonArray();
        boolean ours = false;
        for (JsonElement g : stop) {
            if (!g.isJsonObject() || !(g.getAsJsonObject().get("hooks") instanceof JsonArray entries)) return Edit.REFUSED;
            for (JsonElement h : entries) {
                if (!h.isJsonObject()) return Edit.REFUSED;
                ours |= isOurs(h, marker);
            }
        }

        if (!on) {
            if (!ours) return Edit.UNCHANGED;
            JsonArray left = new JsonArray();
            for (JsonElement g : stop) {
                JsonObject group = g.getAsJsonObject();
                JsonArray entries = group.getAsJsonArray("hooks");
                JsonArray kept = new JsonArray();
                for (JsonElement h : entries) {
                    if (!isOurs(h, marker)) kept.add(h);
                }
                if (kept.size() == entries.size()) {
                    left.add(group);
                } else if (!kept.isEmpty()) {
                    group.add("hooks", kept);
                    left.add(group);
                }
            }
            if (left.isEmpty()) hooks.remove("Stop");
            else hooks.add("Stop", left);
            if (hooks.size() == 0) root.remove("hooks");
        } else {
            // An entry that is there is the person's: the command may need ./mvnw or a path in front.
            if (ours) return Edit.UNCHANGED;
            if (hooks == null) {
                hooks = new JsonObject();
                root.add("hooks", hooks);
            }
            stop.add(stopEntry(command));
            hooks.add("Stop", stop);
        }
        return new Edit(PRETTY.toJson(root) + "\n", false);
    }

    /** What to add by hand to a settings file we leave alone. */
    static String settingsByHand(String command) {
        JsonArray stop = new JsonArray();
        stop.add(stopEntry(command));
        JsonObject hooks = new JsonObject();
        hooks.add("Stop", stop);
        JsonObject root = new JsonObject();
        root.add("hooks", hooks);
        return PRETTY.toJson(root);
    }

    private static boolean isOurs(JsonElement hook, String marker) {
        JsonElement command = hook.getAsJsonObject().get("command");
        return command != null && command.isJsonPrimitive() && command.getAsJsonPrimitive().isString()
                && command.getAsString().contains(marker);
    }

    private static JsonObject stopEntry(String command) {
        JsonObject hook = new JsonObject();
        hook.addProperty("type", "command");
        hook.addProperty("command", command);
        hook.addProperty("timeout", HOOK_TIMEOUT_SECONDS);
        JsonArray entries = new JsonArray();
        entries.add(hook);
        JsonObject group = new JsonObject();
        group.add("hooks", entries);
        return group;
    }

    /** Strict JSON (no comments, nothing after the value), or null. */
    private static JsonElement parse(String text) {
        try (JsonReader reader = new JsonReader(new StringReader(text))) {
            JsonElement value = new Gson().getAdapter(JsonElement.class).read(reader);
            return reader.peek() == JsonToken.END_DOCUMENT ? value : null;
        } catch (IOException | RuntimeException e) {
            return null;
        }
    }

    // -- the decision ---------------------------------------------------------

    /** Kept in {@code .metaobjects/.gen-state/}, git-ignored. A null member is not written. */
    record State(
            /* The MetaObjects version of the last check that gave a verdict. */ String tool,
            /* The fingerprint of the last clean check. */ String clean,
            /* "<session> <fingerprint>" of what was already said. */ String settled,
            /* The session the failures below were handed back in. */ String session,
            /* The failures handed back since the last clean check. */ List<String> handed) {
        static final State EMPTY = new State(null, null, null, null, null);
    }

    record Now(String session, String fingerprint, String tool, boolean stopHookActive) {}

    enum Kind { CLEAN, WRONG, COULD_NOT_CHECK }

    /** {@code WRONG}: the model or the generated code is wrong, a model that does not load included. */
    record Verdict(Kind kind, String text) {}

    record Commands(String gen, String verify) {}

    /** @param output what the hook prints, or null to say nothing */
    record Result(State state, Map<String, String> output) {}

    /** False when nothing changed since the last clean check, or since the last thing we said. */
    static boolean needsCheck(State state, Now now) {
        return !now.fingerprint().equals(state.clean())
                && !(now.session() + " " + now.fingerprint()).equals(state.settled());
    }

    static Result decide(State state, Now now, Verdict verdict, Commands commands) {
        String settled = now.session() + " " + now.fingerprint();
        if (verdict.kind() == Kind.CLEAN) {
            return new Result(new State(now.tool(), now.fingerprint(), null, null, null), null);
        }
        if (verdict.kind() == Kind.COULD_NOT_CHECK) {
            return new Result(new State(state.tool(), state.clean(), settled, state.session(), state.handed()),
                    Map.of("systemMessage", "MetaObjects check skipped: " + verdict.text()));
        }

        // A new version of MetaObjects can make every generated file out of date, or refuse a model
        // the old one loaded. The agent did not cause that.
        if (state.tool() != null && !state.tool().equals(now.tool())) {
            return new Result(new State(now.tool(), null, settled, null, null), Map.of("systemMessage",
                    "MetaObjects check fails after an upgrade from " + state.tool() + " to " + now.tool() + ". "
                            + "Run `" + commands.verify() + "` to see why. If only generated files are out of date, run `"
                            + commands.gen() + "` once and commit the result."));
        }

        List<String> handed = Objects.equals(state.session(), now.session()) && state.handed() != null
                ? state.handed() : List.of();
        String failure = sha256(verdict.text());
        boolean taken = now.stopHookActive() && state.session() != null && !state.session().equals(now.session());
        if (taken || handed.contains(failure) || handed.size() >= MOST_HAND_BACKS) {
            return new Result(new State(now.tool(), state.clean(), settled, state.session(), state.handed()), Map.of("systemMessage",
                    "MetaObjects check still fails, and the agent was already asked to repair it. "
                            + "Run `" + commands.verify() + "` to see why."));
        }
        List<String> more = new ArrayList<>(handed);
        more.add(failure);
        // decision first, then reason: the order the hook documents.
        Map<String, String> output = new java.util.LinkedHashMap<>();
        output.put("decision", "block");
        output.put("reason",
                "The MetaObjects check fails: the model or the generated code is wrong. Repair it before you finish.\n\n"
                        + verdict.text() + "\n\n"
                        + "Generated files follow the model: undo any hand edit in them, make the change in the model, "
                        + "then run `" + commands.gen() + "`. Do not change `verify.handEdits` to make this pass unless the person asked for that. "
                        + "If you cannot repair it, say plainly what is wrong and finish: this same failure is not handed back again.");
        return new Result(new State(now.tool(), null, null, now.session(), more), output);
    }

    static String sha256(String text) {
        try {
            return HexFormat.of().formatHex(
                    MessageDigest.getInstance("SHA-256").digest(text.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    /** A failure's text as it is handed back: no longer than the agent needs. */
    static String cutText(String text) {
        return text.length() > MOST_TEXT
                ? text.substring(0, MOST_TEXT) + "\n... (more; run the command to see it all)" : text;
    }

    /** The first line, and the next one too when the first only introduces it. */
    static String oneLine(String text) {
        String[] lines = String.valueOf(text).split("\n", 3);
        String first = lines[0].trim();
        if (first.endsWith(":") && lines.length > 1) first = first + " " + lines[1].trim();
        return first.length() > 200 ? first.substring(0, 200) : first;
    }
}

// The end-of-turn check for Claude Code: the switch in .claude/settings.json, and what to say
// when the agent finishes. Pure text in, text out; `commands/agent-check.ts` does the reading,
// the running and the writing. Every port has the same two functions, held to
// fixtures/agent-check-conformance/.
import { createHash } from "node:crypto";

export const SETTINGS_FILE = ".claude/settings.json";

/** How this port's entry is recognised: a hook command that contains it is ours. */
export const AGENT_CHECK_MARKER = "npx --no-install meta agent-check";
/**
 * `--no-install`: never download an unrelated package. `|| exit 1`: exit 2 from a Stop hook holds
 * the agent, and an older tool answers an unknown command with 2.
 */
export const AGENT_CHECK_COMMAND = `cd "$CLAUDE_PROJECT_DIR" && ${AGENT_CHECK_MARKER} || exit 1`;

/** Seconds Claude Code gives the hook, and the shorter time the check gives `verify`. */
export const HOOK_TIMEOUT_SECONDS = 300;
export const VERIFY_TIMEOUT_MS = 280_000;

/** Different failures handed back in a row, without a clean check between them. */
const MOST_HAND_BACKS = 3;
/** Claude Code cuts a hook's answer at 10,000 characters. */
const MOST_TEXT = 6000;

// -- the switch ---------------------------------------------------------------

export type Switch = "on" | "off";

export type SettingsEdit =
  /** The file's new text, or undefined when there is nothing to write. */
  | { write: string | undefined }
  /** The file is not ours to rewrite: invalid JSON, or a shape this version does not know. */
  | { refused: true };

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

/** The `Stop` groups, `[]` when there are none, undefined when the shape is not the known one. */
function stopGroups(settings: unknown): Json[] | undefined {
  if (!isObject(settings)) return undefined;
  const hooks = settings.hooks ?? {};
  if (!isObject(hooks)) return undefined;
  const stop = hooks.Stop ?? [];
  if (!Array.isArray(stop)) return undefined;
  const known = stop.every((g) => isObject(g) && Array.isArray(g.hooks) && g.hooks.every(isObject));
  return known ? (stop as Json[]) : undefined;
}

export function editSettings(before: string | undefined, to: Switch, command: string, marker: string): SettingsEdit {
  let settings: unknown;
  try {
    settings = before === undefined || before.trim() === "" ? {} : JSON.parse(before);
  } catch {
    return { refused: true };
  }
  const groups = stopGroups(settings);
  if (groups === undefined) return { refused: true };
  const root = settings as Json;
  const isOurs = (h: Json): boolean => typeof h.command === "string" && h.command.includes(marker);
  const ours = groups.flatMap((g) => (g.hooks as Json[]).filter(isOurs));

  if (to === "off") {
    if (ours.length === 0) return { write: undefined };
    const hooks = root.hooks as Json;
    const left = groups.filter((g) => {
      const entries = g.hooks as Json[];
      if (!entries.some(isOurs)) return true;
      g.hooks = entries.filter((h) => !isOurs(h));
      return (g.hooks as Json[]).length > 0;
    });
    if (left.length > 0) hooks.Stop = left;
    else delete hooks.Stop;
    if (Object.keys(hooks).length === 0) delete root.hooks;
  } else {
    // An entry that is there is the person's: the command may need `npm run` or a path in front.
    if (ours.length > 0) return { write: undefined };
    const hooks = (root.hooks ??= {}) as Json;
    hooks.Stop = [...groups, stopEntry(command)];
  }
  return { write: `${JSON.stringify(root, null, 2)}\n` };
}

function stopEntry(command: string): Json {
  return { hooks: [{ type: "command", command, timeout: HOOK_TIMEOUT_SECONDS }] };
}

/** What to add by hand to a settings file we leave alone. */
export function settingsByHand(command: string): string {
  return JSON.stringify({ hooks: { Stop: [stopEntry(command)] } }, null, 2);
}

// -- the decision -------------------------------------------------------------

/** Kept in `.metaobjects/.gen-state/`, git-ignored, one file per port. */
export interface CheckState {
  /** The MetaObjects version of the last check that gave a verdict. */
  tool?: string;
  /** The fingerprint of the last clean check. */
  clean?: string;
  /** `<session> <fingerprint>` of what was already said, so nothing is said twice. */
  settled?: string;
  /** The failures handed back in this session since the last clean check. */
  session?: string;
  handed?: string[];
}

export interface CheckNow {
  session: string;
  fingerprint: string;
  tool: string;
  stopHookActive?: boolean;
}

export type Verdict =
  | { kind: "clean" }
  /** The model or the generated code is wrong, a model that does not load included. */
  | { kind: "wrong"; text: string }
  /** The check itself could not run. */
  | { kind: "could-not-check"; text: string };

export interface CheckResult {
  state: CheckState;
  /** What the hook prints, or undefined to say nothing. */
  output: { decision: "block"; reason: string } | { systemMessage: string } | undefined;
}

/** False when nothing changed since the last clean check, or since the last thing we said. */
export function needsCheck(state: CheckState, now: CheckNow): boolean {
  return state.clean !== now.fingerprint && state.settled !== `${now.session} ${now.fingerprint}`;
}

export function decide(
  state: CheckState,
  now: CheckNow,
  verdict: Verdict,
  commands: { gen: string; verify: string },
): CheckResult {
  const settled = `${now.session} ${now.fingerprint}`;
  if (verdict.kind === "clean") return { state: { tool: now.tool, clean: now.fingerprint }, output: undefined };
  if (verdict.kind === "could-not-check") {
    return {
      state: { ...state, settled },
      output: { systemMessage: `MetaObjects check skipped: ${verdict.text}` },
    };
  }

  // A new version of MetaObjects can make every generated file out of date, or refuse a model
  // the old one loaded. The agent did not cause that.
  if (state.tool !== undefined && state.tool !== now.tool) {
    return {
      state: { tool: now.tool, settled },
      output: {
        systemMessage:
          `MetaObjects check fails after an upgrade from ${state.tool} to ${now.tool}. ` +
          `Run \`${commands.verify}\` to see why. If only generated files are out of date, run \`${commands.gen}\` once and commit the result.`,
      },
    };
  }

  const handed = state.session === now.session ? (state.handed ?? []) : [];
  const failure = createHash("sha256").update(verdict.text).digest("hex");
  const taken = now.stopHookActive === true && state.session !== undefined && state.session !== now.session;
  if (taken || handed.includes(failure) || handed.length >= MOST_HAND_BACKS) {
    return {
      state: { ...state, tool: now.tool, settled },
      output: {
        systemMessage:
          "MetaObjects check still fails, and the agent was already asked to repair it. " +
          `Run \`${commands.verify}\` to see why.`,
      },
    };
  }
  return {
    state: { tool: now.tool, session: now.session, handed: [...handed, failure] },
    output: {
      decision: "block",
      reason:
        "The MetaObjects check fails: the model or the generated code is wrong. Repair it before you finish.\n\n" +
        `${verdict.text}\n\n` +
        "Generated files follow the model: undo any hand edit in them, make the change in the model, " +
        `then run \`${commands.gen}\`. Do not change \`verify.handEdits\` to make this pass unless the person asked for that. ` +
        "If you cannot repair it, say plainly what is wrong and finish: this same failure is not handed back again.",
    },
  };
}

/** A failure's text as it is handed back: no longer than the agent needs. */
export function cutText(text: string): string {
  return text.length > MOST_TEXT ? `${text.slice(0, MOST_TEXT)}\n... (more; run the command to see it all)` : text;
}

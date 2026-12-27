// `meta agent-check` — what the Claude Code Stop hook runs (`agent-docs --end-of-turn-check on`).
// It reads the event on stdin, runs `meta verify --codegen` only when the model or a generated
// file changed since the last clean check, and prints one JSON object or nothing. It always
// exits 0: whatever goes wrong here is one line for the person, never a held agent.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { listGeneratedPaths } from "@metaobjectsdev/codegen-ts";
import { resolveCollection } from "@metaobjectsdev/sdk";
import { type CheckNow, type CheckState, cutText, decide, needsCheck, type Verdict, VERIFY_TIMEOUT_MS } from "../lib/agent-check.js";
import { describeError } from "../lib/error-text.js";
import { resolveGenCollection, resolveGenConfigDir } from "../lib/gen-collection.js";
import { computeGenInputs, fingerprintKey, type FingerprintEntry } from "../lib/gen-fingerprint.js";
import { registerProjectNamingStrategies } from "../lib/naming-preload.js";
import { cliVersion } from "../lib/version.js";

const COMMANDS = { gen: "meta gen", verify: "meta verify --codegen" };
/** `verify --codegen --detailed-exitcode`: the model or the generated code is wrong. */
const EXIT_WRONG = 3;
const NOT_A_FINDING = /^ *(warning: )?WARN_|\(advisory — |^meta verify — (not run:|every file|model rules: \d+ rule|rules: \d+ operation|requirements: \d+ (?!error))|^ +\(listed in the /;

export async function agentCheckCommand(cwd: string): Promise<number> {
  try {
    const event = JSON.parse(readFileSync(0, "utf8")) as { session_id?: unknown; cwd?: unknown; stop_hook_active?: unknown };
    const project = projectOf(cwd, typeof event.cwd === "string" ? event.cwd : cwd);
    const session = typeof event.session_id === "string" ? event.session_id : "";
    const output = await check(project, session, event.stop_hook_active === true);
    if (output !== undefined) console.log(JSON.stringify(output));
  } catch (err) {
    console.log(JSON.stringify({ systemMessage: `MetaObjects check skipped: ${oneLine(describeError(err))}` }));
  }
  return 0;
}

async function check(project: string, session: string, stopHookActive: boolean): Promise<object | undefined> {
  let inputs: { genDir: string; fingerprint: string };
  let unreadable: string | undefined;
  try {
    inputs = await readInputs(project);
  } catch (err) {
    // Settings that cannot be read: said once in a session, like any other result.
    unreadable = describeError(err);
    inputs = { genDir: project, fingerprint: createHash("sha256").update(unreadable).digest("hex") };
  }
  const now: CheckNow = { session, fingerprint: inputs.fingerprint, tool: cliVersion(), stopHookActive };
  const toolDir = join(inputs.genDir, ".metaobjects");
  const stateFile = join(toolDir, ".gen-state", "agent-check-typescript.json");
  const state = readState(stateFile);
  if (!needsCheck(state, now)) return undefined;
  const verdict: Verdict =
    unreadable === undefined ? verify(project) : { kind: "could-not-check", text: oneLine(unreadable) };
  const result = decide(state, now, verdict, COMMANDS);
  if (existsSync(toolDir)) {
    mkdirSync(dirname(stateFile), { recursive: true });
    writeFileSync(stateFile, `${JSON.stringify(result.state)}\n`);
  }
  return result.output;
}

/** Everything the generated code is made from, and the generated files themselves. */
async function readInputs(project: string): Promise<{ genDir: string; fingerprint: string }> {
  const naming = await registerProjectNamingStrategies(project);
  if (naming !== undefined) throw new Error(naming);
  const collection = await resolveCollection(project);
  const genDir = resolveGenConfigDir(project, collection.configDir);
  const genCollection = await resolveGenCollection(collection, genDir);
  const { entries } = computeGenInputs(genDir, collection, genCollection, {
    entities: [], generators: undefined, strict: false, baseline: "default",
  });
  const files = [...new Set([
    ...collection.files,
    ...genCollection.files,
    ...listGeneratedPaths(join(genDir, ".metaobjects", ".gen-state")).map((p) => join(genDir, p)),
  ])];
  const contents = files.map((f): FingerprintEntry => ({ kind: "file", name: relative(genDir, f), hash: hashOf(f) }));
  return { genDir, fingerprint: fingerprintKey([...entries, ...contents]) };
}

/** The project's own verify, in a process of its own: a crash or a hang there is a result here. */
function verify(project: string): Verdict {
  const run = spawnSync(process.execPath, [process.argv[1]!, "verify", "--codegen", "--detailed-exitcode"], {
    cwd: project, encoding: "utf8", timeout: VERIFY_TIMEOUT_MS, maxBuffer: 1 << 26,
    // The anti-pattern scan only advises and never decides the exit code: nothing to hand back.
    env: { ...process.env, NO_COLOR: "1", META_NO_ANTIPATTERNS: "1" },
  });
  if (run.error !== undefined) {
    const timedOut = (run.error as NodeJS.ErrnoException).code === "ETIMEDOUT";
    return { kind: "could-not-check", text: timedOut ? `${COMMANDS.verify} took too long` : `${COMMANDS.verify} could not start` };
  }
  if (run.status === 0) return { kind: "clean" };
  // Findings go to stderr, and so do advisories, which never fail a run, and the summaries.
  const lines = run.stderr.split(/\r?\n/).map((l) => l.replace(/^meta: /, "").trimEnd())
    .filter((l) => l !== "" && !NOT_A_FINDING.test(l));
  if (run.status === EXIT_WRONG) return { kind: "wrong", text: cutText(lines.join("\n")) };
  return { kind: "could-not-check", text: oneLine(lines.join("\n") || `${COMMANDS.verify} exited ${run.status}`) };
}

/**
 * The project to check. The hook runs in the directory Claude Code was started in and stays
 * there when the agent moves to another worktree of the same repository; the event's `cwd` moves.
 */
function projectOf(hookDir: string, eventDir: string): string {
  const [from, to] = [worktreeOf(hookDir), worktreeOf(eventDir)];
  if (from === undefined || to === undefined || from.top === to.top || from.repository !== to.repository) return hookDir;
  const moved = join(to.top, relative(from.top, realpathSync(hookDir)));
  return existsSync(moved) ? moved : hookDir;
}

function worktreeOf(dir: string): { top: string; repository: string } | undefined {
  const run = spawnSync("git", ["-C", dir, "rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"], { encoding: "utf8" });
  const [top, repository] = run.status === 0 ? run.stdout.split(/\r?\n/) : [];
  return top && repository ? { top, repository } : undefined;
}

function readState(path: string): CheckState {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as CheckState;
  } catch {
    return {};
  }
}

function hashOf(path: string): string {
  try {
    return createHash("sha256").update(readFileSync(path)).digest("hex");
  } catch {
    return "absent";
  }
}

/** The first line, and the next one too when the first only introduces it. */
function oneLine(text: string): string {
  const [first = "", second = ""] = text.split("\n").map((l) => l.trim());
  return (first.endsWith(":") ? `${first} ${second}` : first).slice(0, 200);
}

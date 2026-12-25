import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { RULE_GEN_BEFORE_VERIFY, RULE_SHIP_WITHOUT_VERIFY, type AdvisoryFindingRow } from "./advisory.js";

/**
 * `package.json` scripts that ship without the drift gate, or that regenerate before it.
 *
 * A gate protects the paths that run it. A project can hold every other rule and still ship
 * drift, because its deploy script goes straight from build to upload. And a chain that runs
 * `meta gen` first makes `meta verify --codegen` compare fresh output with itself, which passes
 * whatever the committed code said.
 *
 * Advisory, and it leans to silence: a script whose chain reaches something this cannot read (a
 * task runner, another workspace package, a script file that does not exist) is not judged.
 */

/** A script name segment that says the script ships something. */
const SHIP_SEGMENT = /^(?:deploy|release|publish)$/i;
/** …unless another segment says it only reports on, prepares notes for or rehearses a release. */
const NOT_SHIPPING = /^(?:notes|changelog|docs|storybook|status|logs|list|check|test|dry|dryrun|rollback|undo)$/i;

const CLI = String.raw`(?<![\w-])(?:meta|metaobjects|@metaobjectsdev\/cli(?:@[^\s"']+)?)(?:\s+--?[\w-]+(?:[= ][^\s;&|"']+)?)*\s+`;
/** Any port's verify: `meta verify`, `dotnet meta verify`, `metaobjects verify`, `mvn metaobjects:verify`. */
const VERIFY = new RegExp(String.raw`${CLI}verify\b([^;&|\n]*)|\bmetaobjects:verify\b`, "g");
const GEN = new RegExp(String.raw`${CLI}gen\b([^;&|\n]*)`, "g");
/** A run of gen that writes no generated code. */
const GEN_WRITES_NOTHING = /--(?:dry-run|list|help)\b/;
/** The flags that narrow a verify to gates other than codegen. A bare verify covers codegen. */
const VERIFY_SCOPE = /--(?:db|dialect|templates|deps|replay|replay-snapshot)\b/;

/** Something that runs commands this scan cannot see. */
const OPAQUE =
  /(?:^|[\s;&|(])(?:make|just|task|turbo|nx|lerna|moon|gradle|\.\/gradlew|mvn|\.\/mvnw|cd)\s|\s(?:-r|--recursive|-w|--workspaces?|--filter|-F|--prefix|-C|--cwd)(?:[=\s]|$)/;

const PM_FLAGS = String.raw`(?:\s+--?[\w-]+(?:=[^\s;&|"']+)?)*`;
const RUN_SCRIPT = new RegExp(
  String.raw`(?:^|[\s;&|(])(?:npm|pnpm|yarn|bun)${PM_FLAGS}\s+(?:(?:run|run-script)${PM_FLAGS}\s+)?([\w:.-]+)`,
  "g",
);
const RUN_MANY = /(?:^|[\s;&|(])(?:run-s|run-p|npm-run-all|concurrently)\s+([^;&|\n]+)/g;
/** A script file the command names: `bash scripts/deploy.sh`, `bun scripts/release.ts`. */
const SCRIPT_FILE = /(?:^|[\s"'=])((?:\.{0,2}\/)?[\w@./-]+\.(?:sh|bash|js|mjs|cjs|ts|mts|py))(?=$|[\s"';&|)])/g;

interface Expanded {
  /** Every command the script reaches, in the order it runs them. */
  readonly text: string;
  /** The other scripts it runs, directly or not. */
  readonly reached: ReadonlySet<string>;
  readonly opaque: boolean;
}

function expand(name: string, scripts: ReadonlyMap<string, string>, dir: string, stack: readonly string[]): Expanded {
  const reached = new Set<string>();
  let opaque = false;
  const parts: string[] = [];
  for (const part of [`pre${name}`, name, `post${name}`]) {
    const body = scripts.get(part);
    if (body === undefined || stack.includes(part)) continue;
    if (OPAQUE.test(body)) opaque = true;
    // What each reference expands to goes where the reference stands, so order is kept.
    const inserts: { at: number; text: string }[] = [];
    const follow = (ref: string, at: number): void => {
      if (!scripts.has(ref) || ref === part) return;
      const inner = expand(ref, scripts, dir, [...stack, part]);
      reached.add(ref);
      for (const r of inner.reached) reached.add(r);
      opaque ||= inner.opaque;
      inserts.push({ at, text: inner.text });
    };
    for (const m of body.matchAll(RUN_SCRIPT)) follow(m[1]!, m.index);
    for (const m of body.matchAll(RUN_MANY)) {
      if (m[1]!.includes("*")) opaque = true;
      for (const w of m[1]!.split(/[\s"']+/)) follow(w.replace(/^(?:npm|pnpm|yarn|bun):/, ""), m.index);
    }
    for (const m of body.matchAll(SCRIPT_FILE)) {
      const text = readScriptFile(join(dir, m[1]!));
      if (text === undefined) opaque = true;
      else inserts.push({ at: m.index, text });
    }
    let out = "";
    let from = 0;
    for (const i of inserts.sort((a, b) => a.at - b.at)) {
      out += `${body.slice(from, i.at)}\n${i.text}\n`;
      from = i.at;
    }
    parts.push(out + body.slice(from));
  }
  return { text: parts.join("\n"), reached, opaque };
}

function readScriptFile(abs: string): string | undefined {
  try {
    if (!existsSync(abs) || statSync(abs).size > 512 * 1024) return undefined;
    // A comment naming the command does not run it.
    return readFileSync(abs, "utf8").replace(/^\s*(?:#|\/\/|\*).*$/gm, "");
  } catch {
    return undefined;
  }
}

const ships = (name: string): boolean => {
  const segments = name.split(/[:\-_./]/);
  return segments.some((s) => SHIP_SEGMENT.test(s)) && !segments.some((s) => NOT_SHIPPING.test(s));
};

/** Does the chain regenerate and only then ask whether the generated code drifted? */
function gensBeforeVerify(text: string): boolean {
  const gen = [...text.matchAll(GEN)].find((m) => !GEN_WRITES_NOTHING.test(m[1] ?? ""));
  if (gen === undefined) return false;
  const codegen = [...text.matchAll(VERIFY)].filter((m) => /--codegen\b/.test(m[1] ?? "") || !VERIFY_SCOPE.test(m[1] ?? ""));
  // A verify already run before the gen judged the committed code; a second one is harmless.
  return codegen.length > 0 && codegen.every((m) => m.index > gen.index);
}

/** The findings of one `package.json`; none when the directory has no readable one. */
export function scanShipScripts(dir: string, file = "package.json"): AdvisoryFindingRow[] {
  let source: string;
  let scripts: Map<string, string>;
  try {
    source = readFileSync(join(dir, "package.json"), "utf8");
    const declared = (JSON.parse(source) as { scripts?: Record<string, unknown> }).scripts ?? {};
    scripts = new Map(Object.entries(declared).filter((e): e is [string, string] => typeof e[1] === "string"));
  } catch {
    return [];
  }
  const scriptsAt = Math.max(0, source.search(/"scripts"\s*:/));
  const row = (rule: string, name: string, advice: string): AdvisoryFindingRow => {
    const at = source.indexOf(`${JSON.stringify(name)}:`, scriptsAt);
    const line = at === -1 ? 0 : source.slice(0, at).split("\n").length;
    return { file, line, rule, construct: name, message: `${file}:${line} — script "${name}" ${advice}` };
  };

  const expanded = new Map([...scripts.keys()].map((n) => [n, expand(n, scripts, dir, [])] as const));
  const misordered = new Set([...expanded].filter(([, e]) => gensBeforeVerify(e.text)).map(([n]) => n));
  const out: AdvisoryFindingRow[] = [];
  for (const [name, e] of expanded) {
    // Reported where the order is written, not again on each script that runs that one.
    if (misordered.has(name) && ![...e.reached].some((r) => misordered.has(r))) {
      out.push(row(RULE_GEN_BEFORE_VERIFY, name,
        "runs `meta gen` before `meta verify`, so the codegen gate compares fresh output with itself and " +
        "always passes. Run `meta verify --codegen` first, on the committed code."));
    }
    if (ships(name) && !e.opaque && [...e.text.matchAll(VERIFY)].length === 0) {
      out.push(row(RULE_SHIP_WITHOUT_VERIFY, name,
        "ships without running `meta verify`, so drift reaches what it ships unchecked. Put `meta verify` " +
        "first in the script, or decline this with a reason if another step on this path already blocks on it."));
    }
  }
  return out;
}

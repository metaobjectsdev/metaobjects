// Parse check of the TypeScript a `meta gen` run emitted, run before anything is written
// (`RunGenOpts.checkEmitted`). The three-way merge, the zero-write regeneration and
// `meta verify --codegen` all compare text and never read it as code, so output that does not
// parse passed every one of them and the adopter's build was the first thing to object. The
// reported case: an owned 1.2 entity composer joined the engine's fragments with ts-poet's
// `joinCode`, which prints each fragment's imports again, and every entity file declared
// `import { z } from "zod"` twice.
//
// The parser is the one `jiti` already carries to load `metaobjects.config.ts` (Babel's), so
// the check adds no dependency. It reports syntax errors and the early errors a module parser
// raises, a binding declared twice among them; it does not type-check.
import { extname, relative } from "node:path";
import { createJiti } from "jiti";

const CHECKED = new Set([".ts", ".tsx", ".mts", ".cts"]);
/** Declaration files hold ambient declarations a module parser refuses (`export const a: number;`). */
const DECLARATION_FILE = /\.d\.[mc]?ts$/;
const ERROR_MARK = "__JITI_ERROR__ = ";
/** Babel's message for valid syntax behind a parser plugin it was not given: its limit, not the output's. */
const MISSING_PLUGIN = "Support for the experimental syntax";

/**
 * Stops Babel once the file is parsed and its bindings are collected, which is where every error
 * this check reports is raised, and calls `onParsed`. A plugin's `pre` runs after that and before
 * the transform, whose output nobody reads here and which is most of the work.
 */
function stopAfterParse(onParsed: () => void): () => { name: string; pre(): never } {
  return () => ({
    name: "metaobjects-stop-after-parse",
    pre() {
      onParsed();
      throw new Error("parsed");
    },
  });
}

interface JitiParseError {
  line?: number;
  column?: number;
  message?: string;
}

let parser: ReturnType<typeof createJiti> | undefined;

function parseError(fullPath: string, content: string): JitiParseError | undefined {
  // No disk cache: a check writes nothing.
  parser ??= createJiti(import.meta.url, { fsCache: false, moduleCache: false, jsx: true });
  // Global-hooks hygiene, as in `loadMetaobjectsConfig`. Babel's rewrite-stack-trace replaces
  // `Error.prepareStackTrace` the first time it runs in a process and never again. On Bun the
  // value it wraps is Bun's native default, which throws `TypeError: First argument must be an
  // Error object` for an ES5-style error constructor (libsql's `SqliteError`), so a leaked
  // wrapper turns every later such error into that TypeError. Because the installer runs only
  // once, a leak here cannot be undone by the config loader's own restore: snapshot and restore.
  const prepareStackTraceBefore = Error.prepareStackTrace;
  const stackTraceLimitBefore = Error.stackTraceLimit;
  let out: string;
  let parsedWhole = false;
  try {
    out = parser.transform({
      source: content,
      filename: fullPath,
      ts: true,
      jsx: true,
      babel: {
        parserOpts: { plugins: ["decoratorAutoAccessors"] },
        plugins: [stopAfterParse(() => { parsedWhole = true; })],
      },
    });
  } finally {
    if (Error.prepareStackTrace !== prepareStackTraceBefore) Error.prepareStackTrace = prepareStackTraceBefore;
    if (Error.stackTraceLimit !== stackTraceLimitBefore) Error.stackTraceLimit = stackTraceLimitBefore;
  }
  if (parsedWhole) return undefined;
  const at = out.indexOf(ERROR_MARK);
  if (at === -1) return undefined;
  const json = out.slice(at + ERROR_MARK.length).split("\n")[0]!.replace(/;\s*$/, "");
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return {};
  }
  if (typeof parsed !== "object" || parsed === null) return {};
  const err = parsed as JitiParseError;
  return err.message?.startsWith(MISSING_PLUGIN) ? undefined : err;
}

/**
 * One line per emitted TypeScript file that does not parse: the path (relative to `root`
 * when given), the generator that emitted it, and the parser's position and message.
 */
export function emittedTypeScriptProblems(
  files: readonly { fullPath: string; content: string; generatedBy: string }[],
  root?: string,
): string[] {
  const problems: string[] = [];
  for (const f of files) {
    if (!CHECKED.has(extname(f.fullPath)) || DECLARATION_FILE.test(f.fullPath)) continue;
    const err = parseError(f.fullPath, f.content);
    if (err === undefined) continue;
    const where = root !== undefined ? relative(root, f.fullPath) : f.fullPath;
    const pos = err.line !== undefined ? ` line ${err.line}${err.column !== undefined ? `:${err.column}` : ""}` : "";
    const msg = (err.message ?? "parse error").split("\n")[0]!.replace(/\s*\(\d+:\d+\)$/, "");
    problems.push(`${where} (generator "${f.generatedBy}")${pos}: ${msg}`);
  }
  return problems;
}

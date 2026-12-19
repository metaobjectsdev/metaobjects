// Repository integrity gate for shipped agent guidance and route-doc helpers.
//
// Enforces two invariants on `agent-context/`, the shipped agent-context trees
// (`agent-context-shipped/`, Python and Rust embedded copies), the five ports' route-doc
// helpers, and the guarding-generated-routes recipe:
//
//   1. No shipped skill, template, generated route comment or recipe tells an agent to
//      hand-write a route, endpoint, verb, controller, auth or permission check. True
//      negatives (audit hunts, "over a hand-written body", port-gap notes) live on
//      `agent-context/shared/guidance-allowlist.yaml` with a written reason; unused
//      entries fail the check so an allowlist entry cannot outlive its text.
//   2. None of those files contains invisible or bidirectional Unicode characters
//      (U+200B-U+200F, U+202A-U+202E, U+2066-U+2069, U+FEFF). There is no allowlist
//      for hidden Unicode.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { extname, join, relative, sep } from "node:path";
import { parse as parseYaml } from "yaml";
import { SHARED_DIR } from "./joined-capabilities.js";

export const GUIDANCE_ALLOWLIST_FILE = `${SHARED_DIR}/guidance-allowlist.yaml`;

/** Source trees whose shipped copies are checked beside `agent-context/`. */
export const SHIPPED_TREES: readonly string[] = [
  "agent-context-shipped",
  "server/python/src/metaobjects/agent_context/shipped",
  "server/rust/metaobjects-cli/agent-context-shipped",
];

/** Route-doc helpers in all five ports, plus the guarding recipe they mirror. */
export const ROUTE_DOC_HELPERS: readonly string[] = [
  "server/typescript/packages/codegen-ts/src/routes-expose.ts",
  "server/typescript/packages/codegen-ts/src/templates/routes-index.ts",
  "server/csharp/MetaObjects.Codegen/Generators/RoutesGenerator.cs",
  "server/java/codegen-spring/src/main/java/com/metaobjects/generator/spring/SpringControllerGenerator.java",
  "server/java/codegen-kotlin/src/main/kotlin/com/metaobjects/generator/kotlin/KotlinSpringControllerGenerator.kt",
  "server/python/src/metaobjects/codegen/generators/router_generator.py",
  "docs/recipes/guarding-generated-routes.md",
];

/** Every invisible or bidirectional Unicode code point forbidden in guidance and route docs. */
export const FORBIDDEN_UNICODE_CODE_POINTS: readonly number[] = [
  0x200b, 0x200c, 0x200d, 0x200e, 0x200f,
  0x202a, 0x202b, 0x202c, 0x202d, 0x202e,
  0x2066, 0x2067, 0x2068, 0x2069,
  0xfeff,
];

const FORBIDDEN_UNICODE_RE = /[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g;
const HAND_WRITE_RE = /\bhand-writ(?:e|es|ing|ten)\b/i;
const FORBIDDEN_TOPIC_RE = /\b(?:routes?|endpoints?|verbs?|controllers?|auth(?:entication|orization)?|permission\s+checks?)\b/i;

export interface AllowedGuidancePhrase {
  file: string;
  /** The sentence with whitespace collapsed; must match exactly. */
  text: string;
  reason: string;
}

export interface GuidanceIntegrityFinding {
  file: string;
  kind: "forbidden-hand-write" | "forbidden-unicode";
  /** Flagged sentence (for forbidden-hand-write) or code point + line:column (for forbidden-unicode). */
  text: string;
}

export interface GuidanceIntegrityResult {
  findings: GuidanceIntegrityFinding[];
  unusedAllowed: AllowedGuidancePhrase[];
}

function walk(abs: string): string[] {
  if (!existsSync(abs)) return [];
  if (!statSync(abs).isDirectory()) return [abs];
  const out: string[] = [];
  for (const name of readdirSync(abs).sort()) {
    out.push(...walk(join(abs, name)));
  }
  return out;
}

function isDerivedPath(rel: string): boolean {
  return (
    rel === "agent-context/shared/generated/capabilities.json" ||
    SHIPPED_TREES.some((dir) => rel === dir || rel.startsWith(`${dir}/`))
  );
}

function isAllowlistFile(rel: string): boolean {
  return (
    rel === `agent-context/${GUIDANCE_ALLOWLIST_FILE}` ||
    rel === `agent-context/${SHARED_DIR}/claim-allowlist.yaml`
  );
}

/** Collapse runs of whitespace to single spaces and trim. */
export function normalizeSentence(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

function splitSentences(block: string): string[] {
  const clean = normalizeSentence(block);
  if (clean.length === 0) return [];
  return clean
    .split(/(?<=[.!?](?:\*\*|[*`")\]])?)\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/** Strip list-item / heading / conformance-review layer prefixes so a shared sentence matches its source. */
function stripBlockPrefix(block: string): string {
  let s = block.trim();
  s = s.replace(/^#{1,6}\s+/, "");
  s = s.replace(/^(?:[-*]|\d+\.)\s+/, "");
  s = s.replace(/^\*Layers:\s*[^*]+\*\s*/, "");
  s = s.replace(/^Generated in [^.]+ only: a hand-written copy in the other ports' code is expected\.\s*/, "");
  return s.trim();
}

/** Extract sentences from markdown / mustache text, tagging whether each came from a generated shared block. */
export function markdownSentences(text: string): Array<{ text: string; inSharedBlock: boolean }> {
  const out: Array<{ text: string; inSharedBlock: boolean }> = [];
  let inShared = false;
  let cur: string[] = [];
  let curShared = false;

  const flush = (): void => {
    if (cur.length === 0) return;
    const joined = stripBlockPrefix(cur.join(" "));
    for (const s of splitSentences(joined)) {
      out.push({ text: s, inSharedBlock: curShared });
    }
    cur = [];
  };

  for (const rawLine of text.split("\n")) {
    const trimmed = rawLine.trim();
    if (/^<!--\s*shared:start\b/.test(trimmed)) {
      flush();
      inShared = true;
      continue;
    }
    if (/^<!--\s*shared:end\b/.test(trimmed)) {
      flush();
      inShared = false;
      continue;
    }
    if (/^```/.test(trimmed)) {
      flush();
      continue;
    }
    if (trimmed === "") {
      flush();
      continue;
    }
    if (trimmed.startsWith("|") && trimmed.endsWith("|")) {
      flush();
      const cells = trimmed.slice(1, -1).split("|");
      for (const cell of cells) {
        if (/^:?-+:?$/.test(cell.trim())) continue;
        for (const s of splitSentences(cell)) {
          out.push({ text: s, inSharedBlock: inShared });
        }
      }
      continue;
    }
    if (/^(?:[-*]|\d+\.)\s+/.test(trimmed) || /^#{1,6}\s+/.test(trimmed)) {
      flush();
      curShared = inShared;
      cur.push(trimmed);
      continue;
    }
    if (cur.length === 0) curShared = inShared;
    cur.push(trimmed);
  }
  flush();
  return out;
}

/** Collect every string leaf in a parsed JSON or YAML value. */
function collectStrings(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") {
    out.push(value);
  } else if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, out);
  } else if (value !== null && typeof value === "object") {
    for (const v of Object.values(value)) collectStrings(v, out);
  }
  return out;
}

/**
 * Extract sentences from comments and string literals in a source file (`.ts`, `.cs`, `.java`,
 * `.kt`, `.py`) so multi-line doc comments and emitted doc arrays stay intact as sentences.
 */
export function codeDocSentences(source: string): string[] {
  const out: string[] = [];
  const pushText = (raw: string): void => {
    const cleaned = raw
      .split("\n")
      .map((l) => l.trim().replace(/^\/\/\/\s?|^\/\/\s?|^\/\*\*?\s?|\*\/$|^\*\s?|^#\s?/, ""))
      .join("\n");
    for (const para of cleaned.split(/\n\s*\n/)) {
      for (const s of splitSentences(para)) out.push(s);
    }
  };

  // 1. Block comments (/* ... */) and Python triple-quoted docstrings (""" ... """ / ''' ... ''').
  for (const m of source.matchAll(/\/\*[\s\S]*?\*\/|"""[\s\S]*?"""|'''[\s\S]*?'''/g)) {
    const inner = m[0]
      .replace(/^\/\*\*?|\*\/$/g, "")
      .replace(/^"""|"""$/g, "")
      .replace(/^'''|'''$/g, "");
    pushText(inner);
  }

  // 2. Consecutive single-line comments (//, ///, #) outside block comments.
  const commentGroup: string[] = [];
  const flushCommentGroup = (): void => {
    if (commentGroup.length === 0) return;
    pushText(commentGroup.join("\n"));
    commentGroup.length = 0;
  };
  for (const line of source.split("\n")) {
    const m = /^\s*(?:\/\/\/?|#)(.*)$/.exec(line);
    if (m) commentGroup.push(m[1]!);
    else flushCommentGroup();
  }
  flushCommentGroup();

  // 3. Consecutive lines carrying string literals (e.g. `w.Line("...")`, `out.add("...")`, arrays).
  const stringGroup: string[] = [];
  const flushStringGroup = (): void => {
    if (stringGroup.length === 0) return;
    pushText(stringGroup.join("\n"));
    stringGroup.length = 0;
  };
  const STRING_LIT_RE = /(?<!\\)(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|`((?:\\.|[^`\\])*)`)/g;
  for (const line of source.split("\n")) {
    const trimmed = line.trim();
    // Skip triple-quoted delimiters and plain comment lines already handled above.
    if (
      trimmed.startsWith("//") ||
      trimmed.startsWith("#") ||
      trimmed.startsWith("*") ||
      trimmed.startsWith("/*") ||
      trimmed.includes('"""') ||
      trimmed.includes("'''")
    ) {
      flushStringGroup();
      continue;
    }
    const parts: string[] = [];
    for (const m of line.matchAll(STRING_LIT_RE)) {
      const val = (m[1] ?? m[2] ?? m[3] ?? "").replace(/\\"/g, '"').replace(/\\'/g, "'");
      if (val.length > 0) parts.push(val);
    }
    if (parts.length === 0) {
      flushStringGroup();
    } else {
      const joined = parts.join(" ").trim();
      if (joined === "") flushStringGroup();
      else stringGroup.push(joined);
    }
  }
  flushStringGroup();

  return out;
}

/** Find every forbidden invisible or bidirectional Unicode character in `text`. */
export function findForbiddenUnicode(text: string): Array<{ codePoint: string; line: number; column: number }> {
  const hits: Array<{ codePoint: string; line: number; column: number }> = [];
  let line = 1;
  let lineStart = 0;
  let cursor = 0;
  for (const m of text.matchAll(FORBIDDEN_UNICODE_RE)) {
    const idx = m.index!;
    while (cursor < idx) {
      if (text.charCodeAt(cursor) === 10) {
        line++;
        lineStart = cursor + 1;
      }
      cursor++;
    }
    const cp = m[0].codePointAt(0)!;
    hits.push({
      codePoint: `U+${cp.toString(16).toUpperCase().padStart(4, "0")}`,
      line,
      column: idx - lineStart + 1,
    });
  }
  return hits;
}

/** Whether `sentence` contains forbidden hand-write phrasing near a route/auth/permission topic. */
export function isForbiddenHandWriteSentence(sentence: string): boolean {
  return HAND_WRITE_RE.test(sentence) && FORBIDDEN_TOPIC_RE.test(sentence);
}

export function loadGuidanceAllowlist(contentRoot: string): AllowedGuidancePhrase[] {
  const p = join(contentRoot, GUIDANCE_ALLOWLIST_FILE);
  if (!existsSync(p)) return [];
  const raw = parseYaml(readFileSync(p, "utf8")) as { allowed?: AllowedGuidancePhrase[] } | null;
  return (raw?.allowed ?? []).map((a) => ({
    ...a,
    text: normalizeSentence(a.text),
  }));
}

function extractSentencesForFile(rel: string, content: string): Array<{ text: string; derived: boolean }> {
  const ext = extname(rel).toLowerCase();
  const derivedFile = isDerivedPath(rel);
  if (ext === ".md" || ext === ".mustache") {
    return markdownSentences(content).map((s) => ({ text: s.text, derived: derivedFile || s.inSharedBlock }));
  }
  if (ext === ".yaml" || ext === ".yml") {
    const parsed = parseYaml(content);
    const out: Array<{ text: string; derived: boolean }> = [];
    for (const s of collectStrings(parsed)) {
      for (const sent of markdownSentences(s)) out.push({ text: sent.text, derived: derivedFile });
    }
    return out;
  }
  if (ext === ".json") {
    const parsed = JSON.parse(content) as unknown;
    const out: Array<{ text: string; derived: boolean }> = [];
    for (const s of collectStrings(parsed)) {
      for (const sent of markdownSentences(s)) out.push({ text: sent.text, derived: derivedFile });
    }
    return out;
  }
  if (ext === ".ts" || ext === ".cs" || ext === ".java" || ext === ".kt" || ext === ".py") {
    return codeDocSentences(content).map((text) => ({ text, derived: derivedFile }));
  }
  return splitSentences(content).map((text) => ({ text, derived: derivedFile }));
}

/**
 * Run the repository guidance-integrity gate on `repoRoot`.
 * Checks `agent-context/`, every shipped tree present under `repoRoot`, and every route-doc helper.
 */
export function checkGuidanceIntegrity(repoRoot: string): GuidanceIntegrityResult {
  const contentRoot = join(repoRoot, "agent-context");
  const allowed = loadGuidanceAllowlist(contentRoot);
  const used = new Set<AllowedGuidancePhrase>();
  const allowedByText = new Map<string, AllowedGuidancePhrase[]>();
  for (const a of allowed) {
    allowedByText.set(a.text, [...(allowedByText.get(a.text) ?? []), a]);
  }

  const files = new Set<string>();
  for (const dir of ["agent-context", ...SHIPPED_TREES]) {
    for (const abs of walk(join(repoRoot, dir))) files.add(abs);
  }
  for (const rel of ROUTE_DOC_HELPERS) {
    const abs = join(repoRoot, rel);
    if (existsSync(abs)) files.add(abs);
  }

  const findings: GuidanceIntegrityFinding[] = [];
  const seen = new Set<string>();
  const pushFinding = (f: GuidanceIntegrityFinding): void => {
    const key = `${f.kind}\0${f.file}\0${f.text}`;
    if (seen.has(key)) return;
    seen.add(key);
    findings.push(f);
  };

  for (const abs of [...files].sort()) {
    const rel = relative(repoRoot, abs).split(sep).join("/");
    const content = readFileSync(abs, "utf8");

    // Check 1: invisible / bidirectional Unicode (never allowlisted).
    for (const hit of findForbiddenUnicode(content)) {
      pushFinding({
        file: rel,
        kind: "forbidden-unicode",
        text: `${hit.codePoint} at line ${hit.line}, column ${hit.column}`,
      });
    }

    // Check 2: forbidden hand-write phrasing.
    if (isAllowlistFile(rel)) continue;
    for (const { text, derived } of extractSentencesForFile(rel, content)) {
      if (!isForbiddenHandWriteSentence(text)) continue;
      if (derived) {
        const matches = allowedByText.get(text);
        if (matches && matches.length > 0) continue;
      } else {
        const match = allowed.find((a) => a.file === rel && a.text === text);
        if (match) {
          used.add(match);
          continue;
        }
      }
      pushFinding({ file: rel, kind: "forbidden-hand-write", text });
    }
  }

  return {
    findings,
    unusedAllowed: allowed.filter((a) => !used.has(a)),
  };
}

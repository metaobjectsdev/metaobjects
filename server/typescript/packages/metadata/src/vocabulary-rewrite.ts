// server/typescript/packages/metadata/src/vocabulary-rewrite.ts
//
// The raw-document rewriter behind `meta upgrade`.
//
// WHY IT CANNOT USE THE LOADER — the constraint that shapes everything here. Once an
// attribute is deregistered, metadata carrying it FAILS THE LOAD; that is the point of a
// retirement. So load → transform → canonical-serialize is impossible: the input does not
// load, and the canonical serializer needs a loaded model. This operates on RAW TEXT.
//
// That is also what makes the upgrade path exist at all. An adopter installs the new CLI and
// runs this against metadata the new CLI REFUSES. A fixer that needed a successful load
// would be a chicken-and-egg with no exit.
//
// SURGICAL, NOT PARSE-AND-REPRINT. Adopters author JSONC with comments and meaningful key
// order — `meta gen`'s output order, review conventions, "do not reorder" notes. A
// round-trip through JSON.parse/stringify destroys all of it while reporting success. So
// every edit here is a span replacement on the original text, and any region we did not
// deliberately change comes back byte-identical.
//
// IT SCOPES EVERY OCCURRENCE, NOT EVERY FILE. Retirements are type-scoped — `@unique` is
// retired on `identity.secondary` and perfectly live on a field — so the governing type is
// a property of WHERE the attribute sits, not of the document it sits in. A file-level
// scope was the original shape and it was wrong in both directions: a caller that ran one
// pass per type key present in the file let the `identity.secondary` scope reach a
// `field.string`'s `@unique` (branding live vocabulary retired, and with a `dropAttr` entry
// DELETING it), and reported every wildcard-scoped refusal once per subtype key in the file.
// `scopeRanges` below recovers the enclosing `"<type>.<subType>"` for each occurrence, so
// one pass over the document answers both correctly.
//
// CANONICAL JSON ONLY — YAML lives in `core/vocabulary-rewrite-yaml.ts`, not here. This
// module is reachable from `src/index.ts`, which may not import the Node-only `yaml`
// package, so the YAML arm sits behind its own package subpath and `meta upgrade`
// dynamic-imports it. The split is a bundling constraint, not a difference in contract: both
// arms return the same result shape, scope every occurrence the same way, and refuse the
// same retirements.
//
// The reason YAML gets a parser and this arm does not: a hand-rolled YAML mode was tried
// here first and shipped a file-corrupting bug — a multi-item block sequence lost every item
// but the first, because a scanner stops at a newline — while the dominant authoring style
// (flow mappings, `{ name: x, readOnly: true }`) was not matched at all. YAML's value extent
// is not derivable by scanning; JSON's is.
//
// IT ALSO RESOLVES ATTRIBUTE CONTRADICTIONS — two LIVE attributes that may not sit on one
// node (`attr-contradictions.ts`). Same machinery, different match: a retirement finds one
// key, a contradiction finds a PAIR inside one node body, which is exactly what `scopeRanges`
// already answers. Doing it by proximity instead ("a `fields` with an `expr` near it") was
// tried and took a `fields` whose neighbouring `expr` belonged to a SIBLING node.
//
// IT REFUSES WHAT IT CANNOT KNOW. A retirement with no `rewrite` (`@status: abandoned`) is
// reported, never guessed at. Deleting the node, retyping it, and fixing the residue it
// describes are all defensible, and a wrong guess emits metadata that LOADS and means
// something different — strictly worse than leaving it alone, because the adopter would
// believe the migration finished.

import { ATTR_CONTRADICTIONS, contradictionScopeMatches } from "./attr-contradictions.js";
import type { AttrContradiction } from "./attr-contradictions.js";
import { FIELD_ATTR_DEFAULT, FIELD_ATTR_SECRET, FIELD_SUBTYPE_ENUM } from "./core/field/field-constants.js";
import { FIELD_ATTR_DB_DEFAULT } from "./persistence/db/db-constants.js";
import { databaseDefaultSpelling } from "./persistence/db/default-expression.js";
import { TYPE_FIELD, TYPE_OBJECT } from "./shared/base-types.js";
import {
  RETIRED_VOCABULARY,
  note,
  scopeMatches,
  type RetiredEntry,
  type RetirementNote,
} from "./retired-vocabulary.js";
import { RESERVED_KEY_CHILDREN, RESERVED_KEY_NAME, RESERVED_KEY_PACKAGE } from "./shared/structural.js";
import { ownerCandidateKeys, splitChildTail } from "./naming-refs.js";
import { expandPackageForPath } from "./parser-core.js";
import {
  VIEW_PASSWORD_KEY,
  VIEW_PASSWORD_SECRET_SINCE,
  declaredNodes,
  qualifiedDeclarationName,
  secretNotice,
  type DeclaredNode,
  type EnclosingObject,
  type RewriteNotice,
} from "./credential-rewrite.js";

export interface RewriteChange {
  /** Attribute name, without the sigil. */
  readonly attr: string;
  readonly from: string;
  readonly to: string;
  /** 1-indexed line in the ORIGINAL document. */
  readonly line: number;
}

export interface RewriteRefusal extends RetirementNote {
  /** What was refused, ready to print: `@status` for an attribute, `origin.collection` for
   *  a retired subtype. Carries its own sigil so a caller never has to guess which. */
  readonly subject: string;
  readonly value?: string;
  readonly line: number;
  /** The vocabulary still loads; only the rewrite was withheld. */
  readonly stillAccepted?: boolean;
}

/**
 * The refusal for an authored `<type>.base`, or `undefined` when `typeKey` is not one.
 *
 * Shared by BOTH rewriters. Their detection legitimately differs — one walks JSON key
 * ranges, the other YAML node spans — but the verdict does not, and the `why` plus the
 * migration path were spelled out twice, byte-identically, in two files. A message an
 * adopter reads is a contract: two copies are two places for the next wording or the next
 * guide path to reach one and not the other, and the reader has no way to tell which arm
 * answered them.
 *
 * `line` is deliberately NOT returned. It is the one part that genuinely differs between
 * the arms (a JSON key index vs a YAML span start), so each caller supplies its own.
 *
 * An authored `base` is a LOAD ERROR, not a retirement — the anchor was never authorable,
 * and three of five ports accepted it anyway until 1.0. It is reported here for the same
 * reason retired subtypes are: `meta upgrade` is the command an adopter runs to ask "what
 * does the new version need me to change?", and answering "nothing" about the change the
 * migration guide LEADS WITH is worse than not being asked. It is a REFUSAL rather than a
 * rewrite because choosing the concrete subtype is a decision about what the node IS,
 * which no rewriter can make.
 */
export function authoredBaseRefusal(
  typeKey: string,
  abstractAnchorTypes: readonly string[] | undefined,
): Omit<RewriteRefusal, "line"> | undefined {
  const dot = typeKey.lastIndexOf(".");
  if (dot < 0 || typeKey.slice(dot + 1) !== "base") return undefined;
  if (!(abstractAnchorTypes ?? []).includes(typeKey.slice(0, dot))) return undefined;
  return {
    since: "1.0.0",
    why:
      `"${typeKey}" may not be authored — every "base" subtype is an abstract registry ` +
      "anchor that concrete subtypes inherit from, with no runtime semantics of its own.",
    migration: "docs/features/migrations/base-subtypes-are-not-authorable.md",
    subject: typeKey,
  };
}

export interface RewriteResult {
  readonly text: string;
  readonly changes: readonly RewriteChange[];
  readonly refusals: readonly RewriteRefusal[];
  /** Left untouched and worth acting on; unlike a refusal, the model loads as it stands. */
  readonly notices: readonly RewriteNotice[];
}

export interface RewriteOpts {
  /** Only apply retirements at or before this version. */
  readonly maxVersion?: string;
  /**
   * Types whose `<type>.base` is an ABSTRACT ANCHOR, so authoring one is a load error
   * (`ERR_ABSTRACT_SUBTYPE_AUTHORED`). Supplied by the CALLER rather than derived here,
   * because this module is deliberately registry-free — and the fact is a registry
   * question: `base` is an anchor exactly when the type registers some OTHER subtype for
   * it to anchor, which a third-party provider's base-only type does not.
   *
   * Omitted ⇒ no anchor refusals, which is the honest default for a caller that cannot
   * say. `meta upgrade` supplies the core set.
   */
  readonly abstractAnchorTypes?: readonly string[];
  /**
   * What the project's value objects are made of (`valueObjectParts`), so a shared field in one
   * file is known to reach a value object in another. Omitted ⇒ only a value object's own members
   * are recognized.
   */
  readonly valueObjectParts?: ReadonlySet<string>;
  /**
   * The fields whose `@default` may not become `@dbDefault` (`databaseDefaultClashes`), so a plain
   * value in another file or behind `extends` is known. Omitted ⇒ none.
   */
  readonly databaseDefaultClashes?: ReadonlyMap<string, string>;
}

/** `0.24.0` → `[0,24,0]`, for an ordered comparison rather than a string one. */
function parts(v: string): number[] {
  return v.split(".").map((n) => Number.parseInt(n, 10) || 0);
}

function atOrBefore(a: string, b: string): boolean {
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return d < 0;
  }
  return true;
}

/**
 * `text` with every JSONC comment overwritten by spaces (newlines kept), string literals
 * untouched. Offsets are preserved exactly, so every scan below can run on the masked copy
 * while edits are applied to the original: a `}` or `,` inside a comment can no longer end a
 * node body or a scalar value early, and a commented-out key no longer matches. A comment
 * the scan erases is also erased if its key is dropped, which is the right outcome for a
 * trailing note about that key.
 */
function maskComments(text: string): string {
  const out = text.split("");
  let inStr = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inStr) {
      if (c === "\\") i++;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') {
      inStr = true;
    } else if (c === "/" && text[i + 1] === "/") {
      for (; i < text.length && text[i] !== "\n"; i++) out[i] = " ";
    } else if (c === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      const stop = end < 0 ? text.length : end + 2;
      for (; i < stop; i++) if (text[i] !== "\n") out[i] = " ";
      i--;
    }
  }
  return out.join("");
}

/** The release `@dbDefault` arrived in, for a run capped below it. */
const DB_DEFAULT_SINCE = "1.4.0";

export function defaultExpressionInWindow(opts: RewriteOpts): boolean {
  return opts.maxVersion === undefined || atOrBefore(DB_DEFAULT_SINCE, opts.maxVersion);
}

/** Every field but an enum, whose `@default` names a member. */
export function hasDefaultExpressionScope(typeKey: string): boolean {
  return typeKey.startsWith(`${TYPE_FIELD}.`) && typeKey !== `${TYPE_FIELD}.${FIELD_SUBTYPE_ENUM}`;
}

/**
 * A field cannot hold `@default` and `@dbDefault`, itself or through `extends`. So the fields that
 * `extends` joins, with every file that redeclares one, are rewritten only when each `@default` they
 * write is a database spelling. Keyed by each field holding a spelling that must stay, to the plain
 * values it clashes with.
 */
export function databaseDefaultClashes(nodes: readonly DeclaredNode[]): ReadonlyMap<string, string> {
  const keyOf = (n: DeclaredNode): string => qualifiedDeclarationName(n.name, n.package);
  const refPkgOf = (n: DeclaredNode): string => n.extendsPackage ?? n.package ?? "";
  const objects = new Set(nodes.filter((n) => !n.isField).map(keyOf));
  const fields = new Set(nodes.filter((n) => n.isField).map(keyOf));

  const resolveCandidates = (ref: string, pkg: string): readonly string[] => {
    try {
      return ownerCandidateKeys(ref, pkg);
    } catch {
      return [];
    }
  };

  const objectSupers = new Map<string, string>();
  for (const n of nodes) {
    if (n.isField || n.extends === undefined) continue;
    const candidates = resolveCandidates(n.extends, refPkgOf(n));
    const target = candidates.find((c) => objects.has(c)) ?? candidates[0];
    if (target !== undefined) objectSupers.set(keyOf(n), target);
  }

  // Resolve a field's `extends` ref the way the loader resolves it: package-qualified owner
  // (or top-level field), walking `objectSupers` when `Note.createdAt` names an inherited field.
  const declaration = (ref: string, pkg: string): string | undefined => {
    const { owner, tail } = splitChildTail(ref);
    const candidates = resolveCandidates(owner, pkg);
    if (candidates.length === 0) return undefined;
    if (tail === "") return candidates.find((c) => fields.has(c)) ?? candidates[0];
    const resolvedOwner =
      candidates.find((c) => objects.has(c)) ??
      candidates.find((c) => fields.has(c + tail)) ??
      candidates[0];
    if (resolvedOwner === undefined) return undefined;
    const seen = new Set<string>();
    for (
      let current: string | undefined = resolvedOwner;
      current !== undefined && !seen.has(current);
      current = objectSupers.get(current)
    ) {
      seen.add(current);
      if (fields.has(current + tail)) return current + tail;
    }
    return resolvedOwner + tail;
  };

  const joined = new Map<string, string>();
  const family = (name: string): string => {
    const up = joined.get(name);
    return up === undefined ? name : family(up);
  };
  for (const n of nodes) {
    if (!n.isField || n.extends === undefined) continue;
    const target = declaration(n.extends, refPkgOf(n));
    if (target === undefined) continue;
    const [a, b] = [family(keyOf(n)), family(target)];
    if (a !== b) joined.set(a, b);
  }

  const plain = new Map<string, string[]>();
  for (const n of nodes) {
    if (n.default === undefined || databaseDefaultSpelling(n.default) !== undefined) continue;
    const key = keyOf(n);
    const where = n.file === undefined ? "" : ` (${n.file})`;
    const found = `@${FIELD_ATTR_DEFAULT}: ${JSON.stringify(n.default)} on ${key}${where}`;
    const fam = family(key);
    plain.set(fam, [...(plain.get(fam) ?? []), found]);
  }

  return new Map(nodes.flatMap((n) => {
    const key = keyOf(n);
    const others = databaseDefaultSpelling(n.default) === undefined ? undefined : plain.get(family(key));
    return others === undefined ? [] : [[key, others.join(", ")] as const];
  }));
}

/** The refusal both rewriters report for a spelling `databaseDefaultClashes` holds back. */
export function databaseDefaultRefusal(field: string, value: string, clash: string): Omit<RewriteRefusal, "line"> {
  return {
    since: DB_DEFAULT_SINCE,
    subject: `@${FIELD_ATTR_DEFAULT}`,
    value: JSON.stringify(value),
    stillAccepted: true,
    why:
      `${field} keeps @${FIELD_ATTR_DEFAULT}: ${JSON.stringify(value)}, because the same field, through extends or ` +
      `another file, also sets ${clash}. A field cannot hold both @${FIELD_ATTR_DEFAULT} and @${FIELD_ATTR_DB_DEFAULT}. ` +
      `To settle it by hand, write every one of them as @${FIELD_ATTR_DB_DEFAULT} (a plain text value as a SQL ` +
      `literal, 'abc'), or remove extends from the field that needs the other kind.`,
  };
}

function jsonString(raw: string): string | undefined {
  try {
    const v: unknown = JSON.parse(raw);
    return typeof v === "string" ? v : undefined;
  } catch {
    return undefined;
  }
}

/** 1-indexed line of `index` in `text`. */
function lineAt(text: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i++) if (text[i] === "\n") line++;
  return line;
}

/**
 * Offset just past the bracket closing the one at `open`, or undefined if unbalanced.
 * String-aware, so a brace inside a JSON string literal cannot unbalance the scan.
 */
function closingBracket(text: string, open: number): number | undefined {
  const close = text[open] === "[" ? "]" : "}";
  const openCh = text[open];
  let depth = 0;
  let inStr = false;
  for (let j = open; j < text.length; j++) {
    const c = text[j];
    if (inStr) {
      if (c === "\\") j++;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === openCh) depth++;
    else if (c === close) {
      depth--;
      if (depth === 0) return j + 1;
    }
  }
  return undefined;
}

/** One `{ "<type>.<subType>": { … } }` node body, and where it sits in the text. */
interface ScopeRange {
  readonly typeKey: string;
  /** Offset of the opening quote of the type key — where a reader would point. */
  readonly keyIndex: number;
  readonly bodyStart: number;
  readonly bodyEnd: number;
}

/**
 * Every node body in the document, in source order.
 *
 * A canonical-JSON node is `{ "<type>.<subType>": { …body… } }`, so an attribute belongs to
 * the INNERMOST body containing it — which is what makes per-occurrence scoping possible
 * without a parser we deliberately do not have.
 */
function scopeRanges(source: string): ScopeRange[] {
  const ranges: ScopeRange[] = [];
  const re = /"([a-z][A-Za-z0-9]*)\.([A-Za-z0-9_*]+)"\s*:\s*\{/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(source)) !== null) {
    const bodyStart = m.index + m[0].length - 1;
    const bodyEnd = closingBracket(source, bodyStart);
    if (bodyEnd === undefined) continue;
    ranges.push({ typeKey: `${m[1]}.${m[2]}`, keyIndex: m.index, bodyStart, bodyEnd });
  }
  return ranges;
}

/** The innermost node body containing `offset`. */
function scopeRangeAt(ranges: readonly ScopeRange[], offset: number): ScopeRange | undefined {
  let best: ScopeRange | undefined;
  for (const r of ranges) {
    if (offset <= r.bodyStart || offset >= r.bodyEnd) continue;
    // Properly nested ranges: the innermost containing one starts last.
    if (best === undefined || r.bodyStart > best.bodyStart) best = r;
  }
  return best;
}

/** The type key governing `offset`. Derived from the range so the two cannot disagree —
 *  a retirement asks WHICH type, a contradiction asks WHICH NODE, and answering them from
 *  two separate walks is how the pair-matching would drift from the scoping. */
function scopeAt(ranges: readonly ScopeRange[], offset: number): string | undefined {
  return scopeRangeAt(ranges, offset)?.typeKey;
}

/** One key occurrence: where the key starts, and where its value begins. */
interface KeySite {
  readonly keyStart: number;
  readonly afterKey: number;
}

/** Every place `attr` appears as a key inside `range`'s OWN body — a nested node's key of
 *  the same name belongs to that node, not to this one. Containment alone is not enough:
 *  a node body contains its children's bodies, so the innermost enclosing range must BE
 *  this range. That identity test is what proximity matching cannot express. */
function ownKeys(
  source: string,
  ranges: readonly ScopeRange[],
  range: ScopeRange,
  attr: string,
): KeySite[] {
  const out: KeySite[] = [];
  const re = keyPattern(attr);
  let m: RegExpExecArray | null;
  while ((m = re.exec(source)) !== null) {
    if (m.index <= range.bodyStart || m.index >= range.bodyEnd) continue;
    if (scopeRangeAt(ranges, m.index)?.bodyStart !== range.bodyStart) continue;
    out.push({ keyStart: m.index, afterKey: m.index + m[0].length });
  }
  return out;
}


/** True when `keep` holds one of the entry's `keepValues` (or the entry names none,
 *  in which case mere presence is the contradiction). */
function keepValueMatches(source: string, site: KeySite, c: AttrContradiction): boolean {
  if (c.keepValues === undefined) return true;
  const raw = valueSpan(source, site.afterKey)?.raw;
  if (raw === undefined) return false;
  return c.keepValues.some((v) => rawEquals(raw, v));
}

/** Does this key carry a string that actually says something? */
function suppliesText(source: string, site: KeySite): boolean {
  const raw = valueSpan(source, site.afterKey)?.raw;
  if (raw === undefined) return false;
  try {
    const v: unknown = JSON.parse(raw);
    return typeof v === "string" && v.trim().length > 0;
  } catch {
    return false;
  }
}

/**
 * Matches `"@name"` at a key position, plus the separator that follows, capturing the key
 * separately so a replacement can keep the original spacing.
 *
 * Deliberately NOT a full parser. A parser would have to reproduce the document to emit it,
 * which is the thing this exists to avoid; matching a key occurrence lets every untouched
 * byte survive by construction.
 */
function keyPattern(attr: string): RegExp {
  return new RegExp(`("@?${attr}")(\\s*:\\s*)`, "g");
}

/** The JSON value token starting at `from` — a scalar, or a bracketed array/object. */
function valueSpan(text: string, from: number): { start: number; end: number; raw: string } | undefined {
  let i = from;
  while (i < text.length && /\s/.test(text[i] ?? "")) i++;
  const open = text[i];
  if (open === "[" || open === "{") {
    const end = closingBracket(text, i);
    return end === undefined ? undefined : { start: i, end, raw: text.slice(i, end) };
  }
  // Scalar: to the next comma, closing brace, or newline, whichever comes first.
  let j = i;
  let inStr = false;
  for (; j < text.length; j++) {
    const c = text[j];
    if (inStr) {
      if (c === "\\") j++;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === "," || c === "}" || c === "\n") break;
  }
  // End at the last token character, not at the delimiter: the gap before it may be a
  // (masked) comment, which a value replacement must not swallow.
  const raw = text.slice(i, j).trim();
  return { start: i, end: i + raw.length, raw };
}

/** Does the raw token equal this literal? Compares JSON-decoded where possible so
 *  `"readOnly"` and `readOnly` both match a string literal. */
function rawEquals(raw: string, want: unknown): boolean {
  try {
    return JSON.parse(raw) === want;
  } catch {
    return raw === String(want);
  }
}

/**
 * The span to delete so that removing a key leaves loadable JSON.
 *
 * The arithmetic is fiddly and every branch is load-bearing, so it lives here with its
 * steps named rather than inline in the dispatch below.
 */
function dropSpan(source: string, keyStart: number, valueEnd: number): { start: number; end: number } {
  // 1. Absorb the value's trailing spaces, then its trailing comma if it has one.
  let end = valueEnd;
  while (end < source.length && /[ \t]/.test(source[end] ?? "")) end++;
  const hadTrailingComma = source[end] === ",";
  if (hadTrailingComma) end++;

  // 2. Absorb the key's own indentation, so the removal does not leave a ragged line.
  let start = keyStart;
  while (start > 0 && /[ \t]/.test(source[start - 1] ?? "")) start--;

  // 3. THE LAST-KEY CASE, found by dogfooding rather than by a unit test: when the retired
  //    attr is last in its object there IS no trailing comma — the comma belongs to the
  //    PRECEDING key. Dropping without taking it leaves `"...",\n}`, which does not parse.
  //    A tool whose whole job is producing loadable metadata cannot emit invalid JSON.
  if (!hadTrailingComma) {
    let back = start;
    while (back > 0 && /\s/.test(source[back - 1] ?? "")) back--;
    if (source[back - 1] === ",") start = back - 1;
  }

  // 4. If the key owned its whole line, take the line terminator too rather than leaving a
  //    blank line. Otherwise the key shares a line with other content, so undo step 2's
  //    indentation trim — it would eat the separating space after the preceding key's comma.
  if (source[start - 1] === "\n" && source[end] === "\n") end++;
  else if (start > 0 && source[start - 1] !== "\n" && hadTrailingComma) start = keyStart;

  return { start, end };
}

/** The node's own `name`, or "" when it declares none. */
function ownName(source: string, ranges: readonly ScopeRange[], range: ScopeRange): string {
  const site = ownKeys(source, ranges, range, RESERVED_KEY_NAME)[0];
  const raw = site === undefined ? undefined : valueSpan(source, site.afterKey)?.raw;
  return raw === undefined ? "" : raw.replace(/^"|"$/g, "");
}

/** The node's own `package`, or undefined when it declares none. */
function ownPackage(source: string, ranges: readonly ScopeRange[], range: ScopeRange): string | undefined {
  const site = ownKeys(source, ranges, range, RESERVED_KEY_PACKAGE)[0];
  const raw = site === undefined ? undefined : valueSpan(source, site.afterKey)?.raw;
  return raw === undefined ? undefined : jsonString(raw);
}

/** Effective package of `range`, folding `package` from the document root down to `range`. */
function effectivePackage(source: string, ranges: readonly ScopeRange[], range: ScopeRange): string {
  const chain: ScopeRange[] = [];
  for (let cur: ScopeRange | undefined = range; cur !== undefined; cur = scopeRangeAt(ranges, cur.keyIndex)) {
    chain.push(cur);
  }
  chain.reverse();
  let pkg = "";
  for (const r of chain) {
    const own = ownPackage(source, ranges, r);
    if (own !== undefined) pkg = expandPackageForPath(pkg, own);
  }
  return pkg;
}

/** The object a field is declared in; undefined for a top-level field. */
function enclosingObject(source: string, ranges: readonly ScopeRange[], field: ScopeRange): EnclosingObject | undefined {
  const outer = scopeRangeAt(ranges, field.keyIndex);
  if (outer === undefined || !outer.typeKey.startsWith(`${TYPE_OBJECT}.`)) return undefined;
  return { typeKey: outer.typeKey, name: ownName(source, ranges, outer) };
}

/** What one raw canonical-JSON document declares; nothing when it does not parse. */
export function jsonDeclaredNodes(original: string): DeclaredNode[] {
  try {
    return declaredNodes(JSON.parse(maskComments(original)));
  } catch {
    return [];
  }
}

/**
 * Rewrite retired vocabulary in one raw canonical-JSON metadata document.
 *
 * Pure: no filesystem, no loader, no registry. Returns the new text plus every change and
 * every refusal, so a caller can print a diff and exit non-zero when work remains.
 */
export function rewriteDocument(original: string, opts: RewriteOpts = {}): RewriteResult {
  // Scan the comment-masked copy; apply edits to the original (offsets are identical).
  const source = maskComments(original);
  const changes: RewriteChange[] = [];
  const refusals: RewriteRefusal[] = [];
  const notices: RewriteNotice[] = [];

  // Edits are collected as spans against the ORIGINAL text and applied in one pass at the
  // end, right-to-left. Rewriting incrementally would invalidate every later offset.
  const edits: { start: number; end: number; text: string }[] = [];

  const inWindow = (e: RetiredEntry): boolean =>
    opts.maxVersion === undefined || atOrBefore(e.since, opts.maxVersion);
  const ranges = scopeRanges(source);

  // A retired SUBTYPE has no attribute to rewrite — the node itself has to be re-modelled
  // (`origin.collection` becomes `origin.aggregate @agg: collect`), which is a judgment the
  // adopter makes. Reporting it is what keeps `meta upgrade` from exiting 0 on a document
  // that still will not load; it used to be filtered out entirely and was invisible.
  for (const r of ranges) {
    for (const entry of RETIRED_VOCABULARY) {
      if (entry.isSubTypeRetirement !== true || !inWindow(entry)) continue;
      if (`${entry.type}.${entry.subType}` !== r.typeKey) continue;
      refusals.push({ ...note(entry), subject: r.typeKey, line: lineAt(source, r.keyIndex) });
    }
  }

  // An authored `<type>.base` — see authoredBaseRefusal for why this is reported at all.
  // Only the LINE is this arm's own; the verdict is shared with the YAML rewriter.
  for (const r of ranges) {
    const refusal = authoredBaseRefusal(r.typeKey, opts.abstractAnchorTypes);
    if (refusal !== undefined) {
      refusals.push({ ...refusal, line: lineAt(source, r.keyIndex) });
    }
  }

  // ── Attribute contradictions: two LIVE attrs that may not sit on one node ──
  //
  // Matched per NODE, not per occurrence, because the illegal thing is the pair. `ownKeys`
  // supplies the node-identity test the proximity approach could not: a `@fields` and an
  // `@expr` that merely appear near each other may belong to different siblings.
  //
  // THE TWO SIDES ARE ASKED DIFFERENT QUESTIONS, mirroring the loader's Rule 1a exactly
  // (`validation-passes.ts`, `hasFieldsAttr` vs `hasExpr`). The DROP side counts on
  // PRESENCE — `@fields: []` beside `@expr` is still a declaration of both, and is the case
  // where the discard is total. The KEEP side counts only when it actually supplies a key,
  // so `@expr: ""` beside `@fields` is a plain column index the loader accepts and this
  // must not touch. If those two predicates ever diverge, this deletes an attribute from a
  // document that was loading.
  //
  // IT SEES ONLY THIS NODE'S OWN TEXT. A node declaring `@expr` while INHERITING `@fields`
  // through `extends` contradicts itself in the loaded model and not on the page, and no
  // raw-text rewriter can resolve a super-reference. That case stays a refusal from the
  // loader — correctly, since the fix is on the parent and is the adopter's call.
  for (const range of ranges) {
    for (const c of ATTR_CONTRADICTIONS) {
      if (opts.maxVersion !== undefined && !atOrBefore(c.since, opts.maxVersion)) continue;
      if (!contradictionScopeMatches(c, range.typeKey)) continue;
      // `keep` must be present AND, when the entry names values, hold one of them —
      // otherwise @status and @implementedBy would contradict on every status.
      if (!ownKeys(source, ranges, range, c.keep).some(
        (k) => suppliesText(source, k) && keepValueMatches(source, k, c),
      )) continue;

      for (const site of ownKeys(source, ranges, range, c.drop)) {
        const span = valueSpan(source, site.afterKey);
        if (span === undefined) continue;
        const { start, end } = dropSpan(source, site.keyStart, span.end);
        edits.push({ start, end, text: "" });
        changes.push({
          attr: c.drop,
          from: c.drop,
          to: `(removed — @${c.keep} keys this node)`,
          line: lineAt(source, site.keyStart),
        });
      }
    }
  }

  // ── Credential marker migration (1.4.0): add `@secret: true` beside `view.password` ──
  //
  // `view.password` keeps its masked UI input, so it is NOT removed — `@secret: true` is
  // added on the enclosing `field.*` node when absent. Idempotent: a field already declaring
  // `@secret` (or `secret`) is left untouched.
  if (opts.maxVersion === undefined || atOrBefore(VIEW_PASSWORD_SECRET_SINCE, opts.maxVersion)) {
    const upgradedFields = new Set<number>();
    for (const r of ranges) {
      if (r.typeKey !== VIEW_PASSWORD_KEY) continue;
      const fieldRange = scopeRangeAt(ranges, r.keyIndex);
      if (fieldRange === undefined || !fieldRange.typeKey.startsWith(`${TYPE_FIELD}.`)) continue;
      if (upgradedFields.has(fieldRange.bodyStart)) continue;
      if (ownKeys(source, ranges, fieldRange, FIELD_ATTR_SECRET).length > 0) continue;
      const childrenKey = ownKeys(source, ranges, fieldRange, RESERVED_KEY_CHILDREN)[0];
      if (childrenKey === undefined) continue;
      upgradedFields.add(fieldRange.bodyStart);
      const notice = secretNotice(
        ownName(source, ranges, fieldRange),
        enclosingObject(source, ranges, fieldRange),
        opts.valueObjectParts,
      );
      if (notice !== undefined) {
        notices.push({ ...notice, line: lineAt(source, r.keyIndex) });
        continue;
      }
      let lineStart = childrenKey.keyStart;
      while (lineStart > 0 && (source[lineStart - 1] === " " || source[lineStart - 1] === "\t")) {
        lineStart--;
      }
      const onOwnLine = lineStart === 0 || source[lineStart - 1] === "\n";
      const insertText = onOwnLine
        ? `"@${FIELD_ATTR_SECRET}": true,\n${original.slice(lineStart, childrenKey.keyStart)}`
        : `"@${FIELD_ATTR_SECRET}": true, `;
      edits.push({ start: childrenKey.keyStart, end: childrenKey.keyStart, text: insertText });
      changes.push({
        attr: FIELD_ATTR_SECRET,
        from: VIEW_PASSWORD_KEY,
        to: `@${FIELD_ATTR_SECRET}: true`,
        line: lineAt(source, r.keyIndex),
      });
    }
  }

  for (const entry of RETIRED_VOCABULARY.filter((e) => e.attr !== undefined && inWindow(e))) {
    const attr = entry.attr as string;
    const re = keyPattern(attr);
    let m: RegExpExecArray | null;

    while ((m = re.exec(source)) !== null) {
      const keyStart = m.index;
      const keyEnd = keyStart + (m[1]?.length ?? 0);
      const afterKey = m.index + m[0].length;

      // Scope is decided HERE, per occurrence, from the enclosing node.
      const scopeRange = scopeRangeAt(ranges, keyStart);
      const scope = scopeRange?.typeKey;
      if (scope === undefined || scopeRange === undefined || !scopeMatches(entry, scope)) continue;

      const line = lineAt(source, keyStart);
      const span = valueSpan(source, afterKey);

      // A VALUE-scoped retirement only fires on the retired values. `@dbColumnType: jsonb`
      // is live vocabulary on the same attribute; touching it would silently change the
      // column type.
      if (entry.attrValues !== undefined) {
        if (!entry.attrValues.some((v) => rawEquals(span?.raw ?? "", v))) continue;
      }

      const refuse = (): void => {
        refusals.push({
          ...note(entry),
          subject: `@${attr}`,
          ...(span?.raw !== undefined ? { value: span.raw } : {}),
          line,
        });
      };

      const drop = (): void => {
        if (span === undefined) return;
        const { start, end } = dropSpan(source, keyStart, span.end);
        edits.push({ start, end, text: "" });
        changes.push({ attr, from: attr, to: "(removed)", line });
      };

      const rw = entry.rewrite;
      if (rw === undefined) refuse();
      else if (rw.kind === "renameAttr") {
        // A rename onto a key the node ALREADY declares would emit a duplicate — two
        // `"@counterexample"` members in one object, where JSON parsers silently take
        // the last and the author's surviving text is the one that loses. Refuse
        // instead: which of the two sentences is the real one is exactly the judgement
        // `meta upgrade` does not make.
        const target = ownKeys(source, ranges, scopeRange, rw.to)
          .filter((k) => k.keyStart !== keyStart);
        if (target.length > 0) refuse();
        else {
          edits.push({ start: keyStart, end: keyEnd, text: `"@${rw.to}"` });
          changes.push({ attr, from: attr, to: rw.to, line });
        }
      } else if (rw.kind === "dropAttr") drop();
      else if (span === undefined) continue;
      else if (rawEquals(span.raw, rw.fromValue)) {
        const valText = JSON.stringify(rw.toValue);
        edits.push({ start: keyStart, end: keyEnd, text: `"@${rw.toAttr}"` });
        edits.push({ start: span.start, end: span.end, text: valText });
        changes.push({ attr, from: `${attr}: ${span.raw}`, to: `${rw.toAttr}: ${valText}`, line });
      }
      // Every other value of a retired attribute still has to go somewhere — the entry says
      // which, and the type makes saying it mandatory.
      else if (rw.otherwise === "drop") drop();
      else refuse();
    }
  }

  // A database expression written as @default, before @dbDefault existed.
  if (defaultExpressionInWindow(opts)) {
    for (const range of ranges) {
      if (!hasDefaultExpressionScope(range.typeKey)) continue;
      if (ownKeys(source, ranges, range, FIELD_ATTR_DB_DEFAULT).length > 0) continue;
      for (const site of ownKeys(source, ranges, range, FIELD_ATTR_DEFAULT)) {
        const span = valueSpan(source, site.afterKey);
        const value = span === undefined ? undefined : jsonString(span.raw);
        const expression = databaseDefaultSpelling(value);
        if (value === undefined || span === undefined || expression === undefined) continue;
        const ownerRange = scopeRangeAt(ranges, range.keyIndex);
        const owner = ownerRange !== undefined && ownerRange.typeKey.startsWith(`${TYPE_OBJECT}.`)
          ? { range: ownerRange, name: ownName(source, ranges, ownerRange) }
          : undefined;
        const name = ownName(source, ranges, range);
        const pkg = effectivePackage(source, ranges, owner === undefined ? range : owner.range);
        const field = qualifiedDeclarationName(owner === undefined ? name : `${owner.name}.${name}`, pkg);
        const clash = opts.databaseDefaultClashes?.get(field);
        if (clash !== undefined) {
          refusals.push({ ...databaseDefaultRefusal(field, value, clash), line: lineAt(source, site.keyStart) });
          continue;
        }
        const keyEnd = source.indexOf('"', site.keyStart + 1) + 1;
        edits.push({ start: site.keyStart, end: keyEnd, text: `"@${FIELD_ATTR_DB_DEFAULT}"` });
        if (expression !== value) edits.push({ start: span.start, end: span.end, text: JSON.stringify(expression) });
        changes.push({
          attr: FIELD_ATTR_DEFAULT,
          from: `${FIELD_ATTR_DEFAULT}: ${value}`,
          to: `${FIELD_ATTR_DB_DEFAULT}: ${expression}`,
          line: lineAt(source, site.keyStart),
        });
      }
    }
  }

  edits.sort((a, b) => b.start - a.start);
  let text = original;
  for (const e of edits) text = text.slice(0, e.start) + e.text + text.slice(e.end);

  return { text, changes, refusals, notices };
}

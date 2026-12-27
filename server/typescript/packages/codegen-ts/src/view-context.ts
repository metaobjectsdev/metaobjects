// Selecting a field's view by the SURFACE that renders it (#356), plus helpers for
// application-owned `view.<name>` subtypes and their `draw` coverage across the three
// surfaces `form`, `grid`, and `record`.
//
// View selection rules:
//
//   1. A field declaring ZERO or ONE view keeps its exact existing behaviour: that view
//      applies to every surface, whatever it is named (or unnamed).
//
//   2. A field declaring SEVERAL views selects the one named for `context` ("form",
//      "grid", "record", or a custom generator's surface name) independent of declaration
//      order (#356).
//
//   3. When a field declares SEVERAL views and none is named for `context`:
//      - On an object that declares view groups (`group.views`, screens design §3.1/§3.2)
//        and where EVERY view carries an explicit name (such as `plain` and `link` on
//        `Tracked.id`), the first declared view is the field's default view.
//      - Otherwise (no view groups on the object, or any unnamed view), the declaration
//        is ambiguous and throws `CodegenError` (#356).

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import {
  FIELD_ATTR_OBJECT_REF,
  FIELD_SUBTYPE_OBJECT,
  GROUP_NAME_CREATE,
  GROUP_NAME_UPDATE,
  OBJECT_SUBTYPE_PROJECTION,
  VIEW_SUBTYPES,
  stripPackage,
  type MetaField,
  type MetaObject,
  type MetaRoot,
  type MetaView,
} from "@metaobjectsdev/metadata";
import { CodegenError } from "./errors.js";
import { flatSurfaceFields } from "./flattened.js";
import type { GenContext } from "./generator.js";
import { isProjection } from "./projection/projection-detector.js";

/** The form surface (generated `<Entity>.form.tsx` and `<Entity>` field descriptors). */
export const VIEW_CONTEXT_FORM = "form";
/** The grid surface (generated `<Entity>.columns.tsx` and Angular grids). */
export const VIEW_CONTEXT_GRID = "grid";
/** The record surface (generated `<Entity>.record.tsx`). */
export const VIEW_CONTEXT_RECORD = "record";

export type ScreenSurface = typeof VIEW_CONTEXT_FORM | typeof VIEW_CONTEXT_GRID | typeof VIEW_CONTEXT_RECORD;

const BUILTIN_VIEW_SUBTYPES: ReadonlySet<string> = new Set<string>(VIEW_SUBTYPES);

/** Max recursion depth when walking nested value objects for app-owned views. */
const MAX_VO_WALK_DEPTH = 5;

/**
 * Resolve a `field.object`'s `@objectRef` to the referenced value object in `root`.
 * Matches by unqualified name (same rule used by forms and `agent/ui.md`).
 */
export function valueObjectFor(field: MetaField, root: MetaRoot): MetaObject | undefined {
  if (field.subType !== FIELD_SUBTYPE_OBJECT) return undefined;
  // ADR-0039: resolving — @objectRef may be inherited via extends.
  const ref = field.attr(FIELD_ATTR_OBJECT_REF);
  if (typeof ref !== "string" || ref.length === 0) return undefined;
  const base = stripPackage(ref);
  return root.objects().find((o) => o.name === base);
}

/** True when `subType` is an application-owned `view.<name>` (not a core built-in subtype). */
export function isAppOwnedView(subType: string): boolean {
  return subType.length > 0 && !BUILTIN_VIEW_SUBTYPES.has(subType);
}

function collectObjectAppOwnedViews(
  entity: MetaObject,
  loadedRoot: MetaRoot | undefined,
  names: Set<string>,
  visited: Set<string>,
  depth: number,
): void {
  const fields = depth === 0 ? flatSurfaceFields(entity) : entity.fields();
  for (const field of fields) {
    for (const view of field.views()) {
      if (isAppOwnedView(view.subType)) names.add(view.subType);
    }
    if (loadedRoot === undefined || depth >= MAX_VO_WALK_DEPTH) continue;
    const vo = valueObjectFor(field, loadedRoot);
    if (vo === undefined) continue;
    const key = vo.fqn();
    if (visited.has(key)) continue;
    const nextVisited = new Set(visited);
    nextVisited.add(key);
    collectObjectAppOwnedViews(vo, loadedRoot, names, nextVisited, depth + 1);
  }
}

/**
 * Sorted, deduplicated app-owned `view.<name>` subtypes declared on any field of `entity`
 * (and, when `loadedRoot` is given, on members inside referenced value objects).
 */
export function entityAppOwnedViews(entity: MetaObject, loadedRoot?: MetaRoot): string[] {
  const names = new Set<string>();
  collectObjectAppOwnedViews(entity, loadedRoot, names, new Set<string>([entity.fqn()]), 0);
  return [...names].sort();
}

/** Sorted, deduplicated app-owned `view.<name>` subtypes declared on any field across `entities`. */
export function modelAppOwnedViews(entities: readonly MetaObject[], loadedRoot?: MetaRoot): string[] {
  const names = new Set<string>();
  for (const entity of entities) {
    for (const name of entityAppOwnedViews(entity, loadedRoot)) names.add(name);
  }
  return [...names].sort();
}

/** Render `view.dropdown name="form"` / `view.text (no name)` for a diagnostic. */
function describe(view: MetaView): string {
  return view.name.length > 0
    ? `view.${view.subType} name="${view.name}"`
    : `view.${view.subType} (no name)`;
}

/** `Entity.field`, or just the field name when the field has no parent object. */
function fieldPath(field: MetaField): string {
  const owner = field.parent?.name;
  return owner !== undefined && owner.length > 0 ? `${owner}.${field.name}` : field.name;
}

function ownerHasGroups(field: MetaField, owner: MetaObject | undefined): boolean {
  if (owner !== undefined && owner.groups().length > 0) return true;
  const parent = field.parent;
  return (
    parent !== undefined &&
    "groups" in parent &&
    typeof (parent as MetaObject).groups === "function" &&
    (parent as MetaObject).groups().length > 0
  );
}

/**
 * True when `field` declares several explicitly named views, none is named for `context`,
 * and neither `owner` nor `field`'s declaring object carries `group.views`.
 *
 * `viewForContext` throws `CodegenError` for this shape because a screen must choose one
 * view; documentation pages such as `agent/ui.md` use this predicate to list every named
 * view instead of swallowing unrelated `CodegenError`s.
 */
export function hasAmbiguousNamedViewsForContext(
  field: MetaField,
  context: string,
  owner?: MetaObject,
): boolean {
  const declared = field.views();
  if (declared.length <= 1) return false;
  if (declared.some((v) => v.name === context)) return false;
  if (ownerHasGroups(field, owner)) return false;
  return declared.every((v) => v.name.length > 0);
}

/**
 * The view a field declares for `context`, or `undefined` when it declares none
 * at all (the caller's existing "no view" path — an inferred default — applies).
 *
 * Uses the RESOLVING accessor (ADR-0039): a view inherited through `extends` is
 * as much the field's view as one declared on it.
 *
 * `owner` is the object being generated. A field inherited through `extends` has the
 * declaring base as its parent, so pass `owner` for the subclass's groups to count.
 *
 * @throws CodegenError when the field declares several views and none is named for
 *   `context` (except on an object declaring `group.views` where every view is named
 *   by role, such as `plain` and `link`).
 */
export function viewForContext(
  field: MetaField,
  context: string,
  owner?: MetaObject,
): MetaView | undefined {
  const declared = field.views();
  // One view (or none) is unambiguous: it applies to every surface.
  if (declared.length <= 1) return declared[0];

  const match = declared.find((v) => v.name === context);
  if (match !== undefined) return match;

  // Screens design §3.1/§3.2: on an object that declares view groups (`group.views`),
  // views are named by role (such as `plain` and `link` on `Tracked.id`) rather than
  // surface, and the first declared view is the field's default view. Without view
  // groups (#356), no surface match remains a hard error so typos never pass silently.
  if (ownerHasGroups(field, owner) && declared.every((v) => v.name.length > 0)) return declared[0];

  throw new CodegenError(
    `Field "${fieldPath(field)}" declares ${declared.length} views ` +
      `(${declared.map(describe).join(", ")}) and none is named "${context}", so codegen ` +
      `cannot tell which one renders the ${context}. Name one of them "${context}" — a ` +
      `view's \`name\` selects the surface it renders ("${VIEW_CONTEXT_FORM}", ` +
      `"${VIEW_CONTEXT_GRID}" or "${VIEW_CONTEXT_RECORD}"). A field declaring a SINGLE view ` +
      `needs no name: that view applies to every surface.`,
  );
}

// ---------------------------------------------------------------------------
// Static inspection of a local `screens` file's `draw: { ... }` literal so
// generators can warn ONCE per app-owned view whose surface has no drawing.
// ---------------------------------------------------------------------------

type DrawCoverage =
  | { readonly kind: "literal"; readonly surfacesByKey: ReadonlyMap<string, ReadonlySet<ScreenSurface>> }
  | { readonly kind: "dynamic" }
  | { readonly kind: "missing" };

const ALL_SURFACES: ReadonlySet<ScreenSurface> = new Set([
  VIEW_CONTEXT_FORM,
  VIEW_CONTEXT_GRID,
  VIEW_CONTEXT_RECORD,
]);

function isRegularFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function resolveScreensFile(
  ctx: Pick<GenContext, "config" | "projectRoot" | "inputRoot" | "renderContext">,
  spec: string,
): string | undefined {
  if (!spec.startsWith("./") && !spec.startsWith("../")) return undefined;
  const rawOutDir = ctx.renderContext?.selfTarget.outDir ?? ctx.config.outDir;
  const root = ctx.inputRoot ?? ctx.projectRoot;
  const absOutDir = root !== undefined ? resolve(root, rawOutDir) : resolve(rawOutDir);
  const base = resolve(absOutDir, spec);
  let candidates: string[];
  if (/\.[mc]?tsx?$/.test(base)) {
    candidates = [base];
  } else if (/\.jsx?$/.test(base)) {
    const stem = base.replace(/\.jsx?$/, "");
    candidates = [base, `${stem}.tsx`, `${stem}.ts`, `${stem}.jsx`, `${stem}.js`];
  } else if (/\.mjs$/.test(base)) {
    const stem = base.replace(/\.mjs$/, "");
    candidates = [base, `${stem}.mts`, `${stem}.tsx`, `${stem}.ts`];
  } else if (/\.cjs$/.test(base)) {
    const stem = base.replace(/\.cjs$/, "");
    candidates = [base, `${stem}.cts`, `${stem}.tsx`, `${stem}.ts`];
  } else {
    candidates = [
      `${base}.tsx`,
      `${base}.ts`,
      `${base}.jsx`,
      `${base}.js`,
      `${base}/index.tsx`,
      `${base}/index.ts`,
      `${base}/index.jsx`,
      `${base}/index.js`,
      base,
    ];
  }
  return candidates.find(isRegularFile);
}

interface Token {
  readonly kind: "ident" | "string" | "punct";
  readonly value: string;
}

/** Lightweight JS/TS tokenizer that skips comments and string bodies cleanly. */
function tokenizeSource(src: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  const n = src.length;
  while (i < n) {
    const code = src.charCodeAt(i);
    if (code === 32 || code === 9 || code === 13 || code === 10) {
      i += 1;
      continue;
    }
    const ch = src[i]!;
    if (ch === "/" && src[i + 1] === "/") {
      i += 2;
      while (i < n && src.charCodeAt(i) !== 10) i += 1;
      continue;
    }
    if (ch === "/" && src[i + 1] === "*") {
      i += 2;
      while (i < n && !(src[i] === "*" && src[i + 1] === "/")) i += 1;
      i += 2;
      continue;
    }
    if (ch === "\"" || ch === "'" || ch === "`") {
      let val = "";
      let end = i + 1;
      while (end < n && src[end] !== ch && (ch === "`" || src.charCodeAt(end) !== 10)) {
        if (src[end] === "\\" && end + 1 < n) end += 1;
        val += src[end]!;
        end += 1;
      }
      if (src[end] === ch) {
        out.push({ kind: "string", value: val });
        i = end + 1;
        continue;
      }
    }
    if (/[A-Za-z_$]/.test(ch)) {
      let end = i + 1;
      while (end < n && /[A-Za-z0-9_$]/.test(src[end]!)) end += 1;
      out.push({ kind: "ident", value: src.slice(i, end) });
      i = end;
      continue;
    }
    out.push({ kind: "punct", value: ch });
    i += 1;
  }
  return out;
}

/**
 * Verify that braces, parentheses, and brackets balance across `tokens`.
 * A mismatch (for example an apostrophe in JSX text pairing with a later quote on the
 * same line and swallowing a `{`) means the lightweight tokenizer cannot trust its parse.
 */
function hasBalancedDelimiters(tokens: readonly Token[]): boolean {
  let curly = 0;
  let paren = 0;
  let bracket = 0;
  for (const t of tokens) {
    if (t.kind !== "punct") continue;
    if (t.value === "{") curly += 1;
    else if (t.value === "}") { curly -= 1; if (curly < 0) return false; }
    else if (t.value === "(") paren += 1;
    else if (t.value === ")") { paren -= 1; if (paren < 0) return false; }
    else if (t.value === "[") bracket += 1;
    else if (t.value === "]") { bracket -= 1; if (bracket < 0) return false; }
  }
  return curly === 0 && paren === 0 && bracket === 0;
}

/** Find matching closing brace index for `tokens[openIdx]` (`{`), or `-1`. */
function matchingClose(tokens: readonly Token[], openIdx: number, open = "{", close = "}"): number {
  let depth = 0;
  for (let i = openIdx; i < tokens.length; i += 1) {
    const t = tokens[i]!;
    if (t.kind === "punct" && t.value === open) depth += 1;
    else if (t.kind === "punct" && t.value === close) {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/**
 * Parse top-level `key: value` ranges inside `{ ... }` (indices between open and close).
 * `undefined` when a member cannot be read (a spread, a computed key, a method, or an
 * unbalanced expression): the object may then hold any key.
 */
function parseObjectEntries(
  tokens: readonly Token[],
  openIdx: number,
  closeIdx: number,
): Array<{ key: string; valueStart: number; valueEnd: number }> | undefined {
  const entries: Array<{ key: string; valueStart: number; valueEnd: number }> = [];
  let i = openIdx + 1;
  while (i < closeIdx) {
    const t = tokens[i]!;
    if (t.kind === "punct" && t.value === ",") {
      i += 1;
      continue;
    }
    if (t.kind === "punct") return undefined;
    const key = t.value;
    const next = tokens[i + 1];
    if (next !== undefined && next.kind === "punct" && next.value === ":") {
      const valueStart = i + 2;
      const valueEnd = skipToTopLevelComma(tokens, valueStart, closeIdx);
      if (valueEnd === -1) return undefined;
      entries.push({ key, valueStart, valueEnd });
      i = valueEnd + 1;
    } else if (next !== undefined && next.kind === "punct" && (next.value === "," || next.value === "}")) {
      // Shorthand property `{ badge }` — treat as a non-object value (covers all surfaces).
      entries.push({ key, valueStart: i, valueEnd: i + 1 });
      i += 1;
    } else {
      return undefined;
    }
  }
  return entries;
}

function skipToTopLevelComma(tokens: readonly Token[], start: number, limit: number): number {
  let curly = 0;
  let paren = 0;
  let bracket = 0;
  for (let i = start; i < limit; i += 1) {
    const t = tokens[i]!;
    if (t.kind !== "punct") continue;
    if (t.value === "{") curly += 1;
    else if (t.value === "}") { curly -= 1; if (curly < 0) return -1; }
    else if (t.value === "(") paren += 1;
    else if (t.value === ")") { paren -= 1; if (paren < 0) return -1; }
    else if (t.value === "[") bracket += 1;
    else if (t.value === "]") { bracket -= 1; if (bracket < 0) return -1; }
    else if (t.value === "," && curly === 0 && paren === 0 && bracket === 0) return i;
  }
  return curly === 0 && paren === 0 && bracket === 0 ? limit : -1;
}

/** Inspect `draw: { ... }` inside a local `screens.ts` / `screens.tsx` source file. */
export function inspectScreensDrawCoverage(source: string): DrawCoverage {
  const tokens = tokenizeSource(source);
  if (!hasBalancedDelimiters(tokens)) return { kind: "dynamic" };
  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i]!;
    if (t.kind !== "ident" || t.value !== "defineScreens") continue;
    // Skip optional type arguments `<...>` before `(`.
    let j = i + 1;
    if (tokens[j]?.kind === "punct" && tokens[j]?.value === "<") {
      let angle = 0;
      while (j < tokens.length) {
        if (tokens[j]!.kind === "punct" && tokens[j]!.value === "<") angle += 1;
        else if (
          tokens[j]!.kind === "punct" && tokens[j]!.value === ">" &&
          !(tokens[j - 1]!.kind === "punct" && tokens[j - 1]!.value === "=")
        ) {
          angle -= 1;
          if (angle === 0) {
            j += 1;
            break;
          }
        }
        j += 1;
      }
    }
    if (tokens[j]?.kind !== "punct" || tokens[j]?.value !== "(") continue;
    const argStart = j + 1;
    if (tokens[argStart]?.kind !== "punct" || tokens[argStart]?.value !== "{") {
      return { kind: "dynamic" };
    }
    const configClose = matchingClose(tokens, argStart);
    if (configClose === -1) return { kind: "dynamic" };
    const afterConfig = tokens[configClose + 1];
    if (afterConfig === undefined || afterConfig.kind !== "punct" || (afterConfig.value !== ")" && afterConfig.value !== ",")) {
      return { kind: "dynamic" };
    }
    const configEntries = parseObjectEntries(tokens, argStart, configClose);
    if (configEntries === undefined) return { kind: "dynamic" };
    const drawEntry = configEntries.find((e) => e.key === "draw");
    if (drawEntry === undefined) return { kind: "missing" };
    const firstVal = tokens[drawEntry.valueStart];
    if (firstVal?.kind !== "punct" || firstVal.value !== "{") {
      return { kind: "dynamic" };
    }
    const drawClose = matchingClose(tokens, drawEntry.valueStart);
    if (drawClose === -1) return { kind: "dynamic" };
    const map = new Map<string, ReadonlySet<ScreenSurface>>();
    const isUndefinedVal = (start: number, end: number): boolean =>
      end === start + 1 && tokens[start]?.kind === "ident" && tokens[start]?.value === "undefined";
    const drawEntries = parseObjectEntries(tokens, drawEntry.valueStart, drawClose);
    if (drawEntries === undefined) return { kind: "dynamic" };
    for (const entry of drawEntries) {
      if (isUndefinedVal(entry.valueStart, entry.valueEnd)) continue;
      const valTok = tokens[entry.valueStart];
      if (valTok?.kind === "punct" && valTok.value === "{") {
        const innerClose = matchingClose(tokens, entry.valueStart);
        const inners = innerClose === -1 ? undefined : parseObjectEntries(tokens, entry.valueStart, innerClose);
        if (inners === undefined) {
          map.set(entry.key, ALL_SURFACES);
          continue;
        }
        const surfaces = new Set<ScreenSurface>();
        for (const inner of inners) {
          if (isUndefinedVal(inner.valueStart, inner.valueEnd)) continue;
          if (inner.key === "grid" || inner.key === "cell") surfaces.add(VIEW_CONTEXT_GRID);
          else if (inner.key === "form") surfaces.add(VIEW_CONTEXT_FORM);
          else if (inner.key === "record") surfaces.add(VIEW_CONTEXT_RECORD);
        }
        map.set(entry.key, surfaces);
      } else {
        map.set(entry.key, ALL_SURFACES);
      }
    }
    return { kind: "literal", surfacesByKey: map };
  }
  return { kind: "missing" };
}

/** One place's binding parsed from `defineScreens({ pages: { ... } })`. */
export interface ScreensPageBinding {
  /** Component identifier or expression bound to the place (e.g. `"TodayPage"`), if any. */
  readonly component?: string;
  /** Custom route address override (e.g. `"/clients"`), if any. */
  readonly path?: string;
  /** Project-relative file where the binding was declared, if scanned from disk. */
  readonly file?: string;
}

/** Result of inspecting `defineScreens({ pages })` across one file or a whole project. */
export interface ScreensPagesInspection {
  /** `"literal"` when `pages` entries were read statically, `"dynamic"` when an unparseable expression was seen, `"missing"` when no `defineScreens({ pages })` was found. */
  readonly kind: "literal" | "dynamic" | "missing";
  readonly bindings: ReadonlyMap<string, ScreensPageBinding>;
}

const SCREENS_SCAN_IGNORE_DIRS = new Set([
  "node_modules", ".git", "dist", "build", ".next", ".turbo", ".output",
  "coverage", ".metaobjects", ".wrangler",
]);
const SCREENS_SCAN_EXT = /\.(?:ts|tsx|js|jsx|mjs)$/;
const SCREENS_SCAN_SKIP_FILE = /(?:\.d\.ts$|\.test\.|\.spec\.)/;

function extractComponentName(tokens: readonly Token[], start: number, end: number): string | undefined {
  if (start >= end) return undefined;
  const first = tokens[start]!;
  if (first.kind === "ident" && first.value === "undefined") return undefined;
  if (first.kind === "ident" && first.value === "null") return undefined;
  // Plain identifier or dotted member expression (`TodayPage`, `Pages.TodayPage`)
  if (first.kind === "ident") {
    let out = first.value;
    let i = start + 1;
    while (
      i + 1 < end &&
      tokens[i]?.kind === "punct" &&
      tokens[i]?.value === "." &&
      tokens[i + 1]?.kind === "ident"
    ) {
      out += `.${tokens[i + 1]!.value}`;
      i += 2;
    }
    if (i === end) return out;
  }
  return "(inline component)";
}

/**
 * Inspect `pages: { ... }` inside every `defineScreens({ ... })` call in `source`.
 * Reuses the same lightweight tokenizer and object-entry parser as `inspectScreensDrawCoverage`.
 */
export function inspectScreensPagesBindings(source: string, file?: string): ScreensPagesInspection {
  if (!source.includes("defineScreens")) return { kind: "missing", bindings: new Map() };
  const tokens = tokenizeSource(source);
  if (!hasBalancedDelimiters(tokens)) return { kind: "dynamic", bindings: new Map() };
  const bindings = new Map<string, ScreensPageBinding>();
  let sawLiteral = false;
  let sawDynamic = false;

  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i]!;
    if (t.kind !== "ident" || t.value !== "defineScreens") continue;
    let j = i + 1;
    if (tokens[j]?.kind === "punct" && tokens[j]?.value === "<") {
      let angle = 0;
      while (j < tokens.length) {
        if (tokens[j]!.kind === "punct" && tokens[j]!.value === "<") angle += 1;
        else if (
          tokens[j]!.kind === "punct" &&
          tokens[j]!.value === ">" &&
          !(tokens[j - 1]!.kind === "punct" && tokens[j - 1]!.value === "=")
        ) {
          angle -= 1;
          if (angle === 0) {
            j += 1;
            break;
          }
        }
        j += 1;
      }
    }
    if (tokens[j]?.kind !== "punct" || tokens[j]?.value !== "(") continue;
    const argStart = j + 1;
    if (tokens[argStart]?.kind !== "punct" || tokens[argStart]?.value !== "{") {
      sawDynamic = true;
      continue;
    }
    const configClose = matchingClose(tokens, argStart);
    if (configClose === -1) {
      sawDynamic = true;
      continue;
    }
    const configEntries = parseObjectEntries(tokens, argStart, configClose);
    if (configEntries === undefined) {
      sawDynamic = true;
      continue;
    }
    const pagesEntry = configEntries.find((e) => e.key === "pages");
    if (pagesEntry === undefined) continue;
    const firstVal = tokens[pagesEntry.valueStart];
    if (firstVal?.kind !== "punct" || firstVal.value !== "{") {
      sawDynamic = true;
      continue;
    }
    const pagesClose = matchingClose(tokens, pagesEntry.valueStart);
    if (pagesClose === -1) {
      sawDynamic = true;
      continue;
    }
    const pageEntries = parseObjectEntries(tokens, pagesEntry.valueStart, pagesClose);
    if (pageEntries === undefined) {
      sawDynamic = true;
      continue;
    }
    sawLiteral = true;
    for (const entry of pageEntries) {
      const valTok = tokens[entry.valueStart];
      if (valTok === undefined) continue;
      if (valTok.kind === "punct" && valTok.value === "{") {
        const innerClose = matchingClose(tokens, entry.valueStart);
        const inners = innerClose === -1 ? undefined : parseObjectEntries(tokens, entry.valueStart, innerClose);
        if (inners === undefined) {
          sawDynamic = true;
          continue;
        }
        let component: string | undefined;
        let path: string | undefined;
        for (const inner of inners) {
          if (inner.key === "component") {
            component = extractComponentName(tokens, inner.valueStart, inner.valueEnd);
          } else if (inner.key === "path") {
            const pTok = tokens[inner.valueStart];
            if (pTok?.kind === "string" && inner.valueEnd === inner.valueStart + 1) {
              path = pTok.value;
            }
          }
        }
        const prev = bindings.get(entry.key);
        bindings.set(entry.key, {
          ...(prev ?? {}),
          ...(component !== undefined ? { component } : {}),
          ...(path !== undefined ? { path } : {}),
          ...(file !== undefined ? { file } : {}),
        });
      } else {
        const component = extractComponentName(tokens, entry.valueStart, entry.valueEnd);
        if (component !== undefined) {
          const prev = bindings.get(entry.key);
          bindings.set(entry.key, {
            ...(prev ?? {}),
            component,
            ...(file !== undefined ? { file } : {}),
          });
        }
      }
    }
  }

  if (sawDynamic) return { kind: "dynamic", bindings };
  if (sawLiteral) return { kind: "literal", bindings };
  return { kind: "missing", bindings };
}

/**
 * Scan authored TypeScript/JavaScript files under `projectRoot` for `defineScreens({ pages })`
 * component bindings and custom path overrides. Deterministic file order; skips generated files,
 * build directories, and test files.
 */
export function scanProjectScreensBindings(projectRoot: string): ScreensPagesInspection {
  const bindings = new Map<string, ScreensPageBinding>();
  let sawLiteral = false;
  let sawDynamic = false;

  const walk = (dir: string): void => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of entries) {
      if (SCREENS_SCAN_IGNORE_DIRS.has(e.name)) continue;
      const abs = join(dir, e.name);
      if (e.isDirectory()) {
        walk(abs);
        continue;
      }
      if (!SCREENS_SCAN_EXT.test(e.name) || SCREENS_SCAN_SKIP_FILE.test(e.name)) continue;
      let src: string;
      try {
        src = readFileSync(abs, "utf8");
      } catch {
        continue;
      }
      if (!src.includes("defineScreens")) continue;
      if (src.startsWith("// Generated by ")) continue;
      const rel = relative(projectRoot, abs).split("\\").join("/");
      const res = inspectScreensPagesBindings(src, rel);
      if (res.kind === "dynamic") sawDynamic = true;
      if (res.kind === "literal") sawLiteral = true;
      for (const [k, v] of res.bindings) {
        if (!bindings.has(k)) bindings.set(k, v);
      }
    }
  };

  walk(projectRoot);
  if (sawDynamic) return { kind: "dynamic", bindings };
  if (sawLiteral) return { kind: "literal", bindings };
  return { kind: "missing", bindings };
}

/**
 * Warn once per app-owned `view.<name>` that has no known drawing on `surface`.
 *
 * - Deduplicated across the whole generator run (`views` is a set of view subtypes used on
 *   `surface`), so a view referenced on ten fields emits one diagnostic naming it.
 * - When `screensOpt` points at a readable local `screens.ts` / `screens.tsx` file on disk,
 *   reads its `defineScreens({ draw: { ... } })` literal so a view that already has a drawing
 *   for `surface` stays silent, while a view missing from `draw` (or missing that surface key)
 *   gets its single warning.
 * - When `screensOpt` is `true` or an unreadable specifier (such as a path alias `"@/screens"`),
 *   coverage is treated as dynamic so the generator does not emit false missing-drawing warnings;
 *   when `screensOpt` is unset (`undefined` or `false`), every app-owned view warns once.
 */
export function warnMissingAppOwnedViewDrawings(
  ctx: Pick<GenContext, "warn" | "config" | "projectRoot" | "inputRoot" | "renderContext">,
  views: Iterable<string>,
  surface: ScreenSurface,
  screensOpt?: string | boolean | undefined,
  fallbackNote?: (viewName: string) => string,
): void {
  const unique = [...new Set(views)].filter(isAppOwnedView).sort();
  if (unique.length === 0) return;

  let coverage: DrawCoverage = { kind: "missing" };
  if (screensOpt === true) {
    coverage = { kind: "dynamic" };
  } else if (typeof screensOpt === "string") {
    const file = resolveScreensFile(ctx, screensOpt);
    coverage = file !== undefined
      ? inspectScreensDrawCoverage(readFileSync(file, "utf8"))
      : { kind: "dynamic" };
  }
  if (coverage.kind === "dynamic") return;

  for (const name of unique) {
    if (coverage.kind === "literal" && coverage.surfacesByKey.get(name)?.has(surface)) {
      continue;
    }
    const fallback = fallbackNote?.(name) ?? "falling back to the value as text";
    ctx.warn(
      `${surface}: app-owned view "view.${name}" has no drawing for the ${surface} surface — ` +
        `${fallback}. Add \`${name}\` to \`defineScreens({ draw })\` to draw it.`,
    );
  }
}

/**
 * Refuse a `create` or `update` group on a projection (screens design §3.5, §5.2).
 *
 * A projection is read-only and has no create or update form. The loader permits the
 * group (it is valid metadata), and the screens generators refuse it by name with the
 * way out.
 */
export function assertNoProjectionWriteGroup(entity: MetaObject): void {
  if (entity.subType !== OBJECT_SUBTYPE_PROJECTION && !isProjection(entity)) return;
  for (const name of [GROUP_NAME_CREATE, GROUP_NAME_UPDATE] as const) {
    if (entity.group(name) !== undefined) {
      throw new CodegenError(
        `Projection "${entity.name}" declares a "${name}" group, but a projection is read-only ` +
          `and has no create or update form. Remove the "${name}" group from "${entity.name}", ` +
          `or model it as an extended entity (an object.entity extending a writable base with a ` +
          `read-only view source) if records need to be edited.`,
      );
    }
  }
}

/** Refuse a `create` or `update` group on any projection in `entities`. */
export function assertNoProjectionWriteGroups(entities: readonly MetaObject[]): void {
  for (const entity of entities) assertNoProjectionWriteGroup(entity);
}

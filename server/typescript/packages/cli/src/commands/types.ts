// `meta types [QUERY]` — search the metadata vocabulary (types, subtypes, @attrs)
// without loading it all into context. apropos + `kubectl explain` over the live
// registry, tuned for an agent's token budget: terse names-first default, opt-in
// description search, drill-in `--detail`.
//
// It honors the global `--format`, and its default is TEXT in every case — deliberately
// NOT the TTY-aware default (`resolveFormat`: TOON off a TTY) that gen/verify/migrate take.
// Two reasons, and the second is the binding one: this command's text output is already the
// agent-tuned rendering the whole design is for, and every existing non-interactive caller
// pipes exactly that — a TTY-aware default would silently change what all of them read, with
// no flag passed. So index.ts hands this command the RAW --format flag rather than the
// resolved `fmt`, and absent means text. (`gen` already declares its own `fmt = "text"`
// default, so a command-local default is not a new idea.)
//
// In a structured format the rule is stdout PURITY: exactly one document, nothing else. The
// legend, the "N of M shown" footer and the no-match hint are all TEXT rendering — a `| jq`
// dies on any of them — so the structured branch emits none of them and carries what they
// said as FIELDS instead.
//
// The `--json` flag this once advertised in its own --help, twice, is not coming back: the
// CLI rejects a bare `--json` before a command ever sees its args (index.ts, `formatAlias`),
// on purpose — one global spelling for all three formats.
import { composeRegistry, buildVocabularyCatalog, type MetaDataTypeProvider } from "@metaobjectsdev/metadata";
import { loadProjectProviders } from "../lib/load-metaobjects-config.js";
import { defaultLoadMemoryProviders } from "@metaobjectsdev/sdk";
import { log } from "../lib/log.js";
import { emitStructured, type OutputFormat } from "../lib/format.js";
import { describeError } from "../lib/error-text.js";
import { unknownFlagMessage } from "../lib/strict-args.js";

interface TypesFlags {
  query: string | null;
  desc: boolean; // also match QUERY against descriptions/whenToUse
  kind: Set<"type" | "subtype" | "attr">;
  type: string | null; // scope to one top-level type
  detail: boolean;
  noHeaders: boolean;
  limit: number; // 0 = unlimited
  /** The user typed --limit. A default cap yields to a single-construct query; an asked-for one never does. */
  limitExplicit: boolean;
  help: boolean;
}

const HELP = `meta types [QUERY] — search the metadata vocabulary without loading it all into context.

  meta types relationship                 # subtypes/attrs whose name matches "relationship"
  meta types --all money                   # search names AND descriptions ("find by what it does")
  meta types --type field --kind subtype   # all field subtypes (terse)
  meta types field.enum --detail           # one construct: description + when-to-use + valid @attrs
  meta types --type view --kind subtype    # every registered view control

QUERY is a case-insensitive substring, matched on the name (type.subType / @attr).
Add --desc (or --all) to also match descriptions + when-to-use guidance.

  --desc            also search descriptions + whenToUse (not just names)
  --all             alias for: match name OR description
  --kind <k>        filter by category: type | subtype | attr (comma-list ok)
  --type <name>     scope to one top-level type (e.g. --type field)
  --detail          drill in: full description, when-to-use, and valid @attrs
  --limit <N>       cap results (default 20; 0 = unlimited). The default cap does NOT
                    apply when the query resolves to a single construct: "meta types
                    field.enum" shows all of its attrs, never 20 of them. Passing
                    --limit explicitly caps that too.
  --no-headers      omit headers (parse-friendly)
  --format <toon|json|text>   Output format (global flag). Defaults to TEXT here, even
                    off a TTY — unlike gen/verify/migrate, whose default is TOON off a TTY.

Default output is one terse line per match. Reach for metaobjects metadata
(declare it, regenerate) instead of hand-writing data logic — this finds the
construct.

--format toon / --format json emit ONE machine-readable document and nothing else. It
carries every match with its full record, so --limit, --detail and --no-headers — all
three TEXT display controls — do not change it. The terse line's [base] / [ts; pending
elsewhere] / [<port>-only] markers are the sharedRoot / implementedIn / ports fields there
(the 1.2 field tsOnly is still emitted, derived from implementedIn; it is deprecated and goes
in 1.4), a closed-enum attr carries its allowedValues, and no match is an empty matches list rather than a prose hint.`;

/** The flags `parse` below accepts, for the unknown-flag refusal. */
const TYPES_FLAGS: readonly string[] = ["--all", "--desc", "--detail", "--no-headers", "--limit", "--type", "--kind"];

/**
 * `--limit <N>`: a non-negative integer, 0 meaning unlimited. Anything else is refused
 * (exit 2) rather than read as a number: `Number("abc") || 0` used to turn a typo into
 * `0`, the UNLIMITED sentinel, so `--limit abc` silently printed all 500-odd rows.
 */
function parseTypesLimit(raw: string | undefined): number {
  if (raw === undefined || !/^\d+$/.test(raw)) {
    throw new Error(`invalid --limit '${raw ?? ""}'; expected a non-negative integer (0 = unlimited)`);
  }
  return Number(raw);
}

function parse(args: string[]): TypesFlags {
  const f: TypesFlags = {
    query: null, desc: false, kind: new Set(), type: null,
    detail: false, noHeaders: false, limit: 20, limitExplicit: false, help: false,
  };
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (a === "--help" || a === "-h") f.help = true;
    else if (a === "--desc" || a === "--all") f.desc = true;
    else if (a === "--detail") f.detail = true;
    else if (a === "--no-headers") f.noHeaders = true;
    // `--format` is a GLOBAL flag: index.ts strips it (and its value) from argv before
    // dispatch and passes the result in as `fmt`, so it never reaches here through the
    // CLI. Accepted and ignored anyway, so that the flag this command's --help lists is
    // one the parser accepts — the invariant types-command.test.ts holds it to, and the
    // one the removed `--json` broke.
    else if (a === "--format") i++;
    else if (a.startsWith("--format=")) { /* value is inline; nothing to consume */ }
    else if (a === "--limit") { f.limit = parseTypesLimit(args[++i]); f.limitExplicit = true; }
    else if (a === "--type") f.type = (args[++i] ?? "").toLowerCase() || null;
    else if (a === "--kind") {
      for (const k of (args[++i] ?? "").split(","))
        if (k === "type" || k === "subtype" || k === "attr") f.kind.add(k);
    } else if (a.startsWith("-")) throw new Error(unknownFlagMessage("types", a, TYPES_FLAGS));
    else if (f.query === null) f.query = a;
    else throw new Error(`unexpected argument: ${a}`);
  }
  return f;
}

interface Entry {
  kind: "subtype" | "attr";
  name: string; // "field.string" or "field.string @maxLength"
  owner: string; // the type.subType this belongs to (= name for subtypes)
  type: string; // top-level type
  description: string;
  whenToUse: string | undefined;
  attrNames: string[]; // attr-name hints (for subtype terse lines)
  /** Accepted on EVERY node, so no `--type` scope excludes it (#357). */
  common: boolean;
  /**
   * The ports that implement it so far (`["typescript"]`); absent = every
   * port. An attr carries its owning type's. Every port loads it strictly either way.
   */
  implementedIn?: readonly string[];
  /** A type's shared root (`<type>.base`): its attrs apply to every subtype. */
  sharedRoot: boolean;
  /** An attr entry: the id of the provider that registered it (ADR-0062). */
  provider: string | undefined;
  /** The ports that act on a language-specific type or attr (a type's attrs inherit it); absent = every port. */
  ports?: readonly string[];
  raw: unknown; // the catalog node
}

/** Compact markers appended to a terse line, and the legend that explains them. */
const MARK_BASE = "[base]";
const LEGEND = `  ${MARK_BASE}     the type's shared root — its @attrs apply to every subtype of that type\n` +
  `  [<port>; pending elsewhere]  cross-port vocabulary only <port> implements so far (e.g. [ts; …]); every port loads and type-checks it, the others do not act on it yet\n` +
  `  [<port>-only]  every port loads and type-checks it; only <port> acts on it ([java+kotlin]: only those ports)`;

/** The short label a port name takes in a marker. */
function portLabel(port: string): string {
  return port === "typescript" ? "ts" : port;
}

/** `[ts; pending elsewhere]` for vocabulary only TypeScript implements so far. */
function implementedInMark(implementedIn: readonly string[] | undefined): string {
  if (implementedIn === undefined || implementedIn.length === 0) return "";
  return `[${implementedIn.map(portLabel).join("+")}; pending elsewhere]`;
}

/** The deprecated JSON `tsOnly`: true when TypeScript is the only port that implements it. */
function isTsOnly(implementedIn: readonly string[] | undefined): boolean {
  return implementedIn !== undefined && implementedIn.length === 1 && implementedIn[0] === "typescript";
}

/** The --detail sentence for the same thing. */
function implementedInSentence(implementedIn: readonly string[]): string {
  return `  Implemented in ${implementedIn.join(", ")} so far; pending in the other ports. ` +
    "Every port loads and type-checks it.";
}

/** `[csharp-only]` for an attr only C# acts on; `[csharp+java]` style for several. */
function portsMark(ports: readonly string[] | undefined): string {
  if (ports === undefined || ports.length === 0) return "";
  return ports.length === 1 ? `[${portLabel(ports[0]!)}-only]` : `[${ports.join("+")}]`;
}

function marks(e: Entry): string {
  const m = [e.sharedRoot ? MARK_BASE : "", implementedInMark(e.implementedIn), portsMark(e.ports)].filter(Boolean);
  return m.length > 0 ? `  ${m.join(" ")}` : "";
}

/** A catalog attr, as far as the payload needs to know. */
interface RawAttr {
  name: string;
  valueType: string | null;
  isArray: boolean;
  required: boolean;
  allowedValues?: readonly string[];
  ports?: readonly string[];
  implementedIn?: readonly string[];
  description: string;
  whenToUse?: string;
}

function attrRecord(at: RawAttr, provider?: string): Record<string, unknown> {
  return {
    name: at.name,
    ...(provider !== undefined ? { provider } : {}),
    valueType: at.valueType,
    isArray: at.isArray,
    required: at.required,
    ...(at.allowedValues !== undefined ? { allowedValues: at.allowedValues } : {}),
    ...(at.implementedIn !== undefined ? { implementedIn: at.implementedIn } : {}),
    ...(at.ports !== undefined ? { ports: at.ports } : {}),
    description: at.description,
    ...(at.whenToUse !== undefined ? { whenToUse: at.whenToUse } : {}),
  };
}

function payloadMatch(e: Entry): Record<string, unknown> {
  const out: Record<string, unknown> = {
    kind: e.kind,
    name: e.name,
    // A common attr belongs to no type and no subtype; `common: true` is what says so,
    // and null is the honest answer for both. The text rendering's "(any node)" owner is
    // a label for a human reading a column, not a value to hand a program.
    type: e.common || e.type === "" ? null : e.type,
    owner: e.common ? null : e.owner,
    common: e.common,
    // Deprecated: 1.2 carried `tsOnly`, and 1.3 keeps it, derived from `implementedIn`, so a
    // consumer reading it keeps working (it is also true for a type only TypeScript acts on,
    // `ports: ["typescript"]`). Read `implementedIn` / `ports` instead; `tsOnly` goes in 1.4.
    tsOnly: isTsOnly(e.implementedIn ?? e.ports),
    ...(e.implementedIn !== undefined ? { implementedIn: e.implementedIn } : {}),
    sharedRoot: e.sharedRoot,
    ...(e.ports !== undefined ? { ports: e.ports } : {}),
    description: e.description,
    ...(e.whenToUse !== undefined ? { whenToUse: e.whenToUse } : {}),
  };
  if (e.kind === "subtype") {
    const mt = e.raw as { attrs: RawAttr[]; attrProviders: Record<string, string> };
    out.attrs = mt.attrs.map((at) => attrRecord(at, mt.attrProviders[at.name]));
  } else {
    const at = e.raw as RawAttr;
    out.valueType = at.valueType;
    out.isArray = at.isArray;
    out.required = at.required;
    if (e.provider !== undefined) out.provider = e.provider;
    if (at.allowedValues !== undefined) out.allowedValues = at.allowedValues;
  }
  return out;
}

/**
 * The machine-readable answer: ONE document, every match, the whole record.
 *
 * Not a serialization of the text rendering. `--limit`, `--detail` and `--no-headers` are
 * TEXT display controls — the global --help already promises a structured payload is never
 * truncated — so none of them reaches here and the payload always carries everything.
 *
 * `metamodelVersion` is included because it is the number that says whether this answer
 * applies to a given model at all: the vocabulary is a contract with a version, and a
 * consumer caching this document needs to know which one it captured.
 */
function buildPayload(f: TypesFlags, matches: Entry[], metamodelVersion: string): unknown {
  return {
    metamodelVersion,
    query: f.query,
    filters: {
      type: f.type,
      kind: [...f.kind].sort(),
      searchDescriptions: f.desc,
    },
    total: matches.length,
    matches: matches.map(payloadMatch),
  };
}

export async function typesCommand(args: string[], fmt: OutputFormat = "text"): Promise<number> {
  let f: TypesFlags;
  try {
    f = parse(args);
  } catch (err) {
    const msg = describeError(err);
    log.error(msg);
    // A structured caller gets a structured refusal — exiting 2 with an EMPTY stdout is
    // the same silence a `| jq` cannot tell from "no results". Mirrors verify.ts.
    emitStructured({ error: msg, hint: "run `meta types --help` for the accepted flags" }, fmt);
    return 2;
  }
  if (f.help) {
    // Help is prose by definition — rendering it as a JSON string helps nobody, and a
    // consumer asking for help is a human either way.
    log.info(HELP);
    return 0;
  }

  // #357 — COMPOSE the registry, never `registerCoreTypes` alone. The db, ui-web and
  // documentation providers register attrs onto types the core provider declares, so a
  // partially-composed registry reports a type that exists with most of its attributes
  // missing: `field.string` came back with 6 attrs instead of 16 (no @column, @filterable,
  // @sortable, @dbColumnType), `view.textarea` with none (no @rows), and the eight
  // documentation commonAttrs — @title among them — were absent entirely. This is the same
  // provider set the loader composes, so what this prints is what the loader accepts.
  // `defaultLoadMemoryProviders` — THE composition, not a second spelling of it. This read
  // `[...coreProviders]`, which is what that constant happens to equal today, so the claim
  // above ("the same provider set the loader composes") was true by coincidence and the gate
  // that pins the default composition against the canonical manifest had no jurisdiction
  // here: add or drop a provider in the default set and `meta types` would silently print a
  // vocabulary the loader does not accept, with nothing failing. `forgeTypesProvider` was
  // once in this list, and printing it as registered vocabulary was part of how a TS-only
  // registration read as cross-port: `meta types forge --all` listed 20 attrs no other port
  // has. One composition, one door.
  // Plus the project's own providers when a `metaobjects.config.ts` governs this directory,
  // so project vocabulary (`layout.picker`, extended attrs) is listed. No config: unchanged.
  let projectProviders: readonly MetaDataTypeProvider[] = [];
  try {
    projectProviders = await loadProjectProviders(process.cwd(), process.cwd());
  } catch (err) {
    const msg = `metaobjects.config.ts failed to load: ${describeError(err)}`;
    log.error(msg);
    emitStructured({ error: msg, hint: "fix the config, or run outside the project for the built-in vocabulary" }, fmt);
    return 1;
  }
  const registry = composeRegistry([...defaultLoadMemoryProviders, ...projectProviders], { validate: true });
  const catalog = buildVocabularyCatalog(registry);

  // Flatten the catalog into searchable entries.
  const entries: Entry[] = [];
  for (const mt of catalog.types) {
    const tsName = `${mt.type}.${mt.subType}`;
    entries.push({
      kind: "subtype", name: tsName, owner: tsName, type: mt.type,
      description: mt.description, whenToUse: mt.whenToUse,
      attrNames: mt.attrs.map((a) => `@${a.name}`),
      common: false, sharedRoot: mt.sharedRoot,
      ...(mt.implementedIn !== undefined ? { implementedIn: mt.implementedIn } : {}),
      ...(mt.ports !== undefined ? { ports: mt.ports } : {}), provider: undefined, raw: mt,
    });
    for (const at of mt.attrs) {
      entries.push({
        kind: "attr", name: `${tsName} @${at.name}`, owner: tsName, type: mt.type,
        description: at.description, whenToUse: at.whenToUse, attrNames: [],
        common: false, sharedRoot: false, provider: mt.attrProviders[at.name],
        // An attr's own kind-1 marking, else its owning type's.
        ...((at.implementedIn ?? mt.implementedIn) !== undefined
          ? { implementedIn: at.implementedIn ?? mt.implementedIn } : {}),
        ...((at.ports ?? mt.ports) !== undefined ? { ports: at.ports ?? mt.ports } : {}), raw: at,
      });
    }
  }
  // #357 — the attrs every node accepts. These were absent from the search entirely, so
  // `meta types title` reported nothing for `@title` — the registered attr an author is
  // supposed to find INSTEAD of asking for a new one (that omission is exactly how #353
  // became a request to register `@label`). They belong to no single type, so no `--type`
  // scope excludes them.
  for (const at of catalog.commonAttrs) {
    entries.push({
      kind: "attr", name: `@${at.name}`, owner: "(any node)", type: "",
      description: at.description, whenToUse: at.whenToUse, attrNames: [],
      common: true, sharedRoot: false, provider: catalog.commonAttrProviders[at.name], raw: at,
    });
  }

  const q = (f.query ?? "").toLowerCase();
  const wantKind = (e: Entry) => f.kind.size === 0
    ? true
    : (f.kind.has("attr") && e.kind === "attr") ||
      ((f.kind.has("subtype") || f.kind.has("type")) && e.kind === "subtype");
  const matches = entries.filter((e) => {
    // A common attr is accepted on every type, so `--type field` must not hide it.
    if (f.type && e.type !== f.type && !e.common) return false;
    if (!wantKind(e)) return false;
    if (!q) return true;
    if (e.name.toLowerCase().includes(q)) return true;
    if (f.desc && (e.description.toLowerCase().includes(q) ||
        (e.whenToUse ?? "").toLowerCase().includes(q))) return true;
    return false;
  });
  // Stable sort by (type, name).
  matches.sort((a, b) => a.type.localeCompare(b.type) || a.name.localeCompare(b.name));

  // Structured output branches BEFORE the no-match hint below, deliberately: an empty
  // result must still be a valid document (`"matches": []`), not a sentence on stdout.
  if (fmt !== "text") {
    emitStructured(buildPayload(f, matches, catalog.metamodelVersion), fmt);
    return 0;
  }

  if (matches.length === 0) {
    log.info(q ? `No vocabulary matches "${f.query}". Try --all to search descriptions, or drop --kind/--type filters.`
                : "No matching vocabulary.");
    return 0;
  }

  const total = matches.length;
  // A query that has already resolved to ONE construct is not a browse — it is the
  // drill-in this command exists for, and its rows are bounded by that construct's own
  // attr list. The default cap is a BROWSE control, so it yields here: applied to
  // `field.enum` it dropped @values and @xmlText (22 attrs, cap 20) and then advised
  // narrowing a query with nothing left to narrow. An explicit --limit is an instruction
  // and is still obeyed.
  const oneConstruct = new Set(matches.map((e) => e.owner)).size === 1;
  const capped = f.limit > 0 && (!oneConstruct || f.limitExplicit);
  const shown = capped ? matches.slice(0, f.limit) : matches;

  if (f.detail) {
    // A subtype's block lists its @attrs with their full descriptions, so an attr row
    // whose owner subtype is also shown would print the same text a second time.
    const shownSubtypes = new Set(shown.filter((e) => e.kind === "subtype").map((e) => e.owner));
    for (const e of shown) {
      if (e.kind === "attr" && shownSubtypes.has(e.owner)) continue;
      log.info(`\n${e.name}  (${e.kind})`);
      if (e.description) log.info(`  ${e.description}`);
      if (e.sharedRoot)
        log.info(`  shared root: @attrs registered here apply to every ${e.type}.* subtype.`);
      if (e.implementedIn !== undefined && e.implementedIn.length > 0)
        log.info(implementedInSentence(e.implementedIn));
      if (e.whenToUse) log.info(`  → reach for it when: ${e.whenToUse}`);
      if (e.kind === "subtype") {
        const mt = e.raw as {
          attrs: { name: string; valueType: string | null; required: boolean; description: string }[];
          attrProviders: Record<string, string>;
        };
        if (mt.attrs.length) {
          log.info("  @attrs:");
          for (const at of mt.attrs) {
            const by = mt.attrProviders[at.name];
            log.info(`    @${at.name}  ${at.valueType ?? "any"}${at.required ? "  REQUIRED" : ""}${by !== undefined ? `  [${by}]` : ""}  ${at.description}`);
          }
        }
      } else if (e.provider !== undefined) {
        log.info(`  registered by provider: ${e.provider}`);
      }
    }
  } else {
    // Terse: one line per match. Subtypes get attr-name hints; attrs get a short desc.
    for (const e of shown) {
      if (e.kind === "subtype") {
        const hint = e.attrNames.length ? `  (${e.attrNames.slice(0, 6).join(", ")}${e.attrNames.length > 6 ? ", …" : ""})` : "";
        log.info(`${e.name.padEnd(28)} ${oneLine(e.description)}${hint}${marks(e)}`);
      } else {
        log.info(`${e.name.padEnd(28)} ${oneLine(e.description)}${marks(e)}`);
      }
    }
  }
  if (!f.noHeaders && !f.detail && shown.some((e) => marks(e) !== "")) log.info(`\n${LEGEND}`);
  if (!f.noHeaders && shown.length < total)
    log.info(
      `\n${shown.length} of ${total} shown — ` +
        // Telling someone to narrow a query that already names one construct is advice
        // they cannot act on; there, raising the cap is the only move.
        (oneConstruct ? "raise --limit." : "narrow with QUERY/--type/--kind or raise --limit."),
    );
  else if (!f.noHeaders)
    log.info(`\n${total} match${total === 1 ? "" : "es"}.`);
  return 0;
}

function oneLine(s: string): string {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > 90 ? t.slice(0, 88) + "…" : t;
}

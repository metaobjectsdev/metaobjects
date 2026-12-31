// TypeScript answering code for `metaobjects::timers`: constant-time `timers.read` key guard
// (secret read by env var name only), five validated filters, non-resetting queries, and compact
// text (default) / JSON formatting. Zero `node:` imports and zero external dependencies.

import { defaultTimers, type TimerSnapshotRow } from "./timers.js";
import { matchesFormat, utcIsoInstant } from "./drizzle-fastify/filter-value-format.js";

export const TIMERS_ROUTE_PATH = "/timers";
export const TIMERS_READ_PERMISSION = "timers.read";
export const TIMERS_TEXT_CONTENT_TYPE = "text/plain; charset=utf-8";
export const TIMERS_JSON_CONTENT_TYPE = "application/json; charset=utf-8";
export const TIMERS_ENVELOPE_CONTENT_TYPE = "application/vnd.metaobjects.timers+json; charset=utf-8";
export const DEFAULT_TIMERS_TOP = 50;

const TIMERS_ENVELOPE_MEDIA_TYPE = "application/vnd.metaobjects.timers+json";

const MAX_INT32 = 2_147_483_647;
const ENCODER = new TextEncoder();
const NUMBER_RE = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;
const UINT_RE = /^\d+$/;
const POS_INT_RE = /^[1-9]\d*$/;
const CLOCK_TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/;
const BEARER_RE = /^Bearer[ \t]+(.+)$/i;
const KNOWN_FIELDS: ReadonlySet<string> = new Set(["includeZero", "slowerThanMs", "minCalls", "changedSince", "top"]);

export interface TimerQuestion {
  readonly includeZero?: boolean | undefined;
  readonly slowerThanMs?: number | undefined;
  readonly minCalls?: number | undefined;
  readonly changedSince?: string | Date | undefined;
  readonly top?: number | undefined;
}
export interface ParsedTimerQuestion {
  readonly includeZero: boolean;
  readonly slowerThanMs: number | undefined;
  readonly minCalls: number | undefined;
  readonly changedSinceMs: number | undefined;
  readonly top: number;
}
export interface TimerRow {
  readonly name: string; readonly kind: string; readonly calls: number; readonly failed: number;
  readonly totalMs: number; readonly p50Ms: number; readonly p95Ms: number; readonly maxMs: number;
}
export interface TimersEnvelope {
  readonly startedAt: string; readonly copyId: string; readonly rows: readonly TimerRow[];
}
export type TimersResponseFormat = "text" | "json" | "envelope";
export interface KnownTimer { readonly name: string; readonly kind: string; }
export interface TimersQueryError { readonly error: "invalid_filter_field" | "invalid_filter_value"; readonly field: string; readonly expected?: string; }
export type TimerQuestionParseResult = { readonly ok: true; readonly question: ParsedTimerQuestion } | { readonly ok: false; readonly error: TimersQueryError };
export interface TimerQueryResult {
  readonly rows: readonly TimerRow[]; readonly shares: readonly number[]; readonly totalWithCalls: number;
  readonly totalMatching: number; readonly totalRows: number; readonly startedAt: number;
  readonly copyId: string; readonly question: ParsedTimerQuestion;
}
/** Secret variable name only (never a literal secret value). */
export interface TimersKeyOptions { readonly keyEnv: string; readonly env?: Readonly<Record<string, string | undefined>>; }
export interface TimersGuard {
  readonly permission: typeof TIMERS_READ_PERMISSION;
  readonly enabled: boolean;
  verifyKey(presented: string | undefined): Promise<boolean>;
  verifyHeader(authorization: string | readonly string[] | undefined): Promise<boolean>;
  allows(permission: string, actor: unknown): Promise<boolean>;
}
export interface TimerRegistryReader { readonly startedAt: number; snapshot(): readonly TimerSnapshotRow[]; }
export interface TimersQueryOptions {
  readonly registry?: TimerRegistryReader; readonly known?: readonly KnownTimer[];
  readonly copyId?: string; readonly now?: () => number;
}
export type TimersHttpOutcome =
  | { readonly kind: "not_found" }
  | { readonly kind: "bad_request"; readonly body: TimersQueryError }
  | { readonly kind: "ok"; readonly contentType: string; readonly body: string };

function readSecretByName(keyEnv: string, env?: Readonly<Record<string, string | undefined>>): string | undefined {
  if (typeof keyEnv !== "string" || keyEnv.trim() === "") return undefined;
  const raw = (env ?? (typeof process !== "undefined" && process?.env ? process.env : undefined))?.[keyEnv];
  return typeof raw === "string" && raw.length > 0 ? raw : undefined;
}

function randomBytes(length: number): Uint8Array {
  const out = new Uint8Array(length);
  if (typeof globalThis.crypto?.getRandomValues === "function") globalThis.crypto.getRandomValues(out);
  else for (let i = 0; i < length; i++) out[i] = Math.floor(Math.random() * 256);
  return out;
}

function constantTimeBytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  const len = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < len; i++) diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return diff === 0;
}

async function constantTimeSecretEqual(expected: string, presented: string, salt: Uint8Array): Promise<boolean> {
  const subtle = globalThis.crypto?.subtle;
  if (subtle !== undefined && typeof subtle.digest === "function") {
    const hash = (s: string) => {
      const bytes = ENCODER.encode(s);
      const buf = new Uint8Array(salt.length + bytes.length);
      buf.set(salt, 0);
      buf.set(bytes, salt.length);
      return subtle.digest("SHA-256", buf);
    };
    const [da, db] = await Promise.all([hash(expected), hash(presented)]);
    return constantTimeBytesEqual(new Uint8Array(da), new Uint8Array(db));
  }
  return constantTimeBytesEqual(ENCODER.encode(expected), ENCODER.encode(presented));
}

/** Constant-time guard for `timers.read`; reads the declared secret by env var name only and never logs it. */
export function createTimersGuard(opts: TimersKeyOptions): TimersGuard {
  const secret = readSecretByName(opts.keyEnv, opts.env);
  const enabled = secret !== undefined;
  const salt = randomBytes(16);
  const verifyKey = async (presented: string | undefined): Promise<boolean> => {
    if (!enabled) return false;
    const candidate = typeof presented === "string" ? presented : "";
    const matched = await constantTimeSecretEqual(secret, candidate, salt);
    return candidate.length > 0 && matched;
  };
  const verifyHeader = (auth: string | readonly string[] | undefined) =>
    verifyKey(typeof auth === "string" ? BEARER_RE.exec(auth)?.[1] : undefined);
  const allows = async (permission: string, actor: unknown): Promise<boolean> => {
    if (!enabled || permission !== TIMERS_READ_PERMISSION) return false;
    if (typeof actor === "string") return verifyKey(actor);
    if (actor !== null && typeof actor === "object") {
      const a = actor as { authorization?: unknown; token?: unknown };
      if (typeof a.authorization === "string") return verifyHeader(a.authorization);
      if (typeof a.token === "string") return verifyKey(a.token);
    }
    return false;
  };
  return { permission: TIMERS_READ_PERMISSION, enabled, verifyKey, verifyHeader, allows };
}

function parseChangedSince(raw: unknown, nowMs: number): number | undefined {
  if (raw instanceof Date) return Number.isNaN(raw.getTime()) ? undefined : raw.getTime();
  if (typeof raw !== "string" || raw.length === 0) return undefined;
  const clock = CLOCK_TIME_RE.exec(raw);
  if (clock !== null) {
    const d = new Date(nowMs);
    let ms = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), Number(clock[1]), Number(clock[2]), clock[3] ? Number(clock[3]) : 0);
    if (ms > nowMs) ms -= 86_400_000;
    return ms;
  }
  if (!matchesFormat("timestamp", raw)) return undefined;
  const ms = Date.parse(utcIsoInstant(raw));
  return Number.isNaN(ms) ? undefined : ms;
}

const bad = (field: string, expected: string): TimerQuestionParseResult => ({
  ok: false, error: { error: "invalid_filter_value", field, expected },
});

/** Validate a structured `TimerQuestion` object. */
export function parseTimerQuestion(
  input: Readonly<Record<string, unknown>> | TimerQuestion | undefined,
  nowMs: number = Date.now(),
): TimerQuestionParseResult {
  const rec = (input ?? {}) as Readonly<Record<string, unknown>>;
  for (const key of Object.keys(rec)) {
    if (!KNOWN_FIELDS.has(key)) return { ok: false, error: { error: "invalid_filter_field", field: key } };
  }
  const inc = rec["includeZero"];
  if (inc !== undefined && typeof inc !== "boolean") return bad("includeZero", "boolean (true or false)");
  const slower = rec["slowerThanMs"];
  if (slower !== undefined && (typeof slower !== "number" || !Number.isFinite(slower) || slower < 0)) {
    return bad("slowerThanMs", "non-negative number (milliseconds)");
  }
  const minCalls = rec["minCalls"];
  if (minCalls !== undefined && (typeof minCalls !== "number" || !Number.isSafeInteger(minCalls) || minCalls < 0)) {
    return bad("minCalls", "non-negative integer");
  }
  const changedSinceMs = rec["changedSince"] === undefined ? undefined : parseChangedSince(rec["changedSince"], nowMs);
  if (rec["changedSince"] !== undefined && changedSinceMs === undefined) {
    return bad("changedSince", "ISO-8601 timestamp or UTC time (HH:MM)");
  }
  const top = rec["top"];
  if (top !== undefined && (typeof top !== "number" || !Number.isInteger(top) || top < 1 || top > MAX_INT32)) {
    return bad("top", "positive integer");
  }
  return { ok: true, question: { includeZero: inc ?? false, slowerThanMs: slower, minCalls, changedSinceMs, top: top ?? DEFAULT_TIMERS_TOP } };
}

/** Parse and validate `TimerQuestion` fields from a URL query string (without leading `?`). */
export function parseTimerQuestionFromQuery(rawQuery: string, nowMs: number = Date.now()): TimerQuestionParseResult {
  const params = new URLSearchParams(rawQuery);
  const obj: Record<string, unknown> = {};
  for (const key of new Set(params.keys())) {
    if (!KNOWN_FIELDS.has(key)) return { ok: false, error: { error: "invalid_filter_field", field: key } };
    const vals = params.getAll(key);
    if (vals.length > 1) return bad(key, "single value");
    const raw = vals[0]!;
    if (key === "includeZero") obj[key] = raw === "true" ? true : raw === "false" ? false : raw;
    else if (key === "slowerThanMs") obj[key] = NUMBER_RE.test(raw) ? Number(raw) : raw;
    else if (key === "minCalls") obj[key] = UINT_RE.test(raw) ? Number(raw) : raw;
    else if (key === "top") obj[key] = POS_INT_RE.test(raw) ? Number(raw) : raw;
    else obj[key] = raw;
  }
  return parseTimerQuestion(obj, nowMs);
}

const REGISTRY_COPY_IDS = new WeakMap<TimerRegistryReader, string>();
function copyIdOf(registry: TimerRegistryReader, override?: string): string {
  if (override !== undefined && override.length > 0) return override;
  let id = REGISTRY_COPY_IDS.get(registry);
  if (id === undefined) {
    const b = randomBytes(2);
    id = `${b[0]!.toString(16).padStart(2, "0")}${b[1]!.toString(16).padStart(2, "0")}`;
    REGISTRY_COPY_IDS.set(registry, id);
  }
  return id;
}

/** Query recorded timings according to `question`. Never resets or mutates registry counters. */
export function queryTimers(question: ParsedTimerQuestion, opts: TimersQueryOptions = {}): TimerQueryResult {
  const registry = opts.registry ?? defaultTimers;
  const snap = registry.snapshot();
  let grandTotalMs = 0;
  let totalWithCalls = 0;
  const seen = new Set<string>();
  const allRows: TimerSnapshotRow[] = [];
  for (const r of snap) {
    grandTotalMs += r.totalMs;
    if (r.calls > 0) totalWithCalls += 1;
    seen.add(`${r.name}\0${r.kind}`);
    allRows.push(r);
  }
  for (const k of opts.known ?? []) {
    const key = `${k.name}\0${k.kind}`;
    if (seen.has(key)) continue;
    seen.add(key);
    allRows.push({ name: k.name, kind: k.kind, calls: 0, failed: 0, totalMs: 0, minMs: 0, maxMs: 0, p50Ms: 0, p95Ms: 0, p99Ms: 0, buckets: [], lastChangedAt: 0 });
  }
  const filtered = allRows.filter((r) =>
    (question.includeZero || r.calls > 0) &&
    (question.slowerThanMs === undefined || r.p95Ms > question.slowerThanMs) &&
    (question.minCalls === undefined || r.calls >= question.minCalls) &&
    (question.changedSinceMs === undefined || r.lastChangedAt >= question.changedSinceMs),
  );
  filtered.sort((a, b) =>
    (b.totalMs - a.totalMs) || (b.calls - a.calls) ||
    (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) ||
    (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0),
  );
  const sliced = filtered.slice(0, question.top);
  return {
    rows: sliced.map(({ name, kind, calls, failed, totalMs, p50Ms, p95Ms, maxMs }) => ({ name, kind, calls, failed, totalMs, p50Ms, p95Ms, maxMs })),
    shares: sliced.map((r) => (grandTotalMs > 0 ? Math.round((r.totalMs / grandTotalMs) * 100) : 0)),
    totalWithCalls, totalMatching: filtered.length, totalRows: allRows.length,
    startedAt: registry.startedAt, copyId: copyIdOf(registry, opts.copyId), question,
  };
}

/** Pick the response representation from `Accept`: compact text (default), bare JSON array, or whole JSON envelope. */
export function negotiateTimersFormat(accept: string | undefined): TimersResponseFormat {
  if (!accept || accept.trim() === "") return "text";
  let envelopeQ = -1;
  let jsonQ = -1;
  let textQ = -1;
  for (const part of accept.split(",")) {
    const pieces = part.trim().split(";");
    const media = pieces[0]?.trim().toLowerCase() ?? "";
    let q = 1;
    for (let i = 1; i < pieces.length; i++) {
      const m = /^q=([01](?:\.\d+)?)$/i.exec(pieces[i]!.trim());
      if (m !== null) q = Number(m[1]);
    }
    if (media === TIMERS_ENVELOPE_MEDIA_TYPE && q > envelopeQ) envelopeQ = q;
    else if (media === "application/json" && q > jsonQ) jsonQ = q;
    else if (media === "text/plain" && q > textQ) textQ = q;
  }
  if (envelopeQ > 0 && envelopeQ >= jsonQ && envelopeQ >= textQ) return "envelope";
  if (jsonQ > 0 && jsonQ >= textQ) return "json";
  return "text";
}

/** True when `Accept` explicitly prefers `application/json` over `text/plain`. Compact text is default. */
export function wantsTimersJson(accept: string | undefined): boolean {
  if (!accept || accept.trim() === "") return false;
  let jsonQ = -1;
  let textQ = -1;
  for (const part of accept.split(",")) {
    const pieces = part.trim().split(";");
    const media = pieces[0]?.trim().toLowerCase() ?? "";
    let q = 1;
    for (let i = 1; i < pieces.length; i++) {
      const m = /^q=([01](?:\.\d+)?)$/i.exec(pieces[i]!.trim());
      if (m !== null) q = Number(m[1]);
    }
    if (media === "application/json" && q > jsonQ) jsonQ = q;
    else if (media === "text/plain" && q > textQ) textQ = q;
  }
  return jsonQ > 0 && jsonQ >= textQ;
}

const fmtCount = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
const fmtMs = (ms: number) => (ms === 0 ? "0" : ms < 1 ? String(Math.round(ms * 100) / 100) : String(Math.round(ms)));
const fmtCell = (s: string) => (/[",\r\n]/.test(s) ? JSON.stringify(s) : s);
const p2 = (n: number) => String(n).padStart(2, "0");

/** Render a {@link TimerQueryResult} in the compact text wire form. */
export function formatTimersText(result: TimerQueryResult, nowMs: number = Date.now()): string {
  const totalPart = result.question.includeZero ? fmtCount(result.totalRows) : `${fmtCount(result.totalWithCalls)} with calls`;
  const lines = [`timers[${fmtCount(result.rows.length)} of ${totalPart}]{name,kind,calls,failed,p50ms,p95ms,share}:`];
  for (let i = 0; i < result.rows.length; i++) {
    const r = result.rows[i]!;
    lines.push(`  ${fmtCell(r.name)},${fmtCell(r.kind)},${r.calls},${r.failed},${fmtMs(r.p50Ms)},${fmtMs(r.p95Ms)},${result.shares[i]!}%`);
  }
  const s = new Date(result.startedAt);
  const since = `${s.getUTCFullYear()}-${p2(s.getUTCMonth() + 1)}-${p2(s.getUTCDate())} ${p2(s.getUTCHours())}:${p2(s.getUTCMinutes())}`;
  const nextTop = result.question.top < DEFAULT_TIMERS_TOP ? DEFAULT_TIMERS_TOP : result.question.top * 2;
  const h = new Date(Math.max(result.startedAt, nowMs - 5 * 60_000));
  lines.push(`since: ${since} (process start)   copy: ${result.copyId}`);
  lines.push(`more: top=${nextTop} · slowerThanMs=500 · changedSince=${p2(h.getUTCHours())}:${p2(h.getUTCMinutes())}`);
  return `${lines.join("\n")}\n`;
}

const formatStartedAt = (ms: number): string => {
  const s = new Date(ms);
  return `${String(s.getUTCFullYear()).padStart(4, "0")}-${p2(s.getUTCMonth() + 1)}-${p2(s.getUTCDate())}T${p2(s.getUTCHours())}:${p2(s.getUTCMinutes())}:${p2(s.getUTCSeconds())}Z`;
};

/** Render a {@link TimerQueryResult} as a JSON `TimerRow[]` array. */
export function formatTimersJson(result: TimerQueryResult): string { return JSON.stringify(result.rows); }

/** Render a {@link TimerQueryResult} as `{ startedAt, copyId, rows }` (`application/vnd.metaobjects.timers+json`). */
export function formatTimersEnvelope(result: TimerQueryResult): string {
  const body: TimersEnvelope = {
    startedAt: formatStartedAt(result.startedAt),
    copyId: result.copyId,
    rows: result.rows,
  };
  return JSON.stringify(body);
}

/** Framework-neutral HTTP handler shared by the Fastify and Hono mounts. */
export async function evaluateTimersRequest(
  guard: TimersGuard, authorization: string | readonly string[] | undefined,
  rawQuery: string, accept: string | undefined, opts: TimersQueryOptions,
): Promise<TimersHttpOutcome> {
  if (!(await guard.verifyHeader(authorization))) return { kind: "not_found" };
  const nowMs = opts.now?.() ?? Date.now();
  const parsed = parseTimerQuestionFromQuery(rawQuery, nowMs);
  if (!parsed.ok) return { kind: "bad_request", body: parsed.error };
  const result = queryTimers(parsed.question, opts);
  const format = negotiateTimersFormat(accept);
  if (format === "envelope") return { kind: "ok", contentType: TIMERS_ENVELOPE_CONTENT_TYPE, body: formatTimersEnvelope(result) };
  if (format === "json") return { kind: "ok", contentType: TIMERS_JSON_CONTENT_TYPE, body: formatTimersJson(result) };
  return { kind: "ok", contentType: TIMERS_TEXT_CONTENT_TYPE, body: formatTimersText(result, nowMs) };
}

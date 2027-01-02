// api-contract-scenario.ts — load + execute scenarios from
// fixtures/api-contract-conformance/scenarios/.
//
// Each scenario yaml is `{ name, description, setup?, requests: [...] }`.
// A request is `{ id, method, path, body?, expect: { status, body: ... } }`.
// The body assertion vocabulary is documented in the corpus README; this file
// implements the runner-side mapping of those assertion keys onto bun:test
// expectations.

import { readFileSync, readdirSync } from "node:fs";
import { proveFile } from "@metaobjectsdev/conformance/proof";
import { join } from "node:path";
import { load as yamlLoad } from "js-yaml";
import { xmlInfosetEqual } from "./xml-infoset.ts";

export type HttpMethod = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";

export interface ExpectBody {
  // One of (or several of) these may be set; the runner enforces only those present.
  equals?: unknown;
  length?: number;
  ids?: number[];
  names?: string[];
  /** Like `names`, but order-insensitive — both sides sorted before compare.
   *  Used by M:N traversal scenarios where the related-row order through a
   *  junction is not contractually fixed (FR-018). */
  namesUnordered?: string[];
  row?: Record<string, unknown>;
  hasId?: boolean;
  /** The response body is an object (or an array of objects) and NONE of the listed keys is
   *  present on it (or on any element), not even as `null`. Used by the input and secret-fields
   *  scenarios to prove a denied or credential key never comes back. */
  absent?: string[];
  /** Only meaningful alongside `envelope: true`: none of the listed keys is present on any row in
   *  `envelope.rows` (not even as `null`). */
  rowsAbsent?: string[];
  /** The response body is an object and each listed key is MISSING or `null` on it: a value
   *  the client was not allowed to set never reached storage, so it never comes back in the
   *  echo (the 1.2.x input scenarios). */
  unset?: string[];
  /** Assert the listed RESPONSE fields all equal EACH OTHER (never a literal) —
   *  format-agnostic. Used by @autoSet scenarios to prove two stamped columns
   *  hold the same value without pinning the exact timestamp. */
  fieldsEqual?: string[];
  /** Assert the two listed RESPONSE fields differ from EACH OTHER (never a
   *  literal) — format-agnostic. Used by autoset-patch to prove a PATCH bumped
   *  autoUpdatedAt (onUpdate) while leaving autoCreatedAt (onCreate) untouched. */
  fieldsNotEqual?: string[];
  envelope?: boolean;
  rowsLength?: number;
  rowsIds?: number[];
  total?: number;
  more?: boolean;
  nextIsString?: boolean;
  nextIsNull?: boolean;
  error?: string;
  field?: string;
  limit?: number;
  param?: string;
  /** Validation issues that must each be present in the error envelope's `issues` array, matched
   *  on `path` and `code` (an issue's `message` is the port's own wording). Checked inside the
   *  `error` branch, like `field`. */
  issues?: Array<{ path: Array<string | number>; code: string }>;
  empty?: boolean;
  /** The exact response text (UTF-8), for a CSV export. */
  text?: string;
  /** The response as an XML infoset: names, attributes, text and order; the declaration and
   *  whitespace between elements are not significant. */
  xml?: string;
}

export interface ExpectBlock {
  status: number;
  /** Lower-cased header name to its exact value; `null` means the header is absent. */
  headers?: Record<string, string | null>;
  body?: ExpectBody;
}

export interface ApiRequest {
  id: string;
  method: HttpMethod;
  path: string;
  body?: unknown;
  /** A body sent byte-for-byte as `application/json` instead of `body` serialized: how a
   *  scenario sends a body that is not JSON (the `invalid_json` refusal). */
  rawBody?: string;
  /** Headers sent with the request. */
  headers?: Record<string, string>;
  /** Capture top-level string fields from the JSON response into per-scenario variables (`{{var}}`). */
  capture?: Record<string, string>;
  expect: ExpectBlock;
}

export interface ExtraPostTagsSetup {
  postId: number;
  count: number;
}

export interface ApiScenario {
  name: string;
  description?: string | undefined;
  setup?: { truncate?: boolean; extraPostTags?: ExtraPostTagsSetup } | undefined;
  /**
   * The engines that run this scenario (`postgres`, `mysql`, `sqlite`, `d1`), or undefined for
   * every engine the lane has. A scenario whose subject an engine cannot hold (an exact decimal
   * on SQLite, W4) says so here, once, instead of a runner skipping it by name.
   */
  engines?: string[] | undefined;
  requests: ApiRequest[];
  sourcePath: string;
}

export function loadScenarios(scenarioDir: string): ApiScenario[] {
  const files = readdirSync(scenarioDir).filter((f) => f.endsWith(".yaml")).sort();
  return files.map((f) => parseScenario(join(scenarioDir, f)));
}

function parseScenario(file: string): ApiScenario {
  const raw = yamlLoad(readFileSync(file, "utf8")) as Record<string, unknown>;
  if (!raw || typeof raw !== "object") throw new Error(`${file}: top-level YAML must be a mapping`);
  const requests = (raw["requests"] as Array<Record<string, unknown>> | undefined) ?? [];
  return {
    name: String(raw["name"] ?? file),
    description: raw["description"] as string | undefined,
    setup: raw["setup"] as { truncate?: boolean; extraPostTags?: ExtraPostTagsSetup } | undefined,
    engines: raw["engines"] as string[] | undefined,
    requests: requests.map((r) => ({
      id: String(r["id"]),
      method: String(r["method"]).toUpperCase() as HttpMethod,
      path: String(r["path"]),
      body: r["body"],
      ...(r["rawBody"] !== undefined && { rawBody: String(r["rawBody"]) }),
      ...(r["headers"] !== undefined && { headers: r["headers"] as Record<string, string> }),
      ...(r["capture"] !== undefined && { capture: r["capture"] as Record<string, string> }),
      expect: r["expect"] as ExpectBlock,
    })),
    sourcePath: file,
  };
}

/**
 * Send every request of a scenario against `baseUrl` and assert each response. Engine-neutral:
 * shared by the report lane's variants (SQLite, D1, MySQL) so the request envelope lives once —
 * the Postgres lane's own copy predates this and is the cross-port runner's reference.
 */
export async function runScenario(
  scenario: ApiScenario,
  baseUrl: string,
  check?: (req: ApiRequest, status: number, bodyText: string) => void,
): Promise<void> {
  const vars: Record<string, string> = {};
  for (const rawReq of scenario.requests) {
    const path = rawReq.path.replace(/\{\{([^}]+)\}\}/g, (_m, name: string) => {
      if (!Object.hasOwn(vars, name)) {
        throw new Error(`${scenario.name} / ${rawReq.id}: placeholder {{${name}}} was not captured by an earlier request`);
      }
      return encodeURIComponent(vars[name]!);
    });
    const req = path === rawReq.path ? rawReq : { ...rawReq, path };
    const init: RequestInit = { method: req.method };
    const headers: Record<string, string> = { ...req.headers };
    if (req.body !== undefined || req.rawBody !== undefined) {
      init.body = req.rawBody ?? JSON.stringify(req.body);
      headers["content-type"] = "application/json";
    }
    if (Object.keys(headers).length > 0) init.headers = headers;
    const res = await fetch(baseUrl + req.path, init);
    const bodyText = await res.text();
    assertResponseFull(scenario.name, req, res.status, bodyText, (name) => res.headers.get(name));
    check?.(req, res.status, bodyText);
    if (req.capture) {
      const parsed = JSON.parse(bodyText) as Record<string, unknown>;
      for (const [field, varName] of Object.entries(req.capture)) {
        const val = parsed?.[field];
        if (typeof val !== "string" || val.length === 0) {
          throw new Error(`${scenario.name} / ${req.id}: capture.${field} expected non-empty string, got ${stringify(val)}`);
        }
        vars[varName] = val;
      }
    }
  }
  proveFile(scenario.sourcePath);
}

/**
 * Assert one response from its raw parts: status, then headers, then the body (JSON-parsed
 * exactly, or kept as text when it is not JSON). `header` reads a response header by name.
 */
export function assertResponseFull(
  scenarioName: string,
  req: ApiRequest,
  status: number,
  bodyText: string,
  header: (name: string) => string | null,
): void {
  let body: unknown = null;
  if (bodyText.length > 0) {
    try { body = parseBodyExact(bodyText); } catch { body = bodyText; }
  }
  assertResponse(scenarioName, req, status, body, bodyText);
  for (const [name, want] of Object.entries(req.expect.headers ?? {})) {
    const got = header(name.toLowerCase());
    if (got !== want) {
      throw new Error(`${scenarioName} / ${req.id}: expected header ${name}=${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
    }
  }
}

/** Stands in for a JSON number whose token a double cannot hold; it equals no expectation. */
export interface InexactNumber { readonly inexactNumber: string }

/**
 * Whether `value` (the double a parser made of `source`) is the number `source` spells. A decimal
 * point and trailing fraction zeros are spelling; a digit the double dropped is not.
 */
function isExact(value: number, source: string): boolean {
  if (Number.isSafeInteger(value) && /^-?\d+$/.test(source)) return true;
  const plain = String(value);
  if (/[eE]/.test(plain) || /[eE]/.test(source)) return false;
  const trimmed = source.includes(".") ? source.replace(/0+$/, "").replace(/\.$/, "") : source;
  return plain === trimmed;
}

/**
 * JSON.parse that does not let a number lose digits unnoticed. The assertion engine compares
 * parsed values, so `12345678901234567.89` arriving as a JSON number would parse to a double and
 * equal an expectation written with the same double, however wrong the server's digits were. A
 * number whose token the double cannot reproduce is returned as an {@link InexactNumber}, which
 * equals nothing the scenarios can write, so the comparison fails and names the token.
 */
export function parseBodyExact(text: string): unknown {
  return JSON.parse(text, function (this: unknown, _key: string, value: unknown, context?: { source?: string }) {
    if (typeof value === "number" && context?.source !== undefined && !isExact(value, context.source)) {
      return { inexactNumber: context.source } satisfies InexactNumber;
    }
    return value;
  } as Parameters<typeof JSON.parse>[1]);
}

// ---------------------------------------------------------------------------
// Assertion engine
// ---------------------------------------------------------------------------

export function assertResponse(
  scenarioName: string,
  request: ApiRequest,
  status: number,
  body: unknown,
  bodyText?: string,
): void {
  if (status !== request.expect.status) {
    throw new Error(
      `${scenarioName} / ${request.id}: expected status ${request.expect.status}, got ${status}; body: ${stringify(body)}`,
    );
  }
  const want = request.expect.body;
  if (!want) return;

  if (want.text !== undefined) {
    if (bodyText !== want.text)
      throw new Error(`${scenarioName} / ${request.id}: text mismatch\n  expected: ${JSON.stringify(want.text)}\n  actual:   ${JSON.stringify(bodyText)}`);
    return;
  }
  if (want.xml !== undefined) {
    if (bodyText === undefined || !xmlInfosetEqual(bodyText, want.xml))
      throw new Error(`${scenarioName} / ${request.id}: xml mismatch\n  expected: ${want.xml}\n  actual:   ${bodyText}`);
    return;
  }

  if (want.empty) {
    if (body !== null && body !== undefined && body !== "" && !(typeof body === "object" && Object.keys(body as object).length === 0))
      throw new Error(`${scenarioName} / ${request.id}: expected empty body, got: ${stringify(body)}`);
    return;
  }
  if (want.equals !== undefined) {
    if (stringify(body) !== stringify(want.equals))
      throw new Error(`${scenarioName} / ${request.id}: body mismatch\n  expected: ${stringify(want.equals)}\n  actual:   ${stringify(body)}`);
    return;
  }
  if (want.envelope) {
    const env = body as { rows?: unknown[]; total?: unknown; more?: unknown; next?: unknown };
    if (!env || typeof env !== "object" || Array.isArray(env) || !Array.isArray(env.rows)) {
      throw new Error(`${scenarioName} / ${request.id}: expected { rows, ... } envelope, got: ${stringify(body)}`);
    }
    if (want.rowsLength !== undefined && env.rows.length !== want.rowsLength) {
      throw new Error(`${scenarioName} / ${request.id}: expected rows.length=${want.rowsLength}, got ${env.rows.length}`);
    }
    if (want.rowsIds !== undefined) {
      const actualIds = (env.rows as Array<Record<string, unknown>>).map((r) => r["id"]);
      if (stringify(actualIds) !== stringify(want.rowsIds)) {
        throw new Error(`${scenarioName} / ${request.id}: expected rowsIds ${stringify(want.rowsIds)}, got ${stringify(actualIds)}`);
      }
    }
    if (want.total !== undefined) {
      if (typeof env.total !== "number" || env.total !== want.total) {
        throw new Error(`${scenarioName} / ${request.id}: expected total=${want.total}, got ${stringify(env.total)}`);
      }
    }
    if (want.more !== undefined) {
      if (typeof env.more !== "boolean" || env.more !== want.more) {
        throw new Error(`${scenarioName} / ${request.id}: expected more=${String(want.more)}, got ${stringify(env.more)}`);
      }
    }
    if (want.nextIsString === true) {
      if (typeof env.next !== "string" || env.next.length === 0) {
        throw new Error(`${scenarioName} / ${request.id}: expected non-empty string next, got ${stringify(env.next)}`);
      }
    }
    if (want.nextIsNull === true) {
      if (!Object.hasOwn(env, "next") || env.next !== null) {
        throw new Error(`${scenarioName} / ${request.id}: expected next=null, got ${stringify(body)}`);
      }
    }
    if (want.absent) {
      const present = want.absent.filter((k) => Object.hasOwn(env, k));
      if (present.length > 0) {
        throw new Error(`${scenarioName} / ${request.id}: expected no ${present.join(", ")} in envelope, got: ${stringify(body)}`);
      }
    }
    if (want.rowsAbsent) {
      for (let i = 0; i < env.rows.length; i++) {
        const row = env.rows[i];
        if (row === null || typeof row !== "object" || Array.isArray(row)) {
          throw new Error(`${scenarioName} / ${request.id}: expected object at rows[${i}] for rowsAbsent, got: ${stringify(row)}`);
        }
        const present = want.rowsAbsent.filter((k) => Object.hasOwn(row, k));
        if (present.length > 0) {
          throw new Error(`${scenarioName} / ${request.id}: expected no ${present.join(", ")} in rows[${i}], got: ${stringify(row)}`);
        }
      }
    }
    return;
  }
  if (want.error !== undefined) {
    const e = (body as { error?: string }).error;
    if (e !== want.error)
      throw new Error(`${scenarioName} / ${request.id}: expected error="${want.error}", got: ${stringify(body)}`);
    // `field` is part of the error envelope for the four filter/sort codes and is
    // REQUIRED there (docs/features/api-contract.md, "Error response"). It is
    // asserted inside the `error` branch rather than as a sibling key because that
    // branch RETURNS — a scenario that declared both would otherwise have its
    // `field` silently skipped, which is the same un-gateable shape F20 closed.
    if (want.field !== undefined) {
      const f = (body as { field?: string }).field;
      if (f !== want.field)
        throw new Error(`${scenarioName} / ${request.id}: expected field="${want.field}", got: ${stringify(body)}`);
    }
    if (want.limit !== undefined) {
      const l = (body as { limit?: unknown }).limit;
      if (l !== want.limit)
        throw new Error(`${scenarioName} / ${request.id}: expected limit=${want.limit}, got: ${stringify(body)}`);
    }
    if (want.param !== undefined) {
      const p = (body as { param?: unknown }).param;
      if (p !== want.param)
        throw new Error(`${scenarioName} / ${request.id}: expected param="${want.param}", got: ${stringify(body)}`);
    }
    if (want.issues !== undefined) assertIssues(scenarioName, request.id, body, want.issues);
    return;
  }
  if (want.length !== undefined) {
    if (!Array.isArray(body) || body.length !== want.length)
      throw new Error(`${scenarioName} / ${request.id}: expected array of length ${want.length}, got: ${stringify(body)}`);
  }
  if (want.ids) {
    if (!Array.isArray(body)) throw new Error(`${scenarioName} / ${request.id}: expected array, got: ${stringify(body)}`);
    const actualIds = (body as Array<Record<string, unknown>>).map((r) => r["id"]);
    if (stringify(actualIds) !== stringify(want.ids))
      throw new Error(`${scenarioName} / ${request.id}: expected ids ${stringify(want.ids)}, got ${stringify(actualIds)}`);
  }
  if (want.names) {
    if (!Array.isArray(body)) throw new Error(`${scenarioName} / ${request.id}: expected array, got: ${stringify(body)}`);
    const actualNames = (body as Array<Record<string, unknown>>).map((r) => r["name"]);
    if (stringify(actualNames) !== stringify(want.names))
      throw new Error(`${scenarioName} / ${request.id}: expected names ${stringify(want.names)}, got ${stringify(actualNames)}`);
  }
  if (want.namesUnordered) {
    if (!Array.isArray(body)) throw new Error(`${scenarioName} / ${request.id}: expected array, got: ${stringify(body)}`);
    const actual = (body as Array<Record<string, unknown>>).map((r) => String(r["name"])).sort();
    const wanted = [...want.namesUnordered].map(String).sort();
    if (stringify(actual) !== stringify(wanted))
      throw new Error(`${scenarioName} / ${request.id}: expected names (unordered) ${stringify(wanted)}, got ${stringify(actual)}`);
  }
  if (want.row) {
    const row = body as Record<string, unknown>;
    for (const [k, v] of Object.entries(want.row)) {
      if (stringify(row[k]) !== stringify(v))
        throw new Error(`${scenarioName} / ${request.id}: expected row.${k}=${stringify(v)}, got ${stringify(row[k])}`);
    }
  }
  if (want.hasId) {
    const row = body as Record<string, unknown>;
    if (typeof row["id"] !== "number")
      throw new Error(`${scenarioName} / ${request.id}: expected numeric id in body, got: ${stringify(body)}`);
  }
  if (want.absent) {
    if (Array.isArray(body)) {
      for (let i = 0; i < body.length; i++) {
        const row = body[i];
        if (row === null || typeof row !== "object" || Array.isArray(row)) {
          throw new Error(`${scenarioName} / ${request.id}: expected object at [${i}] for absent, got: ${stringify(row)}`);
        }
        const present = want.absent.filter((k) => Object.hasOwn(row, k));
        if (present.length > 0) {
          throw new Error(`${scenarioName} / ${request.id}: expected no ${present.join(", ")} in row [${i}], got: ${stringify(row)}`);
        }
      }
    } else if (body !== null && typeof body === "object") {
      const present = want.absent.filter((k) => Object.hasOwn(body, k));
      if (present.length > 0) {
        throw new Error(`${scenarioName} / ${request.id}: expected no ${present.join(", ")} in body, got: ${stringify(body)}`);
      }
    } else {
      throw new Error(`${scenarioName} / ${request.id}: expected object or array for absent, got: ${stringify(body)}`);
    }
  }
  if (want.unset) {
    if (body === null || typeof body !== "object" || Array.isArray(body))
      throw new Error(`${scenarioName} / ${request.id}: expected object for unset, got: ${stringify(body)}`);
    const row = body as Record<string, unknown>;
    const stored = want.unset.filter((k) => row[k] !== undefined && row[k] !== null);
    if (stored.length > 0)
      throw new Error(`${scenarioName} / ${request.id}: expected ${stored.join(", ")} unset, got: ${stringify(body)}`);
  }
  if (want.fieldsEqual) {
    const row = body as Record<string, unknown>;
    // Compare the raw response fields to EACH OTHER (format-agnostic) — every
    // listed field must serialize identically to the first one.
    const first = stringify(row[want.fieldsEqual[0]!]);
    for (const f of want.fieldsEqual) {
      if (stringify(row[f]) !== first)
        throw new Error(
          `${scenarioName} / ${request.id}: expected fields [${want.fieldsEqual.join(", ")}] to be equal, got ${stringify(
            Object.fromEntries(want.fieldsEqual.map((k) => [k, row[k]])),
          )}`,
        );
    }
  }
  if (want.fieldsNotEqual) {
    if (want.fieldsNotEqual.length !== 2)
      throw new Error(`${scenarioName} / ${request.id}: fieldsNotEqual must list exactly two field names`);
    const row = body as Record<string, unknown>;
    const [a, b] = want.fieldsNotEqual as [string, string];
    // Compare the two raw response fields to EACH OTHER (never a literal).
    if (stringify(row[a]) === stringify(row[b]))
      throw new Error(
        `${scenarioName} / ${request.id}: expected fields ${a} and ${b} to differ, but both = ${stringify(row[a])}`,
      );
  }
}

function stringify(v: unknown): string {
  // Stable stringify is overkill here; JSON.stringify with sorted keys via a replacer.
  return JSON.stringify(v, (_k, val) => {
    if (val && typeof val === "object" && !Array.isArray(val)) {
      const sorted: Record<string, unknown> = {};
      for (const k of Object.keys(val as Record<string, unknown>).sort()) sorted[k] = (val as Record<string, unknown>)[k];
      return sorted;
    }
    return val;
  });
}

/**
 * The validation envelope lists its issues: `issues` is an array, every issue carries a string
 * `code`, an array `path` and a string `message`, and each expected `{ path, code }` is among them.
 */
function assertIssues(
  scenarioName: string,
  requestId: string,
  body: unknown,
  expected: Array<{ path: Array<string | number>; code: string }>,
): void {
  const issues = (body as { issues?: unknown }).issues;
  if (!Array.isArray(issues))
    throw new Error(`${scenarioName} / ${requestId}: expected an issues array, got: ${stringify(body)}`);
  for (const issue of issues) {
    const i = issue as { code?: unknown; path?: unknown; message?: unknown };
    if (typeof i.code !== "string" || !Array.isArray(i.path) || typeof i.message !== "string")
      throw new Error(`${scenarioName} / ${requestId}: an issue lacks code, path or message: ${stringify(issue)}`);
  }
  for (const want of expected) {
    const found = issues.some(
      (issue) =>
        (issue as { code: string }).code === want.code &&
        stringify((issue as { path: unknown[] }).path) === stringify(want.path),
    );
    if (!found)
      throw new Error(
        `${scenarioName} / ${requestId}: expected an issue ${stringify(want)}, got: ${stringify(issues)}`,
      );
  }
}

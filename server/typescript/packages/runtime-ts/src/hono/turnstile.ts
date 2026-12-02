// Cloudflare Turnstile as Hono middleware: a thin wrapper over the framework-neutral
// `verifyTurnstileToken` (../turnstile.ts). Its own entry (`@metaobjectsdev/runtime-ts/turnstile/hono`)
// so a Workers app pulls in neither Drizzle nor Fastify to check a bot token.
//
//     app.post("/api/questions", turnstile({ secret: (c) => c.env.TURNSTILE_SECRET_KEY }), handler);
//
// A request whose token does not verify answers `403 { "error": "turnstile_failed", "codes": [...] }`
// and never reaches the handler. A verified one carries the verdict as `c.get("turnstile")`.

import type { Context, MiddlewareHandler } from "hono";
import {
  TURNSTILE_RESPONSE_FIELD,
  verifyTurnstileToken,
  type TurnstileVerifyResult,
  type VerifyTurnstileOptions,
} from "../turnstile.js";

/** The error code a refused request answers with. */
export const TURNSTILE_FAILED_ERROR = "turnstile_failed";
/** Extra codes this middleware adds when a verified token fails an expectation. */
export const TURNSTILE_ERROR_ACTION_MISMATCH = "action-mismatch";
export const TURNSTILE_ERROR_HOSTNAME_MISMATCH = "hostname-mismatch";
/** The context variable the verdict is stored under. */
export const TURNSTILE_CONTEXT_KEY = "turnstile";

const HTTP_STATUS_FORBIDDEN = 403;

type Awaitable<T> = T | Promise<T>;

export interface TurnstileMiddlewareOptions extends Omit<VerifyTurnstileOptions, "idempotencyKey"> {
  /**
   * The secret key, or a function reading it from the request (on Workers, `c.env`). A missing
   * secret fails closed, as every other failure does.
   */
  secret: string | ((c: Context) => string | undefined);
  /**
   * The body field and header the token is read from. Default `cf-turnstile-response`: the field
   * Turnstile's widget writes into a form, and the header a `fetch` client sends it in.
   */
  field?: string;
  /** Read the token yourself instead. Replaces the header-then-body default. */
  getToken?: (c: Context) => Awaitable<string | undefined>;
  /** The visitor's IP. Default: the `CF-Connecting-IP` header, when present. */
  getRemoteIp?: (c: Context) => string | undefined;
  /** Refuse a token solved for any other widget `action`. */
  expectedAction?: string;
  /** Refuse a token solved on any other hostname. */
  expectedHostname?: string;
  /** Answer a refused request yourself. Default: `403 { error: "turnstile_failed", codes }`. */
  onFailure?: (c: Context, result: TurnstileVerifyResult) => Awaitable<Response>;
}

/**
 * Read the token from the header, then from a form or JSON body. Hono caches the parsed body, so
 * the handler can still read it after this.
 */
async function defaultToken(c: Context, field: string): Promise<string | undefined> {
  const header = c.req.header(field);
  if (header) return header;
  const type = (c.req.header("content-type") ?? "").toLowerCase();
  try {
    if (type.includes("application/json")) {
      const body: unknown = await c.req.json();
      const value = body !== null && typeof body === "object" ? (body as Record<string, unknown>)[field] : undefined;
      return typeof value === "string" ? value : undefined;
    }
    if (type.includes("application/x-www-form-urlencoded") || type.includes("multipart/form-data")) {
      const value = (await c.req.parseBody())[field];
      return typeof value === "string" ? value : undefined;
    }
  } catch {
    // An unreadable body carries no token; the verdict says so.
  }
  return undefined;
}

/** Apply the action and hostname expectations to a successful verdict. */
function checkExpectations(result: TurnstileVerifyResult, opts: TurnstileMiddlewareOptions): TurnstileVerifyResult {
  if (!result.success) return result;
  const codes: string[] = [];
  if (opts.expectedAction !== undefined && result.action !== opts.expectedAction) codes.push(TURNSTILE_ERROR_ACTION_MISMATCH);
  if (opts.expectedHostname !== undefined && result.hostname !== opts.expectedHostname) codes.push(TURNSTILE_ERROR_HOSTNAME_MISMATCH);
  return codes.length === 0 ? result : { ...result, success: false, errorCodes: codes };
}

/** Hono middleware that admits a request only when its Turnstile token verifies. */
export function turnstile(opts: TurnstileMiddlewareOptions): MiddlewareHandler {
  const field = opts.field ?? TURNSTILE_RESPONSE_FIELD;
  return async (c, next) => {
    const secret = typeof opts.secret === "function" ? opts.secret(c) : opts.secret;
    const token = opts.getToken ? await opts.getToken(c) : await defaultToken(c, field);
    const remoteIp = opts.getRemoteIp ? opts.getRemoteIp(c) : c.req.header("cf-connecting-ip");
    const verifyOpts: VerifyTurnstileOptions = {};
    if (opts.timeoutMs !== undefined) verifyOpts.timeoutMs = opts.timeoutMs;
    if (opts.fetch !== undefined) verifyOpts.fetch = opts.fetch;
    if (opts.url !== undefined) verifyOpts.url = opts.url;
    const result = checkExpectations(await verifyTurnstileToken(secret ?? "", token, remoteIp, verifyOpts), opts);
    if (!result.success) {
      if (opts.onFailure) return opts.onFailure(c, result);
      return c.json({ error: TURNSTILE_FAILED_ERROR, codes: result.errorCodes }, HTTP_STATUS_FORBIDDEN);
    }
    c.set(TURNSTILE_CONTEXT_KEY as never, result as never);
    await next();
  };
}

export {
  detectTurnstileTestKey,
  verifyTurnstileToken,
  TURNSTILE_RESPONSE_FIELD,
  TURNSTILE_SITEVERIFY_URL,
  type TurnstileTestKey,
  type TurnstileTestKeyBehavior,
  type TurnstileVerifyResult,
  type VerifyTurnstileOptions,
} from "../turnstile.js";

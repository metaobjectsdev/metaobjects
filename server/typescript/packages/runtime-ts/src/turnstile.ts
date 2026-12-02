// Cloudflare Turnstile server-side token verification, framework-neutral.
// Docs: https://developers.cloudflare.com/turnstile/get-started/server-side-validation/
//
// A helper, not core: it imports nothing but the platform `fetch`, `AbortController` and
// `URLSearchParams`, so it runs on Workers, Bun, Deno and Node 18+ alike. The Hono middleware
// over it lives in `./hono/turnstile.ts` (`@metaobjectsdev/runtime-ts/turnstile/hono`).
//
// `verifyTurnstileToken` FAILS CLOSED and never throws: a missing token, a network error, a
// timeout, a non-2xx answer or a body that is not Cloudflare's JSON all come back as
// `success: false`, with an error code saying which.

/** Cloudflare's siteverify endpoint. */
export const TURNSTILE_SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

/** The form field the Turnstile widget writes its token into (and the conventional header name). */
export const TURNSTILE_RESPONSE_FIELD = "cf-turnstile-response";

/** Default time allowed for the siteverify call before it is abandoned and reported as `timeout`. */
export const TURNSTILE_DEFAULT_TIMEOUT_MS = 5000;

/**
 * Error codes this helper adds to Cloudflare's own (`invalid-input-response`,
 * `timeout-or-duplicate`, ...), so every failure names its cause.
 */
export const TURNSTILE_ERROR_MISSING_TOKEN = "missing-input-response";
export const TURNSTILE_ERROR_MISSING_SECRET = "missing-input-secret";
export const TURNSTILE_ERROR_TIMEOUT = "request-timeout";
export const TURNSTILE_ERROR_NETWORK = "network-error";
export const TURNSTILE_ERROR_HTTP = "http-error";
export const TURNSTILE_ERROR_BAD_RESPONSE = "bad-response";

/** What a Cloudflare Turnstile test key does. */
export type TurnstileTestKeyBehavior = "pass" | "block" | "challenge" | "spent";

/** A Cloudflare Turnstile test key, recognised. */
export interface TurnstileTestKey {
  /** A site key (the browser widget) or a secret key (siteverify). */
  kind: "site" | "secret";
  /** What every challenge or verification with this key does. */
  behavior: TurnstileTestKeyBehavior;
  /** True when the key lets every visitor through: a production deployment must not carry one. */
  alwaysPasses: boolean;
}

// Cloudflare's published dummy keys
// (https://developers.cloudflare.com/turnstile/troubleshooting/testing/).
const TEST_SITE_KEYS: Readonly<Record<string, TurnstileTestKeyBehavior>> = {
  "1x00000000000000000000AA": "pass", // visible, always passes
  "1x00000000000000000000BB": "pass", // invisible, always passes
  "2x00000000000000000000AB": "block", // visible, always blocks
  "2x00000000000000000000BB": "block", // invisible, always blocks
  "3x00000000000000000000FF": "challenge", // forces an interactive challenge
};

const TEST_SECRET_KEYS: Readonly<Record<string, TurnstileTestKeyBehavior>> = {
  "1x0000000000000000000000000000000AA": "pass", // always passes
  "2x0000000000000000000000000000000AA": "block", // always fails
  "3x0000000000000000000000000000000AA": "spent", // answers "token already spent"
};

/**
 * Recognise one of Cloudflare's published Turnstile test keys, site or secret. Returns
 * `undefined` for any other value, a real key included.
 *
 * Use it at startup to refuse, or loudly warn about, a production deployment still configured
 * with a test key:
 *
 *     const k = detectTurnstileTestKey(env.TURNSTILE_SECRET);
 *     if (k?.alwaysPasses) console.warn("Turnstile is configured with an always-pass test key");
 */
export function detectTurnstileTestKey(key: string | null | undefined): TurnstileTestKey | undefined {
  if (!key) return undefined;
  const trimmed = key.trim();
  const site = TEST_SITE_KEYS[trimmed];
  if (site !== undefined) return { kind: "site", behavior: site, alwaysPasses: site === "pass" };
  const secret = TEST_SECRET_KEYS[trimmed];
  if (secret !== undefined) return { kind: "secret", behavior: secret, alwaysPasses: secret === "pass" };
  return undefined;
}

/** The verdict of one siteverify call. */
export interface TurnstileVerifyResult {
  /** True only when Cloudflare answered `success: true`. */
  success: boolean;
  /** Cloudflare's `error-codes`, or one of this helper's `TURNSTILE_ERROR_*` codes. Empty on success. */
  errorCodes: string[];
  /** ISO timestamp of the challenge, when Cloudflare reported one. */
  challengeTs?: string;
  /** The hostname the challenge was solved on, when Cloudflare reported one. */
  hostname?: string;
  /** The widget's `action`, when one was set. Compare it with the action you expect. */
  action?: string;
  /** The widget's `cData`, when one was set. */
  cdata?: string;
  /** Set when `secret` is one of Cloudflare's test secrets: the verdict proves nothing about the visitor. */
  testKey?: TurnstileTestKey;
}

export interface VerifyTurnstileOptions {
  /** Abandon the call after this many milliseconds (answered as `request-timeout`). Default 5000. */
  timeoutMs?: number;
  /** The `fetch` to call. Defaults to the global one; inject a stub in tests. */
  fetch?: typeof fetch;
  /** Cloudflare's `idempotency_key`, for retrying one token safely. */
  idempotencyKey?: string;
  /** The siteverify URL. Defaults to Cloudflare's. */
  url?: string;
}

interface SiteverifyBody {
  success?: unknown;
  "error-codes"?: unknown;
  challenge_ts?: unknown;
  hostname?: unknown;
  action?: unknown;
  cdata?: unknown;
}

function failure(code: string, testKey: TurnstileTestKey | undefined): TurnstileVerifyResult {
  return testKey ? { success: false, errorCodes: [code], testKey } : { success: false, errorCodes: [code] };
}

function optionalString(v: unknown): string | undefined {
  return typeof v === "string" ? v : undefined;
}

/**
 * Verify a Turnstile token with Cloudflare's siteverify endpoint.
 *
 * Never throws, and fails closed. `remoteIp` is optional but recommended (on Workers, the
 * `CF-Connecting-IP` request header). A token is single-use and valid for five minutes, so
 * verify it once, server-side, on the request it came with.
 */
export async function verifyTurnstileToken(
  secret: string,
  token: string | null | undefined,
  remoteIp?: string,
  options: VerifyTurnstileOptions = {},
): Promise<TurnstileVerifyResult> {
  const testKey = detectTurnstileTestKey(secret);
  if (!secret) return failure(TURNSTILE_ERROR_MISSING_SECRET, testKey);
  // A missing token is rejected without calling out, whatever the secret.
  if (!token) return failure(TURNSTILE_ERROR_MISSING_TOKEN, testKey);

  const body = new URLSearchParams();
  body.set("secret", secret);
  body.set("response", token);
  if (remoteIp) body.set("remoteip", remoteIp);
  if (options.idempotencyKey) body.set("idempotency_key", options.idempotencyKey);

  const doFetch = options.fetch ?? fetch;
  const controller = new AbortController();
  const timeoutMs = options.timeoutMs ?? TURNSTILE_DEFAULT_TIMEOUT_MS;
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    let res: Response;
    try {
      res = await doFetch(options.url ?? TURNSTILE_SITEVERIFY_URL, {
        method: "POST",
        body,
        signal: controller.signal,
      });
    } catch {
      return failure(timedOut ? TURNSTILE_ERROR_TIMEOUT : TURNSTILE_ERROR_NETWORK, testKey);
    }
    if (!res.ok) return failure(TURNSTILE_ERROR_HTTP, testKey);

    let data: SiteverifyBody;
    try {
      const parsed: unknown = await res.json();
      if (parsed === null || typeof parsed !== "object") return failure(TURNSTILE_ERROR_BAD_RESPONSE, testKey);
      data = parsed as SiteverifyBody;
    } catch {
      return failure(timedOut ? TURNSTILE_ERROR_TIMEOUT : TURNSTILE_ERROR_BAD_RESPONSE, testKey);
    }

    const success = data.success === true;
    const codes = Array.isArray(data["error-codes"])
      ? data["error-codes"].filter((c): c is string => typeof c === "string")
      : [];
    const result: TurnstileVerifyResult = {
      success,
      errorCodes: success ? codes : codes.length > 0 ? codes : [TURNSTILE_ERROR_BAD_RESPONSE],
    };
    const challengeTs = optionalString(data.challenge_ts);
    if (challengeTs !== undefined) result.challengeTs = challengeTs;
    const hostname = optionalString(data.hostname);
    if (hostname !== undefined) result.hostname = hostname;
    const action = optionalString(data.action);
    if (action !== undefined) result.action = action;
    const cdata = optionalString(data.cdata);
    if (cdata !== undefined) result.cdata = cdata;
    if (testKey) result.testKey = testKey;
    return result;
  } finally {
    clearTimeout(timer);
  }
}

// verifyTurnstileToken + detectTurnstileTestKey, driven through a stubbed `fetch`.
// The oracle is Cloudflare's siteverify contract
// (https://developers.cloudflare.com/turnstile/get-started/server-side-validation/).
import { describe, expect, test } from "bun:test";
import {
  detectTurnstileTestKey,
  verifyTurnstileToken,
  TURNSTILE_SITEVERIFY_URL,
} from "../src/turnstile.js";

const REAL_SECRET = "0x4AAAAAAAreal-secret";

interface Call { url: string; init: RequestInit }

function stubFetch(answer: (call: Call) => Response | Promise<Response>): { fetch: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const f = (async (url: string | URL | Request, init?: RequestInit) => {
    const call = { url: String(url), init: init ?? {} };
    calls.push(call);
    return answer(call);
  }) as typeof fetch;
  return { fetch: f, calls };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

describe("verifyTurnstileToken", () => {
  test("posts secret, response and remoteip as a form to siteverify, and returns Cloudflare's verdict", async () => {
    const stub = stubFetch(() => json({
      success: true, "error-codes": [], challenge_ts: "2026-12-02T10:00:00Z",
      hostname: "example.com", action: "ask", cdata: "c1",
    }));
    const r = await verifyTurnstileToken(REAL_SECRET, "tok", "203.0.113.9", { fetch: stub.fetch });
    expect(r).toEqual({
      success: true, errorCodes: [], challengeTs: "2026-12-02T10:00:00Z",
      hostname: "example.com", action: "ask", cdata: "c1",
    });
    expect(stub.calls).toHaveLength(1);
    expect(stub.calls[0]!.url).toBe(TURNSTILE_SITEVERIFY_URL);
    expect(stub.calls[0]!.init.method).toBe("POST");
    const body = stub.calls[0]!.init.body as URLSearchParams;
    expect(body.get("secret")).toBe(REAL_SECRET);
    expect(body.get("response")).toBe("tok");
    expect(body.get("remoteip")).toBe("203.0.113.9");
  });

  test("omits remoteip when none is given and sends an idempotency key when one is", async () => {
    const stub = stubFetch(() => json({ success: true }));
    await verifyTurnstileToken(REAL_SECRET, "tok", undefined, { fetch: stub.fetch, idempotencyKey: "k-1" });
    const body = stub.calls[0]!.init.body as URLSearchParams;
    expect(body.has("remoteip")).toBe(false);
    expect(body.get("idempotency_key")).toBe("k-1");
  });

  test("Cloudflare's refusal comes back with its error codes", async () => {
    const stub = stubFetch(() => json({ success: false, "error-codes": ["timeout-or-duplicate"] }));
    const r = await verifyTurnstileToken(REAL_SECRET, "tok", undefined, { fetch: stub.fetch });
    expect(r).toEqual({ success: false, errorCodes: ["timeout-or-duplicate"] });
  });

  test("a missing token is refused without calling out", async () => {
    const stub = stubFetch(() => json({ success: true }));
    for (const t of ["", null, undefined]) {
      const r = await verifyTurnstileToken(REAL_SECRET, t, undefined, { fetch: stub.fetch });
      expect(r).toEqual({ success: false, errorCodes: ["missing-input-response"] });
    }
    expect(stub.calls).toHaveLength(0);
  });

  test("a missing secret is refused without calling out", async () => {
    const stub = stubFetch(() => json({ success: true }));
    const r = await verifyTurnstileToken("", "tok", undefined, { fetch: stub.fetch });
    expect(r).toEqual({ success: false, errorCodes: ["missing-input-secret"] });
    expect(stub.calls).toHaveLength(0);
  });

  test("fails closed on a non-2xx answer", async () => {
    const stub = stubFetch(() => json({ success: true }, 500));
    expect(await verifyTurnstileToken(REAL_SECRET, "tok", undefined, { fetch: stub.fetch }))
      .toEqual({ success: false, errorCodes: ["http-error"] });
  });

  test("fails closed on a body that is not Cloudflare's JSON", async () => {
    for (const res of [new Response("<html>"), json(null), json({ success: "yes" })]) {
      const stub = stubFetch(() => res);
      expect(await verifyTurnstileToken(REAL_SECRET, "tok", undefined, { fetch: stub.fetch }))
        .toEqual({ success: false, errorCodes: ["bad-response"] });
    }
  });

  test("fails closed on a network error, and never throws", async () => {
    const stub = stubFetch(() => { throw new TypeError("connection refused"); });
    expect(await verifyTurnstileToken(REAL_SECRET, "tok", undefined, { fetch: stub.fetch }))
      .toEqual({ success: false, errorCodes: ["network-error"] });
  });

  test("abandons a call that outlives the timeout", async () => {
    const stub = stubFetch(({ init }) => new Promise<Response>((_, reject) => {
      init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    }));
    const started = Date.now();
    const r = await verifyTurnstileToken(REAL_SECRET, "tok", undefined, { fetch: stub.fetch, timeoutMs: 20 });
    expect(r).toEqual({ success: false, errorCodes: ["request-timeout"] });
    expect(Date.now() - started).toBeLessThan(2000);
  });

  test("marks a verdict reached with a test secret", async () => {
    const stub = stubFetch(() => json({ success: true }));
    const r = await verifyTurnstileToken("1x0000000000000000000000000000000AA", "XXXX.DUMMY.TOKEN.XXXX", undefined, { fetch: stub.fetch });
    expect(r.success).toBe(true);
    expect(r.testKey).toEqual({ kind: "secret", behavior: "pass", alwaysPasses: true });
  });
});

describe("detectTurnstileTestKey", () => {
  test("recognises every published site key", () => {
    expect(detectTurnstileTestKey("1x00000000000000000000AA")).toEqual({ kind: "site", behavior: "pass", alwaysPasses: true });
    expect(detectTurnstileTestKey("1x00000000000000000000BB")).toEqual({ kind: "site", behavior: "pass", alwaysPasses: true });
    expect(detectTurnstileTestKey("2x00000000000000000000AB")).toEqual({ kind: "site", behavior: "block", alwaysPasses: false });
    expect(detectTurnstileTestKey("2x00000000000000000000BB")).toEqual({ kind: "site", behavior: "block", alwaysPasses: false });
    expect(detectTurnstileTestKey("3x00000000000000000000FF")).toEqual({ kind: "site", behavior: "challenge", alwaysPasses: false });
  });

  test("recognises every published secret key, ignoring surrounding whitespace", () => {
    expect(detectTurnstileTestKey(" 1x0000000000000000000000000000000AA\n")).toEqual({ kind: "secret", behavior: "pass", alwaysPasses: true });
    expect(detectTurnstileTestKey("2x0000000000000000000000000000000AA")).toEqual({ kind: "secret", behavior: "block", alwaysPasses: false });
    expect(detectTurnstileTestKey("3x0000000000000000000000000000000AA")).toEqual({ kind: "secret", behavior: "spent", alwaysPasses: false });
  });

  test("a real key, an empty value or nothing is not a test key", () => {
    expect(detectTurnstileTestKey("0x4AAAAAAABkMYinukE8nzY")).toBeUndefined();
    expect(detectTurnstileTestKey("")).toBeUndefined();
    expect(detectTurnstileTestKey(undefined)).toBeUndefined();
    expect(detectTurnstileTestKey(null)).toBeUndefined();
  });
});

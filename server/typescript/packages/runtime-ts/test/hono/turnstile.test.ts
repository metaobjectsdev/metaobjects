// The Turnstile Hono middleware (`@metaobjectsdev/runtime-ts/turnstile/hono`), driven through a
// real Hono app with a stubbed siteverify `fetch`.
import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { turnstile, type TurnstileMiddlewareOptions } from "../../src/hono/turnstile.js";

const SECRET = "0x4AAAAAAAreal-secret";

function siteverify(body: unknown, seen: URLSearchParams[] = []): typeof fetch {
  return (async (_url: string | URL | Request, init?: RequestInit) => {
    seen.push(init?.body as URLSearchParams);
    return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  }) as typeof fetch;
}

function app(opts: Partial<TurnstileMiddlewareOptions> & { fetch: typeof fetch }): Hono {
  const a = new Hono();
  a.post("/ask", turnstile({ secret: SECRET, ...opts }), async (c) => {
    const verdict = c.get("turnstile" as never) as { success: boolean } | undefined;
    const type = c.req.header("content-type") ?? "";
    const body = type.includes("json") ? await c.req.json() : null;
    return c.json({ ok: true, verified: verdict?.success ?? false, body });
  });
  return a;
}

describe("turnstile middleware", () => {
  test("admits a request whose header token verifies, passing the visitor IP", async () => {
    const seen: URLSearchParams[] = [];
    const res = await app({ fetch: siteverify({ success: true }, seen) }).request("/ask", {
      method: "POST",
      headers: { "cf-turnstile-response": "tok", "cf-connecting-ip": "203.0.113.9" },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, verified: true, body: null });
    expect(seen[0]!.get("response")).toBe("tok");
    expect(seen[0]!.get("remoteip")).toBe("203.0.113.9");
  });

  test("reads the token from a JSON body and leaves the body readable for the handler", async () => {
    const seen: URLSearchParams[] = [];
    const res = await app({ fetch: siteverify({ success: true }, seen) }).request("/ask", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ question: "why?", "cf-turnstile-response": "tok-json" }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, verified: true, body: { question: "why?", "cf-turnstile-response": "tok-json" } });
    expect(seen[0]!.get("response")).toBe("tok-json");
  });

  test("reads the token from a form body, under a configured field name", async () => {
    const seen: URLSearchParams[] = [];
    const form = new URLSearchParams({ turnstileToken: "tok-form" });
    const res = await app({ fetch: siteverify({ success: true }, seen), field: "turnstileToken" }).request("/ask", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: form.toString(),
    });
    expect(res.status).toBe(200);
    expect(seen[0]!.get("response")).toBe("tok-form");
  });

  test("refuses a request with no token with 403 and the error codes", async () => {
    const res = await app({ fetch: siteverify({ success: true }) }).request("/ask", { method: "POST" });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "turnstile_failed", codes: ["missing-input-response"] });
  });

  test("refuses a token Cloudflare rejects", async () => {
    const res = await app({ fetch: siteverify({ success: false, "error-codes": ["invalid-input-response"] }) })
      .request("/ask", { method: "POST", headers: { "cf-turnstile-response": "bad" } });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "turnstile_failed", codes: ["invalid-input-response"] });
  });

  test("refuses a verified token solved for another action or hostname", async () => {
    const f = siteverify({ success: true, action: "login", hostname: "evil.example" });
    const res = await app({ fetch: f, expectedAction: "ask", expectedHostname: "example.com" })
      .request("/ask", { method: "POST", headers: { "cf-turnstile-response": "tok" } });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "turnstile_failed", codes: ["action-mismatch", "hostname-mismatch"] });
  });

  test("reads the secret per request and fails closed when it is missing", async () => {
    const res = await app({ fetch: siteverify({ success: true }), secret: () => undefined })
      .request("/ask", { method: "POST", headers: { "cf-turnstile-response": "tok" } });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "turnstile_failed", codes: ["missing-input-secret"] });
  });

  test("a custom getToken and onFailure replace the defaults", async () => {
    const res = await app({
      fetch: siteverify({ success: false, "error-codes": ["invalid-input-response"] }),
      getToken: (c) => c.req.query("t"),
      onFailure: (c, r) => c.text(`no: ${r.errorCodes.join(",")}`, 429),
    }).request("/ask?t=x", { method: "POST" });
    expect(res.status).toBe(429);
    expect(await res.text()).toBe("no: invalid-input-response");
  });
});

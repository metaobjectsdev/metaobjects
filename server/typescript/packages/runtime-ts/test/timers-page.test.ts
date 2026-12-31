// Tests for the self-contained timings page (`GET /timers/page`) on Fastify and Hono:
//   - Opt-in separate mounts; unregistered when keyEnv is unset or empty.
//   - Security headers (strict SHA-256 CSP, X-Frame-Options, Referrer-Policy, Cache-Control).
//   - Empty HTML document before key; wrong key says "Not found" and nothing more; key kept in
//     memory only (never URL, cookies, or storage) and never accepted from query params.
//   - Right key loads timings, computes share from totalMs across all rows, sorts by any column
//     (share of time first) via real <button> headers, and Refresh never resets counters.
//   - Fixed color rules at exact limits (red > 5% fail, yellow p95 > 1 s or 1–5% fail, grey = 0
//     calls, plain otherwise; never green or "healthy").
//   - Every name/kind rendered as text, never HTML (verified with <script> and <img> payloads).

import { describe, expect, test } from "bun:test";
import Fastify, { type FastifyInstance } from "fastify";
import { Hono } from "hono";
import { JSDOM } from "jsdom";
import { TimerRegistry } from "../src/timers.js";
import {
  TIMERS_PAGE_CONTENT_TYPE,
  TIMERS_PAGE_HTML,
  TIMERS_PAGE_ROUTE_PATH,
} from "../src/timers-page.js";
import { mountTimersRoute, mountTimersPageRoute } from "../src/fastify/index.js";
import { mountTimersRouteHono, mountTimersPageRouteHono } from "../src/hono/index.js";

const TEST_KEY = "test-timers-page-key-99";
const TEST_ENV = { TIMERS_KEY: TEST_KEY };
const FIXED_START = Date.UTC(2026, 11, 27, 12, 4, 0);
const FIXED_NOW = Date.UTC(2026, 11, 27, 14, 0, 0);

function makeSeededRegistry(): TimerRegistry {
  const origNow = Date.now;
  try {
    Date.now = () => FIXED_START;
    const reg = new TimerRegistry();
    Date.now = () => FIXED_NOW - 60_000;
    // Slow (p95 > 1000 ms), low fail (0.2%): yellow
    for (let i = 0; i < 475; i++) reg.record("quillhaven::parcels::ShipmentView", "list", 210, i === 0);
    for (let i = 0; i < 25; i++) reg.record("quillhaven::parcels::ShipmentView", "list", 1900, false);
    // Normal: plain
    for (let i = 0; i < 100; i++) reg.record("quillhaven::parcels::Shipment", "create", 88, false);
    // Failing (>5%): red (10% failed)
    for (let i = 0; i < 90; i++) reg.record("quillhaven::rates::Rates", "rateLookup", 410, false);
    for (let i = 0; i < 10; i++) reg.record("quillhaven::rates::Rates", "rateLookup", 1200, true);
    return reg;
  } finally {
    Date.now = origNow;
  }
}

async function sha256Base64(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  let bin = "";
  for (const b of new Uint8Array(digest)) bin += String.fromCharCode(b);
  return btoa(bin);
}

async function flushUi(): Promise<void> {
  for (let i = 0; i < 12; i++) await new Promise((r) => setTimeout(r, 5));
}

interface MountedHost {
  fetchText(path: string, headers?: Record<string, string>): Promise<{ status: number; headers: Record<string, string>; body: string }>;
  close(): Promise<void>;
}

function fastifyHost(app: FastifyInstance): MountedHost {
  return {
    async fetchText(path, headers) {
      const res = await app.inject(headers ? { method: "GET", url: path, headers } : { method: "GET", url: path });
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(res.headers)) {
        if (typeof v === "string") out[k.toLowerCase()] = v;
        else if (Array.isArray(v)) out[k.toLowerCase()] = v.join(", ");
      }
      return { status: res.statusCode, headers: out, body: res.body };
    },
    async close() { await app.close(); },
  };
}

function honoHost(app: Hono): MountedHost {
  return {
    async fetchText(path, headers) {
      const res = await app.request(path, headers ? { headers } : undefined);
      const out: Record<string, string> = {};
      res.headers.forEach((v, k) => { out[k.toLowerCase()] = v; });
      return { status: res.status, headers: out, body: await res.text() };
    },
    async close() {},
  };
}

interface OpenPageResult {
  dom: JSDOM;
  requests: Array<{ url: string; headers: Record<string, string> }>;
}

async function openPageInDom(host: MountedHost, pageUrl: string): Promise<OpenPageResult> {
  const pageRes = await host.fetchText(pageUrl);
  expect(pageRes.status).toBe(200);
  const requests: Array<{ url: string; headers: Record<string, string> }> = [];
  const dom = new JSDOM(pageRes.body, {
    url: `http://localhost${pageUrl}`,
    runScripts: "dangerously",
    beforeParse(win: typeof globalThis) {
      win.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        const parsed = new URL(rawUrl, `http://localhost${pageUrl}`);
        const reqPath = parsed.pathname + parsed.search;
        const hdrs: Record<string, string> = {};
        if (init?.headers && typeof init.headers === "object") {
          for (const [k, v] of Object.entries(init.headers as Record<string, string>)) hdrs[k.toLowerCase()] = v;
        }
        requests.push({ url: reqPath, headers: hdrs });
        const res = await host.fetchText(reqPath, hdrs);
        return {
          ok: res.status >= 200 && res.status < 300,
          status: res.status,
          text: async () => res.body,
          json: async () => JSON.parse(res.body),
        } as unknown as Response;
      }) as typeof win.fetch;
    },
  });
  return { dom, requests };
}

function submitKey(dom: JSDOM, key: string): void {
  const doc = dom.window.document;
  const input = doc.getElementById("key-in") as HTMLInputElement;
  const form = doc.getElementById("gate-form") as HTMLFormElement;
  input.value = key;
  form.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }));
}

describe("timers page route mounting and headers (Fastify and Hono)", () => {
  test("path constant sits at /timers/page and HTML is self-contained with no data or external URLs", () => {
    expect(TIMERS_PAGE_ROUTE_PATH).toBe("/timers/page");
    const withoutSvgNs = TIMERS_PAGE_HTML.replaceAll("http://www.w3.org/2000/svg", "");
    expect(withoutSvgNs).not.toMatch(/https?:\/\//i);
    expect(TIMERS_PAGE_HTML).not.toMatch(/<link\b|<img\b|@font-face|url\(/i);
  });

  test("off unless called; with keyEnv unset or empty, neither /timers nor /timers/page is registered", async () => {
    const fOnly = Fastify();
    mountTimersRoute({ fastify: fOnly, keyEnv: "TIMERS_KEY", env: TEST_ENV, registry: makeSeededRegistry() });
    expect((await fOnly.inject({ method: "GET", url: "/timers/page" })).statusCode).toBe(404);
    await fOnly.close();

    const hOnly = new Hono();
    mountTimersRouteHono({ app: hOnly, keyEnv: "TIMERS_KEY", env: TEST_ENV, registry: makeSeededRegistry() });
    expect((await hOnly.request("/timers/page")).status).toBe(404);

    for (const env of [{}, { TIMERS_KEY: "" }] as const) {
      const fApp = Fastify();
      mountTimersRoute({ fastify: fApp, keyEnv: "TIMERS_KEY", env, registry: makeSeededRegistry() });
      mountTimersPageRoute({ fastify: fApp, keyEnv: "TIMERS_KEY", env });
      expect((await fApp.inject({ method: "GET", url: "/timers" })).statusCode).toBe(404);
      expect((await fApp.inject({ method: "GET", url: "/timers/page" })).statusCode).toBe(404);
      expect(fApp.printRoutes()).not.toContain("/timers");
      await fApp.close();

      const hApp = new Hono();
      mountTimersRouteHono({ app: hApp, keyEnv: "TIMERS_KEY", env, registry: makeSeededRegistry() });
      mountTimersPageRouteHono({ app: hApp, keyEnv: "TIMERS_KEY", env });
      expect((await hApp.request("/timers")).status).toBe(404);
      expect((await hApp.request("/timers/page")).status).toBe(404);
    }
  });

  test("Fastify and Hono send strict SHA-256 CSP, DENY framing, no-referrer, no-store, and empty HTML", async () => {
    const reg = makeSeededRegistry();
    const fApp = Fastify();
    mountTimersPageRoute({ fastify: fApp, keyEnv: "TIMERS_KEY", env: TEST_ENV, prefix: "/ops" });
    const hApp = new Hono();
    mountTimersPageRouteHono({ app: hApp, keyEnv: "TIMERS_KEY", env: TEST_ENV, prefix: "/ops" });

    const hosts = [
      ["Fastify", fastifyHost(fApp)],
      ["Hono", honoHost(hApp)],
    ] as const;

    try {
      for (const [label, host] of hosts) {
        const res = await host.fetchText("/ops/timers/page");
        expect(res.status, label).toBe(200);
        expect(res.headers["content-type"], label).toBe(TIMERS_PAGE_CONTENT_TYPE);
        expect(res.headers["x-frame-options"], label).toBe("DENY");
        expect(res.headers["referrer-policy"], label).toBe("no-referrer");
        expect(res.headers["cache-control"], label).toBe("no-store");
        expect(res.headers["x-content-type-options"], label).toBe("nosniff");

        const csp = res.headers["content-security-policy"] ?? "";
        const styleBlock = /<style>([\s\S]*?)<\/style>/.exec(res.body)?.[1];
        const scriptBlock = /<script>([\s\S]*?)<\/script>/.exec(res.body)?.[1];
        expect(styleBlock, label).toBeDefined();
        expect(scriptBlock, label).toBeDefined();
        const styleHash = await sha256Base64(styleBlock!);
        const scriptHash = await sha256Base64(scriptBlock!);

        expect(csp, label).toContain("default-src 'none'");
        expect(csp, label).toContain(`script-src 'sha256-${scriptHash}'`);
        expect(csp, label).toContain(`style-src 'sha256-${styleHash}'`);
        expect(csp, label).toContain("connect-src 'self'");
        expect(csp, label).toContain("frame-ancestors 'none'");
        expect(csp, label).toContain("form-action 'none'");
        expect(csp, label).toContain("base-uri 'none'");
        expect(csp, label).not.toContain("unsafe-inline");
        expect(csp, label).not.toContain("unsafe-eval");

        // Document carries no names, numbers, or secret from the registry
        expect(res.body, label).not.toContain("ShipmentView");
        expect(res.body, label).not.toContain("rateLookup");
        expect(res.body, label).not.toContain(TEST_KEY);
        expect(reg.snapshot().length).toBe(3);
      }
    } finally {
      await fApp.close();
    }
  });
});

describe("timers page interactive behavior on Fastify and Hono", () => {
  for (const hostKind of ["Fastify", "Hono"] as const) {
    test(`${hostKind}: wrong key says "Not found"; right key unlocks, keeps key in memory only, ignores query key, Refresh never resets`, async () => {
      const reg = makeSeededRegistry();
      const known = [{ name: "quillhaven::parcels::CustomsForm", kind: "export" }];
      let host: MountedHost;
      if (hostKind === "Fastify") {
        const app = Fastify();
        mountTimersRoute({ fastify: app, keyEnv: "TIMERS_KEY", env: TEST_ENV, prefix: "/api", registry: reg, known, copyId: "7c1e", now: () => FIXED_NOW });
        mountTimersPageRoute({ fastify: app, keyEnv: "TIMERS_KEY", env: TEST_ENV, prefix: "/api" });
        host = fastifyHost(app);
      } else {
        const app = new Hono();
        mountTimersRouteHono({ app, keyEnv: "TIMERS_KEY", env: TEST_ENV, prefix: "/api", registry: reg, known, copyId: "7c1e", now: () => FIXED_NOW });
        mountTimersPageRouteHono({ app, keyEnv: "TIMERS_KEY", env: TEST_ENV, prefix: "/api" });
        host = honoHost(app);
      }

      try {
        // Opening with ?key=<valid> must NEVER accept the key as a query value
        const { dom, requests } = await openPageInDom(host, `/api/timers/page?key=${TEST_KEY}`);
        await flushUi();
        const doc = dom.window.document;
        expect(requests).toHaveLength(0);
        expect((doc.getElementById("gate") as HTMLElement).hidden).toBe(false);
        expect((doc.getElementById("view") as HTMLElement).hidden).toBe(true);

        // Wrong key shows "Not found" and nothing more
        submitKey(dom, "wrong-key");
        await flushUi();
        expect(doc.getElementById("gate-err")!.textContent).toBe("Not found");
        expect((doc.getElementById("view") as HTMLElement).hidden).toBe(true);
        expect(doc.querySelectorAll("#rows tr")).toHaveLength(0);

        // Right key sends Bearer header (never in URL), unlocks view in one request, clears input, shows start time
        requests.length = 0;
        submitKey(dom, TEST_KEY);
        await flushUi();
        expect(requests).toHaveLength(1);
        expect(requests[0]!.url).not.toContain(TEST_KEY);
        expect(requests[0]!.headers["authorization"]).toBe(`Bearer ${TEST_KEY}`);
        expect(requests[0]!.headers["accept"]).toBe("application/vnd.metaobjects.timers+json");
        expect((doc.getElementById("gate") as HTMLElement).hidden).toBe(true);
        expect((doc.getElementById("view") as HTMLElement).hidden).toBe(false);
        expect((doc.getElementById("key-in") as HTMLInputElement).value).toBe("");
        expect(doc.cookie).toBe("");
        expect(dom.window.localStorage.length).toBe(0);
        expect(dom.window.sessionStorage.length).toBe(0);
        expect(doc.getElementById("summary")!.textContent).toContain("Since 2026-12-27 12:04 UTC (process start)");

        // Default sort is Share of time descending; zero row hidden by default
        const rows1 = Array.from(doc.querySelectorAll("#rows tr"));
        expect(rows1).toHaveLength(3);
        expect(rows1[0]!.querySelector(".nm")!.textContent).toBe("quillhaven::parcels::ShipmentView");
        expect(rows1[1]!.querySelector(".nm")!.textContent).toBe("quillhaven::rates::Rates");
        expect(rows1[2]!.querySelector(".nm")!.textContent).toBe("quillhaven::parcels::Shipment");

        // Share of time stays computed from totalMs over ALL rows when filtered by Find
        const initialShipmentShare = rows1[2]!.querySelector(".share-pct")!.textContent;
        const findIn = doc.getElementById("find") as HTMLInputElement;
        findIn.value = "Shipment,";
        findIn.dispatchEvent(new dom.window.Event("input"));
        findIn.value = "create";
        findIn.dispatchEvent(new dom.window.Event("input"));
        const filteredRows = Array.from(doc.querySelectorAll("#rows tr"));
        expect(filteredRows).toHaveLength(1);
        expect(filteredRows[0]!.querySelector(".share-pct")!.textContent).toBe(initialShipmentShare);
        expect(initialShipmentShare).not.toBe("100%");
        findIn.value = "";
        findIn.dispatchEvent(new dom.window.Event("input"));

        // Sortable headers are real <button> elements and sort by every column
        const sortBtns = Array.from(doc.querySelectorAll("thead th button")) as HTMLButtonElement[];
        expect(sortBtns).toHaveLength(7);
        for (const btn of sortBtns) {
          btn.click();
          const firstDir = btn.parentElement!.getAttribute("aria-sort");
          expect(firstDir === "ascending" || firstDir === "descending").toBe(true);
          btn.click();
          const secondDir = btn.parentElement!.getAttribute("aria-sort");
          expect(secondDir).toBe(firstDir === "ascending" ? "descending" : "ascending");
        }
        const nameBtn = doc.querySelector('thead button[data-col="name"]') as HTMLButtonElement;
        nameBtn.click();
        expect(nameBtn.parentElement!.getAttribute("aria-sort")).toBe("ascending");
        expect(doc.querySelector("#rows tr .nm")!.textContent).toBe("quillhaven::parcels::Shipment");
        // Return to share descending
        const shareBtn = doc.querySelector('thead button[data-col="share"]') as HTMLButtonElement;
        shareBtn.click();

        // Reading twice via Refresh sends one request and changes no number in the DOM or registry
        const beforeSnap = reg.snapshot().map(({ name, kind, calls, failed, totalMs, p50Ms, p95Ms, maxMs }) => ({
          name, kind, calls, failed, totalMs, p50Ms, p95Ms, maxMs,
        }));
        const beforeText = doc.getElementById("rows")!.textContent;
        requests.length = 0;
        (doc.getElementById("refresh") as HTMLButtonElement).click();
        await flushUi();
        expect(requests).toHaveLength(1);
        expect(requests[0]!.headers["accept"]).toBe("application/vnd.metaobjects.timers+json");
        const afterSnap = reg.snapshot().map(({ name, kind, calls, failed, totalMs, p50Ms, p95Ms, maxMs }) => ({
          name, kind, calls, failed, totalMs, p50Ms, p95Ms, maxMs,
        }));
        expect(afterSnap).toEqual(beforeSnap);
        expect(doc.getElementById("rows")!.textContent).toBe(beforeText);

        dom.window.close();
      } finally {
        await host.close();
      }
    });
  }

  test("color rules at exact limits, zero row is grey (never green), and script-tag name is rendered as text only", async () => {
    const reg = new TimerRegistry();
    // Exact limit: p95 = 1000 ms (not over 1 s) and 0% failed -> plain (no color, no word)
    for (let i = 0; i < 100; i++) reg.record("acme::limits::AtOneSecond", "op", 1000, false);
    // Just over 1 s: p95 = 1001 ms > 1000 ms -> yellow (Slow)
    for (let i = 0; i < 100; i++) reg.record("acme::limits::OverOneSecond", "op", 1001, false);
    // 0.9% failed (9 / 1000) -> plain (under 1%)
    for (let i = 0; i < 1000; i++) reg.record("acme::limits::Fail09Pct", "op", 20, i < 9);
    // Exact 1.0% failed (1 / 100) -> yellow (Failing)
    for (let i = 0; i < 100; i++) reg.record("acme::limits::Fail1Pct", "op", 20, i === 0);
    // Exact 5.0% failed (5 / 100) -> yellow (Failing, not red)
    for (let i = 0; i < 100; i++) reg.record("acme::limits::Fail5Pct", "op", 20, i < 5);
    // 5.1% failed (51 / 1000) -> red (Failing)
    for (let i = 0; i < 1000; i++) reg.record("acme::limits::Fail51Pct", "op", 20, i < 51);
    // 1–5% failed AND slow -> yellow (Slow, failing)
    for (let i = 0; i < 100; i++) reg.record("acme::limits::SlowAndFail2Pct", "op", 1500, i < 2);
    // >5% failed AND slow -> red wins over yellow
    for (let i = 0; i < 100; i++) reg.record("acme::limits::FailAndSlow", "op", 1500, i < 6);
    // 0.96% and 5.0025% failed must not print as the 1% and 5% limits
    for (let i = 0; i < 2500; i++) reg.record("acme::limits::Fail096Pct", "op", 20, i < 24);
    for (let i = 0; i < 40000; i++) reg.record("acme::limits::Fail50025Pct", "op", 20, i < 2001);
    // XSS payload in name and kind
    const xssName = '<script>window.__xss=1</script>';
    const xssKind = '<img src=x onerror="window.__xss=2">';
    reg.record(xssName, xssKind, 50, false);

    const known = [{ name: "acme::limits::ZeroRow", kind: "export" }];
    const app = Fastify();
    mountTimersRoute({ fastify: app, keyEnv: "TIMERS_KEY", env: TEST_ENV, registry: reg, known });
    mountTimersPageRoute({ fastify: app, keyEnv: "TIMERS_KEY", env: TEST_ENV });
    const host = fastifyHost(app);

    try {
      const { dom } = await openPageInDom(host, "/timers/page");
      submitKey(dom, TEST_KEY);
      await flushUi();
      const doc = dom.window.document;

      // Enable zero rows so ZeroRow appears
      const zerosIn = doc.getElementById("zeros") as HTMLInputElement;
      zerosIn.checked = true;
      zerosIn.dispatchEvent(new dom.window.Event("change"));

      const rowByName = (name: string): HTMLTableRowElement => {
        const match = Array.from(doc.querySelectorAll("#rows tr")).find(
          (tr) => tr.querySelector(".nm")?.textContent === name,
        );
        expect(match, name).toBeDefined();
        return match as HTMLTableRowElement;
      };

      // Plain rows: no color class, no badge; rendered document never says "healthy"
      expect(doc.body.textContent?.toLowerCase()).not.toContain("healthy");
      for (const plain of ["acme::limits::AtOneSecond", "acme::limits::Fail09Pct"]) {
        const tr = rowByName(plain);
        expect(tr.className, plain).toBe("");
        expect(tr.querySelector(".mark"), plain).toBeNull();
      }

      // Printed numbers stay on the same side of each limit as the row's status
      const cellText = (name: string, col: number) => rowByName(name).querySelectorAll("td")[col]!.textContent;
      expect(cellText("acme::limits::AtOneSecond", 3)).toBe("1 s");
      expect(cellText("acme::limits::OverOneSecond", 3)).toBe("1001 ms ▲");
      expect(cellText("acme::limits::Fail096Pct", 5)).toBe("0.9%");
      expect(cellText("acme::limits::Fail50025Pct", 5)).toBe("5.01% !");

      // Yellow rows with sign + word
      const slow = rowByName("acme::limits::OverOneSecond");
      expect(slow.className).toBe("row-yellow");
      expect(slow.querySelector(".mark-yellow")?.textContent).toBe("▲ Slow");

      const f1 = rowByName("acme::limits::Fail1Pct");
      expect(f1.className).toBe("row-yellow");
      expect(f1.querySelector(".mark-yellow")?.textContent).toBe("▲ Failing");

      const f5 = rowByName("acme::limits::Fail5Pct");
      expect(f5.className).toBe("row-yellow");
      expect(f5.querySelector(".mark-yellow")?.textContent).toBe("▲ Failing");

      const slowFail = rowByName("acme::limits::SlowAndFail2Pct");
      expect(slowFail.className).toBe("row-yellow");
      expect(slowFail.querySelector(".mark-yellow")?.textContent).toBe("▲ Slow, failing");

      // Red rows with sign + word
      const f51 = rowByName("acme::limits::Fail51Pct");
      expect(f51.className).toBe("row-red");
      expect(f51.querySelector(".mark-red")?.textContent).toBe("! Failing");

      const redSlow = rowByName("acme::limits::FailAndSlow");
      expect(redSlow.className).toBe("row-red");
      expect(redSlow.querySelector(".mark-red")?.textContent).toBe("! Failing");

      // Zero row is grey with sign + word, never green
      const zero = rowByName("acme::limits::ZeroRow");
      expect(zero.className).toBe("row-zero");
      expect(zero.querySelector(".mark-zero")?.textContent).toBe("○ No calls");
      const zeroCells = Array.from(zero.querySelectorAll("td")).map((td) => td.textContent);
      expect(zeroCells[1]).toBe("0");
      expect(zeroCells[2]).toBe("–");
      expect(zeroCells[3]).toBe("–");
      expect(zeroCells[4]).toBe("–");
      expect(zeroCells[5]).toBe("–");
      expect(zeroCells[6]).toBe("0%");

      // XSS payload rendered strictly as text, never executed or parsed as HTML
      expect((dom.window as unknown as { __xss?: unknown }).__xss).toBeUndefined();
      expect(doc.querySelectorAll("#rows script, #rows img")).toHaveLength(0);
      const xssRow = rowByName(xssName);
      expect(xssRow.querySelector(".nm")?.textContent).toBe(xssName);
      expect(xssRow.querySelector(".kd")?.textContent).toBe(xssKind);

      // Row count selector limits displayed rows while preserving grand-total share
      const limitIn = doc.getElementById("limit") as HTMLSelectElement;
      const opt = doc.createElement("option");
      opt.value = "2";
      opt.textContent = "2";
      limitIn.appendChild(opt);
      limitIn.value = "2";
      limitIn.dispatchEvent(new dom.window.Event("change"));
      expect(doc.querySelectorAll("#rows tr")).toHaveLength(2);

      dom.window.close();
    } finally {
      await host.close();
    }
  });

  test("failed open and failed Refresh show retry error without locking out or clearing rows; 401/404 locks with Not found", async () => {
    const reg = makeSeededRegistry();
    const app = Fastify();
    mountTimersRoute({ fastify: app, keyEnv: "TIMERS_KEY", env: TEST_ENV, registry: reg, copyId: "7c1e", now: () => FIXED_NOW });
    mountTimersPageRoute({ fastify: app, keyEnv: "TIMERS_KEY", env: TEST_ENV });
    const realHost = fastifyHost(app);

    let fault: "none" | "500" | "network" | "bad-json" | "401" = "500";
    const faultyHost: MountedHost = {
      async fetchText(path, headers) {
        if (path.startsWith("/timers?")) {
          if (fault === "500") return { status: 500, headers: {}, body: "internal error" };
          if (fault === "network") throw new Error("connection dropped");
          if (fault === "bad-json") return { status: 200, headers: { "content-type": "application/json" }, body: "{not-json" };
          if (fault === "401") return { status: 401, headers: {}, body: "unauthorized" };
        }
        return realHost.fetchText(path, headers);
      },
      async close() { await realHost.close(); },
    };

    try {
      const { dom } = await openPageInDom(faultyHost, "/timers/page");
      const doc = dom.window.document;

      // Failed open (500, network drop, bad JSON) keeps key form and shows retry message, not "Not found"
      for (const mode of ["500", "network", "bad-json"] as const) {
        fault = mode;
        submitKey(dom, TEST_KEY);
        await flushUi();
        expect((doc.getElementById("gate") as HTMLElement).hidden, mode).toBe(false);
        expect((doc.getElementById("view") as HTMLElement).hidden, mode).toBe(true);
        expect(doc.getElementById("gate-err")!.textContent, mode).toBe("Could not read the timings. Try again.");
      }

      // 401 on open says "Not found"
      fault = "401";
      submitKey(dom, TEST_KEY);
      await flushUi();
      expect(doc.getElementById("gate-err")!.textContent).toBe("Not found");

      // Normal open succeeds
      fault = "none";
      submitKey(dom, TEST_KEY);
      await flushUi();
      expect((doc.getElementById("view") as HTMLElement).hidden).toBe(false);
      expect(doc.getElementById("view-err")!.textContent).toBe("");
      const initialRowsText = doc.getElementById("rows")!.textContent;
      expect(doc.querySelectorAll("#rows tr")).toHaveLength(3);

      // Failed Refresh (500, network drop, bad JSON) keeps rows and key in memory and shows error beside summary
      for (const mode of ["500", "network", "bad-json"] as const) {
        fault = mode;
        (doc.getElementById("refresh") as HTMLButtonElement).click();
        await flushUi();
        expect((doc.getElementById("view") as HTMLElement).hidden, mode).toBe(false);
        expect((doc.getElementById("gate") as HTMLElement).hidden, mode).toBe(true);
        expect(doc.getElementById("rows")!.textContent, mode).toBe(initialRowsText);
        expect(doc.getElementById("view-err")!.textContent, mode).toBe("Could not read the timings. Try again.");
      }

      // Subsequent Refresh succeeds using the key still kept in memory and clears the inline error
      fault = "none";
      (doc.getElementById("refresh") as HTMLButtonElement).click();
      await flushUi();
      expect(doc.getElementById("view-err")!.textContent).toBe("");
      expect(doc.getElementById("rows")!.textContent).toBe(initialRowsText);

      // 401 on Refresh locks out and says "Not found"
      fault = "401";
      (doc.getElementById("refresh") as HTMLButtonElement).click();
      await flushUi();
      expect((doc.getElementById("gate") as HTMLElement).hidden).toBe(false);
      expect((doc.getElementById("view") as HTMLElement).hidden).toBe(true);
      expect(doc.getElementById("gate-err")!.textContent).toBe("Not found");
      expect(doc.querySelectorAll("#rows tr")).toHaveLength(0);

      dom.window.close();
    } finally {
      await faultyHost.close();
    }
  });

  test("timersPageResponse fails clearly when Web Crypto SubtleCrypto is unavailable", async () => {
    const { timersPageResponse } = await import("../src/timers-page.js");
    const origDesc = Object.getOwnPropertyDescriptor(globalThis, "crypto");
    try {
      Object.defineProperty(globalThis, "crypto", { value: {}, configurable: true, writable: true });
      await expect(timersPageResponse()).rejects.toThrow("SubtleCrypto");
    } finally {
      if (origDesc) Object.defineProperty(globalThis, "crypto", origDesc);
    }
  });

  test("dark-mode share bar track has at least 3:1 contrast against every row background and light mode stays unchanged", () => {
    const lum = (hex: string): number => {
      const [r, g, b] = [1, 3, 5]
        .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
        .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };
    const contrast = (a: string, b: string): number => {
      const la = lum(a);
      const lb = lum(b);
      return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
    };
    const cssVar = (block: string, name: string): string => {
      const m = new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})\\b`).exec(block);
      expect(m, `--${name}`).not.toBeNull();
      return m![1]!;
    };

    const lightBlock = /:root\s*\{([\s\S]*?)\}/.exec(TIMERS_PAGE_HTML)?.[1];
    const darkBlock = /@media\s*\(prefers-color-scheme:\s*dark\)\s*\{\s*:root\s*\{([\s\S]*?)\}\s*\}/.exec(TIMERS_PAGE_HTML)?.[1];
    expect(lightBlock).toBeDefined();
    expect(darkBlock).toBeDefined();

    // Light mode stays unchanged.
    expect(cssVar(lightBlock!, "bar-track")).toBe("#E6ECF7");
    expect(cssVar(lightBlock!, "bar")).toBe("#2F4F8C");

    // Dark mode empty share bar track meets >= 3:1 against every row background, and filled bar stands out against it.
    const darkTrack = cssVar(darkBlock!, "bar-track");
    const darkBar = cssVar(darkBlock!, "bar");
    for (const bgVar of ["raised", "wrong-tint", "look-tint", "unknown-tint"] as const) {
      const ratio = contrast(darkTrack, cssVar(darkBlock!, bgVar));
      expect(ratio, `--bar-track (${darkTrack}) vs --${bgVar}`).toBeGreaterThanOrEqual(3);
    }
    expect(contrast(darkBar, darkTrack), `--bar (${darkBar}) vs --bar-track (${darkTrack})`).toBeGreaterThanOrEqual(3);
  });
});

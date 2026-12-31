// Tests for the `timers` library TypeScript answering code:
//   - Key guard (`timers.read`): unset => unregistered, wrong key => byte-for-byte 404, never logs key.
//   - Five filters (`includeZero`, `slowerThanMs`, `minCalls`, `changedSince`, `top`) and 400 errors.
//   - Compact text default and JSON via `Accept`.
//   - Reading never resets counters; works with hand-written `timed()` calls alone.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import Fastify from "fastify";
import { Hono } from "hono";
import { TimerRegistry } from "../src/timers.js";
import {
  DEFAULT_TIMERS_TOP,
  TIMERS_ENVELOPE_CONTENT_TYPE,
  TIMERS_JSON_CONTENT_TYPE,
  TIMERS_READ_PERMISSION,
  TIMERS_TEXT_CONTENT_TYPE,
  createTimersGuard,
  formatTimersEnvelope,
  formatTimersText,
  negotiateTimersFormat,
  parseTimerQuestion,
  parseTimerQuestionFromQuery,
  queryTimers,
  wantsTimersJson,
} from "../src/timers-endpoint.js";
import { mountTimersRoute } from "../src/fastify/index.js";
import { mountTimersRouteHono } from "../src/hono/index.js";

const TEST_KEY = "test-timers-secret-key-42";
const TEST_ENV = { TIMERS_KEY: TEST_KEY };
const AUTH = { authorization: `Bearer ${TEST_KEY}` };

function seedRegistry(): TimerRegistry {
  const reg = new TimerRegistry();
  // Slowest share: ShipmentView list (p95 ~ 1900, 10 calls)
  for (let i = 0; i < 9; i++) reg.record("acme::parcels::ShipmentView", "list", 210, i === 0);
  reg.record("acme::parcels::ShipmentView", "list", 1900, false);

  // Medium share: Shipment create (p95 ~ 240, 5 calls)
  for (let i = 0; i < 4; i++) reg.record("acme::parcels::Shipment", "create", 88, false);
  reg.record("acme::parcels::Shipment", "create", 240, true);

  // Hand-written timed operation: Rates rateLookup (p95 ~ 1200, 2 calls)
  reg.record("acme::rates::Rates", "rateLookup", 410, false);
  reg.record("acme::rates::Rates", "rateLookup", 1200, true);

  return reg;
}

describe("createTimersGuard (timers.read)", () => {
  test("disabled when secret env var is unset or empty", async () => {
    const unset = createTimersGuard({ keyEnv: "TIMERS_KEY", env: {} });
    expect(unset.enabled).toBe(false);
    expect(unset.permission).toBe(TIMERS_READ_PERMISSION);
    expect(await unset.verifyKey(TEST_KEY)).toBe(false);
    expect(await unset.verifyHeader(`Bearer ${TEST_KEY}`)).toBe(false);
    expect(await unset.allows("timers.read", TEST_KEY)).toBe(false);

    const empty = createTimersGuard({ keyEnv: "TIMERS_KEY", env: { TIMERS_KEY: "" } });
    expect(empty.enabled).toBe(false);
    expect(await empty.verifyKey("")).toBe(false);
  });

  test("verifies matching key, rejects wrong key and wrong permission, never exposes key", async () => {
    const guard = createTimersGuard({ keyEnv: "TIMERS_KEY", env: TEST_ENV });
    expect(guard.enabled).toBe(true);
    expect(await guard.verifyKey(TEST_KEY)).toBe(true);
    expect(await guard.verifyKey("wrong")).toBe(false);
    expect(await guard.verifyKey(`${TEST_KEY}x`)).toBe(false);
    expect(await guard.verifyKey(undefined)).toBe(false);

    expect(await guard.verifyHeader(`Bearer ${TEST_KEY}`)).toBe(true);
    expect(await guard.verifyHeader(`bearer ${TEST_KEY}`)).toBe(true);
    expect(await guard.verifyHeader(`Basic ${TEST_KEY}`)).toBe(false);
    expect(await guard.verifyHeader(TEST_KEY)).toBe(false);
    expect(await guard.verifyHeader([`Bearer ${TEST_KEY}`])).toBe(false);

    expect(await guard.allows("timers.read", TEST_KEY)).toBe(true);
    expect(await guard.allows("timers.read", { token: TEST_KEY })).toBe(true);
    expect(await guard.allows("timers.read", { authorization: `Bearer ${TEST_KEY}` })).toBe(true);
    expect(await guard.allows("other.read", TEST_KEY)).toBe(false);
    expect(await guard.allows("timers.read", { token: "wrong" })).toBe(false);
    expect(await guard.allows("timers.read", undefined)).toBe(false);

    // Key is never serialized on the guard object
    expect(JSON.stringify(guard)).not.toContain(TEST_KEY);
  });
});

describe("Fastify mountTimersRoute: key gating and byte-for-byte 404", () => {
  test("without key set, /timers is not registered", async () => {
    const app = Fastify();
    mountTimersRoute({ fastify: app, keyEnv: "TIMERS_KEY", env: {}, registry: seedRegistry() });

    const missing = await app.inject({ method: "GET", url: "/timers", headers: AUTH });
    expect(missing.statusCode).toBe(404);
    expect(app.printRoutes()).not.toContain("/timers");
    await app.close();
  });

  test("wrong or missing key gets byte-for-byte the same 404 as an unregistered route", async () => {
    const unregistered = Fastify();
    const guarded = Fastify();
    mountTimersRoute({ fastify: guarded, keyEnv: "TIMERS_KEY", env: TEST_ENV, registry: seedRegistry() });

    const baseline = await unregistered.inject({ method: "GET", url: "/timers" });
    const noHeader = await guarded.inject({ method: "GET", url: "/timers" });
    const wrongKey = await guarded.inject({ method: "GET", url: "/timers", headers: { authorization: "Bearer nope" } });
    // Even with a malformed filter query, a wrong key must answer 404 (not 400)
    const wrongWithBadQuery = await guarded.inject({
      method: "GET",
      url: "/timers?top=bad",
      headers: { authorization: "Bearer nope" },
    });
    const baselineBadQuery = await unregistered.inject({ method: "GET", url: "/timers?top=bad" });

    for (const res of [noHeader, wrongKey]) {
      expect(res.statusCode).toBe(404);
      expect(res.statusCode).toBe(baseline.statusCode);
      expect(res.headers["content-type"]).toBe(baseline.headers["content-type"]);
      expect(res.body).toBe(baseline.body);
    }
    expect(wrongWithBadQuery.statusCode).toBe(404);
    expect(wrongWithBadQuery.body).toBe(baselineBadQuery.body);

    await unregistered.close();
    await guarded.close();
  });

  test("custom 404 handler produces byte-for-byte identical response to any unknown address", async () => {
    const app = Fastify();
    app.setNotFoundHandler((_req, reply) => reply.code(404).send({ error: "not_found" }));
    mountTimersRoute({ fastify: app, keyEnv: "TIMERS_KEY", env: TEST_ENV, registry: seedRegistry() });

    const unknown = await app.inject({ method: "GET", url: "/does-not-exist" });
    const wrongKey = await app.inject({ method: "GET", url: "/timers", headers: { authorization: "Bearer wrong" } });

    expect(wrongKey.statusCode).toBe(unknown.statusCode);
    expect(wrongKey.headers["content-type"]).toBe(unknown.headers["content-type"]);
    expect(wrongKey.body).toBe(unknown.body);
    await app.close();
  });
});

describe("Hono mountTimersRouteHono: key gating and byte-for-byte 404", () => {
  test("without key set, /timers is not registered; wrong key matches unknown 404 byte-for-byte", async () => {
    const unsetApp = new Hono();
    mountTimersRouteHono({ app: unsetApp, keyEnv: "TIMERS_KEY", env: {}, registry: seedRegistry() });
    const unsetRes = await unsetApp.request("/timers", { headers: AUTH });
    expect(unsetRes.status).toBe(404);

    const app = new Hono();
    mountTimersRouteHono({ app, keyEnv: "TIMERS_KEY", env: TEST_ENV, registry: seedRegistry() });

    const unknown = await app.request("/does-not-exist");
    const noHeader = await app.request("/timers");
    const wrongKey = await app.request("/timers", { headers: { authorization: "Bearer wrong" } });
    const wrongBadQuery = await app.request("/timers?top=bad", { headers: { authorization: "Bearer wrong" } });

    const unknownBody = await unknown.text();
    for (const res of [noHeader, wrongKey, wrongBadQuery]) {
      expect(res.status).toBe(404);
      expect(res.headers.get("content-type")).toBe(unknown.headers.get("content-type"));
      expect(await res.text()).toBe(unknownBody);
    }
  });
});

describe("five filters, ordering, validation, and formats", () => {
  test("default returns top 50 ordered by share of total time descending with no zero rows", async () => {
    const reg = new TimerRegistry();
    for (let i = 1; i <= 60; i++) {
      reg.record(`acme::mod::Op${String(i).padStart(2, "0")}`, "run", i * 10, false);
    }
    const known = [{ name: "acme::mod::NeverCalled", kind: "list" }];
    const parsed = parseTimerQuestionFromQuery("");
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const result = queryTimers(parsed.question, { registry: reg, known, copyId: "7c1e" });
    expect(result.rows).toHaveLength(DEFAULT_TIMERS_TOP);
    expect(result.rows[0]!.name).toBe("acme::mod::Op60");
    expect(result.rows[49]!.name).toBe("acme::mod::Op11");
    expect(result.rows.some((r) => r.calls === 0)).toBe(false);
  });

  test("all five filters work individually and in combination", async () => {
    const reg = seedRegistry();
    const known = [
      { name: "acme::parcels::ShipmentView", kind: "list" },
      { name: "acme::parcels::Unused", kind: "delete" },
    ];

    // 1. includeZero: default excludes zero rows, true includes them
    const qDefault = parseTimerQuestionFromQuery("");
    expect(qDefault.ok).toBe(true);
    if (qDefault.ok) {
      const r = queryTimers(qDefault.question, { registry: reg, known });
      expect(r.rows.map((x) => x.name)).not.toContain("acme::parcels::Unused");
    }
    const qZero = parseTimerQuestionFromQuery("includeZero=true");
    expect(qZero.ok).toBe(true);
    if (qZero.ok) {
      const r = queryTimers(qZero.question, { registry: reg, known });
      expect(r.rows.map((x) => x.name)).toContain("acme::parcels::Unused");
      expect(r.rows.find((x) => x.name === "acme::parcels::Unused")!.calls).toBe(0);
    }

    // 2. slowerThanMs: strictly above p95Ms
    const qSlow = parseTimerQuestionFromQuery("slowerThanMs=500");
    expect(qSlow.ok).toBe(true);
    if (qSlow.ok) {
      const r = queryTimers(qSlow.question, { registry: reg, known });
      expect(r.rows.map((x) => x.name)).toEqual([
        "acme::parcels::ShipmentView",
        "acme::rates::Rates",
      ]);
    }

    // 3. minCalls: calls >= minCalls
    const qMin = parseTimerQuestionFromQuery("minCalls=5");
    expect(qMin.ok).toBe(true);
    if (qMin.ok) {
      const r = queryTimers(qMin.question, { registry: reg, known });
      expect(r.rows.map((x) => x.name)).toEqual([
        "acme::parcels::ShipmentView",
        "acme::parcels::Shipment",
      ]);
    }

    // 4. changedSince: ISO timestamp and UTC HH:MM clock time
    const cutoff = new Date(Date.now() + 60_000).toISOString();
    const qFuture = parseTimerQuestionFromQuery(`changedSince=${encodeURIComponent(cutoff)}`);
    expect(qFuture.ok).toBe(true);
    if (qFuture.ok) {
      expect(queryTimers(qFuture.question, { registry: reg }).rows).toHaveLength(0);
    }
    const pastIso = new Date(Date.now() - 60_000).toISOString();
    const qPast = parseTimerQuestionFromQuery(`changedSince=${encodeURIComponent(pastIso)}`);
    expect(qPast.ok).toBe(true);
    if (qPast.ok) {
      expect(queryTimers(qPast.question, { registry: reg }).rows).toHaveLength(3);
    }
    // Clock time HH:MM resolution (with midnight wraparound)
    const fixedNow = Date.UTC(2026, 11, 27, 0, 5, 0);
    const qClock = parseTimerQuestionFromQuery("changedSince=23:55", fixedNow);
    expect(qClock.ok).toBe(true);
    if (qClock.ok) {
      expect(qClock.question.changedSinceMs).toBe(Date.UTC(2026, 11, 26, 23, 55, 0));
    }

    // 5. top: caps result length after sorting by total time share
    const qTop = parseTimerQuestionFromQuery("top=1");
    expect(qTop.ok).toBe(true);
    if (qTop.ok) {
      const r = queryTimers(qTop.question, { registry: reg });
      expect(r.rows).toHaveLength(1);
      expect(r.rows[0]!.name).toBe("acme::parcels::ShipmentView");
    }
  });

  test("refuses wrong filter values and unknown filter fields with 400", async () => {
    const badQueries = [
      ["includeZero=yes", "invalid_filter_value", "includeZero"],
      ["slowerThanMs=-1", "invalid_filter_value", "slowerThanMs"],
      ["slowerThanMs=fast", "invalid_filter_value", "slowerThanMs"],
      ["minCalls=-5", "invalid_filter_value", "minCalls"],
      ["minCalls=1.5", "invalid_filter_value", "minCalls"],
      ["changedSince=not-a-time", "invalid_filter_value", "changedSince"],
      ["changedSince=2026-02-30T00:00:00Z", "invalid_filter_value", "changedSince"],
      ["changedSince=25:00", "invalid_filter_value", "changedSince"],
      ["top=0", "invalid_filter_value", "top"],
      ["top=-3", "invalid_filter_value", "top"],
      ["top=2.5", "invalid_filter_value", "top"],
      ["top=5&top=10", "invalid_filter_value", "top"],
      ["slowerThan=500", "invalid_filter_field", "slowerThan"],
    ] as const;

    const app = Fastify();
    mountTimersRoute({ fastify: app, keyEnv: "TIMERS_KEY", env: TEST_ENV, registry: seedRegistry() });

    for (const [qs, code, field] of badQueries) {
      const res = await app.inject({ method: "GET", url: `/timers?${qs}`, headers: AUTH });
      expect(res.statusCode, qs).toBe(400);
      const body = res.json() as { error: string; field: string };
      expect(body.error, qs).toBe(code);
      expect(body.field, qs).toBe(field);
    }

    // Object validation too
    expect(parseTimerQuestion({ top: 0 }).ok).toBe(false);
    expect(parseTimerQuestion({ slowerThanMs: Number.NaN }).ok).toBe(false);
    expect(parseTimerQuestion({ changedSince: new Date("invalid") }).ok).toBe(false);
    await app.close();
  });

  test("compact text is default; JSON is returned when Accept requests it; reading never resets", async () => {
    const reg = seedRegistry();
    const fixedNow = Date.UTC(2026, 11, 27, 14, 0, 0);

    // Accept negotiation unit checks
    expect(wantsTimersJson(undefined)).toBe(false);
    expect(wantsTimersJson("*/*")).toBe(false);
    expect(wantsTimersJson("text/plain")).toBe(false);
    expect(wantsTimersJson("text/html,application/xhtml+xml,*/*;q=0.8")).toBe(false);
    expect(wantsTimersJson("application/json")).toBe(true);
    expect(wantsTimersJson("application/json, text/plain;q=0.5")).toBe(true);
    expect(wantsTimersJson("text/plain, application/json;q=0.5")).toBe(false);
    expect(wantsTimersJson("application/json;q=0")).toBe(false);

    expect(negotiateTimersFormat(undefined)).toBe("text");
    expect(negotiateTimersFormat("*/*")).toBe("text");
    expect(negotiateTimersFormat("application/vnd.metaobjects.timers+json")).toBe("envelope");
    expect(negotiateTimersFormat("application/vnd.metaobjects.timers+json, text/plain;q=0.9")).toBe("envelope");
    expect(negotiateTimersFormat("application/vnd.metaobjects.timers+json, application/json;q=0.9")).toBe("envelope");
    expect(negotiateTimersFormat("application/vnd.metaobjects.timers+json, application/json")).toBe("envelope");
    expect(negotiateTimersFormat("application/vnd.metaobjects.timers+json, text/plain")).toBe("envelope");
    expect(negotiateTimersFormat("application/json, application/vnd.metaobjects.timers+json;q=0.5")).toBe("json");
    expect(negotiateTimersFormat("text/plain, application/vnd.metaobjects.timers+json;q=0.5")).toBe("text");
    expect(negotiateTimersFormat("application/vnd.metaobjects.timers+json;q=0")).toBe("text");
    expect(negotiateTimersFormat("application/vnd.metaobjects.timers+json;q=0, application/json;q=0.5")).toBe("json");
    expect(negotiateTimersFormat("APPLICATION/VND.METAOBJECTS.TIMERS+JSON; charset=utf-8")).toBe("envelope");

    // Fastify end-to-end: text default + JSON via Accept + non-resetting reads
    const fastify = Fastify();
    mountTimersRoute({
      fastify,
      keyEnv: "TIMERS_KEY",
      env: TEST_ENV,
      prefix: "/api",
      registry: reg,
      copyId: "7c1e",
      now: () => fixedNow,
    });

    const textRes = await fastify.inject({ method: "GET", url: "/api/timers?top=2", headers: AUTH });
    expect(textRes.statusCode).toBe(200);
    expect(textRes.headers["content-type"]).toBe(TIMERS_TEXT_CONTENT_TYPE);
    expect(textRes.headers["cache-control"]).toBe("no-store");
    const lines = textRes.body.trimEnd().split("\n");
    expect(lines[0]).toBe("timers[2 of 3 with calls]{name,kind,calls,failed,p50ms,p95ms,share}:");
    expect(lines[1]).toMatch(/^  acme::parcels::ShipmentView,list,10,1,\d+,\d+,\d+%$/);
    expect(lines[2]).toMatch(/^  acme::rates::Rates,rateLookup,2,1,\d+,\d+,\d+%$/);
    expect(lines[3]).toMatch(/^since: \d{4}-\d{2}-\d{2} \d{2}:\d{2} \(process start\) {3}copy: 7c1e$/);
    expect(lines[4]).toMatch(/^more: top=50 · slowerThanMs=500 · changedSince=\d{2}:\d{2}$/);

    const jsonRes = await fastify.inject({
      method: "GET",
      url: "/api/timers",
      headers: { ...AUTH, accept: "application/json" },
    });
    expect(jsonRes.statusCode).toBe(200);
    expect(jsonRes.headers["content-type"]).toBe(TIMERS_JSON_CONTENT_TYPE);
    const rows = jsonRes.json() as Array<Record<string, unknown>>;
    expect(rows).toHaveLength(3);
    expect(Object.keys(rows[0]!).sort()).toEqual([
      "calls",
      "failed",
      "kind",
      "maxMs",
      "name",
      "p50Ms",
      "p95Ms",
      "totalMs",
    ]);
    // Reading did not reset counters
    expect(rows[0]!.calls).toBe(10);

    // Hono end-to-end: hand-written timed() only (no DB, no generated routes)
    const handReg = new TimerRegistry();
    await handReg.timed("acme::rates::Rates", "priceQuote", async () => "ok");
    const hono = new Hono();
    mountTimersRouteHono({
      app: hono,
      keyEnv: "TIMERS_KEY",
      env: TEST_ENV,
      registry: handReg,
      copyId: "a1b2",
      now: () => fixedNow,
    });

    const honoText = await hono.request("/timers", { headers: AUTH });
    expect(honoText.status).toBe(200);
    expect(honoText.headers.get("content-type")).toBe(TIMERS_TEXT_CONTENT_TYPE);
    expect(await honoText.text()).toContain("acme::rates::Rates,priceQuote,1,0,");

    const honoJson = await hono.request("/timers", { headers: { ...AUTH, accept: "application/json" } });
    expect(honoJson.status).toBe(200);
    expect(honoJson.headers.get("content-type")).toBe(TIMERS_JSON_CONTENT_TYPE);
    const honoRows = (await honoJson.json()) as Array<{ name: string; kind: string; calls: number }>;
    expect(honoRows).toHaveLength(1);
    expect(honoRows[0]!.calls).toBe(1);

    const honoEnv = await hono.request("/timers", {
      headers: { ...AUTH, accept: "application/vnd.metaobjects.timers+json, text/plain;q=0.9" },
    });
    expect(honoEnv.status).toBe(200);
    expect(honoEnv.headers.get("content-type")).toBe(TIMERS_ENVELOPE_CONTENT_TYPE);
    const honoEnvelope = (await honoEnv.json()) as { startedAt: string; copyId: string; rows: unknown[] };
    expect(Object.keys(honoEnvelope).sort()).toEqual(["copyId", "rows", "startedAt"]);
    expect(honoEnvelope.startedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    expect(honoEnvelope.copyId).toBe("a1b2");
    expect(honoEnvelope.rows).toEqual(honoRows);

    // Text formatting check with thousands separator and envelope formatting to the second (floors ms)
    const fakeParsed = parseTimerQuestion({ top: 20 });
    expect(fakeParsed.ok).toBe(true);
    if (fakeParsed.ok) {
      const fakeResult = {
        rows: [],
        shares: [],
        totalWithCalls: 1230,
        totalMatching: 1230,
        totalRows: 1230,
        startedAt: Date.UTC(2026, 11, 27, 12, 4, 37, 987),
        copyId: "7c1e",
        question: fakeParsed.question,
      };
      const text = formatTimersText(fakeResult, fixedNow);
      expect(text).toContain("timers[0 of 1,230 with calls]{name,kind,calls,failed,p50ms,p95ms,share}:");
      expect(text).toContain("since: 2026-12-27 12:04 (process start)   copy: 7c1e");
      expect(text).toContain("more: top=50 · slowerThanMs=500 · changedSince=13:55");
      expect(JSON.parse(formatTimersEnvelope(fakeResult))).toEqual({
        startedAt: "2026-12-27T12:04:37Z",
        copyId: "7c1e",
        rows: [],
      });
    }

    // Subpath export `@metaobjectsdev/runtime-ts/timers-endpoint` resolves cleanly
    const subpath = await import("@metaobjectsdev/runtime-ts/timers-endpoint");
    expect(subpath.TIMERS_ENVELOPE_CONTENT_TYPE).toBe(TIMERS_ENVELOPE_CONTENT_TYPE);
    expect(typeof subpath.evaluateTimersRequest).toBe("function");
    expect(typeof subpath.formatTimersEnvelope).toBe("function");

    await fastify.close();
  });
});

describe("shared timers-endpoint-conformance fixture", () => {
  interface SharedFixture {
    startedAt: string;
    now: string;
    copyId: string;
    keyEnv: string;
    key: string;
    recorded: Array<{ name: string; kind: string; durationMs: number; failed: boolean; at: string }>;
    known: Array<{ name: string; kind: string }>;
    cases: Array<{
      name: string;
      query: string;
      accept: string | null;
      authorization: string | null;
      unsetKey?: boolean;
      expect: {
        status: number;
        contentType?: string;
        text?: string;
        json?: Array<Record<string, unknown>>;
        envelope?: { startedAt: string; copyId: string; rows: Array<Record<string, unknown>> };
        error?: Record<string, unknown>;
      };
    }>;
  }

  test("TypeScript endpoint matches every shared fixture case", async () => {
    const fixturePath = resolve(import.meta.dir, "../../../../../fixtures/timers-endpoint-conformance/cases.json");
    const fixture = JSON.parse(readFileSync(fixturePath, "utf8")) as SharedFixture;
    const origNow = Date.now;
    let reg: TimerRegistry;
    try {
      Date.now = () => Date.parse(fixture.startedAt);
      reg = new TimerRegistry();
      for (const r of fixture.recorded) {
        Date.now = () => Date.parse(r.at);
        reg.record(r.name, r.kind, r.durationMs, r.failed);
      }
    } finally {
      Date.now = origNow;
    }

    const nowMs = Date.parse(fixture.now);
    const app = Fastify();
    mountTimersRoute({
      fastify: app,
      keyEnv: fixture.keyEnv,
      env: { [fixture.keyEnv]: fixture.key },
      registry: reg,
      known: fixture.known,
      copyId: fixture.copyId,
      now: () => nowMs,
    });
    const unsetApp = Fastify();
    mountTimersRoute({
      fastify: unsetApp,
      keyEnv: fixture.keyEnv,
      env: {},
      registry: reg,
      known: fixture.known,
      copyId: fixture.copyId,
      now: () => nowMs,
    });

    const assertRows = (name: string, expected: Array<Record<string, unknown>>, actual: Array<Record<string, unknown>>) => {
      expect(actual, name).toHaveLength(expected.length);
      for (let i = 0; i < expected.length; i++) {
        const a = actual[i]!;
        const e = expected[i]!;
        expect(a.name, `${name}[${i}].name`).toBe(e.name);
        expect(a.kind, `${name}[${i}].kind`).toBe(e.kind);
        expect(a.calls, `${name}[${i}].calls`).toBe(e.calls);
        expect(a.failed, `${name}[${i}].failed`).toBe(e.failed);
        expect(a.totalMs, `${name}[${i}].totalMs`).toBe(e.totalMs);
        expect(a.maxMs, `${name}[${i}].maxMs`).toBe(e.maxMs);
        expect(Math.abs(Number(a.p50Ms) - Number(e.p50Ms)) / Math.max(1, Number(e.p50Ms)), `${name}[${i}].p50Ms`).toBeLessThan(0.09);
        expect(Math.abs(Number(a.p95Ms) - Number(e.p95Ms)) / Math.max(1, Number(e.p95Ms)), `${name}[${i}].p95Ms`).toBeLessThan(0.09);
      }
    };

    try {
      expect(fixture.cases).toHaveLength(35);
      for (const c of fixture.cases) {
        const target = c.unsetKey ? unsetApp : app;
        const headers: Record<string, string> = {};
        if (c.authorization !== null) headers.authorization = c.authorization;
        if (c.accept !== null) headers.accept = c.accept;
        const url = c.query ? `/timers?${c.query}` : "/timers";
        const res = await target.inject({ method: "GET", url, headers });
        expect(res.statusCode, c.name).toBe(c.expect.status);
        if (c.expect.contentType !== undefined) {
          expect(res.headers["content-type"], c.name).toBe(c.expect.contentType);
        }
        if (c.expect.text !== undefined) {
          expect(res.body, c.name).toBe(c.expect.text);
        }
        if (c.expect.json !== undefined) {
          assertRows(c.name, c.expect.json, res.json() as Array<Record<string, unknown>>);
        }
        if (c.expect.envelope !== undefined) {
          const actual = res.json() as Record<string, unknown>;
          expect(Object.keys(actual).sort(), `${c.name} keys`).toEqual(["copyId", "rows", "startedAt"]);
          expect(actual.startedAt, `${c.name}.startedAt`).toBe(c.expect.envelope.startedAt);
          expect(actual.copyId, `${c.name}.copyId`).toBe(c.expect.envelope.copyId);
          assertRows(c.name, c.expect.envelope.rows, actual.rows as Array<Record<string, unknown>>);
        }
        if (c.expect.error !== undefined) {
          expect(res.json(), c.name).toEqual(c.expect.error);
        }
      }
    } finally {
      await app.close();
      await unsetApp.close();
    }
  });
});

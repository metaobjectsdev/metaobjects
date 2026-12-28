// In-process call timers: fixed-size records, percentiles, concurrency, non-resetting reads,
// name cap + overflow row, error passthrough, fail-safe timing, and Fastify/Hono/service hooks.

import { describe, expect, test } from "bun:test";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { Hono } from "hono";
import { sqliteTable, integer, text } from "drizzle-orm/sqlite-core";
import { z } from "zod";
import {
  MAX_TIMER_NAMES,
  OVERFLOW_TIMER_KIND,
  OVERFLOW_TIMER_NAME,
  TIMER_BUCKET_COUNT,
  TimerRegistry,
  getTimerSnapshot,
  timed,
} from "../src/timers.js";
import { mountCrudRoutes as mountFastifyCrud } from "../src/drizzle-fastify/index.js";
import { mountCrudRoutes as mountHonoCrud } from "../src/hono/index.js";
import { inReadScope, inWriteTransaction, notFound, refuse } from "../src/service/index.js";
import { formatTimersText, parseTimerQuestion, queryTimers } from "../src/timers-endpoint.js";

function findRow(rows: ReturnType<typeof getTimerSnapshot>, name: string, kind: string) {
  return rows.find((r) => r.name === name && r.kind === kind);
}

describe("TimerRegistry core guarantees", () => {
  test("default name cap is 10,000 and bucket count is fixed at 100", () => {
    expect(MAX_TIMER_NAMES).toBe(10_000);
    expect(TIMER_BUCKET_COUNT).toBe(100);
    const reg = new TimerRegistry();
    expect(reg.maxNames).toBe(10_000);
  });

  test("records calls, failures, total, min, max, and accurate percentiles within 9%", () => {
    const reg = new TimerRegistry();
    // 1,000 samples: 1 ms, 2 ms, ..., 1000 ms
    for (let i = 1; i <= 1000; i++) {
      reg.record("acme::parcels::Parcel", "list", i, i % 10 === 0);
    }
    const snap = reg.snapshot();
    expect(snap).toHaveLength(1);
    const row = snap[0]!;
    expect(row.calls).toBe(1000);
    expect(row.failed).toBe(100);
    expect(row.totalMs).toBe(500_500);
    expect(row.minMs).toBe(1);
    expect(row.maxMs).toBe(1000);
    expect(row.buckets).toHaveLength(TIMER_BUCKET_COUNT);
    expect(row.buckets.reduce((a, b) => a + b, 0)).toBe(1000);
    expect(row.minMs).toBeLessThanOrEqual(row.p50Ms);
    expect(row.p50Ms).toBeLessThanOrEqual(row.p95Ms);
    expect(row.p95Ms).toBeLessThanOrEqual(row.p99Ms);
    expect(row.p99Ms).toBeLessThanOrEqual(row.maxMs);
    expect(Math.abs(row.p50Ms - 500) / 500).toBeLessThan(0.09);
    expect(Math.abs(row.p95Ms - 950) / 950).toBeLessThan(0.09);
    expect(Math.abs(row.p99Ms - 990) / 990).toBeLessThan(0.09);
  });

  test("single sample produces exact min/p50/p95/p99/max", () => {
    const reg = new TimerRegistry();
    reg.record("acme::parcels::Parcel", "get", 42.5, false);
    const row = reg.snapshot()[0]!;
    expect(row.minMs).toBe(42.5);
    expect(row.p50Ms).toBe(42.5);
    expect(row.p95Ms).toBe(42.5);
    expect(row.p99Ms).toBe(42.5);
    expect(row.maxMs).toBe(42.5);
  });

  test("no call is lost under high concurrency and failures are counted", async () => {
    const reg = new TimerRegistry();
    const total = 500;
    let expectedFailures = 0;
    const tasks = Array.from({ length: total }, (_, i) => {
      const shouldFail = i % 7 === 0;
      if (shouldFail) expectedFailures++;
      return reg
        .timed("acme::orders::Order", "create", async () => {
          await Promise.resolve();
          if (i % 5 === 0) await new Promise((r) => setTimeout(r, 1));
          if (shouldFail) throw new Error(`boom-${i}`);
          return i;
        })
        .catch(() => -1);
    });
    await Promise.all(tasks);
    const row = findRow(reg.snapshot(), "acme::orders::Order", "create")!;
    expect(row.calls).toBe(total);
    expect(row.failed).toBe(expectedFailures);
    expect(row.buckets.reduce((a, b) => a + b, 0)).toBe(total);
  });

  test("reading never resets counters and returned snapshots are isolated", () => {
    const reg = new TimerRegistry();
    reg.record("acme::orders::Order", "get", 5, false);
    const first = reg.snapshot();
    const second = reg.snapshot();
    expect(first).toEqual(second);
    (first[0]!.buckets as number[])[0] = 999_999;
    reg.record("acme::orders::Order", "get", 10, true);
    const third = reg.snapshot();
    expect(third[0]!.calls).toBe(2);
    expect(third[0]!.failed).toBe(1);
    expect(third[0]!.totalMs).toBe(15);
    expect(third[0]!.buckets.reduce((a, b) => a + b, 0)).toBe(2);
  });

  test("distinct names stop at maxNames and excess names fold into one overflow row", () => {
    const reg = new TimerRegistry({ maxNames: 4 });
    for (let i = 0; i < 10; i++) {
      reg.record(`acme::Entity${i}`, "get", i + 1, i === 7);
    }
    // Existing tracked name still records into its own row after cap is reached
    reg.record("acme::Entity0", "get", 20, false);

    expect(reg.size).toBe(4);
    const snap = reg.snapshot();
    expect(snap).toHaveLength(5);
    expect(findRow(snap, "acme::Entity0", "get")?.calls).toBe(2);
    const overflow = findRow(snap, OVERFLOW_TIMER_NAME, OVERFLOW_TIMER_KIND)!;
    expect(overflow).toBeDefined();
    expect(overflow.calls).toBe(6);
    expect(overflow.failed).toBe(1);
  });

  test("timed() supports sync, async, entity constants, and passes errors through unchanged", async () => {
    const reg = new TimerRegistry();
    const Shipment = { $entity: "Shipment", $table: "shipments", $path: "/shipments" } as const;

    const syncVal = reg.timed(Shipment, "priceCheck", () => 123);
    expect(syncVal).toBe(123);

    const asyncVal = await reg.timed(Shipment, "rateLookup", async () => "ok");
    expect(asyncVal).toBe("ok");

    const syncErr = new TypeError("sync failure");
    let caughtSync: unknown;
    try {
      reg.timed(Shipment, "priceCheck", () => {
        throw syncErr;
      });
    } catch (e) {
      caughtSync = e;
    }
    expect(caughtSync).toBe(syncErr);

    const asyncErr = new RangeError("async failure");
    let caughtAsync: unknown;
    try {
      await reg.timed(Shipment, "rateLookup", async () => {
        throw asyncErr;
      });
    } catch (e) {
      caughtAsync = e;
    }
    expect(caughtAsync).toBe(asyncErr);

    const priceRow = findRow(reg.snapshot(), "Shipment", "priceCheck")!;
    expect(priceRow.calls).toBe(2);
    expect(priceRow.failed).toBe(1);
    const rateRow = findRow(reg.snapshot(), "Shipment", "rateLookup")!;
    expect(rateRow.calls).toBe(2);
    expect(rateRow.failed).toBe(1);
  });

  test("timed() counts thrown 4xx errors (status or statusCode) as calls, not failures, and rethrows unchanged", async () => {
    const reg = new TimerRegistry();
    const fastifyErr = Object.assign(new Error("not found"), { statusCode: 404 });
    const honoErr = Object.assign(new Error("conflict"), { status: 409 });
    const badReqErr = Object.assign(new Error("bad request"), { statusCode: 400 });
    const forbiddenErr = Object.assign(new Error("forbidden"), { status: 403 });

    let caughtSync1: unknown;
    try {
      reg.timed("acme::ship::Shipment", "get", () => {
        throw fastifyErr;
      });
    } catch (e) {
      caughtSync1 = e;
    }
    expect(caughtSync1).toBe(fastifyErr);

    let caughtSync2: unknown;
    try {
      reg.timed("acme::ship::Shipment", "get", () => {
        throw honoErr;
      });
    } catch (e) {
      caughtSync2 = e;
    }
    expect(caughtSync2).toBe(honoErr);

    let caughtAsync1: unknown;
    try {
      await reg.timed("acme::ship::Shipment", "get", async () => {
        throw badReqErr;
      });
    } catch (e) {
      caughtAsync1 = e;
    }
    expect(caughtAsync1).toBe(badReqErr);

    let caughtAsync2: unknown;
    try {
      await reg.timed("acme::ship::Shipment", "get", async () => {
        throw forbiddenErr;
      });
    } catch (e) {
      caughtAsync2 = e;
    }
    expect(caughtAsync2).toBe(forbiddenErr);

    const row = findRow(reg.snapshot(), "acme::ship::Shipment", "get")!;
    expect(row.calls).toBe(4);
    expect(row.failed).toBe(0);
  });

  test("timed() counts thrown 5xx errors and errors with no status as failures and rethrows unchanged", async () => {
    const reg = new TimerRegistry();
    const fastify500 = Object.assign(new Error("internal"), { statusCode: 500 });
    const hono503 = Object.assign(new Error("unavailable"), { status: 503 });
    const plainErr = new Error("unexpected");

    let caught500: unknown;
    try {
      reg.timed("acme::ship::Shipment", "create", () => {
        throw fastify500;
      });
    } catch (e) {
      caught500 = e;
    }
    expect(caught500).toBe(fastify500);

    let caught503: unknown;
    try {
      await reg.timed("acme::ship::Shipment", "create", async () => {
        throw hono503;
      });
    } catch (e) {
      caught503 = e;
    }
    expect(caught503).toBe(hono503);

    let caughtPlain: unknown;
    try {
      await reg.timed("acme::ship::Shipment", "create", async () => {
        throw plainErr;
      });
    } catch (e) {
      caughtPlain = e;
    }
    expect(caughtPlain).toBe(plainErr);

    const row = findRow(reg.snapshot(), "acme::ship::Shipment", "create")!;
    expect(row.calls).toBe(3);
    expect(row.failed).toBe(3);
  });

  test("timer internals never cause a timed call to fail", () => {
    const reg = new TimerRegistry();
    const badTarget = {
      get $entity(): string {
        throw new Error("getter exploded");
      },
    };
    const origNow = performance.now;
    performance.now = () => {
      throw new Error("clock exploded");
    };
    try {
      expect(reg.timed(badTarget, "step", () => "still works")).toBe("still works");
    } finally {
      performance.now = origNow;
    }
  });

  test("default timed() helper works without timers.generate config", async () => {
    const tag = `acme::manual::Step_${Date.now()}`;
    const out = await timed(tag, "run", async () => 42);
    expect(out).toBe(42);
    const row = findRow(getTimerSnapshot(), tag, "run");
    expect(row?.calls).toBe(1);
    expect(row?.failed).toBe(0);
  });

  test("an ejected copy of timers.ts and the package share one default registry", async () => {
    const dir = mkdtempSync(join(process.env.DEV_SCRATCH || tmpdir(), "mo-timers-"));
    try {
      const file = join(dir, "timers.ts");
      copyFileSync(join(import.meta.dir, "../src/timers.ts"), file);
      const copy = (await import(file)) as typeof import("../src/timers.js");
      expect(copy.timed).not.toBe(timed);

      const tag = `acme::ejected::Step_${Date.now()}`;
      copy.timed(tag, "fromCopy", () => 1);
      timed(tag, "fromPackage", () => 2);

      for (const rows of [getTimerSnapshot(), copy.getTimerSnapshot()]) {
        expect(findRow(rows, tag, "fromCopy")?.calls).toBe(1);
        expect(findRow(rows, tag, "fromPackage")?.calls).toBe(1);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("startedAt captures first real wall-clock time when clock answers 0 at load (Cloudflare) and stays fixed", () => {
    const origNow = Date.now;
    const t1 = Date.UTC(2026, 11, 28, 12, 5, 0);
    const t2 = Date.UTC(2026, 11, 28, 12, 30, 0);
    const t3 = Date.UTC(2026, 11, 28, 13, 0, 0);
    try {
      // Path A: clock is 0 at module load, first use is a recorded call at t1.
      Date.now = () => 0;
      const regByCall = new TimerRegistry();
      // Reading startedAt while clock is still 0 must not lock in 1970.
      expect(regByCall.startedAt).toBe(0);

      Date.now = () => t1;
      regByCall.record("acme::edge::Worker", "fetch", 12, false);
      expect(regByCall.startedAt).toBe(t1);

      Date.now = () => t2;
      regByCall.record("acme::edge::Worker", "fetch", 18, false);
      expect(regByCall.startedAt).toBe(t1);

      Date.now = () => t3;
      const parsed = parseTimerQuestion({});
      expect(parsed.ok).toBe(true);
      if (parsed.ok) {
        const res = queryTimers(parsed.question, { registry: regByCall, copyId: "cf01" });
        expect(res.startedAt).toBe(t1);
        const text = formatTimersText(res, t3);
        expect(text).toContain("since: 2026-12-28 12:05 (process start)");
        expect(text).not.toContain("1970-01-01");
      }

      // Path B: clock is 0 at module load, first use is reading the list before any call is recorded.
      Date.now = () => 0;
      const regByRead = new TimerRegistry();
      Date.now = () => t1;
      expect(regByRead.snapshot()).toEqual([]);
      expect(regByRead.startedAt).toBe(t1);

      Date.now = () => t2;
      regByRead.record("acme::edge::Worker", "fetch", 5, false);
      expect(regByRead.startedAt).toBe(t1);
    } finally {
      Date.now = origNow;
    }
  });
});

describe("Route and service shared timer hooks", () => {
  const widgets = sqliteTable("widgets", {
    id: integer("id").primaryKey(),
    name: text("name").notNull(),
  });
  const insertSchema = z.object({ name: z.string() });
  const updateSchema = z.object({ name: z.string().optional() });

  function fakeDb(shouldThrow = false) {
    const chain = {
      from() { return chain; },
      where() { return chain; },
      orderBy() { return chain; },
      limit() { return chain; },
      offset() { return chain; },
      $dynamic() { return chain; },
      then(resolve: (v: unknown) => void, reject: (e: unknown) => void) {
        if (shouldThrow) reject(new Error("db exploded"));
        else resolve([{ id: 1, name: "bolt" }]);
      },
    };
    return {
      select() { return chain; },
    };
  }

  test("Fastify mountCrudRoutes times only when timerName is passed and counts failures", async () => {
    const name = `acme::fastify::Widget_${Date.now()}`;
    const app = Fastify();
    mountFastifyCrud({
      fastify: app,
      path: "/widgets",
      db: fakeDb(false),
      table: widgets,
      insertSchema,
      updateSchema,
      dialect: "sqlite",
      timerName: name,
    });
    mountFastifyCrud({
      fastify: app,
      path: "/broken",
      db: fakeDb(true),
      table: widgets,
      insertSchema,
      updateSchema,
      dialect: "sqlite",
      timerName: `${name}_broken`,
    });
    mountFastifyCrud({
      fastify: app,
      path: "/untimed",
      db: fakeDb(false),
      table: widgets,
      insertSchema,
      updateSchema,
      dialect: "sqlite",
    });

    const okRes = await app.inject({ method: "GET", url: "/widgets/1" });
    expect(okRes.statusCode).toBe(200);
    const errRes = await app.inject({ method: "GET", url: "/broken/1" });
    expect(errRes.statusCode).toBe(500);
    const untimedRes = await app.inject({ method: "GET", url: "/untimed/1" });
    expect(untimedRes.statusCode).toBe(200);

    await app.close();

    const snap = getTimerSnapshot();
    expect(findRow(snap, name, "get")?.calls).toBe(1);
    expect(findRow(snap, name, "get")?.failed).toBe(0);
    expect(findRow(snap, `${name}_broken`, "get")?.calls).toBe(1);
    expect(findRow(snap, `${name}_broken`, "get")?.failed).toBe(1);
  });

  test("Hono mountCrudRoutes times only when timerName is passed and counts failures", async () => {
    const name = `acme::hono::Widget_${Date.now()}`;
    const app = new Hono();
    mountHonoCrud({
      app,
      path: "/widgets",
      db: fakeDb(false),
      table: widgets,
      insertSchema,
      updateSchema,
      dialect: "sqlite",
      timerName: name,
    });
    mountHonoCrud({
      app,
      path: "/broken",
      db: fakeDb(true),
      table: widgets,
      insertSchema,
      updateSchema,
      dialect: "sqlite",
      timerName: `${name}_broken`,
    });

    const okRes = await app.request("/widgets/1");
    expect(okRes.status).toBe(200);
    const errRes = await app.request("/broken/1");
    expect(errRes.status).toBe(500);

    const snap = getTimerSnapshot();
    expect(findRow(snap, name, "get")?.calls).toBe(1);
    expect(findRow(snap, name, "get")?.failed).toBe(0);
    expect(findRow(snap, `${name}_broken`, "get")?.calls).toBe(1);
    expect(findRow(snap, `${name}_broken`, "get")?.failed).toBe(1);
  });

  test("service inReadScope / inWriteTransaction time when labeled and count unexpected errors", async () => {
    const name = `acme::service::Widget_${Date.now()}`;
    const ok = await inReadScope({}, undefined, async () => "ok", { name, op: "get" });
    expect(ok).toEqual({ ok: true, value: "ok" });

    // 404 Refusal is a normal domain outcome, not a server failure
    const missing = await inReadScope({}, undefined, async () => notFound(), { name, op: "get" });
    expect(missing.ok).toBe(false);

    // 503 Refusal counts as failed
    const unavailable = await inReadScope({}, undefined, async () => refuse({ error: "unavailable" }, 503), { name, op: "get" });
    expect(unavailable.ok).toBe(false);

    // Unexpected throw counts as failed and rethrows RedactedDatabaseError unchanged
    const txDb = {
      transaction: async <T>(fn: (tx: unknown) => Promise<T>) => fn({}),
    };
    await expect(
      inWriteTransaction(txDb, undefined, async () => {
        throw new Error("connection lost");
      }, { name, op: "create" }),
    ).rejects.toThrow();

    const snap = getTimerSnapshot();
    const getRow = findRow(snap, name, "get")!;
    expect(getRow.calls).toBe(3);
    expect(getRow.failed).toBe(1);
    const createRow = findRow(snap, name, "create")!;
    expect(createRow.calls).toBe(1);
    expect(createRow.failed).toBe(1);
  });
});

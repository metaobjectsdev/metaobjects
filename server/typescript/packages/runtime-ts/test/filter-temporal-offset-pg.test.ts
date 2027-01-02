/**
 * Temporal filter parity on real PostgreSQL: a value a generated write schema accepts
 * (hour-only `+05` offset on timestamp, offsets on time, and years `0001`–`0099` on
 * date and timestamp) is accepted in a filter and finds the row that the write stored.
 *
 * Gated on METAOBJECTS_TEST_PG_URL, like `timestamp-wire-pg.test.ts` and
 * `dialect-matrix-pg.test.ts`.
 */

import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import Fastify, { type FastifyInstance } from "fastify";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { date, pgTable, serial, text, time, timestamp } from "drizzle-orm/pg-core";
import { z } from "zod";
import { mountCrudRoutes } from "../src/drizzle-fastify/index.js";
import { utcIsoInstant } from "../src/drizzle-fastify/filter-value-format.js";
import type { FilterAllowlist } from "../src/drizzle-fastify/filter-allowlist.js";

const PG_URL = process.env["METAOBJECTS_TEST_PG_URL"];

const schedules = pgTable("mo_filter_temporal_schedules", {
  id: serial("id").primaryKey(),
  label: text("label").notNull(),
  happenedOn: date("happened_on"),
  opensAt: time("opens_at"),
  recordedAt: timestamp("recorded_at", { mode: "string", withTimezone: true }),
});

// Generated write-schema shape: instant timestamp normalizes to UTC; date and time store as sent.
const InsertSchema = z.object({
  label: z.string(),
  happenedOn: z.string().optional(),
  opensAt: z.string().optional(),
  recordedAt: z.string().transform(utcIsoInstant).optional(),
});

const CMP = ["eq", "ne", "gt", "gte", "lt", "lte", "in", "isNull"] as const;
const filterAllowlist: FilterAllowlist = {
  happenedOn: { ops: CMP, subType: "datetime", leadingWildcard: false, format: "date" },
  opensAt: { ops: CMP, subType: "datetime", leadingWildcard: false, format: "time" },
  recordedAt: { ops: CMP, subType: "datetime", leadingWildcard: false, format: "timestamp", instant: true },
};

describe("temporal filter parity on real PostgreSQL", () => {
  if (!PG_URL) {
    test.skip("skipped — METAOBJECTS_TEST_PG_URL not set", () => {});
    return;
  }

  let pool: Pool;
  let app: FastifyInstance;

  beforeAll(async () => {
    pool = new Pool({ connectionString: PG_URL });
    await pool.query("DROP TABLE IF EXISTS mo_filter_temporal_schedules");
    await pool.query(`
      CREATE TABLE mo_filter_temporal_schedules (
        id SERIAL PRIMARY KEY,
        label TEXT NOT NULL,
        happened_on DATE,
        opens_at TIME,
        recorded_at TIMESTAMPTZ
      )
    `);
    app = Fastify();
    mountCrudRoutes({
      fastify: app,
      path: "/schedules",
      db: drizzle(pool),
      table: schedules,
      insertSchema: InsertSchema,
      updateSchema: InsertSchema.partial(),
      filterAllowlist,
      sortAllowlist: {},
      dialect: "postgres",
    });
    await app.ready();

    const rows = [
      { label: "hour-offset", happenedOn: "2026-09-21", opensAt: "09:30:00+05:00", recordedAt: "2026-09-21T01:00:00+05" },
      { label: "time-hour-offset", happenedOn: "2026-09-22", opensAt: "14:15:00+05", recordedAt: "2026-09-22T10:00:00Z" },
      { label: "time-z-and-low-year", happenedOn: "0050-06-15", opensAt: "08:00:00Z", recordedAt: "0050-06-15T17:00:00+05" },
    ];
    for (const payload of rows) {
      const r = await app.inject({ method: "POST", url: "/schedules", payload });
      expect(r.statusCode).toBe(201);
    }
  });

  afterAll(async () => {
    await app.close();
    await pool.query("DROP TABLE IF EXISTS mo_filter_temporal_schedules");
    await pool.end();
  });

  async function labels(field: string, op: string, value: string): Promise<string[]> {
    const url = `/schedules?filter[${field}][${op}]=${encodeURIComponent(value)}`;
    const r = await app.inject({ method: "GET", url });
    expect(r.statusCode).toBe(200);
    return (JSON.parse(r.body) as Array<{ label: string }>).map((row) => row.label).sort();
  }

  test("timestamp filter with hour-only +05 offset finds the stored row", async () => {
    expect(await labels("recordedAt", "eq", "2026-09-21T01:00:00+05")).toEqual(["hour-offset"]);
    expect(await labels("recordedAt", "eq", "2026-09-20T20:00:00Z")).toEqual(["hour-offset"]);
  });

  test("time filter with an offset finds the stored row", async () => {
    expect(await labels("opensAt", "eq", "09:30:00+05:00")).toEqual(["hour-offset"]);
    expect(await labels("opensAt", "eq", "14:15:00+05")).toEqual(["time-hour-offset"]);
    expect(await labels("opensAt", "eq", "08:00:00Z")).toEqual(["time-z-and-low-year"]);
  });

  test("years 0001 to 0099 filter finds the stored date and timestamp rows", async () => {
    expect(await labels("happenedOn", "eq", "0050-06-15")).toEqual(["time-z-and-low-year"]);
    expect(await labels("recordedAt", "eq", "0050-06-15T17:00:00+05")).toEqual(["time-z-and-low-year"]);
  });
});

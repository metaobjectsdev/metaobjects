import { describe, expect, test } from "bun:test";
import { pgTable, text, timestamp } from "drizzle-orm/pg-core";
import Fastify from "fastify";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { integer, sqliteTable, text as sqliteText } from "drizzle-orm/sqlite-core";
import { mountM2mRoute } from "../src/drizzle-fastify/index.js";
import { fromTableRow, tableKeyFor, toTableRow, type ColumnMap } from "../src/column-map.js";
import { timestampWireMapped } from "../src/timestamp-wire.js";

describe("column-map", () => {
  const bridgeMap: ColumnMap = { fields: { code: "bridgeCode" }, drop: ["couponCode"] };
  const couponMap: ColumnMap = { fields: { code: "couponCode" }, drop: ["bridgeCode"] };
  const polyMap: ColumnMap = {
    discriminator: "type",
    byValue: {
      Bridge: { code: "bridgeCode" },
      Coupon: { code: "couponCode" },
    },
  };

  test("tableKeyFor maps logical field names to table keys and leaves unmapped names alone", () => {
    expect(tableKeyFor("code", bridgeMap)).toBe("bridgeCode");
    expect(tableKeyFor("code", couponMap)).toBe("couponCode");
    expect(tableKeyFor("id", bridgeMap)).toBe("id");
    expect(tableKeyFor("code", undefined)).toBe("code");
    expect(tableKeyFor("code", polyMap)).toBe("code");
  });

  test("toTableRow rewrites write payloads to table property keys", () => {
    expect(toTableRow({ code: "BR1", type: "Bridge" }, bridgeMap)).toEqual({
      bridgeCode: "BR1",
      type: "Bridge",
    });
    expect(toTableRow({ code: "CP1", type: "Coupon" }, couponMap)).toEqual({
      couponCode: "CP1",
      type: "Coupon",
    });
  });

  test("fromTableRow restores logical field names and drops disambiguated sibling keys", () => {
    expect(fromTableRow({ id: 1, type: "Bridge", bridgeCode: "BR1", couponCode: null }, bridgeMap)).toEqual({
      id: 1,
      type: "Bridge",
      code: "BR1",
    });
    expect(fromTableRow({ id: 2, type: "Coupon", bridgeCode: null, couponCode: "CP1" }, couponMap)).toEqual({
      id: 2,
      type: "Coupon",
      code: "CP1",
    });
  });

  test("fromTableRow with polymorphic map projects per discriminator value and drops column names for all subtypes", () => {
    expect(fromTableRow({ id: 1, type: "Bridge", bridgeCode: "BR1", couponCode: null }, polyMap)).toEqual({
      id: 1,
      type: "Bridge",
      code: "BR1",
    });
    expect(fromTableRow({ id: 2, type: "Coupon", bridgeCode: null, couponCode: "CP1" }, polyMap)).toEqual({
      id: 2,
      type: "Coupon",
      code: "CP1",
    });
    expect(fromTableRow({ id: 3, type: "Permit", approver: "Alice", bridgeCode: null, couponCode: null }, polyMap)).toEqual({
      id: 3,
      type: "Permit",
      approver: "Alice",
    });
  });

  test("fromTableRow handles mixed bare + disambiguated columns", () => {
    const bareMap: ColumnMap = { drop: ["couponCode"] };
    const disambigMap: ColumnMap = { fields: { code: "couponCode" } };
    expect(fromTableRow({ id: 1, type: "Bridge", code: "BR1", couponCode: null }, bareMap)).toEqual({
      id: 1,
      type: "Bridge",
      code: "BR1",
    });
    expect(fromTableRow({ id: 2, type: "Coupon", code: null, couponCode: "CP1" }, disambigMap)).toEqual({
      id: 2,
      type: "Coupon",
      code: "CP1",
    });
  });

  test("timestampWireMapped canonicalizes timestamps under logical field names", () => {
    const auths = pgTable("auths", {
      type: text("type"),
      bridgeAt: timestamp("bridge_at", { mode: "string", withTimezone: true }),
      couponAt: timestamp("coupon_at", { mode: "string", withTimezone: false }),
    });
    const subWire = timestampWireMapped(auths, { fields: { occurredAt: "bridgeAt" }, drop: ["couponAt"] });
    expect(subWire({ type: "Bridge", occurredAt: "2026-09-20 12:00:00+00" })).toEqual({
      type: "Bridge",
      occurredAt: "2026-09-20T12:00:00Z",
    });

    const polyWire = timestampWireMapped(auths, {
      discriminator: "type",
      byValue: { Bridge: { occurredAt: "bridgeAt" }, Coupon: { occurredAt: "couponAt" } },
    });
    expect(polyWire({ type: "Bridge", occurredAt: "2026-09-20 12:00:00+00" })).toEqual({
      type: "Bridge",
      occurredAt: "2026-09-20T12:00:00Z",
    });
    expect(polyWire({ type: "Coupon", occurredAt: "2026-09-20 12:00:00" })).toEqual({
      type: "Coupon",
      occurredAt: "2026-09-20T12:00:00",
    });
  });
});

describe("mountM2mRoute with a columnMap", () => {
  test("answers each target row under the field name, not the table keys", async () => {
    const client = createClient({ url: ":memory:" });
    await client.execute("CREATE TABLE auths (id INTEGER PRIMARY KEY, type TEXT, bridge_code TEXT, coupon_code TEXT)");
    await client.execute("CREATE TABLE links (user_id INTEGER, auth_id INTEGER)");
    await client.execute("INSERT INTO auths VALUES (1, 'Bridge', 'BR1', NULL), (2, 'Coupon', NULL, 'CP1')");
    await client.execute("INSERT INTO links VALUES (7, 1), (7, 2)");
    const app = Fastify();
    mountM2mRoute({
      fastify: app,
      path: "/members",
      relationName: "auths",
      db: drizzle(client),
      junctionTable: sqliteTable("links", { userId: integer("user_id"), authId: integer("auth_id") }),
      targetTable: sqliteTable("auths", {
        id: integer("id").primaryKey(),
        type: sqliteText("type"),
        bridgeCode: sqliteText("bridge_code"),
        couponCode: sqliteText("coupon_code"),
      }),
      sourceColumn: "user_id",
      targetColumn: "auth_id",
      symmetric: false,
      columnMap: { discriminator: "type", byValue: { Bridge: { code: "bridgeCode" }, Coupon: { code: "couponCode" } } },
    });

    const res = await app.inject({ method: "GET", url: "/members/7/auths" });

    expect(res.json()).toEqual([
      { id: 1, type: "Bridge", code: "BR1" },
      { id: 2, type: "Coupon", code: "CP1" },
    ]);
    await app.close();
    client.close();
  });
});

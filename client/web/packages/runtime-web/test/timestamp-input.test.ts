import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { timestampInputValue, timestampWireValue } from "../src/index.js";

const zoneBefore = process.env.TZ;
beforeAll(() => { process.env.TZ = "America/New_York"; });
afterAll(() => { process.env.TZ = zoneBefore ?? "UTC"; });

describe("timestamp input values", () => {
  test("an instant is shown in local time and sent in UTC, keeping its seconds", () => {
    const original = "2026-01-15T17:30:45.5Z";
    expect(timestampInputValue(original, false)).toBe("2026-01-15T12:30");
    expect(timestampInputValue("2026-01-15T17:30:00", false)).toBe("2026-01-15T12:30");
    expect(timestampWireValue("2026-01-15T12:30", original, false)).toBe(original);
    expect(timestampWireValue("2026-01-15T13:00", original, false)).toBe("2026-01-15T18:00:45.5Z");
  });

  test("each side of a daylight-saving change keeps its own offset", () => {
    expect(timestampWireValue("2026-03-08T01:30", null, false)).toBe("2026-03-08T06:30:00Z");
    expect(timestampWireValue("2026-03-08T03:30", null, false)).toBe("2026-03-08T07:30:00Z");
    // 01:30 happens twice on 2026-11-01.
    expect(timestampWireValue("2026-11-01T01:30", "2026-11-01T05:10:00Z", false)).toBe("2026-11-01T05:30:00Z");
    expect(timestampWireValue("2026-11-01T01:30", "2026-11-01T06:10:00Z", false)).toBe("2026-11-01T06:30:00Z");
  });

  test("a @localTime wall clock is shown and sent as written", () => {
    expect(timestampInputValue("2026-01-15T17:30:12", true)).toBe("2026-01-15T17:30");
    expect(timestampWireValue("2026-01-15T18:00", "2026-01-15T17:30:12", true)).toBe("2026-01-15T18:00:12");
  });

  test("no value is an empty box, and an emptied box stays empty", () => {
    expect(timestampInputValue(null, false)).toBe("");
    expect(timestampInputValue(undefined, true)).toBe("");
    expect(timestampWireValue("", "2026-01-15T17:30:00Z", false)).toBe("");
  });
});

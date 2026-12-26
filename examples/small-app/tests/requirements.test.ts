// Bound requirement test. The test name is the exact requirement identity
// (`<package>::<path> [<unit>]`) that `requirement-tests` generates, so
// `meta verify --requirement-results` joins JUnit XML outcomes verbatim.
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MAX_EVENT_LINE_BYTES } from "../src/generated/constants/maxEventLineBytes.js";
import { readEvents } from "../src/store.js";

test("runlog::EventLog.OversizedLinesRejected [*]", () => {
  const dir = mkdtempSync(join(tmpdir(), "runlog-req-"));
  try {
    const log = join(dir, "events.jsonl");
    const valid = JSON.stringify({
      runId: "r1",
      job: "nightly-backup",
      kind: "started",
      at: "2026-01-05T10:00:00Z",
    });
    const oversized = JSON.stringify({
      runId: "r2",
      job: "nightly-backup",
      kind: "started",
      at: "2026-01-05T10:00:01Z",
      padding: "x".repeat(MAX_EVENT_LINE_BYTES),
    });
    expect(Buffer.byteLength(valid, "utf8")).toBeLessThanOrEqual(MAX_EVENT_LINE_BYTES);
    expect(Buffer.byteLength(oversized, "utf8")).toBeGreaterThan(MAX_EVENT_LINE_BYTES);

    writeFileSync(log, `${valid}\n${oversized}\n`, "utf8");
    expect(() => readEvents(log)).toThrow(`events.jsonl:2: line exceeds ${MAX_EVENT_LINE_BYTES} bytes`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

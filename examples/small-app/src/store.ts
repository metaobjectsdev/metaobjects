// The file store. The event log is written by bin/record-event.sh and by appendEvent below,
// and read here. Each line is checked against the generated schema as it enters the program,
// so a line the model does not allow fails with its line number and its field. A key the
// model does not declare is dropped, so a writer can add one before the reader knows it.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { MAX_EVENT_LINE_BYTES } from "./generated/constants/maxEventLineBytes.js";
import type { Run } from "./generated/Run.js";
import { type RunEvent, RunEventInsertSchema } from "./generated/RunEvent.js";

function checked(raw: unknown, where: string): RunEvent {
  const parsed = RunEventInsertSchema.safeParse(raw);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  throw new Error(`${where}: ${issue?.path.join(".")}: ${issue?.message}`);
}

export function readEvents(path: string): RunEvent[] {
  if (!existsSync(path)) return [];
  const events: RunEvent[] = [];
  readFileSync(path, "utf8").split("\n").forEach((line, index) => {
    if (line.trim() === "") return;
    const where = `${path}:${index + 1}`;
    if (Buffer.byteLength(line, "utf8") > MAX_EVENT_LINE_BYTES) {
      throw new Error(`${where}: line exceeds ${MAX_EVENT_LINE_BYTES} bytes`);
    }
    let raw: unknown;
    try {
      raw = JSON.parse(line);
    } catch {
      throw new Error(`${where}: not JSON`);
    }
    events.push(checked(raw, where));
  });
  return events;
}

/** One line per call. A log with several writers at once needs a lock, which this does not take. */
export function appendEvent(path: string, event: RunEvent): void {
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, `${JSON.stringify(checked(event, "appendEvent"))}\n`);
}

/** The runs the events describe, oldest first. */
export function foldRuns(events: RunEvent[]): Run[] {
  const runs = new Map<string, Run>();
  for (const event of events) {
    const run = runs.get(event.runId) ?? { id: event.runId, job: event.job, status: "running", startedAt: event.at };
    if (event.kind === "finished") {
      const exitCode = event.exitCode ?? 0;
      runs.set(event.runId, { ...run, status: exitCode === 0 ? "passed" : "failed", finishedAt: event.at, exitCode });
    } else {
      runs.set(event.runId, run);
    }
  }
  return [...runs.values()];
}

// A stand-in for `gh` for the release-gate tests: it answers `run list` with one green run and
// `run view` with the jobs it was given, so a test reaches neither the network nor a login.
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { REQUIRED_JOBS } from "../answers-release-gate.mjs";

export type Job = { name: string; conclusion: string };

/** The jobs of a run in which every lane passed, as GitHub names them; `changed` overrides a conclusion. */
export function fullRun(changed: Record<string, string> = {}): Job[] {
  const names = ["detect", "gates", ...REQUIRED_JOBS.filter((j) => j !== "java-slow"), "java-slow (reactor)", "java-slow (integration)"];
  return names.map((name) => ({ name, conclusion: changed[name] ?? "success" }));
}

/** A new directory holding an executable `gh`; put it first on PATH. The caller removes it. */
export function fakeGhDir(jobs: readonly Job[]): string {
  const dir = mkdtempSync(join(process.env.DEV_SCRATCH ?? tmpdir(), "fake-gh-"));
  const run = [{ databaseId: 7, status: "completed", conclusion: "success", url: "https://example.test/7" }];
  writeFileSync(join(dir, "list.json"), JSON.stringify(run));
  writeFileSync(join(dir, "view.json"), JSON.stringify({ jobs }));
  writeFileSync(join(dir, "gh"), `#!/bin/sh\ncat "$(dirname "$0")/$2.json"\n`);
  chmodSync(join(dir, "gh"), 0o755);
  return dir;
}

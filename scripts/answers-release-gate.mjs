#!/usr/bin/env node
/**
 * The answers release gate (ADR-0078): a FINAL version is not released unless one passing run of
 * the full checks compared every language with the one list of what each language can do.
 *
 *   node scripts/answers-release-gate.mjs 1.5.0      # exit 1 and say why, or exit 0
 *
 * `local-ci` can be green with lanes left out: a push that touches one language runs only that
 * language's lane, and a push of prose runs none. That is enough to merge and not enough to
 * release. This gate finds the run `scripts/check-release-ci.mjs` accepts for the commit and reads
 * its jobs: every lane that tests a language must have run and passed, and so must `answers`, the
 * job that joins their proof lines with `agent-context/shared/capabilities.yaml`. That job fails
 * when a language has neither a passing case nor a written gap, so a green one means every joined
 * feature has an answer. A known gap with a reason does not stop a release.
 *
 * It is asked beside the eject gate (scripts/eject-release-gate.mjs), by `release.mjs`,
 * `finish-release.mjs` and the four publish workflows. A prerelease is allowed without a full run.
 * It reads GitHub through `gh`, so a workflow step needs GH_TOKEN with `actions: read`. An answer
 * it cannot read is a refusal.
 */
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { findGreen, releaseCommitReader } from "./check-release-ci.mjs";
import { isPrerelease, isVersion } from "./eject-release-gate.mjs";

/** The `local-ci` jobs that must all have passed. scripts/answers-release-gate.test.ts holds this to the workflow. */
export const REQUIRED_JOBS = ["ts-fast", "ts-unit", "ts-slow", "java-slow", "python", "csharp", "rust", "answers"];

/**
 * @typedef {{ name: string, conclusion: string }} Job
 * @typedef {{ databaseId: number, url: string }} Run
 */

/**
 * Why a run is not a full one, or `null`. A lane split into shards is reported as `java-slow (reactor)`,
 * so every job of that name must have passed.
 *
 * @param {unknown} jobs what `gh run view --json jobs` returned, or `{ error }`
 * @returns {string | null}
 */
export function fullRunRefusal(jobs) {
  if (!Array.isArray(jobs)) {
    return `its jobs cannot be read: ${/** @type {{ error?: string } | null} */ (jobs)?.error ?? "unexpected output from gh"}`;
  }
  const missing = REQUIRED_JOBS.flatMap((lane) => {
    const own = /** @type {Partial<Job>[]} */ (jobs).filter((j) => j.name === lane || j.name?.startsWith(`${lane} (`));
    const bad = own.find((j) => j.conclusion !== "success");
    return own.length === 0 ? [`${lane}: not in the run`] : bad ? [`${bad.name}: ${bad.conclusion || "not finished"}`] : [];
  });
  return missing.length === 0 ? null : missing.join(", ");
}

/** @param {number} run @returns {unknown} */
export function readJobs(run) {
  try {
    return JSON.parse(execFileSync("gh", ["run", "view", String(run), "--json", "jobs"],
      { encoding: "utf8", maxBuffer: 1 << 26, stdio: ["ignore", "pipe", "pipe"] })).jobs;
  } catch (err) {
    return { error: err instanceof Error ? err.message.trim() : String(err) };
  }
}

/**
 * Why `version` may not be released from the checked-out commit, or `null` when it may.
 *
 * @param {string} version
 * @param {{ sha: string, ref: string, commits: Parameters<typeof findGreen>[2], jobs: (run: number) => unknown }} read
 * @returns {string | null}
 */
export function answersReleaseRefusal(version, { sha, ref, commits, jobs }) {
  if (isPrerelease(version)) return null;
  const green = findGreen(sha, ref, commits);
  if ("refusal" in green) return green.refusal;
  const run = /** @type {Run[]} */ (commits.runs(green.green))[0];
  const why = run === undefined ? "the run is gone" : fullRunRefusal(jobs(run.databaseId));
  if (why === null) return null;
  return [
    `${version} is a final release, and no passing run compared all six languages (ADR-0078).`,
    `  local-ci is green on ${green.green.slice(0, 9)}, but not as a full run: ${why}`,
    ...(run === undefined ? [] : [`  run: ${run.url}`]),
    "  Start a full run on this commit and wait for it to pass:",
    `    gh workflow run local-ci.yml --ref ${ref} -f tier=full`,
    "  A release candidate (a version with a prerelease suffix, e.g. -rc.1) is not refused.",
  ].join("\n");
}

/**
 * {@link answersReleaseRefusal} for the commit checked out here, as GitHub reports it.
 *
 * @param {string} version
 * @returns {string | null}
 */
export function answersReleaseRefusalHere(version) {
  return isPrerelease(version) ? null : answersReleaseRefusal(version, { ...releaseCommitReader(), jobs: readJobs });
}

// ── CLI ───────────────────────────────────────────────────────────────────────
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const version = process.argv[2];
  if (version === undefined || !isVersion(version)) {
    console.error("usage: node scripts/answers-release-gate.mjs <version>   (e.g. 1.5.0, 1.5.0-rc.3, or PyPI's 1.5.0rc3)");
    process.exit(2);
  }
  const refusal = answersReleaseRefusalHere(version);
  if (refusal !== null) {
    console.error(`\x1b[31m✗\x1b[0m ${refusal}`);
    process.exit(1);
  }
  console.log(`\x1b[32m✓\x1b[0m every language has an answer: ${version} may be released`);
}

// Release preflight for `.github/workflows/local-ci.yml`. PR checks run the docker integration lanes only for the ports a PR
// touches, so two green PRs can still leave `main` red. `scripts/release.mjs` calls this in Phase 0.

import { execFileSync } from "node:child_process";

/** @typedef {{ databaseId: number, status: string, conclusion: string, url: string }} Run */

/**
 * The newest `local-ci` run for `sha` as `gh` reports it, or `{ error }` when `gh` fails or
 * does not print JSON.
 *
 * @param {string} sha full 40-character commit SHA
 * @returns {unknown}
 */
export function readLocalCiRuns(sha) {
  try {
    return JSON.parse(execFileSync("gh", [
      "run", "list", "--workflow", "local-ci.yml", "--commit", sha, "--limit", "1",
      "--json", "databaseId,status,conclusion,url",
    ], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }));
  } catch (err) {
    return { error: err instanceof Error ? err.message.trim() : String(err) };
  }
}

/**
 * Why a release of commit `sha` from `branch` must be refused, or `null` when the newest
 * `local-ci` run completed with `success`.
 *
 * @param {string} sha full 40-character commit SHA
 * @param {string} branch the release branch
 * @param {unknown} result what `readLocalCiRuns` returned
 * @returns {string | null}
 */
export function localCiRefusal(sha, branch, result) {
  const dispatch = `gh workflow run local-ci.yml --ref ${branch} -f tier=full`;
  if (Array.isArray(result) && result.length === 0) {
    return `no local-ci run found for commit ${sha} on ${branch}.\n` +
      `  Start a full run and wait for it to pass:\n    ${dispatch}`;
  }
  const run = /** @type {Partial<Run> | null | undefined} */ (Array.isArray(result) ? result[0] : undefined);
  if (typeof run?.databaseId !== "number" || typeof run.status !== "string" ||
      typeof run.conclusion !== "string" || typeof run.url !== "string") {
    const reason = /** @type {{ error?: string } | null} */ (result)?.error ?? "unexpected output from gh";
    return `cannot read local-ci for commit ${sha}: ${reason}\n` +
      `  Check \`gh auth status\`, then run:\n    gh run list --workflow local-ci.yml --commit ${sha}`;
  }
  const link = `\n  run: ${run.url}\n`;
  if (run.status !== "completed") {
    return `local-ci for commit ${sha} is still running (status: ${run.status}).${link}` +
      `  Wait for it to pass:\n    gh run watch ${run.databaseId} --exit-status`;
  }
  if (run.conclusion === "success") return null;
  if (run.conclusion === "cancelled") {
    return `local-ci for commit ${sha} was cancelled.${link}` +
      `  Start a fresh full run and wait for it to pass:\n    ${dispatch}`;
  }
  return `local-ci for commit ${sha} finished with ${run.conclusion}, not success.${link}` +
    `  Inspect the failure, fix it on ${branch}, and wait for a green run:\n` +
    `    gh run view ${run.databaseId} --log-failed`;
}

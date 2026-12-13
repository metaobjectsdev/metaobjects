// Release preflight check for `.github/workflows/local-ci.yml`.
//
// PR checks do not run `ts-slow`, so a failure on `main` can sit red while every PR
// stays green. `scripts/release.mjs` calls this in Phase 0 — after the branch checks and
// before anything is written — to refuse any release unless the newest `local-ci` run for
// HEAD's exact commit completed with `success`. There is no bypass flag.

import { execFileSync } from "node:child_process";

export const LOCAL_CI_WORKFLOW = "local-ci.yml";
export const DEFAULT_GITHUB_REPO = "metaobjectsdev/metaobjects";

const FULL_SHA = /^[0-9a-f]{40}$/i;

/**
 * @typedef {{
 *   id?: unknown,
 *   run_number?: unknown,
 *   head_sha?: unknown,
 *   status?: unknown,
 *   conclusion?: unknown,
 *   html_url?: unknown,
 *   created_at?: unknown,
 * }} WorkflowRun
 *
 * @typedef {{ ok: true, payload: unknown } | { ok: false, reason: string }} WorkflowRunsResponse
 *
 * @typedef {{
 *   repo?: string,
 *   apiBaseUrl?: string,
 *   token?: string | null,
 *   timeoutMs?: number,
 *   fetchFn?: typeof fetch,
 * }} FetchLocalCiOptions
 */

/**
 * Parse `<owner>/<repo>` from a GitHub remote URL (`git@github.com:owner/repo.git` or
 * `https://github.com/owner/repo.git`), or `null` when the URL is not a GitHub remote.
 *
 * @param {string} remoteUrl
 * @returns {string | null}
 */
export function githubRepoFromRemote(remoteUrl) {
  const trimmed = remoteUrl.trim();
  const m = /^(?:git@github\.com:|https?:\/\/github\.com\/)([^/\s]+\/[^/\s]+?)(?:\.git)?\/?$/.exec(trimmed);
  return m?.[1] ?? null;
}

/**
 * Parse an ISO timestamp to epoch ms, or `null` when absent or invalid.
 *
 * @param {unknown} value
 * @returns {number | null}
 */
function parseTimestamp(value) {
  if (typeof value !== "string" || value.trim() === "") return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * True when `candidate` is strictly newer than `current`. Compares `created_at`, then
 * `run_number`, then `id`; ties keep `current` (preserving GitHub API's newest-first order).
 *
 * @param {WorkflowRun} candidate
 * @param {WorkflowRun} current
 * @returns {boolean}
 */
function isNewerRun(candidate, current) {
  const cTime = parseTimestamp(candidate.created_at);
  const bTime = parseTimestamp(current.created_at);
  if (cTime !== null && bTime !== null && cTime !== bTime) return cTime > bTime;
  if (typeof candidate.run_number === "number" && Number.isFinite(candidate.run_number) &&
      typeof current.run_number === "number" && Number.isFinite(current.run_number) &&
      candidate.run_number !== current.run_number) {
    return candidate.run_number > current.run_number;
  }
  if (typeof candidate.id === "number" && Number.isFinite(candidate.id) &&
      typeof current.id === "number" && Number.isFinite(current.id) &&
      candidate.id !== current.id) {
    return candidate.id > current.id;
  }
  return false;
}

/**
 * Validate a GitHub workflow-runs payload and return its `workflow_runs` list, or an error
 * detail when the payload is malformed.
 *
 * @param {unknown} payload
 * @returns {{ ok: true, runs: WorkflowRun[] } | { ok: false, detail: string }}
 */
function extractWorkflowRuns(payload) {
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
    return { ok: false, detail: "response body is not a JSON object" };
  }
  const runs = /** @type {{ workflow_runs?: unknown }} */ (payload).workflow_runs;
  if (!Array.isArray(runs)) {
    return { ok: false, detail: "response is missing a `workflow_runs` array" };
  }
  /** @type {WorkflowRun[]} */
  const validated = [];
  for (const item of runs) {
    if (item === null || typeof item !== "object" || Array.isArray(item)) {
      return { ok: false, detail: "`workflow_runs` contains a non-object entry" };
    }
    const run = /** @type {WorkflowRun} */ (item);
    if (typeof run.head_sha !== "string" || run.head_sha.trim() === "") {
      return { ok: false, detail: "a workflow run entry is missing `head_sha`" };
    }
    validated.push(run);
  }
  return { ok: true, runs: validated };
}

/**
 * Return the newest `local-ci` run matching `sha` in `payload`, or `null` when none matches
 * or the payload is unreadable.
 *
 * @param {string} sha full 40-character commit SHA
 * @param {unknown} payload parsed JSON body from GitHub's workflow runs endpoint
 * @returns {WorkflowRun | null}
 */
export function newestLocalCiRun(sha, payload) {
  if (!FULL_SHA.test(sha)) return null;
  const extracted = extractWorkflowRuns(payload);
  if (!extracted.ok) return null;
  const target = sha.toLowerCase();
  /** @type {WorkflowRun | null} */
  let newest = null;
  for (const run of extracted.runs) {
    if (typeof run.head_sha !== "string" || run.head_sha.toLowerCase() !== target) continue;
    if (newest === null || isNewerRun(run, newest)) newest = run;
  }
  return newest;
}

/**
 * Format an indented run link line when the run carries an `html_url`.
 *
 * @param {WorkflowRun} run
 * @returns {string}
 */
function runLinkLine(run) {
  return typeof run.html_url === "string" && run.html_url.trim() !== ""
    ? `\n  run: ${run.html_url.trim()}`
    : "";
}

/**
 * Why a release from `branch` at commit `sha` must be refused based on GitHub's answer for
 * `local-ci.yml` runs, or `null` when the newest run for `sha` completed with `success`.
 *
 * Refuses on: failure (or any non-success conclusion), cancelled, still running, no run for
 * that exact commit, and an unreadable answer from GitHub. Every refusal names the commit,
 * links the run when one exists, and prints the next command.
 *
 * @param {string} sha full 40-character commit SHA (`git rev-parse HEAD`)
 * @param {string} branch the release branch (`main` or `release/<major>.<minor>`)
 * @param {WorkflowRunsResponse} response result of fetching `local-ci.yml` runs from GitHub
 * @returns {string | null}
 */
export function localCiRefusal(sha, branch, response) {
  const dispatchCmd = `gh workflow run ${LOCAL_CI_WORKFLOW} --ref ${branch} -f tier=full`;

  if (typeof sha !== "string" || !FULL_SHA.test(sha)) {
    return `cannot verify local-ci: expected a full 40-character commit SHA (got "${String(sha)}").\n` +
      "  Resolve HEAD with `git rev-parse HEAD` and re-run the release.";
  }

  if (response === null || typeof response !== "object" || response.ok !== true) {
    const reason = response !== null && typeof response === "object" &&
      typeof /** @type {{ reason?: unknown }} */ (response).reason === "string" &&
      /** @type {{ reason: string }} */ (response).reason.trim() !== ""
      ? /** @type {{ reason: string }} */ (response).reason.trim()
      : "unknown error";
    return `cannot verify local-ci for commit ${sha}: unreadable answer from GitHub (${reason}).\n` +
      `  Check GitHub access (\`gh auth status\`) and inspect runs with:\n` +
      `    gh run list --workflow ${LOCAL_CI_WORKFLOW} --commit ${sha}\n` +
      "  Then re-run the release once GitHub is reachable.";
  }

  const extracted = extractWorkflowRuns(response.payload);
  if (!extracted.ok) {
    return `cannot verify local-ci for commit ${sha}: unreadable answer from GitHub (${extracted.detail}).\n` +
      `  Inspect runs directly with:\n` +
      `    gh run list --workflow ${LOCAL_CI_WORKFLOW} --commit ${sha}\n` +
      "  Then re-run the release once GitHub returns a valid workflow_runs payload.";
  }

  const target = sha.toLowerCase();
  /** @type {WorkflowRun | null} */
  let newest = null;
  for (const run of extracted.runs) {
    if (typeof run.head_sha !== "string" || run.head_sha.toLowerCase() !== target) continue;
    if (newest === null || isNewerRun(run, newest)) newest = run;
  }

  if (newest === null) {
    const branchNote = branch === "main"
      ? ""
      : " (local-ci triggers automatically on pushes to main only)";
    return `no local-ci run found for commit ${sha} on ${branch}${branchNote}.\n` +
      "  Start a full run on this branch and wait for it to pass before releasing:\n" +
      `    ${dispatchCmd}`;
  }

  const link = runLinkLine(newest);
  const runId = typeof newest.id === "number" && Number.isFinite(newest.id) ? newest.id : null;

  if (typeof newest.status !== "string" || newest.status.trim() === "") {
    return `cannot verify local-ci for commit ${sha}: unreadable answer from GitHub (newest run has no status).${link}\n` +
      `  Inspect runs directly with:\n` +
      `    gh run list --workflow ${LOCAL_CI_WORKFLOW} --commit ${sha}`;
  }

  const status = newest.status.trim();
  if (status !== "completed") {
    const watchCmd = runId !== null
      ? `gh run watch ${runId} --exit-status`
      : `gh run list --workflow ${LOCAL_CI_WORKFLOW} --commit ${sha}`;
    return `local-ci for commit ${sha} is still running (status: ${status}).${link}\n` +
      "  Wait for it to complete with success before releasing:\n" +
      `    ${watchCmd}`;
  }

  if (typeof newest.conclusion !== "string" || newest.conclusion.trim() === "") {
    const viewCmd = runId !== null
      ? `gh run view ${runId}`
      : `gh run list --workflow ${LOCAL_CI_WORKFLOW} --commit ${sha}`;
    return `cannot verify local-ci for commit ${sha}: unreadable answer from GitHub (completed run has no conclusion).${link}\n` +
      "  Inspect the run with:\n" +
      `    ${viewCmd}`;
  }

  const conclusion = newest.conclusion.trim();
  if (conclusion === "success") return null;

  if (conclusion === "cancelled") {
    return `local-ci for commit ${sha} was cancelled (newest run did not complete with success).${link}\n` +
      "  Start a fresh full run and wait for it to pass before releasing:\n" +
      `    ${dispatchCmd}`;
  }

  const inspectCmd = runId !== null
    ? `gh run view ${runId} --log-failed`
    : `gh run list --workflow ${LOCAL_CI_WORKFLOW} --commit ${sha}`;
  return `local-ci for commit ${sha} finished with ${conclusion} (must be success before releasing).${link}\n` +
    "  Inspect the failure with:\n" +
    `    ${inspectCmd}\n` +
    `  Fix it on ${branch} (or re-run with \`${dispatchCmd}\` if it was a runner flake) and wait for a green run.`;
}

/**
 * Read the GitHub CLI's active token when `GITHUB_TOKEN`/`GH_TOKEN` are unset. Returns `""`
 * if `gh` is unavailable or unauthenticated (public-repo reads still work anonymously).
 *
 * @returns {string}
 */
function readGhAuthToken() {
  try {
    return execFileSync("gh", ["auth", "token"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "";
  }
}

/**
 * Fetch `local-ci.yml` runs for commit `sha` from the GitHub REST API. Never throws: every
 * transport, HTTP, or JSON failure is returned as `{ ok: false, reason }` for `localCiRefusal`.
 *
 * @param {string} sha full 40-character commit SHA
 * @param {FetchLocalCiOptions} [opts]
 * @returns {Promise<WorkflowRunsResponse>}
 */
export async function fetchLocalCiRuns(sha, opts = {}) {
  if (typeof sha !== "string" || !FULL_SHA.test(sha)) {
    return { ok: false, reason: `expected a full 40-character commit SHA (got "${String(sha)}")` };
  }
  const repo = opts.repo ?? DEFAULT_GITHUB_REPO;
  const apiBase = (opts.apiBaseUrl ?? "https://api.github.com").replace(/\/$/, "");
  const timeoutMs = opts.timeoutMs ?? 15_000;
  const fetchFn = opts.fetchFn ?? fetch;

  const token = opts.token !== undefined
    ? (opts.token ?? "")
    : (process.env.GITHUB_TOKEN || process.env.GH_TOKEN || readGhAuthToken());

  /** @type {Record<string, string>} */
  const headers = {
    accept: "application/vnd.github+json",
    "x-github-api-version": "2022-11-28",
    "user-agent": `metaobjects-release (https://github.com/${DEFAULT_GITHUB_REPO})`,
  };
  if (token) headers.authorization = `Bearer ${token}`;

  const url = `${apiBase}/repos/${repo}/actions/workflows/${LOCAL_CI_WORKFLOW}/runs?head_sha=${encodeURIComponent(sha)}&per_page=100`;
  try {
    const res = await fetchFn(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) {
      const rateLimited = res.headers?.get?.("x-ratelimit-remaining") === "0";
      const suffix = res.status === 401
        ? " (invalid or expired GitHub token)"
        : rateLimited
          ? " (GitHub API rate limit exceeded)"
          : "";
      return { ok: false, reason: `GitHub API returned HTTP ${res.status}${suffix}` };
    }
    try {
      const payload = await res.json();
      return { ok: true, payload };
    } catch {
      return { ok: false, reason: "GitHub API response was not valid JSON" };
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, reason: `could not reach GitHub API (${msg})` };
  }
}

#!/usr/bin/env node
// Tests for scripts/lib/release-ci.mjs — the Phase 0 local-ci release gate.
//
//   node scripts/test-release-ci.mjs

import {
  DEFAULT_GITHUB_REPO,
  fetchLocalCiRuns,
  githubRepoFromRemote,
  localCiRefusal,
  newestLocalCiRun,
} from "./lib/release-ci.mjs";

let fails = 0;
const check = (cond, label) => (cond ? console.log(`ok:   ${label}`) : (console.error(`FAIL: ${label}`), fails++));

const SHA_GREEN = "51e1852f508006fb585ec6acee38fee1cd123ca9";
const SHA_RED = "a9cf8182da28967bcc20eda776014ff1ad9f9e1c";
const SHA_OTHER = "adb1cc731d611fa1e68f124796ac6509d3b18c97";

const mkRun = (overrides = {}) => ({
  id: 49073824268,
  run_number: 1264,
  head_sha: SHA_GREEN,
  status: "completed",
  conclusion: "success",
  html_url: "https://github.com/metaobjectsdev/metaobjects/actions/runs/49073824268",
  created_at: "2026-12-13T05:52:59Z",
  ...overrides,
});

const okResp = (runs) => ({ ok: true, payload: { total_count: runs.length, workflow_runs: runs } });

// --- Passing cases ----------------------------------------------------------
check(localCiRefusal(SHA_GREEN, "main", okResp([mkRun()])) === null,
  "completed success on main passes");

check(localCiRefusal(SHA_GREEN.toUpperCase(), "main", okResp([mkRun()])) === null,
  "commit SHA comparison is case-insensitive");

check(localCiRefusal(SHA_GREEN, "release/1.3", okResp([mkRun()])) === null,
  "a manually dispatched green run on release/1.3 passes");

// Newer green run supersedes an older red run regardless of array order.
{
  const olderRed = mkRun({
    id: 100,
    run_number: 100,
    conclusion: "failure",
    html_url: "https://github.com/metaobjectsdev/metaobjects/actions/runs/100",
    created_at: "2026-12-13T04:00:00Z",
  });
  const newerGreen = mkRun({
    id: 200,
    run_number: 101,
    conclusion: "success",
    html_url: "https://github.com/metaobjectsdev/metaobjects/actions/runs/200",
    created_at: "2026-12-13T05:00:00Z",
  });
  check(localCiRefusal(SHA_GREEN, "main", okResp([olderRed, newerGreen])) === null,
    "newer green run supersedes older red run (ascending order)");
  check(localCiRefusal(SHA_GREEN, "main", okResp([newerGreen, olderRed])) === null,
    "newer green run supersedes older red run (descending order)");
  check(newestLocalCiRun(SHA_GREEN, { workflow_runs: [olderRed, newerGreen] })?.id === 200,
    "newestLocalCiRun selects the newest matching run");
}

// Tie-breaking when created_at matches: higher run_number, then higher id wins.
{
  const first = mkRun({ id: 100, run_number: 10, conclusion: "failure", created_at: "2026-12-13T05:00:00Z" });
  const second = mkRun({ id: 101, run_number: 11, conclusion: "success", created_at: "2026-12-13T05:00:00Z" });
  check(localCiRefusal(SHA_GREEN, "main", okResp([first, second])) === null,
    "same created_at breaks tie by higher run_number");
  const sameNumA = mkRun({ id: 100, run_number: 10, conclusion: "failure", created_at: "2026-12-13T05:00:00Z" });
  const sameNumB = mkRun({ id: 102, run_number: 10, conclusion: "success", created_at: "2026-12-13T05:00:00Z" });
  check(localCiRefusal(SHA_GREEN, "main", okResp([sameNumA, sameNumB])) === null,
    "same created_at and run_number breaks tie by higher id");
}

// --- Refusal: failure (and newer failure overriding older success) ----------
{
  const redUrl = "https://github.com/metaobjectsdev/metaobjects/actions/runs/49067602386";
  const red = mkRun({
    id: 49067602386,
    run_number: 1262,
    head_sha: SHA_RED,
    conclusion: "failure",
    html_url: redUrl,
    created_at: "2026-12-13T04:38:23Z",
  });
  const msg = localCiRefusal(SHA_RED, "main", okResp([red]));
  check(msg !== null, "failed run is refused");
  check(msg?.includes(SHA_RED) === true, "failure refusal names the commit");
  check(msg?.includes(redUrl) === true, "failure refusal links the run");
  check(msg?.includes("gh run view 49067602386 --log-failed") === true,
    "failure refusal gives the log-inspect next command");
  check(msg?.includes("gh workflow run local-ci.yml --ref main -f tier=full") === true,
    "failure refusal also mentions the dispatch command");

  const olderGreen = mkRun({
    id: 100,
    run_number: 100,
    head_sha: SHA_RED,
    conclusion: "success",
    created_at: "2026-12-13T03:00:00Z",
  });
  check(localCiRefusal(SHA_RED, "main", okResp([olderGreen, red]))?.includes(redUrl) === true,
    "newer failure supersedes an older green run");
}

// Other non-success conclusions (timed_out, startup_failure, skipped, neutral).
for (const conclusion of ["timed_out", "startup_failure", "skipped", "neutral", "action_required"]) {
  const run = mkRun({ head_sha: SHA_RED, conclusion });
  const msg = localCiRefusal(SHA_RED, "main", okResp([run]));
  check(msg !== null && msg.includes(SHA_RED) && msg.includes(conclusion) && msg.includes(run.html_url),
    `completed with ${conclusion} is refused with commit, conclusion, and run link`);
}

// --- Refusal: cancelled -----------------------------------------------------
{
  const cancelUrl = "https://github.com/metaobjectsdev/metaobjects/actions/runs/777";
  const cancelled = mkRun({
    id: 777,
    head_sha: SHA_RED,
    conclusion: "cancelled",
    html_url: cancelUrl,
  });
  const msg = localCiRefusal(SHA_RED, "main", okResp([cancelled]));
  check(msg !== null, "cancelled run is refused");
  check(msg?.includes(SHA_RED) === true, "cancelled refusal names the commit");
  check(msg?.includes(cancelUrl) === true, "cancelled refusal links the run");
  check(msg?.includes("gh workflow run local-ci.yml --ref main -f tier=full") === true,
    "cancelled refusal prints the dispatch next command");
}

// --- Refusal: still running -------------------------------------------------
for (const status of ["in_progress", "queued", "waiting", "pending", "requested"]) {
  const url = "https://github.com/metaobjectsdev/metaobjects/actions/runs/888";
  const running = mkRun({
    id: 888,
    head_sha: SHA_GREEN,
    status,
    conclusion: null,
    html_url: url,
  });
  const msg = localCiRefusal(SHA_GREEN, "main", okResp([running]));
  check(msg !== null, `status=${status} is refused`);
  check(msg?.includes(SHA_GREEN) === true, `status=${status} refusal names the commit`);
  check(msg?.includes(url) === true, `status=${status} refusal links the run`);
  check(msg?.includes("gh run watch 888 --exit-status") === true,
    `status=${status} refusal prints the watch next command`);
}

// --- Refusal: no run for that commit ----------------------------------------
{
  const msgMain = localCiRefusal(SHA_OTHER, "main", okResp([]));
  check(msgMain !== null, "no run on main is refused");
  check(msgMain?.includes(SHA_OTHER) === true, "no-run refusal on main names the commit");
  check(msgMain?.includes("gh workflow run local-ci.yml --ref main -f tier=full") === true,
    "no-run refusal on main prints the dispatch command");

  const msgMaint = localCiRefusal(SHA_OTHER, "release/1.3", okResp([]));
  check(msgMaint !== null, "no run on release/1.3 is refused");
  check(msgMaint?.includes(SHA_OTHER) === true, "no-run refusal on release/1.3 names the commit");
  check(msgMaint?.includes("gh workflow run local-ci.yml --ref release/1.3 -f tier=full") === true,
    "no-run refusal on release/1.3 prints the exact branch dispatch command");

  // Green run for a DIFFERENT commit must not satisfy HEAD.
  const otherCommitOnly = okResp([mkRun({ head_sha: SHA_GREEN, conclusion: "success" })]);
  const msgMismatch = localCiRefusal(SHA_OTHER, "release/1.3", otherCommitOnly);
  check(msgMismatch !== null && msgMismatch.includes(SHA_OTHER) &&
      msgMismatch.includes("gh workflow run local-ci.yml --ref release/1.3 -f tier=full"),
    "green run for a different commit still refuses as no run for HEAD");
}

// --- Refusal: unreadable answer from GitHub ---------------------------------
{
  const netErr = localCiRefusal(SHA_GREEN, "main", { ok: false, reason: "GitHub API returned HTTP 500" });
  check(netErr !== null && netErr.includes(SHA_GREEN) && netErr.includes("HTTP 500") &&
      netErr.includes(`gh run list --workflow local-ci.yml --commit ${SHA_GREEN}`),
    "HTTP/transport error refuses with commit, reason, and next command");

  for (const [label, payload] of [
    ["null payload", null],
    ["string payload", "<html>error</html>"],
    ["array payload", []],
    ["missing workflow_runs", {}],
    ["non-array workflow_runs", { workflow_runs: "bad" }],
    ["null entry in workflow_runs", { workflow_runs: [null] }],
    ["entry missing head_sha", { workflow_runs: [{ status: "completed", conclusion: "success" }] }],
  ]) {
    const msg = localCiRefusal(SHA_GREEN, "main", { ok: true, payload });
    check(msg !== null && msg.includes(SHA_GREEN) && msg.includes("unreadable answer") &&
        msg.includes(`gh run list --workflow local-ci.yml --commit ${SHA_GREEN}`),
      `malformed payload (${label}) refuses as unreadable answer`);
  }

  const missingStatus = mkRun({ status: "", html_url: "https://github.com/metaobjectsdev/metaobjects/actions/runs/901" });
  const msgNoStatus = localCiRefusal(SHA_GREEN, "main", okResp([missingStatus]));
  check(msgNoStatus !== null && msgNoStatus.includes(SHA_GREEN) && msgNoStatus.includes(missingStatus.html_url) &&
      msgNoStatus.includes("gh run list"),
    "run with empty status refuses as unreadable answer and links the run");

  const missingConclusion = mkRun({
    id: 902,
    status: "completed",
    conclusion: null,
    html_url: "https://github.com/metaobjectsdev/metaobjects/actions/runs/902",
  });
  const msgNoConc = localCiRefusal(SHA_GREEN, "main", okResp([missingConclusion]));
  check(msgNoConc !== null && msgNoConc.includes(SHA_GREEN) && msgNoConc.includes(missingConclusion.html_url) &&
      msgNoConc.includes("gh run view 902"),
    "completed run with null conclusion refuses as unreadable answer and links the run");
}

// --- Defensive: short SHA rejected ------------------------------------------
check(localCiRefusal("51e1852f5", "main", okResp([]))?.includes("40-character") === true,
  "short commit SHA is rejected instead of silently matching zero runs");

// --- Remote URL parsing -----------------------------------------------------
check(githubRepoFromRemote("git@github.com:metaobjectsdev/metaobjects.git") === DEFAULT_GITHUB_REPO,
  "parses SSH GitHub remote");
check(githubRepoFromRemote("https://github.com/metaobjectsdev/metaobjects.git") === DEFAULT_GITHUB_REPO,
  "parses HTTPS GitHub remote with .git");
check(githubRepoFromRemote("https://github.com/metaobjectsdev/metaobjects") === DEFAULT_GITHUB_REPO,
  "parses HTTPS GitHub remote without .git");
check(githubRepoFromRemote("/tmp/local-bare-origin.git") === null,
  "non-GitHub remote returns null");

// --- fetchLocalCiRuns wrapper (mocked fetch, no network) --------------------
{
  let seenUrl = "";
  let seenAuth = "";
  const okFetch = async (url, init) => {
    seenUrl = String(url);
    seenAuth = init?.headers?.authorization ?? "";
    return { ok: true, status: 200, headers: new Headers(), json: async () => ({ workflow_runs: [mkRun()] }) };
  };
  const r = await fetchLocalCiRuns(SHA_GREEN, { token: "test-token", fetchFn: okFetch });
  check(r.ok === true, "fetchLocalCiRuns returns ok:true on 200 JSON");
  check(seenUrl === `https://api.github.com/repos/${DEFAULT_GITHUB_REPO}/actions/workflows/local-ci.yml/runs?head_sha=${SHA_GREEN}&per_page=100`,
    "fetchLocalCiRuns queries the exact workflow runs endpoint with head_sha");
  check(seenAuth === "Bearer test-token", "fetchLocalCiRuns sends Bearer token when provided");

  const rateLimitedFetch = async () => ({
    ok: false,
    status: 403,
    headers: new Headers({ "x-ratelimit-remaining": "0" }),
    json: async () => ({}),
  });
  const r403 = await fetchLocalCiRuns(SHA_GREEN, { token: null, fetchFn: rateLimitedFetch });
  check(r403.ok === false && r403.reason.includes("403") && r403.reason.includes("rate limit"),
    "fetchLocalCiRuns surfaces rate-limited 403 as unreadable answer");

  const badJsonFetch = async () => ({
    ok: true,
    status: 200,
    headers: new Headers(),
    json: async () => { throw new SyntaxError("Unexpected token <"); },
  });
  const rBadJson = await fetchLocalCiRuns(SHA_GREEN, { token: null, fetchFn: badJsonFetch });
  check(rBadJson.ok === false && rBadJson.reason.includes("JSON"),
    "fetchLocalCiRuns catches invalid JSON");

  const throwFetch = async () => { throw new Error("ECONNREFUSED"); };
  const rThrow = await fetchLocalCiRuns(SHA_GREEN, { token: null, fetchFn: throwFetch });
  check(rThrow.ok === false && rThrow.reason.includes("ECONNREFUSED"),
    "fetchLocalCiRuns catches network errors");

  const rShort = await fetchLocalCiRuns("51e1852f5", { token: null, fetchFn: okFetch });
  check(rShort.ok === false && rShort.reason.includes("40-character"),
    "fetchLocalCiRuns refuses a short SHA before making a request");
}

if (fails > 0) {
  console.error(`\n${fails} check(s) failed`);
  process.exit(1);
}
console.log("\nall checks passed");

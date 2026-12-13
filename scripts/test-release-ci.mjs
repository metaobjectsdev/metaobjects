#!/usr/bin/env node
// Tests for scripts/lib/release-ci.mjs — the Phase 0 local-ci release gate.
//
//   node scripts/test-release-ci.mjs

import { localCiRefusal } from "./lib/release-ci.mjs";

let fails = 0;
const check = (cond, label) => (cond ? console.log(`ok:   ${label}`) : (console.error(`FAIL: ${label}`), fails++));

const SHA = "51e1852f508006fb585ec6acee38fee1cd123ca9";
const URL = "https://github.com/metaobjectsdev/metaobjects/actions/runs/777";
const run = (status, conclusion) => [{ databaseId: 777, status, conclusion, url: URL }];
const refuses = (label, branch, result, ...expected) => {
  const msg = localCiRefusal(SHA, branch, result);
  check(msg !== null && [SHA, ...expected].every((part) => msg.includes(part)), label);
};

check(localCiRefusal(SHA, "main", run("completed", "success")) === null, "a successful run passes");

refuses("a failed run is refused", "main", run("completed", "failure"),
  URL, "gh run view 777 --log-failed");

refuses("a cancelled run is refused", "main", run("completed", "cancelled"),
  URL, "gh workflow run local-ci.yml --ref main -f tier=full");

refuses("a running run is refused", "main", run("in_progress", ""),
  URL, "gh run watch 777 --exit-status");

refuses("no run on main is refused", "main", [],
  "gh workflow run local-ci.yml --ref main -f tier=full");

refuses("no run on a release branch is refused", "release/1.3", [],
  "gh workflow run local-ci.yml --ref release/1.3 -f tier=full");

refuses("an unreadable answer is refused", "main", { error: "HTTP 500" },
  "HTTP 500", `gh run list --workflow local-ci.yml --commit ${SHA}`);

if (fails > 0) {
  console.error(`\n${fails} check(s) failed`);
  process.exit(1);
}
console.log("\nall checks passed");

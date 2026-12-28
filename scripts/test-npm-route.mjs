#!/usr/bin/env node
// Tests for scripts/lib/npm-route.mjs — which route publishes npm, and the commands printed for it.
//
//   node scripts/test-npm-route.mjs

import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { NPM_WORKFLOW, npmRoute, workflowNextSteps } from "./lib/npm-route.mjs";

let fails = 0;
const check = (cond, label) => (cond ? console.log(`ok:   ${label}`) : (console.error(`FAIL: ${label}`), fails++));

check(npmRoute(["bun", "release.mjs", "1.4.0", "--yes"]) === "workflow", "the workflow is the default route");
check(npmRoute(["bun", "release.mjs", "1.4.0", "--stage"]) === "stage", "--stage selects the staged fallback");

const sha = "0123456789abcdef0123456789abcdef01234567";
const text = workflowNextSteps({ version: "1.4.0", branch: "release/1.4", sha });
const at = (s) => text.indexOf(s);
const start = "gh workflow run publish-npm.yml --ref release/1.4 -f dry_run=";
check(at(`${start}true`) > 0 && at(`${start}true`) < at(`${start}false`), "the rehearsal is printed before the real publish, on the released branch");
check(at(`${start}false`) < at("bun run release 1.4.0 --finalize"), "--finalize comes after the publish");
check(text.includes(sha), "the text names the commit the run must show");

// The printed command is only right while the workflow has this file name and this input.
const workflow = join(dirname(fileURLToPath(import.meta.url)), "../.github/workflows", NPM_WORKFLOW);
check(existsSync(workflow) && /workflow_dispatch:\s+inputs:\s+dry_run:/.test(readFileSync(workflow, "utf8")), "the workflow exists and takes dry_run");

if (fails > 0) {
  console.error(`\n${fails} check(s) failed`);
  process.exit(1);
}
console.log("\nall checks passed");

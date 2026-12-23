#!/usr/bin/env node
// Tests for scripts/npm-tarballs.mjs — what may be published to npm from the workflow.
//
//   node scripts/test-npm-tarballs.mjs

import { distTag, npmSupportsTrustedPublishing, packedProblems, publishPlan } from "./npm-tarballs.mjs";

let fails = 0;
const check = (cond, label) => (cond ? console.log(`ok:   ${label}`) : (console.error(`FAIL: ${label}`), fails++));

const A = "@metaobjectsdev/a";
const manifest = (extra) => ({ name: A, version: "1.4.0", ...extra });
check(packedProblems(manifest({ dependencies: { "@metaobjectsdev/b": "1.4.0", yaml: "^2.0.0" } }), A, "1.4.0").length === 0,
  "siblings pinned to the released version pass");
check(packedProblems(manifest({ dependencies: { "@metaobjectsdev/b": "1.3.5" } }), A, "1.4.0").length === 1, "a stale sibling pin is refused");
for (const kind of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]) {
  check(packedProblems(manifest({ [kind]: { "@metaobjectsdev/b": "workspace:*" } }), A, "1.4.0").length === 1, `workspace:* in ${kind} is refused`);
}
check(packedProblems(manifest({ version: "1.3.5" }), A, "1.4.0").length === 1, "a tarball at another version is refused");

check(distTag("1.4.0") === "latest" && distTag("1.4.0-rc.1") === "next", "a release candidate goes to next, a release to latest");

const packed = ["a", "b"].map((n) => ({ name: n, version: "1.4.0", file: `${n}.tgz` }));
const plan = (a, b) => publishPlan(packed, new Map([["a", a], ["b", b]]));
const fresh = plan(["1.3.5"], ["1.3.5"]);
check(fresh.refusal === null && fresh.publish.map((p) => p.name).join() === "a,b", "a new version publishes in the given order");
const half = plan(["1.3.5", "1.4.0"], ["1.3.5"]);
check(half.refusal === null && half.publish.map((p) => p.name).join() === "b", "a re-run finishes a half-done publish");
check(plan(["1.4.0"], ["1.4.0"]).refusal?.includes("already on npm"), "a re-run of a finished publish is refused, not green");
check(plan(["1.3.5"], null).refusal?.includes("npm has no package named b"), "a never-published name stops the set before the first upload");
check(publishPlan([], new Map()).refusal !== null, "an empty set is refused");

check(!npmSupportsTrustedPublishing("10.9.4") && !npmSupportsTrustedPublishing("11.5.0"), "an npm without trusted publishing is refused");
check(npmSupportsTrustedPublishing("11.5.1") && npmSupportsTrustedPublishing("11.10.0") && npmSupportsTrustedPublishing("12.0.0"), "a newer npm is accepted");

if (fails > 0) {
  console.error(`\n${fails} check(s) failed`);
  process.exit(1);
}
console.log("\nall checks passed");

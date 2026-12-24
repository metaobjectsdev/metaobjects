#!/usr/bin/env node
// Tests for scripts/npm-tarballs.mjs — what may be published or staged to npm.
//
//   node scripts/test-npm-tarballs.mjs

import { mkdtempSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { distTag, npmSupportsStage, npmSupportsTrustedPublishing, packedProblems, publishPlan, stagePlan } from "./npm-tarballs.mjs";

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

// ── the staging route: the probe, and what a re-run skips ─────────────────────────
// The probe is a feature check, not a version table, so it is driven with fake npm binaries.
const fakeBin = mkdtempSync(join(tmpdir(), "npm-stage-probe-"));
const fakeNpm = (name, exitCode) => {
  const file = join(fakeBin, name);
  writeFileSync(file, `#!/bin/sh\nexit ${exitCode}\n`);
  chmodSync(file, 0o755);
  return file;
};
check(npmSupportsStage(fakeNpm("npm-with-stage", 0)), "an npm whose `stage --help` exits 0 is accepted");
check(!npmSupportsStage(fakeNpm("npm-without-stage", 1)), "an npm without the stage command is refused");
check(!npmSupportsStage(join(fakeBin, "npm-not-installed")), "a missing npm binary is refused, not thrown");

const sp = [
  { name: "@metaobjectsdev/a", version: "1.4.0", file: "a.tgz" },
  { name: "@metaobjectsdev/b", version: "1.4.0", file: "b.tgz" },
  { name: "@metaobjectsdev/c", version: "1.4.0", file: "c.tgz" },
];
const splan = (published, staged) => stagePlan(sp, new Map(published), staged);
const sfresh = splan([["@metaobjectsdev/a", ["1.3.5"]], ["@metaobjectsdev/b", ["1.3.5"]], ["@metaobjectsdev/c", ["1.3.5"]]], []);
check(sfresh.refusal === null && sfresh.stage.map((p) => p.name).join() === "@metaobjectsdev/a,@metaobjectsdev/b,@metaobjectsdev/c" && sfresh.skip.length === 0,
  "a fresh set stages in tier order");
const spartial = splan([["@metaobjectsdev/a", ["1.3.5", "1.4.0"]], ["@metaobjectsdev/b", ["1.3.5"]], ["@metaobjectsdev/c", ["1.3.5"]]],
  [{ packageName: "@metaobjectsdev/b", version: "1.4.0", status: "staged" }]);
check(spartial.stage.map((p) => p.name).join() === "@metaobjectsdev/c" && spartial.skip.map((p) => p.name).join() === "@metaobjectsdev/a,@metaobjectsdev/b",
  "a re-run skips what is already live or already staged");
const srejected = splan([["@metaobjectsdev/a", ["1.3.5"]], ["@metaobjectsdev/b", ["1.3.5"]], ["@metaobjectsdev/c", ["1.3.5"]]],
  [{ packageName: "@metaobjectsdev/a", version: "1.4.0", status: "rejected" }]);
check(srejected.stage.map((p) => p.name).join() === "@metaobjectsdev/a,@metaobjectsdev/b,@metaobjectsdev/c",
  "a rejected staged entry frees its version for re-staging");
check(splan([["@metaobjectsdev/a", null], ["@metaobjectsdev/b", null], ["@metaobjectsdev/c", null]], []).refusal === null,
  "a name npm has never seen is not a refusal — staged publishing creates new packages");
check(stagePlan([], new Map(), []).refusal !== null, "an empty set is refused");

if (fails > 0) {
  console.error(`\n${fails} check(s) failed`);
  process.exit(1);
}
console.log("\nall checks passed");

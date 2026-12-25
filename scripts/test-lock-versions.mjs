#!/usr/bin/env node
// Tests for scripts/lock-versions.mjs — a release moves its own version numbers in bun.lock and
// keeps every tested dependency version.
//
//   node scripts/test-lock-versions.mjs

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { relockProblem, setLockVersions } from "./lock-versions.mjs";
import { publishSet } from "./publish-set.mjs";

let fails = 0;
const check = (cond, label) => (cond ? console.log(`ok:   ${label}`) : (console.error(`FAIL: ${label}`), fails++));
const thrown = (fn) => { try { fn(); return ""; } catch (e) { return e instanceof Error ? e.message : String(e); } };

const LOCK = `{
  "lockfileVersion": 1,
  "workspaces": {
    "pkgs/a": {
      "name": "@x/a",
      "version": "1.0.0",
      "dependencies": {
        "version": "1.0.0",
      },
    },
    "pkgs/b": {
      "name": "@x/b",
      "version": "0.6.0",
    },
    "pkgs/c": {
      "name": "@x/c",
      "dependencies": {
        "version": "1.0.0",
      },
    },
  },
  "packages": {
    "third-party": ["third-party@1.0.0", "", {}, "sha512-abc"],
  }
}
`;

const bumped = setLockVersions(LOCK, ["pkgs/a"], "1.0.1");
check(bumped === LOCK.replace(`"@x/a",\n      "version": "1.0.0"`, `"@x/a",\n      "version": "1.0.1"`),
  "only the named package's own version line moves");
check(setLockVersions(bumped, ["pkgs/a"], "1.0.1") === bumped, "a second run changes nothing");
check(thrown(() => setLockVersions(LOCK, ["pkgs/zzz"], "1.0.1")).includes("pkgs/zzz"), "a package missing from the lock is refused");
check(thrown(() => setLockVersions(LOCK, ["pkgs/c"], "1.0.1")).includes("no version for pkgs/c"),
  "a block with no version of its own is refused, not filled from a nested dependency or the next block");

check(relockProblem(bumped, bumped) === null, "an unchanged lock passes");
const drifted = relockProblem(bumped, bumped.replace("third-party@1.0.0", "third-party@1.1.0"));
check(drifted !== null && drifted.includes("third-party@1.1.0"), "a moved dependency is refused and named");
check(relockProblem(bumped, `${bumped}extra`) !== null, "an added line is refused");

// The committed lock: the format this reads is bun's, so hold it to the real file.
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const real = readFileSync(join(root, "bun.lock"), "utf8");
const { lockstep, set } = publishSet();
const dirs = set.map((p) => p.dir);
check(setLockVersions(real, dirs, lockstep) === real, `the committed bun.lock records ${lockstep} for the lockstep set`);
const next = setLockVersions(real, dirs, "99.0.0").split("\n");
const moved = real.split("\n").filter((l, i) => l !== next[i]);
check(moved.length === set.length && moved.every((l) => l.trim().startsWith('"version":')),
  `a bump of the real lock moves ${set.length} version lines and nothing else`);

if (fails > 0) {
  console.error(`\n${fails} check(s) failed`);
  process.exit(1);
}
console.log("\nall checks passed");

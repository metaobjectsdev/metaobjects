#!/usr/bin/env node
// Moves OUR version numbers in bun.lock, and nothing else.
//
// `bun publish` and `bun pm pack` rewrite `workspace:*` from the workspace versions recorded in
// bun.lock, not from the live package.json, and a plain `bun install` does not refresh them. The
// release scripts used to get fresh ones by deleting bun.lock and resolving a new one, which
// also re-resolved every third-party range: the 1.3.5 cut picked up a bun-types nobody had
// tested, and stopped with npm already public. So the tested lock is kept, and only the
// `"version"` line of each package being released is rewritten in it.
//
//   node scripts/lock-versions.mjs           # lockstep set: package.json versions -> bun.lock
//   node scripts/lock-versions.mjs --check   # fail if bun.lock does not record them
//   import { setLockVersions, relockProblem } from "./lock-versions.mjs"

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { publishSet } from "./publish-set.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * `lock` with the recorded version of each workspace directory in `dirs` set to `version`.
 * Every other byte is returned as it came. Throws when a directory has no workspace block, or
 * its block records no version: publishing would then pin siblings to a number nobody chose.
 *
 * @param {string} lock the text of a bun.lock
 * @param {readonly string[]} dirs workspace directories, repo-relative (`client/web/packages/react`)
 * @param {string} version
 * @returns {string}
 */
export function setLockVersions(lock, dirs, version) {
  const lines = lock.split("\n");
  for (const dir of dirs) {
    const start = lines.indexOf(`    ${JSON.stringify(dir)}: {`);
    if (start === -1) throw new Error(`bun.lock has no workspace block for ${dir}`);
    const end = lines.indexOf("    },", start);
    // Six spaces: the block's own field, never one nested in its dependencies.
    const at = lines.findIndex((l, i) => i > start && i < end && /^ {6}"version": "[^"]*",?$/.test(l));
    const line = lines[at];
    if (line === undefined) throw new Error(`bun.lock records no version for ${dir}`);
    lines[at] = line.replace(/"version": "[^"]*"/, () => `"version": ${JSON.stringify(version)}`);
  }
  return lines.join("\n");
}

/**
 * Why a release must stop, or `null` when `actual` is exactly the lock `setLockVersions` wrote.
 *
 * @param {string} expected
 * @param {string} actual
 * @returns {string | null}
 */
export function relockProblem(expected, actual) {
  if (expected === actual) return null;
  const want = expected.split("\n");
  const got = actual.split("\n");
  const at = got.findIndex((l, i) => l !== want[i]);
  const line = at === -1 ? got.length : at;
  return "bun.lock changed beyond this release's own version numbers, so it no longer records the\n" +
    `  dependencies that were tested. First difference, line ${line + 1}:\n` +
    `    tested: ${(want[line] ?? "(end of file)").trim()}\n    now:    ${(got[line] ?? "(end of file)").trim()}\n` +
    "  Land the dependency change in its own commit, test it, and release from that.";
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = join(ROOT, "bun.lock");
  try {
    const { lockstep, set } = publishSet();
    const before = readFileSync(file, "utf8");
    const after = setLockVersions(before, set.map((p) => p.dir), lockstep);
    if (process.argv.includes("--check") && after !== before) {
      throw new Error(`bun.lock does not record ${lockstep} for the lockstep set — run: node scripts/lock-versions.mjs`);
    }
    if (after !== before) writeFileSync(file, after);
    console.log(`bun.lock records ${lockstep} for ${set.length} packages`);
  } catch (e) {
    console.error(`✗ ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
}

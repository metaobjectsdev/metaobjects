#!/usr/bin/env node
// A publish workflow must not publish a commit whose tests were never green. This is the check
// scripts/release.mjs makes in Phase 0 (scripts/lib/release-ci.mjs), run inside each publish
// workflow, so a pushed tag or a manual run cannot go around it.
//
//   node scripts/check-release-ci.mjs     # needs GH_TOKEN with `actions: read`, and some history
//
// `local-ci` must be green on the commit being published. A release tags version commits, made
// after the run and too new to have their own, so a green ancestor is accepted when every commit
// after it changes only version strings and release notes. That is decided from the content of each
// commit, never from its message. A commit whose own run FAILED is refused whatever its parent says.

import { execFileSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PORTS } from "./check-release-tag.mjs";
import { mavenVersion } from "./maven-coordinate.mjs";
import { localCiRefusal, readLocalCiRuns } from "./lib/release-ci.mjs";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
/** A release makes two version commits (npm, then the other registries). One more for a correction. */
const MAX_VERSION_COMMITS = 3;
/** Files a release rewrites that no registry ships. */
const RELEASE_NOTES = /^(?:CHANGELOG\.md|changelog\.d\/[^/]+\.md|examples\/showcase\/site-payload\.json)$/;
/** The last published release. Texts name it while the manifests on `main` can still be older. */
const PUBLISHED = "scripts/export-surface/baseline/ts.json";
const VERSION = /(?<![\d.])\d+\.\d+\.\d+(?:-?rc\.?\d+)?(?![\d]|\.\d)/g;
/** Where each released version is committed. The crates have no publish workflow, so PORTS lacks them. */
const MANIFESTS = [
  ...Object.values(PORTS),
  { file: "server/rust/Cargo.toml", read: (/** @type {string} */ text) => /^version\s*=\s*"([^"]+)"/m.exec(text)?.[1] },
];

/**
 * @typedef {{ path: string, status: string, sameMode: boolean, before: string, after: string }} Change
 */

/**
 * Why a commit is more than a version commit, or `null`. `bumps` holds `old→new` for each released
 * version moved by it or the few commits before it (`MAX_VERSION_COMMITS` in all); those are the only
 * edits allowed outside the release notes.
 *
 * @param {readonly Change[]} changes
 * @param {ReadonlySet<string>} bumps
 * @returns {string | null}
 */
export function notVersionOnly(changes, bumps) {
  for (const c of changes) {
    if (RELEASE_NOTES.test(c.path)) continue;
    if (c.status !== "M" || !c.sameMode) return `${c.path} was added, deleted, renamed or changed mode`;
    const [before, after] = [c.before.split(VERSION), c.after.split(VERSION)];
    const [from, to] = [c.before.match(VERSION) ?? [], c.after.match(VERSION) ?? []];
    const onlyBumps = before.length === after.length && before.every((text, i) => text === after[i]) &&
      from.every((v, i) => v === to[i] || bumps.has(`${v}→${to[i]}`));
    if (!onlyBumps) return `${c.path} changed more than a released version`;
  }
  return null;
}

/**
 * Walks from `sha` to the nearest commit with a green run. Pure: `runs`, `parent` and `versionOnly`
 * are passed in, so the tests need neither GitHub nor a repository.
 *
 * @param {string} sha
 * @param {string} ref what to name in the "start a run" command
 * @param {{ runs: (sha: string) => unknown, parent: (sha: string) => string | null, versionOnly: (sha: string) => string | null }} read
 * @returns {{ green: string } | { refusal: string }}
 */
export function findGreen(sha, ref, { runs, parent, versionOnly }) {
  let at = sha;
  /** @type {string | null} */
  let first = null;
  for (let step = 0; ; step++) {
    const result = runs(at);
    const refusal = localCiRefusal(at, ref, result);
    if (refusal === null) return { green: at };
    first ??= refusal;
    const run = Array.isArray(result) ? result[0] : undefined;
    const undecided = Array.isArray(result) && (run === undefined || run.status !== "completed" || run.conclusion === "cancelled");
    if (!undecided) return { refusal };
    if (step === MAX_VERSION_COMMITS) return { refusal: `${first}\n  None of its ${step} parents has a green run either.` };
    const why = versionOnly(at);
    if (why !== null) return { refusal: `${first}\n  Its parent's run does not count: in ${at.slice(0, 9)}, ${why}.` };
    const up = parent(at);
    if (up === null) return { refusal: `${first}\n  The parent of ${at.slice(0, 9)} is not in this checkout.` };
    at = up;
  }
}

const git = (/** @type {string[]} */ ...args) => execFileSync("git", ["-C", REPO, ...args], { encoding: "utf8", maxBuffer: 1 << 28 });

/** @param {string} sha @returns {string[]} */
const parents = (sha) => git("show", "-s", "--format=%P", sha).trim().split(" ").filter(Boolean);

/** @param {string} sha @returns {string | null} */
export function commitNotVersionOnly(sha) {
  const [parent, second] = parents(sha);
  if (parent === undefined || second !== undefined) return "there is not exactly one parent (a merge, or a checkout without history)";
  const show = (/** @type {string} */ at, /** @type {string} */ path) => git("show", `${at}:${path}`);
  /** @type {Set<string>} */
  const bumps = new Set();
  for (let at = sha, step = 0; step < MAX_VERSION_COMMITS; step++) {
    const [up] = parents(at);
    if (up === undefined) break;
    for (const m of MANIFESTS) bumps.add(`${m.read(show(up, m.file))}→${m.read(show(at, m.file))}`);
    // The npm bump also moves the text that names the last published release (and its Maven number).
    const [from, to] = [up, at].map((c) => PORTS.npm.read(show(c, PORTS.npm.file)));
    if (from !== undefined && to !== undefined && from !== to) {
      const published = JSON.parse(show(up, PUBLISHED)).release;
      bumps.add(`${published}→${to}`).add(`${mavenVersion(published)}→${mavenVersion(to)}`);
    }
    at = up;
  }
  const changes = git("diff", "--raw", "--no-renames", "-z", parent, sha).split("\0").slice(0, -1);
  /** @type {Change[]} */
  const read = [];
  for (let i = 0; i < changes.length; i += 2) {
    const [oldMode, newMode, , , status = ""] = (changes[i] ?? "").slice(1).split(" ");
    const path = changes[i + 1] ?? "";
    const text = status === "M" && !RELEASE_NOTES.test(path);
    read.push({ path, status, sameMode: oldMode === newMode, before: text ? show(parent, path) : "", after: text ? show(sha, path) : "" });
  }
  return notVersionOnly(read, bumps);
}

/** The checked-out commit and what `findGreen` reads about it. */
export function releaseCommitReader() {
  return {
    sha: git("rev-parse", "HEAD").trim(),
    ref: process.env.GITHUB_REF_NAME ?? git("rev-parse", "--abbrev-ref", "HEAD").trim(),
    commits: {
      runs: readLocalCiRuns,
      parent: (/** @type {string} */ at) => parents(at)[0] ?? null,
      versionOnly: commitNotVersionOnly,
    },
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const { sha, ref, commits } = releaseCommitReader();
  const verdict = findGreen(sha, ref, commits);
  if ("refusal" in verdict) {
    console.error(`✗ not publishing: ${verdict.refusal}`);
    process.exit(1);
  }
  console.log(verdict.green === sha
    ? `✓ local-ci is green on ${sha.slice(0, 9)}`
    : `✓ local-ci is green on ${verdict.green.slice(0, 9)}, and only version commits follow it`);
}

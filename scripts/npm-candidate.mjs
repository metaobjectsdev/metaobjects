#!/usr/bin/env node
// Writes a release candidate's version into this checkout, for the `candidate` input of
// .github/workflows/publish-npm.yml. It edits the runner's copy only: a pre-release version is
// never committed (scripts/check-no-prerelease-versions.sh).
//
//   node scripts/npm-candidate.mjs <X.Y.Z-rc.N>
//
// The version must be above the committed one and free on npm for every lockstep package. Each
// package then carries the notes of the unreleased work, as a private candidate does.

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { FRAGMENT_DIR, assembleChangelog, readFragments } from "./lib/changelog-fragments.mjs";
import { setLockVersions } from "./lock-versions.mjs";
import { isCandidate, publishedVersions } from "./npm-tarballs.mjs";
import { publishSet } from "./publish-set.mjs";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * The CHANGELOG a candidate's packages carry: every section above the released version's own
 * `## [<released>]` heading (the notes this candidate is tested against), then one line pointing
 * at the full history at that release's tag. The whole file when the released version is unknown
 * or has no section. Trimmed because the full file is over a megabyte, carried by every package.
 *
 * @param {string} markdown
 * @param {string | null | undefined} released
 */
export function candidateChangelog(markdown, released) {
  if (!released) return markdown;
  const at = markdown.search(new RegExp(`^## \\[${released.replaceAll(".", "\\.")}\\]`, "m"));
  if (at === -1) return markdown;
  return `${markdown.slice(0, at)}## Earlier releases\n\n` +
    `The notes for ${released} and every release before it: ` +
    `https://github.com/metaobjectsdev/metaobjects/blob/v${released}/CHANGELOG.md\n`;
}

/**
 * An npm manifest as a candidate ships it: at `version`, with the CHANGELOG.md beside it packed.
 * @template {{ files?: unknown }} T
 * @param {T} pkg
 * @param {string} version
 */
export function candidateManifest(pkg, version) {
  const out = { ...pkg, version };
  if (Array.isArray(out.files) && !out.files.includes("CHANGELOG.md")) out.files = [...out.files, "CHANGELOG.md"];
  return out;
}

/** `[x, y, z, n]`; a final version sorts above every candidate of it. @param {string} version */
function parts(version) {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-rc\.(\d+))?$/.exec(version);
  if (!m) throw new Error(`cannot compare the committed version ${version}`);
  return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? Infinity : Number(m[4])];
}

/**
 * Why `candidate` may not be made, or `null`.
 *
 * @param {string} candidate
 * @param {string} committed the version the manifests commit
 * @param {ReadonlyMap<string, readonly string[] | null>} published each package's versions on npm
 * @returns {string | null}
 */
export function candidateRefusal(candidate, committed, published) {
  if (!isCandidate(candidate)) return `${JSON.stringify(candidate)} is not a candidate version: expected X.Y.Z-rc.N`;
  const [want, have] = [parts(candidate), parts(committed)];
  const at = want.findIndex((n, i) => n !== have[i]);
  if (at === -1 || Number(want[at]) < Number(have[at])) return `${candidate} is not above the committed version ${committed}`;
  const taken = [...published].filter(([, versions]) => versions?.includes(candidate)).map(([name]) => name);
  if (taken.length > 0) return `${candidate} is already on npm for ${taken.join(", ")}; take the next number`;
  return null;
}

/**
 * Sets `version` in every lockstep package under `root` and in its bun.lock, and puts the notes of
 * the unreleased work beside each manifest. Returns the package names.
 *
 * @param {string} root
 * @param {string} version
 * @param {{ tierOrder?: string[] }} [opts] a test's own publish order
 */
export function writeCandidate(root, version, opts = {}) {
  const { lockstep, set } = publishSet({ root, ...opts });
  const notes = candidateChangelog(
    assembleChangelog(readFileSync(join(root, "CHANGELOG.md"), "utf8"), readFragments(join(root, FRAGMENT_DIR))), lockstep);
  const lock = join(root, "bun.lock");
  writeFileSync(lock, setLockVersions(readFileSync(lock, "utf8"), set.map((p) => p.dir), version));
  for (const { dir, pkg } of set) {
    writeFileSync(join(root, dir, "package.json"), `${JSON.stringify(candidateManifest(pkg, version), null, 2)}\n`);
    writeFileSync(join(root, dir, "CHANGELOG.md"), notes);
  }
  return set.map((p) => p.pkg.name);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const candidate = process.argv[2] ?? "";
  try {
    const { lockstep, set } = publishSet();
    // The form is checked before npm is asked, so a typing mistake is not reported as a network one.
    const refusal = candidateRefusal(candidate, lockstep, new Map()) ?? candidateRefusal(candidate, lockstep,
      new Map(await Promise.all(set.map(async ({ pkg }) => /** @type {const} */ ([pkg.name, await publishedVersions(pkg.name)])))));
    if (refusal !== null) throw new Error(refusal);
    console.log(`${writeCandidate(REPO, candidate).length} packages set to ${candidate} in this checkout (committed: ${lockstep})`);
  } catch (e) {
    console.error(`✗ ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
}

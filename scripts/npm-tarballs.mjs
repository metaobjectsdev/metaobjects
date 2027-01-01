#!/usr/bin/env node
// Packs the npm lockstep set, then stages or publishes the packed files.
//
//   node scripts/npm-tarballs.mjs pack <dir>                 # one checked .tgz per package
//   node scripts/npm-tarballs.mjs stage <dir> [--dry-run]    # STAGE those files; the owner approves
//   node scripts/npm-tarballs.mjs publish <dir> [--dry-run]  # publish those files, in tier order
//   node scripts/npm-tarballs.mjs publish <dir> [--dry-run] --candidate <X.Y.Z-rc.N>   # the same, to `rc`
//
// The default route is `stage` (docs/RELEASING.md): npm ends direct publishing with tokens that
// bypass 2FA (target January 2027), so `scripts/release.mjs` packs with bun, uploads each file
// with `npm stage publish`, and STOPS — nothing is live until the owner runs
// `npm stage approve <stage-id>` per package, with 2FA. `publish` is the manual-fallback route
// used by .github/workflows/publish-npm.yml, which publishes with GitHub's identity instead of a
// stored token (npm trusted publishing); it has no tag trigger.
//
// Two tools, because neither does both jobs. Only bun rewrites `workspace:*` to the released
// version (it reads bun.lock), and only npm can talk to the registry's staged/publish endpoints.
// So bun packs, and npm moves the file bun packed: what ships is byte for byte what was checked.

import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { YES_FLAG } from "./lib/owner-yes.mjs";
import { publishSet } from "./publish-set.mjs";

const REPO = fileURLToPath(new URL("..", import.meta.url));
const SCOPE = "@metaobjectsdev/";
const INDEX = "packages.json";
/** The first npm that publishes with a trusted publisher. */
const MIN_NPM = [11, 5, 1];

/**
 * @typedef {{ name: string, version: string, file: string }} Packed
 * @typedef {Record<string, unknown> & { name?: string, version?: string }} Manifest
 */

/**
 * What is wrong with a packed manifest, one line each: every sibling must be pinned to exactly the
 * released version, and no `workspace:` range may survive.
 *
 * @param {Manifest} manifest the package.json inside the tarball
 * @param {string} name
 * @param {string} version
 * @returns {string[]}
 */
export function packedProblems(manifest, name, version) {
  const problems = [];
  if (manifest.name !== name) problems.push(`packed as ${manifest.name}, expected ${name}`);
  if (manifest.version !== version) problems.push(`${name} packed at ${manifest.version}, expected ${version}`);
  for (const kind of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]) {
    for (const [dep, range] of Object.entries(/** @type {Record<string, string>} */ (manifest[kind] ?? {}))) {
      const ships = kind !== "devDependencies";
      if (range.startsWith("workspace:") || (ships && dep.startsWith(SCOPE) && range !== version)) {
        problems.push(`${name} ${kind} has ${dep}: ${range}, expected ${version}`);
      }
    }
  }
  return problems;
}

/** A release candidate goes to `next`; `latest` moves only for a full release. @param {string} version */
export const distTag = (version) => (version.includes("-") ? "next" : "latest");

/** @param {string} version a strict X.Y.Z-rc.N, with no leading zeros */
export const isCandidate = (version) => /^(?:(?:0|[1-9]\d*)\.){2}(?:0|[1-9]\d*)-rc\.[1-9]\d*$/.test(version);

/**
 * The tag each packed file is published under. A run for a candidate publishes to `rc` and nothing
 * else, and only files packed at exactly that version, so it cannot move `latest` or `next`.
 *
 * @param {readonly Packed[]} packed
 * @param {string} [candidate] the version of the workflow's `candidate` input
 * @returns {(p: Packed) => string}
 */
export function publishTag(packed, candidate) {
  if (candidate === undefined) return (p) => distTag(p.version);
  if (!isCandidate(candidate)) throw new Error(`${JSON.stringify(candidate)} is not a candidate version: expected X.Y.Z-rc.N`);
  const other = packed.filter((p) => p.version !== candidate);
  if (other.length > 0) throw new Error(`this run is for ${candidate}, but it packed ${other.map((p) => `${p.name}@${p.version}`).join(", ")}`);
  return () => "rc";
}

/**
 * Whether this npm has the `stage` command. A feature probe, not a version table: `npm stage`
 * is newer than any npm version this repo pins, a pinned minimum would go stale, and the probe
 * answers the question the caller actually asks ("can I run `npm stage publish` here?").
 * Unknown commands exit non-zero; `npm stage --help` exits 0 when the command exists.
 *
 * @param {string} [npmBin] the npm to probe (a path, so a test can pass a fake)
 * @returns {boolean}
 */
export function npmSupportsStage(npmBin = "npm") {
  try {
    execFileSync(npmBin, ["stage", "--help"], { stdio: "pipe" });
    return true;
  } catch {
    return false;
  }
}

/**
 * A staged entry frees its version only when the registry marked it rejected. The status
 * vocabulary could not be verified against a live registry (it needs a logged-in account), so
 * the rule errs conservative: anything but an explicit reject occupies the version. The failure
 * direction is safe either way — re-staging a version the registry already holds fails loudly
 * at the registry ("you cannot publish a version that already exists as a staged version"),
 * never silently double-stages.
 *
 * @param {{ status?: string }} entry one item of `npm stage list --json`
 * @returns {boolean}
 */
function stageEntryRejected(entry) {
  return String(entry.status ?? "").toLowerCase() === "rejected";
}

/**
 * Which packed files to stage, and which a re-run skips. A package is skipped when its version
 * is ALREADY LIVE on npm (approved since a previous partial run) or ALREADY STAGED (waiting on
 * the owner's approval) — "a re-run after a partial staging skips what is already staged or
 * live". Unlike `publishPlan` this never refuses a name npm has never seen: staged publishing
 * creates new packages. Only an empty set is a refusal.
 *
 * @param {readonly Packed[]} packed in tier order
 * @param {ReadonlyMap<string, readonly string[] | null>} published each package's versions on npm, `null` for a name npm has never seen
 * @param {ReadonlyArray<{ packageName?: string, version?: string, status?: string }>} staged the account's staged entries (`npm stage list --json`)
 * @returns {{ stage: Packed[], skip: Packed[], refusal: string | null }}
 */
export function stagePlan(packed, published, staged) {
  const occupies = (/** @type {Packed} */ p) =>
    published.get(p.name)?.includes(p.version) === true ||
    staged.some((s) => (s.packageName ?? undefined) === p.name && s.version === p.version && !stageEntryRejected(s));
  const skip = packed.filter(occupies);
  const stage = packed.filter((p) => !skip.includes(p));
  return { stage, skip, refusal: packed.length === 0 ? "no packages were packed" : null };
}

/**
 * Which files to publish, or why none may be. `published` holds each package's versions on npm,
 * `null` for a name npm has never seen. Decided for the whole set before the first upload,
 * because npm versions are permanent.
 *
 * @param {readonly Packed[]} packed in tier order
 * @param {ReadonlyMap<string, readonly string[] | null>} published
 * @returns {{ publish: Packed[], skip: Packed[], refusal: string | null }}
 */
export function publishPlan(packed, published) {
  const unknown = packed.filter((p) => !published.get(p.name)).map((p) => p.name);
  const skip = packed.filter((p) => published.get(p.name)?.includes(p.version));
  const publish = packed.filter((p) => !skip.includes(p));
  let refusal = null;
  if (packed.length === 0) refusal = "no packages were packed";
  else if (unknown.length > 0) {
    refusal = `npm has no package named ${unknown.join(", ")}. A trusted publisher can only be registered on a ` +
      "package that exists, so the owner creates a new name first (docs/RELEASING.md, \"Prerequisites\" and \"Releasing a pack\")";
  } else if (publish.length === 0) {
    refusal = `all ${packed.length} packages are already on npm at ${packed[0]?.version}: nothing to publish`;
  }
  return { publish, skip, refusal };
}

/** @param {string} have @returns {boolean} */
export function npmSupportsTrustedPublishing(have) {
  const v = have.split(".").map((n) => Number.parseInt(n, 10));
  for (const [i, min] of MIN_NPM.entries()) {
    const part = v[i] ?? 0;
    if (part !== min) return part > min;
  }
  return true;
}

/**
 * Packs the whole lockstep set into `dir` with bun and writes the `packages.json` index, after
 * checking every packed manifest pins its siblings to the released version. Shared by the
 * workflow's pack job and by `scripts/release.mjs`, so both routes stage/publish byte-identical
 * files checked by the same code.
 *
 * @param {string} dir
 */
export function pack(dir) {
  mkdirSync(dir, { recursive: true });
  const { lockstep, set } = publishSet();
  /** @type {Packed[]} */
  const packed = [];
  const problems = [];
  for (const { dir: pkgDir, pkg } of set) {
    execFileSync("bun", ["pm", "pack", "--destination", dir], { cwd: join(REPO, pkgDir), stdio: ["ignore", "ignore", "inherit"] });
    const file = `${pkg.name.replace("@", "").replace("/", "-")}-${lockstep}.tgz`;
    const manifest = JSON.parse(execFileSync("tar", ["-xzOf", join(dir, file), "package/package.json"], { encoding: "utf8" }));
    problems.push(...packedProblems(manifest, pkg.name, lockstep));
    packed.push({ name: pkg.name, version: lockstep, file });
  }
  if (problems.length > 0) throw new Error(`the packed files are not publishable:\n  ${problems.join("\n  ")}`);
  writeFileSync(join(dir, INDEX), `${JSON.stringify(packed, null, 2)}\n`);
  console.log(`packed ${packed.length} packages at ${lockstep}; every sibling is pinned to it`);
}

/** @param {string} name @returns {Promise<string[] | null>} */
export async function publishedVersions(name) {
  const r = await fetch(`https://registry.npmjs.org/${name.replace("/", "%2f")}`, {
    headers: { accept: "application/vnd.npm.install-v1+json" }, signal: AbortSignal.timeout(15_000),
  });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`npm answered HTTP ${r.status} for ${name}, so what is already published is unknown`);
  return Object.keys((await r.json()).versions ?? {});
}

/** @returns {Promise<Array<Record<string, unknown>>>} */
async function stagedEntries() {
  let json;
  try {
    json = execFileSync("npm", ["stage", "list", "--json"], { encoding: "utf8", maxBuffer: 1 << 26 });
  } catch (e) {
    throw new Error(`cannot list staged packages (\`npm stage list --json\` failed — is npm logged in?): ${e instanceof Error ? e.message : String(e)}`);
  }
  try {
    const parsed = JSON.parse(json);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    throw new Error(`could not parse \`npm stage list --json\` output — npm printed something that is not JSON`);
  }
}

/**
 * The staged entry for one packed file, newest first, or `null` when the account has none.
 * @param {ReadonlyArray<Record<string, unknown>>} entries
 * @param {Packed} p
 * @returns {Record<string, unknown> | null}
 */
function newestStagedFor(entries, p) {
  const mine = entries.filter((s) =>
    (s.packageName ?? undefined) === p.name && s.version === p.version && !stageEntryRejected(/** @type {{ status?: string }} */ (s)));
  if (mine.length === 0) return null;
  return [...mine].sort((a, b) => String(a.createdAt ?? "").localeCompare(String(b.createdAt ?? ""))).at(-1) ?? null;
}

/**
 * Stages the packed files in `dir` with `npm stage publish` — uploads each tarball to the
 * registry WITHOUT publishing it; the owner approves with 2FA afterwards. Prints the staged ids
 * in tier order with the exact approve commands, and never runs `npm stage approve` itself.
 * A re-run skips what is already staged or live.
 *
 * @param {string} dir a directory `pack()` made
 * @param {{ dryRun?: boolean }} [opts]
 * @returns {Promise<{ stage: Packed[], skip: Packed[] }>}
 */
export async function stage(dir, opts = {}) {
  const dryRun = opts.dryRun === true;
  if (!npmSupportsStage()) {
    const have = execFileSync("npm", ["--version"], { encoding: "utf8" }).trim();
    throw new Error(`npm ${have} has no \`npm stage\` command — the staged-publishing route needs an npm that does (upgrade npm; docs/RELEASING.md, "Prerequisites")`);
  }
  /** @type {Packed[]} */
  const packed = JSON.parse(readFileSync(join(dir, INDEX), "utf8"));
  const published = new Map(await Promise.all(packed.map(async (p) => /** @type {const} */ ([p.name, await publishedVersions(p.name)]))));
  const plan = stagePlan(packed, published, await stagedEntries());
  for (const p of plan.skip) console.log(`  · ${p.name}@${p.version} is already live or staged — skipping`);
  if (plan.refusal !== null) {
    if (!dryRun) throw new Error(plan.refusal);
    console.log(`dry run: a real run would stop here: ${plan.refusal}`);
  }
  if (dryRun) {
    for (const p of plan.stage) console.log(`  would stage ${p.name}@${p.version} --access public --tag ${distTag(p.version)}`);
    console.log("dry run: nothing was staged");
    return plan;
  }
  for (const p of plan.stage) {
    execFileSync("npm", ["stage", "publish", join(dir, p.file), "--access", "public", "--tag", distTag(p.version)], { stdio: "inherit" });
  }
  // Re-read the staged list so the approve commands name real ids (a staged package shares the
  // version uniqueness index with a published one, so a name+version match is the entry).
  const after = await stagedEntries();
  const version = packed[0]?.version ?? "?";
  console.log(`\n${plan.stage.length} package(s) staged for ${version}; NOTHING is live until the owner approves.`);
  console.log("The owner approves each staged package with 2FA, in this order (dependencies first):");
  let actionable = 0;
  for (const p of packed) {
    const live = published.get(p.name)?.includes(p.version) === true;
    const entry = live ? null : newestStagedFor(after, p);
    if (live) {
      console.log(`  ✓ ${p.name}@${p.version}  live on npm (approved earlier)`);
    } else if (entry && typeof entry.id === "string") {
      actionable++;
      console.log(`  → ${p.name}@${p.version}  tag=${distTag(p.version)}  npm stage approve ${entry.id}`);
    } else {
      console.log(`  ✗ ${p.name}@${p.version}  no staged entry found — check \`npm stage list\``);
    }
  }
  if (actionable > 0) {
    console.log(`\nOne command per package — there is no batch approve; each \`npm stage approve\` prompts for 2FA.`);
    console.log(`After every package is approved and live:  bun run release ${version} --finalize ${YES_FLAG} ${version}`);
  }
  return plan;
}

/** @param {string} dir @param {boolean} dryRun @param {string} [candidate] */
async function publish(dir, dryRun, candidate) {
  const npm = execFileSync("npm", ["--version"], { encoding: "utf8" }).trim();
  if (!npmSupportsTrustedPublishing(npm)) throw new Error(`npm ${npm} cannot publish with a trusted publisher; ${MIN_NPM.join(".")} or later can`);
  /** @type {Packed[]} */
  const packed = JSON.parse(readFileSync(join(dir, INDEX), "utf8"));
  const tag = publishTag(packed, candidate);
  const published = new Map(await Promise.all(packed.map(async (p) => /** @type {const} */ ([p.name, await publishedVersions(p.name)]))));
  const plan = publishPlan(packed, published);
  for (const p of plan.skip) console.log(`  · ${p.name}@${p.version} is already on npm`);
  if (plan.refusal !== null) {
    if (!dryRun) throw new Error(plan.refusal);
    console.log(`dry run: a real run would stop here: ${plan.refusal}`);
  }
  // A dry run covers every file. --force skips npm's "already published" stop, which would
  // otherwise end a rehearsal on a released commit; with --dry-run nothing is uploaded.
  for (const p of dryRun ? packed : plan.publish) {
    const args = ["publish", join(dir, p.file), "--access", "public", "--tag", tag(p)];
    execFileSync("npm", dryRun ? [...args, "--dry-run", "--force"] : args, { stdio: "inherit" });
    console.log(`  ✓ ${p.name}@${p.version}${dryRun ? " (dry run, not published)" : ""}`);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const [mode, dir, ...flags] = process.argv.slice(2);
  // `--candidate <version>` comes last; an empty or missing version is refused, never ignored.
  const at = flags.indexOf("--candidate");
  const candidate = at === -1 ? undefined : flags.splice(at).slice(1).join(" ");
  const flag = flags.length > 1 ? flags.join(" ") : flags[0];
  try {
    if (candidate !== undefined && mode !== "publish") throw new Error("--candidate goes with publish only");
    if (mode === "pack" && dir && flag === undefined) pack(resolve(dir));
    else if (mode === "stage" && dir && (flag === undefined || flag === "--dry-run")) await stage(resolve(dir), { dryRun: flag === "--dry-run" });
    else if (mode === "publish" && dir && (flag === undefined || flag === "--dry-run")) await publish(resolve(dir), flag === "--dry-run", candidate);
    else throw new Error("usage: npm-tarballs.mjs pack <dir> | stage <dir> [--dry-run] | publish <dir> [--dry-run] [--candidate <X.Y.Z-rc.N>]");
  } catch (e) {
    console.error(`✗ ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
}

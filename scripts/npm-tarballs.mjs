#!/usr/bin/env node
// Packs the npm lockstep set and publishes the packed files, for .github/workflows/publish-npm.yml.
//
//   node scripts/npm-tarballs.mjs pack <dir>                 # one checked .tgz per package
//   node scripts/npm-tarballs.mjs publish <dir> [--dry-run]  # publish those files, in tier order
//
// Two tools, because neither does both jobs. Only bun rewrites `workspace:*` to the released
// version (it reads bun.lock), and only npm can publish with GitHub's identity instead of a stored
// token (npm trusted publishing). So bun packs, and npm publishes the file bun packed: what ships
// is byte for byte what was checked.

import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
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
      "package that exists, so publish a new name once with a token (docs/RELEASING.md, \"A brand-new package\")";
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

/** @param {string} dir */
function pack(dir) {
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
async function publishedVersions(name) {
  const r = await fetch(`https://registry.npmjs.org/${name.replace("/", "%2f")}`, {
    headers: { accept: "application/vnd.npm.install-v1+json" }, signal: AbortSignal.timeout(15_000),
  });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`npm answered HTTP ${r.status} for ${name}, so what is already published is unknown`);
  return Object.keys((await r.json()).versions ?? {});
}

/** @param {string} dir @param {boolean} dryRun */
async function publish(dir, dryRun) {
  const npm = execFileSync("npm", ["--version"], { encoding: "utf8" }).trim();
  if (!npmSupportsTrustedPublishing(npm)) throw new Error(`npm ${npm} cannot publish with a trusted publisher; ${MIN_NPM.join(".")} or later can`);
  /** @type {Packed[]} */
  const packed = JSON.parse(readFileSync(join(dir, INDEX), "utf8"));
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
    const args = ["publish", join(dir, p.file), "--access", "public", "--tag", distTag(p.version)];
    execFileSync("npm", dryRun ? [...args, "--dry-run", "--force"] : args, { stdio: "inherit" });
    console.log(`  ✓ ${p.name}@${p.version}${dryRun ? " (dry run, not published)" : ""}`);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const [mode, dir, flag] = process.argv.slice(2);
  try {
    if (mode === "pack" && dir && flag === undefined) pack(resolve(dir));
    else if (mode === "publish" && dir && (flag === undefined || flag === "--dry-run")) await publish(resolve(dir), flag === "--dry-run");
    else throw new Error("usage: npm-tarballs.mjs pack <dir> | publish <dir> [--dry-run]");
  } catch (e) {
    console.error(`✗ ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
}

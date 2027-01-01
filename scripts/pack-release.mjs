#!/usr/bin/env node
/**
 * The npm release of the independent packs (ADR-0069 §8). Core's release never publishes a pack,
 * and this never touches a core package: it reads `packs/` only.
 *
 *   node scripts/pack-release.mjs plan         # which packs go out, in order, and which do not
 *   node scripts/pack-release.mjs pack <dir>   # build and pack those, and write <dir>/packages.json
 *   node scripts/pack-release.mjs names        # every published pack's npm name, in order
 *   node scripts/pack-release.mjs tag          # after the publish: print the tag of each live version
 *
 * `node scripts/npm-tarballs.mjs publish <dir>` uploads what `pack` made. `.github/workflows/
 * publish-packs.yml` runs both. A pack goes out when `pack.json` says `publish: true` and its
 * version is newer than its last `pack-<name>-v<X.Y.Z>` tag, so each pack keeps its own line and a
 * run releases only what was bumped. `tag` pushes nothing.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { REPO_ROOT, packReleases, publishedPacks, readPack, siblingPacks } from "./lib/pack-package.mjs";
import { packTagState, parseSemver } from "./lib/pack-versions.mjs";

/**
 * True when moving from `from` to `to` falls outside `^from` (so a pack that stayed behind on
 * `^from` would cause npm to install two copies).
 * @param {string} from
 * @param {string} to
 */
function breaksCaret(from, to) {
  const [fMaj, fMin, fPat] = parseSemver(from);
  const [tMaj, tMin, tPat] = parseSemver(to);
  if (fMaj === 0 && fMin === 0) return tMaj !== 0 || tMin !== 0 || tPat !== fPat;
  if (fMaj === 0) return tMaj !== 0 || tMin !== fMin;
  return tMaj !== fMaj;
}

/**
 * What a run releases. A pack already tagged at its version is left alone; a pack behind its tag is
 * refused, one released on top of a sibling, direct or through another pack, that changed and was
 * not bumped is refused (because the released pack was tested with code its users would not get),
 * and a breaking bump (outside `^lastVersion`, such as `0.1` to `0.2`) is refused when a pack that
 * depends on it stays behind (because npm would install two copies).
 *
 * @param {{ name: string, version: string, lastVersion: string | null, cmp: number, changed: boolean, siblings: string[] }[]} packs in dependency order
 */
export function releasePlan(packs) {
  const release = packs.filter((p) => p.lastVersion === null || p.cmp > 0);
  const stale = packs.filter((p) => p.lastVersion !== null && p.cmp === 0 && p.changed);
  const refusals = packs.filter((p) => p.lastVersion !== null && p.cmp < 0)
    .map((p) => `${p.name}: version ${p.version} is behind its last release ${p.lastVersion}`);
  const needs = new Map();
  for (const p of packs) needs.set(p.name, new Set(p.siblings.flatMap((s) => [s, ...(needs.get(s) ?? [])])));
  for (const p of release) {
    for (const s of stale.filter((q) => needs.get(p.name).has(q.name))) {
      refusals.push(`${p.name} depends on ${s.name}, which changed since ${s.lastVersion}: bump ${s.name} too`);
    }
  }
  const releaseNames = new Set(release.map((p) => p.name));
  const breaking = release.filter((p) => p.lastVersion !== null && breaksCaret(p.lastVersion, p.version));
  for (const p of packs) {
    if (releaseNames.has(p.name) || p.cmp < 0) continue;
    for (const s of breaking.filter((q) => p.siblings.includes(q.name))) {
      refusals.push(`${p.name} depends on ${s.name}, which moved from ${s.lastVersion} to ${s.version} (outside ^${s.lastVersion}): bump ${p.name} too`);
    }
  }
  return { release: release.map((p) => p.name), stale: stale.map((p) => p.name), refusals };
}

const states = () => publishedPacks().map((name) => {
  const { manifest, pkg } = readPack(name);
  return { name, version: manifest.version, siblings: siblingPacks(pkg), ...packTagState(name, manifest.version) };
});

function plan() {
  const packs = states();
  const result = releasePlan(packs);
  for (const p of packs) {
    const why = result.release.includes(p.name) ? "to release" : result.stale.includes(p.name) ? "changed since its release, not bumped: stays as it is" : "released";
    console.log(`  ${p.name}@${p.version}  ${why}`);
  }
  if (result.refusals.length > 0) throw new Error(`cannot release:\n  ${result.refusals.join("\n  ")}`);
  if (result.release.length === 0) throw new Error("every published pack is already tagged at its version: nothing to release");
  return result.release;
}

/** @param {string} outDir */
async function pack(outDir) {
  const names = plan();
  mkdirSync(outDir, { recursive: true });
  const work = mkdtempSync(join(process.env.DEV_SCRATCH ?? tmpdir(), "mo-pack-release-"));
  try {
    const index = await packReleases(names, outDir, work);
    writeFileSync(join(outDir, "packages.json"), `${JSON.stringify(index, null, 2)}\n`);
    console.log(`packed ${index.map((p) => `${p.name}@${p.version}`).join(", ")}`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

async function tag() {
  const sha = execFileSync("git", ["-C", REPO_ROOT, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const tags = [];
  for (const name of plan()) {
    const { manifest, pkg } = readPack(name);
    const res = await fetch(`https://registry.npmjs.org/${pkg.name.replace("/", "%2f")}/${manifest.version}`, { signal: AbortSignal.timeout(15_000) });
    if (res.status !== 200) throw new Error(`${pkg.name}@${manifest.version} is not on npm (HTTP ${res.status}), so it gets no tag`);
    tags.push(`pack-${name}-v${manifest.version}`);
  }
  console.log(`\nAll of them are on npm. HEAD is ${sha}; it must be the commit the publish run shows.`);
  for (const t of tags) console.log(`git tag ${t} ${sha}`);
  console.log(`git push origin ${tags.join(" ")}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const [mode, dir] = process.argv.slice(2);
  try {
    if (mode === "plan" && dir === undefined) plan();
    else if (mode === "pack" && dir !== undefined) await pack(resolve(dir));
    else if (mode === "names" && dir === undefined) for (const n of publishedPacks()) console.log(readPack(n).pkg.name);
    else if (mode === "tag" && dir === undefined) await tag();
    else throw new Error("usage: pack-release.mjs plan | pack <dir> | names | tag");
  } catch (e) {
    console.error(`✗ ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
}

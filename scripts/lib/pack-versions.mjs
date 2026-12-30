/** Versions of an independent pack against its own `pack-<name>-v<X.Y.Z>` tags (ADR-0069 §8). */
import { execFileSync } from "node:child_process";
import { REPO_ROOT } from "./pack-package.mjs";

/** Parse a strict `X.Y.Z` version tuple. */
export function parseSemver(version) {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!m) throw new Error(`expected X.Y.Z version, got "${version}"`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

/** Compare two `X.Y.Z` strings: -1 if a < b, 0 if equal, 1 if a > b. */
export function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] < pb[i] ? -1 : 1;
  }
  return 0;
}

/** The newest version `pack-<name>-v<X.Y.Z>` tags name, or null when the pack has none. */
export function lastTaggedVersion(name, tags) {
  const prefix = `pack-${name}-v`;
  return tags.map((t) => t.trim()).filter((t) => t.startsWith(prefix)).map((t) => t.slice(prefix.length))
    .filter((v) => /^\d+\.\d+\.\d+$/.test(v)).sort(compareSemver).at(-1) ?? null;
}

/** Where `version` stands against the pack's last tag, and whether the pack's files changed since. */
export function packTagState(name, version, root = REPO_ROOT) {
  const git = (...args) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8" });
  const tags = git("tag", "--list", `pack-${name}-v*`).split("\n");
  const lastVersion = lastTaggedVersion(name, tags);
  if (lastVersion === null) return { lastVersion, cmp: 1, changed: true };
  const diff = git("diff", "--name-only", `pack-${name}-v${lastVersion}`, "HEAD", "--", `packs/${name}`);
  return { lastVersion, cmp: compareSemver(version, lastVersion), changed: diff.trim() !== "" };
}

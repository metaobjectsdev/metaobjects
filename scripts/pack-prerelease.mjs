#!/usr/bin/env bun
/**
 * ADR-0069 §8 — Independent pack pre-release publisher (private npm registry).
 *
 * Publishes one independent pack (`packs/<name>/typescript`) as `<version>-rc.<N>`
 * to the configured private pre-release registry so an estate project can adopt and
 * run `meta verify` against it before flipping `publish: true` for public npm.
 *
 * Enforces the same safety model as `scripts/prerelease.mjs`:
 *   1. Target must equal the configured `MO_REGISTRY_BASE` host (or loopback).
 *   2. Independent deny-list of public registries (`registry.npmjs.org`, etc.).
 *   3. Scratch `HOME` with an isolated `.npmrc` (never reads user `~/.npmrc`).
 *   4. `bun publish --dry-run` output is parsed and its reported `Registry:` checked.
 *   5. Pack version gate against `pack-<name>-v<X.Y.Z>` git tags.
 *   6. Lowest-published-core floor test (`scripts/pack-core-floor-test.mjs`) unless `--skip-floor-test`.
 *   7. Temporary edits (`package.json`, copied `CHANGELOG.md`) are ALWAYS restored on exit.
 *
 * Usage:
 *   bun scripts/pack-prerelease.mjs <pack-name> [--dry-run] [--iter <N>] [--skip-floor-test]
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runCoreFloorTest } from "./pack-core-floor-test.mjs";

const REPO_ROOT = join(fileURLToPath(new URL("..", import.meta.url)));

export const PUBLIC_HOSTS = [
  "registry.npmjs.org",
  "registry.yarnpkg.com",
  "pypi.org",
  "upload.pypi.org",
  "files.pythonhosted.org",
  "test.pypi.org",
  "api.nuget.org",
  "www.nuget.org",
  "central.sonatype.com",
  "repo1.maven.org",
  "repo.maven.apache.org",
  "oss.sonatype.org",
  "s01.oss.sonatype.org",
];

/** Assert that `url` targets the configured private registry (or loopback) and is never public. */
export function assertPackRegistryTarget(url, expectedHost, what) {
  const u = new URL(url);
  if (PUBLIC_HOSTS.includes(u.hostname)) {
    throw new Error(`refusing to publish ${what}: ${u.hostname} is a PUBLIC registry`);
  }
  const loopback = ["localhost", "127.0.0.1", "::1"].includes(u.hostname);
  if (u.host !== expectedHost && !loopback) {
    throw new Error(`refusing to publish ${what}: ${u.host} is neither the configured registry (${expectedHost}) nor loopback`);
  }
  return url;
}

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

/**
 * ADR-0069 §8 pack version gate against `pack-<name>-v<X.Y.Z>` git tags.
 *
 * - No prior tag: allowed (initial release / pre-release line).
 * - `manifestVersion < lastTag`: refused.
 * - `manifestVersion === lastTag && hasChangesSinceTag`: refused (bump `pack.json` and native manifests first).
 * - `manifestVersion === lastTag && !hasChangesSinceTag && !prerelease`: refused (already tagged).
 */
export function checkPackVersionGate({ packName, manifestVersion, tags, hasChangesSinceTag, prerelease = true }) {
  parseSemver(manifestVersion);
  const prefix = `pack-${packName}-v`;
  const released = tags
    .map((t) => t.trim())
    .filter((t) => t.startsWith(prefix))
    .map((t) => t.slice(prefix.length))
    .filter((v) => /^\d+\.\d+\.\d+$/.test(v))
    .sort(compareSemver);

  if (released.length === 0) {
    return { ok: true, lastTag: null };
  }
  const lastVersion = released[released.length - 1];
  const lastTag = `${prefix}${lastVersion}`;
  const cmp = compareSemver(manifestVersion, lastVersion);
  if (cmp < 0) {
    return {
      ok: false,
      lastTag,
      reason: `pack ${packName}: version ${manifestVersion} is behind last released tag ${lastTag}`,
    };
  }
  if (cmp === 0 && (hasChangesSinceTag || !prerelease)) {
    return {
      ok: false,
      lastTag,
      reason: `pack ${packName}: version ${manifestVersion} was already tagged as ${lastTag}; bump pack.json and package.json before publishing changes`,
    };
  }
  return { ok: true, lastTag };
}

/** Compute the next free `<baseVersion>-rc.<N>` iteration skipping both private and public burned numbers. */
export function nextPackRcIter({ baseVersion, privateVersions = [], publicVersions = [] }) {
  const escaped = baseVersion.replace(/\./g, "\\.");
  const re = new RegExp(`^${escaped}-rc\\.(\\d+)$`);
  const taken = [];
  for (const v of [...privateVersions, ...publicVersions]) {
    const m = re.exec(v);
    if (m) taken.push(Number(m[1]));
  }
  return taken.length > 0 ? Math.max(...taken) + 1 : 1;
}

/**
 * The newest `<X.Y.Z>-rc.<N>` a version list holds, compared as (X, Y, Z, N); `null` when the
 * list holds none. Entries that are not an `-rc.N` of an X.Y.Z are skipped — the list is
 * whatever the registry returns, dist-tags and plain releases included.
 */
export function newestPackRc(versions) {
  const re = /^(\d+\.\d+\.\d+)-rc\.(\d+)$/;
  let best = null;
  let bestBase = null;
  let bestIter = -1;
  for (const v of versions) {
    const m = re.exec(v);
    if (m === null) continue;
    const iter = Number(m[2]);
    if (best === null || compareSemver(m[1], bestBase) > 0 || (compareSemver(m[1], bestBase) === 0 && iter > bestIter)) {
      best = v;
      bestBase = m[1];
      bestIter = iter;
    }
  }
  return best;
}

/**
 * A pack that depends on a sibling pack through `workspace:*` is published naming the exact
 * private version of that sibling — the newest private `-rc.N` the registry holds for it
 * (`siblingVersions`: sibling package name -> the versions the private registry lists for it).
 * A sibling with no `-rc.N` is a refusal, not a guess: a published `workspace:*` dependency
 * names nothing a consumer can install, so the sibling's own pre-release must exist first.
 */
export function pinSiblingPackVersions(pkg, siblingVersions) {
  const deps = pkg.dependencies ?? {};
  const pinned = {};
  let changed = false;
  for (const [name, range] of Object.entries(deps)) {
    if (!name.startsWith("@metaobjectsdev/pack-") || range !== "workspace:*") {
      pinned[name] = range;
      continue;
    }
    const rc = newestPackRc(siblingVersions[name] ?? []);
    if (rc === null) {
      throw new Error(
        `${pkg.name} depends on sibling pack ${name} through workspace:*, and the private registry holds no -rc.N of it: publish ${name} first`,
      );
    }
    pinned[name] = rc;
    changed = true;
  }
  return changed ? { ...pkg, dependencies: pinned } : pkg;
}

/** Build the temporary publishable `package.json` for a pack pre-release (always restored on exit). */
export function preparePackPackageJson(pkg, rcVersion, siblingVersions = {}) {
  const out = { ...pinSiblingPackVersions(pkg, siblingVersions), version: rcVersion };
  delete out.private;
  if (Array.isArray(out.files) && !out.files.includes("CHANGELOG.md")) {
    out.files = [...out.files, "CHANGELOG.md"];
  }
  return out;
}

/** Extract the reported registry URL from `bun publish --dry-run` output. */
export function parseDryRunRegistry(output) {
  const m = output.match(/^Registry:\s*(\S+)/m);
  return m ? m[1] : null;
}

function loadRegistryConfig(root) {
  const envFile = join(root, "tools/prerelease/registry.env");
  const fileEnv = existsSync(envFile)
    ? Object.fromEntries(
        readFileSync(envFile, "utf8")
          .split("\n")
          .filter((l) => l.trim() && !l.trim().startsWith("#") && l.includes("="))
          .map((l) => [l.slice(0, l.indexOf("=")).trim(), l.slice(l.indexOf("=") + 1).trim()]),
      )
    : {};
  const cfg = (k) => process.env[k] || fileEnv[k];
  const base = (cfg("MO_REGISTRY_BASE") || "").replace(/\/$/, "");
  const owner = cfg("MO_REGISTRY_OWNER") || "";
  const token = cfg("MO_REGISTRY_TOKEN") || "";
  if (!base || !owner || !token) {
    throw new Error(
      `publishing needs MO_REGISTRY_BASE, MO_REGISTRY_OWNER and MO_REGISTRY_TOKEN — ` +
        `set them in the environment or create ${envFile} from tools/prerelease/registry.env.example.`,
    );
  }
  const expectedHost = new URL(base).host;
  assertPackRegistryTarget(base, expectedHost, "registry base");
  const npmRegistry = assertPackRegistryTarget(`${base}/api/packages/${owner}/npm/`, expectedHost, "npm");
  return { base, owner, token, npmRegistry };
}

async function fetchNpmVersions(registryUrl, packageName, authHeader) {
  const encoded = packageName.replace("/", "%2f");
  const url = `${registryUrl.replace(/\/$/, "")}/${encoded}`;
  try {
    const headers = { accept: "application/vnd.npm.install-v1+json" };
    if (authHeader) headers.authorization = authHeader;
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(10_000) });
    if (res.status === 404) return [];
    if (!res.ok) return null;
    const doc = await res.json();
    return Object.keys(doc.versions || {});
  } catch {
    return null;
  }
}

async function main() {
  const argv = process.argv.slice(2);
  const packName = argv.find((a, i) => !a.startsWith("--") && argv[i - 1] !== "--iter");
  const dryRun = argv.includes("--dry-run");
  const skipFloorTest = argv.includes("--skip-floor-test");
  const iterIdx = argv.indexOf("--iter");
  const explicitIter = iterIdx !== -1 ? Number(argv[iterIdx + 1]) : null;

  if (!packName) {
    console.error("Usage: bun scripts/pack-prerelease.mjs <pack-name> [--dry-run] [--iter <N>] [--skip-floor-test]");
    process.exit(2);
  }
  if (explicitIter !== null && (!Number.isInteger(explicitIter) || explicitIter < 1)) {
    throw new Error(`--iter must be a positive integer, got ${argv[iterIdx + 1]}`);
  }

  const ok = (m) => console.log(`\x1b[32m✓\x1b[0m ${m}`);
  const root = REPO_ROOT;
  const packDir = join(root, "packs", packName);
  const manifestPath = join(packDir, "pack.json");
  const tsDir = join(packDir, "typescript");
  const pkgRel = join("packs", packName, "typescript", "package.json");
  const pkgPath = join(root, pkgRel);
  const changelogSrc = join(packDir, "CHANGELOG.md");
  const changelogDst = join(tsDir, "CHANGELOG.md");

  if (!existsSync(manifestPath)) throw new Error(`unknown pack "${packName}": ${manifestPath} not found`);
  if (!existsSync(pkgPath)) throw new Error(`pack "${packName}" has no TypeScript port at ${tsDir}`);
  if (!existsSync(changelogSrc)) throw new Error(`pack "${packName}" is missing ${changelogSrc}`);

  // Gate 0: manifest check.
  execFileSync("bun", ["scripts/check-pack-manifests.ts"], { cwd: root, stdio: "inherit" });
  ok("pack manifests valid");

  // Gate 1: clean package.json + absent temporary CHANGELOG.md so restore never clobbers work.
  const dirty = execFileSync("git", ["-C", root, "status", "--porcelain", "--", pkgRel], { encoding: "utf8" }).trim();
  if (dirty !== "") {
    throw new Error(`${pkgRel} has uncommitted changes; commit or stash them before running pack-prerelease`);
  }
  if (existsSync(changelogDst)) {
    throw new Error(`${changelogDst} already exists; remove it before running pack-prerelease`);
  }

  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
  const baseVersion = manifest.version;
  const packageName = manifest.ports?.typescript?.package;
  if (!packageName || pkg.name !== packageName) {
    throw new Error(`pack ${packName}: package name mismatch between pack.json (${packageName}) and package.json (${pkg.name})`);
  }

  // Gate 2: pack version gate against pack-<name>-v* git tags.
  const tags = execFileSync("git", ["-C", root, "tag", "--list", `pack-${packName}-v*`], { encoding: "utf8" })
    .split("\n")
    .filter(Boolean);
  let hasChangesSinceTag = false;
  if (tags.length > 0) {
    const sorted = [...tags]
      .filter((t) => new RegExp(`^pack-${packName}-v\\d+\\.\\d+\\.\\d+$`).test(t))
      .sort((a, b) => compareSemver(a.slice(`pack-${packName}-v`.length), b.slice(`pack-${packName}-v`.length)));
    const lastTag = sorted[sorted.length - 1];
    if (lastTag) {
      const diff = execFileSync("git", ["-C", root, "diff", "--name-only", lastTag, "HEAD", "--", `packs/${packName}`], {
        encoding: "utf8",
      }).trim();
      hasChangesSinceTag = diff !== "";
    }
  }
  const gate = checkPackVersionGate({
    packName,
    manifestVersion: baseVersion,
    tags,
    hasChangesSinceTag,
    prerelease: true,
  });
  if (!gate.ok) throw new Error(gate.reason);
  ok(`pack version gate passed (${baseVersion}${gate.lastTag ? `, last tag ${gate.lastTag}` : ", first release line"})`);

  // Gate 3: registry target validation.
  const reg = loadRegistryConfig(root);
  ok(`private registry verified: ${reg.npmRegistry}`);

  // Gate 4: lowest-published-core floor test.
  if (!skipFloorTest) {
    const floorRes = runCoreFloorTest(packName, { root });
    ok(`lowest-core floor test passed against ${floorRes.coreFloor}`);
  }

  // Compute next free -rc.N iteration.
  const auth = `Basic ${Buffer.from(`${reg.owner}:${reg.token}`).toString("base64")}`;
  const privateVersions = (await fetchNpmVersions(reg.npmRegistry, packageName, auth)) ?? [];
  const publicVersions = (await fetchNpmVersions("https://registry.npmjs.org", packageName)) ?? [];
  const iter = explicitIter ?? nextPackRcIter({ baseVersion, privateVersions, publicVersions });
  const rcVersion = `${baseVersion}-rc.${iter}`;
  ok(`selected pre-release version: ${packageName}@${rcVersion}`);

  // A sibling pack this one depends on through workspace:* is pinned to the newest private
  // -rc.N of it; a sibling the registry holds none of refuses the publish. Their versions are
  // fetched here, and the publishable manifest is built before anything on disk is touched.
  const siblingVersions = {};
  for (const [name, range] of Object.entries(pkg.dependencies ?? {})) {
    if (!name.startsWith("@metaobjectsdev/pack-") || range !== "workspace:*") continue;
    siblingVersions[name] = (await fetchNpmVersions(reg.npmRegistry, name, auth)) ?? [];
  }
  const publishPkg = preparePackPackageJson(pkg, rcVersion, siblingVersions);

  // Mutate package.json + copy CHANGELOG.md, always restoring in finally / signal handler.
  const originalPkgText = readFileSync(pkgPath, "utf8");
  const scratchHome = mkdtempSync(join(tmpdir(), `mo-pack-npmhome-${packName}-`));
  let restored = false;
  const restore = () => {
    if (restored) return;
    restored = true;
    writeFileSync(pkgPath, originalPkgText, "utf8");
    rmSync(changelogDst, { force: true });
    rmSync(scratchHome, { recursive: true, force: true });
  };
  const onSig = (sig) => {
    restore();
    process.exit(sig === "SIGINT" ? 130 : 143);
  };
  process.on("SIGINT", onSig);
  process.on("SIGTERM", onSig);

  try {
    writeFileSync(pkgPath, JSON.stringify(publishPkg, null, 2) + "\n", "utf8");
    writeFileSync(changelogDst, readFileSync(changelogSrc, "utf8"), "utf8");

    execFileSync("bun", ["run", "build"], { cwd: tsDir, stdio: "inherit" });

    writeFileSync(
      join(scratchHome, ".npmrc"),
      `@metaobjectsdev:registry=${reg.npmRegistry}\n${reg.npmRegistry.replace(/^https?:/, "")}:_authToken=${reg.token}\n`,
      "utf8",
    );
    const pubEnv = { ...process.env, HOME: scratchHome };

    // Gate 5: parse `bun publish --dry-run` and verify target registry verbatim.
    const probe = execFileSync("bun", ["publish", "--dry-run", "--tag", "prerelease"], { cwd: tsDir, env: pubEnv, encoding: "utf8" });
    const seen = parseDryRunRegistry(probe);
    if (seen !== reg.npmRegistry) {
      throw new Error(`bun publish --dry-run reported registry "${seen}", expected "${reg.npmRegistry}" — aborting`);
    }
    ok(`bun publish target verified by dry-run: ${seen}`);

    if (dryRun) {
      console.log(`dry-run complete: would publish ${packageName}@${rcVersion} to ${reg.npmRegistry}`);
      return;
    }

    execFileSync("bun", ["publish", "--tag", "prerelease"], { cwd: tsDir, env: pubEnv, stdio: "inherit" });
    ok(`published ${packageName}@${rcVersion} to ${reg.npmRegistry}`);
  } finally {
    process.off("SIGINT", onSig);
    process.off("SIGTERM", onSig);
    restore();
  }
}

if (import.meta.main) {
  main().catch((err) => {
    console.error(`\x1b[31m✗ ${err instanceof Error ? err.message : String(err)}\x1b[0m`);
    process.exit(1);
  });
}

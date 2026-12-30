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
 *
 * The package is laid out by `scripts/lib/pack-package.mjs`, as the public release's is, in a
 * scratch directory: no file in the repository is edited.
 *
 * Usage:
 *   bun scripts/pack-prerelease.mjs <pack-name> [--dry-run] [--iter <N>] [--skip-floor-test]
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PACK_SCOPE, REPO_ROOT, assemblePack, buildPacks, inDependencyOrder, readPack, siblingPacks } from "./lib/pack-package.mjs";
import { compareSemver, packTagState } from "./lib/pack-versions.mjs";
import { runCoreFloorTest } from "./pack-core-floor-test.mjs";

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

/**
 * ADR-0069 §8 pack version gate for a pre-release, from `packTagState`: a version that was already
 * tagged takes no more pre-releases once the pack has changed, and one behind the last tag none at all.
 * Returns the reason to refuse, or null.
 */
export function packVersionRefusal(packName, version, { lastVersion, cmp, changed }) {
  if (cmp < 0) return `pack ${packName}: version ${version} is behind the last released tag pack-${packName}-v${lastVersion}`;
  if (cmp === 0 && changed) {
    return `pack ${packName}: version ${version} was already tagged as pack-${packName}-v${lastVersion}; bump pack.json and package.json before publishing changes`;
  }
  return null;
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
 * The exact private version a pre-release names a sibling pack with: the newest `-rc.N` the private
 * registry holds of it. None is a refusal, not a guess: the sibling's pre-release must exist first.
 */
export function siblingRc(sibling, versions) {
  const rc = newestPackRc(versions);
  if (rc === null) throw new Error(`the private registry holds no -rc.N of ${PACK_SCOPE}${sibling}: publish ${sibling} first`);
  return rc;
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
  const pack = readPack(packName);

  // Gate 0: manifest check.
  execFileSync("bun", ["scripts/check-pack-manifests.ts"], { cwd: root, stdio: "inherit" });
  ok("pack manifests valid");

  const baseVersion = pack.manifest.version;
  const packageName = pack.pkg.name;

  // Gate 1: pack version gate against pack-<name>-v* git tags.
  const tagged = packTagState(packName, baseVersion);
  const refusal = packVersionRefusal(packName, baseVersion, tagged);
  if (refusal !== null) throw new Error(refusal);
  ok(`pack version gate passed (${baseVersion}, ${tagged.lastVersion === null ? "first release line" : `last release ${tagged.lastVersion}`})`);

  // Gate 2: registry target validation.
  const reg = loadRegistryConfig(root);
  ok(`private registry verified: ${reg.npmRegistry}`);

  // Gate 3: lowest-published-core floor test.
  if (!skipFloorTest) {
    const floorRes = await runCoreFloorTest([packName]);
    ok(`lowest-core floor test passed against ${floorRes.coreFloor}`);
  }

  // Compute next free -rc.N iteration.
  const auth = `Basic ${Buffer.from(`${reg.owner}:${reg.token}`).toString("base64")}`;
  const privateVersions = (await fetchNpmVersions(reg.npmRegistry, packageName, auth)) ?? [];
  const publicVersions = (await fetchNpmVersions("https://registry.npmjs.org", packageName)) ?? [];
  const iter = explicitIter ?? nextPackRcIter({ baseVersion, privateVersions, publicVersions });
  const rcVersion = `${baseVersion}-rc.${iter}`;
  ok(`selected pre-release version: ${packageName}@${rcVersion}`);

  // The siblings' versions are read before anything is built.
  const siblings = new Map();
  for (const name of siblingPacks(pack.pkg)) {
    siblings.set(name, siblingRc(name, (await fetchNpmVersions(reg.npmRegistry, `${PACK_SCOPE}${name}`, auth)) ?? []));
  }

  const scratch = mkdtempSync(join(process.env.DEV_SCRATCH ?? tmpdir(), `mo-pack-prerelease-${packName}-`));
  try {
    await buildPacks(inDependencyOrder([packName]));
    const dest = join(scratch, "package");
    assemblePack(pack, dest, { version: rcVersion, siblingRange: (name) => siblings.get(name) });

    writeFileSync(
      join(scratch, ".npmrc"),
      `@metaobjectsdev:registry=${reg.npmRegistry}\n${reg.npmRegistry.replace(/^https?:/, "")}:_authToken=${reg.token}\n`,
      { encoding: "utf8", mode: 0o600 },
    );
    const pubEnv = { ...process.env, HOME: scratch };

    // Gate 4: parse `bun publish --dry-run` and verify target registry verbatim.
    const probe = execFileSync("bun", ["publish", "--dry-run", "--tag", "prerelease"], { cwd: dest, env: pubEnv, encoding: "utf8" });
    const seen = parseDryRunRegistry(probe);
    if (seen !== reg.npmRegistry) {
      throw new Error(`bun publish --dry-run reported registry "${seen}", expected "${reg.npmRegistry}": aborting`);
    }
    ok(`bun publish target verified by dry-run: ${seen}`);

    if (dryRun) {
      console.log(`dry-run complete: would publish ${packageName}@${rcVersion} to ${reg.npmRegistry}`);
      return;
    }

    execFileSync("bun", ["publish", "--tag", "prerelease"], { cwd: dest, env: pubEnv, stdio: "inherit" });
    ok(`published ${packageName}@${rcVersion} to ${reg.npmRegistry}`);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  main().catch((err) => {
    console.error(`\x1b[31m✗ ${err instanceof Error ? err.message : String(err)}\x1b[0m`);
    process.exit(1);
  });
}

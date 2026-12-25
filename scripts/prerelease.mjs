#!/usr/bin/env bun
// Publish a PRE-RELEASE of the in-development version to a PRIVATE registry, so an
// unreleased change can be iterated against downstream consumers without cutting a real
// release on npm / PyPI / NuGet / Maven Central.
//
//   bun run prerelease:publish                       # next iteration, npm + Maven (the default scope)
//   bun run prerelease:publish --only npm,csharp     # pick ports
//   bun run prerelease:publish --only all            # all five (npm, python, csharp, java, rust)
//   bun run prerelease:publish --only rust           # just the four Rust crates (alias: cargo)
//   bun run prerelease:candidate                     # the same: a FULL candidate, every registry
//   bun run prerelease:publish --iter 5              # pin the iteration number
//   bun run prerelease:publish --base 0.25.0         # override the in-development version
//
// The base version is the lowest CHANGELOG.md `## [x.y.z]` section on the released major line (or
// the next major) that is not released yet —
// the repository's own declaration of what is being worked on — falling back to minor+1 when
// every section is released. "Released" is read from public npm and the release tags, never
// from package.json (release prep bumps that first). `--base` may override, but never to skip
// an unpublished section.
//   bun run prerelease:publish --dry-run             # build + normalize + gate, publish nothing
//
// Registry address and token come from tools/prerelease/registry.env (gitignored) or the
// environment — never from anything committed. See docs/features/prerelease.md.
//
// ── the version scheme ────────────────────────────────────────────────────────────────
// ONE canonical internal string:  <base>-rc.<iteration>   e.g. 0.24.0-rc.3
// normalized per ecosystem in exactly one place (`V` below):
//
//   npm    0.24.0-rc.3     SemVer2, verbatim
//   NuGet  0.24.0-rc.3     SemVer2, verbatim
//   PyPI   0.24.0rc3       PEP 440 canonical form
//   Maven  7.24.0-rc.3     same minor.patch, major = npm major + 7 (1.1.0-rc.2 -> 8.1.0-rc.2)
//   Cargo  0.24.0-rc.3     SemVer2, verbatim (the four crates, published in dependency order)
//
// The iteration counter — not a commit sha — is the collision breaker, because npm STRIPS
// SemVer build metadata: `0.24.0-rc.1+aaa` and `0.24.0-rc.1+bbb` compare EQUAL, so the
// second publish is refused as a duplicate. The sha still travels where it is useful: the
// C# packages carry it in AssemblyInformationalVersion via Source Link, which identifies a
// build without participating in resolution.
//
// `-rc.N` was chosen over `-SNAPSHOT` for Maven so all four ports read the same. A mutable
// version is worse than inconvenient: with a lockfile and a warm client cache, re-pushing
// the same version serves the consumer STALE BYTES with no error and no warning.
//
// ── the safety model ──────────────────────────────────────────────────────────────────
// The registry may be on a private network, so "it is only bound to loopback" is NOT the
// guarantee. These are:
//
//   1. The publish target must equal the CONFIGURED registry (or be loopback). Asserted
//      before anything runs, as an equality test — not a hostname pattern.
//   2. An independent deny-list of the public registries. Two checks that fail differently
//      beat one check trusted twice.
//   3. For npm, `bun publish --dry-run` is PARSED and its reported registry compared to the
//      expected one. bun ignores `npm_config_userconfig`; during this design's own
//      validation it silently fell back to the user-level ~/.npmrc and published a
//      pre-release to the PUBLIC registry. bun is not taken at its word anywhere here.
//   4. HOME is redirected to a scratch dir holding only the private-registry .npmrc, so a
//      fall-back has no credential to publish with even if it happens.
//   5. Maven is deployed with an explicit -DaltDeploymentRepository and never -Prelease —
//      this repo declares distributionManagement ONLY inside the `release` profile, so a
//      bare `mvn deploy` has no target at all.
//   6. Version declarations are edited in place and ALWAYS restored on exit; the script
//      refuses to start if any of them is already dirty.
//   7. Cargo publishes with an explicit `--registry` naming the private registry, whose index
//      address cargo is given through the environment, so crates.io is never the target; the
//      crates.io token variable is removed from the child environment, and the sibling-crate
//      dependencies are pinned to that same registry in the edited manifests.
import { execSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { FRAGMENT_DIR, assembleChangelog, readFragments, unfoldedFragmentsProblem } from "./lib/changelog-fragments.mjs";
import { mavenVersion } from "./maven-coordinate.mjs";
import { TIER_ORDER } from "./publish-set.mjs";
import { relockProblem, setLockVersions } from "./lock-versions.mjs";
import { RUST_DIR, assertCargoPublishOutput, assertCargoPublishTarget, candidateRustManifest, rustPublishOrder } from "./lib/rust-release.mjs";
import {
  appendCandidateLog, candidateChangelog, candidateFragmentMessage, candidateLogRow, candidateRegistries, changelogVersions, collectPages, decideBase, installRestoreHandlers, releasedVersion, run as runStep,
} from "./prerelease-version.mjs";

const argv = process.argv.slice(2);
const flag = (n, d) => { const i = argv.indexOf(`--${n}`); return i === -1 ? d : argv[i + 1]; };
const has = (n) => argv.includes(`--${n}`);

const DRY = has("dry-run");
const ROOT = execSync("git rev-parse --show-toplevel", { encoding: "utf8" }).trim();
const SCRATCH = join(process.env.TMPDIR || "/tmp", "mo-prerelease");

const ok = (m) => console.log(`\x1b[32m✓\x1b[0m ${m}`);
const info = (m) => console.log(`  ${m}`);
const die = (m) => { console.error(`\x1b[31m✗ ${m}\x1b[0m`); process.exit(1); };
const sh = (cmd, o = {}) => execSync(cmd, { encoding: "utf8", cwd: ROOT, stdio: "pipe", ...o });
// Every step after the restore handlers are installed goes through this, so a signal can stop it.
const run = (cmd, o = {}) => runStep(cmd, { cwd: ROOT, ...o });

// ── registry config: environment first, then the gitignored env file ──────────────────
const envFile = join(ROOT, "tools/prerelease/registry.env");
const fileEnv = existsSync(envFile)
  ? Object.fromEntries(readFileSync(envFile, "utf8").split("\n")
      .filter((l) => l.trim() && !l.trim().startsWith("#") && l.includes("="))
      .map((l) => [l.slice(0, l.indexOf("=")).trim(), l.slice(l.indexOf("=") + 1).trim()]))
  : {};
const cfg = (k) => process.env[k] || fileEnv[k];

// None of the three is committed. The TOKEN is a credential and the OWNER is an account
// name, which are the obvious two — but the registry ADDRESS is infrastructure belonging
// to whoever runs it, and this repository is public. A default host here would publish
// one operator's hostname to every reader and every fork, so the address is configuration
// like the other two: registry.env or the environment.
const BASE = (cfg("MO_REGISTRY_BASE") || "").replace(/\/$/, "");
const OWNER = cfg("MO_REGISTRY_OWNER");
const TOKEN = cfg("MO_REGISTRY_TOKEN");
if (!BASE || !OWNER || !TOKEN)
  die(`publishing needs MO_REGISTRY_BASE, MO_REGISTRY_OWNER and MO_REGISTRY_TOKEN —\n` +
      `  set them in the environment, or create ${envFile} from tools/prerelease/registry.env.example.\n` +
      `  Reads are anonymous; only the token is secret. tools/prerelease/docker-compose.yml\n` +
      `  stands up a registry if you do not already have one.`);

// GATE 1 + 2 — the target must be the configured registry, and must not be a public one.
const PUBLIC_HOSTS = [
  "registry.npmjs.org", "registry.yarnpkg.com",
  "pypi.org", "upload.pypi.org", "files.pythonhosted.org", "test.pypi.org",
  "api.nuget.org", "www.nuget.org",
  "central.sonatype.com", "repo1.maven.org", "repo.maven.apache.org",
  "oss.sonatype.org", "s01.oss.sonatype.org",
];
const expectedHost = new URL(BASE).host;
const assertTarget = (url, what) => {
  const u = new URL(url);
  if (PUBLIC_HOSTS.includes(u.hostname))
    die(`refusing to publish ${what}: ${u.hostname} is a PUBLIC registry`);
  const loopback = ["localhost", "127.0.0.1", "::1"].includes(u.hostname);
  if (u.host !== expectedHost && !loopback)
    die(`refusing to publish ${what}: ${u.host} is neither the configured registry (${expectedHost}) nor loopback`);
  return url;
};
assertTarget(BASE, "registry base");

const NPM_REG   = assertTarget(`${BASE}/api/packages/${OWNER}/npm/`, "npm");
const PYPI_URL  = assertTarget(`${BASE}/api/packages/${OWNER}/pypi`, "pypi");
const NUGET_SRC = assertTarget(`${BASE}/api/packages/${OWNER}/nuget/index.json`, "nuget");
const MAVEN_URL = assertTarget(`${BASE}/api/packages/${OWNER}/maven`, "maven");
// Gitea's Cargo registry is a sparse index; cargo is handed it by name through the environment.
const CARGO_URL = assertTarget(`${BASE}/api/packages/${OWNER}/cargo/`, "cargo");
const CARGO_REGISTRY = "mo-prerelease";

// ── version scheme ────────────────────────────────────────────────────────────────────
// What the repository says it is: the lockstep set is every package carrying this version.
const cliPkg = JSON.parse(readFileSync(join(ROOT, "server/typescript/packages/cli/package.json"), "utf8"));
const COMMITTED = cliPkg.version;

// One public-npm read, shared by the two callers that make it: the parsed install-v1
// document, `null` for a MISS (the package or version is not published there yet), and the
// UNREACHABLE sentinel for a network or parse failure. A miss and a failure collapse
// together for `npmLatest` but not for `burnedPublicIters` — a 404 is silence, being
// offline is a warning — so the helper keeps them apart and each caller picks its posture.
const UNREACHABLE = Symbol("npm-unreachable");
const fetchNpmDoc = async (name) => {
  try {
    const r = await fetch(`https://registry.npmjs.org/${name.replace("/", "%2f")}`,
      { headers: { accept: "application/vnd.npm.install-v1+json" }, signal: AbortSignal.timeout(10_000) });
    return r.ok ? await r.json() : null;
  } catch { return UNREACHABLE; }
};

/** Public npm's `latest` for the CLI, or null when it cannot be read. */
const npmLatest = async () => {
  const doc = await fetchNpmDoc("@metaobjectsdev/cli");
  if (!doc || doc === UNREACHABLE) return null;
  return (doc["dist-tags"] || {}).latest ?? null;
};

/**
 * What is RELEASED, read from where a release leaves its mark: public npm and the `v<x.y.z>`
 * tags. Through 1.1.0's release candidates this was `package.json`, which release preparation
 * bumps BEFORE anything is published, so the CHANGELOG's `[1.1.0]` looked shipped and every rc
 * was cut as 1.2.0 unless `--base` was passed. See scripts/prerelease-version.mjs.
 */
const RELEASED = releasedVersion({
  npmLatest: await npmLatest(),
  tags: sh("git tag --list 'v*'").split("\n"),
  major: Number(COMMITTED.split(".")[0]),
});

const changelogMd = readFileSync(join(ROOT, "CHANGELOG.md"), "utf8");
let decided;
try {
  decided = decideBase({
    released: RELEASED,
    changelog: changelogVersions(changelogMd),
    explicit: flag("base", null),
  });
} catch (e) { die(e.message); }
const BASEVER = decided.base;
const BASE_SOURCE = decided.source;

// The lockstep package names, needed before the iteration number is chosen.
const LOCKSTEP = sh("ls -d server/typescript/packages/*/ client/web/packages/*/").trim().split("\n")
  .map((d) => d.replace(/\/$/, ""))
  .map((dir) => ({ dir, pkg: JSON.parse(readFileSync(join(ROOT, dir, "package.json"), "utf8")) }))
  .filter(({ pkg }) => !pkg.private && pkg.version === COMMITTED);

const ITER_RE = new RegExp(`^\\d+\\.${BASEVER.split(".").slice(1).join("\\.")}(?:-rc\\.|rc)(\\d+)$`);

// Iteration: explicit, else 1 + the highest already taken — across ALL FIVE ecosystems on
// the pre-release registry, so `--only npm` today and `--only csharp` tomorrow cannot
// collide (a used number is a hard 409 on every one of them). Every page: the registry serves
// 50 per page whatever `limit` asks, and a used number past the first page was invisible.
const usedIters = async () => {
  let list;
  try {
    list = await collectPages((page, limit) =>
      JSON.parse(sh(`curl -fsS --max-time 10 -u "${OWNER}:${TOKEN}" "${BASE}/api/v1/packages/${OWNER}?page=${page}&limit=${limit}"`)));
  } catch (e) {
    die(`could not list the pre-release registry's packages, so the next free iteration is unknown: ${e.message}\n` +
        `  Retry, or pass --iter <n>.`);
  }
  return list.map((p) => (p.version.match(ITER_RE) || [])[1]).filter(Boolean).map(Number);
};

// ...and across PUBLIC npm as well. A version published there is permanent — unpublish is
// refused outright once anything depends on it, and deprecation does not free the number.
// `@metaobjectsdev/metadata@0.24.0-rc.1` is burned exactly that way. Reusing a burned
// number privately costs nothing today and guarantees a failure the day that iteration is
// promoted to a public RC, so the counter skips it here instead of failing there.
const burnedPublicIters = async () => {
  const results = await Promise.all(LOCKSTEP.map(async ({ pkg }) => {
    const doc = await fetchNpmDoc(pkg.name);
    if (doc === UNREACHABLE) return null;   // offline: fail OPEN, the release preflight is the backstop
    if (!doc) return [];                    // not on public npm yet: no burned numbers
    return Object.keys(doc.versions || {}).map((v) => (v.match(ITER_RE) || [])[1]).filter(Boolean).map(Number);
  }));
  if (results.some((r) => r === null))
    console.warn(`\x1b[33m! could not reach public npm — the iteration number may reuse one that is already burned there\x1b[0m`);
  return results.filter(Boolean).flat();
};

const explicitIter = flag("iter", null);
const burned = await burnedPublicIters();
// The next free iteration across all five ecosystems. The `??` above skips this whole
// call — including its registry fetches — when --iter was given.
const nextIter = async () => {
  const taken = [...await usedIters(), ...burned];
  return taken.length ? Math.max(...taken) + 1 : 1;
};
const ITER = Number(explicitIter ?? await nextIter());
if (!Number.isInteger(ITER) || ITER < 1) die(`--iter must be a positive integer, got ${ITER}`);
if (explicitIter && burned.includes(ITER))
  console.warn(`\x1b[33m! ${BASEVER}-rc.${ITER} is already published on PUBLIC npm for at least one package.\n` +
               `  Publishing it privately is fine, but that number can never be used for a public RC.\x1b[0m`);

const CANON = `${BASEVER}-rc.${ITER}`;
// The ONE place per-ecosystem normalization lives. The Maven coordinate is NOT normalized
// here — it is derived by scripts/maven-coordinate.mjs, because this file used to hardcode
// major 7 and would have derived `7.0.0-rc.N` from a `1.0.0` base: a version BELOW the last
// released 7.25.x, which is the same defect release-verify.mjs shipped and had to be fixed for.
const V = {
  npm:   CANON,
  nuget: CANON,
  pypi:  `${BASEVER}rc${ITER}`,
  maven: mavenVersion(CANON),
  cargo: CANON,
};

const ALL = ["npm", "python", "csharp", "java", "rust"];
// The default is npm AND Maven: a JVM adopter cannot test a candidate that exists only on npm, and
// the one that tried had to build the Maven artifacts from source by hand. Python and C# stay opt-in.
const DEFAULT_ONLY = "npm,java";
const onlyArg = flag("only", DEFAULT_ONLY);
// `cargo` is accepted for `rust`: the registry calls it that, the port is called this.
const ONLY = onlyArg === "all" ? ALL : onlyArg.split(",").map((s) => s.trim()).map((s) => (s === "cargo" ? "rust" : s));
const unknown = ONLY.filter((p) => !ALL.includes(p));
if (unknown.length) die(`--only expects ${ALL.join("|")}|all, got '${unknown.join(",")}'`);
const wants = (p) => ONLY.includes(p);

console.log(`\n── pre-release ${CANON}${DRY ? "  (DRY RUN)" : ""} → ${expectedHost} ──\n`);
// Name where the base came from. A version number is spent permanently the moment it is
// published, so the one value worth reading before the run is the one that was inferred.
info(`released: ${RELEASED ?? "unknown"}   committed: ${COMMITTED}   base: ${BASEVER} (from ${BASE_SOURCE})   iteration: ${ITER}`);
info(`npm ${V.npm}  ·  pypi ${V.pypi}  ·  nuget ${V.nuget}  ·  maven ${V.maven}  ·  cargo ${V.cargo}`);
info(`ports: ${ONLY.join(", ")}\n`);
ok(`publish target verified: ${expectedHost} (configured registry; not a public one)`);

// ── GATE 6 — version-bearing files must be clean, so restore is unambiguous ────────────
const VERSION_FILES = [
  "server/typescript/packages/*/package.json", "client/web/packages/*/package.json",
  "server/java/pom.xml", "server/java/**/pom.xml",
  // Names the reactor version in a <metaobjects.version> property; check-pom-versions.sh fails
  // the Java step if it lags, so the candidate bump has to reach it too.
  "examples/showcase/jvm/pom.xml",
  "server/python/pyproject.toml", "server/csharp/Directory.Build.props",
  "server/rust/Cargo.toml", "server/rust/*/Cargo.toml", "server/rust/Cargo.lock",
  "bun.lock",
];
const dirty = sh(`git status --porcelain -- ${VERSION_FILES.map((f) => `'${f}'`).join(" ")}`).trim();
if (dirty) die(`version-bearing files are dirty — commit or stash first:\n${dirty}`);
ok("version-bearing files clean");
// ── GATE 7 — a full candidate carries a complete upgrade list ──────────────────────────
// A candidate (`--only all`) is what adopter estates run against the CHANGELOG's upgrade list,
// so fragments left beside a prepared section would ship changes that list does not explain.
const fragments = readFragments(join(ROOT, FRAGMENT_DIR));
if (ONLY.length === ALL.length) {
  const unfolded = unfoldedFragmentsProblem(changelogMd, BASEVER, fragments);
  if (unfolded) die(unfolded);
  ok(candidateFragmentMessage(changelogMd, BASEVER, fragments));
}
// ── GATE 9 — every public name removed since the last release is in the upgrade list ───
// Run before anything is edited or published, for each port this run publishes: an adopter testing
// the candidate follows the upgrade list, and a removed name it does not give is the defect class
// five 1.3.0 estates hit (scripts/export-surface/README.md). The JVM build uses this tool's own
// local repository, never ~/.m2.
const SURFACE_PORT = { npm: "ts", python: "python", csharp: "csharp", java: "jvm" };
const surfacePorts = ONLY.map((p) => SURFACE_PORT[p]).filter(Boolean);
if (surfacePorts.length) {
  const m2 = join(SCRATCH, "m2repo");
  mkdirSync(m2, { recursive: true });
  try {
    await run(`node scripts/check-export-surface.mjs --port ${surfacePorts.join(",")} --build --m2 '${m2}'`, { stdio: "inherit" });
  } catch {
    die("a public name removed since the last release is not in the CHANGELOG upgrade list (above); name it there before cutting a candidate");
  }
  ok(`export surface: every removed public name is in the upgrade list (${surfacePorts.join(", ")})`);
}
// Whether the tree the candidate is built from has uncommitted work, taken now, before any
// version edit and before restore(). New untracked files count; the candidate log itself does not.
const CANDIDATE_LOG = "tools/prerelease/candidates.md";
const builtFromDirtyTree = sh("git status --porcelain --untracked-files=all").split("\n")
  .some((l) => l.trim() && l.slice(3) !== CANDIDATE_LOG);
// The crates, in the order the release publishes them (scripts/lib/rust-release.mjs). Read before
// anything is edited or published, so a candidate number the registry already holds for a crate stops
// the run BEFORE npm or Maven have published theirs: a used number is a hard 409 on every ecosystem.
const RUST_CRATES = wants("rust")
  ? rustPublishOrder(JSON.parse(sh(`cd ${RUST_DIR} && cargo metadata --format-version 1 --no-deps --locked`)))
  : [];
for (const name of RUST_CRATES) {
  let status;
  try {
    status = sh(`curl -sS --max-time 10 -o /dev/null -w "%{http_code}" -u "${OWNER}:${TOKEN}" "${BASE}/api/v1/packages/${OWNER}/cargo/${name}/${V.cargo}"`).trim();
  } catch (e) { die(`could not ask the pre-release registry whether ${name}@${V.cargo} exists: ${e.message}`); }
  if (status === "200") die(`${name}@${V.cargo} is already on the pre-release registry — pick the next free iteration (--iter)`);
  if (status !== "404") die(`the pre-release registry answered HTTP ${status} for ${name}@${V.cargo}; cannot tell whether it is free`);
}
if (RUST_CRATES.length) ok(`cargo: ${RUST_CRATES.length} crates (${RUST_CRATES.join(" → ")}) free at ${V.cargo}`);
const published = [];  // registries this run published to completely, in order
const started = [];    // registries whose first publish call began; one that is not in `published` was cut short
const begin = (eco) => { if (!DRY) started.push(eco); };
// The tracked files those same pathspecs cover — restore() may only revert files whose
// pre-run cleanliness this gate actually verified.
const covered = new Set(
  sh(`git ls-files -- ${VERSION_FILES.map((f) => `'${f}'`).join(" ")}`).trim().split("\n").filter(Boolean));

// Only the files this run actually wrote are reverted — never whole trees, or a maintainer's
// unrelated unstaged WIP anywhere under them would be silently destroyed on exit (even on a
// clean --dry-run). GATE 6 guarantees each of these was clean before the run, so restoring
// from the index is unambiguous.
let restored = false;
const touched = [];
const touch = (...files) => {
  for (const f of files)
    if (!covered.has(f))
      die(`about to mutate ${f}, which the clean-tree gate never covered — restoring it could destroy uncommitted work`);
  touched.push(...files);
};
// Files this run CREATES (the CHANGELOG copy in each npm package, the Python project and each crate), deleted on exit. Each must not
// exist before the run, so deleting it can only remove what the run itself wrote.
const created = [];
const create = (file, content) => {
  if (existsSync(join(ROOT, file))) die(`about to create ${file}, which already exists — deleting it on exit could destroy work`);
  created.push(file);
  writeFileSync(join(ROOT, file), content);
};
const restore = () => {
  if (restored) return; restored = true;
  for (const f of created) rmSync(join(ROOT, f), { force: true });
  if (!touched.length) return;
  try { sh(`git checkout -- ${touched.map((f) => `'${f}'`).join(" ")}`); } catch {}
};
// The repository's record of which commit each candidate was built from. It is written however the
// run ends, because a run that stops after one registry has still burned the candidate number
// there, and a candidate published before the Rust crates joined names the commit to pin. Written after restore(), so the
// entry is the only change the run leaves behind.
let recorded = false;
const recordCandidate = () => {
  if (recorded || DRY || !started.length) return; recorded = true;
  try {
    appendCandidateLog(join(ROOT, CANDIDATE_LOG), candidateLogRow({
      candidate: CANON, commit: sh("git rev-parse HEAD").trim(), dirty: builtFromDirtyTree, date: new Date(),
      registries: candidateRegistries({ published, started, only: ONLY }),
    }));
    console.log(`recorded ${CANON} in ${CANDIDATE_LOG} — commit that line`);
  } catch (e) { console.error(`could not record ${CANON} in ${CANDIDATE_LOG}: ${e.message}`); }
};
const restoreAndRecord = () => { restore(); recordCandidate(); };
installRestoreHandlers(restoreAndRecord);

const scratch = (name) => { const d = join(SCRATCH, name); rmSync(d, { recursive: true, force: true }); mkdirSync(d, { recursive: true }); return d; };
// Kept between runs (so Maven does not re-download the world every time) and deliberately
// NOT the user's ~/.m2: a pre-release must never land in the local repository that ordinary
// builds resolve from, or an unrelated `mvn` picks it up with no way to tell.
const keptScratch = (name) => { const d = join(SCRATCH, name); mkdirSync(d, { recursive: true }); return d; };
// Every candidate package, on every registry, carries the CHANGELOG it was built with, so an adopter
// testing the candidate reads the upgrade list that matches it, not the last release's or a stale
// checkout's: the unreleased sections — including any fragments in changelog.d/, assembled in memory
// only — then a link to the rest (candidateChangelog). Candidates only: a release links its tagged copy.
let assembledChangelog;
try {
  assembledChangelog = assembleChangelog(changelogMd, fragments);
} catch (e) { die(e.message); }
const changelog = candidateChangelog(assembledChangelog, RELEASED);

// ── npm ───────────────────────────────────────────────────────────────────────────────
if (wants("npm")) {
  const set = [];
  // Each package has it at node_modules/@metaobjectsdev/<pkg>/CHANGELOG.md.
  for (const { dir, pkg } of LOCKSTEP) {   // same lockstep rule as scripts/release.mjs
    const p = { ...pkg, version: V.npm };
    if (Array.isArray(p.files) && !p.files.includes("CHANGELOG.md")) p.files = [...p.files, "CHANGELOG.md"];
    const f = join(dir, "package.json");
    touch(f);
    writeFileSync(join(ROOT, f), JSON.stringify(p, null, 2) + "\n");
    create(join(dir, "CHANGELOG.md"), changelog);
    set.push({ dir, short: p.name.replace("@metaobjectsdev/", "") });
  }
  if (!set.length) die("no packages matched the lockstep set");
  ok(`npm lockstep set: ${set.length} packages → ${V.npm}, each with the CHANGELOG`);

  touch("bun.lock");
  // The tested lock with our version lines moved, which is what pins workspace:* to V.npm
  // (scripts/lock-versions.mjs).
  const relocked = setLockVersions(readFileSync(join(ROOT, "bun.lock"), "utf8"), LOCKSTEP.map((p) => p.dir), V.npm);
  writeFileSync(join(ROOT, "bun.lock"), relocked);
  await run("bun install --frozen-lockfile");
  await run("bun run clean && bun run build && bun run typecheck");
  const lockProblem = relockProblem(relocked, readFileSync(join(ROOT, "bun.lock"), "utf8"));
  if (lockProblem !== null) die(lockProblem);
  ok("bun.lock keeps the tested dependencies; clean rebuild + typecheck");

  const p = scratch("pack");
  await run(`cd server/typescript/packages/cli && bun pm pack --destination ${p}`);
  const pj = JSON.parse(await run(`tar -xzOf ${p}/*.tgz package/package.json`));
  const bad = Object.entries(pj.dependencies || {}).filter(([k, v]) => k.startsWith("@metaobjectsdev/") && v !== V.npm);
  if (bad.length) die(`packed cli pins stale sibling deps: ${JSON.stringify(bad)}`);
  ok(`packed deps pinned to ${V.npm}`);
  let packedChangelog = "";
  try { packedChangelog = await run(`tar -xzOf ${p}/*.tgz package/CHANGELOG.md`); } catch {}
  if (packedChangelog !== changelog) die("the packed cli does not carry this candidate's CHANGELOG.md");
  ok("packed cli carries this candidate's CHANGELOG.md");

  const home = scratch("npmhome");
  writeFileSync(join(home, ".npmrc"),
    `@metaobjectsdev:registry=${NPM_REG}\n${NPM_REG.replace(/^https?:/, "")}:_authToken=${TOKEN}\n`);

  // The one publish order (scripts/publish-set.mjs): a dependency never lands after its dependent.
  const untiered = set.filter((p) => !TIER_ORDER.includes(p.short));
  if (untiered.length) die(`no publish tier for ${untiered.map((p) => p.short).join(", ")}: add it to TIER_ORDER in scripts/publish-set.mjs`);
  const ordered = [...set].sort((a, b) => TIER_ORDER.indexOf(a.short) - TIER_ORDER.indexOf(b.short));

  // GATE 3 — ask bun where it would actually publish, and believe only that.
  const probe = await run("bun publish --dry-run --tag prerelease",
    { cwd: join(ROOT, ordered[0].dir), env: { ...process.env, HOME: home } });
  const seen = (probe.match(/^Registry:\s*(\S+)/m) || [])[1];
  if (seen !== NPM_REG) die(`bun would publish to ${seen}, not ${NPM_REG} — aborting`);
  ok(`bun publish target verified by dry-run: ${seen}`);

  begin("npm");
  if (!DRY) for (const pkg of ordered) {
    await run("bun publish --tag prerelease",
      { cwd: join(ROOT, pkg.dir), env: { ...process.env, HOME: home } });
    info(`published ${pkg.short}@${V.npm}`);
  }
  ok(DRY ? "npm: dry run, nothing published" : `npm: ${ordered.length} packages @ ${V.npm} (dist-tag prerelease)`);
  if (!DRY) published.push("npm");
}

// ── python ────────────────────────────────────────────────────────────────────────────
if (wants("python")) {
  const f = "server/python/pyproject.toml";
  touch(f);
  // The sdist carries server/python/CHANGELOG.md; the wheel installs it as metaobjects/CHANGELOG.md.
  writeFileSync(join(ROOT, f), readFileSync(join(ROOT, f), "utf8").replace(/^version = ".*"$/m, `version = "${V.pypi}"`)
    + `\n[tool.hatch.build.targets.wheel.force-include]\n"CHANGELOG.md" = "metaobjects/CHANGELOG.md"\n`);
  create("server/python/CHANGELOG.md", changelog);
  const dist = scratch("pydist");
  await run(`cd server/python && uv build --out-dir ${dist}`);
  let wheelChangelog = "", sdistChangelog = "";
  try {
    wheelChangelog = await run(`python3 -I -c "import sys, glob, zipfile; sys.stdout.write(zipfile.ZipFile(glob.glob(sys.argv[1] + '/*.whl')[0]).read('metaobjects/CHANGELOG.md').decode())" '${dist}'`);
    sdistChangelog = await run(`tar -xzOf '${dist}/metaobjects-${V.pypi}.tar.gz' 'metaobjects-${V.pypi}/CHANGELOG.md'`);
  } catch {}
  if (wheelChangelog !== changelog || sdistChangelog !== changelog) die("the Python sdist and wheel do not carry this candidate's CHANGELOG.md");
  ok(`python built ${V.pypi}, sdist and wheel each with the CHANGELOG`);
  begin("python");
  if (!DRY) {
    await run(`cd server/python && uv publish --publish-url "${PYPI_URL}" --username "${OWNER}" --password "${TOKEN}" ${dist}/*`);
    ok(`python: metaobjects ${V.pypi} → ${expectedHost}`);
  } else ok("python: dry run, nothing published");
  if (!DRY) published.push("python");
}

// ── csharp ────────────────────────────────────────────────────────────────────────────
if (wants("csharp")) {
  // No file edit needed — dotnet takes the version on the command line.
  const out = scratch("nupkg");
  const projs = ["MetaObjects/MetaObjects", "MetaObjects.Render/MetaObjects.Render",
                 "MetaObjects.Codegen/MetaObjects.Codegen", "MetaObjects.AspNetCore/MetaObjects.AspNetCore",
                 "MetaObjects.Cli/MetaObjects.Cli"];
  // Each package carries this candidate's CHANGELOG, and its release notes say so: the release
  // notes' tag link (Directory.Build.props) names a tag no candidate has.
  const notes = join(scratch("nuget-changelog"), "CHANGELOG.md");
  writeFileSync(notes, changelog);
  const releaseNotes = `Release candidate ${V.nuget}: the upgrade list is CHANGELOG.md in this package.`;
  for (const p of projs) {
    await run(`cd server/csharp && dotnet pack ${p}.csproj -c Release -o ${out} -p:Version=${V.nuget}` +
      ` -p:CandidateChangelog=${notes} "-p:PackageReleaseNotes=${releaseNotes}" --nologo -v q`);
  }
  ok(`csharp packed ${V.nuget} (${projs.length} packages, each with the CHANGELOG)`);
  begin("csharp");
  if (!DRY) {
    await run(`dotnet nuget push "${out}/*.nupkg" --source "${NUGET_SRC}" --api-key "${TOKEN}"`);
    ok(`csharp: ${projs.length} packages @ ${V.nuget} → ${expectedHost}`);
  } else ok("csharp: dry run, nothing published");
  if (!DRY) published.push("csharp");
}

// ── java / kotlin ─────────────────────────────────────────────────────────────────────
if (wants("java")) {
  const javaReleased = readFileSync(join(ROOT, "server/java/pom.xml"), "utf8").match(/<version>([^<]+)<\/version>/)[1];
  // Tree-wide sed, NOT `mvn versions:set` — versions:set walks only the reactor and
  // silently skips the two reactor-EXCLUDED integration-test modules, whose parent
  // version then lags (see scripts/check-pom-versions.sh, docs/RELEASING.md).
  const poms = [
    ...(await run(`grep -rl '${javaReleased}' --include=pom.xml server/java`)).trim().split("\n").filter(Boolean),
    "examples/showcase/jvm/pom.xml",
  ];
  touch(...poms);
  // In JS rather than `sed -i`, whose in-place flag GNU and BSD (macOS) sed spell differently.
  for (const f of poms) {
    const path = join(ROOT, f);
    writeFileSync(path, readFileSync(path, "utf8").replaceAll(javaReleased, V.maven));
  }
  await run("scripts/check-pom-versions.sh");
  ok(`java poms → ${V.maven}`);
  const settings = join(scratch("m2"), "settings.xml");
  writeFileSync(settings,
    `<settings xmlns="http://maven.apache.org/SETTINGS/1.0.0"><servers><server>` +
    `<id>mo-prerelease</id><username>${OWNER}</username><password>${TOKEN}</password>` +
    `</server></servers></settings>\n`);
  // `package` for a dry run, not `install`: a dry run must not write artifacts anywhere.
  const goal = DRY ? "package" : "deploy";
  const repo = keptScratch("m2repo");
  // Each jar carries META-INF/CHANGELOG.md (the candidate-changelog profile of server/java/pom.xml).
  // The copies the build leaves in target/classes are deleted on exit, so no later build packs them.
  const notesDir = scratch("maven-changelog");
  writeFileSync(join(notesDir, "CHANGELOG.md"), changelog);
  created.push(...poms.map((f) => join(dirname(f), "target", "classes", "META-INF", "CHANGELOG.md")));
  begin("java");
  await run(`cd server/java && mvn -B -s ${settings} -Dmaven.repo.local=${repo} ${goal} -DskipTests` +
     ` -Dcandidate.changelog.dir=${notesDir} -DaltDeploymentRepository="mo-prerelease::${MAVEN_URL}"`,
     { stdio: "inherit" });
  ok(DRY ? "java: dry run, built (package), nothing deployed" : `java: reactor @ ${V.maven} → ${expectedHost}`);
  if (!DRY) published.push("java");
}

// ── rust ──────────────────────────────────────────────────────────────────────────────
// The four crates, to the registry's Cargo index, in dependency order. This is the path the final
// release takes to crates.io, run first against a registry where a mistake can be undone.
if (wants("rust")) {
  const crateManifests = JSON.parse(await run(`cd ${RUST_DIR} && cargo metadata --format-version 1 --no-deps --locked`)).packages
    .map((p) => relative(ROOT, p.manifest_path));
  const manifests = [join(RUST_DIR, "Cargo.toml"), ...crateManifests];
  touch(...manifests, join(RUST_DIR, "Cargo.lock"));
  for (const m of manifests)
    writeFileSync(join(ROOT, m), candidateRustManifest(readFileSync(join(ROOT, m), "utf8"), V.cargo, CARGO_REGISTRY));
  // Each crate carries CHANGELOG.md: no crate declares `include`, so cargo packages the file beside its manifest.
  for (const m of crateManifests) create(join(dirname(m), "CHANGELOG.md"), changelog);
  const env = { ...process.env,
    CARGO_REGISTRIES_MO_PRERELEASE_INDEX: `sparse+${CARGO_URL}`,
    CARGO_REGISTRIES_MO_PRERELEASE_TOKEN: `Bearer ${TOKEN}`,
    CARGO_TARGET_DIR: keptScratch("rust-target"),
    CARGO_INCREMENTAL: "0", CARGO_PROFILE_DEV_DEBUG: "0" };
  delete env.CARGO_REGISTRY_TOKEN;                          // the crates.io token variable: never in this child
  delete env.CARGO_REGISTRY_DEFAULT; delete env.CARGO_REGISTRIES_CRATES_IO_TOKEN; delete env.CARGO_REGISTRIES_CRATES_IO_INDEX;

  // Offline: re-pin the workspace's own crates in the lockfile, fetching nothing.
  await run(`cd ${RUST_DIR} && cargo update --workspace --offline`, { env });
  ok(`rust manifests → ${V.cargo} (${manifests.length} files, siblings pinned to the private registry)`);

  // GATE 8 — the crates must pack and build from their own tarballs, the siblings resolving from
  // the private registry. `--workspace` resolves a sibling from the tarball it just made, which is
  // what lets a crate that depends on an unpublished sibling verify at all.
  // A dry run prints no target, so the target is proven from what cargo is GIVEN (the one place
  // that decides it) and checked again against what cargo REPORTS.
  const cargoPublish = async (extra) => {
    const args = [...extra, "--locked", "--allow-dirty", "--registry", CARGO_REGISTRY];
    try { assertCargoPublishTarget({ args, env, registry: CARGO_REGISTRY, expectedIndex: `sparse+${CARGO_URL}` }); }
    catch (e) { die(`refusing to run cargo publish: ${e.message}`); }
    const out = await run(`cd ${RUST_DIR} && cargo publish ${args.join(" ")} 2>&1`, { env });
    try { assertCargoPublishOutput({ output: out, registry: CARGO_REGISTRY, expectedIndex: `sparse+${CARGO_URL}`, published: !extra.includes("--dry-run") }); }
    catch (e) { die(`${e.message}\n${out}`); }
    return out;
  };
  await cargoPublish(["--dry-run", "--workspace"]);
  ok(`cargo publish dry run passed against ${expectedHost}`);

  begin("rust");
  if (!DRY) for (const name of RUST_CRATES) {
    // cargo waits for each crate to appear in the index before it returns, so the next can resolve it.
    console.log(await cargoPublish(["-p", name]));
    info(`published ${name}@${V.cargo}`);
  }
  ok(DRY ? "rust: dry run, nothing published" : `rust: ${RUST_CRATES.length} crates @ ${V.cargo} → ${expectedHost}`);
  if (!DRY) published.push("rust");
}

restoreAndRecord();
if (DRY) {
  console.log(`\n\x1b[32m\x1b[1m✔ dry run of ${CANON} passed; nothing was published.\x1b[0m\n`);
} else {
  console.log(`\n\x1b[32m\x1b[1m✅ ${CANON} is on the pre-release registry.\x1b[0m`);
  console.log(`   link a consumer: tools/prerelease/prerelease-link.sh link --project <dir> --version ${CANON}`);
  console.log(`   consumer guide:  docs/features/prerelease.md\n`);
}

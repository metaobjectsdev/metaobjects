#!/usr/bin/env bun
// One-command lockstep release of the @metaobjectsdev/* npm packages, and of the Rust crates
// when they have changed (ADR-0065 Amendment 3).
//
//   bun run release <version>               # commit, push, then STOP: publish-npm.yml publishes npm
//   bun run release <version> --finalize    # AFTER npm is live: check live, crates, smoke
//   bun run release <version> --stage       # fallback: stage npm from here for the owner's approval
//   bun run release <version> --dry-run     # everything except commit/stage/push
//   bun run release <version> --yes         # skip the interactive confirm
//   bun run release <version> --preflight-only   # run PHASE 0 and stop
//   bun run release <version> --crates=publish|skip   # override whether the crates ship
//
// This script does NOT publish npm. It bumps, checks, commits and pushes the release commit, then
// prints the next command: a manual start of .github/workflows/publish-npm.yml on that commit. The
// workflow publishes with npm trusted publishing, so no npm token is stored anywhere (npm ends
// direct publishing with tokens that bypass 2FA, target January 2027). Pushing a tag starts nothing.
// `--finalize` is the separate command that runs once npm is live: it checks every package is
// live at the version (naming any that is missing), publishes the Rust crates when this cut has
// them, and smoke-tests a clean external install.
//
// `--stage` is the FALLBACK for when the workflow cannot run: after the push, this script packs each
// package with bun, uploads it with `npm stage publish`, and STOPS. Nothing is live until the OWNER
// approves each staged package with 2FA (`npm stage approve <stage-id>`, printed per package; this
// script never runs approve). The two routes must never publish one version.
// The route and the printed text: scripts/lib/npm-route.mjs.
//
// The Rust crates publish to crates.io in the --finalize step, after npm is live, in dependency
// order, when a file they ship changed since the last `rust-v*` tag (or they never shipped,
// or expected-registry.json moved). scripts/lib/rust-release.mjs holds those rules.
//
// --preflight-only is NOT --dry-run. --dry-run still runs Phase 1, which writes the
// new version into every package.json of the lockstep set and into bun.lock, and rebuilds —
// nothing reverts that, and this repo carries a scar from a corrupting version bump.
// --preflight-only returns before any of it, so it is the safe way to exercise a
// preflight change.
//
// Collapses the manual ceremony into one command: preflight → bump → relock → build +
// typecheck → pack-verify → [CONFIRM] → commit → push → stop (with --stage: stage, then stop).
// It is the DIRECT-to-`latest` path (no RC) — correct for the common patch/minor where
// dependencies + package structure don't change; the pack-verify + post-publish external
// smoke are the safety net the RC used to provide. Use the RC dance manually only when
// deps/package layout change.
//
// The workflow run (or, with --stage, the owner's approval) is the irreversible step. Staging is
// reversible (`npm stage reject <stage-id>`), and a re-run skips what is already staged or live.
// Preflight refuses an already-taken version/tag.

import { execSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, existsSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir, homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { promoteChangelog } from "./lib/changelog-promote.mjs";
import { FRAGMENT_DIR, assembleChangelog, fragmentProblems, readFragments } from "./lib/changelog-fragments.mjs";
import { createInterface } from "node:readline/promises";
import { publishSet } from "./publish-set.mjs";
import { relockProblem, setLockVersions } from "./lock-versions.mjs";
import { mavenVersion } from "./maven-coordinate.mjs";
import {
  RUST_DIR, RUST_TAG_PREFIX, bumpRustManifest, crateVersionTaken, newestRustTag, rustPublishDecision,
  rustPublishOrder,
} from "./lib/rust-release.mjs";
import { distTag, npmSupportsStage, pack, stage } from "./npm-tarballs.mjs";
import { npmRoute, workflowNextSteps } from "./lib/npm-route.mjs";
import { findGreen, commitNotVersionOnly } from "./check-release-ci.mjs";
import { ejectReleaseRefusalAt } from "./eject-release-gate.mjs";
import { answersReleaseRefusal, readJobs } from "./answers-release-gate.mjs";
import {
  releaseBranchRefusal, newestNpmReleaseTag, latestRegressionRefusal, unmergedMaintenanceRefusal,
} from "./lib/release-branch.mjs";
import { readLocalCiRuns } from "./lib/release-ci.mjs";

const VERSION = process.argv[2];
const DRY = process.argv.includes("--dry-run");
const PREFLIGHT_ONLY = process.argv.includes("--preflight-only");
const YES = process.argv.includes("--yes");
const FINALIZE = process.argv.includes("--finalize");
const STAGE = npmRoute(process.argv) === "stage";
const CRATES_MODE = process.argv.find((a) => a.startsWith("--crates="))?.slice("--crates=".length) ?? "auto";

// A scratch root for the post-publish smoke that no stray node_modules can shadow.
// See finalize(). Kept beside the other helpers so the reason travels with the call.
const smokeRoot = () => {
  const root = join(homedir(), ".cache", "metaobjects-release-smoke");
  mkdirSync(root, { recursive: true });
  for (let d = root; d !== dirname(d); d = dirname(d)) {
    if (existsSync(join(d, "node_modules")))
      die(`${join(d, "node_modules")} would shadow the smoke test — remove it and re-run`);
  }
  return root;
};

const sh = (cmd, o = {}) => execSync(cmd, { encoding: "utf8", stdio: o.quiet ? "pipe" : "inherit", ...o });
const out = (cmd) => execSync(cmd, { encoding: "utf8" }).trim();
const ok = (m) => console.log(`\x1b[32m✓\x1b[0m ${m}`);
const die = (m) => { console.error(`\x1b[31m✗ ${m}\x1b[0m`); process.exit(1); };

if (!VERSION || !/^\d+\.\d+\.\d+(-rc\.\d+)?$/.test(VERSION)) {
  die("usage: bun run release <version> [--dry-run] [--yes] [--preflight-only] [--finalize] [--stage]   (e.g. 0.12.6)");
}

// --- the second command: after npm is live ---------------------------------------
// Everything that needs the packages to be PUBLIC runs here and nowhere else: first the
// liveness check, then the crates, then the smoke. It never stages and never publishes npm:
// the workflow (or the owner's approval of the staged packages) already did.
if (FINALIZE) {
  await finalize();
  process.exit(0);
}

/**
 * cargo reads a token from CARGO_REGISTRY_TOKEN or from the file `cargo login` writes.
 * Used by the preflight (fail before the bump is committed) and by --finalize (fail before
 * the first irreversible crates.io upload).
 */
function requireCargoToken() {
  const cargoHome = process.env.CARGO_HOME ?? join(homedir(), ".cargo");
  const credentials = ["credentials.toml", "credentials"].map((f) => join(cargoHome, f)).find(existsSync);
  if (!process.env.CARGO_REGISTRY_TOKEN && !(credentials && /\btoken\s*=/.test(readFileSync(credentials, "utf8")))) {
    die("crates.io has no token: publishing the crates would fail after the version bump is\n" +
        "  already committed. Run `cargo login` with a crates.io API token that has the\n" +
        "  publish-update scope (and publish-new for a crate's first release), or set\n" +
        "  CARGO_REGISTRY_TOKEN. Pass --crates=skip to cut without the crates.");
  }
}

/**
 * `bun run release <version> --finalize` — the command that runs AFTER npm is
 * live. Order per docs/RELEASING.md: every package live at the version
 * (name any that is missing and stop), then the crates, then the install smoke.
 */
async function finalize() {
  console.log(`\n── Finalizing ${VERSION} — after the npm packages are published ──\n`);
  const { set } = publishSet();
  const cli = set.find((p) => p.short === "cli");
  if (cli === undefined || cli.pkg.version !== VERSION) {
    die(`this tree is at ${cli?.pkg.version ?? "?"}, not ${VERSION} — --finalize finishes the release\n` +
        "  this tree states; run it on the release commit `bun run release <version>` produced.");
  }

  // 1. Every package in the set must be LIVE at the version. Anything missing here was not
  //    published or not approved (or has not propagated). Name it and stop:
  //    the crates and the smoke both need the packages installable.
  const missing = (await Promise.all(set.map(async (p) => {
    try {
      const r = await fetch(`https://registry.npmjs.org/${p.pkg.name.replace("/", "%2f")}`,
        { headers: { accept: "application/vnd.npm.install-v1+json" }, cache: "no-store", signal: AbortSignal.timeout(15_000) });
      if (r.status === 404) return p.pkg.name;
      if (!r.ok) die(`npm answered HTTP ${r.status} for ${p.pkg.name} — cannot verify ${VERSION} is live`);
      return (await r.json()).versions?.[VERSION] ? null : p.pkg.name;
    } catch { die(`could not reach npm to verify ${VERSION} is live (${p.pkg.name})`); }
  }))).filter(Boolean);
  if (missing.length) {
    die(`not live on npm yet — these packages are missing ${VERSION}:\n  ${missing.join("\n  ")}\n` +
        "Finish the npm publish first: \"Re-run failed jobs\" on the publish-npm.yml run, or, for a\n" +
        "--stage cut, the owner's `npm stage approve <stage-id>` per package,\n" +
        "then re-run:  bun run release " + VERSION + " --finalize");
  }
  ok(`npm: all ${set.length} packages live at ${VERSION} (${distTag(VERSION)})`);

  // 2. The crates, in dependency order — the same decision the preflight made, re-derived from
  //    the same rules. A partial finalize re-run skips crates that are already on crates.io.
  const rustTag = newestRustTag(out("git tag -l").split("\n"));
  let rust;
  try {
    rust = rustPublishDecision({
      lastTag: rustTag,
      changedPaths: rustTag ? out(`git diff --name-only ${rustTag} HEAD`).split("\n").filter(Boolean) : [],
      mode: CRATES_MODE,
    });
  } catch (e) { die(e.message); }
  if (!rust.publish) {
    ok(`crates.io: none (${rust.reason})`);
  } else {
    const metadata = JSON.parse(out(`cd ${RUST_DIR} && cargo metadata --format-version 1 --no-deps --locked`));
    const crates = rustPublishOrder(metadata);
    // The bump commit carries the workspace version; if it is not here, this tree never made
    // the crates decision (or the manifests moved since) — publishing would ship a wrong version.
    const offLine = metadata.packages.filter((p) => p.version !== VERSION);
    if (offLine.length) {
      die(`the Rust workspace is not at ${VERSION} (${offLine.map((p) => `${p.name}@${p.version}`).join(", ")}) —\n` +
          "  this cut's crates step was skipped or the manifests moved. Finish the crates by hand\n" +
          "  (`cargo publish -p <crate> --locked` in dependency order) or re-cut.");
    }
    requireCargoToken();
    if (!DRY && !YES) {
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      const ans = (await rl.question(`Publish ${crates.length} crates to crates.io at ${VERSION} (IRREVERSIBLE)? (y/N) `)).trim().toLowerCase();
      rl.close();
      if (ans !== "y" && ans !== "yes") die("aborted — nothing published to crates.io (npm is already live; re-run when ready)");
    }
    // crates.io asks automated clients to name themselves in the User-Agent.
    const agent = { "user-agent": "metaobjects-release (https://github.com/metaobjectsdev/metaobjects)" };
    for (const name of crates) {
      let live = false;
      try {
        const r = await fetch(`https://crates.io/api/v1/crates/${name}`, { headers: agent, signal: AbortSignal.timeout(15_000) });
        if (r.ok) live = crateVersionTaken(await r.json(), VERSION);
      } catch { /* unreachable: cargo publish below fails loudly if the registry is down */ }
      if (live) { ok(`${name}@${VERSION} already on crates.io — skipping (partial finalize re-run)`); continue; }
      if (DRY) { console.log(`  would publish ${name}@${VERSION} to crates.io`); continue; }
      sh(`cd ${RUST_DIR} && cargo publish -p ${name} --locked`, { quiet: true });
      ok(`published ${name}@${VERSION} to crates.io`);
    }
  }

  // 3. The smoke — the RC's safety net, and the proof the published packages install.
  //    NOT under tmpdir(): Node's resolution walks UP from the scratch dir, so a stale
  //    node_modules shadows anything the throwaway project does not hoist itself. See smokeRoot().
  if (DRY) {
    console.log("dry run: skipping the crates publish and the install smoke");
    return;
  }
  const sm = mkdtempSync(join(smokeRoot(), "rel-smoke-"));
  sh(`cd ${sm} && npm init -y`, { quiet: true });
  sh(`cd ${sm} && npm i @metaobjectsdev/cli@${distTag(VERSION)} --prefer-online`, { quiet: true });
  const v = out(`cd ${sm} && ./node_modules/.bin/meta --version`);
  if (!v.includes(VERSION)) die(`smoke FAILED: clean install reports ${v}, expected ${VERSION}`);
  ok(`smoke: clean external install → meta --version = ${v}`);

  console.log(`\n\x1b[32m\x1b[1m✅ ${VERSION} is live on npm ${distTag(VERSION)}${rust.publish ? " and crates.io" : ""}.\x1b[0m`);
  console.log(`\n\x1b[1mNOT DONE — v${VERSION} is not tagged yet, by design.\x1b[0m`);
  console.log(`   1. Bump PyPI/NuGet/Maven, run \`bun run site:payload\`, commit, push.`);
  console.log(`   2. Tag the ports: python-v${VERSION}, csharp-v${VERSION}, java-v${mavenVersion(VERSION)}` +
    (rust.publish ? `, ${RUST_TAG_PREFIX}${VERSION}.` : "."));
  console.log(`   3. \`bun scripts/finish-release.mjs ${VERSION}\` — gates the coordinates, then cuts v${VERSION}.`);
  console.log(`   The website pins to v${VERSION}, so tagging before step 1 publishes three stale versions.`);
  console.log(`   Docs version refs are NOT auto-bumped (low-value churn for a patch); batch them when convenient.`);
  console.log(`   The site payload IS auto-bumped and committed with the release — but only its npm coordinate.`);
  console.log(`   The PyPI/NuGet/Maven bump commit must run \`bun run site:payload\` or gates goes red.\n`);
}

// --- PHASE 0: preflight (all must pass) -----------------------------------
console.log(`\n── Releasing ${VERSION}${DRY ? "  (DRY RUN)" : ""} ──\n`);

// A final version does not go out while a stock generator's owned copy still calls emit
// code left in the package (ADR-0034 Amendment 8). First, because it is offline and
// instant, and everything after it costs time or cannot be undone. A release candidate
// passes: it is how the remaining gaps are tried against an adopter.
const ejectRefusal = ejectReleaseRefusalAt(VERSION, join(dirname(fileURLToPath(import.meta.url)), ".."));
if (ejectRefusal !== null) die(ejectRefusal);

// `main`, or a `release/<major>.<minor>` maintenance branch cutting a version on its own
// line (scripts/lib/release-branch.mjs). Everything below that pushes or compares against
// the remote uses THIS branch, so a maintenance cut never touches main.
const branch = out("git rev-parse --abbrev-ref HEAD");
const branchRefusal = releaseBranchRefusal(branch, VERSION);
if (branchRefusal !== null) die(branchRefusal);
sh("git fetch origin", { quiet: true });
if (out(`git rev-parse --verify --quiet origin/${branch} || true`) === "") {
  die(`${branch} has no origin/${branch} — push the branch first`);
}
if (out(`git rev-list --count HEAD..origin/${branch}`) !== "0") die(`${branch} is behind origin/${branch} — pull first`);

// A minor or major cut must already hold every commit of the previous release/<M>.<m>
// maintenance branch: a fix shipped as a patch from it and never brought to main would
// otherwise be missing from the new line (docs/RELEASING.md, Step 0).
const maintenanceBranches = out("git branch -r --format='%(refname:short)'")
  .split("\n").map((b) => b.trim().replace(/^origin\//, "")).filter(Boolean);
const unmergedRefusal = unmergedMaintenanceRefusal(VERSION, maintenanceBranches,
  (b) => Number(out(`git rev-list --count HEAD..origin/${b}`)));
if (unmergedRefusal !== null) die(unmergedRefusal);

// Full CI (`local-ci`) on HEAD's exact commit must have completed with success before
// anything is written or staged. PR checks run `ts-slow` only for PRs that select the
// ts port, and two green PRs can still break main together, so a failure on main can sit red
// while every PR stays green. No bypass flag; on a `release/<major>.<minor>`
// maintenance branch (where `local-ci` does not trigger on push), dispatch a full run first.
//
// The same check the four publish workflows make (scripts/check-release-ci.mjs): a green
// ANCESTOR counts when every commit after it changes only released version strings and
// release notes — which is what makes a re-run after a partial staging work. The release
// commit this script makes is exactly such a version commit, and its own run cannot exist
// yet; refusing to re-run on that basis would strand a half-staged release.
const headSha = out("git rev-parse HEAD");
const ciReader = {
  runs: readLocalCiRuns,
  parent: (at) => out(`git show -s --format=%P ${at}`).split(" ")[0] || null,
  versionOnly: commitNotVersionOnly,
};
const ciVerdict = findGreen(headSha, branch, ciReader);
if ("refusal" in ciVerdict) die(ciVerdict.refusal);
ok(`local-ci: green on ${ciVerdict.green.slice(0, 9)}${ciVerdict.green === headSha ? "" : " (version commits follow it)"}`);
// A green run can have left languages out. A final version needs one that ran all six and compared
// them with the one list of what each language can do (ADR-0077).
const answersRefusal = answersReleaseRefusal(VERSION, { sha: headSha, ref: branch, commits: ciReader, jobs: readJobs });
if (answersRefusal !== null) die(answersRefusal);

// Clean tree, except the CHANGELOG and its fragments (we assemble the fragments into it and
// promote its [Unreleased] section, so an aborted run leaves both changed) and untracked noise.
const dirty = out("git status --porcelain").split("\n")
  .filter((l) => l && !l.startsWith("??") && !l.endsWith("CHANGELOG.md") && !l.slice(3).startsWith(`${FRAGMENT_DIR}/`));
if (dirty.length) die(`uncommitted changes:\n${dirty.join("\n")}\n(commit or stash first; CHANGELOG and ${FRAGMENT_DIR}/ are allowed)`);

// Malformed changelog fragments would be folded into the release notes as they are.
const fragmentErrors = readFragments(FRAGMENT_DIR).flatMap((f) => fragmentProblems(f.name, f.text));
if (fragmentErrors.length) die(`malformed changelog fragments (${FRAGMENT_DIR}/README.md):\n${fragmentErrors.join("\n")}`);

const NPM_TAG = `npm-v${VERSION}`;
if (out(`git tag -l v${VERSION}`)) die(`tag v${VERSION} already exists`);
// The `npm-v*` tag is not made anymore (publish-npm.yml has no tag trigger), but a stale one
// from the workflow era would still name this version: refuse, so the tag ledger stays honest.
if (out(`git tag -l ${NPM_TAG}`)) die(`tag ${NPM_TAG} already exists — remove it or pick another version`);

// A staged final version goes to `latest`, so a version older than the newest release would
// move `latest` backwards — finish-release gate 6 catches that only after the approval; this
// refuses it before anything irreversible. Same npm-line tag resolution the site deploy
// uses (scripts/lib/release-branch.mjs).
const latestRefusal = latestRegressionRefusal(VERSION, newestNpmReleaseTag(out));
if (latestRefusal !== null) die(latestRefusal);

// Can we stage AT ALL? Asked for --stage only; the workflow route uses no npm login here. Staging needs an npm with the `stage` command and a logged-in account —
// any token type: `npm stage publish` never prompts for 2FA (that is the whole point of
// staging), and the OWNER approves with 2FA afterwards. npm is ending direct publishing with
// tokens that bypass 2FA (target January 2027), so this script no longer accepts a stored
// token at all. Checked here, before the version bump, because the bump is committed and
// pushed before the first upload — discovering a missing login or an npm without `stage` at
// the staging step strands the release mid-flight.
if (STAGE && !npmSupportsStage()) {
  die(`npm ${out("npm --version")} has no \`npm stage\` command — the staged-publishing route\n` +
      "  needs an npm that does. Upgrade npm (docs/RELEASING.md, \"Prerequisites\").");
}
if (STAGE) try {
  const who = out("npm whoami").trim();
  ok(`npm auth: ${who} (staging needs no 2FA; the owner approves with it)`);
} catch {
  die("npm is not logged in (`npm whoami` failed) — staging uploads need a login with write\n" +
      "  access to @metaobjectsdev, even though it never prompts for 2FA. Run:\n" +
      "    npm login\n" +
      "  Any token type stages; the owner's approval is where 2FA happens.");
}

// The lockstep set = every non-private package at the CURRENT version (cli's version),
// in tier order. Derived by scripts/publish-set.mjs, which the publish workflow
// .github/workflows/publish-npm.yml also reads — the publish paths must never disagree about
// which packages ship (they did: the workflow's hardcoded list omitted docs-site, a runtime
// dependency of the cli).
// It throws rather than returns on a set that is untiered, mis-ordered, or not closed over
// its own sibling deps; what is pushed below this line is what npm publishes.
const { lockstep: current, set } = publishSet();

// Changelog computed in memory before anything is written: a "split" layout must stop the
// release before the version bump, not after it has dirtied package.json and bun.lock.
// The fragments become ordinary [Unreleased] entries (scripts/lib/changelog-fragments.mjs);
// a section prepared ahead of the cut carries the date it was started and is restamped with
// the release date (rule and cases: scripts/lib/changelog-promote.mjs, tested by
// scripts/test-changelog-promote.mjs).
const fragments = readFragments(FRAGMENT_DIR);
const assembled = assembleChangelog(readFileSync("CHANGELOG.md", "utf8"), fragments);
const today = out("date +%F");
const promoted = promoteChangelog(
  assembled,
  VERSION,
  today,
  `_npm \`${VERSION}\` (full lockstep across all ${set.length} \`@metaobjectsdev/*\` publish candidates)._`,
);
if (promoted.action === "split") {
  die(
    `CHANGELOG has entries under [Unreleased] (${fragments.length} from changelog.d/) above a prepared [${VERSION}] section. ` +
      "Fold them into that section by hand (node scripts/changelog-fragments.mjs --assemble, then move them), and re-run.",
  );
}

// The target version must be free for EVERY package in the set, not just the cli.
// Checking one package is a late failure waiting to happen: npm versions are permanent
// (unpublish is refused outright once anything depends on the version, and deprecating it
// does not free the number), so a version burned on a single package — as
// @metaobjectsdev/metadata@0.24.0-rc.1 is — would fail mid-staging, after its dependencies
// had already shipped irreversibly. A STAGED-but-unapproved version does not appear here
// (staged packages are not public), which is what lets a re-run after a partial staging
// reach the staging step; the staging step itself skips what is already staged or live.
// Checked in parallel: 14 sequential `npm view`s is 14s.
const taken = (await Promise.all(set.map(async (p) => {
  try {
    const r = await fetch(`https://registry.npmjs.org/${p.pkg.name.replace("/", "%2f")}`,
      { headers: { accept: "application/vnd.npm.install-v1+json" }, signal: AbortSignal.timeout(15_000) });
    if (r.status === 404) return null;             // never published = free
    // Any other non-OK status is fatal, not "free": failing open here re-creates the
    // irreversible mid-publish partial failure this preflight exists to prevent.
    if (!r.ok) die(`npm answered HTTP ${r.status} for ${p.pkg.name} — cannot verify ${VERSION} is free`);
    return (await r.json()).versions?.[VERSION] ? p.pkg.name : null;
  } catch { die(`could not reach npm to verify ${VERSION} is free (${p.pkg.name})`); }
}))).filter(Boolean);
if (taken.length)
  die(`${VERSION} is already published for:\n  ${taken.join("\n  ")}\n` +
      `npm versions are permanent — pick the next free version.\n` +
      "(If this release is only HALF-PUBLISHED, that is not this case: finish it with \"Re-run failed\n" +
      "  jobs\" on the publish-npm.yml run, or, for a --stage cut, the owner's remaining approvals, then\n" +
      "  `bun run release " + VERSION + " --finalize`. This refusal is for a version that SHIPPED.)");
ok(`preflight: on ${branch}, synced, ${VERSION} free on all ${set.length} packages`);
ok(`lockstep set @ ${current}: ${set.length} packages → ${VERSION}`);

// --- the Rust crates: do they ship this cut, and can they? -----------------
// Decided here, with npm's checks, for the same reason: everything after the version bump is
// committed and pushed before the first publish, so a dead token or a taken number found at
// the publish step strands the release half-shipped.
const rustTag = newestRustTag(out("git tag -l").split("\n"));
let rust;
try {
  rust = rustPublishDecision({
    lastTag: rustTag,
    changedPaths: rustTag ? out(`git diff --name-only ${rustTag} HEAD`).split("\n").filter(Boolean) : [],
    mode: CRATES_MODE,
  });
} catch (e) { die(e.message); }
let crates = [];
if (!rust.publish) {
  ok(`crates.io: sits this release out (${rust.reason})`);
} else {
  crates = rustPublishOrder(JSON.parse(out(`cd ${RUST_DIR} && cargo metadata --format-version 1 --no-deps --locked`)));
  // The crates publish in the --finalize step, after npm is live — but a dead token is caught
  // HERE, before the version bump is committed, for the same reason the npm login is checked here.
  requireCargoToken();
  // crates.io asks automated clients to name themselves in the User-Agent.
  const agent = { "user-agent": "metaobjects-release (https://github.com/metaobjectsdev/metaobjects)" };
  const takenCrates = (await Promise.all(crates.map(async (name) => {
    try {
      const r = await fetch(`https://crates.io/api/v1/crates/${name}`, { headers: agent, signal: AbortSignal.timeout(15_000) });
      if (r.status === 404) return null;             // never published = free
      if (!r.ok) die(`crates.io answered HTTP ${r.status} for ${name} — cannot verify ${VERSION} is free`);
      return crateVersionTaken(await r.json(), VERSION) ? name : null;
    } catch { die(`could not reach crates.io to verify ${VERSION} is free (${name})`); }
  }))).filter(Boolean);
  if (takenCrates.length) {
    die(`${VERSION} is already published on crates.io for:\n  ${takenCrates.join("\n  ")}\n` +
        "crates.io versions are permanent (a yank does not free the number) — pick the next free version.");
  }
  ok(`crates.io: ${crates.length} crates ship (${rust.reason}); ${VERSION} free on all of them`);
}

// The showcase corpus is what metaobjects.dev publishes as "real `meta gen` output",
// so a stale tree is a stale claim on a public page. Checked BEFORE the version bump,
// which is committed and pushed long before the first publish.
//
// LAST in Phase 0 on purpose: this is the only slow check here (it shells out to
// mvn/dotnet/uv), so everything cheap — and everything that fails often, like a dead
// npm token — gets to fail first.
//
// `--all-ports`, never a bare `--check`: without it a missing mvn/dotnet/uv makes
// regen-showcase SKIP that port and still exit 0, so the preflight would pass on a box
// that never checked Java at all. This is the one place that refuses to leave a port
// out; the ci-local gate deliberately runs the bun-only half.
try {
  sh("bun scripts/regen-showcase.ts --check --all-ports", { quiet: true });
  sh("bun scripts/build-site-payload.ts --check", { quiet: true });
  ok("site payload: showcase fresh on all five ports, payload fresh");
} catch (e) {
  die("the site payload is stale, or a port's toolchain is missing — the site would\n" +
      "  publish a stale claim. Run `bun scripts/regen-showcase.ts --all-ports` and\n" +
      "  `bun run site:payload`, review the diff, and commit before releasing.\n\n" +
      `${e.stdout ?? ""}${e.stderr ?? ""}`);
}

// The bidirectional payload <-> site check, against the LIVE site.
//
// The deploy-time injector deliberately checks only ONE direction (a placeholder the
// payload cannot fill), because running the bidirectional check there would fail every
// unrelated site edit -- prose included -- from the moment a placeholder lands until the
// next release. The other direction is enforced HERE instead: this is the last moment a
// mismatch is fixable before a tag exists, and a failed Pages deploy is expensive to
// recover (never re-run one; fix forward).
//
// It reaches the NETWORK, which is why it lives in scripts/ rather than scripts/site/ --
// `gate_site_payload` globs that directory and the gates lane must stay offline-safe.
try {
  sh("bun test scripts/site-bijection.test.ts", { quiet: true });
  ok("site bijection: every payload snippet is on a live page, and vice versa");
} catch (e) {
  die("the committed payload and the LIVE site disagree. A snippet the site does not\n" +
      "  reference is dead weight; a placeholder the payload cannot fill would deploy as\n" +
      "  an empty code block. Fix the site repo (or the snippet registry) and push it\n" +
      "  BEFORE tagging -- the deploy pins to the release tag.\n\n" +
      `${e.stdout ?? ""}${e.stderr ?? ""}`);
}

if (PREFLIGHT_ONLY) {
  ok("--preflight-only: Phase 0 passed; stopping before the version bump");
  process.exit(0);
}

// --- PHASE 1: bump --------------------------------------------------------
for (const p of set) {
  p.pkg.version = VERSION;
  writeFileSync(join(p.dir, "package.json"), JSON.stringify(p.pkg, null, 2) + "\n");
}
ok(`bumped ${set.length} package.json → ${VERSION}`);
const rustManifests = [];
if (rust.publish) {
  const members = JSON.parse(out(`cd ${RUST_DIR} && cargo metadata --format-version 1 --no-deps --locked`))
    .packages.map((p) => p.manifest_path);
  for (const manifest of [join(RUST_DIR, "Cargo.toml"), ...members]) {
    writeFileSync(manifest, bumpRustManifest(readFileSync(manifest, "utf8"), VERSION));
    rustManifests.push(manifest);
  }
  sh(`cd ${RUST_DIR} && cargo update --workspace --offline`, { quiet: true });
  ok(`bumped the Rust workspace → ${VERSION} (${rustManifests.length} manifests, Cargo.lock)`);
}

// --- PHASE 2+3: relock + clean build --------------------------------------
// The tested bun.lock is kept: only our own version lines move in it (scripts/lock-versions.mjs
// says why). Compared again after the build, so nothing in between can have re-resolved it.
const relocked = setLockVersions(readFileSync("bun.lock", "utf8"), set.map((p) => p.dir), VERSION);
writeFileSync("bun.lock", relocked);
const assertLockKept = () => {
  const problem = relockProblem(relocked, readFileSync("bun.lock", "utf8"));
  if (problem !== null) die(problem);
};
sh("bun install --frozen-lockfile", { quiet: true });
assertLockKept();
ok(`bun.lock: ${set.length} version lines → ${VERSION}, every dependency as tested`);
sh("bun run clean", { quiet: true });
sh("bun run build", { quiet: true });
sh("bun run typecheck", { quiet: true });
assertLockKept();
ok("clean rebuild + typecheck");

// --- pack-verify: the cli tarball pins siblings to VERSION, no workspace:* --
const p = mkdtempSync(join(tmpdir(), "rel-pack-"));
sh(`cd server/typescript/packages/cli && bun pm pack --destination ${p}`, { quiet: true });
const packed = out(`tar -xzOf ${p}/*.tgz package/package.json`);
const pj = JSON.parse(packed);
if (pj.version !== VERSION) die(`packed cli version is ${pj.version}, expected ${VERSION}`);
const bad = Object.entries(pj.dependencies || {}).filter(([k, v]) => k.startsWith("@metaobjectsdev/") && v !== VERSION);
if (bad.length) die(`packed cli pins stale/workspace sibling deps: ${JSON.stringify(bad)}`);
ok(`packed deps verified: all @metaobjectsdev/* pinned to ${VERSION}`);

// --- pack-verify the crates: each packages and builds from its own tarball -------
// `--workspace` resolves the sibling crates from the tarballs it just made, so a crate that
// would only build against a path in this checkout fails here, not on crates.io.
// `--allow-dirty` because the version bump above is not committed yet. The script clears
// stale unpacked copies and stale builds of our crates first, which a re-run at the same
// version would otherwise verify against.
if (rust.publish) {
  sh(`scripts/rust-publish-dry-run.sh ${RUST_DIR}`, { quiet: true });
  ok(`crates pack-verified: ${crates.join(", ")} @ ${VERSION}`);
}

// --- write the changelog computed in Phase 0 -----------------------------------------
// One file per change (scripts/lib/changelog-fragments.mjs): the fragments became ordinary
// [Unreleased] entries in `assembled`, and the files go, so the release commit carries one
// CHANGELOG and an empty changelog.d/.
if (fragments.length) {
  for (const f of fragments) rmSync(join(FRAGMENT_DIR, f.name));
  ok(`${fragments.length} changelog fragment(s) assembled into [Unreleased]`);
}
if (promoted.action === "nothing") {
  if (fragments.length) writeFileSync("CHANGELOG.md", assembled);
  console.warn(`\x1b[33m! CHANGELOG has no entries and no [${VERSION}] section — add one before releasing\x1b[0m`);
} else {
  writeFileSync("CHANGELOG.md", promoted.text);
  ok(promoted.action === "promoted" ? `CHANGELOG promoted → [${VERSION}]` : `CHANGELOG [${VERSION}] dated ${today}`);
}

// --- refresh the site payload, which EMBEDS the versions Phase 1 just changed ------
// Phase 0 checked the payload against the OLD versions; Phase 1 then rewrote
// cli/package.json, which is one of the five coordinates the payload carries. Without
// this the release commit lands with a payload naming the previous version, `gates` goes
// red on main at the very next push, and once the site injection lands the page would
// publish stale coordinates. Regenerated BEFORE the confirm below so a failure happens
// before anyone is asked to publish.
//
// The PyPI/NuGet/Maven bump is a SEPARATE commit and changes three more coordinates —
// it must run `bun run site:payload` too. See docs/RELEASING.md.
sh("bun scripts/build-site-payload.ts", { quiet: true });
ok("site payload regenerated for the new version");

// --- the agent skills' generated blocks, which also name the version -----------------
// The capability sheet is generated from the cli version Phase 1 changed. Left stale, `gates` goes
// red on the release commit, and the publish workflows then refuse every later version commit.
const SHARED_CONTEXT = "agent-context/skills";
sh("bun server/typescript/packages/sdk/scripts/build-agent-context-shared.ts", { quiet: true });
ok("agent skills: generated blocks name the new version");

// --- PHASE 6: STOP — confirm before the commit is pushed --------------------
// Nothing here publishes. The workflow run (or, with --stage, the owner's `npm stage approve`)
// is the irreversible step. A final version goes to `latest`; a candidate to `next` (distTag).
const npmDistTag = distTag(VERSION);
console.log(STAGE
  ? `\n\x1b[1mReady to stage ${VERSION} to npm \`${npmDistTag}\` — uploads, publishes nothing.\x1b[0m`
  : `\n\x1b[1mReady to commit and push ${VERSION}, for publish-npm.yml to publish to \`${npmDistTag}\`.\x1b[0m`);
console.log(`  packages: ${set.length}  |  packed deps: pinned  |  build: clean`);
console.log(rust.publish
  ? `  and ${crates.length} crates to crates.io in --finalize (IRREVERSIBLE): ${crates.join(", ")}`
  : `  crates.io: none (${rust.reason})`);
if (DRY) { ok("dry run — stopping before the commit (nothing committed, pushed or staged)"); process.exit(0); }
if (!YES) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const ans = (await rl.question(STAGE
    ? `Stage ${VERSION} to ${npmDistTag}? The owner approves afterwards with 2FA. (y/N) `
    : `Commit and push ${VERSION}? Nothing is published yet. (y/N) `)).trim().toLowerCase();
  rl.close();
  if (ans !== "y" && ans !== "yes") die("aborted — nothing committed, pushed or staged");
}

// --- commit the release ---------------------------------------------------
// Idempotent for a re-run: the first run's commit may already exist (a re-run after a partial
// staging must reach the staging step, which skips what is staged or live).
if (out("git status --porcelain").split("\n").filter((l) => l && !l.startsWith("??")).length === 0) {
  ok("release commit already exists (re-run) — nothing to commit");
} else {
  sh(`git add -A server/typescript/packages/*/package.json client/web/packages/*/package.json bun.lock CHANGELOG.md ${FRAGMENT_DIR} examples/showcase/site-payload.json ${SHARED_CONTEXT}`);
  if (rust.publish) sh(`git add ${[...rustManifests, join(RUST_DIR, "Cargo.lock")].join(" ")}`);
  sh(`git commit -q -m "chore(release): @metaobjectsdev TypeScript packages ${VERSION}"`);
  ok("committed");
}

// --- PHASE 7: push the branch, and stop (with --stage: stage the packed files, and stop) ---
// The branch goes first so the commit the published tarballs are built from is on origin.
sh(`git push origin ${branch}`, { quiet: true });
ok(`${branch} is pushed`);

if (!STAGE) {
  console.log(`\n${workflowNextSteps({ version: VERSION, branch, sha: out("git rev-parse HEAD") })}\n`);
  console.log(`   Then the rest of the coordinated cut (docs/RELEASING.md): bump PyPI/NuGet/Maven,`);
  console.log(`   tag the ports, and cut v${VERSION} with finish-release. The \`v\` tag is NOT cut here.`);
  process.exit(0);
}

// Pack the whole set with bun — the same pack + sibling-pin check the publish workflow
// runs (scripts/npm-tarballs.mjs) — then upload each file with `npm stage publish`. Staging is
// per-package and reversible (`npm stage reject <stage-id>`); it never prompts for 2FA, and
// nothing is live until the owner approves. This script never runs `npm stage approve`.
const stageDir = mkdtempSync(join(tmpdir(), "rel-stage-"));
try {
  pack(stageDir);
  await stage(stageDir);
} catch (e) {
  die(`staging stopped: ${e instanceof Error ? e.message : String(e)}\n` +
      "  Packages already staged stay staged (they are not published). Fix the cause and re-run\n" +
      "  `bun run release " + VERSION + " --stage` — it skips what is already staged or live.\n" +
      "  `npm stage list` shows what is waiting for approval.");
}

console.log(`\n\x1b[33m\x1b[1m⏸  ${VERSION} is STAGED on npm ${npmDistTag} — nothing is live yet.\x1b[0m`);
console.log(`   The owner approves each staged package above with 2FA (one command per package,`);
console.log(`   in dependency order). There is no batch approve. A staged package can be rejected\n` +
  "   with `npm stage reject <stage-id>` while the decision is being made.\n");
console.log(`   After every package is approved and live, finish this cut:`);
console.log(`     bun run release ${VERSION} --finalize   # checks npm is live, publishes the crates, smoke-tests`);
console.log(`   Then the rest of the coordinated cut (docs/RELEASING.md): bump PyPI/NuGet/Maven,`);
console.log(`   tag the ports, and cut v${VERSION} with finish-release. The \`v\` tag is NOT cut here.`);

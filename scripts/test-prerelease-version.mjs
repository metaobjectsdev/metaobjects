#!/usr/bin/env node
// Tests for scripts/prerelease-version.mjs — the decisions that number a pre-release cut.
//
//   node scripts/test-prerelease-version.mjs
//
// P1  "released" comes from public npm and the release tags, not package.json, and a cut never
//     skips an unpublished CHANGELOG section (release prep bumped package.json to 1.1.0 and the
//     next rc went out as 1.2.0-rc.3).
// P2  the iteration counter reads every page of the registry's listing.
// P3  a SIGTERM restores the version files, as exit and SIGINT already did, and stops a step that
//     is still running instead of letting the run publish the remaining registries first.
// P5  every published candidate leaves one row in the committed log: candidate, commit, date, registries.
// P4  only CHANGELOG sections on the released major line or the next one count; the old Maven-only [7.x] sections
//     made a cut after 1.2.0 propose 7.20.12.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { assembleChangelog, readFragments, unfoldedFragmentsProblem } from "./lib/changelog-fragments.mjs";
import {
  CANDIDATE_LOG_HEADER, appendCandidateLog, candidateFragmentMessage, candidateLogRow, candidateRegistries, changelogVersions, collectPages, decideBase,
  latestReleaseTag, releasedVersion, run,
} from "./prerelease-version.mjs";
import { candidateChangelog } from "./npm-candidate.mjs";

let fails = 0;
const test = async (name, fn) => {
  try { await fn(); console.log(`ok:   ${name}`); }
  catch (e) { fails++; console.error(`FAIL: ${name}\n      ${e.message}`); }
};

const CHANGELOG = "# Changelog\n\n## [Unreleased]\n\n## [1.1.0] — 2026-10-10\n\n## [1.0.13] — 2026-10-03\n\n## [1.0.12]\n";

await test("changelog sections are read in order, [Unreleased] skipped", () => {
  assert.deepEqual(changelogVersions(CHANGELOG), ["1.1.0", "1.0.13", "1.0.12"]);
});

await test("the release tag is the highest plain tag on the npm major line", () => {
  assert.equal(latestReleaseTag(["v1.0.9", "v1.0.13", "v1.1.0-rc.3", "v7.20.12", "v1.0.10"], 1), "1.0.13");
  assert.equal(latestReleaseTag(["v7.20.12"], 1), null);
});

await test("P4: a section from another major line (the old Maven-only [7.x]) is never the base", () => {
  // 1.2.0 released; the CHANGELOG still carries historical Maven-only sections such as [7.20.12],
  // which sort above every 1.x number. The cut must be 1.3.0 (nothing on 1.x is unpublished), not 7.20.12.
  const md = "## [Unreleased]\n\n## [1.2.0] — 2026-10-30\n\n## [1.1.4]\n\n## [7.20.12] — 2026-08-02\n";
  assert.deepEqual(decideBase({ released: "1.2.0", changelog: changelogVersions(md), explicit: null }),
    { base: "1.3.0", source: "guessed from released 1.2.0" });
  // and an explicit --base is not refused for "skipping" a section on another line
  assert.equal(decideBase({ released: "1.2.0", changelog: changelogVersions(md), explicit: "1.2.1" }).base, "1.2.1");
});

await test("P4: the NEXT major's section, being prepared, is still the base", () => {
  const md = "## [Unreleased]\n\n## [2.0.0]\n\n## [1.2.0] — 2026-10-30\n\n## [7.20.12] — 2026-08-02\n";
  assert.deepEqual(decideBase({ released: "1.2.0", changelog: changelogVersions(md), explicit: null }),
    { base: "2.0.0", source: "CHANGELOG.md" });
});

await test("P1: release prep's package.json bump does not make 1.1.0 'released'", () => {
  // package.json says 1.1.0 (the prep PR); npm and the tags say 1.0.13.
  const released = releasedVersion({ npmLatest: "1.0.13", tags: ["v1.0.13", "v1.1.0-rc.2"], major: 1 });
  assert.equal(released, "1.0.13");
  assert.deepEqual(decideBase({ released, changelog: changelogVersions(CHANGELOG), explicit: null }),
    { base: "1.1.0", source: "CHANGELOG.md" });
});

await test("released is the newer of npm and the tags (either may lag)", () => {
  assert.equal(releasedVersion({ npmLatest: "1.0.12", tags: ["v1.0.13"], major: 1 }), "1.0.13");
  assert.equal(releasedVersion({ npmLatest: "1.0.13", tags: [], major: 1 }), "1.0.13");
  assert.equal(releasedVersion({ npmLatest: null, tags: [], major: 1 }), null);
});

await test("once 1.1.0 is released, the next minor is guessed", () => {
  assert.deepEqual(decideBase({ released: "1.1.0", changelog: ["1.1.0", "1.0.13"], explicit: null }),
    { base: "1.2.0", source: "guessed from released 1.1.0" });
});

await test("a patch section ahead of the release is the base, not the next minor", () => {
  assert.equal(decideBase({ released: "1.0.13", changelog: ["1.0.14", "1.0.13"], explicit: null }).base, "1.0.14");
});

await test("--base may not skip an unpublished CHANGELOG section", () => {
  assert.throws(() => decideBase({ released: "1.0.13", changelog: ["1.1.0", "1.0.13"], explicit: "1.2.0" }),
    /would skip the unpublished CHANGELOG section \[1\.1\.0\]/);
  assert.equal(decideBase({ released: "1.0.13", changelog: ["1.1.0"], explicit: "1.1.0" }).base, "1.1.0");
});

await test("--base may not name a released version", () => {
  assert.throws(() => decideBase({ released: "1.1.0", changelog: ["1.1.0"], explicit: "1.1.0" }), /not newer/);
});

await test("with nothing to read, only an explicit --base proceeds", () => {
  assert.throws(() => decideBase({ released: null, changelog: ["1.1.0"], explicit: null }), /Pass --base/);
  assert.equal(decideBase({ released: null, changelog: ["1.1.0"], explicit: "1.1.0" }).base, "1.1.0");
});

await test("P2: every page is read, and the walk stops at the first short page", async () => {
  const items = Array.from({ length: 352 }, (_, i) => i);
  const asked = [];
  const all = await collectPages((page, limit) => {
    asked.push(page);
    return items.slice((page - 1) * limit, page * limit);
  }, 50);
  assert.equal(all.length, 352);
  assert.deepEqual(asked, [1, 2, 3, 4, 5, 6, 7, 8]);
  // An exact multiple ends on the empty page that follows it.
  const exact = await collectPages((page, limit) => items.slice(0, 100).slice((page - 1) * limit, page * limit), 50);
  assert.equal(exact.length, 100);
});

await test("P3: SIGTERM runs the restore before the process ends", async () => {
  const dir = mkdtempSync(join(tmpdir(), "prerelease-sigterm-"));
  try {
    const marker = join(dir, "restored");
    const child = join(dir, "child.mjs");
    const mod = pathToFileURL(join(import.meta.dirname, "prerelease-version.mjs")).href;
    writeFileSync(child, `
      import { writeFileSync } from "node:fs";
      import { installRestoreHandlers } from ${JSON.stringify(mod)};
      installRestoreHandlers(() => writeFileSync(${JSON.stringify(marker)}, "yes"));
      console.log("ready");
      setInterval(() => {}, 1000);
    `);
    const proc = spawn(process.execPath, [child], { stdio: ["ignore", "pipe", "inherit"] });
    await new Promise((resolve) => proc.stdout.once("data", resolve));
    const exited = new Promise((resolve) => proc.on("exit", (code, signal) => resolve({ code, signal })));
    proc.kill("SIGTERM");
    const { code } = await exited;
    assert.equal(code, 143);
    assert.ok(existsSync(marker), "restore did not run on SIGTERM");
    assert.equal(readFileSync(marker, "utf8"), "yes");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

await test("P3: SIGTERM during a running step stops the step and the run, then restores", async () => {
  const dir = mkdtempSync(join(tmpdir(), "prerelease-sigterm-step-"));
  try {
    const at = (name) => join(dir, name);
    const child = at("child.mjs");
    const mod = pathToFileURL(join(import.meta.dirname, "prerelease-version.mjs")).href;
    // The step backgrounds a subshell, which a kill of the shell alone would leave running.
    const step = `echo up > '${at("started")}'; (sleep 1; echo leaked > '${at("leaked")}') & wait`;
    writeFileSync(child, `
      import { writeFileSync } from "node:fs";
      import { installRestoreHandlers, run } from ${JSON.stringify(mod)};
      installRestoreHandlers(() => writeFileSync(${JSON.stringify(at("restored"))}, "yes"));
      await run(${JSON.stringify(step)});
      writeFileSync(${JSON.stringify(at("continued"))}, "yes");
    `);
    const proc = spawn(process.execPath, [child], { stdio: "inherit" });
    const exited = new Promise((resolve) => proc.on("exit", (code, signal) => resolve({ code, signal })));
    for (let i = 0; i < 250 && !existsSync(at("started")); i++) await new Promise((r) => setTimeout(r, 20));
    assert.ok(existsSync(at("started")), "the step never started");
    proc.kill("SIGTERM");
    const { code } = await exited;
    assert.equal(code, 143);
    assert.ok(existsSync(at("restored")), "restore did not run on SIGTERM");
    assert.ok(!existsSync(at("continued")), "the run went on to its next step after SIGTERM");
    await new Promise((r) => setTimeout(r, 1500));
    assert.ok(!existsSync(at("leaked")), "the step's own children outlived the SIGTERM");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

await test("a step resolves to its stdout and rejects on a non-zero exit", async () => {
  assert.equal(await run("printf 'a\\nb'"), "a\nb");
  await assert.rejects(run("echo boom >&2; exit 3"), /exit 3.*\n.*boom/s);
  await assert.rejects(run("echo only-stdout; exit 3"), /exit 3.*\n.*only-stdout/s);
  await assert.rejects(run("(echo merged >&2) 2>&1; exit 4"), /exit 4.*\n.*merged/s);
  await assert.rejects(run("exit 5"), /Command failed \(exit 5\): exit 5$/);
});

await test("a candidate row names the commit, the date and the registries, and never a host", () => {
  const sha = "0123456789abcdef0123456789abcdef01234567";
  assert.equal(
    candidateLogRow({ candidate: "1.3.0-rc.1", commit: sha, dirty: false, date: new Date("2026-11-20T09:05:59Z"), registries: ["npm", "java"] }),
    "| 1.3.0-rc.1 | `0123456789ab` | 2026-11-20 09:05 | npm, java |\n");
  assert.match(candidateLogRow({ candidate: "1.3.0-rc.2", commit: sha, dirty: true, date: new Date(0), registries: ["npm"] }), /`0123456789ab\+dirty`/);
  assert.throws(() => candidateLogRow({ candidate: "1.3.0", commit: sha, dirty: false, date: new Date(0), registries: ["npm"] }), /not a candidate/);
  assert.throws(() => candidateLogRow({ candidate: "1.3.0-rc.1", commit: "abc", dirty: false, date: new Date(0), registries: ["npm"] }), /full commit sha/);
  assert.throws(() => candidateLogRow({ candidate: "1.3.0-rc.1", commit: sha, dirty: false, date: new Date(0), registries: [] }), /at least one registry/);
});

await test("the candidate log is created with its header once and then only appended to", () => {
  const dir = mkdtempSync(join(tmpdir(), "mo-candidate-log-"));
  try {
    const path = join(dir, "nested", "candidates.md");
    appendCandidateLog(path, "| a |\n");
    appendCandidateLog(path, "| b |\n");
    assert.equal(readFileSync(path, "utf8"), `${CANDIDATE_LOG_HEADER}| a |\n| b |\n`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

await test("a registry cut short mid-publish is named in the row, and later ones as stopped before", () => {
  // npm began and never finished (package k of 14 failed): the number is burned there.
  assert.deepEqual(candidateRegistries({ published: [], started: ["npm"], only: ["npm", "python", "csharp", "java"] }),
    ["npm (cut short)", "stopped before python, csharp, java"]);
  // npm done, python cut short.
  assert.deepEqual(candidateRegistries({ published: ["npm"], started: ["npm", "python"], only: ["npm", "python", "java"] }),
    ["npm", "python (cut short)", "stopped before java"]);
  // A clean full run has no qualifier.
  assert.deepEqual(candidateRegistries({ published: ["npm", "java"], started: ["npm", "java"], only: ["npm", "java"] }), ["npm", "java"]);
  // A cut-short npm still yields a row a Rust consumer can pin.
  const sha = "0123456789abcdef0123456789abcdef01234567";
  const registries = candidateRegistries({ published: [], started: ["npm"], only: ["npm"] });
  assert.match(candidateLogRow({ candidate: "1.3.0-rc.1", commit: sha, dirty: false, date: new Date(0), registries }), /npm \(cut short\) \|\n$/);
});

// P6  a candidate's npm packages carry the notes it is tested against: the unreleased sections,
//     then a link to the released history (rc.4's tarballs carried no CHANGELOG, and an estate
//     reported items "undocumented" against a stale copy).
await test("a candidate's CHANGELOG is the unreleased sections plus a link to the released history", () => {
  const log = "# Changelog\n\n## [Unreleased]\n\n## [1.3.0] — unreleased\n\n### Upgrading from 1.2.0\n\n- x\n\n## [1.2.3] — 2026-11-15\n\n- old\n";
  const out = candidateChangelog(log, "1.2.3");
  assert.ok(out.startsWith("# Changelog\n\n## [Unreleased]\n\n## [1.3.0] — unreleased\n\n### Upgrading from 1.2.0\n\n- x\n\n"));
  assert.ok(!out.includes("- old"));
  assert.match(out, /## Earlier releases\n\nThe notes for 1\.2\.3 and every release before it: https:\/\/github\.com\/metaobjectsdev\/metaobjects\/blob\/v1\.2\.3\/CHANGELOG\.md\n$/);
  // Unknown or unrecorded released version: the whole file, never a truncated one.
  assert.equal(candidateChangelog(log, null), log);
  assert.equal(candidateChangelog(log, "1.2.9"), log);
  // A dot in the version is a dot, not any character.
  assert.equal(candidateChangelog("## [1x2y3]\n", "1.2.3"), "## [1x2y3]\n");
});

await test("fragments with no prepared section assemble in memory into the candidate's CHANGELOG", () => {
  const dir = mkdtempSync(join(tmpdir(), "mo-candidate-fragments-"));
  try {
    const logPath = join(dir, "CHANGELOG.md");
    const fragDir = join(dir, "changelog.d");
    mkdirSync(fragDir);
    const log = "# Changelog\n\n## [Unreleased]\n\n## [1.3.4] — 2026-12-13\n\n- old\n";
    writeFileSync(logPath, log);
    writeFileSync(join(fragDir, "a-fix.md"), "- **Fix one.** Detail.\n");
    writeFileSync(join(fragDir, "b-feature.md"), "- **Feature two.** More detail.\n");
    const fragments = readFragments(fragDir);
    assert.equal(unfoldedFragmentsProblem(log, "1.3.5", fragments), null);
    const out = candidateChangelog(assembleChangelog(log, fragments), "1.3.4");
    assert.ok(out.includes("## [Unreleased]\n\n- **Fix one.** Detail.\n\n- **Feature two.** More detail.\n\n## Earlier releases\n"));
    assert.ok(!out.includes("- old"));
    assert.match(out, /https:\/\/github\.com\/metaobjectsdev\/metaobjects\/blob\/v1\.3\.4\/CHANGELOG\.md\n$/);
    // In memory only: CHANGELOG.md and the fragment files stay untouched on disk.
    assert.equal(readFileSync(logPath, "utf8"), log);
    assert.ok(existsSync(join(fragDir, "a-fix.md")));
    assert.ok(existsSync(join(fragDir, "b-feature.md")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

await test("the fragment gate message claims folded only when a prepared section has no unfolded fragments", () => {
  const prepared = "# Changelog\n\n## [Unreleased]\n\n## [1.3.5] — unreleased\n\n- prepared\n";
  const unprepared = "# Changelog\n\n## [Unreleased]\n\n## [1.3.4] — 2026-12-13\n\n- old\n";
  const two = [{ name: "a.md", text: "- a\n" }, { name: "b.md", text: "- b\n" }];
  assert.equal(candidateFragmentMessage(prepared, "1.3.5", []), "changelog fragments folded into the prepared section");
  assert.equal(candidateFragmentMessage(unprepared, "1.3.5", two), "changelog: 2 fragment(s) carried under [Unreleased]");
  assert.equal(candidateFragmentMessage(unprepared, "1.3.5", []), "changelog: 0 fragment(s) carried under [Unreleased]");
  assert.ok(unfoldedFragmentsProblem(prepared, "1.3.5", two)?.includes("a.md"));
});

if (fails) { console.error(`${fails} failure(s)`); process.exit(1); }
console.log("all prerelease-version tests passed");

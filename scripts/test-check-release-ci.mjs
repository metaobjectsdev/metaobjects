#!/usr/bin/env node
// Tests for scripts/check-release-ci.mjs — which commits a publish workflow may publish.
//
//   node scripts/test-check-release-ci.mjs

import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { findGreen, notVersionOnly } from "./check-release-ci.mjs";

let fails = 0;
const check = (cond, label) => (cond ? console.log(`ok:   ${label}`) : (console.error(`FAIL: ${label}`), fails++));

const run = (status, conclusion) => [{ databaseId: 7, status, conclusion, url: "https://example.test/7" }];
const green = run("completed", "success");
/** `chain` lists commits newest first: [sha, runs, why it is not a version commit]. */
const find = (chain) => findGreen(chain[0][0], "python-v1.4.0", {
  runs: (sha) => chain.find((c) => c[0] === sha)[1],
  versionOnly: (sha) => chain.find((c) => c[0] === sha)[2] ?? null,
  parent: (sha) => chain[chain.findIndex((c) => c[0] === sha) + 1]?.[0] ?? null,
});

check(find([["a", green]]).green === "a", "a green run on the commit itself passes");
check(find([["a", []], ["b", []], ["c", green]]).green === "c", "two version commits after the green one pass");
check(find([["a", run("in_progress", "")], ["b", green]]).green === "b", "a version commit whose own run is not finished passes");
check(find([["a", run("completed", "cancelled")], ["b", green]]).green === "b", "a version commit whose own run was cancelled passes");
check(find([["a", run("completed", "failure")], ["b", green]]).refusal?.includes("finished with failure"), "a failed run on the commit is refused although its parent is green");
check(find([["a", []], ["b", run("completed", "failure")]]).refusal?.includes("finished with failure"), "a failed parent is refused");
check(find([["a", [], "x.ts changed more"], ["b", green]]).refusal?.includes("x.ts changed more"), "a commit that changes code is refused although its parent is green");
check(find([["a", { error: "HTTP 500" }], ["b", green]]).refusal?.includes("HTTP 500"), "an unreadable answer is refused");
check(find([["a", []]]).refusal?.includes("not in this checkout"), "a missing parent is refused");
check(find([..."abcde"].map((s) => [s, s === "e" ? green : []])).refusal !== undefined, "a green commit too far back is refused");

const bumps = new Set(["1.3.4→1.3.5", "8.3.4→8.3.5", "1.3.5→1.3.5"]);
const change = (path, before, after, extra) => ({ path, status: "M", sameMode: true, before, after, ...extra });
const only = (...changes) => notVersionOnly(changes, bumps) === null;
check(only(change("pom.xml", "<version>8.3.4</version>", "<version>8.3.5</version>"), change("Cargo.toml", 'v = "=1.3.4"', 'v = "=1.3.5"')), "moved release versions pass");
check(only(change("CHANGELOG.md", "", ""), change("changelog.d/x.md", "", "", { status: "D" })), "release notes pass");
check(!only(change("package.json", '"yaml": "2.0.0"', '"yaml": "2.0.1"')), "a dependency bump is refused");
check(!only(change("pom.xml", "8.3.4", "8.3.6")), "a version the release does not set is refused");
check(!only(change("pom.xml", "8.3.5", "8.3.4")), "a version moved backwards is refused");
check(!only(change("a.py", "x = 1", "x = 2")), "a code change is refused");
check(!only(change("a.py", "v 1.3.4\n", "v 1.3.5\nimport os\n")), "an added line beside a moved version is refused");
check(!only(change("lock", "11.3.4", "11.3.5")), "a longer version that contains a released one is refused");
check(!only(change("new.py", "", "", { status: "A" })), "an added file is refused");
check(!only(change("run.sh", "x", "x", { sameMode: false })), "a mode change is refused");

// A publish-what-changed release in a scratch repository: npm moves first, then Java alone, whose
// commit also rewrites a page that names both new versions.
for (const name of Object.keys(process.env)) if (name.startsWith("GIT_")) delete process.env[name];
const repo = mkdtempSync(join(process.env.DEV_SCRATCH ?? tmpdir(), "release-ci-"));
try {
  const write = (path, text) => {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), text);
  };
  const git = (...args) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.test",
    "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], { encoding: "utf8" }).trim();
  const commit = (files) => {
    for (const [path, text] of Object.entries(files)) write(path, text);
    git("add", "-A");
    git("commit", "-qm", "c");
    return git("rev-parse", "HEAD");
  };
  cpSync(dirname(fileURLToPath(import.meta.url)), join(repo, "scripts"), { recursive: true });
  git("init", "-q");
  commit({
    "server/typescript/packages/cli/package.json": '{"version":"1.3.4"}',
    "server/python/pyproject.toml": 'version = "1.3.4"',
    "server/csharp/Directory.Build.props": "<Version>1.3.4</Version>",
    "server/java/pom.xml": "<version>8.3.4</version>",
    "server/rust/Cargo.toml": 'version = "1.3.4"',
    "llms.txt": "npm 1.3.4, Maven 8.3.4",
    "scripts/export-surface/baseline/ts.json": '{"release":"1.3.4"}',
    // `main` after patches 1.3.5 and 1.3.6 shipped from a maintenance branch.
    "sheet.md": "for 1.3.4 / Maven 8.3.4",
  });
  commit({ "server/typescript/packages/cli/package.json": '{"version":"1.3.5"}' });
  const java = commit({ "server/java/pom.xml": "<version>8.3.5</version>", "llms.txt": "npm 1.3.5, Maven 8.3.5" });
  const { commitNotVersionOnly } = await import(pathToFileURL(join(repo, "scripts/check-release-ci.mjs")).href);
  check(commitNotVersionOnly(java) === null, "a later version commit may name a version an earlier one moved");
  check(commitNotVersionOnly(commit({ "llms.txt": "npm 1.3.6, Maven 8.3.5" }))?.includes("llms.txt"), "a version no commit set is refused");
  commit({ "scripts/export-surface/baseline/ts.json": '{"release":"1.3.9"}', "sheet.md": "for 1.3.9 / Maven 8.3.9" });
  check(commitNotVersionOnly(commit({ "sheet.md": "for 1.3.5 / Maven 8.3.5" }))?.includes("sheet.md"), "the last published version does not move without an npm bump");
  git("reset", "-q", "--hard", "HEAD~1");
  const npm = commit({ "server/typescript/packages/cli/package.json": '{"version":"1.4.0"}', "sheet.md": "for 1.4.0 / Maven 8.4.0" });
  check(commitNotVersionOnly(npm) === null, "the npm bump may move text that names the last published release");
} finally {
  rmSync(repo, { recursive: true, force: true });
}

if (fails > 0) {
  console.error(`\n${fails} check(s) failed`);
  process.exit(1);
}
console.log("\nall checks passed");

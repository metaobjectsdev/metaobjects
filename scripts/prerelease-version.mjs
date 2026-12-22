// The decisions scripts/prerelease.mjs makes before it publishes anything, as pure functions so
// scripts/test-prerelease-version.mjs can hold them to the cases that burned version numbers, and
// the way it runs its steps so that a signal stops the run and restores what it bumped.
//
// A version number is spent the moment it is published, so each of these answers "what number
// does this cut get?" from a source that cannot be wrong in the way the old one was.

import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** Compare two plain x.y.z versions: negative, zero or positive. */
export function cmpVer(a, b) {
  const [x, y] = [a, b].map((v) => v.split(".").map(Number));
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
}

const PLAIN = /^\d+\.\d+\.\d+$/;

/** Every `## [x.y.z]` section header in a CHANGELOG, in file order. `[Unreleased]` is not one. */
export function changelogVersions(markdown) {
  return [...markdown.matchAll(/^## \[(\d+\.\d+\.\d+)\]/gm)].map((m) => m[1]);
}

/** The highest release tag `v<major>.y.z` (no prerelease suffix), or null. Only the npm major
 *  line counts: the repository also carries `v7.*` tags from the Maven numbering of 0.x. */
export function latestReleaseTag(tags, major) {
  const versions = tags
    .map((t) => t.trim().replace(/^v/, ""))
    .filter((v) => PLAIN.test(v) && Number(v.split(".")[0]) === major);
  return versions.sort(cmpVer).pop() ?? null;
}

/**
 * What is RELEASED: the newer of public npm's `latest` for the CLI and the highest release tag.
 *
 * Not `package.json`. Release preparation bumps `package.json` to the version being prepared
 * before anything is published, so reading it as "released" made the CHANGELOG's top section look
 * already shipped, and every rc cut between the prep PR and the release was numbered one minor
 * too high (`1.2.0-rc.3` while `1.1.0` was the work in hand). Null when neither source answers.
 */
export function releasedVersion({ npmLatest, tags, major }) {
  const candidates = [npmLatest, latestReleaseTag(tags, major)].filter((v) => v && PLAIN.test(v));
  return candidates.sort(cmpVer).pop() ?? null;
}

/**
 * The version this cut is FOR: `{ base, source }`, or throws an Error whose message says why not.
 *
 * - A CHANGELOG section newer than the release is unpublished work; the lowest one is the next
 *   release, and the cut is for it. Only sections on the released major line or the next one
 *   count: the historical Maven-only [7.x] sections are not this line's work.
 * - `--base` may name that version, or any version when every section is published. It may not
 *   name an already released version, and it may not SKIP an unpublished section: that is the
 *   mis-numbering this exists to refuse, reached by hand instead of by guess.
 * - With every section published and no `--base`, the next minor is guessed.
 */
export function decideBase({ released, changelog, explicit }) {
  if (explicit != null && !PLAIN.test(explicit)) throw new Error(`--base must be a plain x.y.z, got ${explicit}`);
  if (released == null) {
    if (explicit != null) return { base: explicit, source: "--base (what is released could not be read)" };
    throw new Error(
      "cannot tell which version is released: public npm did not answer and no release tag was found. " +
        "Pass --base <x.y.z> (the CHANGELOG section being prepared).",
    );
  }
  // Only sections on the released major line or the next one (a major being prepared): the
  // CHANGELOG also carries the old Maven-only [7.x] sections, which sort above every 1.x
  // number and were proposed as the next base.
  const major = Number(released.split(".")[0]);
  const unpublished = changelog
    .filter((v) => Number(v.split(".")[0]) <= major + 1 && cmpVer(v, released) > 0)
    .sort(cmpVer);
  if (explicit != null) {
    if (cmpVer(explicit, released) <= 0)
      throw new Error(`--base ${explicit} is not newer than the released ${released}`);
    if (unpublished.length > 0 && cmpVer(explicit, unpublished[0]) > 0)
      throw new Error(
        `--base ${explicit} would skip the unpublished CHANGELOG section [${unpublished[0]}]: ` +
          `${unpublished[0]} has not been released, so a cut for a later version mis-numbers it.`,
      );
    return { base: explicit, source: "--base" };
  }
  if (unpublished.length > 0) return { base: unpublished[0], source: "CHANGELOG.md" };
  const [maj, min] = released.split(".").map(Number);
  return { base: `${maj}.${min + 1}.0`, source: `guessed from released ${released}` };
}

/**
 * Every item of a paged listing: `fetchPage(page, limit)` returns one page's array, and the walk
 * stops at the first short page. A registry that caps a page (Gitea serves 50 whatever `limit`
 * asks for) used to hide every used iteration past the first page from the counter.
 */
export async function collectPages(fetchPage, limit = 50, maxPages = 1000) {
  const all = [];
  for (let page = 1; page <= maxPages; page++) {
    const items = await fetchPage(page, limit);
    all.push(...items);
    if (items.length < limit) return all;
  }
  throw new Error(`the listing did not end within ${maxPages} pages`);
}

/**
 * The CHANGELOG a candidate's packages carry: every section above the released version's own
 * `## [<released>]` heading (the notes this candidate is tested against), then one line pointing
 * at the full history at that release's tag. The whole file when the released version is unknown
 * or has no section. Trimmed because the full file is over a megabyte, carried by every package.
 */
export function candidateChangelog(markdown, released) {
  if (!released) return markdown;
  const at = markdown.search(new RegExp(`^## \\[${released.replaceAll(".", "\\.")}\\]`, "m"));
  if (at === -1) return markdown;
  return `${markdown.slice(0, at)}## Earlier releases\n\n` +
    `The notes for ${released} and every release before it: ` +
    `https://github.com/metaobjectsdev/metaobjects/blob/v${released}/CHANGELOG.md\n`;
}

/**
 * Gate 7's status line, once `unfoldedFragmentsProblem` has cleared. Claims fragments are folded
 * into the prepared section only when that section exists and no fragments remain; otherwise
 * states how many fragments are carried under `[Unreleased]`.
 */
export function candidateFragmentMessage(changelog, version, fragments) {
  if (fragments.length === 0 && changelogVersions(changelog).includes(version)) {
    return "changelog fragments folded into the prepared section";
  }
  return `changelog: ${fragments.length} fragment(s) carried under [Unreleased]`;
}

/** The header of the committed candidate log (tools/prerelease/candidates.md). */
export const CANDIDATE_LOG_HEADER =
  "# Staged candidates\n\n" +
  "One row per `bun run prerelease:publish` that published or was cut short. The columns, and the rule\n" +
  "to commit each row, are in docs/features/prerelease.md, section 2a.\n\n" +
  "| Candidate | Commit | Date (UTC) | Registries |\n|---|---|---|---|\n";

/**
 * One row of the candidate log. `candidate` is the canonical `<base>-rc.<N>`; `registries` the
 * ecosystems actually published (npm, python, csharp, java, rust).
 */
export function candidateLogRow({ candidate, commit, dirty, date, registries }) {
  if (!/^\d+\.\d+\.\d+-rc\.\d+$/.test(candidate)) throw new Error(`not a candidate version: ${candidate}`);
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error(`not a full commit sha: ${commit}`);
  if (!registries.length) throw new Error("a candidate row names at least one registry");
  const day = date.toISOString().slice(0, 16).replace("T", " ");
  return `| ${candidate} | \`${commit.slice(0, 12)}${dirty ? "+dirty" : ""}\` | ${day} | ${registries.join(", ")} |\n`;
}

/**
 * The registries a run names in its log row. `published` finished, `started` began a publish call,
 * `only` is the ordered selection the run was asked for. One that started and did not finish was
 * cut short, and its candidate number is burned there; one never started is reported as stopped before.
 */
export function candidateRegistries({ published, started, only }) {
  const cutShort = started.filter((p) => !published.includes(p)).map((p) => `${p} (cut short)`);
  const stopped = only.filter((p) => !started.includes(p));
  return [...published, ...cutShort, ...(stopped.length ? [`stopped before ${stopped.join(", ")}`] : [])];
}

/** Append `row` to the log at `path`, creating it with its header when it does not exist. */
export function appendCandidateLog(path, row) {
  if (!existsSync(path)) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, CANDIDATE_LOG_HEADER);
  }
  appendFileSync(path, row);
}

const active = new Set();

/**
 * Run a shell command without blocking the event loop, and resolve to its stdout. A synchronous
 * exec holds the event loop for the whole step, so a SIGTERM listener could not run until the
 * script ended: a killed run went on publishing every remaining registry. Each child leads its own
 * process group, so a signal can stop the whole command line, not only the shell running it.
 */
export function run(command, { stdio = "pipe", ...opts } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, { shell: true, detached: true, stdio, ...opts });
    active.add(child);
    let out = "";
    let err = "";
    child.stdout?.setEncoding("utf8").on("data", (d) => { out += d; });
    child.stderr?.setEncoding("utf8").on("data", (d) => { err += d; });
    child.on("error", (e) => { active.delete(child); reject(e); });
    child.on("close", (code, signal) => {
      active.delete(child);
      if (code === 0) resolve(out);
      else {
        const output = err.trim() ? err : out;
        reject(new Error(`Command failed (${signal ?? `exit ${code}`}): ${command}${output ? `\n${output}` : ""}`));
      }
    });
  });
}

/**
 * Run `restore` when the process ends by any route a supervisor or a terminal takes: a normal
 * exit, Ctrl-C, a kill or a timeout (SIGTERM) and a closed terminal (SIGHUP). SIGTERM was missing,
 * so a killed run left every `package.json`, pom and `pyproject.toml` bumped. A signal first stops
 * every command `run` still has in flight, so nothing publishes or rewrites a file after it.
 */
export function installRestoreHandlers(restore, proc = process) {
  proc.on("exit", restore);
  for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129]]) {
    proc.on(signal, () => {
      for (const child of active) {
        try { process.kill(-child.pid, "SIGKILL"); } catch {}
      }
      restore();
      proc.exit(code);
    });
  }
}

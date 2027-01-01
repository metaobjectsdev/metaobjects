#!/usr/bin/env node
/**
 * Everything that makes a release public, in one command, on the owner's one yes.
 *
 *   node scripts/publish-release.mjs 1.5.0 --owner-yes 1.5.0
 *   node scripts/publish-release.mjs 1.5.0 --owner-yes 1.5.0 --sat-out pypi,nuget
 *   node scripts/publish-release.mjs 1.5.1 --owner-yes 1.5.1 --only maven       # one registry alone
 *   node scripts/publish-release.mjs files@0.2.0,setup@0.3.1 --owner-yes files@0.2.0,setup@0.3.1
 *
 * The first form is a core release, in this order: npm, crates.io, PyPI, NuGet, Maven Central, the
 * port tags, `v<version>`, the GitHub release, the website. The last form releases independent
 * packs (ADR-0069), each on its own version.
 *
 * The yes is checked first, and again by every workflow and script this starts
 * (scripts/lib/owner-yes.mjs). Without it, nothing is sent anywhere. With it, no person has another
 * step: the workflows publish with GitHub's identity, and the two places that used to wait for a
 * click, the `pypi` environment and the Maven Central deployment, are answered here with the
 * logins this computer has.
 *
 * Before the first publish it runs every gate of `finish-release.mjs`, so the whole release must be
 * committed already: all version numbers, the site payload, the llms files and the guides.
 *
 * A run that stops can be started again with the same command. It asks each registry what is
 * already live and goes on from there.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PORTS } from "./check-release-tag.mjs";
import { centralLogin, deploymentId, deploymentStatus, publishDeployment } from "./lib/maven-central.mjs";
import { NPM_WORKFLOW } from "./lib/npm-route.mjs";
import { YES_FLAG, ownerYes, ownerYesRefusal, portVersion } from "./lib/owner-yes.mjs";
import { NUGET_PACKAGES, mavenArtifacts, mavenUrl, missing, npmUrl, nugetUrl, pypiUrl } from "./lib/registries.mjs";
import { releaseBranchRefusal } from "./lib/release-branch.mjs";
import { RUST_TAG_PREFIX, hasCargoToken } from "./lib/rust-release.mjs";
import { publishSet } from "./publish-set.mjs";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SITE = "metaobjectsdev/metaobjectsdev.github.io";
const POLL_MS = 20_000;
const POLLS = 270; // 90 minutes

/** The registries a release may leave out, and the port each one belongs to. @type {Record<string, { port: "python" | "csharp" | "java", workflow: string }>} */
const REGISTRIES = {
  pypi: { port: "python", workflow: "publish-python.yml" },
  nuget: { port: "csharp", workflow: "publish-csharp.yml" },
  maven: { port: "java", workflow: "publish-java.yml" },
};

/** @type {(m: string) => never} */
const die = (m) => { console.error(`\x1b[31m✗\x1b[0m ${m}`); process.exit(1); };
/** @type {(m: string) => void} */
const ok = (m) => console.log(`\x1b[32m✓\x1b[0m ${m}`);
/** @type {(m: string) => void} */
const step = (m) => console.log(`\n── ${m} ──`);
/** @type {(m: string) => void} */
const note = (m) => console.log(`  ${m}`);
const pause = () => new Promise((r) => setTimeout(r, POLL_MS));

/** Run a command and return its status and output. @param {string} cmd @param {string[]} args @param {string} [input] */
function tryRun(cmd, args, input) {
  const r = spawnSync(cmd, args, { cwd: REPO, encoding: "utf8", input, maxBuffer: 256 * 1024 * 1024 });
  return { code: r.status ?? 1, out: (r.stdout ?? "").trim(), err: (r.stderr ?? "").trim() || (r.error?.message ?? "") };
}
/** Run a command that has to work, and return its output. @param {string} cmd @param {string[]} args @param {string} [input] */
function run(cmd, args, input) {
  const r = tryRun(cmd, args, input);
  if (r.code !== 0) throw new Error(`\`${[cmd, ...args].join(" ")}\` failed: ${r.err || r.out}`);
  return r.out;
}
/** Run one of our own scripts with its output on the screen. @param {string} script @param {string[]} args */
function script(script, ...args) {
  const r = spawnSync(process.execPath, [join(REPO, "scripts", script), ...args], { cwd: REPO, stdio: "inherit" });
  if (r.status !== 0) throw new Error(`scripts/${script} stopped; its message is above`);
}
const git = (/** @type {string[]} */ ...args) => run("git", args);

// ── what was asked, and the yes ──────────────────────────────────────────────
const argv = process.argv.slice(2);
const TARGET = argv[0] ?? "";
const CORE = /^\d+\.\d+\.\d+$/.test(TARGET);
const PACKS = TARGET.split(",").map((t) => /^([a-z][a-z0-9-]*)@(\d+\.\d+\.\d+)$/.exec(t));
const USAGE = `usage: node scripts/publish-release.mjs <version> ${YES_FLAG} <version> [--sat-out pypi,nuget,maven | --only pypi|nuget|maven]\n` +
  `       node scripts/publish-release.mjs <pack>@<version>[,…] ${YES_FLAG} <the same list>`;

/** @param {string} flag @returns {string[]} */
function registriesAfter(flag) {
  const at = argv.indexOf(flag);
  if (at === -1) return [];
  const names = (argv[at + 1] ?? "").split(",");
  if (names.some((n) => !Object.hasOwn(REGISTRIES, n))) die(`${flag} takes ${Object.keys(REGISTRIES).join(", ")}, separated by commas`);
  return names;
}
if (!CORE && PACKS.includes(null)) die(USAGE);
const refusal = ownerYesRefusal(ownerYes(argv), TARGET);
if (refusal !== null) die(refusal);
// An option this does not know is a mistake about what goes public, so it stops the release.
for (let i = 1; i < argv.length; i++) {
  const a = argv[i] ?? "";
  if ([YES_FLAG, "--sat-out", "--only"].includes(a)) i++;
  else die(`unknown option ${a}\n${USAGE}`);
}
const SAT_OUT = registriesAfter("--sat-out");
const ONLY = registriesAfter("--only");
if (!CORE && SAT_OUT.length + ONLY.length > 0) die("--sat-out and --only go with a core version");
if (SAT_OUT.length > 0 && ONLY.length > 0) die("--sat-out and --only say the same thing two ways: pass one");

const BRANCH = git("rev-parse", "--abbrev-ref", "HEAD");
const HEAD = git("rev-parse", "HEAD");

// ── GitHub: start a workflow, follow it to its end ───────────────────────────
/** @typedef {{ databaseId: number, status: string, conclusion: string, headSha: string, url: string }} Run */

/** @param {string} workflow @param {string[]} extra @returns {Run[]} */
const runsOf = (workflow, ...extra) => JSON.parse(run("gh", ["run", "list", "--workflow", workflow, "--limit", "20",
  "--json", "databaseId,status,conclusion,headSha,url", ...extra]));

/** Start `workflow` and return the run's id. @param {string} workflow @param {string} ref @param {Record<string, string>} inputs @param {string[]} repo */
async function start(workflow, ref, inputs, repo = []) {
  // A workflow starts on a branch, not on a commit, so ask what the branch names right now.
  if (repo.length === 0 && git("ls-remote", "origin", `refs/heads/${ref}`).split("\t")[0] !== HEAD) {
    throw new Error(`origin/${ref} is no longer ${HEAD}. Merge nothing to it during a release.`);
  }
  const dispatched = () => runsOf(workflow, "--event", "workflow_dispatch", ...repo);
  const newest = Math.max(0, ...dispatched().map((r) => r.databaseId));
  run("gh", ["workflow", "run", workflow, "--ref", ref, ...Object.entries(inputs).flatMap(([k, v]) => ["-f", `${k}=${v}`]), ...repo]);
  for (let i = 0; i < 15; i++) {
    const found = dispatched().filter((r) => r.databaseId > newest).at(-1);
    if (found !== undefined) return found.databaseId;
    await pause();
  }
  throw new Error(`${workflow} was started, but GitHub shows no new run of it. Look at its runs before you start this command again.`);
}

/** @param {number} id @param {string} workflow @param {{ repo?: string[], ref?: string, sha?: string, approve?: string }} [options] */
async function follow(id, workflow, { repo = [], ref = BRANCH, sha, approve } = {}) {
  let unreadable = 0;
  for (let i = 0; i < POLLS; i++) {
    const r = tryRun("gh", ["run", "view", String(id), "--json", "databaseId,status,conclusion,headSha,url", ...repo]);
    if (r.code !== 0) {
      if (++unreadable >= 5) throw new Error(`cannot read ${workflow} run ${id}: ${r.err}`);
      await pause();
      continue;
    }
    unreadable = 0;
    const seen = /** @type {Run} */ (JSON.parse(r.out));
    if (i === 0) note(`${workflow}: ${seen.url}`);
    if (sha !== undefined && seen.headSha !== sha) {
      tryRun("gh", ["run", "cancel", String(id), ...repo]);
      throw new Error(`${workflow} started on commit ${seen.headSha}, not on ${sha}, and was cancelled: ${ref} moved. Merge nothing to it during a release.`);
    }
    if (seen.status === "completed") {
      if (seen.conclusion === "success") return;
      throw new Error(`${workflow} finished with ${seen.conclusion}: ${seen.url}\n  Its log says why. Correct that, then run the same command again.`);
    }
    if (approve !== undefined && seen.status === "waiting") approveDeployment(id, approve);
    await pause();
  }
  throw new Error(`${workflow} run ${id} did not finish in time. Run the same command again to keep waiting.`);
}

/** Let a run that waits for the owner's approval of `environment` go on. The approval is the yes. @param {number} id @param {string} environment */
function approveDeployment(id, environment) {
  const path = `repos/{owner}/{repo}/actions/runs/${id}/pending_deployments`;
  /** @type {{ environment: { id: number, name: string }, current_user_can_approve: boolean }[]} */
  const waiting = JSON.parse(run("gh", ["api", path]));
  const ours = waiting.filter((w) => w.environment.name === environment);
  if (ours.length === 0) return;
  if (ours.some((w) => !w.current_user_can_approve)) {
    throw new Error(`the GitHub login on this computer may not approve the \`${environment}\` environment (see \`gh auth status\`)`);
  }
  run("gh", ["api", "--method", "POST", path, "--input", "-"], JSON.stringify({
    environment_ids: ours.map((w) => w.environment.id), state: "approved", comment: `The owner's yes names ${TARGET}.`,
  }));
  ok(`approved the \`${environment}\` environment for ${TARGET}`);
}

/** Wait until every address answers. @param {string} what @param {readonly string[]} urls */
async function waitLive(what, urls) {
  let absent = [...urls];
  for (let i = 0; i < POLLS; i++) {
    try { absent = await missing(absent); } catch (e) { note(`${what}: ${e instanceof Error ? e.message : String(e)}; asking again`); }
    if (absent.length === 0) return ok(`${what} is live`);
    if (i === 0) note(`waiting for ${what} to appear`);
    await pause();
  }
  throw new Error(`${what} is published, but these addresses still do not answer:\n  ${absent.join("\n  ")}\n  Run the same command again to keep waiting.`);
}

// ── tags ─────────────────────────────────────────────────────────────────────
/** The commit `tag` names on origin, or "". @param {string} tag */
function remoteTag(tag) {
  const lines = git("ls-remote", "origin", `refs/tags/${tag}`, `refs/tags/${tag}^{}`).split("\n").filter(Boolean);
  return (lines.find((l) => l.endsWith("^{}")) ?? lines[0] ?? "").split("\t")[0] ?? "";
}
/** Mark what was published. Nothing publishes on a tag; the next release compares with it. @param {string} tag @param {string} message */
function markTag(tag, message) {
  if (remoteTag(tag) !== "") return ok(`${tag} is already on origin`);
  const created = git("tag", "-l", tag) === "";
  if (created) git("tag", "-a", tag, "-m", message, HEAD);
  else if (git("rev-parse", `${tag}^{commit}`) !== HEAD) throw new Error(`${tag} exists here, not on origin, and names another commit than ${HEAD}`);
  try {
    git("push", "origin", `refs/tags/${tag}`);
  } catch (e) {
    if (created) git("tag", "-d", tag);
    throw e;
  }
  ok(`pushed ${tag}`);
}

/** The checks a run without finish-release's gates still needs. @returns {string | null} */
function treeRefusal() {
  if (git("status", "--porcelain") !== "") return "the working tree is dirty: commit first, because the workflows publish commits";
  git("fetch", "origin", "--quiet");
  return tryRun("git", ["rev-parse", "--verify", "--quiet", `origin/${BRANCH}`]).out === HEAD ? null : `HEAD is not origin/${BRANCH}: push or pull first`;
}

// ── one registry ─────────────────────────────────────────────────────────────
/** @param {string} registry @returns {string[]} */
function addresses(registry) {
  const version = portVersion(REGISTRIES[registry]?.port ?? "", TARGET);
  if (registry === "pypi") return [pypiUrl(version)];
  if (registry === "nuget") return NUGET_PACKAGES.map((id) => nugetUrl(id, version));
  return mavenArtifacts(REPO).map((a) => mavenUrl(a, version));
}

/** @param {string} registry */
async function publish(registry) {
  const { port, workflow } = REGISTRIES[registry] ?? die(`unknown registry ${registry}`);
  const version = portVersion(port, TARGET);
  step(`${registry} ${version}`);
  if ((await missing(addresses(registry))).length === 0) ok(`${registry} ${version} is already live`);
  else {
    // A run of this commit that works or still works is the one to follow: a second one would
    // upload the same version again.
    let id = runsOf(workflow, "--commit", HEAD).find((r) => r.status !== "completed" || r.conclusion === "success")?.databaseId;
    if (id !== undefined) note(`following the run this commit already has`);
    const login = registry === "maven" ? centralLogin() : "";
    const uploaded = async (/** @type {number} */ run_) => {
      await follow(run_, workflow, { sha: HEAD, ...(registry === "pypi" ? { approve: "pypi" } : {}) });
      return registry === "maven" ? deploymentId(run("gh", ["run", "view", String(run_), "--log"])) : "";
    };
    let deployment = id === undefined ? "" : await uploaded(id);
    // A deployment that somebody dropped at Central is gone for good; upload it again.
    if (id !== undefined && registry === "maven" && await deploymentStatus(deployment, login) === null) id = undefined;
    if (id === undefined) deployment = await uploaded(await start(workflow, BRANCH, { owner_yes: TARGET }));
    if (registry === "maven") await publishDeployment({ id: deployment, version, artifacts: mavenArtifacts(REPO), login, log: note });
    await waitLive(`${registry} ${version}`, addresses(registry));
  }
  markTag(`${PORTS[port].prefix}-v${version}`, `${registry} ${version}`);
}

/** Rehearse, then publish, then wait. @param {string} workflow @param {string} what @param {readonly { name: string, version: string }[]} packages */
async function publishNpm(workflow, what, packages) {
  const urls = packages.map((p) => npmUrl(p.name, p.version));
  // A run that an interrupted start of this command left behind: let it end first.
  for (const r of runsOf(workflow, "--commit", HEAD).filter((r) => r.status !== "completed")) await follow(r.databaseId, workflow);
  if ((await missing(urls)).length === 0) return ok(`npm: ${what} is already live`);
  await follow(await start(workflow, BRANCH, { dry_run: "true" }), workflow, { sha: HEAD });
  ok("the rehearsal passed");
  await follow(await start(workflow, BRANCH, { dry_run: "false", owner_yes: TARGET }), workflow, { sha: HEAD });
  await waitLive(`npm: ${what}`, urls);
}

// ── a core release ───────────────────────────────────────────────────────────
/** The CHANGELOG section of `version`, without its heading. @param {string} version @returns {string} */
function releaseNotes(version) {
  const text = readFileSync(join(REPO, "CHANGELOG.md"), "utf8");
  const from = text.search(new RegExp(`^## \\[${version.replaceAll(".", "\\.")}\\]`, "m"));
  if (from === -1) throw new Error(`CHANGELOG.md has no section for ${version}`);
  const body = text.slice(text.indexOf("\n", from) + 1);
  const end = body.search(/^## \[/m);
  return (end === -1 ? body : body.slice(0, end)).trim();
}

async function coreRelease() {
  const tag = `v${TARGET}`;
  const satOut = SAT_OUT.length > 0 ? ["--sat-out", SAT_OUT.join(",")] : [];
  const registries = Object.keys(REGISTRIES).filter((r) => !SAT_OUT.includes(r));

  step("is the whole release ready?");
  const tagged = remoteTag(tag);
  if (tagged === "") script("finish-release.mjs", TARGET, "--check", ...satOut);
  else if (tagged !== HEAD) throw new Error(`${tag} is on origin and names ${tagged}, not HEAD: ${TARGET} is already released from another commit`);
  const notes = releaseNotes(TARGET);
  const crates = /^version\s*=\s*"([^"]+)"/m.exec(readFileSync(join(REPO, "server/rust/Cargo.toml"), "utf8"))?.[1] === TARGET;
  // Each login the later steps use, asked for now: a missing one must not stop a release half way.
  if (crates && !hasCargoToken()) {
    throw new Error("crates.io has no token here: pass it as CARGO_REGISTRY_TOKEN (docs/RELEASING.md, \"The owner's yes\")");
  }
  if (registries.includes("maven")) centralLogin();
  ok("the notes and the logins are there");

  step(`npm ${TARGET}${crates ? `, then crates.io ${TARGET}` : ""}`);
  await publishNpm(NPM_WORKFLOW, TARGET, publishSet().set.map((p) => ({ name: p.pkg.name, version: TARGET })));
  script("release.mjs", TARGET, "--finalize", `--crates=${crates ? "publish" : "skip"}`, YES_FLAG, TARGET);
  if (crates) markTag(`${RUST_TAG_PREFIX}${TARGET}`, `crates.io ${TARGET}`);

  for (const registry of registries) await publish(registry);

  step(`${tag}, the GitHub release and the website`);
  if (remoteTag(tag) === "") script("finish-release.mjs", TARGET, YES_FLAG, TARGET, ...satOut);
  if (tryRun("gh", ["release", "view", tag, "--json", "tagName"]).code === 0) ok(`the GitHub release ${tag} is already there`);
  else {
    const maven = registries.includes("maven") ? ` (Maven ${portVersion("java", TARGET)})` : "";
    run("gh", ["release", "create", tag, "--verify-tag", "--title", `MetaObjects ${TARGET}${maven}`, "--notes-file", "-"], notes);
    ok(`created the GitHub release ${tag}`);
  }
  // The website reads the newest `v` tag when it deploys, and a tag here does not start that.
  const site = /** @type {{ sha: string }} */ (JSON.parse(run("gh", ["api", `repos/${SITE}/commits/main`]))).sha;
  await follow(await start("deploy.yml", "main", {}, ["-R", SITE]), "deploy.yml", { repo: ["-R", SITE], ref: `${SITE} main`, sha: site });
  ok("the website is deployed");

  script("release-verify.mjs", TARGET, `--registries=${["npm", ...registries].join(",")}`);
  ok(`${TARGET} is released everywhere. Nobody has a step left to do by hand.`);
}

/** One registry publishes by itself: no npm version, so no `v` tag, GitHub release or website. */
async function singleRegistry() {
  step("is it ready?");
  const why = releaseBranchRefusal(BRANCH, TARGET) ?? treeRefusal();
  if (why !== null) throw new Error(why);
  for (const registry of ONLY) {
    const { port } = REGISTRIES[registry] ?? die(USAGE);
    const spec = PORTS[port];
    const committed = spec.read(readFileSync(join(REPO, spec.file), "utf8"));
    if (committed !== portVersion(port, TARGET)) throw new Error(`${spec.file} says ${committed}, not ${portVersion(port, TARGET)}`);
  }
  ok("the committed versions agree");
  for (const registry of ONLY) await publish(registry);
}

async function packRelease() {
  step("is it ready?");
  const why = BRANCH === "main" ? treeRefusal() : `packs are released from main (you are on ${BRANCH})`;
  if (why !== null) throw new Error(why);
  const packs = PACKS.map((m) => ({ pack: m?.[1] ?? "", version: m?.[2] ?? "" }));
  const packages = packs.map(({ pack, version }) => ({
    name: /** @type {{ name: string }} */ (JSON.parse(readFileSync(join(REPO, "packs", pack, "typescript/package.json"), "utf8"))).name, version,
  }));
  // A list that is not exactly what the workflow would release stops here. A tagged pack is done.
  const open = packs.filter(({ pack, version }) => remoteTag(`pack-${pack}-v${version}`) === "");
  if (open.length === 0) return ok(`${TARGET} is already released`);
  script("pack-release.mjs", "yes", open.map(({ pack, version }) => `${pack}@${version}`).join(","));
  step(`npm: ${TARGET}`);
  await publishNpm("publish-packs.yml", TARGET, packages);
  for (const { pack, version } of packs) markTag(`pack-${pack}-v${version}`, `pack ${pack} ${version}`);
}

try {
  await (CORE ? (ONLY.length > 0 ? singleRegistry() : coreRelease()) : packRelease());
} catch (e) {
  die(e instanceof Error ? e.message : String(e));
}

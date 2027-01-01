// The outside world of a release, made up: GitHub, npm, cargo and every registry's answers, served
// by one local server. `scripts/publish-release.mjs` and everything it starts run unchanged against
// it, and every request that would change something real is written down in `changes`.
//
// Nothing here can reach a real registry: the scripts' `fetch` is pointed at this server by a file
// node loads first, an address it does not know is an error, and `gh`, `npm` and `cargo` are
// stand-ins put first on PATH.
import { spawn } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { TIER_ORDER } from "../publish-set.mjs";
import { fullRun } from "./fake-gh.js";
import { NUGET_PACKAGES } from "./registries.mjs";
import { type Spec, makeRepo } from "./release-fixture.js";

export const DEPLOYMENT = "0a1b2c3d-0000-4000-8000-000000000001";
/** The made-up Maven Central login. The password needs unescaping, as a real one can. */
export const LOGIN = { user: "fixture-user", password: "fixture&secret" };
export const CRATES = ["fixture-core", "fixture-cli"];
const MODULES = ["metadata", "om"];
const WORKFLOWS = ["publish-npm.yml", "publish-packs.yml", "publish-python.yml", "publish-csharp.yml", "publish-java.yml", "deploy.yml"];

export type World = {
  /** Every request or command that would have changed something outside this computer. */
  changes: string[];
  /** What is live, as `registry`. */
  live: Set<string>;
  deployment: { state: string; errors?: unknown; purls: string[] };
  /** Workflows whose next run fails. */
  failing: Set<string>;
  /** What the runs show as their commit, when not the one they started on. */
  sha?: string;
  work: string;
  tags: () => string[];
  /** Make `origin` refuse a push of this tag, until the returned function is called. */
  refuseTag: (tag: string) => () => void;
  run: (script: string, ...args: string[]) => Promise<{ code: number; out: string }>;
  stop: () => void;
};

type Run = { databaseId: number; workflow: string; event: string; status: string; conclusion: string; headSha: string; url: string; inputs: Record<string, string> };

/** Runs from before this release: a few started by hand, then enough tag pushes to fill a page. */
const pastRuns = (): Run[] => WORKFLOWS.flatMap((workflow, w) => Array.from({ length: 24 }, (_, i): Run => {
  const id = 1 + w * 24 + i;
  const event = i < 3 ? "workflow_dispatch" : "push";
  return { databaseId: id, workflow, event, status: "completed", conclusion: "success", headSha: "old", url: `https://example.test/${id}`, inputs: {} };
}));

/** The files of a repository at the fixture's release version that the whole path reads. */
function releaseSpec(version: string, maven: string): Spec {
  const pkg = (name: string) => `${JSON.stringify({ name: `@metaobjectsdev/${name}`, version }, null, 2)}\n`;
  const pack = (name: string, v: string) => ({
    [`packs/${name}/pack.json`]: `${JSON.stringify({ name, version: v, ports: { typescript: { publish: true } } })}\n`,
    [`packs/${name}/typescript/package.json`]: `${JSON.stringify({ name: `@metaobjectsdev/pack-${name}`, version: v, files: [] })}\n`,
  });
  return {
    files: {
      ...Object.fromEntries(TIER_ORDER.filter((n) => n !== "cli").map((n) => [`server/typescript/packages/${n}/package.json`, pkg(n)])),
      "server/java/pom.xml": `<project>\n  <modelVersion>4.0.0</modelVersion>\n  <version>${maven}</version>\n  <modules>\n` +
        `${MODULES.map((m) => `    <module>${m}</module>\n`).join("")}  </modules>\n</project>\n`,
      "CHANGELOG.md": `# Changelog\n\n## [Unreleased]\n\n## [${version}] — 2026-01-02\n\n*The fixture release.*\n\n- One change.\n\n## [0.24.5] — 2026-01-01\n\n- An older change.\n`,
      ...pack("files", "0.2.0"), ...pack("setup", "0.3.1"),
    },
  };
}

export async function makeWorld(version: string, maven: string, spec: Spec = {}): Promise<World> {
  const base = releaseSpec(version, maven);
  const repo = makeRepo({ ...base, ...spec, files: { ...base.files, ...spec.files } });
  const head = () => repo.git(repo.work, "rev-parse", "HEAD");
  const runs = pastRuns();
  let nextId = 1000;
  const purls = ["metaobjects", ...MODULES.map((m) => `metaobjects-${m}`)].map((a) => `pkg:maven/com.metaobjects/${a}@${maven}`);
  const world: World = {
    changes: [], live: new Set(), failing: new Set(), work: repo.work,
    deployment: { state: "VALIDATED", purls },
    tags: () => repo.git(repo.origin, "tag", "-l").split("\n").filter(Boolean),
    run: async () => ({ code: 1, out: "" }), stop: () => {},
    refuseTag: (tag) => {
      const hooks = join(repo.origin, "hooks");
      const hook = join(hooks, "pre-receive");
      mkdirSync(hooks, { recursive: true });
      writeFileSync(hook, `#!/bin/sh\n! grep -q ' refs/tags/${tag}$'\n`, { mode: 0o755 });
      repo.git(repo.origin, "config", "core.hooksPath", hooks);
      return () => rmSync(hook);
    },
  };

  /** What a finished run put into the world. */
  const finish = (run: Run) => {
    if (world.failing.delete(run.workflow)) return Object.assign(run, { status: "completed", conclusion: "failure" });
    Object.assign(run, { status: "completed", conclusion: "success" });
    if (run.inputs.dry_run === "true") return run;
    const puts = { "publish-npm.yml": "npm", "publish-packs.yml": "packs", "publish-python.yml": "pypi", "publish-csharp.yml": "nuget" }[run.workflow];
    if (puts !== undefined) world.live.add(puts);
    return run;
  };

  /** @returns the text `gh` prints, or an error */
  const gh = (args: string[], input: string): string => {
    const after = (flag: string) => { const i = args.indexOf(flag); return i === -1 ? undefined : args[i + 1]; };
    const command = args.slice(0, 2).join(" ");
    const shown = (r: Run) => ({ ...r, headSha: r.workflow === "deploy.yml" ? r.headSha : world.sha ?? r.headSha });
    if (command === "run list") {
      const workflow = after("--workflow");
      if (workflow === "local-ci.yml") return JSON.stringify([{ databaseId: 7, status: "completed", conclusion: "success", url: "https://example.test/7" }]);
      const listed = runs.filter((r) => r.workflow === workflow && (after("--event") ?? r.event) === r.event &&
        (after("--commit") ?? r.headSha) === r.headSha);
      return JSON.stringify(listed.map(shown).reverse().slice(0, Number(after("--limit") ?? 20)));
    }
    if (command === "run view") {
      if (args[2] === "7") return JSON.stringify({ jobs: fullRun() });
      const run = runs.find((r) => String(r.databaseId) === args[2]);
      if (run === undefined) throw new Error("no such run");
      if (args.includes("--log")) return `publish\tDeploy\t[INFO] Waiting until Deployment ${DEPLOYMENT} is validated\npublish\tDeploy\t[INFO] Deployment ${DEPLOYMENT} has been validated.`;
      if (run.status === "queued") run.status = run.workflow === "publish-python.yml" ? "waiting" : "in_progress";
      else if (run.status === "in_progress") finish(run);
      return JSON.stringify(shown(run));
    }
    if (command === "workflow run") {
      const inputs = Object.fromEntries(args.flatMap((a, i) => (args[i - 1] === "-f" ? [a.split("=") as [string, string]] : [])));
      const workflow = args[2] ?? "";
      world.changes.push(`start ${workflow} ${JSON.stringify(inputs)}`);
      const id = nextId++;
      const headSha = workflow === "deploy.yml" ? "site" : head();
      runs.push({ databaseId: id, workflow, event: "workflow_dispatch", status: "queued", conclusion: "", headSha, url: `https://example.test/${id}`, inputs });
      return "";
    }
    if (args[0] === "api") {
      const path = args.find((a) => a.startsWith("repos/")) ?? "";
      if (path.endsWith(".github.io/commits/main")) return JSON.stringify({ sha: "site" });
      const run = runs.find((r) => path.endsWith(`/actions/runs/${r.databaseId}/pending_deployments`));
      if (run === undefined) throw new Error(`unknown path ${path}`);
      if (!args.includes("POST")) {
        return JSON.stringify(run.status === "waiting" ? [{ environment: { id: 5, name: "pypi" }, current_user_can_approve: true }] : []);
      }
      world.changes.push(`approve ${input}`);
      run.status = "in_progress";
      return "[]";
    }
    if (command === "release view") {
      if (world.live.has("github")) return JSON.stringify({ tagName: `v${version}` });
      throw new Error("release not found");
    }
    if (command === "release create") {
      world.changes.push(`release ${args.slice(2).join(" ")}\n${input}`);
      world.live.add("github");
      return "";
    }
    if (command === "run cancel") { world.changes.push(`cancel ${args[2]}`); return ""; }
    throw new Error(`the stand-in for gh does not know: ${args.join(" ")}`);
  };

  const cargo = (args: string[]): string => {
    if (args[0] === "metadata") {
      const packages = CRATES.map((name, i) => ({ id: name, name, version, dependencies: i === 0 ? [] : [{ name: CRATES[0] }] }));
      return JSON.stringify({ workspace_members: CRATES, packages });
    }
    if (args[0] !== "publish") throw new Error(`unknown cargo ${args.join(" ")}`);
    world.changes.push(`cargo ${args.join(" ")}`);
    world.live.add(`crate ${args[2]}`);
    return "";
  };

  /** One registry request, answered as [status, body]. */
  const registry = (method: string, address: string, authorization: string): [number, unknown] => {
    const has = (what: string): [number, unknown] => [world.live.has(what) ? 200 : 404, {}];
    if (address.startsWith("registry.npmjs.org/@metaobjectsdev%2fpack-")) return has("packs");
    if (/^registry\.npmjs\.org\/@metaobjectsdev%2f[a-z-]+\/[\d.]+$/.test(address)) return has("npm");
    if (address.startsWith("registry.npmjs.org/")) return [200, { versions: world.live.has("npm") ? { [version]: {} } : {} }];
    if (address.startsWith("crates.io/")) return [200, { versions: world.live.has(`crate ${address.split("/").at(-1)}`) ? [{ num: version }] : [] }];
    if (address === `pypi.org/pypi/metaobjects/${version}/json`) return has("pypi");
    if (NUGET_PACKAGES.some((id) => address === `api.nuget.org/v3-flatcontainer/${id}/${version}/${id}.${version}.nupkg`)) return has("nuget");
    if (address.startsWith("repo1.maven.org/maven2/com/metaobjects/")) return has("maven");
    if (address.startsWith("central.sonatype.com/api/v1/publisher/")) {
      if (authorization !== `Bearer ${Buffer.from(`${LOGIN.user}:${LOGIN.password}`).toString("base64")}`) return [401, {}];
      const { deployment } = world;
      if (method === "POST" && address.endsWith(`/status?id=${DEPLOYMENT}`)) {
        const answer = { deploymentId: DEPLOYMENT, deploymentState: deployment.state, purls: deployment.purls, errors: deployment.errors ?? {} };
        if (deployment.state === "PUBLISHING") { deployment.state = "PUBLISHED"; world.live.add("maven"); }
        if (deployment.state === "VALIDATING") deployment.state = "VALIDATED";
        return [200, answer];
      }
      if (method === "POST" && address.endsWith(`/deployment/${DEPLOYMENT}`)) {
        world.changes.push(`publish deployment ${DEPLOYMENT}`);
        deployment.state = "PUBLISHING";
        return [204, null];
      }
    }
    world.changes.push(`UNKNOWN ${method} ${address}`);
    return [500, {}];
  };

  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (d: Buffer) => { body += d.toString(); });
    req.on("end", () => {
      const path = (req.url ?? "").slice(1);
      try {
        if (path === "command") {
          const { command, args, input } = JSON.parse(body) as { command: string; args: string[]; input: string };
          res.end(JSON.stringify({ out: command === "gh" ? gh(args, input) : cargo(args) }));
          return;
        }
        const [status, answer] = registry(req.method ?? "", path, req.headers.authorization ?? "");
        res.writeHead(status, { "content-type": "application/json" });
        res.end(answer === null ? undefined : JSON.stringify(answer));
      } catch (e) {
        res.end(JSON.stringify({ error: e instanceof Error ? e.message : String(e) }));
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const here = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const home = mkdtempSync(join(process.env.DEV_SCRATCH ?? tmpdir(), "mo-release-home-"));
  const bin = join(home, "bin");
  for (const d of [".m2", ".cargo", "bin"]) mkdirSync(join(home, d));
  writeFileSync(join(home, ".m2/settings.xml"), "<settings><servers><server><id>other</id><username>no</username><password>no</password></server>" +
    `<server><id>central</id><username>${LOGIN.user}</username><password>${LOGIN.password.replace("&", "&amp;")}</password></server></servers></settings>\n`);
  writeFileSync(join(home, ".cargo/credentials.toml"), '[registry]\ntoken = "fixture"\n');
  // Loaded before every script: requests go to this server, and no wait takes time.
  writeFileSync(join(home, "world.mjs"), `const { fetch, setTimeout } = globalThis;
globalThis.fetch = (url, init) => fetch(String(url).startsWith("${here}/") ? url : "${here}/" + String(url).replace("https://", ""), init);
globalThis.setTimeout = (f, _ms, ...args) => setTimeout(f, 0, ...args);\n`);
  const command = (name: string, text: string) => { writeFileSync(join(bin, name), text); chmodSync(join(bin, name), 0o755); };
  for (const name of ["gh", "cargo"]) {
    command(name, `#!/usr/bin/env node
const { readFileSync } = require("node:fs");
const args = process.argv.slice(2);
const input = args.at(-1) === "-" ? readFileSync(0, "utf8") : "";
fetch("${here}/command", { method: "POST", body: JSON.stringify({ command: "${name}", args, input }) }).then((r) => r.json()).then((a) => {
  if (a.error !== undefined) { console.error(a.error); process.exitCode = 1; } else process.stdout.write(a.out);
});\n`);
  }
  command("npm", `#!/bin/sh
case "$1" in
  init) ;;
  i) mkdir -p node_modules/.bin && printf '#!/bin/sh\\necho ${version}\\n' > node_modules/.bin/meta && chmod +x node_modules/.bin/meta ;;
  view) echo '{"latest":"${version}"}' ;;
  *) echo "the stand-in for npm does not know: $*" >&2; exit 1 ;;
esac\n`);

  const { CARGO_HOME: _c, CARGO_REGISTRY_TOKEN: _t, OWNER_YES: _y, GITHUB_REF_TYPE: _g, ...inherited } = process.env;
  const env = { ...inherited, HOME: home, PATH: `${bin}${delimiter}${process.env.PATH}`, NODE_OPTIONS: `--import=file://${join(home, "world.mjs")}` };
  world.run = (script, ...args) => new Promise((done) => {
    // Not spawnSync: the server that answers lives in this process.
    const child = spawn("node", [join(repo.work, "scripts", script), ...args], { cwd: repo.work, env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (d: Buffer) => { out += d.toString(); });
    child.on("close", (code) => done({ code: code ?? 1, out }));
  });
  world.stop = () => { server.close(); };
  worlds.push(home);
  return world;
}

const worlds: string[] = [];
/** The made-up home directories; the caller deletes them in `afterAll`. */
export const homes = (): readonly string[] => worlds;

// The npm release of the independent packs: what a run releases, what a package looks like when it
// ships, and the owner's one-time setup. Nothing here reaches a registry.
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { REPO_ROOT, absoluteLinks, assemblePack, inDependencyOrder, publishedPacks, readPack, releasedSiblingRange, shippedManifest, shippedProblems } from "./lib/pack-package.mjs";
import { compareSemver, lastTaggedVersion } from "./lib/pack-versions.mjs";
import { releasePlan } from "./pack-release.mjs";
import { publishSet } from "./publish-set.mjs";

const scratch = mkdtempSync(join(process.env.DEV_SCRATCH ?? tmpdir(), "mo-pack-release-test-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const at = (name, over = {}) => ({ name, version: "0.1.0", lastVersion: null, cmp: 1, changed: true, siblings: [], ...over });
const released = { lastVersion: "0.1.0", cmp: 0, changed: false };

describe("what a run releases", () => {
  test("a pack with no tag, and one bumped past its tag, go out in the given order; a released one stays", () => {
    const plan = releasePlan([at("config", released), at("delivery", { version: "0.2.0", lastVersion: "0.1.0" }), at("compose", { siblings: ["delivery"] })]);
    expect(plan).toEqual({ release: ["delivery", "compose"], stale: [], refusals: [] });
  });

  test("a pack changed since its tag and not bumped stays as it is, and blocks a pack above it", () => {
    const stale = at("config", { ...released, changed: true });
    expect(releasePlan([stale, at("files")])).toEqual({ release: ["files"], stale: ["config"], refusals: [] });
    expect(releasePlan([stale, at("railway", { siblings: ["config"] })]).refusals).toEqual(["railway depends on config, which changed since 0.1.0: bump config too"]);
    const through = [stale, at("delivery", { ...released, siblings: ["config"] }), at("compose", { siblings: ["delivery"] })];
    expect(releasePlan(through).refusals).toEqual(["compose depends on config, which changed since 0.1.0: bump config too"]);
  });

  test("a version behind its tag is refused", () => {
    expect(releasePlan([at("files", { lastVersion: "0.2.0", cmp: -1 })]).refusals).toEqual(["files: version 0.1.0 is behind its last release 0.2.0"]);
  });

  test("a breaking bump (such as 0.1 to 0.2, or 1.0 to 2.0) is refused when a pack that depends on it stays behind", () => {
    const config02 = at("config", { version: "0.2.0", lastVersion: "0.1.0" });
    const delivery02 = at("delivery", { version: "0.2.0", lastVersion: "0.1.0", siblings: ["config"] });
    const compose01 = at("compose", { ...released, siblings: ["delivery"] });
    const railway01 = at("railway", { ...released, siblings: ["config", "delivery"] });
    const files01 = at("files", released);

    // Direct dependent stays behind on 0.1 -> 0.2.
    expect(releasePlan([config02, railway01, files01]).refusals).toEqual([
      "railway depends on config, which moved from 0.1.0 to 0.2.0 (outside ^0.1.0): bump railway too",
    ]);
    // Downstream pack stays behind when its direct dependency moves to 0.2.0.
    expect(releasePlan([config02, delivery02, compose01]).refusals).toEqual([
      "compose depends on delivery, which moved from 0.1.0 to 0.2.0 (outside ^0.1.0): bump compose too",
    ]);
    // Moving every dependent together, while an unrelated pack stays behind, succeeds.
    const compose02 = at("compose", { version: "0.2.0", lastVersion: "0.1.0", siblings: ["delivery"] });
    expect(releasePlan([config02, delivery02, compose02, files01]).refusals).toEqual([]);
    // A compatible patch (0.1.0 -> 0.1.1) or 1.x minor (1.0.0 -> 1.1.0) lets dependents stay behind.
    expect(releasePlan([at("config", { version: "0.1.1", lastVersion: "0.1.0" }), at("delivery", { ...released, siblings: ["config"] })]).refusals).toEqual([]);
    expect(releasePlan([at("config", { version: "1.1.0", lastVersion: "1.0.0" }), at("delivery", { version: "1.0.0", lastVersion: "1.0.0", cmp: 0, changed: false, siblings: ["config"] })]).refusals).toEqual([]);
    // A 1.x -> 2.0.0 major bump refuses a dependent staying behind.
    expect(releasePlan([at("config", { version: "2.0.0", lastVersion: "1.0.0" }), at("delivery", { version: "1.0.0", lastVersion: "1.0.0", cmp: 0, changed: false, siblings: ["config"] })]).refusals).toEqual([
      "delivery depends on config, which moved from 1.0.0 to 2.0.0 (outside ^1.0.0): bump delivery too",
    ]);
  });

  test("the last tag is the newest X.Y.Z of this pack, compared as numbers", () => {
    expect(lastTaggedVersion("config", ["pack-config-v0.9.0", "pack-config-v0.10.0", "pack-config-v0.11.0-rc.1", "pack-files-v3.0.0", "v1.4.0", ""])).toBe("0.10.0");
    expect(lastTaggedVersion("config", ["v1.4.0"])).toBeNull();
    expect(compareSemver("0.10.0", "0.9.0")).toBe(1);
  });
});

describe("the packages of this repository", () => {
  const names = publishedPacks();

  test("each comes after the packs it needs, and none is in core's publish set", () => {
    expect(names).toEqual(inDependencyOrder(names));
    expect(names.indexOf("config")).toBeLessThan(names.indexOf("railway"));
    expect(names.indexOf("delivery")).toBeLessThan(names.indexOf("compose"));
    const core = publishSet().set.map(({ pkg }) => pkg.name);
    for (const name of names) expect(core).not.toContain(readPack(name).pkg.name);
  });

  test("each ships installable: public, no workspace range, core as a peer, licence and changelog inside", () => {
    for (const name of names) {
      const pack = readPack(name);
      const dest = join(scratch, name);
      mkdirSync(join(pack.tsDir, "dist"), { recursive: true });
      const manifest = assemblePack(pack, dest, { siblingRange: (s, range) => releasedSiblingRange(range, readPack(s).manifest.version) });
      expect(shippedProblems(manifest)).toEqual([]);
      expect(manifest.version).toBe(pack.manifest.version);
      expect(JSON.stringify(manifest)).not.toContain("workspace:");
      for (const f of ["LICENSE", "CHANGELOG.md", "README.md", "package.json"]) expect(existsSync(join(dest, f))).toBe(true);
      expect(readFileSync(join(dest, "README.md"), "utf8")).not.toMatch(/\]\(\.\.?\//);
    }
  });
});

describe("a shipped package", () => {
  test("workspace:^ becomes ^<version>; an exact pin is refused", () => {
    expect(releasedSiblingRange("workspace:^", "0.3.1")).toBe("^0.3.1");
    expect(() => releasedSiblingRange("workspace:*", "0.3.1")).toThrow(/names a sibling pack as "workspace:\^"/);
  });

  test("the manifest loses what only the workspace needs", () => {
    const out = shippedManifest({
      name: "@metaobjectsdev/pack-a", version: "0.1.0", private: true, scripts: { build: "tsc" }, files: ["dist"],
      devDependencies: { typescript: "5" }, dependencies: { "@metaobjectsdev/pack-b": "workspace:^", yaml: "^2.0.0" },
    }, { version: "0.1.0-rc.4", siblingRange: (name) => `0.2.0-rc.${name.length}` });
    expect(out).toEqual({ name: "@metaobjectsdev/pack-a", version: "0.1.0-rc.4", files: ["dist", "CHANGELOG.md"], dependencies: { "@metaobjectsdev/pack-b": "0.2.0-rc.1", yaml: "^2.0.0" } });
  });

  test("a private package, a workspace range and a core dependency are each named", () => {
    expect(shippedProblems({ name: "p", private: true, dependencies: { "@metaobjectsdev/metadata": "^1.4.0" }, peerDependencies: { x: "workspace:*" } })).toEqual([
      "p is private",
      "p dependencies has the core package @metaobjectsdev/metadata; core is a peer",
      "p peerDependencies has x: workspace:*",
    ]);
  });

  test("relative links of its page point at the repository; the others stay", () => {
    const base = "https://github.com/metaobjectsdev/metaobjects/blob/main";
    expect(absoluteLinks("[a](../README.md) [b](x.md#y) [c](https://e.test) [d](#z)", "packs/files/typescript"))
      .toBe(`[a](${base}/packs/files/README.md) [b](${base}/packs/files/typescript/x.md#y) [c](https://e.test) [d](#z)`);
  });
});

describe("the workflow and the owner's setup", () => {
  const read = (path) => readFileSync(join(REPO_ROOT, path), "utf8");

  test("publish-packs.yml is manual, a dry run by default, and only its publish job may publish", () => {
    const workflow = Bun.YAML.parse(read(".github/workflows/publish-packs.yml"));
    expect(Object.keys(workflow.on)).toEqual(["workflow_dispatch"]);
    expect(workflow.on.workflow_dispatch.inputs.dry_run.default).toBe(true);
    expect(workflow.permissions).toEqual({ contents: "read" });
    const mayPublish = Object.keys(workflow.jobs).filter((job) => workflow.jobs[job].permissions?.["id-token"] === "write");
    expect(mayPublish).toEqual(["publish"]);
    expect(workflow.jobs.publish.needs).toBe("pack");
    expect(workflow.jobs.publish.if).toBe("${{ !inputs.dry_run }}");
    expect(JSON.stringify(workflow)).not.toContain("secrets.");
  });

  /** Run the setup script with an npm and a curl that only record: npm has the names in `live`. */
  function setup(live, ...args) {
    const dir = mkdtempSync(join(scratch, "bin-"));
    const log = join(dir, "log");
    const names = join(dir, "names");
    writeFileSync(names, live.map((n) => `${n}\n`).join(""));
    const tool = (name, body) => { writeFileSync(join(dir, name), `#!/usr/bin/env bash\n${body}`); chmodSync(join(dir, name), 0o755); };
    tool("curl", `url="\${@: -1}"; n="\${url##*/}"; n="\${n/\\%2f//}"; grep -qxF "$n" "${names}" && printf 200 || printf 404\n`);
    tool("npm", `[ "$1 $2" = "trust --help" ] && exit 0\necho "$*" | sed "s#\${NPM_CONFIG_USERCONFIG%/*}#WORK#" >> "${log}"\n` +
      `[ "$1 $2" = "stage publish" ] && sed -n 's/.*"name": "\\([^"]*\\)".*/\\1/p' "$3/package.json" >> "${names}"\nexit 0\n`);
    tool("sleep", "exit 0\n");
    const r = spawnSync("bash", [join(REPO_ROOT, "scripts/npm-register-trusted-publisher.sh"), ...args], { encoding: "utf8", env: { ...process.env, PATH: `${dir}:${process.env.PATH}` } });
    return { status: r.status, out: r.stdout + r.stderr, calls: existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [] };
  }
  const packs = publishedPacks().map((n) => readPack(n).pkg.name);
  const trust = (name, file) => `trust github ${name} --file ${file} --repo metaobjectsdev/metaobjects --allow-publish --yes`;

  test("--packs creates each name npm does not have, registers every pack, and signs out", () => {
    const { status, calls } = setup([packs[0]], "--packs");
    expect(status).toBe(0);
    expect(calls).toEqual(["login", trust(packs[0], "publish-packs.yml"),
      ...packs.slice(1).flatMap((n) => ["stage publish WORK/setup --access public --tag setup", trust(n, "publish-packs.yml")]), "logout"]);
  });

  test("a second run creates nothing", () => {
    expect(setup(packs, "--packs").calls.filter((c) => c.startsWith("stage"))).toEqual([]);
  });

  test("--dry-run signs in to nothing and stages nothing", () => {
    const { status, calls, out } = setup([], "--packs", "--dry-run");
    expect(status).toBe(0);
    expect(calls).toEqual(packs.map((n) => `${trust(n, "publish-packs.yml")} --dry-run`));
    expect(out).toContain("nothing was registered");
  });

  test("without --packs it registers core's set for publish-npm.yml", () => {
    const core = publishSet().set.map(({ pkg }) => pkg.name);
    expect(setup(core).calls).toEqual(["login", ...core.map((n) => trust(n, "publish-npm.yml")), "logout"]);
  });
});

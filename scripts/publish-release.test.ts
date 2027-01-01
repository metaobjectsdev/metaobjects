// The rehearsal of a whole release: `scripts/publish-release.mjs` and every script it starts, byte
// for byte, against a made-up world (scripts/lib/release-world.ts). It holds the rule of
// docs/RELEASING.md, "The owner's yes": without it nothing that changes anything is sent, and with
// it the release reaches every registry with no step left for a person.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { centralLogin, deploymentId } from "./lib/maven-central.mjs";
import { ownerYes, ownerYesRefusal, portVersion } from "./lib/owner-yes.mjs";
import { RELEASE, removeFixtures } from "./lib/release-fixture.js";
import { CRATES, DEPLOYMENT, LOGIN, type World, homes, makeWorld } from "./lib/release-world.js";

setDefaultTimeout(60_000);

const REPO = resolve(import.meta.dirname, "..");
const MAVEN = "7.24.6";
const YES = ["--owner-yes", RELEASE];
const PACKS = "files@0.2.0,setup@0.3.1";

const scratch = mkdtempSync(join(process.env.DEV_SCRATCH ?? tmpdir(), "mo-publish-release-"));
const worlds: World[] = [];
const open = async (spec?: Parameters<typeof makeWorld>[2]): Promise<World> => {
  const world = await makeWorld(RELEASE, MAVEN, spec);
  worlds.push(world);
  return world;
};
afterAll(() => {
  for (const world of worlds) world.stop();
  removeFixtures();
  for (const dir of [...homes(), scratch]) rmSync(dir, { recursive: true, force: true });
});

describe("without the owner's yes", () => {
  const nothing = (w: World) => { expect(w.changes).toEqual([]); expect(w.tags()).toEqual([]); };

  test.concurrent("nothing is sent, for a missing yes and for every wrong one", async () => {
    const w = await open();
    for (const yes of [[], ["--owner-yes"], ["--owner-yes", "0.24.7"], ["--owner-yes", MAVEN], ["--owner-yes=yes"], ["--yes"]]) {
      await Promise.all([[RELEASE], [RELEASE, "--only", "maven"], [PACKS]].map(async (target) => {
        const r = await w.run("publish-release.mjs", ...target, ...yes);
        expect(r.code).toBe(1);
        expect(r.out).toContain("Only the owner gives it");
      }));
    }
    nothing(w);
  });

  test.concurrent("the scripts it starts refuse by themselves too", async () => {
    const w = await open();
    w.live.add("npm");
    for (const args of [["release.mjs", RELEASE, "--finalize"], ["release.mjs", RELEASE, "--finalize", "--yes"], ["finish-release.mjs", RELEASE]]) {
      const r = await w.run(args[0] ?? "", ...args.slice(1));
      expect(r.code).toBe(1);
      expect(r.out).toContain("Only the owner gives it");
    }
    nothing(w);
  });

  test.concurrent("a release that is not ready is not started, with the yes", async () => {
    const w = await open({ payload: { maven: "7.24.5" } });
    const r = await w.run("publish-release.mjs", RELEASE, ...YES);
    expect(r.code).toBe(1);
    nothing(w);
  });

  test.concurrent("an option it does not know stops it, with the yes", async () => {
    const w = await open();
    expect((await w.run("publish-release.mjs", RELEASE, ...YES, "--sat-out=maven")).out).toContain("unknown option");
    nothing(w);
  });
});

describe("with the owner's yes", () => {
  test.concurrent("the release reaches every registry, in order, and nobody has a step left", async () => {
    const w = await open();
    const r = await w.run("publish-release.mjs", RELEASE, ...YES);
    expect(r.out).toContain("Nobody has a step left");
    expect(r.code).toBe(0);
    const yes = JSON.stringify({ owner_yes: RELEASE });
    expect(w.changes).toEqual([
      'start publish-npm.yml {"dry_run":"true"}',
      `start publish-npm.yml ${JSON.stringify({ dry_run: "false", owner_yes: RELEASE })}`,
      ...CRATES.map((c) => `cargo publish -p ${c} --locked`),
      `start publish-python.yml ${yes}`,
      `approve ${JSON.stringify({ environment_ids: [5], state: "approved", comment: `The owner's yes names ${RELEASE}.` })}`,
      `start publish-csharp.yml ${yes}`,
      `start publish-java.yml ${yes}`,
      `publish deployment ${DEPLOYMENT}`,
      `release v${RELEASE} --verify-tag --title MetaObjects ${RELEASE} (Maven ${MAVEN}) --notes-file -\n*The fixture release.*\n\n- One change.`,
      "start deploy.yml {}",
    ]);
    expect(w.tags()).toEqual([`csharp-v${RELEASE}`, `java-v${MAVEN}`, `python-v${RELEASE}`, `rust-v${RELEASE}`, `v${RELEASE}`]);
    // The login is used, and never shown: not as it is, and not as it is sent.
    for (const secret of [LOGIN.user, LOGIN.password, Buffer.from(`${LOGIN.user}:${LOGIN.password}`).toString("base64")]) {
      expect(r.out).not.toContain(secret);
    }

    // The same command again finds everything done; only the website is deployed once more.
    w.changes.length = 0;
    expect((await w.run("publish-release.mjs", RELEASE, ...YES)).code).toBe(0);
    expect(w.changes).toEqual(["start deploy.yml {}"]);
  });

  test.concurrent("a deployment that fails validation stops the release, says why, and tags nothing for it", async () => {
    const w = await open();
    w.deployment.state = "FAILED";
    w.deployment.errors = { common: ["Missing signature for file"] };
    const r = await w.run("publish-release.mjs", RELEASE, ...YES);
    expect(r.code).toBe(1);
    expect(r.out).toContain(`Maven Central rejected deployment ${DEPLOYMENT}, and nothing of it is public`);
    expect(r.out).toContain("Missing signature for file");
    expect(w.changes).not.toContain(`publish deployment ${DEPLOYMENT}`);
    expect(w.tags()).not.toContain(`java-v${MAVEN}`);
    expect(w.tags()).not.toContain(`v${RELEASE}`);
  });

  test.concurrent("a deployment that holds another version is not published", async () => {
    const w = await open();
    w.deployment.purls = [`pkg:maven/com.metaobjects/metaobjects@7.24.5`];
    const r = await w.run("publish-release.mjs", RELEASE, ...YES);
    expect(r.out).toContain("holds something that is not this release");
    expect(w.changes).not.toContain(`publish deployment ${DEPLOYMENT}`);
  });

  test.concurrent("a stopped release goes on from where it stopped", async () => {
    const w = await open();
    w.failing.add("publish-csharp.yml");
    const first = await w.run("publish-release.mjs", RELEASE, ...YES);
    expect(first.code).toBe(1);
    expect(first.out).toContain("publish-csharp.yml finished with failure");
    w.changes.length = 0;
    expect((await w.run("publish-release.mjs", RELEASE, ...YES)).code).toBe(0);
    expect(w.changes.filter((c) => /npm|cargo|python/.test(c))).toEqual([]);
    expect(w.changes[0]).toStartWith("start publish-csharp.yml");
    expect(w.tags()).toContain(`v${RELEASE}`);
  });

  test.concurrent("a tag that could not be pushed does not stop the same command the next time", async () => {
    await Promise.all([[PACKS, "pack-files-v0.2.0"], [RELEASE, `v${RELEASE}`]].map(async ([target = "", tag = ""]) => {
      const w = await open();
      const allow = w.refuseTag(tag);
      expect((await w.run("publish-release.mjs", target, "--owner-yes", target)).code).toBe(1);
      expect(w.tags()).not.toContain(tag);
      allow();
      expect((await w.run("publish-release.mjs", target, "--owner-yes", target)).code).toBe(0);
      expect(w.tags()).toContain(tag);
    }));
  });

  test.concurrent("a run on another commit is cancelled, and nothing follows it", async () => {
    const w = await open();
    w.sha = "f".repeat(40);
    const r = await w.run("publish-release.mjs", RELEASE, ...YES);
    expect(r.code).toBe(1);
    expect(r.out).toContain("main moved");
    expect(w.changes).toEqual(['start publish-npm.yml {"dry_run":"true"}', "cancel 1000"]);
  });

  test.concurrent("a registry that sat the release out is left alone", async () => {
    const stays = { nuget: "0.24.5" };
    const w = await open({ payload: stays, manifest: stays });
    const r = await w.run("publish-release.mjs", RELEASE, ...YES, "--sat-out", "nuget");
    expect(r.out).toContain("Nobody has a step left");
    expect(w.changes.filter((c) => c.includes("csharp"))).toEqual([]);
    expect(w.tags()).not.toContain(`csharp-v${RELEASE}`);
  });

  test.concurrent("one registry alone gets its version and its tag, and no `v` tag", async () => {
    const w = await open();
    expect((await w.run("publish-release.mjs", RELEASE, ...YES, "--only", "maven")).code).toBe(0);
    expect(w.changes).toEqual([`start publish-java.yml {"owner_yes":"${RELEASE}"}`, `publish deployment ${DEPLOYMENT}`]);
    expect(w.tags()).toEqual([`java-v${MAVEN}`]);
  });

  test.concurrent("packs go out on a yes that lists exactly what would be released", async () => {
    const w = await open();
    const short = await w.run("publish-release.mjs", "files@0.2.0", "--owner-yes", "files@0.2.0");
    expect(short.out).toContain(`this would release ${PACKS}`);
    expect(w.changes).toEqual([]);
    expect((await w.run("publish-release.mjs", PACKS, "--owner-yes", PACKS)).code).toBe(0);
    expect(w.changes).toEqual(['start publish-packs.yml {"dry_run":"true"}', `start publish-packs.yml ${JSON.stringify({ dry_run: "false", owner_yes: PACKS })}`]);
    expect(w.tags()).toEqual(["pack-files-v0.2.0", "pack-setup-v0.3.1"]);
  });
});

describe("the pieces", () => {
  test("a yes is one exact version", () => {
    expect(ownerYes(["1.5.0", "--owner-yes", "1.5.0"])).toBe("1.5.0");
    for (const argv of [["1.5.0"], ["--owner-yes"], ["--owner-yes=1.5.0"], ["--owner-yes", "--check"]]) expect(ownerYes(argv)).toBeUndefined();
    expect(ownerYesRefusal("1.5.0", "1.5.0")).toBeNull();
    for (const yes of [undefined, "1.5", "1.5.1", "v1.5.0", "1.5.0-rc.1"]) expect(ownerYesRefusal(yes, "1.5.0")).not.toBeNull();
    expect([portVersion("java", "1.5.0"), portVersion("python", "1.5.0-rc.2"), portVersion("csharp", "1.5.0-rc.2")]).toEqual(["8.5.0", "1.5.0rc2", "1.5.0-rc.2"]);
  });

  test("a login that is missing, encrypted or a reference is refused without showing it", () => {
    const settings = (password: string) => {
      const file = join(scratch, "settings.xml");
      writeFileSync(file, `<settings><server><id>central</id><username>someone</username><password>${password}</password></server></settings>`);
      return () => centralLogin(file);
    };
    for (const password of ["", "{c2VjcmV0}", "${env.CENTRAL}"]) expect(settings(password)).toThrow("no plain username and password for the server `central`");
    expect(() => centralLogin(join(scratch, "absent.xml"))).toThrow("cannot be read");
  });

  test("a log has to name exactly one deployment", () => {
    expect(deploymentId(`Deployment ${DEPLOYMENT} has been validated`)).toBe(DEPLOYMENT);
    expect(() => deploymentId("BUILD SUCCESS")).toThrow("names 0 deployments");
    expect(() => deploymentId(`Deployment ${DEPLOYMENT}\nDeployment ${DEPLOYMENT.replace(/1$/, "2")}`)).toThrow("names 2 deployments");
  });
});

// Anybody with write access can start a workflow, so each one asks for the yes itself.
describe("the publish workflows", () => {
  type Step = { uses?: string; run?: string; if?: string; env?: Record<string, string> };
  type Workflow = { on: Record<string, { inputs?: Record<string, { required?: boolean }> }>; jobs: Record<string, { needs?: string; if?: string; steps: Step[] }> };
  const dir = join(REPO, ".github/workflows");
  const workflows = readdirSync(dir).filter((f) => /^publish-.*\.ya?ml$/.test(f));
  const read = (file: string) => Bun.YAML.parse(readFileSync(join(dir, file), "utf8")) as Workflow;

  test("there are five, and only a person or the release script can start them: no tag does", () => {
    expect(workflows.sort()).toEqual(["publish-csharp.yml", "publish-java.yml", "publish-npm.yml", "publish-packs.yml", "publish-python.yml"]);
    for (const file of workflows) expect([file, Object.keys(read(file).on)]).toEqual([file, ["workflow_dispatch"]]);
  });

  test("each checks the yes right after the checkout, in every run that can publish", () => {
    for (const file of workflows) {
      const jobs = Object.values(read(file).jobs);
      const steps = jobs[0]?.steps ?? [];
      expect([file, steps[0]?.uses]).toEqual([file, "actions/checkout@v4"]);
      expect(steps[1]?.run).toMatch(/^node scripts\/(check-owner-yes\.mjs [a-z]+|pack-release\.mjs yes)( "\$[A-Z_]+")?$/);
      expect(steps[1]?.env?.OWNER_YES).toBe("${{ inputs.owner_yes }}");
      // Skipped only where the publishing job is skipped too, and that job waits for this one.
      expect(steps[1]?.if).toBe(jobs.at(-1)?.if);
      if (jobs.length > 1) expect(jobs.at(-1)?.needs).toBe(Object.keys(read(file).jobs)[0]);
      const input = read(file).on.workflow_dispatch?.inputs?.owner_yes;
      expect(input?.required).toBe(steps[1]?.if === undefined);
    }
  });

  test("the check accepts the release version and nothing else", () => {
    const check = (yes: string, ...args: string[]) => spawnSync("node", [join(REPO, "scripts/check-owner-yes.mjs"), ...args],
      { encoding: "utf8", env: { ...process.env, OWNER_YES: yes } });
    expect(check("1.5.0-rc.1", "csharp", "1.5.0-rc.1").status).toBe(0);
    expect(check("1.5.0-rc.1", "java", "8.5.0-rc.1").status).toBe(0);
    for (const [yes, port, version] of [["", "npm", "1.5.0"], ["1.5.1", "npm", "1.5.0"], ["8.5.0", "java", "8.5.0"], ["1.5.0", "npm", "1.5.0-rc.1"], ["$(id)", "npm", "1.5.0"]] as const) {
      const r = check(yes, port, version);
      expect([yes, r.status]).toEqual([yes, 1]);
      expect(r.stderr).toContain("Nothing was published");
    }
    expect(check("1.5.0", "ruby").status).toBe(1);
  });
});

// The answers release gate (scripts/answers-release-gate.mjs, ADR-0078): a final version needs one
// passing run in which every language ran and was compared with the one list. What it refuses is
// pinned here, and so is its wiring, by running it: `release.mjs` and each publish workflow's step
// below, `finish-release.mjs` in scripts/finish-release.test.ts (gate 1b).
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { answersReleaseRefusal, fullRunRefusal, REQUIRED_JOBS } from "./answers-release-gate.mjs";
import { fakeGhDir, fullRun, type Job } from "./lib/fake-gh.js";

setDefaultTimeout(30_000);

const REPO = resolve(import.meta.dirname, "..");
const WORKFLOWS = join(REPO, ".github/workflows");
const RUN = { databaseId: 7, status: "completed", conclusion: "success", url: "https://example.test/7" };

const created: string[] = [];
afterAll(() => { for (const d of created) rmSync(d, { recursive: true, force: true }); });
const temporary = (dir: string): string => { created.push(dir); return dir; };

const refusal = (version: string, jobs: unknown, runs: unknown = [RUN]) => answersReleaseRefusal(version, {
  sha: "a".repeat(40), ref: "main", jobs: () => jobs,
  commits: { runs: () => runs, parent: () => null, versionOnly: () => "x.ts changed" },
});

describe("answers release gate — what it refuses", () => {
  test("a green run that left a language out, naming it and the command that runs all six", () => {
    const why = refusal("1.5.0", fullRun({ rust: "skipped", csharp: "skipped" }));
    expect(why).toContain("csharp: skipped, rust: skipped");
    expect(why).toContain("gh workflow run local-ci.yml --ref main -f tier=full");
    expect(why).toContain(RUN.url);
  });

  test("a run without the comparison job: one from before the check existed", () => {
    expect(refusal("1.5.0", fullRun().filter((j) => j.name !== "answers"))).toContain("answers: not in the run");
  });

  test("a lane where one shard did not pass", () => {
    expect(fullRunRefusal(fullRun({ "java-slow (integration)": "cancelled" }))).toBe("java-slow (integration): cancelled");
  });

  test("an answer it cannot read, and a commit with no green run at all", () => {
    expect(refusal("1.5.0", { error: "HTTP 500" })).toContain("HTTP 500");
    expect(refusal("1.5.0", undefined)).toContain("cannot be read");
    expect(refusal("1.5.0", fullRun(), [])).toContain("no local-ci run found");
  });

  test("not a full run, and not a release candidate", () => {
    expect(refusal("1.5.0", fullRun())).toBeNull();
    for (const candidate of ["1.5.0-rc.1", "1.5.0rc1"]) expect(refusal(candidate, fullRun({ rust: "skipped" }))).toBeNull();
  });
});

type Step = { name?: string; run?: string; if?: string; env?: Record<string, string>; with?: Record<string, string> };
type Workflow = { jobs: Record<string, { needs?: string | string[]; steps: Step[] }> };
const jobsOf = (file: string) => (Bun.YAML.parse(readFileSync(join(WORKFLOWS, file), "utf8")) as Workflow).jobs;

describe("the test workflows write, upload and compare the proof lines", () => {
  // `packs` and `terraform` test the independent packs, which are not features of a language's tool.
  const PORTLESS = ["detect", "gates", "answers", "notify", "packs", "terraform", "pr-ci"];
  const JUDGE: Record<string, string> = { "pr-ci.yml": "pr-ci", "local-ci.yml": "answers" };

  test("the gate waits for every local-ci job that tests a language", () => {
    const lanes = Object.keys(jobsOf("local-ci.yml")).filter((j) => !PORTLESS.includes(j));
    expect([...REQUIRED_JOBS].sort()).toEqual([...lanes, "answers"].sort());
  });

  for (const [file, judge] of Object.entries(JUDGE)) {
    test(`${file}: every lane that tests a language uploads its lines, and ${judge} waits for it`, () => {
      const jobs = jobsOf(file);
      const artifacts: string[] = [];
      for (const [name, job] of Object.entries(jobs).filter(([j]) => !PORTLESS.includes(j))) {
        const at = job.steps.findIndex((s) => s.run?.includes("scripts/ci-local.sh --only"));
        expect({ name, dir: job.steps[at]?.env?.["MO_CI_PROOF_DIR"] }).toEqual({ name, dir: "${{ runner.temp }}/port-proof" });
        const upload = job.steps[at + 1]?.with ?? {};
        expect(upload["path"]).toBe("${{ runner.temp }}/port-proof");
        expect(upload["name"]).toStartWith("port-proof-");
        artifacts.push(upload["name"] ?? "");
        expect(jobs[judge]?.needs).toContain(name);
      }
      expect(new Set(artifacts).size).toBe(artifacts.length);
      const join = jobs[judge]?.steps.at(-1);
      expect(join?.run).toBe('node scripts/port-answers.mjs --proof "$RUNNER_TEMP/port-proof" --ports "$PORTS"');
      expect(join?.if).toBeUndefined();
    });
  }
});

describe("answers release gate — its callers", () => {
  const withGh = (jobs: readonly Job[]) => ({ ...process.env, PATH: `${temporary(fakeGhDir(jobs))}:${process.env.PATH}` });

  const MANIFESTS = {
    "fixtures/generator-registry-conformance/registry.json": JSON.stringify({ eject: { pending: [] } }),
    "server/typescript/packages/cli/package.json": JSON.stringify({ version: "1.5.0" }),
    "server/python/pyproject.toml": 'version = "1.5.0"\n',
    "server/java/pom.xml": "<version>8.5.0</version>\n",
    "server/csharp/Directory.Build.props": "<Version>1.5.0</Version>\n",
  };

  /** A repository on `main`, pushed to an origin of its own, holding this checkout's scripts and one version. */
  function repository(): string {
    const [root, origin] = ["work", "origin"].map(() => temporary(mkdtempSync(join(process.env.DEV_SCRATCH ?? tmpdir(), "answers-gate-"))));
    const git = (...args: string[]) => {
      const r = spawnSync("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
        "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", "-C", root!, ...args], { encoding: "utf8" });
      if (r.status !== 0) throw new Error(r.stderr);
    };
    spawnSync("git", ["init", "--quiet", "--bare", "-b", "main", origin!]);
    cpSync(join(REPO, "scripts"), join(root!, "scripts"), { recursive: true });
    for (const [path, body] of Object.entries(MANIFESTS)) {
      mkdirSync(dirname(join(root!, path)), { recursive: true });
      writeFileSync(join(root!, path), body);
    }
    git("init", "--quiet", "-b", "main");
    git("add", "-A");
    git("commit", "--quiet", "-m", "fixture");
    git("remote", "add", "origin", origin!);
    git("push", "--quiet", "-u", "origin", "main");
    return root!;
  }
  const root = repository();

  test("release.mjs asks it once the green run is found", () => {
    const release = (version: string, jobs: Job[]) => {
      const r = spawnSync("node", [join(root, "scripts/release.mjs"), version, "--preflight-only"], { encoding: "utf8", cwd: root, env: withGh(jobs) });
      return { code: r.status, out: `${r.stdout}${r.stderr}` };
    };
    const refused = release("99.0.0", fullRun({ rust: "skipped" }));
    expect(refused.out).toContain("local-ci: green on");
    expect(refused.out).toContain("rust: skipped");
    expect(refused.code).toBe(1);
    expect(release("99.0.0", fullRun()).out).not.toContain("no passing run compared");
  });

  for (const file of ["publish-npm.yml", "publish-python.yml", "publish-java.yml", "publish-csharp.yml"]) {
    test(`${file} asks it for the version it publishes, with the check for a green run`, () => {
      const job = Object.values(jobsOf(file)).find((j) => j.steps.some((s) => s.run?.includes("answers-release-gate.mjs")));
      const at = (script: string) => job?.steps.findIndex((s) => s.run?.includes(script)) ?? -1;
      const [green, eject, gate] = ["check-release-ci.mjs", "eject-release-gate.mjs", "answers-release-gate.mjs"].map(at) as [number, number, number];
      expect(green).toBeGreaterThan(-1);
      expect(gate).toBe(eject + 1);
      expect(eject).toBeGreaterThan(green);
      const step = job!.steps[gate]!;
      expect(step.if).toEqual(job!.steps[green]!.if);
      expect(step.env?.["GH_TOKEN"]).toBe("${{ github.token }}");

      const run = (jobs: Job[]) => {
        const r = spawnSync("bash", ["-e", "-c", step.run!], { encoding: "utf8", cwd: root, env: { ...withGh(jobs), VERSION_INPUT: "" } });
        return { code: r.status, out: `${r.stdout}${r.stderr}` };
      };
      const refused = run(fullRun({ python: "skipped" }));
      expect(refused.out).toContain("python: skipped");
      expect(refused.code).toBe(1);
      expect(run(fullRun()).code).toBe(0);
    });
  }
});

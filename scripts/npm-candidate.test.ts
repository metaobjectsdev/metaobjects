// The `candidate` input of .github/workflows/publish-npm.yml: which versions it takes, what it
// writes on the runner, and that its files can only go to the npm tag `rc`.

import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { candidateRefusal, writeCandidate } from "./npm-candidate.mjs";
import { publishTag } from "./npm-tarballs.mjs";

const REPO = join(import.meta.dir, "..");
const tmp = mkdtempSync(join(process.env.DEV_SCRATCH ?? tmpdir(), "npm-candidate-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe("which candidate versions are taken", () => {
  const onNpm = new Map([["a", ["1.4.0", "1.5.0-rc.1"]], ["b", ["1.4.0"]]]);

  test("one above the committed version and free on npm", () => {
    for (const v of ["1.4.1-rc.1", "1.5.0-rc.2", "2.0.0-rc.10"]) expect(candidateRefusal(v, "1.4.0", onNpm)).toBeNull();
    expect(candidateRefusal("1.4.1-rc.2", "1.4.1-rc.1", onNpm)).toBeNull();
  });

  test("any other form is refused", () => {
    for (const v of ["", " ", "1.4.1", "v1.4.1-rc.1", "1.4.1-rc1", "1.4.1-rc.0", "1.4.1-rc.01", "1.04.1-rc.1", "1.4.1-beta.1",
      "1.4.1-rc.1 ", "1.4.1-rc.1\n", "1.4.1-rc.1+x", "1.4.1-rc.1; id", "$(id)", "--dry-run"]) {
      expect(candidateRefusal(v, "1.4.0", onNpm)).toContain("expected X.Y.Z-rc.N");
    }
  });

  test("one that is not above the committed version is refused", () => {
    for (const [v, committed] of [["1.4.0-rc.9", "1.4.0"], ["1.3.9-rc.1", "1.4.0"], ["1.4.1-rc.1", "1.4.1-rc.1"], ["1.9.0-rc.1", "1.10.0"]] as const) {
      expect(candidateRefusal(v, committed, onNpm)).toContain("is not above the committed version");
    }
  });

  test("one that a single package already has on npm is refused, by name", () => {
    expect(candidateRefusal("1.5.0-rc.1", "1.4.0", onNpm)).toBe("1.5.0-rc.1 is already on npm for a; take the next number");
  });
});

test("the version goes into every lockstep package, the lock and the notes, and nowhere else", () => {
  const root = join(tmp, "repo");
  const put = (path: string, text: string) => {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  const dir = (name: string) => `server/typescript/packages/${name}`;
  const manifest = (name: string, version: string, extra = {}) =>
    put(`${dir(name)}/package.json`, JSON.stringify({ name: `@metaobjectsdev/${name}`, version, files: ["dist"], ...extra }));
  manifest("metadata", "1.4.0");
  manifest("cli", "1.4.0", { dependencies: { "@metaobjectsdev/metadata": "workspace:*" } });
  manifest("own-line", "0.6.0");
  const block = (name: string, version: string) =>
    `    "${dir(name)}": {\n      "name": "@metaobjectsdev/${name}",\n      "version": "${version}",\n    },\n`;
  const lock = (version: string) =>
    `{\n  "workspaces": {\n${block("cli", version)}${block("metadata", version)}${block("own-line", "0.6.0")}  },\n}\n`;
  put("bun.lock", lock("1.4.0"));
  put("CHANGELOG.md", "# Changelog\n\n## [Unreleased]\n\n## [1.4.0]\n\n- old\n");
  put("changelog.d/new.md", "- **new work**\n");

  expect(writeCandidate(root, "1.4.1-rc.1", { tierOrder: ["metadata", "cli"] })).toEqual(["@metaobjectsdev/metadata", "@metaobjectsdev/cli"]);

  const read = (path: string) => readFileSync(join(root, path), "utf8");
  for (const name of ["metadata", "cli"]) {
    expect(JSON.parse(read(`${dir(name)}/package.json`))).toMatchObject({ version: "1.4.1-rc.1", files: ["dist", "CHANGELOG.md"] });
    expect(read(`${dir(name)}/CHANGELOG.md`)).toContain("new work");
    expect(read(`${dir(name)}/CHANGELOG.md`)).not.toContain("- old");
  }
  expect(JSON.parse(read(`${dir("own-line")}/package.json`)).version).toBe("0.6.0");
  expect(read("bun.lock")).toBe(lock("1.4.1-rc.1"));
  expect(read("changelog.d/new.md")).toBe("- **new work**\n");
});

describe("the npm tag", () => {
  const at = (version: string) => ({ name: "a", version, file: "a.tgz" });

  test("a candidate run publishes to rc only, and only files packed at that version", () => {
    expect(publishTag([at("1.4.1-rc.1")], "1.4.1-rc.1")(at("1.4.1-rc.1"))).toBe("rc");
    expect(() => publishTag([at("1.4.1-rc.1"), at("1.4.0")], "1.4.1-rc.1")).toThrow("it packed a@1.4.0");
    for (const v of ["", "1.4.0", "1.4.1"]) expect(() => publishTag([at(v)], v)).toThrow("expected X.Y.Z-rc.N");
  });

  test("without one, a final version goes to latest and a committed candidate to next", () => {
    expect(publishTag([])(at("1.4.0"))).toBe("latest");
    expect(publishTag([])(at("1.4.1-rc.1"))).toBe("next");
  });
});

describe("publish-npm.yml", () => {
  type Step = { name?: string; run?: string; if?: string; env?: Record<string, string> };
  type Workflow = {
    on: { workflow_dispatch: { inputs: Record<string, { type: string; default: unknown; required?: boolean }> } };
    permissions: unknown;
    jobs: Record<string, { if?: string; permissions: Record<string, string>; steps: Step[] }>;
  };
  const workflow = Bun.YAML.parse(readFileSync(join(REPO, ".github/workflows/publish-npm.yml"), "utf8")) as Workflow;
  const steps = Object.values(workflow.jobs).flatMap((job) => job.steps);

  // A `node` that prints its arguments, one per line, so the shell lines run as the runner runs them.
  const bin = join(tmp, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "node"), '#!/bin/sh\nprintf "%s\\n" "$@"\n', { mode: 0o755 });
  const argsOf = (part: string, candidate: string) => {
    const step = steps.find((s) => s.run?.includes(part));
    expect(step?.env?.["CANDIDATE"]).toBe("${{ inputs.candidate }}");
    const r = spawnSync("bash", ["-e", "-c", step?.run ?? "exit 9"], {
      encoding: "utf8", env: { PATH: `${bin}:${process.env.PATH}`, RUNNER_TEMP: "/tmp/r", CANDIDATE: candidate },
    });
    expect(r.status).toBe(0);
    return r.stdout.trimEnd().split("\n");
  };
  const TAG = "check-release-tag.mjs", REHEARSE = "--dry-run", PUBLISH = 'publish "${RUNNER_TEMP}/npm-packages" ${CANDIDATE';
  const publish = ["scripts/npm-tarballs.mjs", "publish", "/tmp/r/npm-packages"];

  test("the input is optional and empty by default, and a run stays a dry run by default", () => {
    const { candidate, dry_run } = workflow.on.workflow_dispatch.inputs;
    expect(candidate).toMatchObject({ type: "string", required: false, default: "" });
    expect(dry_run).toMatchObject({ type: "boolean", default: true });
  });

  test("with the input empty, the version step is skipped and the commands are the plain ones", () => {
    expect(steps.find((s) => s.run?.includes("npm-candidate.mjs"))?.if).toBe("${{ inputs.candidate != '' }}");
    expect(argsOf(PUBLISH, "")).toEqual(publish);
    expect(argsOf(REHEARSE, "")).toEqual([...publish, "--dry-run"]);
  });

  test("with the input set, it reaches each command as one argument, whatever it holds", () => {
    for (const v of ["1.4.1-rc.1", '1.4.1-rc.1"; echo hacked; "', "$(echo hacked)", "a b"]) {
      expect(argsOf(TAG, v)).toEqual(["scripts/check-release-tag.mjs", "npm", v]);
      expect(argsOf("npm-candidate.mjs", v)).toEqual(["scripts/npm-candidate.mjs", v]);
      expect(argsOf(PUBLISH, v)).toEqual([...publish, "--candidate", v]);
      expect(argsOf(REHEARSE, v)).toEqual([...publish, "--dry-run", "--candidate", v]);
    }
  });

  test("no input is written straight into a shell line", () => {
    for (const s of steps) expect(s.run ?? "").not.toContain("${{");
  });

  test("the version is set after the test check and before anything reads it", () => {
    const order = ["check-release-ci.mjs", "npm-candidate.mjs", "eject-release-gate.mjs", "bun install", "npm-tarballs.mjs pack"]
      .map((part) => steps.findIndex((s) => s.run?.includes(part)));
    expect(order).not.toContain(-1);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  test("only the publish job can ask npm for its identity, and it is skipped in a dry run", () => {
    expect(workflow.permissions).toEqual({ contents: "read" });
    expect(workflow.jobs["pack"]?.permissions).toEqual({ contents: "read", actions: "read" });
    expect(workflow.jobs["publish"]?.permissions).toEqual({ contents: "read", "id-token": "write" });
    expect(workflow.jobs["publish"]?.if).toBe("${{ !inputs.dry_run }}");
  });
});

test("the publish command refuses a candidate it cannot read", () => {
  const dir = join(tmp, "packed");
  mkdirSync(dir);
  writeFileSync(join(dir, "packages.json"), JSON.stringify([{ name: "a", version: "1.4.0", file: "a.tgz" }]));
  for (const [args, message] of [
    [["publish", dir, "--dry-run", "--candidate"], "expected X.Y.Z-rc.N"],
    [["publish", dir, "--candidate", "1.4.1-rc.1"], "it packed a@1.4.0"],
    [["stage", dir, "--candidate", "1.4.1-rc.1"], "goes with publish only"],
  ] as const) {
    const r = spawnSync("node", [join(REPO, "scripts/npm-tarballs.mjs"), ...args], { encoding: "utf8" });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(message);
  }
});

// control.sh pause and resume run for real when MO_COMPOSE_LIVE=1 (the `estate` lane), on the pilot project:
// what is not marked @pausable keeps answering, a deploy and a rollback keep the pause, resume starts the
// release that is current, and a Docker that cannot record or read the pause gets nothing stopped or started.
// MO_CONTROL_TRANSCRIPT names a file that gets what the scripts printed, with `.pause` on its end. The
// project has a name of its own and free ports, and is removed when it ends.
import { expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LIVE, dockerEnv, liveProject, removeKept, stageProject } from "./golden.js";

const IMAGE = "python:3.12-slim";
const FIXTURE_APP = join(import.meta.dir, "../../fixtures/pilot/app");
const PROJECT = "deploy/docker/production/pilot/pilot-01";
const NAME = liveProject("pause");
const SINCE = String.raw`since \d{4}-\d\d-\d\d \d\d:\d\d UTC by \S+`;

test.skipIf(!LIVE)("pause holds the marked services and only those, over a deploy and a rollback, until resume", async () => {
  const root = mkdtempSync(join(process.env.DEV_SCRATCH ?? tmpdir(), "pack-compose-live-pause-"));
  const dir = join(root, PROJECT);
  const run = (cmd: string, args: string[], extra: NodeJS.ProcessEnv = {}) => {
    const r = spawnSync(cmd, args, { cwd: dir, encoding: "utf8", env: { ...dockerEnv(), COMPOSE_PROJECT_NAME: NAME, COMPOSE_FILE: "compose.yaml:test-override.yaml", ...extra } });
    return { status: r.status, out: `${r.stdout}${r.stderr}` };
  };
  const note = (text: string): void => {
    const file = process.env["MO_CONTROL_TRANSCRIPT"];
    if (file !== undefined) appendFileSync(`${file}.pause`, text);
  };
  const script = (name: string, args: string[] = [], extra: NodeJS.ProcessEnv = {}) => {
    const r = run("bash", [name, ...args], extra);
    note(`$ bash ${[name, ...args].join(" ")}\n${r.out}[exit ${r.status}]\n\n`);
    return r;
  };
  const control = (...args: string[]) => script("control.sh", args);
  const deploy = (): string => {
    const r = script("deploy.sh");
    expect(r).toMatchObject({ status: 0 });
    return r.out;
  };
  const inspect = (service: string, format: string): string => run("docker", ["inspect", "--format", format, run("docker", ["compose", "ps", "--all", "--quiet", service]).out.trim()]).out.trim();
  const states = (): string => ["board", "board-worker", "gauge"].map((s) => inspect(s, "{{.State.Running}}")).join(" ");
  const git = (...args: string[]): string => run("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args]).out.trim();
  const edit = (file: string, from: string, to: string): void => {
    const text = readFileSync(join(dir, file), "utf8");
    expect(text).toContain(from);
    writeFileSync(join(dir, file), text.replace(from, to));
  };
  const commit = (message: string): string => {
    git("add", "-A");
    git("commit", "-qm", message);
    return git("rev-parse", "HEAD");
  };
  /** The commit the container of a service was made for. */
  const releaseOf = (service: string): string => /RELEASE_DEPLOY_COMMIT=(\w+)/.exec(inspect(service, "{{json .Config.Env}}"))?.[1] ?? "";
  /** A docker that fails on one word pair and is the real one for the rest. */
  const without = (words: string): NodeJS.ProcessEnv => {
    const bin = join(root, ".git", "bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "docker"), `#!/bin/sh\n[ "$1 $2" != "${words}" ] || { echo "no $1 $2 here" >&2; exit 1; }\nPATH="\${PATH#*:}"\nexec docker "$@"\n`);
    chmodSync(join(bin, "docker"), 0o755);
    return { PATH: `${bin}:${process.env["PATH"]}` };
  };
  /** Asks the web part every 100 ms for as long as `during` runs, from a process of its own. */
  const asked = (during: () => void): Promise<string[]> => {
    const at = run("docker", ["compose", "port", "board", "8080"]).out.trim();
    const probe = spawn("bash", ["-c", `while :; do curl -s -o /dev/null -m 2 -w '%{http_code}\\n' http://${at}/health; sleep 0.1; done`], { stdio: ["ignore", "pipe", "ignore"] });
    let out = "";
    probe.stdout.on("data", (d: Buffer) => (out += d.toString()));
    try {
      during();
    } finally {
      // The answers of a blocked moment are read from the pipe after it.
      setTimeout(() => probe.kill(), 300);
    }
    return new Promise((done) =>
      probe.on("close", () => {
        const answers = out.trim().split("\n");
        note(`# meanwhile the web part was asked ${answers.length} times: ${answers.filter((a) => a === "200").length} answered 200\n\n`);
        done(answers);
      }),
    );
  };
  try {
    stageProject(root, "pilot", PROJECT, { "registry.pilotage.example/pilot/board:3.0.0": IMAGE, "registry.pilotage.example/pilot/gauge:3.0.0": IMAGE, "registry.pilotage.example/pilot/log:3.0.0": IMAGE });
    const app = `volumes: ["${FIXTURE_APP}:/app:ro"]`;
    // The worker is a page nobody asks here: it ends at once when told to, where the fixture's own takes 12 seconds.
    writeFileSync(
      join(dir, "test-override.yaml"),
      `services:
  board:
    ${app}
    ports: !override ["127.0.0.1::8080"]
  board-worker:
    ${app}
    command: ["exec python3 /app/server.py 9000"]
  gauge:
    ${app}
    ports: !override ["127.0.0.1::8081"]
    command: ["python3", "/app/server.py", "8081"]
`,
    );
    git("init", "-q");
    const first = commit("one");
    // Before a deploy there is nothing to hold, and no record of a pause is left behind.
    expect(control("pause")).toMatchObject({ status: 1, out: expect.stringContaining("run deploy.sh first") });
    expect(control("resume")).toMatchObject({ status: 0, out: expect.stringContaining("not paused") });
    deploy();
    expect(states()).toBe("true true true");

    // A Docker that cannot record the pause: nothing is stopped and nothing says it is.
    const refused = script("control.sh", ["pause"], without("volume create"));
    expect(refused.status).toBe(1);
    expect(refused.out).toContain("cannot record the pause in a volume, so nothing was stopped");
    expect(states()).toBe("true true true");

    // The job is marked too, and nothing here could hold it: the pause is not whole, and says so.
    const web = inspect("board", "{{.Id}} {{.State.StartedAt}}");
    const answers = await asked(() => {
      const r = control("pause");
      expect(r.status).toBe(1);
      expect(r.out).toContain("log is not held: this Compose project does not start it on its schedule");
      expect(r.out).toMatch(/\n {2}board-worker +paused +finished its work/);
      expect(r.out).toMatch(new RegExp(`Paused ${SINCE}\\. To continue: bash control\\.sh resume`));
    });
    expect(answers.length).toBeGreaterThan(3);
    expect(answers.filter((a) => a !== "200")).toEqual([]);
    expect(inspect("board", "{{.Id}} {{.State.StartedAt}}")).toBe(web);
    expect(states()).toBe("true false true");

    // Without a marked job the same pause is whole.
    edit("control.sh", 'marked_jobs="log"', 'marked_jobs=""');
    const second = commit("two");
    const again = control("pause");
    expect(again.status).toBe(0);
    expect(again.out).toMatch(new RegExp(`already paused ${SINCE}`));
    const status = control("status");
    expect(status.status).toBe(0);
    expect(status.out).toMatch(new RegExp(`board-worker +paused +${SINCE}`));

    // Only resume ends it.
    for (const word of ["start", "restart"]) {
      expect(control(word, "board-worker")).toMatchObject({ status: 2, out: expect.stringContaining("bash control.sh resume") });
      expect(control(word).status).toBe(0);
      expect(states()).toBe("true false true");
    }

    // A deploy and a rollback: the held container is the new release's, and was never started.
    const held = deploy();
    expect(held).toMatch(new RegExp(`paused ${SINCE}: board-worker left stopped`));
    // Nothing checked the worker, so this release is not one to go back to: the one from before the pause is.
    expect(held).toContain("a pause holds board-worker, so it was not checked");
    expect(script("rollback.sh", ["--list"]).out.trim().split("\n")).toEqual([expect.stringContaining(first.slice(0, 12))]);
    expect(states()).toBe("true false true");
    expect([releaseOf("board"), releaseOf("board-worker")]).toEqual([second, second]);
    expect(inspect("board-worker", "{{.State.Status}}")).toBe("created");
    git("checkout", "-q", first);
    expect(deploy()).not.toContain("so it was not checked");
    expect(states()).toBe("true false true");
    expect([releaseOf("board"), releaseOf("board-worker")]).toEqual([first, first]);
    expect(control("status").status).toBe(0);
    git("checkout", "-q", second);

    // Started past the pause: status tells, and pause or a deploy holds it again.
    run("docker", ["compose", "up", "--detach", "--no-recreate"]);
    expect(states()).toBe("true true true");
    expect(control("status")).toMatchObject({ status: 1, out: expect.stringMatching(/board-worker +running +but the pause says stopped/) });
    expect(control("pause").status).toBe(0);
    expect(states()).toBe("true false true");
    run("docker", ["compose", "up", "--detach", "--no-recreate"]);
    run("docker", ["update", "--restart", "on-failure", run("docker", ["compose", "ps", "--all", "--quiet", "board-worker"]).out.trim()]);
    deploy();
    expect(states()).toBe("true false true");
    expect(inspect("board-worker", "{{.HostConfig.RestartPolicy.Name}}")).toBe("no");

    // A Docker that does not say whether there is a pause is not taken for "not paused".
    const before = inspect("board", "{{.Id}}");
    expect(script("deploy.sh", [], without("volume ls"))).toMatchObject({ status: 1, out: expect.stringContaining("does not say whether this project is paused") });
    expect(inspect("board", "{{.Id}}")).toBe(before);

    // A release without the mark still holds what the pause recorded.
    edit("deploy.sh", "marked=board-worker", "marked=");
    edit("control.sh", 'marked="board-worker"', 'marked=""');
    const third = commit("no mark");
    deploy();
    expect(states()).toBe("true false true");

    // resume starts it on the release that is current.
    const resumed = await asked(() => {
      const r = control("resume");
      expect(r.status).toBe(0);
      expect(r.out).toMatch(/board-worker +running/);
    });
    expect(resumed.filter((a) => a !== "200")).toEqual([]);
    expect(states()).toBe("true true true");
    expect(releaseOf("board-worker")).toBe(third);
    expect(inspect("board-worker", "{{.HostConfig.RestartPolicy.Name}}")).toBe("on-failure");
    const after = control("status");
    expect(after.status).toBe(0);
    expect(after.out).not.toContain("aused");
    expect(run("docker", ["volume", "ls", "--quiet", "--filter", `name=${NAME}-paused`]).out).toBe("");

    // Nothing marked, and no pause.
    expect(control("pause")).toMatchObject({ status: 2, out: expect.stringContaining("Nothing here is marked @pausable, so pause holds nothing.") });
    expect(states()).toBe("true true true");
  } finally {
    run("docker", ["compose", "down", "--volumes", "--remove-orphans", "--timeout", "1"]);
    removeKept(NAME);
    run("docker", ["volume", "rm", "--force", `${NAME}-paused`]);
    rmSync(root, { recursive: true, force: true });
  }
}, 240_000);

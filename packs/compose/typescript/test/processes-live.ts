// The pilot project run for real: a web part and a worker started by their own commands from one
// image that holds no curl or wget, the health page asked by deploy.sh, a stop that waits for work
// longer than Docker's own 10 seconds, a crash of each that Docker restarts, every word of control.sh,
// and a health page that does not answer. MO_CONTROL_TRANSCRIPT names a file that gets what
// control.sh printed. The project has a name of its own and free ports, and is removed when it ends.
import { expect } from "bun:test";
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dockerEnv, liveProject, removeKept, stageProject } from "./golden.js";

const IMAGE = "python:3.12-slim";
const FIXTURE_APP = join(import.meta.dir, "../../fixtures/pilot/app");

const PROJECT = "deploy/docker/production/pilot/pilot-01";

export function checkProcesses(): void {
  const root = mkdtempSync(join(process.env.DEV_SCRATCH ?? tmpdir(), "pack-compose-live-pilot-"));
  const dir = join(root, PROJECT);
  const run = (cmd: string, args: string[], extra: Record<string, string> = {}) => {
    const r = spawnSync(cmd, args, {
      cwd: dir,
      encoding: "utf8",
      env: { ...dockerEnv(), COMPOSE_PROJECT_NAME: liveProject("pilot"), COMPOSE_FILE: "compose.yaml:test-override.yaml", ...extra },
    });
    return { status: r.status, stdout: r.stdout, stderr: r.stderr };
  };
  const compose = (...args: string[]): string => {
    const r = run("docker", ["compose", ...args]);
    if (r.status !== 0) throw new Error(`docker compose ${args.join(" ")} failed (${r.status}):\n${r.stdout}${r.stderr}`);
    return r.stdout.trim();
  };
  const state = (service: string, format: string): string => run("docker", ["inspect", "--format", format, compose("ps", "--all", "--quiet", service)]).stdout.trim();
  const control = (...args: string[]): { status: number | null; stdout: string; stderr: string } => {
    const r = run("bash", ["control.sh", ...args]);
    const file = process.env["MO_CONTROL_TRANSCRIPT"];
    if (file !== undefined) appendFileSync(file, `$ bash control.sh ${args.map((a) => (/^[\w-]+$/.test(a) ? a : `'${a}'`)).join(" ")}\n${r.stdout}${r.stderr}[exit ${r.status}]\n\n`);
    return r;
  };
  try {
    stageProject(root, "pilot", PROJECT, { "registry.pilotage.example/pilot/board:3.0.0": IMAGE, "registry.pilotage.example/pilot/gauge:3.0.0": IMAGE, "registry.pilotage.example/pilot/log:3.0.0": IMAGE });
    // Only what a shared machine needs: a public image with the fixture's scripts in it, and free ports.
    const app = `volumes: ["${FIXTURE_APP}:/app:ro"]`;
    writeFileSync(
      join(dir, "test-override.yaml"),
      `services:
  board:
    ${app}
    ports: !override ["127.0.0.1::8080"]
  board-worker:
    ${app}
  gauge:
    ${app}
    ports: !override ["127.0.0.1::8081"]
    command: ["python3", "/app/server.py", "8081"]
  log:
    image: ${IMAGE}
    ${app}
`,
    );
    writeFileSync(join(dir, "unwell.yaml"), `services:\n  board:\n    environment: { BOARD_UNWELL: "1" }\n`);
    const git = (...args: string[]) => spawnSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args]);
    git("init", "-q");
    git("add", "-A");
    git("commit", "-qm", "the release");

    expect(control("status").status).toBe(1);
    for (const word of ["start", "stop", "logs"]) expect(control(word)).toMatchObject({ status: 1, stderr: expect.stringContaining("run deploy.sh first") });

    const deployed = run("bash", ["deploy.sh"]);
    expect({ status: deployed.status, stderr: deployed.status === 0 ? "" : deployed.stderr }).toEqual({ status: 0, stderr: "" });
    expect(compose("exec", "-T", "board", "sh", "-c", "command -v curl wget || echo none")).toBe("none");
    // The command's own words reach the process: a percent sign, and a variable of the container's.
    expect(compose("logs", "--no-log-prefix", "board-worker")).toBe("started with ['100%', 'pilot::Pilot.board']");

    // Each comes back after a crash, as a new process in the same container.
    for (const service of ["board", "board-worker"]) compose("exec", "-T", service, "sh", "-c", "kill -USR1 1");
    for (const service of ["board", "board-worker"]) {
      const until = Date.now() + 20_000;
      while (state(service, "{{.RestartCount}} {{.State.Status}}") !== "1 running" && Date.now() < until) Bun.sleepSync(250);
      expect({ service, state: state(service, "{{.RestartCount}} {{.State.Status}}") }).toEqual({ service, state: "1 running" });
    }

    // The record of the image that runs, without the time it started: it stays the same over a stop, a start and a restart.
    const record = (): string => {
      const r = run("sh", [join(root, "deploy/stamp.sh"), "show", "compose", liveProject("pilot")]);
      expect({ status: r.status, stderr: r.stderr }).toEqual({ status: 0, stderr: "" });
      return r.stdout.replaceAll(/^ +started .*\n/gm, "");
    };
    const recorded = record();
    expect(recorded).toMatch(/image +\S*sha256:[0-9a-f]{64}\n/);

    // Asked to stop, the worker finishes its 12 seconds of work; Docker would end it after 10 without the stop time.
    Bun.sleepSync(1000);
    const stopped = control("stop", "board-worker");
    expect(stopped.status).toBe(0);
    expect(stopped.stdout).toMatch(/board-worker +stopped +finished its work in 1[2-9] s \(limit 20 s\)/);
    expect(compose("logs", "--no-log-prefix", "board-worker")).toEndWith("stop asked\nwork finished");
    expect(state("board-worker", "{{.State.Status}} {{.State.ExitCode}}")).toBe("exited 0");

    // The other services kept running, and the stop holds over a reboot: Docker has no rule left to start it by.
    const policy = "{{.HostConfig.RestartPolicy.Name}}";
    expect(state("board-worker", policy)).toBe("no");
    expect(state("board", `${policy} {{.State.Status}}`)).toBe("unless-stopped running");
    expect(control("status").status).toBe(1);
    expect(control("start", "board-worker").status).toBe(0);
    expect(state("board-worker", policy)).toBe("on-failure");
    expect(record()).toBe(recorded);

    // Reading changes nothing: not a container, its start or its rule.
    const everything = (): string => ["board", "board-worker", "gauge"].map((s) => state(s, "{{.Id}} {{json .State}} {{json .HostConfig}}")).join("\n");
    const before = everything();
    const status = control("status");
    expect(status.status).toBe(0);
    expect(status.stdout).toMatch(/\n  board +running +since .* UTC  health ok\n  board-worker +running +since .* UTC\n  gauge +running +since .* UTC\n  log +idle .*\n  release +\w+/);
    const logs = control("logs");
    expect(logs.status).toBe(0);
    expect(logs.stdout).toContain("started with");
    expect(control("logs", "gauge").stdout).not.toContain("started with");
    expect(everything()).toBe(before);

    for (const args of [[], ["pause", "board-worker"], ["stop", "board", "gauge"], ["status", "--follow"], ["stop", "nobody"], ["stop", `$(touch ${dir}/x)`], ["stop", `board; touch ${dir}/x`], ["start", "log"]]) {
      expect({ args, status: control(...args).status }).toEqual({ args, status: 2 });
    }
    expect(existsSync(join(dir, "x"))).toBe(false);
    expect(everything()).toBe(before);

    // A stop of everything ends a job's run in hand too; the next deploy starts the services again.
    compose("run", "--detach", "--rm", "--entrypoint", "sleep", "log", "300");
    const all = control("stop");
    expect(all.status).toBe(0);
    expect(all.stdout).toMatch(/\n  log +stopped +was cut off after 3\d s \(limit 30 s\)/);
    expect(all.stdout).toEndWith('It stays stopped, also after a reboot, until "start" or the next deploy.\n');
    expect(run("bash", ["deploy.sh"]).status).toBe(0);
    expect(control("status").status).toBe(0);
    expect(state("board-worker", policy)).toBe("on-failure");
    expect(control("restart").status).toBe(0);
    expect(record()).toBe(recorded);

    const unwell = run("bash", ["deploy.sh"], { COMPOSE_FILE: "compose.yaml:test-override.yaml:unwell.yaml" });
    expect(unwell.status).toBe(1);
    expect(unwell.stderr).toContain(`${liveProject("pilot")}: service board was not healthy within 10 seconds (GET /health on port 8080: 503)`);
    // The last good release answers again: its Compose file has no unwell board.
    expect(unwell.stderr).toMatch(/: rolled back: release .* is running again and passed its health checks\./);
    expect(control("status").status).toBe(0);
  } finally {
    run("docker", ["compose", "down", "--volumes", "--remove-orphans", "--timeout", "1"]);
    removeKept(liveProject("pilot"));
    rmSync(root, { recursive: true, force: true });
  }
}

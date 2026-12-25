// The pilot project run for real: a web part and a worker started by their own commands from one
// image that holds no curl or wget, the health page asked by deploy.sh, a stop that waits for work
// longer than Docker's own 10 seconds, a crash of each that Docker restarts, and a health page that
// does not answer. The project has a name of its own and free ports, and is removed when it ends.
import { expect } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dockerEnv, liveProject, stageProject } from "./golden.js";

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
  try {
    stageProject(root, "pilot", PROJECT, { "registry.pilotage.example/pilot/board:3.0.0": IMAGE, "registry.pilotage.example/pilot/gauge:3.0.0": IMAGE });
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
`,
    );
    writeFileSync(join(dir, "unwell.yaml"), `services:\n  board:\n    environment: { BOARD_UNWELL: "1" }\n`);
    const git = (...args: string[]) => spawnSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args]);
    git("init", "-q");
    git("add", "-A");
    git("commit", "-qm", "the release");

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

    // Asked to stop, the worker finishes its 12 seconds of work; Docker would end it after 10 without the stop time.
    Bun.sleepSync(1000);
    compose("stop", "board-worker");
    expect(compose("logs", "--no-log-prefix", "board-worker")).toEndWith("stop asked\nwork finished");
    expect(state("board-worker", "{{.State.Status}} {{.State.ExitCode}}")).toBe("exited 0");

    const unwell = run("bash", ["deploy.sh"], { COMPOSE_FILE: "compose.yaml:test-override.yaml:unwell.yaml" });
    expect(unwell.status).toBe(1);
    expect(unwell.stderr).toContain("pilot-production-pilot-01: service board was not healthy within 10 seconds (GET /health on port 8080: 503)");
  } finally {
    run("docker", ["compose", "down", "--volumes", "--remove-orphans", "--timeout", "1"]);
    rmSync(root, { recursive: true, force: true });
  }
}

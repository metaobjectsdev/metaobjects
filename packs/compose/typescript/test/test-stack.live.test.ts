// Every generated compose.test.yaml, started for real as its README says, when MO_COMPOSE_LIVE=1
// (the `estate` lane): provision.sh, then the stack up until every service is healthy, then
// removed. It also asks Docker for what the file promises: data on a capped tmpfs, ports on
// 127.0.0.1, PostgreSQL's durability off. The files run unedited; only variables are given.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import { COMPOSE_TEST_FILE, dockerEnv, GOLDEN, LIVE, liveProject, walk } from "./golden.js";

/** Runs in place of each app's own image, which no registry holds: it starts and stays up with no settings. */
const STAND_IN_IMAGE = "valkey/valkey:9";

interface Service {
  readonly image: string;
  readonly healthcheck?: unknown;
}
interface Container {
  readonly Config: { readonly Labels: Record<string, string> };
  readonly State: { readonly Status: string; readonly Health?: { readonly Status: string } };
  readonly Mounts: { readonly Type: string }[];
  readonly HostConfig: {
    readonly Tmpfs: Record<string, string> | null;
    readonly PortBindings: Record<string, { readonly HostIp: string }[]> | null;
  };
}

const stacks = walk(GOLDEN).filter((f) => basename(f) === COMPOSE_TEST_FILE);

test("the golden trees hold a test stack", () => {
  expect(stacks.length).toBeGreaterThan(0);
});

describe("each compose.test.yaml starts, becomes healthy and goes away", () => {
  test.skipIf(!LIVE).each(stacks.map((f, i) => [relative(GOLDEN, dirname(f)), f, i] as const))("%s", (_name, file, i) => {
    const scratch = mkdtempSync(join(process.env["DEV_SCRATCH"] ?? tmpdir(), "pack-compose-stack-"));
    const dir = join(scratch, "project");
    const project = liveProject(`stack${i}`);
    // README.md's table is the list a person sets the variables from, so it has to be complete.
    const required = [...readFileSync(join(dirname(file), "README.md"), "utf8").matchAll(/^\| `([A-Za-z_][A-Za-z0-9_]*)` \|/gm)].map((m) => m[1]!);
    const vars = Object.fromEntries(required.map((v) => [v, v.endsWith("_IMAGE") ? STAND_IN_IMAGE : `value-of-${v}`]));
    const run = (cmd: string, ...args: string[]): string => {
      const r = spawnSync(cmd, args, {
        cwd: dir,
        encoding: "utf8",
        env: { ...dockerEnv(), COMPOSE_FILE: COMPOSE_TEST_FILE, COMPOSE_PROJECT_NAME: project, ...vars },
      });
      if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")} failed (${r.status ?? r.signal ?? r.error}):\n${r.stdout}${r.stderr}`);
      return r.stdout;
    };
    try {
      cpSync(dirname(file), dir, { recursive: true });
      const services = (JSON.parse(run("docker", "compose", "config", "--format", "json")) as { services: Record<string, Service> }).services;
      if (existsSync(join(dir, "provision.sh"))) run("bash", "provision.sh");
      // An app whose image the model names (registry.harbour.example/…) cannot be pulled, so its stack
      // runs its databases and caches only; every other stack runs whole.
      const runnable = Object.keys(services).filter((s) => !services[s]!.image.includes(".example/"));
      run("docker", "compose", "up", "-d", "--wait", "--no-deps", ...runnable);

      const ids = run("docker", "compose", "ps", "--all", "--quiet").trim().split("\n");
      const containers = JSON.parse(run("docker", "inspect", ...ids)) as Container[];
      const byService = new Map(containers.map((c) => [c.Config.Labels["com.docker.compose.service"]!, c]));
      expect([...byService.keys()].sort()).toEqual([...runnable].sort());
      for (const [name, c] of byService) {
        expect({ name, status: c.State.Status }).toEqual({ name, status: "running" });
        const server = services[name]!.healthcheck !== undefined;
        if (!server) continue;
        expect({ name, health: c.State.Health?.Status }).toEqual({ name, health: "healthy" });
        expect(Object.values(c.HostConfig.Tmpfs ?? {})).toEqual(["size=2g"]);
        expect({ name, volumes: c.Mounts.filter((m) => m.Type === "volume") }).toEqual({ name, volumes: [] });
        const bindings = Object.values(c.HostConfig.PortBindings ?? {}).flat();
        expect(bindings.map((b) => b.HostIp)).toEqual(["127.0.0.1"]);
      }
      for (const name of runnable.filter((s) => services[s]!.image.startsWith("postgres:"))) {
        for (const setting of ["fsync", "synchronous_commit", "full_page_writes"]) {
          expect(run("docker", "compose", "exec", "-T", name, "psql", "-U", "postgres", "-tAc", `SHOW ${setting}`).trim()).toBe("off");
        }
      }
      run("docker", "compose", "down", "-v", "--remove-orphans");
    } finally {
      // After a failure: by project name alone, outside the project's directory, so no file or variable
      // is read, and never throwing, so the first error stands.
      spawnSync("docker", ["compose", "--project-name", project, "down", "-v", "--remove-orphans"], { cwd: scratch, env: dockerEnv() });
      rmSync(scratch, { recursive: true, force: true });
    }
  }, 300_000);
});

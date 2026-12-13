// Every generated compose.test.yaml, started for real as its README says, when MO_COMPOSE_LIVE=1
// (the `estate` lane): provision.sh, then the stack up until every service is healthy. It asks Docker
// for what the file promises: data on a capped tmpfs, ports on 127.0.0.1, PostgreSQL's durability off.
// Then it asks the running stack whether it behaves as the model says (stack-behaviour.ts):
//
//   1. migrations run as the owner's role, and one of them, written by hand, creates the
//      materialized view the model declares, since nothing generates one;
//   2. each role does what its grants allow and gets the product's permission error for the rest, in
//      PostgreSQL and in Valkey, for every role and grant of the model (stack-model.json);
//   3. the export job, a hand-written body in the generated service, refreshes that view and reads it;
//   4. a volume is memory, shared while a container has it, and gone with the stack;
//   5. provision.sh run again succeeds and changes nothing.
//
// NOT PROVED HERE, nor anywhere in the `estate` lane, because no generator starts them yet: object
// stores, SFTP, files and how a file's completion is signalled, Kafka, MongoDB, OpenSearch and
// RabbitMQ. Setup C declares grants on several of them; nothing here tries those. The generated
// doctor is not run either: it is a later piece of work.
//
// The generated files run unedited; only variables are given, each password made for the run, and the
// volume check adds a file of its own that mounts the volume. An app's image is a stand-in.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import { COMPOSE_TEST_FILE, dockerEnv, GOLDEN, LIVE, liveProject, walk } from "./golden.js";
import { cacheGrants, databaseGrants, exportJob, leftovers, migrate, provisionAgain, testVolumes, type Stack, type StackModel } from "./stack-behaviour.js";

/** Runs in place of each app's own image, which no registry holds: it starts and stays up with no settings. */
const STAND_IN_IMAGE = "valkey/valkey:9";
/** Runs in place of the export job's: it has the psql the job's hand-written body calls. */
const JOB_IMAGES: Readonly<Record<string, string>> = { PARCELS_MANIFEST_EXPORT_IMAGE: "postgres:18" };

interface Service {
  readonly image: string;
  readonly healthcheck?: unknown;
  readonly profiles?: readonly string[];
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
const MODELS = JSON.parse(readFileSync(join(import.meta.dir, "stack-model.json"), "utf8")) as Record<string, StackModel>;

test("every test stack's declarations are known, and between them they hold each kind this run proves", () => {
  expect(stacks.length).toBeGreaterThan(0);
  expect(stacks.map((f) => relative(GOLDEN, dirname(f))).sort()).toEqual(Object.keys(MODELS).sort());
  const models = Object.values(MODELS);
  const grants = models.flatMap((m) => m.databases.flatMap((d) => d.roles.flatMap((r) => r.grants)));
  expect([...new Set(grants.map((g) => g.access))].sort()).toEqual(["owner", "read", "readWrite"]);
  expect(grants.some((g) => g.maintain === true)).toBe(true);
  const keyGrants = models.flatMap((m) => m.caches.flatMap((c) => c.roles.filter((r) => r.group !== true).flatMap((r) => r.grants)));
  expect([...new Set(keyGrants.map((g) => g.access))].sort()).toEqual(["read", "readWrite"]);
  expect(models.some((m) => m.databases.some((d) => d.materializedViews.length > 0))).toBe(true);
  expect(models.some((m) => m.volumes.length > 0)).toBe(true);
});

describe("each compose.test.yaml starts, behaves as the model says and goes away", () => {
  test.skipIf(!LIVE).each(stacks.map((f, i) => [relative(GOLDEN, dirname(f)), f, i] as const))("%s", (name, file, i) => {
    const scratch = mkdtempSync(join(process.env["DEV_SCRATCH"] ?? tmpdir(), "pack-compose-stack-"));
    const dir = join(scratch, "project");
    const project = liveProject(`stack${i}`);
    // README.md's table is the list a person sets the variables from, so it has to be complete.
    const required = [...readFileSync(join(dirname(file), "README.md"), "utf8").matchAll(/^\| `([A-Za-z_][A-Za-z0-9_]*)` \|/gm)].map((m) => m[1]!);
    const vars = Object.fromEntries(required.map((v) => [v, JOB_IMAGES[v] ?? (v.endsWith("_IMAGE") ? STAND_IN_IMAGE : randomBytes(12).toString("hex"))]));
    const run: Stack["run"] = (cmd, args, options = {}) => {
      const r = spawnSync(cmd, args, {
        cwd: dir,
        encoding: "utf8",
        input: options.input,
        env: { ...dockerEnv(), COMPOSE_FILE: COMPOSE_TEST_FILE, COMPOSE_PROJECT_NAME: project, ...vars, ...options.env },
      });
      if (r.status !== 0 && options.mayFail !== true) throw new Error(`${cmd} ${args.join(" ")} failed (${r.status ?? r.signal ?? r.error}):\n${r.stdout}${r.stderr}`);
      return options.mayFail === true ? `${r.stdout}${r.stderr}` : r.stdout;
    };
    const docker = (...args: string[]): string => run("docker", args);
    const model = MODELS[name]!;
    const stack: Stack = { dir, project, vars, model, run, unexpressed: join(dirname(file), "../../../unexpressed.md") };
    try {
      cpSync(dirname(file), dir, { recursive: true });
      const config = JSON.parse(docker("compose", "config", "--format", "json")) as { services: Record<string, Service> };
      const services = config.services;
      const servers = Object.keys(services).filter((s) => services[s]!.healthcheck !== undefined);
      expect(servers.sort()).toEqual([...model.databases, ...model.caches].map((r) => r.service).sort());
      // From the file itself: `compose config` leaves out a volume no service mounts.
      const written = Bun.YAML.parse(readFileSync(file, "utf8")) as { volumes?: Record<string, unknown> };
      expect(Object.keys(written.volumes ?? {}).sort()).toEqual([...model.volumes].sort());
      run("bash", ["provision.sh"]);
      // An app whose image the model names (registry.harbour.example/…) cannot be pulled, so its stack
      // runs its databases and caches only; every other stack runs whole.
      const runnable = Object.keys(services).filter((s) => !services[s]!.image.includes(".example/"));
      docker("compose", "up", "-d", "--wait", "--no-deps", ...runnable);

      const ids = docker("compose", "ps", "--all", "--quiet").trim().split("\n");
      const containers = JSON.parse(docker("inspect", ...ids)) as Container[];
      const byService = new Map(containers.map((c) => [c.Config.Labels["com.docker.compose.service"]!, c]));
      expect([...byService.keys()].sort()).toEqual([...runnable].sort());
      for (const [service, c] of byService) {
        expect({ service, status: c.State.Status }).toEqual({ service, status: "running" });
        if (!servers.includes(service)) continue;
        expect({ service, health: c.State.Health?.Status }).toEqual({ service, health: "healthy" });
        expect(Object.values(c.HostConfig.Tmpfs ?? {})).toEqual(["size=2g"]);
        expect({ service, volumes: c.Mounts.filter((m) => m.Type === "volume") }).toEqual({ service, volumes: [] });
        const bindings = Object.values(c.HostConfig.PortBindings ?? {}).flat();
        expect(bindings.map((b) => b.HostIp)).toEqual(["127.0.0.1"]);
      }
      for (const service of runnable.filter((s) => services[s]!.image.startsWith("postgres:"))) {
        for (const setting of ["fsync", "synchronous_commit", "full_page_writes"]) {
          expect(docker("compose", "exec", "-T", service, "psql", "-U", "postgres", "-tAc", `SHOW ${setting}`).trim()).toBe("off");
        }
      }

      for (const db of model.databases) {
        migrate(stack, db);
        databaseGrants(stack, db);
        exportJob(stack, db);
      }
      for (const cache of model.caches) cacheGrants(stack, cache);
      provisionAgain(stack);
      const app = Object.keys(services).find((s) => !servers.includes(s) && services[s]!.profiles === undefined);
      const files = testVolumes(stack, app!, STAND_IN_IMAGE);

      run("docker", ["compose", "down", "-v"], { env: { COMPOSE_FILE: files.join(":") } });
      expect(leftovers(stack)).toEqual([]);
    } finally {
      // After a failure: by project name alone, outside the project's directory, so no file or variable
      // is read, and never throwing, so the first error stands.
      spawnSync("docker", ["compose", "--project-name", project, "down", "-v", "--remove-orphans"], { cwd: scratch, env: dockerEnv() });
      rmSync(scratch, { recursive: true, force: true });
    }
  }, 300_000);
});

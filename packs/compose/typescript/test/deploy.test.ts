// The golden deploy.sh run for real, with a stand-in for docker first on PATH that logs each call
// and the release variables it was given.
import { afterAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RELEASE_VARIABLES } from "@metaobjectsdev/pack-delivery";
import { GOLDEN } from "./golden.js";
import { HARBOUR, composeTree, harbour, harbourSettings } from "./harbour.js";

const PROJECT = "deploy/docker/production/tides/harbour-01";
const DOCKER = `#!/usr/bin/env bash
echo "$* commit=$RELEASE_COMMIT version=$RELEASE_VERSION deploy=$RELEASE_DEPLOY_COMMIT web=$TIDES_WEB_IMAGE repository=$RELEASE_REPOSITORY" >> "$STUB_LOG"
case "$*" in
  *valkey-cli*) cat >/dev/null; echo OK ;;
  *" psql "*) cat >/dev/null ;;
  "image inspect "*image.version*) echo "\${STUB_VERSION:-1.2.3}" ;;
  "image inspect "*metaobjects.model*) echo sha256:model ;;
  "image inspect "*RepoDigests*) echo "\${!#}" | sed 's/:[^:]*$/@sha256:${"cd".repeat(32)}/' ;;
  "buildx version") exit "\${STUB_BUILDX:-0}" ;;
  "compose up -d --no-deps --wait "*) exit "\${STUB_UP:-0}" ;;
esac
`;

const staged: string[] = [];
afterAll(() => {
  for (const dir of staged) rmSync(dir, { recursive: true, force: true });
});

const WEB = `registry.harbour.example/tides/web@sha256:${"cd".repeat(32)}`;

interface Run {
  readonly status: number | null;
  readonly calls: string[];
  readonly commit: string;
  readonly stderr: string;
}

/** Runs a script of the golden project in a checkout of its own; `change` is made to it first. */
function run(script: string, args: readonly string[] = [], env: Record<string, string> = {}, change?: (dir: string) => void): Run {
  const dir = mkdtempSync(join(process.env.DEV_SCRATCH ?? tmpdir(), "pack-compose-deploy-"));
  staged.push(dir);
  cpSync(join(GOLDEN, "harbour"), dir, { recursive: true });
  const git = (...args: string[]): string =>
    spawnSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8" }).stdout.trim();
  git("init", "-q");
  git("remote", "add", "origin", "https://someone:secret@git.example.com/harbour/tides.git");
  git("add", "-A");
  git("commit", "-qm", "the release");
  git("tag", "v1.2.3");
  const commit = git("rev-parse", "HEAD");
  const bin = mkdtempSync(join(process.env.DEV_SCRATCH ?? tmpdir(), "pack-compose-bin-"));
  staged.push(bin);
  mkdirSync(join(bin, "bin"));
  writeFileSync(join(bin, "bin/docker"), DOCKER, { mode: 0o755 });
  const log = join(bin, "docker.log");
  const passwords = Object.fromEntries(
    [...readFileSync(join(dir, PROJECT, "provision.sh"), "utf8").matchAll(/\$\{(\w+):\?/g)].map((m) => [m[1]!, "pw"]),
  );
  change?.(dir);
  const r = spawnSync("bash", [join(dir, PROJECT, script), ...args], {
    cwd: dir,
    encoding: "utf8",
    env: { PATH: `${join(bin, "bin")}:${process.env.PATH ?? ""}`, HOME: dir, STUB_LOG: log, ...passwords, ...env },
  });
  return { status: r.status, calls: existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [], commit, stderr: r.stderr };
}

const deploy = (env: Record<string, string> = {}, change?: (dir: string) => void): Run => run("deploy.sh", [], env, change);
/** An uncommitted change. */
const edit = (dir: string): void => writeFileSync(join(dir, "new.txt"), "x");

test("deploy.sh runs provision.sh, then starts every service, with the release read from the checkout", () => {
  const r = deploy();
  expect(r.status).toBe(0);
  // The job's image is checked as the service's is.
  expect(r.calls.filter((c) => c.startsWith("pull ")).map((c) => c.split(" ")[2])).toEqual(["registry.harbour.example/tides/sweep:2.1.0", "registry.harbour.example/tides/web:2.1.0"]);
  expect(r.calls.find((c) => c.startsWith("compose"))).toStartWith("compose up -d --wait db sessions ");
  const ups = r.calls.filter((c) => c.startsWith("compose up "));
  expect(ups.at(-2)).toStartWith("compose up -d commit=");
  expect(ups.at(-1)).toBe(
    `compose up -d --no-deps --wait db sessions web commit=${r.commit} version=1.2.3 deploy=${r.commit} web=${WEB} repository=https://git.example.com/harbour/tides.git`,
  );
  expect(r.calls.at(-1)).toStartWith("volume ls --quiet --filter label=dev.metaobjects.release-of=tides-production-harbour-01 ");
});

test("deploy.sh changes nothing when the checkout, or the image, has uncommitted changes and the environment is production", () => {
  const dirty = deploy({}, edit);
  expect([dirty.status, dirty.calls]).toEqual([1, []]);
  expect(dirty.stderr).toContain("that never goes to production");
  const image = deploy({ STUB_VERSION: "1.2.3-dirty" });
  expect(image.status).toBe(1);
  expect(image.calls.filter((c) => c.startsWith("compose"))).toEqual([]);
});

test("build.sh labels the image with the checkout's release, and pushes it when asked", () => {
  const r = run("build.sh", ["--push", "web", "--pull", "."]);
  expect(r.status).toBe(0);
  expect(r.calls[0]).toStartWith("buildx version ");
  const label = (name: string, value: string): string => `--label ${name}=${value} `;
  for (const l of [
    label("org.opencontainers.image.title", "Tides.web"),
    label("org.opencontainers.image.vendor", "Harbour"),
    label("org.opencontainers.image.source", "https://git.example.com/harbour/tides.git"),
    label("org.opencontainers.image.revision", r.commit),
    label("org.opencontainers.image.version", "1.2.3"),
  ]) expect(r.calls[1]).toContain(l);
  expect(r.calls[1]).toMatch(/--label org\.opencontainers\.image\.created=\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ --label dev\.metaobjects\.model=sha256:[0-9a-f]{64} --tag registry\.harbour\.example\/tides\/web:2\.1\.0 --build-context metaobjects=\S+ --pull \. /);
  expect(r.calls[2]).toStartWith("push registry.harbour.example/tides/web:2.1.0 ");
});

test("build.sh still labels the image where docker has no buildx plugin", () => {
  const r = run("build.sh", ["web", "."], { STUB_BUILDX: "1" });
  expect(r.status).toBe(0);
  expect(r.calls[1]).toMatch(/^build --label .* --tag registry\.harbour\.example\/tides\/web:2\.1\.0 \. /);
  expect(r.stderr).toContain("no buildx plugin");
});

test("build.sh builds nothing from uncommitted changes for production, and nothing it was not told how to build", () => {
  const dirty = run("build.sh", ["web", "."], {}, edit);
  expect([dirty.status, dirty.calls]).toEqual([1, []]);
  for (const args of [[], ["web"], ["nothing", "."]]) expect(run("build.sh", args)).toMatchObject({ status: 2, calls: [] });
});

test("a service that does not start ends deploy.sh with Compose's exit status", () => {
  expect(deploy({ STUB_UP: "17" }).status).toBe(17);
});

test("every app has the seven release variables, and a hand-run command needs none of them", () => {
  const compose = Bun.YAML.parse(readFileSync(join(GOLDEN, "harbour", PROJECT, "compose.yaml"), "utf8")) as {
    services: Record<string, { environment: Record<string, string> }>;
  };
  for (const app of ["web", "sweep"]) {
    const env = compose.services[app]!.environment;
    for (const name of RELEASE_VARIABLES) expect(env[name]).toMatch(/^(harbour::|Production$|\$\{RELEASE_\w+:-\}$)/);
  }
});

test("a project whose apps are all jobs has nothing to start, which Compose would report as a failure", async () => {
  const yaml = readFileSync(join(HARBOUR, "meta.harbour.yaml"), "utf8").replace("- app.service:", "- app.job:");
  const settings = await harbourSettings();
  const bare = { ...settings, data: { ...settings.data, resourceDefaults: { docker: { rdb: { product: "other" }, keyValue: { product: "other" } } } } };
  const sh = composeTree(await harbour(yaml), bare).find((f) => f.path.endsWith("/deploy.sh"))!.content;
  expect(sh).not.toContain("\ndocker compose up");
  expect(sh).toEndWith("\necho 'tides-production-harbour-01: no service to start'\n");
});

// The golden deploy.sh run for real, with a stand-in for docker first on PATH that logs each call
// and the release variables it was given.
import { afterAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RELEASE_VARIABLES } from "@metaobjectsdev/pack-delivery";
import { composeTree } from "../src/index.js";
import { GOLDEN } from "./golden.js";
import { HARBOUR, harbour, harbourSettings } from "./harbour.js";

const PROJECT = "deploy/docker/production/tides/harbour-01";
const DOCKER = `#!/usr/bin/env bash
echo "$* commit=$RELEASE_COMMIT version=$RELEASE_VERSION deploy=$RELEASE_DEPLOY_COMMIT repository=$RELEASE_REPOSITORY" >> "$STUB_LOG"
case "$*" in
  *valkey-cli*) cat >/dev/null; echo OK ;;
  *" psql "*) cat >/dev/null ;;
  "compose up -d --no-deps --wait "*) exit "\${STUB_UP:-0}" ;;
esac
`;

const staged: string[] = [];
afterAll(() => {
  for (const dir of staged) rmSync(dir, { recursive: true, force: true });
});

function deploy(env: Record<string, string> = {}): { status: number | null; calls: string[]; commit: string } {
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
  const r = spawnSync("bash", [join(dir, PROJECT, "deploy.sh")], {
    encoding: "utf8",
    env: { PATH: `${join(bin, "bin")}:${process.env.PATH ?? ""}`, HOME: dir, STUB_LOG: log, ...passwords, ...env },
  });
  return { status: r.status, calls: readFileSync(log, "utf8").trim().split("\n"), commit };
}

test("deploy.sh runs provision.sh, then starts every service, with the release read from the checkout", () => {
  const r = deploy();
  expect(r.status).toBe(0);
  expect(r.calls[0]).toStartWith("compose up -d --wait db sessions ");
  expect(r.calls.at(-2)).toStartWith("compose up -d commit=");
  expect(r.calls.at(-1)).toBe(
    `compose up -d --no-deps --wait db sessions web commit=${r.commit} version=v1.2.3 deploy=${r.commit} repository=https://git.example.com/harbour/tides.git`,
  );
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

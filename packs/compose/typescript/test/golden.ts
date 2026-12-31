// The golden trees and what the tests that hand them to Docker share. It imports no package, so
// the `estate` lane checks the files as committed and a change to core cannot turn it red.
import { spawnSync } from "node:child_process";
import { cpSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const GOLDEN = join(import.meta.dir, "golden");
export const COMPOSE_FILE = "compose.yaml";
export const COMPOSE_TEST_FILE = "compose.test.yaml";

/** Set by the `estate` lane: the checks that need Docker run, and fail rather than skip without it. */
export const LIVE = process.env["MO_COMPOSE_LIVE"] === "1";

/** What a docker command gets from the caller's environment: how to reach the caller's daemon, and nothing Compose reads. */
export function dockerEnv(): NodeJS.ProcessEnv {
  const names = ["PATH", "HOME", "DOCKER_HOST", "DOCKER_CONTEXT", "DOCKER_CONFIG", "DOCKER_TLS_VERIFY", "DOCKER_CERT_PATH", "XDG_RUNTIME_DIR"];
  return Object.fromEntries(names.filter((n) => process.env[n] !== undefined).map((n) => [n, process.env[n]]));
}

export function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

/**
 * Copies a golden estate's project and the stamp files its deploy.sh runs into `root`, at their own
 * paths. `images` puts public images where the estate names ones that no registry has.
 */
export function stageProject(root: string, estate: string, project: string, images: Readonly<Record<string, string>>): void {
  cpSync(join(GOLDEN, estate, project), join(root, project), { recursive: true });
  for (const f of ["deploy/stamp.sh", "deploy/stamp.model"]) cpSync(join(GOLDEN, estate, f), join(root, f));
  for (const f of [COMPOSE_FILE, "deploy.sh", "rollback.sh"]) {
    const path = join(root, project, f);
    writeFileSync(path, Object.entries(images).reduce((text, [from, to]) => text.replaceAll(from, to), readFileSync(path, "utf8")));
  }
}

/** A Compose project name of this run's own. The lane gives the prefix, so it can remove what a killed run left. */
export function liveProject(what: string): string {
  return `${process.env["MO_COMPOSE_LIVE_PROJECT"] ?? `mo-compose-live-${process.pid}`}-${what}`;
}

/** Removes the releases deploy.sh kept of a project: volumes of their own, which `compose down` does not know. */
export function removeKept(project: string): void {
  const docker = (...args: string[]): string => spawnSync("docker", args, { env: dockerEnv(), encoding: "utf8" }).stdout;
  const kept = ["release-of", "left-of"].flatMap((label) => docker("volume", "ls", "--quiet", "--filter", `label=dev.metaobjects.${label}=${project}`).split("\n").filter(Boolean));
  if (kept.length > 0) docker("volume", "rm", ...kept);
}

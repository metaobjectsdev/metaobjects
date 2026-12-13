// The golden trees and what the tests that hand them to Docker share. It imports no package, so
// the `estate` lane checks the files as committed and a change to core cannot turn it red.
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";

export const GOLDEN = join(import.meta.dir, "golden");
export const COMPOSE_FILE = "compose.yaml";
export const COMPOSE_TEST_FILE = "compose.test.yaml";

/** Set by the `estate` lane: the checks that need Docker run, and fail rather than skip without it. */
export const LIVE = process.env["MO_COMPOSE_LIVE"] === "1";

export function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

/** A Compose project name of this run's own. The lane gives the prefix, so it can remove what a killed run left. */
export function liveProject(what: string): string {
  return `${process.env["MO_COMPOSE_LIVE_PROJECT"] ?? `mo-compose-live-${process.pid}`}-${what}`;
}

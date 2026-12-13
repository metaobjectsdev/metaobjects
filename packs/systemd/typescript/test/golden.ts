// The golden tree and what the tests that hand it to a tool share. It imports no package, so the
// `estate` lane checks the files as committed and a change to core cannot turn it red.
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";

export const GOLDEN = join(import.meta.dir, "golden/lighthouse");

/** Set by the `estate` lane: the checks that need a tool run, and fail rather than skip without it. */
export const LIVE = process.env["MO_SYSTEMD_LIVE"] === "1";

export function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

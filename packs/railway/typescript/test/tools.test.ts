// The golden scripts handed to bash and shellcheck. shellcheck is skipped where it is missing,
// except in the `estate` lane.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { GOLDEN, LIVE, walk } from "./golden.js";

const has = (tool: string): boolean => spawnSync(tool, ["--version"]).status === 0;
const files = walk(GOLDEN);
const named = (end: string): [string, string][] => files.filter((f) => f.endsWith(end)).map((f) => [f.slice(GOLDEN.length + 1), f]);

describe("bash -n", () => {
  test.each(named(".sh"))("%s", (_name, file) => {
    const r = spawnSync("bash", ["-n", file], { encoding: "utf8" });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
  });
});

describe("shellcheck", () => {
  test.skipIf(!has("shellcheck") && !LIVE).each(named(".sh"))("%s", (_name, file) => {
    const r = spawnSync("shellcheck", ["--shell=bash", "--severity=style", file], { encoding: "utf8" });
    expect(r.stdout).toBe("");
    expect(r.status).toBe(0);
  });
});

// The golden files handed to the tools that read them: `systemd-analyze verify` on every unit,
// loaded from a directory of its own and never installed, and shellcheck on every script. Skipped
// where a tool is missing, except in the `estate` lane.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { GOLDEN, LIVE, walk } from "./golden.js";

const has = (tool: string): boolean => spawnSync(tool, ["--version"]).status === 0;
const files = walk(GOLDEN);
const name = (f: string): string => f.slice(GOLDEN.length + 1);

describe("systemd-analyze verify", () => {
  const dirs = [...new Set(files.filter((f) => basename(dirname(f)) === "units").map((f) => dirname(f)))];
  test.skipIf(!has("systemd-analyze") && !LIVE).each(dirs.map((d) => [name(d), d]))("%s", (_name, dir) => {
    const scratch = mkdtempSync(join(process.env.DEV_SCRATCH ?? tmpdir(), "pack-systemd-verify-"));
    try {
      // A template is verified as one instance of it.
      for (const f of readdirSync(dir)) cpSync(join(dir, f), join(scratch, f.replace("@.", "@0123abc.")));
      mkdirSync(join(scratch, "run"), { mode: 0o700 });
      // The targets every unit depends on, empty: the unit path is this directory alone, so nothing
      // installed on the machine that runs the test is read.
      mkdirSync(join(scratch, "systemd"));
      for (const target of ["basic", "sysinit"]) writeFileSync(join(scratch, "systemd", `${target}.target`), "[Unit]\nDescription=stand-in\n");
      const user = dir.includes("/workstation/");
      const units = readdirSync(scratch).filter((f) => f.startsWith("beacon-")).map((f) => join(scratch, f));
      const r = spawnSync("systemd-analyze", [user ? "--user" : "--system", "--man=no", "verify", ...units], {
        encoding: "utf8",
        env: { PATH: process.env["PATH"], HOME: scratch, XDG_RUNTIME_DIR: join(scratch, "run"), SYSTEMD_UNIT_PATH: `${scratch}:${join(scratch, "systemd")}` },
      });
      expect(r.stderr).toBe("");
      expect(r.status).toBe(0);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });
});

describe("shellcheck", () => {
  test.skipIf(!has("shellcheck") && !LIVE).each(files.filter((f) => f.endsWith(".sh")).map((f) => [name(f), f]))("%s", (_name, file) => {
    const r = spawnSync("shellcheck", ["--shell=bash", "--severity=style", file], { encoding: "utf8" });
    expect(r.stdout).toBe("");
    expect(r.status).toBe(0);
  });
});

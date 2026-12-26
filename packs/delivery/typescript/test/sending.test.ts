// What is left of a test process that is killed while a script it started still runs.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

let scratch = "";
beforeAll(() => void (scratch = mkdtempSync(join(process.env.DEV_SCRATCH ?? tmpdir(), "pack-delivery-killed-"))));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const start = (env: Readonly<Record<string, string>> = {}) =>
  Bun.spawn([process.execPath, "test", "./test/sending-killed.ts"], {
    cwd: join(import.meta.dir, ".."),
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
    env: { ...process.env, DEV_SCRATCH: scratch, ...env },
  });
const folders = (): string[] => readdirSync(scratch).sort();

/** Waits until `holds`, for at most `seconds`, and says whether it came to that. */
async function within(seconds: number, holds: () => boolean): Promise<boolean> {
  const end = Date.now() + seconds * 1000;
  while (!holds() && Date.now() < end) await Bun.sleep(50);
  return holds();
}

test.each(["SIGKILL", "SIGTERM"] as const)("a test process ended by %s leaves no process and no folder", async (signal) => {
  const mark = `killed-mark-${process.pid}-${signal}`;
  const loops = (): string[] => spawnSync("pgrep", ["-f", `SECONDS < 20.*${mark}`], { encoding: "utf8" }).stdout.split("\n").filter((l) => l !== "");
  const p = start({ SENDING_MARK: mark });
  try {
    // The two loops, and the `timeout` one of them runs under.
    expect(await within(15, () => loops().length === 3)).toBe(true);
    expect(folders()).toHaveLength(1);
  } finally {
    p.kill(signal);
  }
  await p.exited;
  expect(await within(5, () => loops().length === 0)).toBe(true);
  expect(await within(5, () => folders().length === 0)).toBe(true);
}, 30_000);

test("the next start removes a folder whose test process is gone, and no other", async () => {
  const gone = spawnSync("true").pid;
  for (const [name, owner] of [["pack-sending-gone", gone], ["pack-sending-live", process.pid], ["other-gone", gone]] as const) {
    mkdirSync(join(scratch, name));
    writeFileSync(join(scratch, name, "owner.pid"), String(owner));
  }
  mkdirSync(join(scratch, "pack-sending-unnamed"));
  expect(await start().exited).toBe(0);
  expect(await within(5, () => folders().length === 3)).toBe(true);
  expect(folders()).toEqual(["other-gone", "pack-sending-live", "pack-sending-unnamed"]);
}, 30_000);

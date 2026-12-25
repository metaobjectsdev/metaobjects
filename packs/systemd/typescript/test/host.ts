// The throwaway container whose PID 1 is systemd (host/Dockerfile), and an `ssh` that reaches it.
//
// The container gets no privilege and nothing of the host's: no --privileged, no added capability,
// no mount, private cgroups (writable inside it only), tmpfs for /run and /tmp, no published port.
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const IMAGE = "mo-systemd-host:test";

export interface Result {
  readonly status: number | null;
  readonly out: string;
}

export function run(cmd: string, args: readonly string[], options: { input?: string | undefined; cwd?: string; env?: NodeJS.ProcessEnv } = {}): Result {
  const r = spawnSync(cmd, args, { encoding: "utf8", ...options });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

export function ok(r: Result): string {
  if (r.status !== 0) throw new Error(`exit ${r.status}:\n${r.out}`);
  return r.out.trim();
}

/** Waits until every unit of the container's own systemd has started. */
export async function hostUp(container: string): Promise<void> {
  const systemctl = (...args: string[]): string => run("docker", ["exec", container, "systemctl", ...args]).out.trim();
  for (let i = 0; ; i++) {
    const state = systemctl("is-system-running");
    if (state === "running") return;
    if (i === 60) throw new Error(`the container's systemd is "${state}":\n${systemctl("--failed", "--no-pager")}`);
    await Bun.sleep(500);
  }
}

/** Builds the image and starts it as `container`, with an `ssh` in `scratch`/bin that is `docker exec` into it. The caller removes it. */
export async function startHost(container: string, scratch: string, args: readonly string[]): Promise<void> {
  // Run by its id: another checkout's run may give the tag to its own build at any moment.
  ok(run("docker", ["build", "--quiet", "--tag", IMAGE, "--iidfile", join(scratch, "image"), join(import.meta.dir, "host")]));
  const image = readFileSync(join(scratch, "image"), "utf8").trim();
  ok(
    run("docker", [
      "run", "--detach", "--name", container,
      "--cap-drop", "MKNOD", "--cap-drop", "NET_RAW", "--cgroupns", "private", "--security-opt", "writable-cgroups=true",
      "--tmpfs", "/run", "--tmpfs", "/run/lock", "--tmpfs", "/tmp", "--env", "container=docker", ...args, image,
    ]),
  );
  await hostUp(container);
  mkdirSync(join(scratch, "bin"));
  writeFileSync(join(scratch, "bin/ssh"), `#!/bin/sh\nwhile [ "$1" = -o ]; do shift 2; done\n[ "$1" = deploy@beacon-01.lighthouse.example ] || exit 64\nshift\nexec docker exec -i ${container} bash -c "$*"\n`);
  chmodSync(join(scratch, "bin/ssh"), 0o755);
}

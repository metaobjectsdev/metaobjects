// The docker CLI, called without blocking the event loop.
//
// Do not use spawnSync for this inside a test worker. Bun 1.3.14's spawnSync can miss its child's
// exit (oven-sh/bun#34069, fixed in Bun 1.4.3): the worker then spins at full CPU beside a defunct
// `docker`, no test or hook timeout fires, and the lane is held until its job is cancelled. An
// async child that never settles just fails its hook on the hook's own timeout.

import { execFile } from "node:child_process";

/** One docker CLI call; a pull of the image on first use is the slow case. */
const DOCKER_CALL_TIMEOUT_MS = 180_000;

/** Runs one docker CLI call and resolves its stdout and stderr together (`docker logs` writes
 *  the server's log to stderr); rejects on a non-zero exit or after the call timeout. */
export function docker(args: readonly string[], timeoutMs = DOCKER_CALL_TIMEOUT_MS): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile("docker", [...args], { encoding: "utf8", timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error !== null) reject(new Error(`docker ${args.join(" ")} failed: ${stderr || error.message}`));
        else resolve(`${stdout}${stderr}`);
      });
  });
}

/** The host port docker assigned to `containerPort` (`docker port` prints `127.0.0.1:<port>`). */
export async function publishedPort(name: string, containerPort: number): Promise<number> {
  const out = await docker(["port", name, `${containerPort}/tcp`]);
  const m = /:(\d+)\s*$/m.exec(out.split("\n")[0] ?? "");
  if (m === null) throw new Error(`docker port ${name} ${containerPort}/tcp printed no port: '${out}'`);
  return Number(m[1]);
}

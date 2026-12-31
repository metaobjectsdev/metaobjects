// The pre-processed copy of metaobjects.config.ts that a command writes beside the original
// while it loads. The command deletes its own copy; one that is killed leaves it behind, and
// the next command removes it. Two commands may run at once, so a copy is removed only when
// the process that wrote it is gone. The name says which process that was:
//
//   .metaobjects-config-proc-<process space>-<pid>-<random>.ts
import { createHash, randomBytes } from "node:crypto";
import { readdirSync, readlinkSync, statSync, unlinkSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";

const PREFIX = ".metaobjects-config-proc-";
const OWNED_NAME = /^\.metaobjects-config-proc-([0-9a-f]{8})-(\d+)-[0-9a-f]{8}\.ts$/;

/**
 * How old a copy must be when its process cannot be looked up. Loading a config takes seconds,
 * so a day is far past any command still using it.
 */
const UNKNOWN_OWNER_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/**
 * Where a process number means something: this machine and, on Linux, this PID namespace. Two
 * containers that share the project folder have the same numbers for different processes, and
 * may share a host name too.
 */
function processSpace(): string {
  let pidNamespace = "";
  try {
    pidNamespace = readlinkSync("/proc/self/ns/pid");
  } catch { /* not Linux: the host name alone */ }
  return createHash("sha256").update(`${hostname()}\n${pidNamespace}`).digest("hex").slice(0, 8);
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM: it runs, as another user. Only ESRCH says there is no such process.
    return (err as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

/** A new name for this process's copy. */
export function configTempName(): string {
  return `${PREFIX}${processSpace()}-${process.pid}-${randomBytes(4).toString("hex")}.ts`;
}

/** Remove the copies in `dir` that a killed command left; keep any that may still be in use. */
export function sweepConfigTemps(dir: string): void {
  const here = processSpace();
  for (const entry of readdirSync(dir)) {
    if (!entry.startsWith(PREFIX) || !entry.endsWith(".ts")) continue;
    const path = join(dir, entry);
    const [, space, pid] = OWNED_NAME.exec(entry) ?? [];
    try {
      // Written in another container, on another machine, or by a version that recorded no owner.
      const abandoned = space === here
        ? !isRunning(Number(pid))
        : Date.now() - statSync(path).mtimeMs > UNKNOWN_OWNER_MAX_AGE_MS;
      if (abandoned) unlinkSync(path);
    } catch { /* best-effort: another command removed it first */ }
  }
}

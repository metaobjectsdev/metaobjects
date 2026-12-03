// Throwaway directories: where they live and how they are removed.
//
// Bun's `rmSync(dir, { recursive: true })` has been seen failing with
// `EFAULT: bad address in system call argument` while other tests in the same process
// were also touching the filesystem (observed on Bun 1.3.x; local Bun 1.3.14). The failure
// is in the remover, not in the directory, so removal never calls it: it always walks the
// tree with readdir/unlink/rmdir. A path that is already gone is success, never an error:
// another remover may have beaten us to it.
import { mkdtempSync, readdirSync, rmdirSync, unlinkSync, lstatSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** `$DEV_SCRATCH` (RAM-backed) when set and non-empty, else the OS temp directory. */
export function scratchRoot(): string {
  const scratch = process.env.DEV_SCRATCH;
  return scratch !== undefined && scratch !== "" ? scratch : tmpdir();
}

/** A fresh, uniquely named directory under {@link scratchRoot}. */
export function makeScratchDir(prefix: string): string {
  return mkdtempSync(join(scratchRoot(), prefix));
}

const isGone = (e: unknown): boolean => (e as NodeJS.ErrnoException).code === "ENOENT";

function walkRemove(path: string): void {
  let isDir: boolean;
  try {
    isDir = lstatSync(path).isDirectory();
  } catch (e) {
    if (isGone(e)) return;
    throw e;
  }
  try {
    if (!isDir) {
      unlinkSync(path);
      return;
    }
    for (const name of readdirSync(path)) walkRemove(join(path, name));
    rmdirSync(path);
  } catch (e) {
    if (!isGone(e)) throw e;
  }
}

/** Remove a directory tree, tolerating it being absent. Never uses Bun's recursive `rmSync`. */
export function removeTree(path: string): void {
  walkRemove(path);
}

const removedAtExit = new Set<string>();

/**
 * Remove `path` when this process exits normally (the `exit` event). For state a process shares
 * across its own runs and no later process reads (runGen's gen-state for a run with no project).
 *
 * This alone does NOT keep the scratch root clean. A process killed by a signal never emits
 * `exit`, and neither does a `bun test` process, serial or `--parallel` worker (Bun 1.3.14): the
 * test runner ends without firing `exit` or `beforeExit`. Every test process that generated with
 * no project therefore left its directory behind, ~120 MiB for a codegen-ts worker, and they
 * filled a 16 GiB RAM-backed scratch root. {@link sweepDeadProcessDirs} removes those.
 */
export function removeTreeAtExit(path: string): void {
  if (removedAtExit.has(path)) return;
  if (removedAtExit.size === 0) {
    process.once("exit", () => {
      for (const p of removedAtExit) {
        try {
          removeTree(p);
        } catch {
          // An exit handler must not throw: a directory it cannot remove is left behind.
        }
      }
    });
  }
  removedAtExit.add(path);
}

/** How long a dead-looking process's directory is left alone before a sweep removes it, measured
 *  from the directory's own mtime, which moves only when a direct entry is created, removed or
 *  renamed. A partial guard for a process in another PID namespace (a container sharing the
 *  scratch root), whose live PID this process cannot see: writes deeper in its tree do not
 *  refresh that mtime. */
const SWEEP_MIN_AGE_MS = 15 * 60 * 1000;

const swept = new Set<string>();

/** True when no process with this PID exists. A PID owned by another user answers EPERM: alive. */
function processIsGone(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ESRCH";
  }
}

/**
 * Remove this user's directories `<prefix><pid>` (optionally followed by `-<anything>`) under
 * {@link scratchRoot} whose process no longer exists and that have not changed for
 * {@link SWEEP_MIN_AGE_MS}. Runs once per prefix per process; never throws. The cleanup for
 * per-process state whose owner never ran its exit handler (see {@link removeTreeAtExit}).
 */
export function sweepDeadProcessDirs(prefix: string): void {
  const root = scratchRoot();
  const key = `${root}\0${prefix}`;
  if (swept.has(key)) return;
  swept.add(key);
  let names: string[];
  try {
    names = readdirSync(root);
  } catch {
    return;
  }
  const now = Date.now();
  const uid = process.getuid?.();
  for (const name of names) {
    if (!name.startsWith(prefix)) continue;
    const m = /^(\d+)(?:-|$)/.exec(name.slice(prefix.length));
    if (m === null) continue;
    const pid = Number(m[1]);
    if (pid === process.pid || !processIsGone(pid)) continue;
    const path = join(root, name);
    try {
      const st = lstatSync(path);
      if (!st.isDirectory() || now - st.mtimeMs < SWEEP_MIN_AGE_MS) continue;
      if (uid !== undefined && st.uid !== uid) continue;
      removeTree(path);
    } catch {
      // Another sweeper got there first, or the entry belongs to someone we cannot remove.
    }
  }
}

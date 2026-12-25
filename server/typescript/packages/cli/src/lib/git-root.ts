import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * Walk up from `start` looking for `.git`; return the repo root, or undefined when `start`
 * is not inside a git working tree. (`.git` can be a file in worktrees/submodules — accept
 * either a dir or a file.)
 */
export function findGitRoot(start: string): string | undefined {
  let dir = start;
  for (;;) {
    if (existsSync(join(dir, ".git"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return undefined; // reached filesystem root
    dir = parent;
  }
}

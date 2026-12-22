import { existsSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

/** Recursively list files under `dir` as paths relative to `dir` (POSIX-ish). */
export function listFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const entry of readdirSync(d)) {
      const full = join(d, entry);
      if (statSync(full).isDirectory()) walk(full);
      else out.push(relative(dir, full));
    }
  };
  walk(dir);
  return out;
}

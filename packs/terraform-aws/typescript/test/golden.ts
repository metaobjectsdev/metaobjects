// The golden trees, for the tests that write them and the ones that read them.
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";

export const GOLDEN = join(import.meta.dir, "golden");

export function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

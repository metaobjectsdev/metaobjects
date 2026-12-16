// The golden trees and what the tests that hand them to a tool share. It imports no package, so
// the tests that run the committed scripts check the files as committed.
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";

export const GOLDEN = join(import.meta.dir, "golden");

export function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

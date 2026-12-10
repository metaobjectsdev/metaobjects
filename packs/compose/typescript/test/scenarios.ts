// The golden scenarios the tests share: each one's model and settings, and the golden tree.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type { MetaRoot } from "@metaobjectsdev/metadata";
import { ESTATE_CORPUS } from "../../../delivery/typescript/test/estate.js";
import { HARBOUR, harbour } from "./harbour.js";
import { quillhaven } from "./quillhaven.js";

export const GOLDEN = join(import.meta.dir, "golden");
export function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

export const settingsOf = (setup: string): string => readFileSync(join(ESTATE_CORPUS, "setups", setup, "settings.json"), "utf8");

export const SCENARIOS: Record<string, { model: () => Promise<MetaRoot>; settings: () => string }> = {
  "quillhaven-b": { model: quillhaven, settings: () => settingsOf("b") },
  "quillhaven-c": { model: quillhaven, settings: () => settingsOf("c") },
  harbour: { model: () => harbour(), settings: () => readFileSync(join(HARBOUR, "settings.json"), "utf8") },
};


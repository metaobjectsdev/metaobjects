// The golden scenarios the tests share: each one's model and settings, and the golden tree.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { MetaRoot } from "@metaobjectsdev/metadata";
import { ESTATE_CORPUS } from "../../../delivery/typescript/test/estate.js";
import { HARBOUR, PILOT, harbour, harbourTrial, pilot } from "./harbour.js";
import { quillhaven } from "./quillhaven.js";

export const settingsOf = (setup: string): string => readFileSync(join(ESTATE_CORPUS, "setups", setup, "settings.json"), "utf8");

export const SCENARIOS: Record<string, { model: () => Promise<MetaRoot>; settings: () => string }> = {
  "quillhaven-b": { model: quillhaven, settings: () => settingsOf("b") },
  "quillhaven-c": { model: quillhaven, settings: () => settingsOf("c") },
  "harbour-trial": { model: () => harbourTrial(), settings: () => readFileSync(join(HARBOUR, "settings.json"), "utf8") },
  pilot: { model: () => pilot(), settings: () => readFileSync(join(PILOT, "settings.json"), "utf8") },
  harbour: { model: () => harbour(), settings: () => readFileSync(join(HARBOUR, "settings.json"), "utf8") },
};


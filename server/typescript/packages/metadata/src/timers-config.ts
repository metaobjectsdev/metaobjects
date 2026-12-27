// Generated-code timers setting: `timers` in `.metaobjects/config.json`, carried on the loaded
// root beside `api` and read through `timersGenerateOf`. Nothing about timers is metadata: absent
// or `{ "generate": false }` means off, and off leaves generated code byte-identical.

import type { MetaData } from "./shared/meta-data.js";

/** The `timers` block in `.metaobjects/config.json`. */
export const CONFIG_KEY_TIMERS = "timers";
/** The key inside `timers` that enables timing calls in generated code. */
export const TIMERS_KEY_GENERATE = "generate";

/** Project setting for timers in generated code. */
export interface TimersConfig {
  readonly generate: boolean;
}

/** Default when `timers` is absent from `.metaobjects/config.json`: off. */
export const DEFAULT_TIMERS_CONFIG: TimersConfig = { generate: false };

/** True only when the tree `node` belongs to sets `timers.generate: true`. */
export function timersGenerateOf(node: MetaData): boolean {
  return (node.root() as { timers?: TimersConfig | undefined }).timers?.generate === true;
}

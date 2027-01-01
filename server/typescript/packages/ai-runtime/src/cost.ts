import type { LlmUsage } from "./client.js";

/**
 * Maps (model, usage) to an integer cost. The unit depends on the dep it is passed
 * as: `deps.cost` takes USD minor units (cents, the field.currency wire contract);
 * `deps.costMicros` takes USD millionths and is preferred, since it keeps sub-cent
 * costs. Returns null when unknown — never throws. The library ships NO rate table
 * (ADR-0024); adopters supply their own CostFn from their LLM library's usage and
 * their own rates.
 */
export type CostFn = (model: string, usage: LlmUsage | undefined) => number | null;

// Reference batching and `choice` group formatting (§7.4, build 11).
//
// Reads referenced target records in batches via `filter[<pk>][in]=...` up to
// `MAX_REFERENCE_BATCH_SIZE` (100 — the list API contract's `DEFAULT_MAX_IN_LIST` cap),
// never one request per row. When a reader may not read the target (401/403) or a fetch
// fails, the batch settles empty so the UI falls back to displaying the raw id.

import type { JsonNames } from "@metaobjectsdev/metadata/json-names";
import type { EntityFetcher } from "../fetcher.js";
import { buildFilterQs } from "../filter-qs.js";
import { jsonFetcher } from "../json-fetcher.js";
import { formatFieldValue, type FormatFieldValueOptions } from "../format-value.js";
import type { KeyPrimitive } from "./place.js";

/** Maximum number of ids per `filter[<pk>][in]` request (matches `DEFAULT_MAX_IN_LIST`). */
export const MAX_REFERENCE_BATCH_SIZE = 100;

/** One field entry of a target object's `choice` group. */
export interface ChoiceEntrySpec {
  readonly key: string;
  readonly field: string;
  readonly view: string;
  readonly currency?: FormatFieldValueOptions | undefined;
}

/** Static metadata describing a reference field's target entity and `choice` group. */
export interface ReferenceTargetSpec {
  readonly entity: string;
  readonly path: string;
  readonly pkField: string;
  readonly choice: readonly ChoiceEntrySpec[];
  /** The target list route's row cap, when the server configures one. */
  readonly maxLimit?: number | undefined;
  /** The target's names table, when a field of it has a JSON name of its own. */
  readonly jsonNames?: JsonNames | undefined;
}

/**
 * Deduplicate non-null primitive reference ids (preserving first-seen order) and split
 * them into chunks of at most `maxBatch` (default 100).
 */
export function chunkReferenceIds(
  ids: readonly unknown[],
  maxBatch: number = MAX_REFERENCE_BATCH_SIZE,
): KeyPrimitive[][] {
  const cap = Math.max(1, Math.min(maxBatch, MAX_REFERENCE_BATCH_SIZE));
  const unique: KeyPrimitive[] = [];
  const seen = new Set<string>();
  for (const raw of ids) {
    if (raw === null || raw === undefined) continue;
    if (typeof raw !== "string" && typeof raw !== "number") continue;
    const key = String(raw);
    if (key.length === 0 || seen.has(key)) continue;
    seen.add(key);
    unique.push(raw);
  }
  const chunks: KeyPrimitive[][] = [];
  for (let i = 0; i < unique.length; i += cap) {
    chunks.push(unique.slice(i, i + cap));
  }
  return chunks;
}

/**
 * Build the entity-relative URL for one batched reference lookup:
 * `<targetPath>?filter[<pkField>][in]=<id1>,<id2>,...&limit=<N>`.
 */
export function buildReferenceBatchUrl(
  targetPath: string,
  pkField: string,
  ids: readonly KeyPrimitive[],
  jsonNames?: JsonNames | undefined,
): string {
  const qs = buildFilterQs({
    [pkField]: { in: ids.map(String).join(",") },
    limit: ids.length,
  }, undefined, jsonNames);
  return `${targetPath}?${qs}`;
}

function extractRows(payload: unknown): readonly Readonly<Record<string, unknown>>[] {
  if (Array.isArray(payload)) {
    return payload as readonly Readonly<Record<string, unknown>>[];
  }
  if (
    typeof payload === "object" &&
    payload !== null &&
    Array.isArray((payload as { rows?: unknown }).rows)
  ) {
    return (payload as { rows: readonly Readonly<Record<string, unknown>>[] }).rows;
  }
  return [];
}

/**
 * Fetch referenced target rows in chunks of at most `maxBatch` (default 100) using
 * `filter[<pk>][in]`. Returns a map keyed by `String(row[pkField])`.
 *
 * Refused (401/403) or failed target requests settle cleanly with no entries for that
 * chunk so callers fall back to showing the raw id.
 */
export async function fetchReferenceRows(
  fetcher: EntityFetcher,
  target: Pick<ReferenceTargetSpec, "path" | "pkField" | "maxLimit" | "jsonNames">,
  ids: readonly unknown[],
  maxBatch: number = MAX_REFERENCE_BATCH_SIZE,
): Promise<ReadonlyMap<string, Readonly<Record<string, unknown>>>> {
  const chunks = chunkReferenceIds(ids, Math.min(maxBatch, target.maxLimit ?? maxBatch));
  const out = new Map<string, Readonly<Record<string, unknown>>>();
  if (chunks.length === 0) return out;

  const read = jsonFetcher(fetcher, target.jsonNames);
  const settled = await Promise.allSettled(
    chunks.map((chunk) => read<unknown>(buildReferenceBatchUrl(target.path, target.pkField, chunk, target.jsonNames))),
  );
  for (const res of settled) {
    if (res.status !== "fulfilled") continue;
    for (const row of extractRows(res.value)) {
      const pk = row[target.pkField];
      if (pk !== null && pk !== undefined) {
        out.set(String(pk), row);
      }
    }
  }
  return out;
}

/** Format a target row as plain text using its `choice` group entries. */
export function formatChoiceValue(
  row: Readonly<Record<string, unknown>>,
  choice: readonly ChoiceEntrySpec[],
): string {
  const parts: string[] = [];
  for (const entry of choice) {
    const formatted = formatFieldValue(entry.view, row[entry.field], entry.currency);
    if (formatted.text.length > 0) parts.push(formatted.text);
  }
  return parts.join(" ");
}

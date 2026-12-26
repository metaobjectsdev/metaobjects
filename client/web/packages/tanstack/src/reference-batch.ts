// Batched reference resolution for `<EntityGrid>` columns carrying `meta.reference`.
//
// Collects all unique non-null reference ids across the currently rendered page of rows
// and fetches target rows via `filter[<pk>][in]=...` in chunks of at most 100 (never one
// request per row). When the reader may not read the target (401/403) or no fetcher is
// mounted, returns `undefined` so the grid cell falls back to displaying the raw id.

import { useEffect, useMemo, useRef, useState } from "react";
import {
  MAX_REFERENCE_BATCH_SIZE,
  chunkReferenceIds,
  fetchReferenceRows,
  joinBaseUrl,
  type EntityFetcher,
  type KeyPrimitive,
  type ReferenceTargetSpec,
  type ScreensConfig,
} from "@metaobjectsdev/runtime-web";
import { useOptionalEntityPathFetcher } from "./entity-fetcher.js";

export interface GridReferenceColumn {
  readonly accessorKey: string;
  readonly reference: ReferenceTargetSpec;
}

export type GridReferenceLookup = (
  targetPath: string,
  id: unknown,
) => Readonly<Record<string, unknown>> | undefined;

export function useResolvedGridFetcher(
  screens?: ScreensConfig<any> | undefined,
): EntityFetcher | undefined {
  const ctxFetcher = useOptionalEntityPathFetcher();
  const rawFetcher = screens?.fetcher;
  const baseUrl = screens?.baseUrl;

  return useMemo<EntityFetcher | undefined>(() => {
    if (ctxFetcher !== undefined) return ctxFetcher;
    if (rawFetcher !== undefined) {
      return (<T,>(path: string, init?: RequestInit) =>
        rawFetcher<T>(joinBaseUrl(baseUrl, path), init)) as EntityFetcher;
    }
    return undefined;
  }, [ctxFetcher, rawFetcher, baseUrl]);
}

export function useGridReferenceLookup<T extends object>(
  refColumns: readonly GridReferenceColumn[],
  rows: readonly T[],
  screens?: ScreensConfig<any> | undefined,
): GridReferenceLookup {
  const fetcher = useResolvedGridFetcher(screens);
  const [rowsByKey, setRowsByKey] = useState<ReadonlyMap<string, Readonly<Record<string, unknown>>>>(
    () => new Map(),
  );
  const askedRef = useRef<Set<string>>(new Set());

  const grouped = useMemo(() => {
    if (refColumns.length === 0 || rows.length === 0) {
      return { normalized: [] as Array<{ target: ReferenceTargetSpec; ids: KeyPrimitive[] }>, signature: "" };
    }
    const byTarget = new Map<string, { target: ReferenceTargetSpec; rawIds: unknown[] }>();
    for (const col of refColumns) {
      const mapKey = `${col.reference.path}\0${col.reference.pkField}`;
      let entry = byTarget.get(mapKey);
      if (entry === undefined) {
        entry = { target: col.reference, rawIds: [] };
        byTarget.set(mapKey, entry);
      }
      for (const row of rows) {
        entry.rawIds.push((row as Record<string, unknown>)[col.accessorKey]);
      }
    }
    const normalized: Array<{ mapKey: string; target: ReferenceTargetSpec; ids: KeyPrimitive[] }> = [];
    for (const [mapKey, entry] of byTarget) {
      const ids = chunkReferenceIds(entry.rawIds, MAX_REFERENCE_BATCH_SIZE).flat();
      if (ids.length > 0) normalized.push({ mapKey, target: entry.target, ids });
    }
    normalized.sort((a, b) => (a.mapKey < b.mapKey ? -1 : a.mapKey > b.mapKey ? 1 : 0));
    const signature = normalized
      .map((g) => `${g.mapKey}:${g.ids.map(String).sort().join(",")}`)
      .join("|");
    return { normalized, signature };
  }, [refColumns, rows]);

  useEffect(() => {
    if (fetcher === undefined || grouped.normalized.length === 0) return;
    const pending: Array<{ target: ReferenceTargetSpec; missing: KeyPrimitive[] }> = [];
    for (const item of grouped.normalized) {
      const missing: KeyPrimitive[] = [];
      for (const id of item.ids) {
        const key = `${item.target.path}\0${String(id)}`;
        if (!askedRef.current.has(key)) {
          askedRef.current.add(key);
          missing.push(id);
        }
      }
      if (missing.length > 0) pending.push({ target: item.target, missing });
    }
    if (pending.length === 0) return;

    Promise.all(
      pending.map(async ({ target, missing }) => ({
        path: target.path,
        rows: await fetchReferenceRows(fetcher, target, missing, MAX_REFERENCE_BATCH_SIZE),
      })),
    ).then((batches) => {
      batches.forEach((b, i) => {
        for (const id of pending[i]!.missing) {
          if (!b.rows.has(String(id))) askedRef.current.delete(`${b.path}\0${String(id)}`);
        }
      });
      if (!batches.some((b) => b.rows.size > 0)) return;
      setRowsByKey((prev) => {
        const next = new Map(prev);
        for (const b of batches) {
          for (const [id, row] of b.rows) {
            next.set(`${b.path}\0${id}`, row);
          }
        }
        return next;
      });
    });
  }, [fetcher, grouped.signature]);

  return useMemo<GridReferenceLookup>(
    () => (targetPath, id) => {
      if (id === null || id === undefined) return undefined;
      return rowsByKey.get(`${targetPath}\0${String(id)}`);
    },
    [rowsByKey],
  );
}

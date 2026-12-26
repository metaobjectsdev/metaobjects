// Pure data hook backing generated `<Entity>List` components (and standalone list data hooks).
//
// Reads transport from `<EntityFetcherProvider>`, `<ScreensProvider>`, or a configured
// `screens` module, owns controlled `{ sorting, pagination, columnFilters, search }` state,
// merges an optional `filter` prop, and reports `PartState<Row[]>`. Draws nothing.

import { useCallback, useEffect, useMemo, useState } from "react";
import type {
  ColumnFiltersState,
  OnChangeFn,
  PaginationState,
  SortingState,
} from "@tanstack/react-table";
import {
  NO_FETCHER_MESSAGE,
  buildFilterQs,
  partStateFromError,
  type PartState,
  type ScreensConfig,
} from "@metaobjectsdev/runtime-web";
import { useResolvedGridFetcher } from "./reference-batch.js";

export interface UseEntityListDataOptions<Filter = Record<string, unknown>> {
  readonly path: string;
  readonly filter?: Filter | undefined;
  readonly presetFilter?: Readonly<Record<string, unknown>> | undefined;
  readonly pageSize?: number | undefined;
  readonly defaultSort?: { readonly field: string; readonly order: "asc" | "desc" } | undefined;
  readonly screens?: ScreensConfig<any> | undefined;
  readonly enabled?: boolean | undefined;
}

export interface UseEntityListDataResult<Row> {
  readonly data: Row[];
  readonly rowCount: number;
  readonly state: {
    readonly sorting: SortingState;
    readonly pagination: PaginationState;
    readonly columnFilters: ColumnFiltersState;
  };
  readonly onSortingChange: OnChangeFn<SortingState>;
  readonly onPaginationChange: OnChangeFn<PaginationState>;
  readonly onColumnFiltersChange: OnChangeFn<ColumnFiltersState>;
  readonly search: string;
  readonly onSearchChange: (value: string) => void;
  readonly isLoading: boolean;
  readonly error: Error | null;
  readonly partState: PartState<readonly Row[]>;
  readonly refetch: () => void;
}

function unpackRows<Row>(payload: unknown): { rows: Row[]; total: number } {
  if (Array.isArray(payload)) {
    return { rows: payload as Row[], total: payload.length };
  }
  if (typeof payload === "object" && payload !== null) {
    const rec = payload as { rows?: unknown; total?: unknown };
    if (Array.isArray(rec.rows)) {
      return {
        rows: rec.rows as Row[],
        total: typeof rec.total === "number" ? rec.total : rec.rows.length,
      };
    }
  }
  return { rows: [], total: 0 };
}

export function useEntityListData<Row = Record<string, unknown>, Filter = Record<string, unknown>>(
  opts: UseEntityListDataOptions<Filter>,
): UseEntityListDataResult<Row> {
  const fetcher = useResolvedGridFetcher(opts.screens);
  const initialPageSize = opts.pageSize ?? 25;
  const [sorting, setSorting] = useState<SortingState>(() =>
    opts.defaultSort ? [{ id: opts.defaultSort.field, desc: opts.defaultSort.order === "desc" }] : [],
  );
  const [pagination, setPagination] = useState<PaginationState>({ pageIndex: 0, pageSize: initialPageSize });
  const [columnFilters, setColumnFilters] = useState<ColumnFiltersState>([]);
  const [search, setSearch] = useState<string>("");
  const [reloadTick, setReloadTick] = useState(0);
  const [result, setResult] = useState<{ partState: PartState<readonly Row[]>; total: number }>({
    partState: { status: "reading" },
    total: 0,
  });

  const filterKey = JSON.stringify(opts.filter ?? null);
  const presetKey = JSON.stringify(opts.presetFilter ?? null);

  const resultSetKey = JSON.stringify([presetKey, filterKey, sorting, columnFilters, search]);
  const [pagedKey, setPagedKey] = useState(resultSetKey);
  if (pagedKey !== resultSetKey) {
    setPagedKey(resultSetKey);
    setPagination((prev) => ({ ...prev, pageIndex: 0 }));
  }

  const qs = useMemo(() => {
    const filterObj: Record<string, unknown> = { ...(opts.presetFilter ?? {}) };
    for (const f of columnFilters) {
      filterObj[f.id.split(".")[0] ?? f.id] = f.value as unknown;
    }
    for (const [key, value] of Object.entries((opts.filter ?? {}) as Record<string, unknown>)) {
      if (value !== undefined) filterObj[key] = value;
    }
    const sortEntry = sorting[0];
    const sortField = sortEntry ? (sortEntry.id.split(".")[0] ?? sortEntry.id) : undefined;
    const sort = sortEntry && sortField ? `${sortField}:${sortEntry.desc ? "desc" : "asc"}` : undefined;
    return buildFilterQs({
      ...filterObj,
      ...(sort !== undefined ? { sort } : {}),
      limit: pagination.pageSize,
      offset: pagination.pageIndex * pagination.pageSize,
      ...(search !== "" ? { search } : {}),
      withCount: 1,
    });
  }, [presetKey, filterKey, sorting, pagination, columnFilters, search]);

  const enabled = opts.enabled !== false && fetcher !== undefined;

  useEffect(() => {
    if (!enabled || fetcher === undefined) return;
    let cancelled = false;
    setResult((prev) => ({ partState: { status: "reading", ...(prev.partState.status === "ready" ? { data: prev.partState.data } : {}) }, total: prev.total }));
    fetcher<unknown>(`${opts.path}?${qs}`).then(
      (payload) => {
        if (cancelled) return;
        const { rows, total } = unpackRows<Row>(payload);
        setResult({ partState: { status: "ready", data: rows }, total });
      },
      (err) => {
        if (cancelled) return;
        setResult({ partState: partStateFromError(err), total: 0 });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [enabled, fetcher, opts.path, qs, reloadTick]);

  const refetch = useCallback(() => {
    setReloadTick((n) => n + 1);
  }, []);

  const partState: PartState<readonly Row[]> = opts.enabled !== false && fetcher === undefined
    ? { status: "failed", error: new Error(NO_FETCHER_MESSAGE), message: NO_FETCHER_MESSAGE }
    : result.partState;
  const data = partState.status === "ready"
    ? (partState.data as Row[])
    : partState.status === "reading" && partState.data !== undefined
      ? (partState.data as Row[])
      : [];
  const error =
    partState.status === "failed"
      ? partState.error
      : partState.status === "refused" || partState.status === "gone"
        ? new Error(partState.message ?? partState.code ?? partState.status)
        : null;

  return {
    data,
    rowCount: result.total,
    state: { sorting, pagination, columnFilters },
    onSortingChange: setSorting,
    onPaginationChange: setPagination,
    onColumnFiltersChange: setColumnFilters,
    search,
    onSearchChange: setSearch,
    isLoading: partState.status === "reading",
    error,
    partState,
    refetch,
  };
}

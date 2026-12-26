// Pure data hook backing generated `<Entity>List` components (and standalone list data hooks).
//
// Reads transport from `<EntityFetcherProvider>`, `<ScreensProvider>`, or a configured
// `screens` module, owns the list's whole `GridState` (sort, column filters, search, page or
// cursor, page size, hidden and reordered columns, selection), keeps it in the screens file's
// adapter when there is one, and reports `PartState<Row[]>`. Draws nothing.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  ColumnFiltersState,
  OnChangeFn,
  PaginationState,
  SortingState,
} from "@tanstack/react-table";
import {
  NO_FETCHER_MESSAGE,
  buildFilterQs,
  createGridState,
  encodeRecordKey,
  gridFiltersToListFilter,
  partStateFromError,
  type GridExportFormat,
  type GridPagingMode,
  type GridSortKey,
  type GridState,
  type GridStateAdapter,
  type KeyPrimitive,
  type PartState,
  type RecordKey,
  type ScreensConfig,
  type UiGridControls,
  type UiGridPaging,
} from "@metaobjectsdev/runtime-web";
import { useResolvedGridFetcher } from "./reference-batch.js";
import { saveExport } from "./save-export.js";
import { useOptionalScreens } from "./screens-context.js";
import { useSettled } from "./use-settled.js";

/** The list request takes at most this many sort keys. */
export const MAX_SORT_KEYS = 3;

const DEFAULT_PAGE_SIZE = 25;
const DEFAULT_PAGE_SIZES: readonly number[] = [10, 25, 50, 100];

/** How a list orders text. The server takes the case only on the fields named here. */
export interface ListTextSort {
  readonly case: "insensitive" | "sensitive";
  readonly fields: readonly string[];
}

export interface UseEntityListDataOptions<Filter = Record<string, unknown>> {
  readonly path: string;
  readonly filter?: Filter | undefined;
  readonly presetFilter?: Readonly<Record<string, unknown>> | undefined;
  readonly pageSize?: number | undefined;
  /** The list route's row cap, when the server configures one: no page asks for more. */
  readonly maxLimit?: number | undefined;
  readonly defaultSort?: { readonly field: string; readonly order: "asc" | "desc" } | undefined;
  readonly textSort?: ListTextSort | undefined;
  readonly screens?: ScreensConfig<any> | undefined;
  readonly enabled?: boolean | undefined;
  /** Way of paging; default the screens file's `grid.paging`, else `"count"`. */
  readonly paging?: GridPagingMode | undefined;
  /** The fields of the row's key. Without them there is no selection and no paging by cursor. */
  readonly keyFields?: readonly string[] | undefined;
  /** Offer row selection. */
  readonly selectable?: boolean | undefined;
  /** What the state adapter files this list under; default `path`. */
  readonly gridKey?: string | undefined;
  /** Where the state is kept; default the screens file's `grid.state`. `false` keeps it in memory. */
  readonly gridState?: GridStateAdapter | false | undefined;
  /** Read again when this changes. */
  readonly refresh?: string | number | undefined;
}

export interface UseEntityListDataResult<Row> {
  readonly data: Row[];
  /** Total rows matching. A list that pages without a count reports what it knows so far: the
   *  rows up to this page, plus one when there are more. */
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
  /** Column filters, paging, selection and column choice, for a grid or for cards. */
  readonly controls: UiGridControls<Row & object>;
  /** The selected rows' keys, over all pages. */
  readonly selection: readonly RecordKey[];
  /** Save every row matching the current filters, in the current order, as a file. The
   *  application's own fetcher asks for it, so its headers are sent. */
  readonly download: (format: GridExportFormat) => Promise<void>;
}

/** The field a column entry reads: `id.link` draws the field `id`. */
export function entryField(entry: string): string {
  return entry.split(".")[0] ?? entry;
}

/** A row's key: the value of a single key field, an object of a key over several fields. */
export function rowKeyOf(row: object, keyFields: readonly string[] | undefined): RecordKey | undefined {
  if (keyFields === undefined || keyFields.length === 0) return undefined;
  const rec = row as Record<string, unknown>;
  const parts: Record<string, KeyPrimitive> = {};
  for (const field of keyFields) {
    const v = rec[field];
    if (typeof v !== "string" && typeof v !== "number") return undefined;
    parts[field] = v;
  }
  return keyFields.length === 1 ? parts[keyFields[0]!] : parts;
}

interface ListPage<Row> {
  readonly rows: Row[];
  readonly total?: number | undefined;
  readonly more?: boolean | undefined;
  readonly next?: string | undefined;
}

function unpackPage<Row>(payload: unknown): ListPage<Row> {
  if (Array.isArray(payload)) return { rows: payload as Row[], total: payload.length };
  const rec = (typeof payload === "object" && payload !== null ? payload : {}) as Record<string, unknown>;
  if (!Array.isArray(rec.rows)) return { rows: [], total: 0 };
  return {
    rows: rec.rows as Row[],
    ...(typeof rec.total === "number" ? { total: rec.total } : {}),
    ...(typeof rec.more === "boolean" ? { more: rec.more } : {}),
    ...(typeof rec.next === "string" && rec.next !== "" ? { next: rec.next } : {}),
  };
}

function resolveUpdate<T>(update: T | ((prev: T) => T), prev: T): T {
  return typeof update === "function" ? (update as (prev: T) => T)(prev) : update;
}

function sortKeysOf(sorting: SortingState): GridSortKey[] {
  const out: GridSortKey[] = [];
  for (const s of sorting) {
    const field = entryField(s.id);
    // Two entries may draw one field; the server refuses a field named twice.
    if (out.some((k) => k.field === field)) continue;
    out.push({ field, order: s.desc ? "desc" : "asc" });
  }
  return out.slice(0, MAX_SORT_KEYS);
}

/** Rows must satisfy the application's filter AND every column filter, also on the same field. */
function combineFilters(
  base: Readonly<Record<string, unknown>>,
  columnFilters: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const columns = gridFiltersToListFilter(columnFilters);
  const clash = Object.keys(columns).some((field) => base[field] !== undefined);
  return clash ? { and: [base, columns] } : { ...base, ...columns };
}

export function useEntityListData<Row = Record<string, unknown>, Filter = Record<string, unknown>>(
  opts: UseEntityListDataOptions<Filter>,
): UseEntityListDataResult<Row> {
  const mounted = useOptionalScreens();
  const screens = opts.screens ?? mounted;
  const fetcher = useResolvedGridFetcher(screens);
  const gridConfig = screens?.grid;
  const adapter = opts.gridState === false ? undefined : (opts.gridState ?? gridConfig?.state);
  const gridKey = opts.gridKey ?? opts.path;
  const keyFields = opts.keyFields;
  const hasKey = keyFields !== undefined && keyFields.length > 0;
  const askedMode = opts.paging ?? gridConfig?.paging ?? "count";
  // A cursor needs the key as the last sort key; a list without one pages without a count.
  const mode: GridPagingMode = askedMode === "cursor" && !hasKey ? "more" : askedMode;
  const initialPageSize = opts.pageSize ?? gridConfig?.defaultPageSize ?? DEFAULT_PAGE_SIZE;

  const [grid, setGrid] = useState<GridState>(() => {
    const stored = adapter?.read(gridKey);
    const sort = stored !== undefined && stored.sort.length > 0
      ? stored.sort.slice(0, MAX_SORT_KEYS)
      : opts.defaultSort ? [{ field: opts.defaultSort.field, order: opts.defaultSort.order }] : [];
    return createGridState({
      ...stored,
      sort,
      pageSize: stored?.pageSize ?? initialPageSize,
      // A page number means nothing to a cursor list, and a cursor nothing to the others.
      ...(mode === "cursor" ? { page: undefined } : { cursor: undefined }),
      selection: [],
    });
  });
  const [cursorTrail, setCursorTrail] = useState<readonly (string | undefined)[]>([]);
  const [reloadTick, setReloadTick] = useState(0);
  const [result, setResult] = useState<{ partState: PartState<readonly Row[]>; page: ListPage<Row> | undefined }>({
    partState: { status: "reading" },
    page: undefined,
  });

  const maxLimit = opts.maxLimit ?? Number.POSITIVE_INFINITY;
  const pageSize = Math.min(grid.pageSize ?? initialPageSize, maxLimit);
  const page = grid.page ?? 1;
  const search = grid.search ?? "";
  const { search: sentSearch, filters: sentFilters } = useSettled({ search, filters: grid.filters });

  const patch = useCallback((change: Partial<GridState> | ((prev: GridState) => Partial<GridState>)) => {
    setGrid((prev) => createGridState({ ...prev, ...(typeof change === "function" ? change(prev) : change) }));
  }, []);
  const firstPage = useCallback(() => {
    patch({ page: undefined, cursor: undefined });
    setCursorTrail([]);
  }, [patch]);

  const filterKey = JSON.stringify([opts.presetFilter ?? null, opts.filter ?? null]);
  const matchKey = JSON.stringify([filterKey, sentFilters, sentSearch]);
  const orderKey = JSON.stringify([grid.sort, pageSize]);
  const [seen, setSeen] = useState({ matchKey, orderKey });
  if (seen.matchKey !== matchKey || seen.orderKey !== orderKey) {
    setSeen({ matchKey, orderKey });
    firstPage();
    // A selected row that no longer matches must not be acted on unseen.
    if (seen.matchKey !== matchKey && grid.selection.length > 0) patch({ selection: [] });
  }

  const textSort = opts.textSort;
  const textSortKey = JSON.stringify(textSort ?? null);
  const matching = useMemo(() => {
    const base: Record<string, unknown> = { ...(opts.presetFilter ?? {}) };
    for (const [key, value] of Object.entries((opts.filter ?? {}) as Record<string, unknown>)) {
      if (value !== undefined) base[key] = value;
    }
    return {
      ...combineFilters(base, sentFilters),
      ...(grid.sort.length > 0
        ? {
            sort: grid.sort
              .map((s) => `${s.field}:${s.order}${textSort?.fields.includes(s.field) ? `:${textSort.case}` : ""}`)
              .join(","),
          }
        : {}),
      ...(sentSearch !== "" ? { search: sentSearch } : {}),
    };
    // Keys stand for the filter objects, which a caller may build anew on every render.
  }, [matchKey, grid.sort, textSortKey]);

  const cursor = grid.cursor;
  const qs = useMemo(
    () =>
      buildFilterQs({
        ...matching,
        limit: pageSize,
        ...(mode === "cursor"
          ? { withNext: true, ...(cursor !== undefined ? { after: cursor } : {}) }
          : { offset: (page - 1) * pageSize, ...(mode === "more" ? { withMore: true } : { withCount: 1 }) }),
      }),
    [matching, mode, pageSize, page, cursor],
  );

  // The adapter holds what a person would want back, which a selection is not.
  const kept = JSON.stringify({ ...grid, search: sentSearch, filters: sentFilters, selection: [] });
  const keptRef = useRef(kept);
  useEffect(() => {
    if (adapter === undefined || keptRef.current === kept) return;
    keptRef.current = kept;
    adapter.write(gridKey, createGridState(JSON.parse(kept) as GridState));
  }, [adapter, gridKey, kept]);

  const enabled = opts.enabled !== false && fetcher !== undefined;

  useEffect(() => {
    if (!enabled || fetcher === undefined) return;
    let cancelled = false;
    setResult((prev) => ({
      partState: { status: "reading", ...(prev.page !== undefined ? { data: prev.page.rows } : {}) },
      page: prev.page,
    }));
    fetcher<unknown>(`${opts.path}?${qs}`).then(
      (payload) => {
        if (cancelled) return;
        const got = unpackPage<Row>(payload);
        setResult({ partState: { status: "ready", data: got.rows }, page: got });
      },
      (err) => {
        if (cancelled) return;
        setResult({ partState: partStateFromError(err), page: undefined });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [enabled, fetcher, opts.path, qs, reloadTick, opts.refresh]);

  const refetch = useCallback(() => {
    setReloadTick((n) => n + 1);
  }, []);

  const total = mode === "count" ? result.page?.total : undefined;
  const pageCount = total === undefined ? undefined : Math.max(1, Math.ceil(total / pageSize));

  // The last rows of the last page were deleted, or an old address names a page that is gone.
  const beyondEnd = result.partState.status === "ready" && pageCount !== undefined && page > pageCount;
  useEffect(() => {
    if (beyondEnd) patch({ page: pageCount });
  }, [beyondEnd, pageCount, patch]);

  const paging = useMemo<UiGridPaging>(() => {
    const next = result.page?.next;
    const configured = (gridConfig?.pageSizes ?? DEFAULT_PAGE_SIZES).filter((n) => n <= maxLimit);
    const pageSizes = configured.includes(pageSize)
      ? configured
      : [...configured, pageSize].sort((a, b) => a - b);
    const goTo = (n: number): void => patch({ page: Math.min(Math.max(1, Math.trunc(n)), pageCount ?? n) });
    const common = { mode, pageSize, pageSizes, first: firstPage, setPageSize: (n: number) => patch({ pageSize: n }) };
    if (mode === "cursor") {
      return {
        ...common,
        hasPrevious: cursor !== undefined,
        hasNext: next !== undefined,
        // A list opened at a cursor (from its address) has no trail: back is the first page.
        previous: () => {
          patch({ cursor: cursorTrail[cursorTrail.length - 1] });
          setCursorTrail(cursorTrail.slice(0, -1));
        },
        next: () => {
          if (next === undefined) return;
          setCursorTrail([...cursorTrail, cursor]);
          patch({ cursor: next });
        },
      };
    }
    return {
      ...common,
      page,
      ...(pageCount !== undefined
        ? { pageCount, total, last: () => goTo(pageCount), goTo }
        : {}),
      hasPrevious: page > 1,
      hasNext: pageCount !== undefined ? page < pageCount : result.page?.more === true,
      previous: () => goTo(page - 1),
      next: () => goTo(page + 1),
    };
  }, [mode, pageSize, maxLimit, page, cursor, cursorTrail, pageCount, total, result.page, gridConfig, patch, firstPage]);

  const selectable = opts.selectable === true && hasKey;
  const keyFieldsKey = keyFields?.join(",");
  const selection = useMemo(() => {
    if (!selectable) return undefined;
    const chosen = new Set(grid.selection.map(encodeRecordKey));
    return {
      count: grid.selection.length,
      isSelected: (row: object) => {
        const key = rowKeyOf(row, keyFields);
        return key !== undefined && chosen.has(encodeRecordKey(key));
      },
      setSelected: (rows: readonly object[], selected: boolean) =>
        patch((prev) => {
          const next = new Map(prev.selection.map((k) => [encodeRecordKey(k), k]));
          for (const row of rows) {
            const key = rowKeyOf(row, keyFields);
            if (key === undefined) continue;
            if (selected) next.set(encodeRecordKey(key), key);
            else next.delete(encodeRecordKey(key));
          }
          return { selection: [...next.values()] };
        }),
      clear: () => patch({ selection: [] }),
    };
  }, [selectable, keyFieldsKey, grid.selection, patch]);

  const controls = useMemo<UiGridControls<Row & object>>(
    () => ({
      filters: grid.filters,
      setFilter: (field, value) =>
        patch((prev) => {
          const filters: Record<string, unknown> = { ...prev.filters };
          if (value === undefined) delete filters[field];
          else filters[field] = value;
          return { filters };
        }),
      clearFilters: () => patch({ filters: {} }),
      hiddenColumns: grid.hiddenColumns,
      columnOrder: grid.columnOrder,
      setHiddenColumns: (hiddenColumns) => patch({ hiddenColumns }),
      setColumnOrder: (columnOrder) => patch({ columnOrder }),
      paging,
      selection,
    }),
    [grid.filters, grid.hiddenColumns, grid.columnOrder, paging, selection, patch],
  );

  const sorting = useMemo<SortingState>(
    () => grid.sort.map((s) => ({ id: s.field, desc: s.order === "desc" })),
    [grid.sort],
  );
  const pagination = useMemo<PaginationState>(() => ({ pageIndex: page - 1, pageSize }), [page, pageSize]);
  const columnFilters = useMemo<ColumnFiltersState>(
    () => Object.entries(grid.filters).map(([id, value]) => ({ id, value })),
    [grid.filters],
  );

  const onSortingChange = useCallback<OnChangeFn<SortingState>>(
    (update) =>
      patch((prev) => ({
        sort: sortKeysOf(resolveUpdate(update, prev.sort.map((s) => ({ id: s.field, desc: s.order === "desc" })))),
      })),
    [patch],
  );
  const onPaginationChange = useCallback<OnChangeFn<PaginationState>>(
    (update) =>
      patch((prev) => {
        const next = resolveUpdate(update, {
          pageIndex: (prev.page ?? 1) - 1,
          pageSize: prev.pageSize ?? initialPageSize,
        });
        return { page: next.pageIndex + 1, pageSize: next.pageSize };
      }),
    [patch, initialPageSize],
  );
  const onColumnFiltersChange = useCallback<OnChangeFn<ColumnFiltersState>>(
    (update) =>
      patch((prev) => {
        const next = resolveUpdate(update, Object.entries(prev.filters).map(([id, value]) => ({ id, value })));
        return { filters: Object.fromEntries(next.map((f) => [entryField(f.id), f.value])) };
      }),
    [patch],
  );
  const onSearchChange = useCallback((value: string) => patch({ search: value }), [patch]);

  const download = useCallback(
    async (format: GridExportFormat) => {
      if (fetcher === undefined) throw new Error(NO_FETCHER_MESSAGE);
      await saveExport(fetcher, `${opts.path}?${buildFilterQs({ ...matching, format })}`, format);
    },
    [fetcher, opts.path, matching],
  );

  const partState: PartState<readonly Row[]> = opts.enabled !== false && fetcher === undefined
    ? { status: "failed", error: new Error(NO_FETCHER_MESSAGE), message: NO_FETCHER_MESSAGE }
    : result.partState;
  const error =
    partState.status === "failed"
      ? partState.error
      : partState.status === "refused" || partState.status === "gone"
        ? new Error(partState.message ?? partState.code ?? partState.status)
        : null;

  return {
    data: result.page?.rows ?? [],
    rowCount: mode === "count"
      ? (total ?? 0)
      : (page - 1) * pageSize + (result.page?.rows.length ?? 0) + (paging.hasNext ? 1 : 0),
    state: { sorting, pagination, columnFilters },
    onSortingChange,
    onPaginationChange,
    onColumnFiltersChange,
    search,
    onSearchChange,
    isLoading: partState.status === "reading",
    error,
    partState,
    refetch,
    controls,
    selection: grid.selection,
    download,
  };
}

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
  combineFilters,
  createGridState,
  encodeRecordKey,
  gridFiltersToListFilter,
  jsonFetcher,
  onRecordsChanged,
  partStateFromError,
  recordKeyOf,
  type GridExportFormat,
  type GridPagingMode,
  type GridPagingRange,
  type GridSortKey,
  type GridState,
  type GridStateAdapter,
  type JsonNames,
  type PartState,
  type RecordKey,
  type ScreensConfig,
  type UiGridControls,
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
  /** The rows' names table, when a field of them has a JSON name of its own. */
  readonly jsonNames?: JsonNames | undefined;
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
  /** Ask for the total too when paging by cursor, in the same request; default the screens file's
   *  `grid.total`. A total the server sends unasked is always kept. */
  readonly withTotal?: boolean | undefined;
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
  readonly controls: UiGridControls<Row & object> & { readonly paging: GridPagingRange };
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

interface ListPage<Row> {
  readonly rows: Row[];
  readonly total?: number | undefined;
  readonly more?: boolean | undefined;
  readonly next?: string | undefined;
}

function unpackPage<Row>(payload: unknown, counted: boolean): ListPage<Row> {
  if (Array.isArray(payload)) return { rows: payload as Row[], ...(counted ? { total: payload.length } : {}) };
  const rec = (typeof payload === "object" && payload !== null ? payload : {}) as Record<string, unknown>;
  if (!Array.isArray(rec.rows)) return { rows: [], ...(counted ? { total: 0 } : {}) };
  return {
    rows: rec.rows as Row[],
    ...(typeof rec.total === "number" ? { total: rec.total } : {}),
    ...(typeof rec.more === "boolean" ? { more: rec.more } : {}),
    ...(typeof rec.next === "string" && rec.next !== "" ? { next: rec.next } : {}),
  };
}

/** Where one page of a cursor list starts. The first page has no cursor. */
interface PageStart {
  readonly cursor?: string | undefined;
  readonly position?: number | undefined;
}

const FIRST_PAGE: PageStart = { position: 0 };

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

export function useEntityListData<Row = Record<string, unknown>, Filter = Record<string, unknown>>(
  opts: UseEntityListDataOptions<Filter>,
): UseEntityListDataResult<Row> {
  const mounted = useOptionalScreens();
  const screens = opts.screens ?? mounted;
  const transport = useResolvedGridFetcher(screens);
  const { jsonNames } = opts;
  const fetcher = useMemo(() => transport && jsonFetcher(transport, jsonNames), [transport, jsonNames]);
  const gridConfig = screens?.grid;
  const adapter = opts.gridState === false ? undefined : (opts.gridState ?? gridConfig?.state);
  const gridKey = opts.gridKey ?? opts.path;
  const keyFields = opts.keyFields;
  const hasKey = keyFields !== undefined && keyFields.length > 0;
  const askedMode = opts.paging ?? gridConfig?.paging ?? "count";
  // A cursor needs the key as the last sort key; a list without one pages without a count.
  const mode: GridPagingMode = askedMode === "cursor" && !hasKey ? "more" : askedMode;
  const initialPageSize = opts.pageSize ?? gridConfig?.defaultPageSize ?? DEFAULT_PAGE_SIZE;

  /** The state a list starts with when nothing is stored. */
  const defaults = {
    sort: opts.defaultSort ? [{ field: opts.defaultSort.field, order: opts.defaultSort.order }] : [],
    pageSize: initialPageSize,
  };
  const stateFrom = (stored: GridState | undefined): GridState =>
    createGridState({
      ...stored,
      sort: stored !== undefined && stored.sort.length > 0 ? stored.sort.slice(0, MAX_SORT_KEYS) : defaults.sort,
      pageSize: stored?.pageSize ?? defaults.pageSize,
      // A page number means nothing to a cursor list, and a cursor nothing to the others.
      ...(mode === "cursor" ? { page: undefined } : { cursor: undefined }),
      selection: [],
    });
  const [grid, setGrid] = useState<GridState>(() => stateFrom(adapter?.read(gridKey)));
  // The pages known so far, in order. A list opened at a cursor (from its address) knows only
  // that one, so back from it is the first page.
  const [trail, setTrail] = useState<readonly PageStart[]>(() => [
    grid.cursor === undefined ? FIRST_PAGE : { cursor: grid.cursor, position: grid.position },
  ]);
  /** Counts the times the state was taken from its store again. */
  const [taken, setTaken] = useState(0);
  const [reloadTick, setReloadTick] = useState(0);
  const [result, setResult] = useState<{ partState: PartState<readonly Row[]>; page: ListPage<Row> | undefined }>({
    partState: { status: "reading" },
    page: undefined,
  });

  const maxLimit = opts.maxLimit ?? Number.POSITIVE_INFINITY;
  const pageSize = Math.min(grid.pageSize ?? initialPageSize, maxLimit);
  const page = grid.page ?? 1;
  const search = grid.search ?? "";
  const { search: sentSearch, filters: sentFilters } = useSettled({ search, filters: grid.filters }, undefined, taken);

  const patch = useCallback((change: Partial<GridState> | ((prev: GridState) => Partial<GridState>)) => {
    setGrid((prev) => createGridState({ ...prev, ...(typeof change === "function" ? change(prev) : change) }));
  }, []);
  const firstPage = useCallback(() => {
    patch({ page: undefined, cursor: undefined });
    setTrail([FIRST_PAGE]);
  }, [patch]);

  const filterKey = JSON.stringify([opts.presetFilter ?? null, opts.filter ?? null]);
  const matchKey = JSON.stringify([filterKey, sentFilters, sentSearch]);
  const orderKey = JSON.stringify([grid.sort, pageSize]);
  const [seen, setSeen] = useState({ matchKey, orderKey, taken });
  if (seen.matchKey !== matchKey || seen.orderKey !== orderKey || seen.taken !== taken) {
    setSeen({ matchKey, orderKey, taken });
    // A state taken from its store brings its own page.
    if (seen.taken === taken) firstPage();
    // A selected row that no longer matches must not be acted on unseen.
    if (seen.matchKey !== matchKey && grid.selection.length > 0) patch({ selection: [] });
  }

  const textSort = opts.textSort;
  const textSortKey = JSON.stringify(textSort ?? null);
  const matching = useMemo(() => {
    return {
      ...combineFilters(
        opts.presetFilter,
        opts.filter as Readonly<Record<string, unknown>> | undefined,
        gridFiltersToListFilter(sentFilters),
      ),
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
  const withTotal = opts.withTotal ?? gridConfig?.total ?? false;
  const qs = useMemo(
    () =>
      buildFilterQs({
        ...matching,
        limit: pageSize,
        ...(mode === "cursor"
          ? { withNext: true, ...(cursor !== undefined ? { after: cursor } : {}), ...(withTotal ? { withCount: 1 } : {}) }
          : { offset: (page - 1) * pageSize, ...(mode === "more" ? { withMore: true } : { withCount: 1 }) }),
      }, undefined, jsonNames),
    [matching, mode, pageSize, page, cursor, withTotal, jsonNames],
  );

  // The adapter holds what a person would want back, which a selection is not.
  const kept = JSON.stringify({ ...grid, search: sentSearch, filters: sentFilters, selection: [] });
  const keptRef = useRef(kept);
  /** What the store held when this list last read or wrote it. */
  const storedRef = useRef<string | undefined>(undefined);
  const writingRef = useRef(false);
  const defaultsRef = useRef(defaults);
  const takeRef = useRef<(stored: GridState | undefined) => void>(() => {});
  useEffect(() => {
    defaultsRef.current = defaults;
    takeRef.current = (stored) => {
      const next = stateFrom(stored);
      setGrid({ ...next, selection: grid.selection });
      setTrail((prev) =>
        prev.some((p) => p.cursor === next.cursor)
          ? prev
          : [next.cursor === undefined ? FIRST_PAGE : { cursor: next.cursor, position: next.position }]);
      setTaken((n) => n + 1);
      // It came from the store, so it is not written back.
      keptRef.current = JSON.stringify({ ...next, search: next.search ?? "", filters: next.filters, selection: [] });
    };
  });
  useEffect(() => {
    if (adapter?.subscribe === undefined) return;
    storedRef.current = JSON.stringify(adapter.read(gridKey));
    return adapter.subscribe(gridKey, () => {
      if (writingRef.current) return;
      const stored = adapter.read(gridKey);
      const now = JSON.stringify(stored);
      if (now === storedRef.current) return;
      storedRef.current = now;
      takeRef.current(stored);
    });
  }, [adapter, gridKey]);
  useEffect(() => {
    if (adapter === undefined || keptRef.current === kept) return;
    keptRef.current = kept;
    const state = createGridState(JSON.parse(kept) as GridState);
    // The store tells of this write too, which is no news to this list.
    writingRef.current = true;
    try {
      adapter.write(gridKey, state, defaultsRef.current);
    } finally {
      writingRef.current = false;
    }
    if (adapter.subscribe !== undefined) storedRef.current = JSON.stringify(adapter.read(gridKey));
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
        const got = unpackPage<Row>(payload, mode === "count");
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
  // An action on another part of the page may have changed these rows.
  useEffect(() => onRecordsChanged(refetch), [refetch]);

  // An array answers no total: under a cursor it is one page, not the whole list.
  const total = result.page?.total;
  const pageCount = mode !== "count" || total === undefined ? undefined : Math.max(1, Math.ceil(total / pageSize));

  // The last rows of the last page were deleted, or an old address names a page that is gone.
  const beyondEnd = result.partState.status === "ready" && pageCount !== undefined && page > pageCount;
  useEffect(() => {
    if (beyondEnd) patch({ page: pageCount });
  }, [beyondEnd, pageCount, patch]);

  const paging = useMemo<GridPagingRange>(() => {
    const next = result.page?.next;
    const shown = result.page?.rows.length ?? 0;
    const configured = (gridConfig?.pageSizes ?? DEFAULT_PAGE_SIZES).filter((n) => n <= maxLimit);
    const pageSizes = configured.includes(pageSize)
      ? configured
      : [...configured, pageSize].sort((a, b) => a - b);
    const goTo = (n: number): void => patch({ page: Math.min(Math.max(1, Math.trunc(n)), pageCount ?? n) });
    const common = { mode, pageSize, pageSizes, first: firstPage, setPageSize: (n: number) => patch({ pageSize: n }) };
    const range = (before: number | undefined): Pick<GridPagingRange, "from" | "to"> =>
      before === undefined || shown === 0 ? {} : { from: before + 1, to: before + shown };
    if (mode === "cursor") {
      const at = trail.findIndex((p) => p.cursor === cursor);
      const position = cursor === undefined ? 0 : grid.position;
      return {
        ...common,
        ...range(position),
        ...(total !== undefined ? { total } : {}),
        hasPrevious: cursor !== undefined,
        hasNext: next !== undefined,
        previous: () => {
          const back = trail[at - 1];
          if (back === undefined) firstPage();
          else patch({ cursor: back.cursor, position: back.position });
        },
        next: () => {
          if (next === undefined) return;
          const start: PageStart = { cursor: next, position: position === undefined ? undefined : position + shown };
          setTrail([...trail.slice(0, at + 1), start]);
          patch(start);
        },
      };
    }
    return {
      ...common,
      ...range((page - 1) * pageSize),
      page,
      ...(pageCount !== undefined
        ? { pageCount, total, last: () => goTo(pageCount), goTo }
        : {}),
      hasPrevious: page > 1,
      hasNext: pageCount !== undefined ? page < pageCount : result.page?.more === true,
      previous: () => goTo(page - 1),
      next: () => goTo(page + 1),
    };
  }, [mode, pageSize, maxLimit, page, cursor, grid.position, trail, pageCount, total, result.page, gridConfig, patch, firstPage]);

  const selectable = opts.selectable === true && hasKey;
  const keyFieldsKey = keyFields?.join(",");
  const selection = useMemo(() => {
    if (!selectable) return undefined;
    const chosen = new Set(grid.selection.map(encodeRecordKey));
    return {
      count: grid.selection.length,
      isSelected: (row: object) => {
        const key = recordKeyOf(row, keyFields);
        return key !== undefined && chosen.has(encodeRecordKey(key));
      },
      setSelected: (rows: readonly object[], selected: boolean) =>
        patch((prev) => {
          const next = new Map(prev.selection.map((k) => [encodeRecordKey(k), k]));
          for (const row of rows) {
            const key = recordKeyOf(row, keyFields);
            if (key === undefined) continue;
            if (selected) next.set(encodeRecordKey(key), key);
            else next.delete(encodeRecordKey(key));
          }
          return { selection: [...next.values()] };
        }),
      clear: () => patch({ selection: [] }),
    };
  }, [selectable, keyFieldsKey, grid.selection, patch]);

  const controls = useMemo<UseEntityListDataResult<Row>["controls"]>(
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
      await saveExport(fetcher, `${opts.path}?${buildFilterQs({ ...matching, format }, undefined, jsonNames)}`, format);
    },
    [fetcher, opts.path, matching, jsonNames],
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
    rowCount: mode === "count" || total !== undefined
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

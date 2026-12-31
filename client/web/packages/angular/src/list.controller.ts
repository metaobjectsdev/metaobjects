// Signal-based Angular controller for a whole generated list — mirrors React/TanStack's
// `useEntityListData` + `EntityListView` by reusing `@metaobjectsdev/runtime-web` directly.
// Covers rules L1-L7 and W3 for the grid surface without duplicating any rule.

import { computed, signal } from "@angular/core";
import {
  NO_FETCHER_MESSAGE,
  actionDone,
  actionFormError,
  actionLabel,
  actionRefusal,
  actionResultLines,
  buildFilterQs,
  combineFilters,
  createGridState,
  createWords,
  draftToFilter,
  encodeRecordKey,
  gridFiltersToListFilter,
  jsonFetcher,
  isActionOffered,
  lookupWordOverride,
  onRecordsChanged,
  openAfterAction,
  opensPlace,
  orderGridColumns,
  partStateFromError,
  readAgainOnConflict,
  readDraft,
  recordKeyOf,
  recordsChanged,
  saveExport,
  sendAction,
  type ActionOpensSpec,
  type AnyWordsTable,
  type Draft,
  type DraftFilter,
  type DrawRenderer,
  type EntityFetcher,
  type GridExportFormat,
  type GridPagingRange,
  type GridPagingMode,
  type GridRowActionsMode,
  type GridSortKey,
  type GridState,
  type GridStateAdapter,
  type JsonNames,
  type OpenFn,
  type PartState,
  type RecordKey,
  type ReferenceTargetSpec,
  type Rule,
  type ScreenActionSpec,
  type ScreenDraw,
  type ScreensConfig,
  type UiColumnFilterSpec,
  type UiGridControls,
} from "@metaobjectsdev/runtime-web";
import {
  gridEntryField,
  resolveLinkKey,
  type EntityGridColumn,
  type GridCellLink,
  type RenderedGridCell,
} from "./entity-grid.component.js";
import { ReferenceBatchController } from "./record.controller.js";
import { resolveAngularFetcher, resolveGridCellValue } from "./screens.js";

/** The list request takes at most this many sort keys (matches TanStack `MAX_SORT_KEYS`). */
export const MAX_LIST_SORT_KEYS = 3;

const DEFAULT_PAGE_SIZE = 25;
const DEFAULT_PAGE_SIZES: readonly number[] = [10, 25, 50, 100];
const DEFAULT_SEARCH_DEBOUNCE_MS = 250;

/** How a list orders text. The server takes the case only on the fields named here. */
export interface ListTextSort {
  readonly case: "insensitive" | "sensitive";
  readonly fields: readonly string[];
}

/** Where an action goes once it succeeded. */
export type ListOpensSpec = ActionOpensSpec;

/** One operation a list offers (Angular form component class or form descriptor). */
export type ListActionSpec = ScreenActionSpec<any>;

/** A place a list opens, and the permission it needs. */
export interface ListPlaceSpec {
  readonly place: string;
  readonly permission?: string | undefined;
}

/** What the model declares about an object's lists; written by `angularGridFile()`. */
export interface ListSpec {
  readonly object: string;
  readonly path: string;
  /** The names table of what this address serves, when a field of it has a JSON name of its own. */
  readonly jsonNames?: JsonNames | undefined;
  readonly keyFields?: readonly string[] | undefined;
  readonly pageSize?: number | undefined;
  /** The list route's row cap, when the server configures one. */
  readonly maxLimit?: number | undefined;
  readonly filterable: boolean;
  readonly presetFilter?: Readonly<Record<string, unknown>> | undefined;
  readonly defaultSort?: { readonly field: string; readonly order: "asc" | "desc" } | undefined;
  /** The declared `@textSortCase`, and the fields it orders. */
  readonly textSort?: ListTextSort | undefined;
  readonly actions?: readonly ListActionSpec[] | undefined;
  /** The New button's place. */
  readonly create?: ListPlaceSpec | undefined;
  /** What a click on a row opens. */
  readonly view?: ListPlaceSpec | undefined;
  /** Groups that name an action: they offer exactly those, `create` among them. */
  readonly groupActions?: Readonly<Record<string, readonly string[]>> | undefined;
  /** The API refuses what no permission allows: without `can`, nothing that needs one is offered. */
  readonly guarded?: boolean | undefined;
}

export interface ListSlotContext {
  readonly refresh: () => void;
  readonly selection: readonly RecordKey[];
  readonly download: (format: GridExportFormat) => Promise<void>;
}

export interface ListRowSlotContext {
  readonly refresh: () => void;
  readonly key: RecordKey | undefined;
}

export interface ListNoticeState {
  readonly blocking: boolean;
  readonly status: "gone" | "refused" | "failed";
  readonly tone: "warning" | "error";
  readonly message: string;
  readonly canRetry: boolean;
}

export interface ListPendingConfirm<Row> {
  readonly action: ListActionSpec;
  readonly row?: Row | undefined;
  readonly recordKey?: RecordKey | undefined;
  readonly label: string;
  readonly message: string;
}

export interface ListPendingForm<Row> {
  readonly action: ListActionSpec;
  readonly row?: Row | undefined;
  readonly recordKey?: RecordKey | undefined;
  readonly label: string;
  readonly confirmMessage?: string | undefined;
  readonly given: Readonly<Record<string, unknown>>;
}

export interface ListDoneNotice {
  readonly action: ListActionSpec;
  readonly row?: unknown;
  readonly result?: unknown;
  readonly message: string;
  readonly resultLines: readonly (readonly [string, string])[];
}

export interface ListRowRefusal {
  readonly action: string;
  readonly key: string;
  readonly message: string;
}

export interface EntityListControllerOptions<Row extends object = Record<string, unknown>, Filter = Record<string, unknown>> {
  readonly spec: ListSpec;
  readonly group?: string | undefined;
  readonly baseColumns: readonly EntityGridColumn[];
  readonly screens?: ScreensConfig<any> | undefined;
  readonly fetcher?: EntityFetcher | undefined;
  readonly filter?: Filter | undefined;
  readonly columns?: ((columns: readonly EntityGridColumn[]) => EntityGridColumn[]) | undefined;
  readonly cells?: Partial<Record<string, (row: Row, value: unknown) => unknown>> | undefined;
  readonly draw?: ScreenDraw<string, DrawRenderer<any, unknown>> | undefined;
  readonly pageSize?: number | undefined;
  readonly paging?: GridPagingMode | undefined;
  /** Ask for the total too when paging by cursor, in the same request; default the screens file's
   *  `grid.total`. A total the server sends unasked is always kept. */
  readonly withTotal?: boolean | undefined;
  readonly onDone?: ((action: string, result: unknown) => void) | undefined;
  readonly onRowClick?: ((row: Row) => void) | undefined;
  readonly emptyState?: string | undefined;
  readonly refresh?: string | number | undefined;
  readonly gridKey?: string | undefined;
  readonly gridState?: GridStateAdapter | false | undefined;
  readonly exports?: readonly GridExportFormat[] | undefined;
  readonly selectable?: boolean | undefined;
  readonly debounceMs?: number | undefined;
  readonly enabled?: boolean | undefined;
}

interface ListPage<Row> {
  readonly rows: Row[];
  readonly total?: number | undefined;
  readonly more?: boolean | undefined;
  readonly next?: string | undefined;
}

/** A state as it is stored: the search the list was last read with, and no selection. */
function keptOf(state: GridState, search: string | undefined): string {
  return JSON.stringify({ ...state, search: search ?? "", selection: [] });
}

/** Where one page of a cursor list starts. The first page has no cursor. */
interface PageStart {
  readonly cursor?: string | undefined;
  readonly position?: number | undefined;
}

const FIRST_PAGE: PageStart = { position: 0 };

/** An array answers no total: under a cursor it is one page, not the whole list. */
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

function offeredListActions(
  spec: ListSpec,
  group: string,
  mode: GridRowActionsMode,
  allowed: (permission: string | undefined) => boolean,
): readonly ListActionSpec[] {
  const named = spec.groupActions?.[group];
  return (spec.actions ?? []).filter((a) => {
    if (!allowed(a.permission)) return false;
    if (a.on === "row" && mode !== "declared") return mode === "all";
    return named !== undefined ? named.includes(a.name) : a.on !== "row" && a.place === undefined;
  });
}

function normalizeSortKeys(sorting: readonly GridSortKey[]): GridSortKey[] {
  const out: GridSortKey[] = [];
  for (const s of sorting) {
    const field = gridEntryField(s.field);
    if (out.some((k) => k.field === field)) continue;
    out.push({ field, order: s.order === "desc" ? "desc" : "asc" });
  }
  return out.slice(0, MAX_LIST_SORT_KEYS);
}

/**
 * Signal-based Angular controller for a whole generated list.
 * Reuses all list state, filter, paging, export, action, reference, draw, and words rules
 * from `@metaobjectsdev/runtime-web`.
 */
export class EntityListController<Row extends object = Record<string, unknown>, Filter = Record<string, unknown>> {
  private readonly spec: ListSpec;
  private readonly screensSig: ReturnType<typeof signal<ScreensConfig<any> | undefined>>;
  private readonly groupSig: ReturnType<typeof signal<string>>;
  private readonly baseColumnsSig: ReturnType<typeof signal<readonly EntityGridColumn[]>>;
  private readonly filterSig: ReturnType<typeof signal<Filter | undefined>>;
  private readonly refreshSig: ReturnType<typeof signal<string | number | undefined>>;
  private readonly fallbackFetcher: EntityFetcher | undefined;
  private readonly adapter: GridStateAdapter | undefined;
  private readonly gridKey: string;
  private readonly mode: GridPagingMode;
  private readonly initialPageSize: number;
  private readonly maxLimit: number;
  private readonly debounceMs: number;
  private readonly options: EntityListControllerOptions<Row, Filter>;

  readonly gridState: ReturnType<typeof signal<GridState>>;
  readonly settledSearch: ReturnType<typeof signal<string>>;
  readonly partState = signal<PartState<readonly Row[]>>({ status: "reading" });
  private readonly pageInfo = signal<ListPage<Row> | undefined>(undefined);
  /** The pages of a cursor list known so far, in order. One opened at a cursor (from its address)
   *  knows only that page, so back from it is the first page. */
  private readonly trail: ReturnType<typeof signal<readonly PageStart[]>>;
  private readonly doneRaw = signal<{ action: ListActionSpec; row?: unknown; result?: unknown } | undefined>(undefined);
  readonly pendingConfirm = signal<ListPendingConfirm<Row> | undefined>(undefined);
  readonly pendingForm = signal<ListPendingForm<Row> | undefined>(undefined);
  readonly rowRefusal = signal<ListRowRefusal | undefined>(undefined);
  readonly actionRefusals = signal<Readonly<Record<string, string>>>({});
  readonly actionPending = signal<Readonly<Record<string, boolean>>>({});
  readonly exportError = signal<string | undefined>(undefined);
  readonly exportPending = signal<boolean>(false);
  readonly references: ReferenceBatchController;

  private searchTimer: ReturnType<typeof setTimeout> | undefined;
  private lastKept: string;
  private seq = 0;
  private unsubChanged: (() => void) | undefined;
  private unsubStored: (() => void) | undefined;
  /** What the store held when this list last read or wrote it. */
  private lastStored: string | undefined;
  private writing = false;

  constructor(options: EntityListControllerOptions<Row, Filter>) {
    this.options = options;
    this.spec = options.spec;
    this.fallbackFetcher = options.fetcher;
    this.screensSig = signal(options.screens);
    const group = options.group ?? "list";
    this.groupSig = signal(group);
    this.baseColumnsSig = signal(options.baseColumns);
    this.filterSig = signal(options.filter);
    this.refreshSig = signal(options.refresh);

    const gridCfg = options.screens?.grid;
    this.adapter = options.gridState === false ? undefined : (options.gridState ?? gridCfg?.state);
    this.gridKey = options.gridKey ?? `${options.spec.object}.${group}`;
    const hasKey = (options.spec.keyFields?.length ?? 0) > 0;
    const askedMode = options.paging ?? gridCfg?.paging ?? "count";
    this.mode = askedMode === "cursor" && !hasKey ? "more" : askedMode;
    this.initialPageSize = options.pageSize ?? options.spec.pageSize ?? gridCfg?.defaultPageSize ?? DEFAULT_PAGE_SIZE;
    this.maxLimit = options.spec.maxLimit ?? Number.POSITIVE_INFINITY;
    this.debounceMs = options.debounceMs ?? DEFAULT_SEARCH_DEBOUNCE_MS;

    const initial = this.stateFrom(this.adapter?.read(this.gridKey));
    this.gridState = signal(initial);
    this.trail = signal<readonly PageStart[]>([
      initial.cursor === undefined ? FIRST_PAGE : { cursor: initial.cursor, position: initial.position },
    ]);
    this.settledSearch = signal(initial.search ?? "");
    this.lastKept = keptOf(initial, initial.search);
    this.references = new ReferenceBatchController({ screens: options.screens, fetcher: options.fetcher });
    this.unsubChanged = onRecordsChanged(() => { void this.load(); });
    this.lastStored = JSON.stringify(this.adapter?.read(this.gridKey));
    this.unsubStored = this.adapter?.subscribe?.(this.gridKey, () => this.takeStored());
  }

  /** The state a list starts with when nothing is stored. */
  private defaults(): { sort: GridSortKey[]; pageSize: number } {
    const sort = this.spec.defaultSort;
    return { sort: sort ? [{ field: sort.field, order: sort.order }] : [], pageSize: this.initialPageSize };
  }

  private stateFrom(stored: GridState | undefined): GridState {
    const defaults = this.defaults();
    return createGridState({
      ...stored,
      sort: stored !== undefined && stored.sort.length > 0 ? normalizeSortKeys(stored.sort) : defaults.sort,
      pageSize: stored?.pageSize ?? defaults.pageSize,
      ...(this.mode === "cursor" ? { page: undefined } : { cursor: undefined }),
      selection: [],
    });
  }

  /** Something else changed the store (Back and Forward, for the address): the list follows it. */
  private takeStored(): void {
    if (this.writing || this.adapter === undefined) return;
    const stored = this.adapter.read(this.gridKey);
    const now = JSON.stringify(stored);
    if (now === this.lastStored) return;
    this.lastStored = now;
    if (this.searchTimer !== undefined) {
      clearTimeout(this.searchTimer);
      this.searchTimer = undefined;
    }
    const next = this.stateFrom(stored);
    this.gridState.set({ ...next, selection: this.gridState().selection });
    this.settledSearch.set(next.search ?? "");
    if (!this.trail().some((p) => p.cursor === next.cursor)) {
      this.trail.set([next.cursor === undefined ? FIRST_PAGE : { cursor: next.cursor, position: next.position }]);
    }
    // It came from the store, so it is not written back.
    this.lastKept = keptOf(next, next.search);
    void this.load();
  }

  private openFn(): OpenFn<any, any> | undefined {
    return this.screensSig()?.open as OpenFn<any, any> | undefined;
  }

  private fetcher(): EntityFetcher | undefined {
    return resolveAngularFetcher(this.screensSig(), this.fallbackFetcher);
  }

  private words(): AnyWordsTable | undefined {
    return this.screensSig()?.words as AnyWordsTable | undefined;
  }

  private tFn(): (key: string, record?: unknown) => string {
    return createWords({ words: this.words() as never }) as unknown as (key: string, record?: unknown) => string;
  }

  private allowed(permission: string | undefined): boolean {
    const can = this.screensSig()?.can as ((p: string) => boolean) | undefined;
    return permission === undefined || (can !== undefined ? can(permission) : this.spec.guarded !== true);
  }

  readonly data = computed<Row[]>(() => this.pageInfo()?.rows ?? []);
  readonly isLoading = computed<boolean>(() => this.partState().status === "reading");
  readonly pageSize = computed<number>(() => Math.min(this.gridState().pageSize ?? this.initialPageSize, this.maxLimit));
  readonly page = computed<number>(() => this.gridState().page ?? 1);
  readonly search = computed<string>(() => this.gridState().search ?? "");
  readonly selection = computed<readonly RecordKey[]>(() => this.gridState().selection);

  readonly offeredActions = computed<readonly ListActionSpec[]>(() => {
    const mode = this.screensSig()?.grid?.rowActions ?? "declared";
    const open = this.openFn();
    return offeredListActions(this.spec, this.groupSig(), mode, (p) => this.allowed(p))
      .filter((a) => a.place === undefined || open === undefined || opensPlace(open, a.place));
  });
  readonly rowActions = computed<readonly ListActionSpec[]>(() => this.offeredActions().filter((a) => a.on === "row"));
  readonly listActions = computed<readonly ListActionSpec[]>(() => this.offeredActions().filter((a) => a.on === "list"));
  readonly bulkActions = computed<readonly ListActionSpec[]>(() => this.offeredActions().filter((a) => a.on === "selection"));
  readonly isSelectable = computed<boolean>(() => this.options.selectable ?? this.bulkActions().length > 0);

  readonly offersNew = computed<boolean>(() => {
    const create = this.spec.create;
    const named = this.spec.groupActions?.[this.groupSig()];
    return create !== undefined && opensPlace(this.openFn(), create.place) && this.allowed(create.permission)
      && (named === undefined || named.includes("create"));
  });

  readonly newLabel = computed<string>(() =>
    lookupWordOverride(this.words(), `${this.spec.object}.create.label`) ?? "New",
  );

  readonly exportLabel = computed<string>(() =>
    lookupWordOverride(this.words(), `${this.spec.object}.${this.groupSig()}.export`) ?? "Download CSV",
  );

  readonly title = computed<string>(() => this.tFn()(`${this.spec.object}.${this.groupSig()}.title`));

  readonly emptyMessage = computed<string>(() =>
    this.options.emptyState ?? this.tFn()(`${this.spec.object}.${this.groupSig()}.empty`),
  );

  readonly titledColumns = computed<readonly EntityGridColumn[]>(() => {
    const words = this.words();
    const base = this.baseColumnsSig();
    const mapped = words === undefined
      ? base
      : base.map((col) => {
          const accessorKey = col.accessorKey ?? col.id;
          const nextHeader = lookupWordOverride(words, `${this.spec.object}.${accessorKey}.label`) ?? col.header;
          const filter = col.meta?.filter;
          const nextOptions = filter?.kind === "choice" && filter.options !== undefined
            ? filter.options.map((opt) => ({
                ...opt,
                label: lookupWordOverride(words, `${this.spec.object}.${filter.field}.${opt.value}`) ?? opt.label,
              }))
            : undefined;
          if (nextHeader === col.header && nextOptions === undefined) return col;
          return {
            ...col,
            header: nextHeader,
            ...(nextOptions !== undefined
              ? { meta: { ...col.meta, filter: { ...filter!, options: nextOptions } } }
              : {}),
          };
        });
    return this.options.columns !== undefined ? this.options.columns(mapped) : [...mapped];
  });

  readonly orderedColumns = computed<readonly EntityGridColumn[]>(() =>
    orderGridColumns(this.titledColumns(), this.gridState().columnOrder, (c) => c.id),
  );

  readonly visibleColumns = computed<readonly EntityGridColumn[]>(() => {
    const hidden = this.gridState().hiddenColumns;
    const ordered = this.orderedColumns();
    return hidden.length === 0 ? ordered : ordered.filter((c) => !hidden.includes(c.id));
  });

  readonly paging = computed<GridPagingRange>(() => {
    const pageSize = this.pageSize();
    const page = this.page();
    const info = this.pageInfo();
    const total = info?.total;
    const shown = info?.rows.length ?? 0;
    const range = (before: number | undefined): Pick<GridPagingRange, "from" | "to"> =>
      before === undefined || shown === 0 ? {} : { from: before + 1, to: before + shown };
    const pageCount = this.mode !== "count" || total === undefined ? undefined : Math.max(1, Math.ceil(total / pageSize));
    const configured = (this.screensSig()?.grid?.pageSizes ?? DEFAULT_PAGE_SIZES).filter((n) => n <= this.maxLimit);
    const pageSizes = configured.includes(pageSize)
      ? configured
      : [...configured, pageSize].sort((a, b) => a - b);
    const goTo = (n: number): void => {
      const target = Math.min(Math.max(1, Math.trunc(n)), pageCount ?? n);
      this.patchState({ page: target });
      void this.load();
    };
    const common = {
      mode: this.mode,
      pageSize,
      pageSizes,
      first: () => { this.resetToFirstPage(); void this.load(); },
      setPageSize: (n: number) => {
        this.patchState({ pageSize: n, page: undefined, cursor: undefined });
        this.trail.set([FIRST_PAGE]);
        void this.load();
      },
    };
    if (this.mode === "cursor") {
      const cursor = this.gridState().cursor;
      const next = info?.next;
      const trail = this.trail();
      const at = trail.findIndex((p) => p.cursor === cursor);
      const position = cursor === undefined ? 0 : this.gridState().position;
      return {
        ...common,
        ...range(position),
        ...(total !== undefined ? { total } : {}),
        hasPrevious: cursor !== undefined,
        hasNext: next !== undefined,
        previous: () => {
          const back = trail[at - 1];
          if (back === undefined) this.resetToFirstPage();
          else this.patchState({ cursor: back.cursor, position: back.position });
          void this.load();
        },
        next: () => {
          if (next === undefined) return;
          const start: PageStart = { cursor: next, position: position === undefined ? undefined : position + shown };
          this.trail.set([...trail.slice(0, at + 1), start]);
          this.patchState(start);
          void this.load();
        },
      };
    }
    return {
      ...common,
      ...range((page - 1) * pageSize),
      page,
      ...(pageCount !== undefined ? { pageCount, total, last: () => goTo(pageCount), goTo } : {}),
      hasPrevious: page > 1,
      hasNext: pageCount !== undefined ? page < pageCount : info?.more === true,
      previous: () => goTo(page - 1),
      next: () => goTo(page + 1),
    };
  });

  readonly rowCount = computed<number>(() => {
    const info = this.pageInfo();
    if (this.mode === "count") return info?.total ?? 0;
    if (info?.total !== undefined) return info.total;
    return (this.page() - 1) * this.pageSize() + (info?.rows.length ?? 0) + (this.paging().hasNext ? 1 : 0);
  });

  readonly notice = computed<ListNoticeState | null>(() => {
    const state = this.partState();
    if (state.status === "ready" || state.status === "reading") return null;
    const words = this.words();
    if (state.status === "gone" || (state.status === "refused" && state.reason !== "validation")) {
      const code = state.code ?? (state.status === "refused" ? state.reason : state.status);
      const own = lookupWordOverride(words, `${this.spec.object}.${this.groupSig()}.${code}`);
      const message = own ?? (state.status === "gone"
        ? "This list is not here any more."
        : state.reason === "unauthenticated"
          ? "Sign in to see this list."
          : "You do not have permission to see this list.");
      return { blocking: true, status: state.status, tone: "warning", message, canRetry: false };
    }
    return {
      blocking: false,
      status: "failed",
      tone: "error",
      message: state.message || "The list could not be read.",
      canRetry: true,
    };
  });

  readonly doneNotice = computed<ListDoneNotice | null>(() => {
    const raw = this.doneRaw();
    if (raw === undefined) return null;
    const words = this.words();
    const t = this.tFn();
    return {
      action: raw.action,
      row: raw.row,
      result: raw.result,
      message: actionDone(raw.action, words, t, raw.row),
      resultLines: raw.result !== undefined && typeof raw.result === "object" && raw.result !== null
        ? actionResultLines(raw.result, raw.action.money)
        : [],
    };
  });

  readonly controls = computed<UiGridControls<Row & object>>(() => {
    const state = this.gridState();
    const hasKey = (this.spec.keyFields?.length ?? 0) > 0;
    const selectable = (this.options.selectable ?? this.bulkActions().length > 0) && hasKey;
    return {
      filters: state.filters,
      setFilter: (field, value) => this.setColumnFilter(field, value),
      clearFilters: () => this.clearFilters(),
      hiddenColumns: state.hiddenColumns,
      columnOrder: state.columnOrder,
      setHiddenColumns: (ids) => this.setHiddenColumns(ids),
      setColumnOrder: (ids) => this.setColumnOrder(ids),
      paging: this.paging(),
      ...(selectable
        ? {
            selection: {
              count: state.selection.length,
              isSelected: (row: object) => this.isSelected(row as Row),
              setSelected: (rows: readonly object[], on: boolean) => this.setSelected(rows as readonly Row[], on),
              clear: () => this.clearSelection(),
            },
          }
        : {}),
    };
  });

  offersExport(format: GridExportFormat): boolean {
    return this.options.exports?.includes(format) === true;
  }

  /** Build the query-object shared by list GET and CSV export. */
  matchingQuery(): Record<string, unknown> {
    const state = this.gridState();
    const textSort = this.spec.textSort;
    const search = this.settledSearch();
    return {
      ...combineFilters(
        this.spec.presetFilter,
        this.filterSig() as Readonly<Record<string, unknown>> | undefined,
        gridFiltersToListFilter(state.filters),
      ),
      ...(state.sort.length > 0
        ? {
            sort: state.sort
              .map((s) => `${s.field}:${s.order}${textSort?.fields.includes(s.field) ? `:${textSort.case}` : ""}`)
              .join(","),
          }
        : {}),
      ...(search !== "" ? { search } : {}),
    };
  }

  queryString(): string {
    const matching = this.matchingQuery();
    const pageSize = this.pageSize();
    const page = this.page();
    const cursor = this.gridState().cursor;
    return buildFilterQs({
      ...matching,
      limit: pageSize,
      ...(this.mode === "cursor"
        ? {
            withNext: true,
            ...(cursor !== undefined ? { after: cursor } : {}),
            ...(this.options.withTotal ?? this.screensSig()?.grid?.total ?? false ? { withCount: 1 } : {}),
          }
        : { offset: (page - 1) * pageSize, ...(this.mode === "more" ? { withMore: true } : { withCount: 1 }) }),
    }, undefined, this.spec.jsonNames);
  }

  private patchState(change: Partial<GridState> | ((prev: GridState) => Partial<GridState>), persist = true): void {
    const prev = this.gridState();
    const next = createGridState({ ...prev, ...(typeof change === "function" ? change(prev) : change) });
    this.gridState.set(next);
    if (persist) this.persistState(next);
  }

  private persistState(state: GridState): void {
    if (this.adapter === undefined) return;
    const kept = keptOf(state, this.settledSearch());
    if (kept === this.lastKept) return;
    this.lastKept = kept;
    // The store tells of this write too, which is no news to this list.
    this.writing = true;
    try {
      this.adapter.write(this.gridKey, createGridState(JSON.parse(kept) as GridState), this.defaults());
    } finally {
      this.writing = false;
    }
    if (this.adapter.subscribe !== undefined) this.lastStored = JSON.stringify(this.adapter.read(this.gridKey));
  }

  private resetToFirstPage(): void {
    this.patchState({ page: undefined, cursor: undefined });
    this.trail.set([FIRST_PAGE]);
  }

  /** Fetch the current page and batch-resolve any reference columns. */
  async load(): Promise<void> {
    if (this.options.enabled === false) return;
    const fetcher = this.fetcher();
    if (fetcher === undefined) {
      this.partState.set({ status: "failed", error: new Error(NO_FETCHER_MESSAGE), message: NO_FETCHER_MESSAGE });
      return;
    }
    const id = ++this.seq;
    const prevRows = this.pageInfo()?.rows;
    this.partState.set({ status: "reading", ...(prevRows !== undefined ? { data: prevRows } : {}) });
    const qs = this.queryString();
    try {
      const payload = await jsonFetcher(fetcher, this.spec.jsonNames)<unknown>(`${this.spec.path}?${qs}`);
      if (id !== this.seq) return;
      const got = unpackPage<Row>(payload, this.mode === "count");
      this.pageInfo.set(got);
      this.partState.set({ status: "ready", data: got.rows });
      // Auto-clamp if deletions or an old URL left `page` past the last page.
      if (this.mode === "count" && got.total !== undefined) {
        const pageCount = Math.max(1, Math.ceil(got.total / this.pageSize()));
        if (this.page() > pageCount) {
          this.patchState({ page: pageCount });
          await this.load();
          return;
        }
      }
      await this.loadReferences(got.rows);
    } catch (err) {
      if (id !== this.seq) return;
      this.pageInfo.set(undefined);
      this.partState.set(partStateFromError(err));
    }
  }

  private async loadReferences(rows: readonly Row[]): Promise<void> {
    const requests: { target: ReferenceTargetSpec; ids: unknown[] }[] = [];
    for (const col of this.visibleColumns()) {
      const ref = col.meta?.reference;
      if (ref === undefined || this.options.cells?.[col.id] !== undefined) continue;
      const accessor = col.accessorKey ?? col.id;
      const ids = rows
        .map((r) => (r as Record<string, unknown>)[accessor])
        .filter((v) => v !== null && v !== undefined && v !== "");
      if (ids.length > 0) requests.push({ target: ref, ids });
    }
    if (requests.length > 0) await this.references.load(requests);
  }

  /** Update free-text search (debounced so rapid typing sends one server request). */
  setSearch(value: string): void {
    this.patchState({ search: value }, false);
    if (this.searchTimer !== undefined) clearTimeout(this.searchTimer);
    const apply = (): void => {
      this.searchTimer = undefined;
      if (this.settledSearch() === value) return;
      this.settledSearch.set(value);
      this.patchState({ page: undefined, cursor: undefined, selection: [] });
      this.trail.set([FIRST_PAGE]);
      void this.load();
    };
    if (this.debounceMs <= 0) apply();
    else this.searchTimer = setTimeout(apply, this.debounceMs);
  }

  /** Set or clear one column filter (resets to page 1 and clears selection). */
  setColumnFilter(field: string, value: unknown): void {
    const key = gridEntryField(field);
    this.patchState((prev) => {
      const filters: Record<string, unknown> = { ...prev.filters };
      if (value === undefined) delete filters[key];
      else filters[key] = value;
      return { filters, page: undefined, cursor: undefined, selection: [] };
    });
    this.trail.set([FIRST_PAGE]);
    void this.load();
  }

  /** Apply a column filter draft via `runtime-web`'s `draftToFilter`. */
  applyFilterDraft(spec: UiColumnFilterSpec, draft: Draft): DraftFilter {
    const res = draftToFilter(spec, draft);
    if ("filter" in res) this.setColumnFilter(spec.field, res.filter);
    return res;
  }

  /** Read the active filter for a column back into a `Draft` via `runtime-web`'s `readDraft`. */
  readFilterDraft(spec: UiColumnFilterSpec, fallback: Rule): Draft {
    return readDraft(spec, this.gridState().filters[spec.field], fallback);
  }

  clearFilters(): void {
    this.patchState({ filters: {}, page: undefined, cursor: undefined, selection: [] });
    this.trail.set([FIRST_PAGE]);
    void this.load();
  }

  setFilter(filter: Filter | undefined): void {
    this.filterSig.set(filter);
    this.patchState({ page: undefined, cursor: undefined, selection: [] });
    this.trail.set([FIRST_PAGE]);
    void this.load();
  }

  /** Set multi-column sort (dedupes same field, caps at 3 keys, resets to page 1). */
  setSort(sorting: readonly GridSortKey[]): void {
    const normalized = normalizeSortKeys(sorting);
    this.patchState({ sort: normalized, page: undefined, cursor: undefined });
    this.trail.set([FIRST_PAGE]);
    void this.load();
  }

  /** Toggle sort on a column id (`additive = true` mirrors Shift+click multi-sort). */
  toggleSort(columnId: string, additive = false): void {
    const col = this.titledColumns().find((c) => c.id === columnId);
    if (col !== undefined && col.meta?.sortable === false) return;
    const field = gridEntryField(col?.accessorKey ?? columnId);
    const prev = this.gridState().sort;
    const idx = prev.findIndex((s) => s.field === field);
    let next: GridSortKey[];
    if (!additive) {
      if (idx === -1) next = [{ field, order: "asc" }];
      else if (prev[idx]!.order === "asc") next = [{ field, order: "desc" }];
      else next = [];
    } else if (idx === -1) {
      next = [...prev, { field, order: "asc" as const }].slice(0, MAX_LIST_SORT_KEYS);
    } else if (prev[idx]!.order === "asc") {
      next = prev.map((s, i) => (i === idx ? { field, order: "desc" as const } : s));
    } else {
      next = prev.filter((_, i) => i !== idx);
    }
    this.setSort(next);
  }

  setHiddenColumns(hiddenColumns: readonly string[]): void {
    const prev = this.gridState().hiddenColumns;
    this.patchState({ hiddenColumns: [...hiddenColumns] });
    if (prev.some((id) => !hiddenColumns.includes(id)) && this.data().length > 0) {
      void this.loadReferences(this.data());
    }
  }

  toggleColumnVisibility(columnId: string): void {
    const hidden = this.gridState().hiddenColumns;
    const isHidden = hidden.includes(columnId);
    if (!isHidden && this.visibleColumns().length <= 1) return;
    this.setHiddenColumns(isHidden ? hidden.filter((id) => id !== columnId) : [...hidden, columnId]);
  }

  setColumnOrder(columnOrder: readonly string[]): void {
    this.patchState({ columnOrder: [...columnOrder] });
  }

  moveColumn(columnId: string, by: -1 | 1): void {
    const ids = this.orderedColumns().map((c) => c.id);
    const at = ids.indexOf(columnId);
    const to = at + by;
    if (at === -1 || to < 0 || to >= ids.length) return;
    const next = [...ids];
    next.splice(at, 1);
    next.splice(to, 0, columnId);
    this.setColumnOrder(next);
  }

  resetColumns(): void {
    const hadHidden = this.gridState().hiddenColumns.length > 0;
    this.patchState({ hiddenColumns: [], columnOrder: [] });
    if (hadHidden && this.data().length > 0) void this.loadReferences(this.data());
  }

  // ---- Selection across pages ----

  isSelected(row: Row): boolean {
    const key = recordKeyOf(row, this.spec.keyFields);
    if (key === undefined) return false;
    const encoded = encodeRecordKey(key);
    return this.gridState().selection.some((k) => encodeRecordKey(k) === encoded);
  }

  setSelected(rows: readonly Row[], selected: boolean): void {
    const keyFields = this.spec.keyFields;
    if (!keyFields || keyFields.length === 0) return;
    this.patchState((prev) => {
      const next = new Map(prev.selection.map((k) => [encodeRecordKey(k), k]));
      for (const row of rows) {
        const key = recordKeyOf(row, keyFields);
        if (key === undefined) continue;
        if (selected) next.set(encodeRecordKey(key), key);
        else next.delete(encodeRecordKey(key));
      }
      return { selection: [...next.values()] };
    }, false);
  }

  selectAllOnPage(selected: boolean): void {
    this.setSelected(this.data(), selected);
  }

  clearSelection(): void {
    this.patchState({ selection: [] }, false);
  }

  // ---- Actions (row, list, selection, create, export, open) ----

  actionLabelFor(action: ListActionSpec, row?: Row): string {
    return actionLabel(action, this.words(), this.tFn(), row);
  }

  rowActionsFor(row: Row): readonly ListActionSpec[] {
    const key = recordKeyOf(row, this.spec.keyFields);
    if (key === undefined) return [];
    return this.rowActions().filter((a) => isActionOffered(a.when, row));
  }

  rowRefusalFor(row: Row): ListRowRefusal | undefined {
    const refusal = this.rowRefusal();
    if (refusal === undefined) return undefined;
    const key = recordKeyOf(row, this.spec.keyFields);
    if (key === undefined || encodeRecordKey(key) !== refusal.key) return undefined;
    return refusal;
  }

  dismissRowRefusal(): void {
    this.rowRefusal.set(undefined);
  }

  dismissDone(): void {
    this.doneRaw.set(undefined);
  }

  private confirmSentence(action: ListActionSpec, row?: Row): string | undefined {
    if (action.confirm !== true) return undefined;
    const words = this.words();
    const t = this.tFn();
    if (action.on !== "selection") return t(`${action.word}.confirm`, row);
    return lookupWordOverride(words, `${action.word}.confirm`) ?? `${t(`${action.word}.label`)}: ${this.selection().length} selected?`;
  }

  /** Trigger an action button: opens place, opens form, asks confirm, or runs directly. */
  async triggerAction(action: ListActionSpec, row?: Row): Promise<unknown> {
    const recordKey = row !== undefined ? recordKeyOf(row, this.spec.keyFields) : undefined;
    const open = this.screensSig()?.open as OpenFn<any, any> | undefined;
    if (action.place !== undefined) {
      open?.(action.place, recordKey);
      return undefined;
    }
    if (action.form !== undefined) {
      const given: Record<string, unknown> = {
        ...(action.keyField !== undefined ? { [action.keyField]: recordKey } : {}),
        ...(action.keysField !== undefined ? { [action.keysField]: this.selection() } : {}),
      };
      this.pendingForm.set({
        action,
        row,
        recordKey,
        label: this.actionLabelFor(action, row),
        confirmMessage: this.confirmSentence(action, row),
        given,
      });
      return undefined;
    }
    if (action.confirm === true) {
      this.pendingConfirm.set({
        action,
        row,
        recordKey,
        label: this.actionLabelFor(action, row),
        message: this.confirmSentence(action, row) ?? this.actionLabelFor(action, row),
      });
      return undefined;
    }
    return this.runAction(action, row);
  }

  async confirmPending(): Promise<unknown> {
    const pending = this.pendingConfirm();
    if (pending === undefined) return undefined;
    this.pendingConfirm.set(undefined);
    return this.runAction(pending.action, pending.row);
  }

  cancelConfirm(): void {
    this.pendingConfirm.set(undefined);
  }

  async submitForm(values: Readonly<Record<string, unknown>>): Promise<unknown> {
    const pending = this.pendingForm();
    if (pending === undefined) return undefined;
    try {
      const result = await this.send(pending.action, pending.row, pending.recordKey, values);
      this.pendingForm.set(undefined);
      return result;
    } catch (raw) {
      readAgainOnConflict(raw);
      const message = actionRefusal(raw, pending.action.word, this.words(), this.tFn(), pending.row);
      // Keep the form open so the person can fix it; throw the typed form error (message + field issues).
      throw actionFormError(raw, message);
    }
  }

  cancelForm(): void {
    this.pendingForm.set(undefined);
  }

  private async runAction(action: ListActionSpec, row?: Row): Promise<unknown> {
    const recordKey = row !== undefined ? recordKeyOf(row, this.spec.keyFields) : undefined;
    const refusalKey = recordKey !== undefined ? `${action.name}:${encodeRecordKey(recordKey)}` : action.name;
    this.rowRefusal.set(undefined);
    this.actionRefusals.update((m) => { const n = { ...m }; delete n[refusalKey]; return n; });
    this.actionPending.update((m) => ({ ...m, [refusalKey]: true }));
    try {
      return await this.send(action, row, recordKey, undefined);
    } catch (raw) {
      const message = actionRefusal(raw, action.word, this.words(), this.tFn(), row);
      this.actionRefusals.update((m) => ({ ...m, [refusalKey]: message }));
      if (readAgainOnConflict(raw) && recordKey !== undefined) {
        this.rowRefusal.set({ action: action.name, key: encodeRecordKey(recordKey), message });
      }
      return undefined;
    } finally {
      this.actionPending.update((m) => { const n = { ...m }; delete n[refusalKey]; return n; });
    }
  }

  private async send(
    action: ListActionSpec,
    row: Row | undefined,
    recordKey: RecordKey | undefined,
    values: Readonly<Record<string, unknown>> | undefined,
  ): Promise<unknown> {
    const fetcher = this.fetcher();
    if (fetcher === undefined) throw new Error("No fetcher is configured to run this action.");
    const result = await sendAction(fetcher, action, { recordKey, values, selection: this.selection() });
    this.doneRaw.set({
      action,
      ...(row !== undefined ? { row } : {}),
      ...(action.showResult === true && result !== undefined && result !== null ? { result } : {}),
    });
    if (row === undefined) this.clearSelection();
    else this.setSelected([row], false);
    recordsChanged();
    this.options.onDone?.(action.name, result);
    openAfterAction(action.opens, this.screensSig()?.open as OpenFn<any, any> | undefined, result, row);
    return result;
  }

  openCreate(): void {
    if (!this.offersNew()) return;
    if (this.spec.create !== undefined) this.openFn()?.(this.spec.create.place);
  }

  openRow(row: Row): void {
    if (this.options.onRowClick !== undefined) {
      this.options.onRowClick(row);
      return;
    }
    const view = this.spec.view;
    const open = this.openFn();
    if (view === undefined || open === undefined || !opensPlace(open, view.place) || !this.allowed(view.permission)) return;
    const key = recordKeyOf(row, this.spec.keyFields);
    if (key !== undefined) open(view.place, key);
  }

  async download(format: GridExportFormat = "csv"): Promise<void> {
    const fetcher = this.fetcher();
    this.exportError.set(undefined);
    this.exportPending.set(true);
    try {
      if (fetcher === undefined) throw new Error(NO_FETCHER_MESSAGE);
      const qs = buildFilterQs({ ...this.matchingQuery(), format }, undefined, this.spec.jsonNames);
      await saveExport(fetcher, `${this.spec.path}?${qs}`, format);
    } catch (raw) {
      const word = `${this.spec.object}.${this.groupSig()}.export`;
      this.exportError.set(actionRefusal(raw, word, this.words(), this.tFn(), undefined));
    } finally {
      this.exportPending.set(false);
    }
  }

  // ---- Cell rendering (W3, links, references) ----

  cellValue(col: EntityGridColumn, row: Row): RenderedGridCell {
    const rec = row as Record<string, unknown>;
    const accessor = col.accessorKey ?? col.id;
    const raw = rec[accessor];
    const customCell = this.options.cells?.[col.id];
    if (customCell !== undefined) {
      const out = customCell(row, raw);
      const text = out == null ? "" : String(out);
      return { resolved: { kind: "custom", value: out, text }, text, badge: false };
    }
    const draw = this.options.draw ?? (this.screensSig()?.draw as ScreenDraw<string, DrawRenderer<any, unknown>> | undefined);
    const open = this.screensSig()?.open as OpenFn<any, any> | undefined;
    const meta = col.meta;
    const ref = meta?.reference;
    const link: GridCellLink | undefined =
      meta?.link ??
      (ref !== undefined && meta?.view === "hotlink"
        ? { place: `${ref.entity}.view`, key: accessor }
        : undefined);
    const empty = raw === null || raw === undefined || raw === "";

    if (ref !== undefined) {
      if (empty) return { resolved: { kind: "text", text: "" }, text: "", badge: false };
      const displayed = this.references.display(raw, ref, { draw, open, link: false, surface: "grid" });
      const targetKey = link !== undefined ? resolveLinkKey(row, link.key) : undefined;
      if (link !== undefined && open !== undefined && opensPlace(open, link.place) && (link.key === undefined || targetKey !== undefined)) {
        const href = open.href(link.place, targetKey);
        return {
          resolved: { kind: "link", text: displayed.text, href, internal: true },
          text: displayed.text, badge: false, href, internal: true, place: link.place, linkKey: targetKey,
        };
      }
      return { resolved: { kind: "text", text: displayed.text }, text: displayed.text, badge: false };
    }

    const resolved = resolveGridCellValue(draw, col.id, meta, raw, rec, link !== undefined);
    if (link !== undefined && open !== undefined && opensPlace(open, link.place) && !empty) {
      const targetKey = resolveLinkKey(row, link.key);
      if (link.key === undefined || targetKey !== undefined) {
        const href = open.href(link.place, targetKey);
        return {
          resolved,
          text: resolved.text,
          badge: resolved.kind === "badge",
          href,
          internal: true,
          place: link.place,
          linkKey: targetKey,
        };
      }
    }
    return {
      resolved,
      text: resolved.text,
      badge: resolved.kind === "badge",
      ...(resolved.kind === "link" ? { href: resolved.href, internal: resolved.internal } : {}),
    };
  }

  /** Activate a cell's link; modified clicks (Ctrl/Meta/Shift/Alt) let the browser handle href without calling `open`. */
  openCellLink(cell: RenderedGridCell, modified = false): void {
    if (modified || cell.place === undefined) return;
    const open = this.screensSig()?.open as OpenFn<any, any> | undefined;
    open?.(cell.place, cell.linkKey);
  }

  // ---- Reactive prop updates (live words/group/refresh switching) ----

  setScreens(screens: ScreensConfig<any> | undefined): void {
    this.screensSig.set(screens);
    const pending = this.pendingConfirm();
    if (pending !== undefined) {
      this.pendingConfirm.set({
        ...pending,
        label: this.actionLabelFor(pending.action, pending.row),
        message: this.confirmSentence(pending.action, pending.row) ?? this.actionLabelFor(pending.action, pending.row),
      });
    }
  }

  setGroup(group: string, baseColumns?: readonly EntityGridColumn[]): void {
    this.groupSig.set(group);
    if (baseColumns !== undefined) this.baseColumnsSig.set(baseColumns);
  }

  setRefresh(refresh: string | number | undefined): void {
    if (this.refreshSig() === refresh) return;
    this.refreshSig.set(refresh);
    void this.load();
  }

  slotContext(): ListSlotContext {
    return {
      refresh: () => { void this.load(); },
      selection: this.selection(),
      download: (format) => this.download(format),
    };
  }

  rowSlotContext(row: Row): ListRowSlotContext {
    return {
      refresh: () => { void this.load(); },
      key: recordKeyOf(row, this.spec.keyFields),
    };
  }

  destroy(): void {
    if (this.searchTimer !== undefined) {
      clearTimeout(this.searchTimer);
      this.searchTimer = undefined;
    }
    this.unsubChanged?.();
    this.unsubChanged = undefined;
    this.unsubStored?.();
    this.unsubStored = undefined;
  }
}

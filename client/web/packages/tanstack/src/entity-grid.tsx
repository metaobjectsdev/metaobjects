import {
  Fragment,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";
import {
  useReactTable,
  getCoreRowModel,
  flexRender,
  type CellContext,
  type ColumnDef,
  type SortingState,
  type PaginationState,
  type ColumnFiltersState,
  type OnChangeFn,
} from "@tanstack/react-table";
import {
  formatFieldValue,
  resolveDraw,
  type DrawRenderer,
  type GridConfig,
  type KeyPrimitive,
  type OpenFn,
  type RecordKey,
  type ReferenceTargetSpec,
  type ScreenDraw,
  type ScreensConfig,
  type UiColumnFilterSpec,
  type UiGridControls,
} from "@metaobjectsdev/runtime-web";
import { useCellRenderers } from "./cell-renderer-provider.js";
import { defaultCellRenderers } from "./cell-renderers.js";
import { ColumnFilter } from "./column-filter.js";
import { ColumnMenu, GridPager, orderColumns } from "./grid-controls.js";
import { useGridReferenceLookup, type GridReferenceColumn } from "./reference-batch.js";
import { useOptionalScreens } from "./screens-context.js";
import { MAX_SORT_KEYS, entryField } from "./use-entity-list.js";

export interface EntityGridState {
  sorting: SortingState;
  pagination: PaginationState;
  columnFilters: ColumnFiltersState;
}

export interface EntityGridProps<T> {
  columns:  ColumnDef<T>[];
  grid:     GridConfig;
  /** The single server page of rows. */
  data:     T[];
  /** Total rows matching the filter (server-supplied; drives page count). Not known yet when
   *  `undefined`, or when 0 while `isLoading` is true; any other 0 is a real total of 0. */
  rowCount: number | undefined;
  /** Controlled state — owned by the parent / generated grid hook. */
  state:    EntityGridState;
  onSortingChange:       OnChangeFn<SortingState>;
  onPaginationChange:    OnChangeFn<PaginationState>;
  onColumnFiltersChange: OnChangeFn<ColumnFiltersState>;
  /** Optional free-text search — input renders iff onSearchChange is supplied. */
  search?:         string | undefined;
  onSearchChange?: ((value: string) => void) | undefined;
  isLoading?:  boolean | undefined;
  error?:      Error | null | undefined;
  emptyState?: ReactNode;
  onRowClick?: ((row: T) => void) | undefined;
  actions?:    ((row: T) => ReactNode) | undefined;
  /** Per-column cell overrides keyed by the column's entry text (`col.id`, e.g. `"id"`, `"id.link"`). Wins over `draw` and `CellRendererProvider`. */
  cells?:      Partial<Record<string, (row: T, value: unknown) => ReactNode>> | undefined;
  /** App-wide value drawings (`defineScreens({ draw })`), overriding default cell renderers. */
  draw?:       ScreenDraw<string, DrawRenderer<any, ReactNode>> | undefined;
  /** The screens file to read `fetcher`, `baseUrl`, `open` and `draw` from; defaults to `<ScreensProvider>`. */
  screens?:    ScreensConfig<any> | undefined;
  /** Column filters, paging, selection and column choice of a whole list. Without it the grid
   *  draws the search box, sorting and the plain pager. */
  controls?: UiGridControls<T> | undefined;
  className?:           string;
  headerClassName?:     string;
  rowClassName?:        string;
  cellClassName?:       string;
  paginationClassName?: string;
  searchClassName?:     string;
}

/** Where a cell's link goes: a place, and the row field (or fields) that hold its key. */
export interface GridCellLink {
  readonly place: string;
  readonly key?: string | readonly string[] | undefined;
}

/** What the generated columns carry in `meta`. */
interface GridColumnMeta {
  readonly view?: string | undefined;
  readonly renderer?: string | undefined;
  readonly reference?: ReferenceTargetSpec | undefined;
  readonly link?: GridCellLink | undefined;
  readonly filter?: UiColumnFilterSpec | undefined;
  readonly sortable?: boolean | undefined;
  readonly width?: number | undefined;
  readonly currency?: string | undefined;
  readonly locale?: string | undefined;
}

const ACTIONS_COLUMN = "__actions";

type CellDraw<T extends object> = (ctx: CellContext<T, unknown>) => ReactNode;
const INTERACTIVE = "a,button,input,select,textarea,label,dialog,[role=dialog]";
const PLAIN_BUTTON = {
  font: "inherit",
  color: "inherit",
  background: "none",
  border: 0,
  padding: 0,
  textAlign: "inherit",
  cursor: "pointer",
} as const;

function metaOf(col: { meta?: unknown }): GridColumnMeta {
  return (col.meta ?? {}) as GridColumnMeta;
}

function accessorOf(col: object): string | undefined {
  const key = (col as { accessorKey?: unknown }).accessorKey;
  return typeof key === "string" ? key : undefined;
}

function columnKey<T>(col: ColumnDef<T>): string | undefined {
  return col.id ?? accessorOf(col);
}

function linkKey(row: object, key: string | readonly string[] | undefined): RecordKey | undefined {
  if (key === undefined) return undefined;
  const rec = row as Record<string, unknown>;
  if (typeof key === "string") {
    const v = rec[key];
    return typeof v === "string" || typeof v === "number" ? v : undefined;
  }
  const out: Record<string, KeyPrimitive> = {};
  for (const k of key) {
    const v = rec[k];
    if (typeof v !== "string" && typeof v !== "number") return undefined;
    out[k] = v;
  }
  return out;
}

/** A real link to a place: a plain click opens it in the app, any other click is the browser's. */
export function placeAnchor(
  open: OpenFn<any, any>,
  place: string,
  key: RecordKey | undefined,
  content: ReactNode,
): ReactNode {
  return (
    <a
      href={open.href(place, key)}
      onClick={(e) => {
        e.stopPropagation();
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
        e.preventDefault();
        open(place, key);
      }}
    >
      {content}
    </a>
  );
}

function PageCheckbox({ all, some, onChange }: { all: boolean; some: boolean; onChange(on: boolean): void }): ReactNode {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current !== null) ref.current.indeterminate = some && !all;
  }, [some, all]);
  return (
    <input
      ref={ref}
      type="checkbox"
      aria-label="Select all rows on this page"
      checked={all}
      onChange={(e) => onChange(e.target.checked)}
    />
  );
}

/**
 * Controlled, server-driven data grid. All filter/sort/pagination state lives
 * outside; on-change callbacks fire so the parent re-queries. The component
 * renders `data` as-is — no client-side sort/paginate/filter row models.
 *
 * Cell rendering routes through the CellRendererProvider registry, keyed by
 * `column.meta.view`. Per-column `cell` always wins if set.
 */
// Row type is any object: the grid keys rows by index (no getRowId), so it
// never reads `id`. A stricter `{ id?: number | string }` bound wrongly rejected
// id-less projection rows (view models with composite identity, e.g. a
// my-courses view keyed by user+course), which the codegen explicitly generates
// grids for.
export function EntityGrid<T extends object>(
  props: EntityGridProps<T>,
): ReactNode {
  const renderers = useCellRenderers();
  const mounted = useOptionalScreens();
  const screens = props.screens ?? mounted;
  const draw = props.draw ?? (screens?.draw as ScreenDraw<string, DrawRenderer<any, ReactNode>> | undefined);
  const open = screens?.open as OpenFn<any, any> | undefined;
  const { controls, cells } = props;
  const rowHintId = useId();
  const [filtersOpen, setFiltersOpen] = useState(false);

  const refColumns = useMemo<GridReferenceColumn[]>(() => {
    const out: GridReferenceColumn[] = [];
    for (const col of props.columns) {
      const key = columnKey(col);
      if (col.cell || (key !== undefined && cells?.[key] !== undefined)) continue;
      const reference = metaOf(col).reference;
      const accessorKey = accessorOf(col) ?? key;
      if (reference !== undefined && accessorKey !== undefined) out.push({ accessorKey, reference });
    }
    return out;
  }, [props.columns, cells]);

  const refLookup = useGridReferenceLookup(refColumns, props.data, screens);

  const ordered = useMemo(
    () => orderColumns(props.columns, controls?.columnOrder ?? [], columnKey),
    [props.columns, controls?.columnOrder],
  );

  // A table draws a cell function as a component, so a new function on each draw would replace every
  // link and button in the grid, and the focus with it. The function stays; what it calls changes.
  const cellDraws = useRef(new Map<string, CellDraw<T>>());
  const cellShells = useRef(new Map<string, CellDraw<T>>());

  const columns = useMemo<ColumnDef<T>[]>(() => {
    const steady = (id: string | undefined, drawCell: CellDraw<T>): CellDraw<T> => {
      if (id === undefined) return drawCell;
      cellDraws.current.set(id, drawCell);
      let shell = cellShells.current.get(id);
      if (shell === undefined) {
        shell = (ctx) => cellDraws.current.get(id)!(ctx);
        cellShells.current.set(id, shell);
      }
      return shell;
    };
    /** The related record's choice text, or the raw key while it is not known. */
    const referenceContent = (ref: ReferenceTargetSpec, raw: unknown): ReactNode => {
      const target = refLookup(ref.path, raw);
      const parts: ReactNode[] = [];
      for (const entry of target === undefined ? [] : ref.choice) {
        const v = target![entry.field];
        if (v === null || v === undefined || v === "") continue;
        const drawFn = resolveDraw(draw, entry.view, "grid");
        parts.push(
          drawFn !== undefined
            ? drawFn(v, { surface: "grid", field: entry.key, view: entry.view, record: target })
            : formatFieldValue(entry.view, v, entry.currency).text,
        );
      }
      if (parts.length === 0) return String(raw);
      return parts.map((p, i) => (
        <Fragment key={i}>
          {i > 0 ? " " : null}
          {p}
        </Fragment>
      ));
    };

    /** A column's own drawing, or `undefined` to let the table write the bare value. */
    const valueContent = (
      key: string | undefined,
      meta: GridColumnMeta,
      linked: boolean,
    ): ((ctx: CellContext<any, any>) => ReactNode) | undefined => {
      const { view, renderer } = meta;
      const drawFn = resolveDraw(draw, renderer, "grid") ?? resolveDraw(draw, view, "grid");
      if (drawFn !== undefined) {
        return (ctx: CellContext<T, unknown>): ReactNode =>
          drawFn(ctx.getValue(), {
            surface: "grid",
            field: key,
            view,
            record: ctx.row.original as Readonly<Record<string, unknown>>,
          });
      }
      // The application's own renderer for the view is nearer than the packaged one for the
      // renderer name the metadata asks for.
      const ofView = view !== undefined ? renderers[view] : undefined;
      const own = ofView !== undefined && ofView !== defaultCellRenderers[view!] ? ofView : undefined;
      const chosen = own ?? (renderer !== undefined ? renderers[renderer] : undefined) ?? ofView;
      // A linked cell writes the text only: an address renderer would put a link inside a link.
      if (chosen !== undefined && !(linked && view === "hotlink" && own === undefined)) return chosen;
      if (view === undefined) return undefined;
      // App-owned view with no `draw` entry and no custom cell renderer: fall back to
      // the value as text (JSON-serialized for value objects/arrays so React never throws).
      return (ctx: CellContext<T, unknown>): ReactNode => formatFieldValue(view, ctx.getValue()).text;
    };

    const hidden = controls?.hiddenColumns ?? [];
    const base: ColumnDef<T>[] = [];
    for (const col of ordered) {
      const key = columnKey(col);
      if (key !== undefined && hidden.includes(key)) continue;
      const override = key !== undefined ? cells?.[key] : undefined;
      if (override !== undefined) {
        base.push({ ...col, cell: steady(key && `cells:${key}`, (ctx) => override(ctx.row.original, ctx.getValue())) } as ColumnDef<T>);
        continue;
      }
      if (col.cell) {
        base.push(col);
        continue;
      }
      const meta = metaOf(col);
      const ref = meta.reference;
      const link: GridCellLink | undefined =
        meta.link ??
        (ref !== undefined && meta.view === "hotlink"
          ? { place: `${ref.entity}.view`, key: accessorOf(col) ?? key }
          : undefined);
      const content = ref !== undefined ? undefined : valueContent(key, meta, link !== undefined);
      if (ref === undefined && content === undefined && link === undefined) {
        base.push(col);
        continue;
      }
      base.push({
        ...col,
        cell: steady(key, (ctx) => {
          const raw = ctx.getValue();
          const empty = raw === null || raw === undefined || raw === "";
          if (ref !== undefined && empty) return "";
          const drawn =
            ref !== undefined
              ? referenceContent(ref, raw)
              : content !== undefined
                ? content(ctx)
                : formatFieldValue("text", raw).text;
          if (link === undefined || open === undefined || empty) return drawn;
          const target = linkKey(ctx.row.original, link.key);
          return link.key !== undefined && target === undefined ? drawn : placeAnchor(open, link.place, target, drawn);
        }),
      } as ColumnDef<T>);
    }
    if (props.actions) {
      base.push({
        id: ACTIONS_COLUMN,
        header: "",
        cell: steady(ACTIONS_COLUMN, ({ row }) => props.actions!(row.original)),
      });
    }
    return base;
  }, [ordered, controls?.hiddenColumns, props.actions, cells, renderers, draw, refLookup, open]);

  // The list's sort names fields; a table column may be an entry of one (`id.link`).
  const toColumnIds = useMemo(() => {
    const byField = new Map<string, string>();
    for (const col of columns) {
      const key = columnKey(col);
      if (key !== undefined && !byField.has(entryField(key))) byField.set(entryField(key), key);
    }
    return (sorting: SortingState): SortingState =>
      sorting.map((s) => (columns.some((c) => columnKey(c) === s.id) ? s : { ...s, id: byField.get(s.id) ?? s.id }));
  }, [columns]);

  // A generated grid hook returns 0 until the first response, so a 0 while loading is no total.
  const total = props.isLoading && props.rowCount === 0 ? undefined : props.rowCount;
  const table = useReactTable<T>({
    data: props.data,
    columns,
    // -1 is TanStack Table's "page count unknown".
    pageCount: total === undefined ? -1 : Math.ceil(total / props.state.pagination.pageSize),
    state: { ...props.state, sorting: toColumnIds(props.state.sorting) },
    onSortingChange: (update) =>
      props.onSortingChange((prev) =>
        typeof update === "function" ? update(toColumnIds(prev)) : update,
      ),
    onPaginationChange:    props.onPaginationChange,
    onColumnFiltersChange: props.onColumnFiltersChange,
    maxMultiSortColCount: MAX_SORT_KEYS,
    manualSorting:    true,
    manualPagination: true,
    manualFiltering:  true,
    getCoreRowModel:  getCoreRowModel(),
  });

  const isLoading = props.isLoading === true;
  const isEmpty = !isLoading && !props.error && props.data.length === 0;
  // A whole list keeps its filters on screen, or an empty answer could not be undone.
  if (isEmpty && props.emptyState && controls === undefined) {
    return <>{props.emptyState}</>;
  }

  const totalKnown = total !== undefined;
  const page = table.getState().pagination.pageIndex + 1;
  // With the total unknown, a user who has paged forward keeps the pager instead of losing it
  // for the length of every load.
  const showPager = totalKnown ? table.getPageCount() > 1 : page > 1;

  const headerText = (col: ColumnDef<T>): string => {
    const id = columnKey(col) ?? "";
    return typeof col.header === "string" && col.header !== "" ? col.header : id;
  };
  const filterable = controls !== undefined && columns.some((c) => metaOf(c).filter !== undefined);
  const activeFilters = controls === undefined ? 0 : Object.keys(controls.filters).length;
  const showFilters = filterable && (filtersOpen || activeFilters > 0);
  const selection = controls?.selection;
  const choices = ordered.map((c) => ({ id: columnKey(c) ?? "", label: headerText(c) })).filter((c) => c.id !== "");
  const rows = table.getRowModel().rows;
  const onRowClick = props.onRowClick;
  const columnCount = table.getVisibleLeafColumns().length + (selection !== undefined ? 1 : 0);

  const clickRow = (e: MouseEvent, row: T): void => {
    // A control inside the row answers its own click, and so does anything it opens outside the row.
    const target = e.target as Element;
    const control = target.closest(INTERACTIVE);
    if (!e.currentTarget.contains(target) || (control !== null && e.currentTarget.contains(control))) return;
    onRowClick!(row);
  };
  const keyRow = (e: KeyboardEvent, row: T): void => {
    if (e.target !== e.currentTarget || (e.key !== "Enter" && e.key !== " ")) return;
    e.preventDefault();
    onRowClick!(row);
  };
  /** What a row's checkbox is called: its first drawn value. */
  const rowName = (row: (typeof rows)[number]): string => {
    for (const cell of row.getVisibleCells()) {
      const v = cell.column.id === ACTIONS_COLUMN ? undefined : cell.getValue();
      if (typeof v === "string" || typeof v === "number") return String(v);
    }
    return `row ${row.index + 1}`;
  };

  return (
    <div>
      {(props.onSearchChange !== undefined || controls !== undefined) && (
        <div className={props.searchClassName}>
          {props.onSearchChange !== undefined && (
            <input
              type="search"
              placeholder="Search"
              aria-label="Search"
              value={props.search ?? ""}
              onChange={(e) => props.onSearchChange!(e.target.value)}
            />
          )}
          {filterable && (
            <button type="button" aria-expanded={showFilters} onClick={() => setFiltersOpen(!showFilters)}>
              Filters{activeFilters > 0 ? ` (${activeFilters})` : ""}
            </button>
          )}
          {activeFilters > 0 && (
            <button
              type="button"
              onClick={() => {
                // The filter row stays: it is where the person was working.
                setFiltersOpen(true);
                controls!.clearFilters();
              }}
            >
              Clear filters
            </button>
          )}
          {controls !== undefined && choices.length > 1 && (
            <ColumnMenu
              columns={choices}
              hidden={controls.hiddenColumns}
              setHidden={controls.setHiddenColumns}
              setOrder={controls.setColumnOrder}
            />
          )}
        </div>
      )}
      {props.error && (
        <p role="alert" className="metaobjects-grid-error">
          {props.error.message || "The list could not be read."}
        </p>
      )}
      {onRowClick !== undefined && (
        <span id={rowHintId} hidden>
          Press Enter to open
        </span>
      )}
      {/* `relative` keeps the hidden heading of the actions column inside the scrolling box. */}
      <div style={controls !== undefined ? { overflowX: "auto", position: "relative" } : undefined}>
        <table className={props.className} aria-busy={isLoading}>
          <thead className={props.headerClassName}>
            {table.getHeaderGroups().map((hg) => (
              <tr key={hg.id}>
                {selection !== undefined && (
                  <th>
                    <PageCheckbox
                      all={rows.length > 0 && rows.every((r) => selection.isSelected(r.original))}
                      some={rows.some((r) => selection.isSelected(r.original))}
                      onChange={(on) => selection.setSelected(rows.map((r) => r.original), on)}
                    />
                  </th>
                )}
                {hg.headers.map((h) => {
                  const meta = metaOf(h.column.columnDef);
                  const sortable =
                    meta.sortable !== false && h.column.id !== ACTIONS_COLUMN && h.column.getCanSort();
                  const sortDir = h.column.getIsSorted();
                  const place = h.column.getSortIndex() + 1;
                  const several = table.getState().sorting.length > 1;
                  const label = flexRender(h.column.columnDef.header, h.getContext());
                  return (
                    <th
                      key={h.id}
                      scope="col"
                      style={meta.width ? { width: meta.width } : undefined}
                      // On the cell, so all of it sorts; the button's own click arrives here too.
                      onClick={sortable ? h.column.getToggleSortingHandler() : undefined}
                      aria-sort={
                        sortDir === "asc" ? "ascending" : sortDir === "desc" ? "descending" : sortable ? "none" : undefined
                      }
                    >
                      {sortable ? (
                        <button
                          type="button"
                          style={PLAIN_BUTTON}
                          title="Sort; hold Shift to add this column to the sort"
                        >
                          {label}
                          {sortDir !== false && (
                            <span aria-hidden="true">
                              {sortDir === "asc" ? " ↑" : " ↓"}
                              {several ? place : ""}
                            </span>
                          )}
                        </button>
                      ) : h.column.id === ACTIONS_COLUMN ? (
                        <span style={{ position: "absolute", clipPath: "inset(50%)" }}>Actions</span>
                      ) : (
                        label
                      )}
                    </th>
                  );
                })}
              </tr>
            ))}
            {showFilters && (
              <tr className="metaobjects-grid-filters">
                {selection !== undefined && <td />}
                {table.getVisibleLeafColumns().map((c) => {
                  const spec = metaOf(c.columnDef).filter;
                  return (
                    <td key={c.id}>
                      {spec !== undefined && (
                        <ColumnFilter
                          label={headerText(c.columnDef as ColumnDef<T>)}
                          spec={spec}
                          value={controls!.filters[spec.field]}
                          onChange={(value) => {
                            setFiltersOpen(true);
                            controls!.setFilter(spec.field, value);
                          }}
                        />
                      )}
                    </td>
                  );
                })}
              </tr>
            )}
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr
                key={row.id}
                className={props.rowClassName}
                {...(onRowClick !== undefined
                  ? {
                      tabIndex: 0,
                      "aria-describedby": rowHintId,
                      onClick: (e: MouseEvent) => clickRow(e, row.original),
                      onKeyDown: (e: KeyboardEvent) => keyRow(e, row.original),
                      style: { cursor: "pointer" },
                    }
                  : {})}
              >
                {selection !== undefined && (
                  <td className={props.cellClassName}>
                    <input
                      type="checkbox"
                      aria-label={`Select ${rowName(row)}`}
                      checked={selection.isSelected(row.original)}
                      onChange={(e) => selection.setSelected([row.original], e.target.checked)}
                    />
                  </td>
                )}
                {row.getVisibleCells().map((cell) => (
                  <td key={cell.id} className={props.cellClassName}>
                    {flexRender(cell.column.columnDef.cell, cell.getContext())}
                  </td>
                ))}
              </tr>
            ))}
            {controls !== undefined && isEmpty && props.emptyState && (
              <tr>
                <td colSpan={columnCount}>{props.emptyState}</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {isLoading && (
        <p role="status" className="metaobjects-grid-loading">
          Loading…
        </p>
      )}
      {controls !== undefined ? (
        <div className={props.paginationClassName}>
          <GridPager paging={controls.paging} shown={props.data.length} isLoading={isLoading} />
        </div>
      ) : (
        showPager && (
          <div className={props.paginationClassName}>
            <button type="button" onClick={() => table.previousPage()} disabled={!table.getCanPreviousPage()}>Prev</button>
            <span role="status">
              <span>Page {page}{totalKnown && <> of {table.getPageCount()}</>}</span>{" "}
              <span>{totalKnown ? <>{total} total</> : "Total unknown"}</span>
            </span>
            <button type="button" onClick={() => table.nextPage()} disabled={!totalKnown || !table.getCanNextPage()}>Next</button>
          </div>
        )
      )}
    </div>
  );
}

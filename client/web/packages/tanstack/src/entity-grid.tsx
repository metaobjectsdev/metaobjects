import { Fragment, createContext, useContext, useMemo, type ReactNode } from "react";
import {
  useReactTable,
  getCoreRowModel,
  flexRender,
  type ColumnDef,
  type SortingState,
  type PaginationState,
  type ColumnFiltersState,
  type OnChangeFn,
} from "@tanstack/react-table";
import {
  formatFieldValue,
  resolveDraw,
  sharedScreensContext,
  type DrawRenderer,
  type GridConfig,
  type OpenFn,
  type ReferenceTargetSpec,
  type ScreenDraw,
  type ScreenModelSpec,
  type ScreensConfig,
} from "@metaobjectsdev/runtime-web";
import { useCellRenderers } from "./cell-renderer-provider.js";
import { useGridReferenceLookup, type GridReferenceColumn } from "./reference-batch.js";

const ScreensContext = sharedScreensContext(() => createContext<ScreensConfig<any> | null>(null));

/** Read the nearest `ScreensProvider` value, or `undefined` when none is mounted. */
export function useOptionalScreens<M extends ScreenModelSpec = ScreenModelSpec>(): ScreensConfig<M> | undefined {
  return (useContext(ScreensContext) ?? undefined) as ScreensConfig<M> | undefined;
}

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
  className?:           string;
  headerClassName?:     string;
  rowClassName?:        string;
  cellClassName?:       string;
  paginationClassName?: string;
  searchClassName?:     string;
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
  const screensCtx = useContext(ScreensContext);
  const screens = props.screens ?? screensCtx ?? undefined;
  const draw = props.draw ?? (screens?.draw as ScreenDraw<string, DrawRenderer<any, ReactNode>> | undefined);
  const open = screens?.open as OpenFn<any, any> | undefined;

  const refColumns = useMemo<GridReferenceColumn[]>(() => {
    const out: GridReferenceColumn[] = [];
    for (const col of props.columns) {
      if (col.cell) continue;
      const colKey =
        col.id ??
        (typeof (col as { accessorKey?: unknown }).accessorKey === "string"
          ? (col as { accessorKey: string }).accessorKey
          : undefined);
      if (colKey !== undefined && props.cells?.[colKey] !== undefined) continue;
      const ref = (col.meta as { reference?: ReferenceTargetSpec } | undefined)?.reference;
      const accessorKey =
        typeof (col as { accessorKey?: unknown }).accessorKey === "string"
          ? (col as { accessorKey: string }).accessorKey
          : colKey;
      if (ref !== undefined && accessorKey !== undefined) {
        out.push({ accessorKey, reference: ref });
      }
    }
    return out;
  }, [props.columns, props.cells]);

  const refLookup = useGridReferenceLookup(refColumns, props.data, screens);

  const columns = useMemo<ColumnDef<T>[]>(() => {
    const base: ColumnDef<T>[] = props.columns.map((col): ColumnDef<T> => {
      const colKey =
        col.id ??
        (typeof (col as { accessorKey?: unknown }).accessorKey === "string"
          ? (col as { accessorKey: string }).accessorKey
          : undefined);
      const cellOverride = colKey !== undefined ? props.cells?.[colKey] : undefined;
      if (cellOverride !== undefined) {
        return {
          ...col,
          cell: (ctx) => cellOverride(ctx.row.original, ctx.getValue()),
        } as ColumnDef<T>;
      }
      if (col.cell) return col;
      const colMeta = col.meta as { view?: string; reference?: ReferenceTargetSpec } | undefined;
      const viewKey = colMeta?.view;
      if (colMeta?.reference !== undefined) {
        const refTarget = colMeta.reference;
        return {
          ...col,
          cell: (ctx) => {
            const raw = ctx.getValue();
            if (raw === null || raw === undefined || raw === "") return "";
            const targetRow = refLookup(refTarget.path, raw);
            let display: ReactNode = "";
            if (targetRow !== undefined) {
              const parts: ReactNode[] = [];
              for (const entry of refTarget.choice) {
                const v = targetRow[entry.field];
                if (v === null || v === undefined || v === "") continue;
                const drawFn = resolveDraw(draw, entry.view, "grid");
                parts.push(
                  drawFn !== undefined
                    ? drawFn(v, { surface: "grid", field: entry.key, view: entry.view, record: targetRow })
                    : formatFieldValue(entry.view, v, entry.currency).text,
                );
              }
              if (parts.length === 1) {
                display = parts[0];
              } else if (parts.length > 1) {
                display = (
                  <>
                    {parts.map((p, i) => (
                      <Fragment key={i}>
                        {i > 0 ? " " : null}
                        {p}
                      </Fragment>
                    ))}
                  </>
                );
              }
            }
            const content = display !== "" ? display : String(raw);
            if (viewKey === "hotlink" && open !== undefined && (typeof raw === "string" || typeof raw === "number")) {
              const place = `${refTarget.entity}.view`;
              return (
                <a
                  href={open.href(place, raw)}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                    e.preventDefault();
                    open(place, raw);
                  }}
                >
                  {content}
                </a>
              );
            }
            return content;
          },
        } as ColumnDef<T>;
      }
      const drawFn = resolveDraw(draw, viewKey, "grid");
      if (drawFn !== undefined) {
        return {
          ...col,
          cell: (ctx) =>
            drawFn(ctx.getValue(), {
              surface: "grid",
              field: colKey,
              view: viewKey,
              record: ctx.row.original as Readonly<Record<string, unknown>>,
            }),
        } as ColumnDef<T>;
      }
      const renderer = viewKey ? renderers[viewKey] : undefined;
      if (!renderer) {
        if (!viewKey) return col;
        // App-owned view with no `draw` entry and no custom cell renderer: fall back to
        // the value as text (JSON-serialized for value objects/arrays so React never throws).
        return {
          ...col,
          cell: (ctx) => {
            const formatted = formatFieldValue(viewKey, ctx.getValue());
            return formatted.text;
          },
        } as ColumnDef<T>;
      }
      return { ...col, cell: renderer } as ColumnDef<T>;
    });
    if (props.actions) {
      base.push({
        id: "__actions",
        header: "",
        cell: ({ row }) => props.actions!(row.original),
      });
    }
    return base;
  }, [props.columns, props.actions, props.cells, renderers, draw, refLookup, open]);

  // A generated grid hook returns 0 until the first response, so a 0 while loading is no total.
  const total = props.isLoading && props.rowCount === 0 ? undefined : props.rowCount;
  const table = useReactTable<T>({
    data: props.data,
    columns,
    // -1 is TanStack Table's "page count unknown".
    pageCount: total === undefined ? -1 : Math.ceil(total / props.state.pagination.pageSize),
    state: props.state,
    onSortingChange:       props.onSortingChange,
    onPaginationChange:    props.onPaginationChange,
    onColumnFiltersChange: props.onColumnFiltersChange,
    manualSorting:    true,
    manualPagination: true,
    manualFiltering:  true,
    getCoreRowModel:  getCoreRowModel(),
  });

  if (!props.isLoading && props.data.length === 0 && props.emptyState) {
    return <>{props.emptyState}</>;
  }

  const totalKnown = total !== undefined;
  const page = table.getState().pagination.pageIndex + 1;
  // With the total unknown, a user who has paged forward keeps the pager instead of losing it
  // for the length of every load.
  const showPager = totalKnown ? table.getPageCount() > 1 : page > 1;

  return (
    <div>
      {props.onSearchChange !== undefined && (
        <div className={props.searchClassName}>
          <input
            type="search"
            placeholder="Search"
            value={props.search ?? ""}
            onChange={(e) => props.onSearchChange!(e.target.value)}
          />
        </div>
      )}
      <table className={props.className}>
        <thead className={props.headerClassName}>
          {table.getHeaderGroups().map((hg) => (
            <tr key={hg.id}>
              {hg.headers.map((h) => {
                const meta = h.column.columnDef.meta as { sortable?: boolean; width?: number } | undefined;
                const sortable = meta?.sortable !== false && h.column.getCanSort();
                const sortDir = h.column.getIsSorted();
                return (
                  <th
                    key={h.id}
                    style={meta?.width ? { width: meta.width } : undefined}
                    onClick={sortable ? h.column.getToggleSortingHandler() : undefined}
                    aria-sort={sortDir === "asc" ? "ascending" : sortDir === "desc" ? "descending" : "none"}
                  >
                    {flexRender(h.column.columnDef.header, h.getContext())}
                    {sortDir === "asc" ? " ↑" : sortDir === "desc" ? " ↓" : ""}
                  </th>
                );
              })}
            </tr>
          ))}
        </thead>
        <tbody>
          {table.getRowModel().rows.map((row) => (
            <tr
              key={row.id}
              className={props.rowClassName}
              onClick={props.onRowClick ? () => props.onRowClick!(row.original) : undefined}
              style={props.onRowClick ? { cursor: "pointer" } : undefined}
            >
              {row.getVisibleCells().map((cell) => (
                <td key={cell.id} className={props.cellClassName}>
                  {flexRender(cell.column.columnDef.cell, cell.getContext())}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {showPager && (
        <div className={props.paginationClassName}>
          <button onClick={() => table.previousPage()} disabled={!table.getCanPreviousPage()}>Prev</button>
          <span>Page {page}{totalKnown && <> of {table.getPageCount()}</>}</span>
          <span>{totalKnown ? <>{total} total</> : "Total unknown"}</span>
          <button onClick={() => table.nextPage()} disabled={!totalKnown || !table.getCanNextPage()}>Next</button>
        </div>
      )}
    </div>
  );
}

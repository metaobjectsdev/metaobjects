// The state of a list's table, apart from its markup.

import {
  Fragment,
  useId,
  useMemo,
  useRef,
  type HTMLAttributes,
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
  type Table,
} from "@tanstack/react-table";
import {
  DEFAULT_GRID_LABELS,
  filterWords,
  formatFieldValue,
  mergeGridPresentation,
  rangeWords,
  resolveDraw,
  type DrawRenderer,
  type GridConfig,
  type GridFilterChip,
  type GridLabels,
  type GridPart,
  type GridPartAttributes,
  type GridPartContext,
  type GridPresentation,
  type KeyPrimitive,
  type OpenFn,
  type RecordKey,
  type ReferenceTargetSpec,
  type ScreenDraw,
  type ScreensConfig,
  type UiColumnFilterSpec,
  type UiGridControls,
  type UiGridPaging,
  opensPlace,
} from "@metaobjectsdev/runtime-web";
import { useCellRenderers } from "./cell-renderer-provider.js";
import { defaultCellRenderers } from "./cell-renderers.js";
import { orderColumns } from "./grid-controls.js";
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
  /** How the table looks: class names, test ids, phone cards. Over the screens file's `grid.table`. */
  table?: GridPresentation<any, ReactNode> | undefined;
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

export const ACTIONS_COLUMN = "__actions";

type CellDraw<T extends object> = (ctx: CellContext<T, unknown>) => ReactNode;
const INTERACTIVE = "a,button,input,select,textarea,label,summary,dialog,[role=dialog]";

export function metaOf(col: { meta?: unknown }): GridColumnMeta {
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

/** One heading of the table. */
export interface GridHeading {
  readonly id: string;
  /** The heading as the column draws it. */
  readonly content: ReactNode;
  /** The heading as text. */
  readonly label: string;
  readonly isActions: boolean;
  readonly sortable: boolean;
  readonly sorted: "asc" | "desc" | false;
  /** The heading's place in an order of several columns, from 1; `undefined` when it is the only one. */
  readonly sortPlace?: number | undefined;
  readonly ariaSort: "ascending" | "descending" | "none" | undefined;
  /** Sort by the column, or add it to the order when the press held Shift. */
  readonly onSort: ((event: unknown) => void) | undefined;
  readonly width?: number | undefined;
  readonly filter?: UiColumnFilterSpec | undefined;
}

export interface GridTableCell {
  /** The column's entry text. */
  readonly id: string;
  readonly label: string;
  /** The drawn value; in the row's link column, inside the row's link. */
  readonly content: ReactNode;
  readonly isActions: boolean;
}

export interface GridTableRow<T> {
  readonly id: string;
  readonly row: T;
  /** The row's first drawn value, to call it by. */
  readonly name: string;
  readonly href: string | undefined;
  readonly current: boolean;
  /** What the row's element takes: its press, its keys and whether it is the open one. */
  readonly props: HTMLAttributes<HTMLElement>;
  readonly cells: readonly GridTableCell[];
}

/** A list's table without its markup. */
export interface GridTable<T> {
  readonly headings: readonly GridHeading[];
  readonly rows: readonly GridTableRow<T>[];
  readonly isLoading: boolean;
  /** An answer came, and it has no rows. */
  readonly isEmpty: boolean;
  /** A search or a condition is set. */
  readonly isFiltered: boolean;
  /** The active conditions, the application's own among them. */
  readonly chips: readonly GridFilterChip[];
  /** Take off the search and every condition. */
  readonly clearFilters: () => void;
  readonly total: number | undefined;
  /** `1–50 of 65`; `undefined` for a table without the list's own paging. */
  readonly range: string | undefined;
  readonly paging: UiGridPaging | undefined;
  /** Sort by one column. */
  readonly sortBy: (id: string, order: "asc" | "desc") => void;
  readonly labels: GridLabels;
  /** The presentation in force: the list's own over the application's. */
  readonly presentation: GridPresentation<T, ReactNode> | undefined;
  /** The attributes the application gives a part. */
  readonly attrs: (part: GridPart, context?: GridPartContext<T>) => GridPartAttributes;
  /** The id of the sentence that says what Enter does on a row; drawn only when a row takes keys. */
  readonly rowHintId: string | undefined;
  /** The column that holds the row's link; `undefined` when rows have none. */
  readonly linkColumn: string | undefined;
  readonly choices: readonly { readonly id: string; readonly label: string }[];
  /** The TanStack table under it. */
  readonly table: Table<T>;
}

/**
 * Everything a list's table knows, for an application that writes the markup itself: headings that
 * sort, rows with their link, their press and their drawn cells, the active filters as words, and
 * the range. `<EntityGrid>` is this hook with a `<table>` around it, and takes the same props.
 */
export function useGridTable<T extends object>(props: EntityGridProps<T>): GridTable<T> {
  const renderers = useCellRenderers();
  const mounted = useOptionalScreens();
  const screens = props.screens ?? mounted;
  const draw = props.draw ?? (screens?.draw as ScreenDraw<string, DrawRenderer<any, ReactNode>> | undefined);
  const open = screens?.open as OpenFn<any, any> | undefined;
  const { controls, cells } = props;
  const rowHintId = useId();
  const presentation = useMemo(
    () => mergeGridPresentation(screens?.grid?.table as GridPresentation<T, ReactNode> | undefined, props.table),
    [screens?.grid?.table, props.table],
  );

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
          if (link === undefined || open === undefined || empty || !opensPlace(open, link.place)) return drawn;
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
  const labels: GridLabels = { ...DEFAULT_GRID_LABELS, ...presentation?.labels };

  const headerText = (col: ColumnDef<T>): string => {
    const id = columnKey(col) ?? "";
    return typeof col.header === "string" && col.header !== "" ? col.header : id;
  };
  const choices = ordered.map((c) => ({ id: columnKey(c) ?? "", label: headerText(c) })).filter((c) => c.id !== "");
  const rows = table.getRowModel().rows;
  const { onRowClick, onSearchChange } = props;

  const attrs = (part: GridPart, context: GridPartContext<T> = {}): GridPartAttributes => {
    const given = presentation?.attrs?.[part];
    return (typeof given === "function" ? given(context) : given) ?? {};
  };

  const several = table.getState().sorting.length > 1;
  const headings = (table.getHeaderGroups().at(-1)?.headers ?? []).map((h): GridHeading => {
    const { column } = h;
    const meta = metaOf(column.columnDef);
    const isActions = column.id === ACTIONS_COLUMN;
    const sortable = meta.sortable !== false && !isActions && column.getCanSort();
    const sorted = column.getIsSorted();
    return {
      id: column.id,
      content: flexRender(column.columnDef.header, h.getContext()),
      label: isActions ? labels.actions : headerText(column.columnDef as ColumnDef<T>),
      isActions,
      sortable,
      sorted,
      sortPlace: several && sorted !== false ? column.getSortIndex() + 1 : undefined,
      ariaSort: sorted === "asc" ? "ascending" : sorted === "desc" ? "descending" : sortable ? "none" : undefined,
      onSort: sortable ? column.getToggleSortingHandler() : undefined,
      width: meta.width || undefined,
      filter: meta.filter,
    };
  });

  /** The column that holds the row's link: one that draws no link of its own. */
  const linkColumn = presentation?.linkColumn ?? columns.map((c) => ({ key: columnKey(c), meta: metaOf(c) })).find(
    ({ key, meta }) =>
      key !== undefined && key !== ACTIONS_COLUMN && meta.link === undefined && meta.view !== "hotlink"
      && cells?.[key] === undefined
      && props.columns.find((given) => columnKey(given) === key)?.cell === undefined,
  )?.key;

  /** What a row's checkbox is called: its first drawn value. */
  const rowName = (row: (typeof rows)[number]): string => {
    for (const cell of row.getVisibleCells()) {
      const v = cell.column.id === ACTIONS_COLUMN ? undefined : cell.getValue();
      if (typeof v === "string" || typeof v === "number") return String(v);
    }
    return `row ${row.index + 1}`;
  };

  const clickRow = (e: MouseEvent, row: T, href: string | undefined): void => {
    // A control inside the row answers its own click, and so does anything it opens outside the row.
    const target = e.target as Element;
    const control = target.closest(INTERACTIVE);
    if (!e.currentTarget.contains(target) || (control !== null && e.currentTarget.contains(control))) return;
    if (href !== undefined && (e.metaKey || e.ctrlKey)) window.open(href, "_blank", "noopener");
    else if (onRowClick !== undefined) onRowClick(row);
    else window.location.assign(href!);
  };
  const keyRow = (e: KeyboardEvent, row: T): void => {
    if (e.target !== e.currentTarget || (e.key !== "Enter" && e.key !== " ")) return;
    e.preventDefault();
    onRowClick!(row);
  };
  /** The row's own link, so that it opens in a new tab and a keyboard reaches it. */
  const rowLink = (row: T, href: string, current: boolean, content: ReactNode, value: unknown): ReactNode => (
    <a
      {...attrs("rowLink", { row, current })}
      href={href}
      onClick={(e) => {
        if (onRowClick === undefined || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
        e.preventDefault();
        onRowClick(row);
      }}
    >
      {value === null || value === undefined || value === "" ? labels.open : content}
    </a>
  );
  const hasLink = linkColumn !== undefined && columns.some((c) => columnKey(c) === linkColumn);

  const gridRows = rows.map((row): GridTableRow<T> => {
    const record = row.original;
    const href = presentation?.rowHref?.(record);
    const current = presentation?.isCurrent?.(record) === true;
    const linked = href !== undefined && hasLink;
    return {
      id: row.id,
      row: record,
      name: rowName(row),
      href,
      current,
      props: {
        ...(current ? { "aria-current": "true" as const } : {}),
        ...(onRowClick !== undefined || href !== undefined
          ? { onClick: (e: MouseEvent) => clickRow(e, record, href), style: { cursor: "pointer" } }
          : {}),
        // A row with a link is reached through the link; a second stop would say the same again.
        ...(onRowClick !== undefined && !linked
          ? { tabIndex: 0, "aria-describedby": rowHintId, onKeyDown: (e: KeyboardEvent) => keyRow(e, record) }
          : {}),
      },
      cells: row.getVisibleCells().map((cell): GridTableCell => {
        const { column } = cell;
        const content = flexRender(column.columnDef.cell, cell.getContext());
        const isActions = column.id === ACTIONS_COLUMN;
        return {
          id: column.id,
          label: isActions ? labels.actions : headerText(column.columnDef as ColumnDef<T>),
          content: linked && column.id === linkColumn ? rowLink(record, href, current, content, cell.getValue()) : content,
          isActions,
        };
      }),
    };
  });

  const filters = controls?.filters ?? {};
  const chips = Object.entries(filters).map(([field, value]): GridFilterChip => {
    // A column the person hid still filters.
    const col = props.columns.find((c) => metaOf(c).filter?.field === field);
    const spec = col === undefined ? undefined : metaOf(col).filter;
    const words = spec === undefined ? undefined : filterWords(spec, value);
    const name = col === undefined ? field : headerText(col);
    return {
      id: `filter:${field}`,
      label: words === undefined ? name : `${name}: ${words}`,
      onRemove: () => controls?.setFilter(field, undefined),
    };
  });
  const extraChips = presentation?.extraChips ?? [];

  return {
    headings,
    rows: gridRows,
    isLoading,
    isEmpty,
    isFiltered: chips.length > 0 || extraChips.length > 0 || (props.search ?? "") !== "",
    chips: [...extraChips, ...chips],
    clearFilters: () => {
      if (chips.length > 0) controls?.clearFilters();
      if ((props.search ?? "") !== "") onSearchChange?.("");
      if (presentation?.onClearFilters !== undefined) presentation.onClearFilters();
      else for (const chip of extraChips) chip.onRemove?.();
    },
    total,
    range: controls === undefined ? undefined : rangeWords(controls.paging, props.data.length),
    paging: controls?.paging,
    sortBy: (id, order) => props.onSortingChange([{ id, desc: order === "desc" }]),
    labels,
    presentation,
    attrs,
    rowHintId: gridRows.some((r) => r.props.tabIndex === 0) || (onRowClick !== undefined && gridRows.length === 0)
      ? rowHintId
      : undefined,
    linkColumn: hasLink && presentation?.rowHref !== undefined ? linkColumn : undefined,
    choices,
    table,
  };
}

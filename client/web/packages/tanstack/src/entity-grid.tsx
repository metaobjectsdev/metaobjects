// A list's table as markup: `useGridTable` drawn with a `<table>`, or as cards on a phone.

import { Fragment, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import {
  narrowerThan,
  type GridPart,
  type GridPartAttributes,
  type GridPartContext,
} from "@metaobjectsdev/runtime-web";
import { ColumnFilter } from "./column-filter.js";
import { ColumnMenu, GridPager, SimplePager } from "./grid-controls.js";
import { useGridTable, type EntityGridProps, type GridTable, type GridTableRow } from "./use-grid-table.js";

export { placeAnchor } from "./use-grid-table.js";
export type { EntityGridProps, EntityGridState, GridCellLink } from "./use-grid-table.js";

const PLAIN_BUTTON = {
  font: "inherit",
  color: "inherit",
  background: "none",
  border: 0,
  padding: 0,
  textAlign: "inherit",
  cursor: "pointer",
} as const;
const CARDS_BELOW = 600;
const CARD_COLUMNS = 3;
const SKELETON_ROWS = 5;
const NO_LIST_STYLE = { listStyle: "none", margin: 0, padding: 0 } as const;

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

/** Whether the window is narrower than `below` pixels; not so on a server. */
export function useNarrow(below: number): boolean {
  const watch = useMemo(() => narrowerThan(below), [below]);
  return useSyncExternalStore(watch.subscribe, watch.matches, () => false);
}

/** The active filters, each with the way to take it off. */
function FilterChips<T>({ grid }: { grid: GridTable<T> }): ReactNode {
  const { labels, attrs } = grid;
  const list = useRef<HTMLUListElement>(null);
  /** Taking a chip off takes its button away, and the focus with it. */
  const refocus = (): void => {
    const page = list.current?.ownerDocument;
    setTimeout(() => {
      if (page === undefined || (page.activeElement !== null && page.activeElement !== page.body)) return;
      list.current?.querySelector("button")?.focus();
    });
  };
  if (grid.chips.length === 0) return null;
  return (
    <ul ref={list} aria-label={labels.filters} style={NO_LIST_STYLE} {...attrs("chips")}>
      {grid.chips.map((chip) => (
        <li key={chip.id} {...attrs("chip")}>
          <span>{chip.label}</span>
          {chip.onRemove !== undefined && (
            <button
              type="button"
              aria-label={labels.removeFilter(chip.label)}
              onClick={() => {
                chip.onRemove!();
                refocus();
              }}
            >
              <span aria-hidden="true">×</span>
            </button>
          )}
        </li>
      ))}
      <li>
        <button type="button" onClick={grid.clearFilters}>{labels.clearFilters}</button>
      </li>
    </ul>
  );
}

/** The rows as cards: a title, and the next columns as name and value. */
function GridCards<T>(props: { grid: GridTable<T>; columns: readonly string[] | undefined; select: (row: GridTableRow<T>) => ReactNode }): ReactNode {
  const { grid, columns, select } = props;
  const { attrs, labels } = grid;
  const sortable = grid.headings.filter((h) => h.sortable);
  const sorted = sortable.find((h) => h.sorted !== false);
  return (
    <>
      {sortable.length > 0 && (
        <label>
          {labels.sort}{" "}
          <select
            value={sorted === undefined ? "" : `${sorted.sorted as string}:${sorted.id}`}
            onChange={(e) => {
              const [order, ...id] = e.target.value.split(":");
              grid.sortBy(id.join(":"), order === "desc" ? "desc" : "asc");
            }}
          >
            {sorted === undefined && <option value="">–</option>}
            {sortable.map((h) => (
              <Fragment key={h.id}>
                <option value={`asc:${h.id}`}>{h.label} ↑</option>
                <option value={`desc:${h.id}`}>{h.label} ↓</option>
              </Fragment>
            ))}
          </select>
        </label>
      )}
      <ul aria-busy={grid.isLoading} style={NO_LIST_STYLE} {...attrs("cards")}>
        {grid.rows.map((row) => {
          const context = { row: row.row, current: row.current };
          const values = row.cells.filter((c) => !c.isActions);
          const named = columns?.map((id) => values.find((c) => c.id === id)).filter((c) => c !== undefined);
          const chosen = named ?? values.slice(0, CARD_COLUMNS);
          // The row's link goes along although the card does not name its column.
          const link = values.find((c) => c.id === grid.linkColumn);
          const shown = link === undefined || chosen.includes(link) ? chosen : [link, ...chosen];
          const [title, ...facts] = shown;
          const action = row.cells.find((c) => c.isActions);
          return (
            <li key={row.id} {...row.props} {...withStyle(attrs("card", context), row.props.style)}>
              {select(row)}
              {title !== undefined && <div {...attrs("cardTitle", { ...context, column: title.id })}>{title.content}</div>}
              {facts.length > 0 && (
                <dl {...attrs("cardFacts", context)}>
                  {facts.map((c) => (
                    <Fragment key={c.id}>
                      <dt {...attrs("cardLabel", { ...context, column: c.id })}>{c.label}</dt>
                      <dd {...attrs("cardValue", { ...context, column: c.id })}>{c.content}</dd>
                    </Fragment>
                  ))}
                </dl>
              )}
              {action !== undefined && <div {...attrs("cardActions", context)}>{action.content}</div>}
            </li>
          );
        })}
      </ul>
    </>
  );
}

function withStyle(attributes: GridPartAttributes, style: object | undefined): GridPartAttributes {
  return style === undefined ? attributes : { ...attributes, style: { ...style, ...attributes.style } };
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
export function EntityGrid<T extends object>(props: EntityGridProps<T>): ReactNode {
  const { controls } = props;
  const grid = useGridTable(props);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const { presentation, labels, isLoading, isEmpty, table } = grid;
  const narrow = useNarrow(presentation?.cardsBelow ?? CARDS_BELOW);
  // A whole list keeps its filters on screen, or an empty answer could not be undone.
  if (isEmpty && props.emptyState && controls === undefined && !(presentation !== undefined && grid.isFiltered)) {
    return <>{props.emptyState}</>;
  }

  /** A part's attributes, the class name of the older prop with them. */
  const attrs = (part: GridPart, className?: string, context?: GridPartContext<T>): GridPartAttributes => {
    const own = grid.attrs(part, context);
    const names = [className, own.className].filter((n) => n !== undefined && n !== "").join(" ");
    return { ...own, className: names === "" ? className : names };
  };

  const { total } = grid;
  const totalKnown = total !== undefined;
  const page = table.getState().pagination.pageIndex + 1;
  // With the total unknown, a user who has paged forward keeps the pager instead of losing it
  // for the length of every load.
  const showPager = totalKnown ? table.getPageCount() > 1 : page > 1;

  const compact = presentation?.compact === true;
  const cards = presentation !== undefined && presentation.cards !== false && narrow;
  const cardColumns = Array.isArray(presentation?.cards) ? (presentation.cards as readonly string[]) : undefined;
  const columnFilters = !compact && presentation?.columnFilters !== false;
  const filterable = controls !== undefined && columnFilters && grid.headings.some((h) => h.filter !== undefined);
  const activeFilters = controls === undefined ? 0 : Object.keys(controls.filters).length;
  const showFilters = filterable && (filtersOpen || activeFilters > 0);
  const showChips = presentation !== undefined && presentation.chips !== false && !compact;
  const showSearch = props.onSearchChange !== undefined && !compact;
  const showColumns = controls !== undefined && !compact && !cards && presentation?.columnMenu !== false && grid.choices.length > 1;
  const selection = controls?.selection;
  const { headings, rows } = grid;
  const columnCount = headings.length + (selection !== undefined ? 1 : 0);
  const waiting = presentation !== undefined && isLoading && rows.length === 0;
  const skeletonRows = waiting ? (presentation.skeletonRows ?? SKELETON_ROWS) : 0;

  const filterOf = (h: (typeof headings)[number]): ReactNode =>
    h.filter !== undefined && (
      <ColumnFilter
        label={h.label}
        spec={h.filter}
        value={controls!.filters[h.filter.field]}
        onChange={(value) => {
          setFiltersOpen(true);
          controls!.setFilter(h.filter!.field, value);
        }}
      />
    );
  const checkboxOf = (row: GridTableRow<T>): ReactNode =>
    selection !== undefined && (
      <input
        type="checkbox"
        aria-label={`Select ${row.name}`}
        checked={selection.isSelected(row.row)}
        onChange={(e) => selection.setSelected([row.row], e.target.checked)}
      />
    );
  const emptyState = presentation !== undefined && grid.isFiltered && props.emptyState !== null
    ? (presentation.filteredEmpty ?? (
      <>
        <p>{labels.filteredEmpty}</p>
        <button type="button" onClick={grid.clearFilters}>{labels.clearFilters}</button>
      </>
    ))
    : props.emptyState;
  const showEmpty = isEmpty && Boolean(emptyState) && (controls !== undefined || presentation !== undefined);
  const { paging } = grid;

  return (
    <div {...attrs("root")}>
      {(showSearch || filterable || showColumns || (controls !== undefined && presentation === undefined)) && (
        <div {...attrs("toolbar", props.searchClassName)}>
          {showSearch && (
            <input
              type="search"
              placeholder={labels.search}
              aria-label={labels.search}
              value={props.search ?? ""}
              onChange={(e) => props.onSearchChange!(e.target.value)}
              {...attrs("search")}
            />
          )}
          {filterable && (
            <button type="button" aria-expanded={showFilters} onClick={() => setFiltersOpen(!showFilters)}>
              {labels.filters}{activeFilters > 0 ? ` (${activeFilters})` : ""}
            </button>
          )}
          {activeFilters > 0 && !showChips && (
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
          {showColumns && (
            <ColumnMenu
              columns={grid.choices}
              hidden={controls.hiddenColumns}
              setHidden={controls.setHiddenColumns}
              setOrder={controls.setColumnOrder}
            />
          )}
        </div>
      )}
      {showChips && <FilterChips grid={grid} />}
      {props.error && (
        <p role="alert" {...attrs("error", "metaobjects-grid-error")}>
          {props.error.message || "The list could not be read."}
        </p>
      )}
      {grid.rowHintId !== undefined && (
        <span id={grid.rowHintId} hidden>
          Press Enter to open
        </span>
      )}
      {cards ? (
        <>
          {showFilters && (
            <div role="group" aria-label={labels.filters} className="metaobjects-grid-filters">
              {headings.map((h) => <Fragment key={h.id}>{h.filter !== undefined && <span>{h.label}</span>}{filterOf(h)}</Fragment>)}
            </div>
          )}
          <GridCards grid={grid} columns={cardColumns} select={checkboxOf} />
          {skeletonRows > 0 && <div aria-hidden="true" {...attrs("skeleton")} />}
          {showEmpty && <div {...attrs("empty")}>{emptyState}</div>}
        </>
      ) : (
        /* `relative` keeps the hidden heading of the actions column inside the scrolling box. */
        <div
          {...withStyle(attrs("scroller"), controls !== undefined ? { overflowX: "auto", position: "relative" } : undefined)}
        >
          <table aria-busy={isLoading} {...attrs("table", props.className)}>
            <thead {...attrs("head", props.headerClassName)}>
              <tr {...attrs("headRow")}>
                {selection !== undefined && (
                  <th {...attrs("headCell")}>
                    <PageCheckbox
                      all={rows.length > 0 && rows.every((r) => selection.isSelected(r.row))}
                      some={rows.some((r) => selection.isSelected(r.row))}
                      onChange={(on) => selection.setSelected(rows.map((r) => r.row), on)}
                    />
                  </th>
                )}
                {headings.map((h) => (
                  <th
                    key={h.id}
                    scope="col"
                    // On the cell, so all of it sorts; the button's own click arrives here too.
                    onClick={h.onSort}
                    aria-sort={h.ariaSort}
                    {...withStyle(attrs("headCell", undefined, { column: h.id }), h.width === undefined ? undefined : { width: h.width })}
                  >
                    {h.sortable ? (
                      <button
                        type="button"
                        style={PLAIN_BUTTON}
                        title="Sort; hold Shift to add this column to the sort"
                        {...attrs("sortButton", undefined, { column: h.id })}
                      >
                        {h.content}
                        {h.sorted !== false && (
                          <span aria-hidden="true">
                            {h.sorted === "asc" ? " ↑" : " ↓"}
                            {h.sortPlace ?? ""}
                          </span>
                        )}
                      </button>
                    ) : h.isActions ? (
                      <span style={{ position: "absolute", clipPath: "inset(50%)" }}>{h.label}</span>
                    ) : (
                      h.content
                    )}
                  </th>
                ))}
              </tr>
              {showFilters && (
                <tr className="metaobjects-grid-filters">
                  {selection !== undefined && <td />}
                  {headings.map((h) => <td key={h.id}>{filterOf(h)}</td>)}
                </tr>
              )}
            </thead>
            <tbody {...attrs("body")}>
              {rows.map((row) => {
                const context = { row: row.row, current: row.current };
                return (
                  <tr key={row.id} {...row.props} {...withStyle(attrs("row", props.rowClassName, context), row.props.style)}>
                    {selection !== undefined && <td {...attrs("cell", props.cellClassName, context)}>{checkboxOf(row)}</td>}
                    {row.cells.map((cell) => (
                      <td key={cell.id} {...attrs("cell", props.cellClassName, { ...context, column: cell.id })}>
                        {cell.content}
                      </td>
                    ))}
                  </tr>
                );
              })}
              {Array.from({ length: skeletonRows }, (_, i) => (
                <tr key={`skeleton:${i}`} aria-hidden="true" {...attrs("skeleton")}>
                  {Array.from({ length: columnCount }, (_cell, at) => <td key={at}>{" "}</td>)}
                </tr>
              ))}
              {showEmpty && (
                <tr>
                  <td colSpan={columnCount} {...attrs("empty")}>{emptyState}</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
      {isLoading && (
        <p role="status" {...attrs("loading", "metaobjects-grid-loading")}>
          {labels.loading}
        </p>
      )}
      {paging !== undefined ? (
        <div {...attrs("pager", props.paginationClassName)}>
          {compact || presentation?.pager === "simple" ? (
            <SimplePager
              paging={paging}
              range={isEmpty || waiting ? "" : grid.range ?? ""}
              isLoading={isLoading}
              labels={labels}
              alone={compact}
              previousAttrs={attrs("pagerPrevious")}
              nextAttrs={attrs("pagerNext")}
            />
          ) : (
            <GridPager
              paging={paging}
              shown={props.data.length}
              isLoading={isLoading}
              previousAttrs={attrs("pagerPrevious")}
              nextAttrs={attrs("pagerNext")}
            />
          )}
        </div>
      ) : (
        showPager && (
          <div {...attrs("pager", props.paginationClassName)}>
            <button type="button" onClick={() => table.previousPage()} disabled={!table.getCanPreviousPage()} {...attrs("pagerPrevious")}>Prev</button>
            <span role="status">
              <span>Page {page}{totalKnown && <> of {table.getPageCount()}</>}</span>{" "}
              <span>{totalKnown ? <>{total} total</> : "Total unknown"}</span>
            </span>
            <button type="button" onClick={() => table.nextPage()} disabled={!totalKnown || !table.getCanNextPage()} {...attrs("pagerNext")}>Next</button>
          </div>
        )
      )}
    </div>
  );
}

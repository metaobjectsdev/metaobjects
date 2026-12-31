// What a whole list draws around its table: the column menu and the pager.

import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { orderGridColumns, rangeWords, type GridLabels, type GridPartAttributes, type UiGridPaging } from "@metaobjectsdev/runtime-web";

export interface ColumnChoice {
  readonly id: string;
  readonly label: string;
}

/** Columns in the person's order; a column the stored order does not know keeps the end. */
export const orderColumns = orderGridColumns;

export interface ColumnMenuProps {
  /** Every column, in the order drawn. */
  readonly columns: readonly ColumnChoice[];
  readonly hidden: readonly string[];
  setHidden(ids: readonly string[]): void;
  setOrder(ids: readonly string[]): void;
}

/** Shows, hides and moves columns. The last visible column cannot be hidden. */
export function ColumnMenu({ columns, hidden, setHidden, setOrder }: ColumnMenuProps): ReactNode {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const refocus = useRef<string | undefined>(undefined);
  const ids = columns.map((c) => c.id);
  const visible = ids.filter((id) => !hidden.includes(id));

  // Moving an item moves its button in the page, which drops the focus.
  useEffect(() => {
    if (refocus.current === undefined) return;
    const name = refocus.current;
    refocus.current = undefined;
    root.current?.querySelectorAll("button").forEach((b) => {
      if (b.getAttribute("aria-label") === name) b.focus();
    });
  });

  const move = (id: string, by: -1 | 1, name: string): void => {
    const at = ids.indexOf(id);
    const to = at + by;
    if (to < 0 || to >= ids.length) return;
    const next = [...ids];
    next.splice(at, 1);
    next.splice(to, 0, id);
    refocus.current = name;
    setOrder(next);
  };
  const onKeyDown = (e: KeyboardEvent): void => {
    if (e.key !== "Escape" || !open) return;
    e.stopPropagation();
    setOpen(false);
    toggle.current?.focus();
  };

  return (
    <div ref={root} className="metaobjects-grid-columns" onKeyDown={onKeyDown}>
      <button ref={toggle} type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
        Columns
      </button>
      {open && (
        <fieldset className="metaobjects-grid-columns-menu">
          <legend>Columns shown, in order</legend>
          <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
            {columns.map((c, i) => {
              const shown = !hidden.includes(c.id);
              const earlier = `Move ${c.label} earlier`;
              const later = `Move ${c.label} later`;
              return (
                <li key={c.id}>
                  <label>
                    <input
                      type="checkbox"
                      checked={shown}
                      disabled={shown && visible.length === 1}
                      onChange={() => setHidden(shown ? [...hidden, c.id] : hidden.filter((h) => h !== c.id))}
                    />{" "}
                    {c.label}
                  </label>{" "}
                  <button type="button" aria-label={earlier} aria-disabled={i === 0} onClick={() => move(c.id, -1, earlier)}>
                    ↑
                  </button>
                  <button
                    type="button"
                    aria-label={later}
                    aria-disabled={i === columns.length - 1}
                    onClick={() => move(c.id, 1, later)}
                  >
                    ↓
                  </button>
                </li>
              );
            })}
          </ul>
          <button
            type="button"
            onClick={() => {
              setHidden([]);
              setOrder([]);
            }}
          >
            Reset columns
          </button>
        </fieldset>
      )}
    </div>
  );
}

function pageWords(paging: UiGridPaging, shown: number): string {
  // A cursor list has no page numbers; with a total it says which rows of how many it shows.
  if (paging.page === undefined) return paging.total !== undefined ? rangeWords(paging, shown) : `${shown} rows on this page`;
  if (paging.pageCount === undefined) return `Page ${paging.page}`;
  return `Page ${paging.page} of ${paging.pageCount}, ${paging.total ?? 0} total`;
}

/** The pager of a whole list, for all three ways of paging. */
export function GridPager({ paging, shown, isLoading, previousAttrs, nextAttrs }: {
  paging: UiGridPaging;
  shown: number;
  isLoading: boolean;
  previousAttrs?: GridPartAttributes | undefined;
  nextAttrs?: GridPartAttributes | undefined;
}): ReactNode {
  const [jump, setJump] = useState<string | undefined>(undefined);
  const goTo = paging.goTo;
  const commit = (): void => {
    const n = Number(jump);
    setJump(undefined);
    if (jump !== undefined && jump.trim() !== "" && Number.isFinite(n) && Math.trunc(n) !== paging.page) goTo?.(n);
  };
  // `aria-disabled`, not `disabled`: pressing Next onto the last page must not drop the focus.
  const step = (label: string, on: boolean, run: () => void, partAttrs?: GridPartAttributes): ReactNode => (
    <button type="button" aria-disabled={!on} onClick={() => (on && !isLoading ? run() : undefined)} {...partAttrs}>
      {label}
    </button>
  );
  return (
    <nav aria-label="Pages" style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
      {step("First", paging.hasPrevious, paging.first)}
      {step("Prev", paging.hasPrevious, paging.previous, previousAttrs)}
      <span role="status">{pageWords(paging, shown)}</span>
      {step("Next", paging.hasNext, paging.next, nextAttrs)}
      {paging.last !== undefined && step("Last", paging.hasNext, paging.last)}
      {goTo !== undefined && (paging.pageCount ?? 1) > 1 && (
        <label>
          Go to page{" "}
          <input
            type="number"
            min={1}
            max={paging.pageCount}
            value={jump ?? paging.page ?? 1}
            onChange={(e) => setJump(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                commit();
              }
            }}
            style={{ width: "5em" }}
          />
        </label>
      )}
      <label>
        Rows per page{" "}
        <select value={paging.pageSize} onChange={(e) => paging.setPageSize(Number(e.target.value))}>
          {paging.pageSizes.map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </select>
      </label>
    </nav>
  );
}

/** The range with Previous and Next, for a table inside a page. */
export function SimplePager(props: {
  paging: UiGridPaging;
  range: string;
  isLoading: boolean;
  labels: GridLabels;
  /** Leave the buttons out while there is one page only. */
  alone: boolean;
  previousAttrs?: GridPartAttributes | undefined;
  nextAttrs?: GridPartAttributes | undefined;
}): ReactNode {
  const { paging, range, isLoading, labels, alone, previousAttrs, nextAttrs } = props;
  const step = (label: string, on: boolean, run: () => void, partAttrs?: GridPartAttributes): ReactNode => (
    <button type="button" aria-disabled={!on} onClick={() => (on && !isLoading ? run() : undefined)} {...partAttrs}>
      {label}
    </button>
  );
  const buttons = !alone || paging.hasPrevious || paging.hasNext;
  if (!buttons && range === "") return null;
  return (
    <nav aria-label="Pages" style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
      <span role="status">{range}</span>
      {buttons && step(labels.previous, paging.hasPrevious, paging.previous, previousAttrs)}
      {buttons && step(labels.next, paging.hasNext, paging.next, nextAttrs)}
    </nav>
  );
}

// Which rows of the whole list a page shows, in every way of paging.

import type { UiGridPaging } from "../ui-catalog.js";

/** The paging of a list that also knows its rows' place in the whole list. */
export interface GridPagingRange extends UiGridPaging {
  /** The first row shown, counted from 1. Absent when it is not known (a list opened at a cursor
   *  whose address does not say how far it is) and when no row is shown. */
  readonly from?: number | undefined;
  /** The last row shown, counted from 1. */
  readonly to?: number | undefined;
}

/** `1–50 of 65`; `3 rows` when they are all here; as much as the list knows otherwise. */
export function rangeWords(paging: GridPagingRange, shown: number): string {
  const rows = paging.from !== undefined && paging.to !== undefined ? `${paging.from}–${paging.to}` : undefined;
  if (paging.total !== undefined && shown < paging.total) return `${rows ?? shown} of ${paging.total}`;
  return rows !== undefined && paging.total === undefined && (paging.hasNext || paging.hasPrevious)
    ? rows
    : `${shown} ${shown === 1 ? "row" : "rows"}`;
}

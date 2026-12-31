// Grid state and its two storage adapters: address (URL query) and local storage.
//
// One typed value covers sort keys, filters, search, page or cursor marker, page size,
// hidden columns, column order, and selection. Older stored snapshots always read cleanly
// with defaults, and future additions (saved views, pinned and resized columns) fit as
// optional properties without breaking stored data.

import qs from "qs";
import { buildFilterQs, screenFieldNames } from "../filter-qs.js";
import { browserAddress, type AddressAdapter, type RecordKey } from "./place.js";

/** Current serialized schema version of {@link GridState}. */
export const GRID_STATE_VERSION = 1 as const;

/** One sort key in priority order (`sort=a:asc,b:desc`). */
export interface GridSortKey {
  readonly field: string;
  readonly order: "asc" | "desc";
}

/** Active filter map in the list request's own shape (accepted by {@link buildFilterQs}). */
export type GridFilterMap = Readonly<Record<string, unknown>>;

/**
 * The complete state of a screen grid.
 *
 * Future optional extensions (§12: saved views, pinned columns, column widths) are added
 * as optional fields without breaking older callers or older persisted snapshots.
 */
export interface GridState {
  readonly version?: number | undefined;
  readonly sort: readonly GridSortKey[];
  readonly filters: GridFilterMap;
  readonly search?: string | undefined;
  /** 1-based page number (used with count/more paging; mutually exclusive with `cursor`). */
  readonly page?: number | undefined;
  /** Opaque cursor marker (`after=<cursor>`; mutually exclusive with `page`). */
  readonly cursor?: string | undefined;
  /** How many rows stand before the page at `cursor`, when it is known. Only ever with a cursor. */
  readonly position?: number | undefined;
  /** Rows per page (`limit=<n>`). */
  readonly pageSize?: number | undefined;
  /** Column entry keys currently hidden. */
  readonly hiddenColumns: readonly string[];
  /** Explicit column entry order; empty means the group's declared order. */
  readonly columnOrder: readonly string[];
  /** Selected row keys (single primitive or composite). */
  readonly selection: readonly RecordKey[];
}

function isRowCount(v: unknown): v is number {
  return typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
}

/** Create a normalized {@link GridState} with defaults for omitted fields. */
export function createGridState(partial: Partial<GridState> = {}): GridState {
  return {
    version: partial.version ?? GRID_STATE_VERSION,
    sort: partial.sort ? partial.sort.slice() : [],
    filters: partial.filters ? { ...partial.filters } : {},
    ...(partial.search !== undefined && partial.search !== "" ? { search: partial.search } : {}),
    ...(partial.cursor !== undefined && partial.cursor !== ""
      ? {
          cursor: partial.cursor,
          ...(isRowCount(partial.position) ? { position: partial.position } : {}),
        }
      : partial.page !== undefined && Number.isInteger(partial.page) && partial.page >= 1
        ? { page: partial.page }
        : {}),
    ...(partial.pageSize !== undefined && Number.isInteger(partial.pageSize) && partial.pageSize >= 1
      ? { pageSize: partial.pageSize }
      : {}),
    hiddenColumns: partial.hiddenColumns ? partial.hiddenColumns.slice() : [],
    columnOrder: partial.columnOrder ? partial.columnOrder.slice() : [],
    selection: partial.selection ? partial.selection.slice() : [],
  };
}

function isStringArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((x) => typeof x === "string");
}

function isRecordKey(v: unknown): v is RecordKey {
  if (typeof v === "string" || typeof v === "number") return true;
  if (typeof v === "object" && v !== null && !Array.isArray(v)) {
    const entries = Object.entries(v);
    return entries.length > 0 && entries.every(([, val]) => typeof val === "string" || typeof val === "number");
  }
  return false;
}

/**
 * Read any previously stored or partial grid state into a valid {@link GridState}.
 *
 * Tolerates:
 * - missing `version` or older versions;
 * - missing fields (filled with safe defaults);
 * - legacy v0 `UiGridState` fields (`sorting: [{ id, desc }]`, `pagination: { pageIndex, pageSize }`, `columnFilters: [{ id, value }]`);
 * - unknown future optional fields (e.g. `pinnedColumns`, `columnWidths`, `viewName`).
 */
export function normalizeGridState(raw: unknown): GridState | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;

  const sort: GridSortKey[] = [];
  if (Array.isArray(obj.sort)) {
    for (const item of obj.sort) {
      if (typeof item === "object" && item !== null) {
        const rec = item as Record<string, unknown>;
        if (typeof rec.field === "string" && rec.field !== "") {
          sort.push({ field: rec.field, order: rec.order === "desc" ? "desc" : "asc" });
        }
      }
    }
  } else if (Array.isArray(obj.sorting)) {
    // Legacy v0 UiGridState shape: `{ id, desc }[]`.
    for (const item of obj.sorting) {
      if (typeof item === "object" && item !== null) {
        const rec = item as Record<string, unknown>;
        if (typeof rec.id === "string" && rec.id !== "") {
          sort.push({ field: rec.id, order: rec.desc === true ? "desc" : "asc" });
        }
      }
    }
  }

  let filters: Record<string, unknown> = {};
  if (typeof obj.filters === "object" && obj.filters !== null && !Array.isArray(obj.filters)) {
    filters = { ...(obj.filters as Record<string, unknown>) };
  } else if (Array.isArray(obj.columnFilters)) {
    // Legacy v0 UiGridState shape: `{ id, value }[]`.
    for (const item of obj.columnFilters) {
      if (typeof item === "object" && item !== null) {
        const rec = item as Record<string, unknown>;
        if (typeof rec.id === "string" && rec.id !== "" && rec.value !== undefined) {
          filters[rec.id] = rec.value;
        }
      }
    }
  }

  const search = typeof obj.search === "string" && obj.search !== "" ? obj.search : undefined;
  const cursor = typeof obj.cursor === "string" && obj.cursor !== "" ? obj.cursor : undefined;

  let page =
    typeof obj.page === "number" && Number.isInteger(obj.page) && obj.page >= 1 ? obj.page : undefined;
  let pageSize =
    typeof obj.pageSize === "number" && Number.isInteger(obj.pageSize) && obj.pageSize >= 1
      ? obj.pageSize
      : undefined;

  if (typeof obj.pagination === "object" && obj.pagination !== null && !Array.isArray(obj.pagination)) {
    const pag = obj.pagination as Record<string, unknown>;
    if (page === undefined && typeof pag.pageIndex === "number" && Number.isInteger(pag.pageIndex) && pag.pageIndex >= 0) {
      page = pag.pageIndex + 1;
    }
    if (pageSize === undefined && typeof pag.pageSize === "number" && Number.isInteger(pag.pageSize) && pag.pageSize >= 1) {
      pageSize = pag.pageSize;
    }
  }

  const hiddenColumns = isStringArray(obj.hiddenColumns) ? obj.hiddenColumns : [];
  const columnOrder = isStringArray(obj.columnOrder) ? obj.columnOrder : [];
  const selection = Array.isArray(obj.selection) ? obj.selection.filter(isRecordKey) : [];

  return createGridState({
    version: GRID_STATE_VERSION,
    sort,
    filters,
    ...(search !== undefined ? { search } : {}),
    ...(cursor !== undefined
      ? { cursor, ...(isRowCount(obj.position) ? { position: obj.position } : {}) }
      : page !== undefined ? { page } : {}),
    ...(pageSize !== undefined ? { pageSize } : {}),
    hiddenColumns,
    columnOrder,
    selection,
  });
}

/**
 * Column filters as the list request writes them. A column's filter may hold alternatives of its
 * own (`{ placedAt: { or: [{ lt: "…" }, { gte: "…" }] } }`: not in that minute); the request has
 * `or` only over whole filters, so they become `{ or: [{ placedAt: { lt } }, { placedAt: { gte } }] }`.
 */
export function gridFiltersToListFilter(filters: GridFilterMap): Record<string, unknown> {
  const plain: Record<string, unknown> = {};
  const alternatives: { readonly or: readonly Record<string, unknown>[] }[] = [];
  for (const [field, value] of Object.entries(filters)) {
    const or = typeof value === "object" && value !== null && !Array.isArray(value) ? (value as { or?: unknown }).or : undefined;
    if (Array.isArray(or)) alternatives.push({ or: or.map((part: unknown) => ({ [field]: part })) });
    else plain[field] = value;
  }
  if (alternatives.length === 0) return plain;
  if (alternatives.length === 1 && plain.or === undefined) return { ...plain, ...alternatives[0] };
  return { and: [...(Object.keys(plain).length > 0 ? [plain] : []), ...alternatives] };
}

/**
 * Convert a {@link GridState} into the list API request's own query object
 * (`filter[...]`, `sort=a:asc,b:desc`, `search`, `limit`, `offset` or `after`).
 */
export function gridStateToListQuery(state: GridState): Record<string, unknown> {
  const out: Record<string, unknown> = gridFiltersToListFilter(state.filters);
  if (state.sort.length > 0) {
    out.sort = state.sort.map((s) => `${s.field}:${s.order}`).join(",");
  }
  if (state.search !== undefined && state.search !== "") {
    out.search = state.search;
  }
  if (state.pageSize !== undefined) {
    out.limit = state.pageSize;
  }
  if (state.cursor !== undefined && state.cursor !== "") {
    out.after = state.cursor;
  } else if (state.page !== undefined && state.page > 1 && state.pageSize !== undefined) {
    out.offset = (state.page - 1) * state.pageSize;
  }
  return out;
}

const GRID_QUERY_KEYS = new Set(["filter", "sort", "search", "limit", "page", "after", "offset", "hide", "cols"]);

/** Serialize a {@link GridState} into a URL query string in the list request's own form. */
export function serializeGridStateQuery(state: GridState): string {
  const parts: string[] = [];
  const top: Record<string, unknown> = {};
  if (state.sort.length > 0) {
    top.sort = state.sort.map((s) => `${s.field}:${s.order}`).join(",");
  }
  if (state.search !== undefined && state.search !== "") top.search = state.search;
  if (state.pageSize !== undefined) top.limit = state.pageSize;

  const topQs = qs.stringify(top);
  if (topQs) parts.push(topQs);
  const filterQs = buildFilterQs(state.filters, screenFieldNames(state.filters));
  if (filterQs) parts.push(filterQs);

  const extra: Record<string, string> = {};
  if (state.cursor !== undefined && state.cursor !== "") {
    extra.after = state.cursor;
    if (state.position !== undefined) extra.position = String(state.position);
  } else if (state.page !== undefined && state.page > 1) {
    extra.page = String(state.page);
  }
  if (state.hiddenColumns.length > 0) extra.hide = state.hiddenColumns.join(",");
  if (state.columnOrder.length > 0) extra.cols = state.columnOrder.join(",");

  const extraQs = qs.stringify(extra);
  if (extraQs) parts.push(extraQs);
  return parts.join("&");
}

function parseSortParam(raw: unknown): GridSortKey[] {
  if (typeof raw !== "string" || raw.trim() === "") return [];
  const out: GridSortKey[] = [];
  for (const part of raw.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const colon = trimmed.indexOf(":");
    if (colon === -1) {
      out.push({ field: trimmed, order: "asc" });
    } else {
      const field = trimmed.slice(0, colon).trim();
      const dir = trimmed.slice(colon + 1).trim().toLowerCase();
      if (field) out.push({ field, order: dir === "desc" ? "desc" : "asc" });
    }
  }
  return out;
}

function parsePositiveInt(raw: unknown): number | undefined {
  if (typeof raw !== "string" || !/^\d+$/.test(raw)) return undefined;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n >= 1 ? n : undefined;
}

/** Parse a URL query string (with or without leading `?`) into a {@link GridState}. */
export function parseGridStateQuery(search: string): GridState | undefined {
  const clean = search.startsWith("?") ? search.slice(1) : search;
  if (!clean) return undefined;
  const parsed = qs.parse(clean, { depth: 10, arrayLimit: 100 }) as Record<string, unknown>;
  const hasAny = Object.keys(parsed).some((k) => GRID_QUERY_KEYS.has(k));
  if (!hasAny) return undefined;

  const sort = parseSortParam(parsed.sort);
  const rawFilter = parsed.filter;
  const filters =
    rawFilter && typeof rawFilter === "object" && !Array.isArray(rawFilter)
      ? { ...(rawFilter as Record<string, unknown>) }
      : {};
  const term = typeof parsed.search === "string" && parsed.search !== "" ? parsed.search : undefined;
  const pageSize = parsePositiveInt(parsed.limit);
  const cursor = typeof parsed.after === "string" && parsed.after !== "" ? parsed.after : undefined;
  const position = typeof parsed.position === "string" && /^\d+$/.test(parsed.position) ? Number(parsed.position) : undefined;
  let page = parsePositiveInt(parsed.page);
  if (page === undefined && cursor === undefined && typeof parsed.offset === "string" && /^\d+$/.test(parsed.offset) && pageSize !== undefined) {
    page = Math.floor(Number(parsed.offset) / pageSize) + 1;
  }
  const hiddenColumns =
    typeof parsed.hide === "string" && parsed.hide !== "" ? parsed.hide.split(",").filter(Boolean) : [];
  const columnOrder =
    typeof parsed.cols === "string" && parsed.cols !== "" ? parsed.cols.split(",").filter(Boolean) : [];

  return createGridState({
    sort,
    filters,
    ...(term !== undefined ? { search: term } : {}),
    ...(cursor !== undefined ? { cursor, position } : page !== undefined ? { page } : {}),
    ...(pageSize !== undefined ? { pageSize } : {}),
    hiddenColumns,
    columnOrder,
  });
}

/** Persistence adapter for a grid's {@link GridState}. */
export interface GridStateAdapter {
  read(gridKey: string): GridState | undefined;
  /** `defaults` is what the list starts with, for an adapter that leaves that unwritten. */
  write(gridKey: string, state: GridState, defaults?: Partial<GridState>): void;
  clear?(gridKey: string): void;
  /** Hear that the stored state may have changed by another hand (Back, Forward, a link to the
   *  same page). The list then reads it again. Returns the way to stop. */
  subscribe?(gridKey: string, listener: () => void): () => void;
}

/** Minimal `Storage` subset accepted by {@link localStorageState} (matches `window.localStorage`). */
export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** The parts of a list's state that can stand in the address, by the names they have there. */
type AddressPart = "search" | "sort" | "limit" | "page" | "after" | "position" | "hide" | "cols";

/**
 * Short names for one list's parameters: `{ search: "find", sort: "sort" }` writes `find=` where
 * `Book.list.search=` stood. `false` keeps a part out of the address. A part not named here keeps
 * the list's key before it.
 */
export type AddressStateNames = Readonly<Partial<Record<AddressPart, string | false>>> & {
  /** A name per filtered field, for a filter on one value: `{ status: "status" }` writes
   *  `status=OPEN`. Any other rule on that field keeps the long form. */
  readonly filters?: Readonly<Record<string, string>> | undefined;
};

/** `title:asc`, as the list request writes it, or `title_asc`. */
export type AddressSortStyle = "colon" | "underscore";

export interface AddressStateOptions {
  /** Router-free address adapter. Defaults to `browserAddress()`. Give it `hashAddress()` when the
   *  whole page address lives after the `#`. */
  readonly address?: AddressAdapter | undefined;
  /** Whether writing state replaces or pushes history entries. Default `"replace"`. */
  readonly mode?: "replace" | "push" | undefined;
  /**
   * Short names, and with them a short address: what a list starts with is then left out. The
   * names carry no list key, so on a page of several lists give a function that names one of them.
   */
  readonly names?: AddressStateNames | ((gridKey: string) => AddressStateNames | undefined) | undefined;
  /** How a sort under a short name is written. Default `"colon"`. */
  readonly sortStyle?: AddressSortStyle | undefined;
}

/** One filter value that fits a short name: `OPEN` or `{ eq: "OPEN" }`. */
function singleValue(filter: unknown): string | undefined {
  const entries = typeof filter === "object" && filter !== null ? Object.entries(filter) : undefined;
  const value = entries === undefined ? filter : entries.length === 1 && entries[0]![0] === "eq" ? entries[0]![1] : undefined;
  return typeof value === "string" || typeof value === "number" || typeof value === "boolean" ? String(value) : undefined;
}

/** `state` without the parts that are the same as in `defaults`. */
function withoutDefaults(state: GridState, defaults: Partial<GridState>): GridState {
  const same = (key: "sort" | "filters" | "search" | "pageSize" | "hiddenColumns" | "columnOrder"): boolean =>
    JSON.stringify(state[key] ?? null) === JSON.stringify(defaults[key] ?? null);
  return {
    ...state,
    ...(same("sort") ? { sort: [] } : {}),
    ...(same("filters") ? { filters: {} } : {}),
    ...(same("search") ? { search: undefined } : {}),
    ...(same("pageSize") ? { pageSize: undefined } : {}),
    ...(same("hiddenColumns") ? { hiddenColumns: [] } : {}),
    ...(same("columnOrder") ? { columnOrder: [] } : {}),
  };
}

/** The name of a query segment as it reads once decoded: `Order.list.filter[status]`. */
function segmentName(segment: string): string {
  const eq = segment.indexOf("=");
  const raw = (eq === -1 ? segment : segment.slice(0, eq)).replace(/\+/g, " ");
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/**
 * Grid state adapter backed by the URL query string.
 *
 * Each parameter carries the list's key before its name (`Order.list.sort=placedAt:desc`), so two
 * lists on one page keep their own filters, order and page. After the key, the parameters are the
 * list request's own. In an address whose screens live after a `#` (`/#/authors`), the parameters
 * join the query before the `#` and the hash stays at the end untouched; give it `hashAddress()`
 * to have them after the `#` (`#/authors?Author.list.sort=name:asc`). Everything else in the
 * address is left as it is. `names` gives a list short parameters instead (`#/authors?sort=…`).
 */
export function addressState(options: AddressStateOptions = {}): GridStateAdapter {
  const address = options.address ?? browserAddress();
  const mode = options.mode ?? "replace";

  const split = (addr: string): { pathname: string; segments: string[]; hash: string } => {
    // A hash screen address (`/#/authors`) is kept whole: everything from the first `#` is the
    // hash, and a `?` inside it is part of the hash, not a query separator.
    const h = addr.indexOf("#");
    const hash = h === -1 ? "" : addr.slice(h);
    const base = h === -1 ? addr : addr.slice(0, h);
    const q = base.indexOf("?");
    return {
      pathname: (q === -1 ? base : base.slice(0, q)) || "/",
      segments: q === -1 ? [] : base.slice(q + 1).split("&").filter(Boolean),
      hash,
    };
  };
  /** The list's own name for a segment, or `undefined` for a segment that is not this list's. */
  const ownName = (gridKey: string, segment: string): string | undefined => {
    const name = segmentName(segment);
    if (!name.startsWith(`${gridKey}.`)) return undefined;
    const own = name.slice(gridKey.length + 1);
    const part = own.split("[")[0]!;
    return GRID_QUERY_KEYS.has(part) || part === "position" ? own : undefined;
  };
  const namesOf = (gridKey: string): AddressStateNames | undefined =>
    typeof options.names === "function" ? options.names(gridKey) : options.names;
  /** What a short parameter stands for in the list request's own words. */
  const fullName = (names: AddressStateNames, segment: string): string | undefined => {
    const name = segmentName(segment);
    const { filters = {}, ...parts } = names;
    const part = Object.entries(parts).find(([, short]) => short === name)?.[0];
    if (part !== undefined) return part;
    const field = Object.entries(filters).find(([, short]) => short === name)?.[0];
    return field === undefined ? undefined : `filter[${field}][eq]`;
  };
  const underscore = options.sortStyle === "underscore";

  const writeQuery = (gridKey: string, own: readonly string[]): void => {
    const { pathname, segments, hash } = split(address.current());
    const names = namesOf(gridKey);
    const others = segments.filter((s) =>
      ownName(gridKey, s) === undefined && (names === undefined || fullName(names, s) === undefined));
    const query = [...others, ...own].join("&");
    // The list's parameters travel in the query, before the #; the hash stays at the end as it is.
    const next = `${query ? `${pathname}?${query}` : pathname}${hash}`;
    if (mode === "push") address.push(next);
    else address.replace(next);
  };

  const keyed = (gridKey: string, segment: string): string => `${encodeURIComponent(gridKey)}.${segment}`;

  /** The state's segments under the names the application chose. */
  const shortSegments = (gridKey: string, names: AddressStateNames, state: GridState): string[] => {
    const filters: Record<string, unknown> = { ...state.filters };
    const short: string[] = [];
    for (const [field, name] of Object.entries(names.filters ?? {})) {
      const value = singleValue(filters[field]);
      if (value === undefined) continue;
      short.push(`${encodeURIComponent(name)}=${encodeURIComponent(value)}`);
      delete filters[field];
    }
    const long = serializeGridStateQuery({ ...state, filters }).split("&").filter(Boolean).flatMap((segment) => {
      const part = segmentName(segment);
      const name = part in names ? names[part as AddressPart] : undefined;
      if (name === false) return [];
      if (name === undefined) return [keyed(gridKey, segment)];
      const value = part === "sort" && underscore
        ? encodeURIComponent(state.sort.map((s) => `${s.field}_${s.order}`).join(","))
        : segment.slice(segment.indexOf("=") + 1);
      return [`${encodeURIComponent(name)}=${value}`];
    });
    return [...long, ...short];
  };

  return {
    read(gridKey: string): GridState | undefined {
      const names = namesOf(gridKey);
      const own = split(address.current()).segments.flatMap((segment) => {
        const eq = segment.indexOf("=");
        const value = eq === -1 ? "" : segment.slice(eq);
        const name = ownName(gridKey, segment);
        if (name !== undefined) return [`${encodeURIComponent(name)}${value}`];
        const full = names === undefined ? undefined : fullName(names, segment);
        if (full === undefined) return [];
        // `title_asc`: the field may have an underscore of its own, so only the last one counts.
        const written = full === "sort" && underscore ? value.replace(/_(asc|desc)(?=,|%2C|$)/gi, ":$1") : value;
        return [`${encodeURIComponent(full)}${written}`];
      });
      return parseGridStateQuery(own.join("&"));
    },
    write(gridKey: string, state: GridState, defaults: Partial<GridState> = {}): void {
      const names = namesOf(gridKey);
      writeQuery(gridKey, names === undefined
        ? serializeGridStateQuery(state).split("&").filter(Boolean).map((s) => keyed(gridKey, s))
        : shortSegments(gridKey, names, withoutDefaults(state, defaults)));
    },
    clear(gridKey: string): void {
      writeQuery(gridKey, []);
    },
    ...(address.subscribe !== undefined
      ? {
          subscribe(_gridKey: string, listener: () => void): () => void {
            // The list belongs to the page it was drawn on. Another page's address, which a panel
            // over the list may take, says nothing about it.
            const page = split(address.current()).pathname;
            return address.subscribe!((now) => {
              if (split(now).pathname === page) listener();
            });
          },
        }
      : {}),
  };
}

export interface LocalStorageStateOptions {
  /** Backing storage. Defaults to `globalThis.localStorage` when available. */
  readonly storage?: StorageLike | undefined;
  /** Key prefix. Default `"metaobjects.grid."`. */
  readonly prefix?: string | undefined;
}

function defaultLocalStorage(): StorageLike | undefined {
  try {
    return typeof globalThis !== "undefined" && "localStorage" in globalThis
      ? (globalThis.localStorage as StorageLike)
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Grid state adapter backed by `localStorage` (or an injected {@link StorageLike}).
 * Older or partial stored states always read cleanly via {@link normalizeGridState}.
 */
export function localStorageState(options: LocalStorageStateOptions = {}): GridStateAdapter {
  const prefix = options.prefix ?? "metaobjects.grid.";
  const getStorage = (): StorageLike | undefined => options.storage ?? defaultLocalStorage();

  return {
    read(gridKey: string): GridState | undefined {
      const store = getStorage();
      if (!store) return undefined;
      try {
        const raw = store.getItem(`${prefix}${gridKey}`);
        if (raw === null) return undefined;
        return normalizeGridState(JSON.parse(raw));
      } catch {
        return undefined;
      }
    },
    write(gridKey: string, state: GridState): void {
      const store = getStorage();
      if (!store) return;
      try {
        store.setItem(`${prefix}${gridKey}`, JSON.stringify(createGridState(state)));
      } catch {
        // Ignore storage quota / private-mode write errors.
      }
    },
    clear(gridKey: string): void {
      const store = getStorage();
      if (!store) return;
      try {
        store.removeItem(`${prefix}${gridKey}`);
      } catch {
        // Ignore storage errors.
      }
    },
  };
}

/** Columns in the person's order; a column the stored order does not know keeps the end. */
export function orderGridColumns<C>(
  columns: readonly C[],
  order: readonly string[],
  idOf: (c: C) => string | undefined,
): C[] {
  if (order.length === 0) return [...columns];
  const rank = (c: C): number => {
    const at = order.indexOf(idOf(c) ?? "");
    return at === -1 ? order.length : at;
  };
  return [...columns].sort((a, b) => rank(a) - rank(b));
}

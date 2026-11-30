// src/view-reads.ts
import type { ViewDescriptor } from "./types.js";

/**
 * Identifier matches, compiled once per name: a wide schema diff revisits the same table
 * and column names across views, and recompiling a RegExp per test would rebuild identical
 * state over and over.
 */
const identifierRes = new Map<string, RegExp>();

/**
 * Does `sql` name `identifier`, quoted or bare? A textual match. It can over-report (a
 * column name that is also an alias, a table name that is also a column), which is the safe
 * direction: a wrongly recreated view costs a drop and a create, a missed one fails the
 * table change at apply.
 */
export function sqlNamesIdentifier(sql: string, identifier: string): boolean {
  let re = identifierRes.get(identifier);
  if (re === undefined) {
    const escaped = identifier.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    re = new RegExp(`(?<![A-Za-z0-9_])"?${escaped}"?(?![A-Za-z0-9_])`, "i");
    identifierRes.set(identifier, re);
  }
  return re.test(sql);
}

/**
 * Does the view in the database read `table`, by the name the table has there? The body an
 * engine stores names every table it reads: Postgres deparses it, SQLite keeps it verbatim.
 * A live view with no recorded body is taken to read it.
 */
export function liveViewReadsTable(live: ViewDescriptor, table: string): boolean {
  return live.sql === undefined || sqlNamesIdentifier(live.sql, table);
}

/** A qualifier before `.*`: `o.`, `"o".`, `public.orders.`. */
const STAR_QUALIFIER = String.raw`(?:(?:\w+|"(?:[^"]|"")*")\s*\.\s*)*`;
/**
 * `*` or `qualifier.*` as a select-list item: right after `SELECT` (with `ALL`, `DISTINCT` or
 * `DISTINCT ON (...)`) or a comma, and followed by a comma or `FROM`.
 */
const SELECT_LIST_STAR_RE = new RegExp(
  String.raw`(?:\bselect(?:\s+all|\s+distinct(?:\s+on\s*\([^)]*\))?)?|,)\s*${STAR_QUALIFIER}\*\s*(?:,|\bfrom\b)`,
  "i",
);

/**
 * Does the body select `*` or `alias.*` as a column list? `count(*)`, `price * qty` and a
 * `/* comment *\/` are not column lists.
 */
export function viewSelectsStar(sql: string): boolean {
  return SELECT_LIST_STAR_RE.test(sql);
}

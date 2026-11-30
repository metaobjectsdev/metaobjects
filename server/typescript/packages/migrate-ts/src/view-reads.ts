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
/** `(...)` holding up to two further levels of balanced parentheses: `(lower(trim(x)))`. */
const BALANCED_PARENS = String.raw`\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)`;
/**
 * `*` or `qualifier.*` as a select-list item: right after `SELECT` (with `ALL`, `DISTINCT` or
 * `DISTINCT ON (...)`) or a comma, and followed by a comma or `FROM`.
 */
const SELECT_LIST_STAR_RE = new RegExp(
  String.raw`(?:\bselect(?:\s+all|\s+distinct(?:\s+on\s*${BALANCED_PARENS})?)?|,)\s*${STAR_QUALIFIER}\*\s*(?:,|\bfrom\b)`,
  "i",
);

/**
 * `sql` with every `-- line` and `/* block *\/` comment outside a `'…'` literal or a `"…"`
 * identifier replaced by one space.
 */
function stripSqlComments(sql: string): string {
  let out = "";
  let i = 0;
  const n = sql.length;
  while (i < n) {
    const ch = sql[i] as string;
    if (ch === "'" || ch === '"') {
      let j = i + 1;
      while (j < n) {
        if (sql[j] === ch) {
          if (sql[j + 1] === ch) { j += 2; continue; }
          j++;
          break;
        }
        j++;
      }
      out += sql.slice(i, j);
      i = j;
    } else if (ch === "-" && sql[i + 1] === "-") {
      const eol = sql.indexOf("\n", i);
      i = eol === -1 ? n : eol;
      out += " ";
    } else if (ch === "/" && sql[i + 1] === "*") {
      const end = sql.indexOf("*/", i + 2);
      i = end === -1 ? n : end + 2;
      out += " ";
    } else {
      out += ch;
      i++;
    }
  }
  return out;
}

/**
 * Does the body select `*` or `alias.*` as a column list? `count(*)`, `price * qty` and a
 * comment are not column lists.
 */
export function viewSelectsStar(sql: string): boolean {
  return SELECT_LIST_STAR_RE.test(stripSqlComments(sql));
}

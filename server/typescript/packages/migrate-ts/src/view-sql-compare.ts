// view-sql-compare.ts — the SQLITE/D1 comparator for view definition SQL.
//
// SCOPE — read this before reusing it. This comparator is sound ONLY on engines that
// store view SQL VERBATIM. SQLite and D1 do: `sqlite_master.sql` hands back the exact
// `CREATE VIEW <name> AS <body>` text we wrote, so normalizing away whitespace and the
// CREATE wrapper leaves two strings that genuinely can be equal.
//
// It is NOT usable on Postgres, and used to be. Postgres does not store view SQL — it
// stores the parse tree, and `pg_get_viewdef()` DEPARSES it back in Postgres's own
// style (lowercased functions, `LEFT OUTER JOIN` rewritten to `LEFT JOIN`,
// parenthesized FROM items and ON predicates, redundant aliases dropped). The text we
// emitted therefore NEVER comes back, this comparator returned false every single
// time, and `replace-view` fired on every migrate for every view, forever — while
// `verify --db` stayed permanently red for any project with a projection. Postgres now
// compares FINGERPRINTS instead (see view-fingerprint.ts), which never consults the
// deparser at all. Do not point this function at Postgres again.
//
// normalizeViewSql strips a leading `CREATE [OR REPLACE] VIEW <name> AS`, collapses
// whitespace runs OUTSIDE quoted literals and identifiers, and drops a trailing `;`.
// It does NOT lower-case: SQLite stores the text verbatim, so an exact comparison is
// sound, and a case change inside a literal (`status = 'Active'` vs `'active'`) or a
// whitespace change inside one (`'a  b'` vs `'a b'`) is a real change of the view. The
// name regex matches one whitespace/`(`-free token, so a quoted view name containing a
// space would not strip cleanly — a non-issue for generated identifiers.

const CREATE_VIEW_PREFIX =
  /^\s*create\s+(?:or\s+replace\s+)?(?:temp(?:orary)?\s+)?view\s+(?:if\s+not\s+exists\s+)?[^\s(]+(?:\s*\([^)]*\))?\s+as\s+/i;

/**
 * Collapse every whitespace run to one space, except inside `'…'` literals, `"…"` and
 * `` `…` `` identifiers (doubled quote = escape), which are copied verbatim.
 */
export function collapseWhitespaceOutsideQuotes(sql: string): string {
  let out = "";
  let i = 0;
  const n = sql.length;
  while (i < n) {
    const ch = sql[i] as string;
    if (ch === "'" || ch === '"' || ch === "`") {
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
    } else if (/\s/.test(ch)) {
      while (i < n && /\s/.test(sql[i] as string)) i++;
      out += " ";
    } else {
      out += ch;
      i++;
    }
  }
  return out;
}

/**
 * Collapse a view definition (full `CREATE VIEW ... AS body` OR a bare body)
 * to a canonical, comparable string. Whitespace- (outside quotes) and wrapper-insensitive; case-sensitive.
 */
export function normalizeViewSql(sql: string): string {
  return collapseWhitespaceOutsideQuotes(sql.replace(CREATE_VIEW_PREFIX, ""))
    .replace(/;\s*$/, "")
    .trim();
}

/** True when two view definitions are equivalent after normalization. */
export function viewSqlEquals(a: string | undefined, b: string | undefined): boolean {
  if (a === undefined || b === undefined) return false;
  return normalizeViewSql(a) === normalizeViewSql(b);
}

/** Characters of shared text kept before the first difference, so the excerpt has context. */
const DIFFERENCE_LEAD = 20;
/** Characters kept from each side, starting at the excerpt's first character. */
const DIFFERENCE_SPAN = 60;

/**
 * Where two view definitions first differ, as each side's NORMALIZED text (see
 * `normalizeViewSql`) from a little before the first differing character. `undefined` when
 * they are equal. A reader sees the difference itself rather than two whole bodies to
 * compare by eye: a quoting or alias change in a long report view is otherwise invisible.
 */
export function firstViewSqlDifference(
  expected: string,
  actual: string,
): { expected: string; actual: string } | undefined {
  const e = normalizeViewSql(expected);
  const a = normalizeViewSql(actual);
  if (e === a) return undefined;
  let i = 0;
  while (i < e.length && i < a.length && e[i] === a[i]) i++;
  const start = Math.max(0, i - DIFFERENCE_LEAD);
  const excerpt = (s: string): string => {
    const end = start + DIFFERENCE_SPAN;
    return `${start > 0 ? "…" : ""}${s.slice(start, end)}${end < s.length ? "…" : ""}`;
  };
  return { expected: excerpt(e), actual: excerpt(a) };
}

/**
 * Where the select list ends in a normalized body: its first `FROM` outside parentheses and
 * quotes, so the `FROM` in `EXTRACT(YEAR FROM x)` or in a subquery does not end it.
 */
function selectListEnd(s: string): number {
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i] as string;
    if (ch === "'" || ch === '"' || ch === "`") {
      let j = i + 1;
      while (j < s.length) {
        if (s[j] === ch) {
          if (s[j + 1] === ch) { j += 2; continue; }
          break;
        }
        j++;
      }
      i = j;
    } else if (ch === "(") {
      depth++;
    } else if (ch === ")") {
      if (depth > 0) depth--;
    } else if (depth === 0 && /\s/.test(ch) && /^from\b/i.test(s.slice(i + 1, i + 6))) {
      return i;
    }
  }
  return s.length;
}

/**
 * Do two view definitions first differ inside their select lists, before either one's first top-level
 * `FROM`? `false` when they are equal.
 */
export function firstViewSqlDifferenceInSelectList(expected: string, actual: string): boolean {
  const e = normalizeViewSql(expected);
  const a = normalizeViewSql(actual);
  if (e === a) return false;
  let i = 0;
  while (i < e.length && i < a.length && e[i] === a[i]) i++;
  return i <= selectListEnd(e) && i <= selectListEnd(a);
}

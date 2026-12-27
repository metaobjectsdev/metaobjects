// The pure SQL text of the unique-index duplicate check. It imports no query builder, because
// the offline entry reaches it through the Postgres emitter and `meta gen` loads none.

export function quoteIdent(ident: string): string {
  return `"${ident.replace(/"/g, '""')}"`;
}

/**
 * Split a comma-separated index `@expr` key list at depth 0 (outside parens and quotes),
 * stripping any trailing ASC/DESC/NULLS ordering modifier from each key item so each item
 * is a valid SQL value expression for `PARTITION BY`, `GROUP BY`, and `IS NOT NULL`.
 */
export function splitIndexKeyExpressions(expr: string): string[] {
  const items: string[] = [];
  let depth = 0;
  let start = 0;
  let i = 0;
  const n = expr.length;
  while (i < n) {
    const ch = expr[i]!;
    if (ch === "'" || ch === '"') {
      i++;
      while (i < n) {
        if (expr[i] === ch) {
          if (expr[i + 1] === ch) { i += 2; continue; }
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    if (ch === "(") depth++;
    else if (ch === ")" && depth > 0) depth--;
    else if (ch === "," && depth === 0) {
      const piece = stripKeyOrdering(expr.slice(start, i));
      if (piece.length > 0) items.push(piece);
      start = i + 1;
    }
    i++;
  }
  const tail = stripKeyOrdering(expr.slice(start));
  if (tail.length > 0) items.push(tail);
  return items;
}

function stripKeyOrdering(item: string): string {
  return item
    .trim()
    .replace(/\s+(?:ASC|DESC)(?:\s+NULLS\s+(?:FIRST|LAST))?$/i, "")
    .replace(/\s+NULLS\s+(?:FIRST|LAST)$/i, "")
    .trim();
}

export function keyExpressionsOf(
  columns: readonly string[],
  expr: string | undefined,
  resolveColumn?: (col: string) => string,
): string[] {
  if (expr !== undefined) return splitIndexKeyExpressions(expr);
  return columns.map((c) => quoteIdent(resolveColumn ? resolveColumn(c) : c));
}

export function duplicateFilterWhereSql(keyExprs: readonly string[], where: string | undefined): string {
  const parts: string[] = [];
  if (where !== undefined) parts.push(`(${where})`);
  // Postgres (default NULLS DISTINCT) and SQLite both treat NULL key parts as distinct,
  // so only rows where every key expression is non-null can conflict.
  for (const k of keyExprs) parts.push(`(${k}) IS NOT NULL`);
  return parts.join(" AND ");
}

/**
 * Exact read-only SELECT returning every offending row for a unique index (columns or `@expr`,
 * with optional partial-index `where`). Works identically on Postgres and SQLite.
 */
export function uniqueIndexDuplicateSelectSql(
  tableRef: string,
  columns: readonly string[],
  expr: string | undefined,
  where: string | undefined,
): string {
  const keys = keyExpressionsOf(columns, expr);
  const whereSql = duplicateFilterWhereSql(keys, where);
  return (
    `SELECT * FROM (` +
    `SELECT *, COUNT(*) OVER (PARTITION BY ${keys.join(", ")}) AS _dup_count ` +
    `FROM ${tableRef} WHERE ${whereSql}` +
    `) AS _dups WHERE _dup_count > 1;`
  );
}

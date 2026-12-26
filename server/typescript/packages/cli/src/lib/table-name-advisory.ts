// Declared table names typed inside SQL text, for the `table-name` rule of the anti-pattern scan
// (anti-patterns.ts). A string that IS a generated name, whole, belongs to `retyped-generated-name`
// (cleanup-advisory.ts), so the two never report the same literal.

import type { MetaRoot } from "@metaobjectsdev/metadata";
import { resolveObjectNames } from "@metaobjectsdev/codegen-ts";

/** The `names` generator's catalog name: it exports the table constants. */
const NAMES_GENERATOR = "names";
/** The keys a names artifact gives a relation a FROM clause can read. */
const RELATION_KEYS = ["table", "view", "materializedView"] as const;

/** Declared relation name → the generated constant holding it, or undefined when none is generated. */
export type DeclaredTables = ReadonlyMap<string, string | undefined>;

/** The tables and views the project's own objects declare. */
export function declaredTables(
  root: MetaRoot,
  activeGeneratorNames: readonly string[],
  imported?: (fqn: string) => boolean,
): DeclaredTables {
  const hasConstants = activeGeneratorNames.includes(NAMES_GENERATOR);
  const out = new Map<string, string | undefined>();
  for (const obj of root.objects()) {
    if (obj.isAbstract || imported?.(obj.resolutionKey()) === true) continue;
    const names = resolveObjectNames(obj);
    if (names === undefined) continue;
    for (const [role, source] of Object.entries(names.sources)) {
      for (const key of RELATION_KEYS) {
        const name = source[key];
        // A subtype sharing its base's table never takes the name from the base.
        if (name === undefined || (names.inheritsSource && out.has(name))) continue;
        out.set(name, hasConstants ? `${obj.name}Names.sources.${role}.${key}` : undefined);
      }
    }
  }
  return out;
}

/**
 * Every string and template literal in TypeScript or JavaScript text, with the offset it starts
 * at. A `${…}` becomes `?` padding of its own length, so offsets hold and an interpolated name is
 * never read as a typed one; a literal inside it is returned as its own entry.
 */
function literals(text: string): { value: string; at: number }[] {
  const out: { value: string; at: number }[] = [];
  /** Read code from `i`; inside a `${`, stop after the `}` that closes it. */
  const code = (i: number, nested: boolean): number => {
    let depth = 0;
    while (i < text.length) {
      const c = text[i]!;
      if (c === "/" && text[i + 1] === "/") {
        const end = text.indexOf("\n", i);
        i = end < 0 ? text.length : end;
      } else if (c === "/" && text[i + 1] === "*") {
        const end = text.indexOf("*/", i + 2);
        i = end < 0 ? text.length : end + 2;
      } else if (c === '"' || c === "'" || c === "`") {
        i = literal(i);
      } else {
        if (nested && c === "{") depth++;
        if (nested && c === "}" && depth-- === 0) return i + 1;
        i++;
      }
    }
    return i;
  };
  const literal = (open: number): number => {
    const quote = text[open]!;
    let value = "";
    let i = open + 1;
    while (i < text.length && text[i] !== quote) {
      // A plain quote never spans lines: this one was an apostrophe or part of a regex.
      if (text[i] === "\n" && quote !== "`") return i;
      if (quote === "`" && text.startsWith("${", i)) {
        const end = code(i + 2, true);
        value += "?".repeat(end - i);
        i = end;
      } else {
        const width = text[i] === "\\" ? 2 : 1;
        value += text.slice(i, i + width);
        i += width;
      }
    }
    out.push({ value, at: open + 1 });
    return i + 1;
  };
  code(0, false);
  return out;
}

// Text that is clearly SQL: a statement opening in capitals, or in lower case with the
// punctuation of a statement, so "select one from orders" in a message is not a query.
const SQL_TEXT: readonly RegExp[] = [
  /^\s*\(?\s*(?:WITH\s+(?:RECURSIVE\s+)?[\w"]+\s+AS\b|SELECT\s|INSERT\s+INTO\s|UPDATE\s+\S+\s+(?:\w+\s+)?SET\s|DELETE\s+FROM\s|MERGE\s+INTO\s|TRUNCATE\s+TABLE\s)/,
  /^\s*\(?\s*(?:with\s+[\w"]+\s+as\s*\(|select\s+(?:distinct\s+)?(?:\*|[\w"]+\s*[.,(])|insert\s+into\s+\S+\s*(?:\(|values\b|select\b)|update\s+\S+\s+(?:\w+\s+)?set\s+[\w"]+\s*=|delete\s+from\s+\S+\s+where\s)/,
];
// The relation after a table keyword, with an optional schema. The last segment is its name.
const TABLE_REFERENCE = /\b(?:FROM|JOIN|INTO|UPDATE|TABLE)\s+(?:ONLY\s+)?((?:\\?["`]?\w+\\?["`]?\s*\.\s*)?)(\\?["`]?)(\w+)/gi;
// The database's own catalog: `information_schema.columns` is never the project's `columns`.
const SYSTEM_SCHEMA = /information_schema|pg_catalog/i;

/** The declared tables a file types inside SQL text, one entry per place, with its 1-based line. */
export function typedTableNames(text: string, tables: DeclaredTables): { line: number; table: string }[] {
  const out: { line: number; table: string }[] = [];
  for (const { value, at } of literals(text)) {
    if (!SQL_TEXT.some((re) => re.test(value))) continue;
    for (const m of value.matchAll(TABLE_REFERENCE)) {
      const table = m[3]!;
      if (!tables.has(table) || SYSTEM_SCHEMA.test(m[1]!)) continue;
      const offset = at + m.index + m[0].length - table.length;
      out.push({ line: text.slice(0, offset).split("\n").length, table });
    }
  }
  return out;
}

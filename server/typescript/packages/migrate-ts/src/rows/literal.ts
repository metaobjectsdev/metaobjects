// The one place a value from a rows file becomes SQL text.
//
// A value is first typed against its field (rows/encode.ts), so what arrives here is already a
// number, a yes/no, a text or JSON. A text is quoted by doubling its quotes, which is the whole
// escape on both engines (Postgres with `standard_conforming_strings`, its default).

import type { Dialect } from "../types.js";

/** A typed value, ready to be written for either engine. */
export type Literal =
  | { kind: "null" }
  | { kind: "boolean"; value: boolean }
  /** An exact number: digits, an optional sign, fraction and exponent. */
  | { kind: "number"; text: string }
  /** An exact decimal: written bare on Postgres; quoted on SQLite, which converts by the column. */
  | { kind: "decimal"; text: string }
  | { kind: "text"; text: string }
  | { kind: "json"; text: string }
  /** A native array on Postgres, whose elements are texts; JSON text on SQLite. */
  | { kind: "array"; elements: (string | null)[]; json: string };

const NUMBER = /^-?\d+(\.\d+)?([eE][-+]?\d+)?$/;

/**
 * `text` as a string literal.
 *
 * Two characters are never written as they are, because a tool between the file and the database
 * may change them: a carriage return (git and editors rewrite line ends), and on Postgres the
 * `${` that Flyway reads as the start of a placeholder.
 */
export function quoteText(text: string, dialect: Dialect): string {
  if (text.includes("\0")) throw new Error("a text value cannot hold the character U+0000");
  const quoted = `'${text.replace(/'/g, "''")}'`;
  if (!text.includes("\r") && !text.includes("${")) return quoted;
  if (dialect === "postgres") {
    const body = text
      .replace(/\\/g, "\\\\")
      .replace(/'/g, "''")
      .replace(/\r/g, "\\r")
      .replace(/\$\{/g, "$\\173");
    return `E'${body}'`;
  }
  const pieces = text
    .split(/(\r|\$(?=\{))/)
    .filter((p) => p !== "")
    .map((p) => (p === "\r" ? "char(13)" : `'${p.replace(/'/g, "''")}'`));
  return `(${pieces.join(" || ")})`;
}

function arrayText(elements: readonly (string | null)[]): string {
  const one = (e: string | null): string =>
    e === null ? "NULL" : `"${e.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
  return `{${elements.map(one).join(",")}}`;
}

function numberText(text: string): string {
  if (!NUMBER.test(text)) throw new Error(`not a number: ${text}`);
  return text;
}

/** The literal as an INSERT, a WHERE or an UPDATE writes it. */
export function renderLiteral(literal: Literal, dialect: Dialect): string {
  switch (literal.kind) {
    case "null": return "NULL";
    case "boolean": return literal.value ? "TRUE" : "FALSE";
    case "number": return numberText(literal.text);
    case "decimal":
      return dialect === "postgres" ? numberText(literal.text) : `'${numberText(literal.text)}'`;
    case "text": return quoteText(literal.text, dialect);
    case "json": return quoteText(literal.text, dialect);
    case "array":
      return dialect === "postgres"
        ? quoteText(arrayText(literal.elements), dialect)
        : quoteText(literal.json, dialect);
  }
}

/** A test that `column` holds the literal, true or false and never NULL. */
export function renderIsSame(column: string, literal: Literal, dialect: Dialect): string {
  if (literal.kind === "null") return `${column} IS NULL`;
  if (dialect !== "postgres") {
    const value = renderLiteral(literal, dialect);
    // The same JSON may be stored with other spacing; text that is not JSON is compared as text.
    return literal.kind === "json" || literal.kind === "array"
      ? `CASE WHEN json_valid(${column}) THEN json(${column}) ELSE ${column} END IS json(${value})`
      : `${column} IS ${value}`;
  }
  if (literal.kind === "json") {
    return `${column}::jsonb IS NOT DISTINCT FROM ${renderLiteral(literal, dialect)}::jsonb`;
  }
  // Quoted, so Postgres reads the value as the column's own type: a bare 0.1 is a numeric, and
  // no `real` column equals it.
  const value =
    literal.kind === "boolean" ? `'${String(literal.value)}'`
    : literal.kind === "number" || literal.kind === "decimal" ? `'${numberText(literal.text)}'`
    : renderLiteral(literal, dialect);
  return `${column} IS NOT DISTINCT FROM ${value}`;
}

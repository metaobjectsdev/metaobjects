/**
 * A small writer for Terraform's language, laid out the way `terraform fmt` leaves it: two-space
 * indents, and `=` aligned across each run of single-line attributes. A string is always a literal
 * (`${` and `%{` are escaped); a reference or a call is written with `expr`.
 */

export interface Expr {
  readonly expr: string;
}
/** A call with one argument, such as `jsonencode({ … })`. */
export interface Call {
  readonly call: string;
  readonly value: Value;
}
export type Value = string | number | boolean | Expr | Call | readonly Value[] | { readonly [key: string]: Value };

export interface Attr {
  readonly kind: "attr";
  readonly name: string;
  readonly value: Value;
}
export interface Block {
  readonly kind: "block";
  readonly type: string;
  readonly labels: readonly string[];
  readonly body: readonly Item[];
  /** Written after the opening brace: Terraform prints that line with an error in the block. */
  readonly note?: string;
}
export interface Comment {
  readonly kind: "comment";
  readonly text: string;
}
export type Item = Attr | Block | Comment;

export const expr = (text: string): Expr => ({ expr: text });
export const attr = (name: string, value: Value): Attr => ({ kind: "attr", name, value });
export const comment = (text: string): Comment => ({ kind: "comment", text });
export const block = (type: string, labels: readonly string[], body: readonly Item[], note?: string): Block => ({
  kind: "block",
  type,
  labels,
  body,
  ...(note !== undefined ? { note } : {}),
});

const INLINE_LIST = 100;
const isExpr = (v: Value): v is Expr => typeof v === "object" && !Array.isArray(v) && typeof (v as Expr).expr === "string";
const isCall = (v: Value): v is Call => typeof v === "object" && !Array.isArray(v) && typeof (v as Call).call === "string";
const isList = (v: Value): v is readonly Value[] => Array.isArray(v);
const pad = (depth: number): string => "  ".repeat(depth);

/** A quoted literal: no `${` or `%{` in it is ever evaluated. */
export function quoted(text: string): string {
  return JSON.stringify(text).replace(/([$%])\{/g, "$1$1{");
}

function value(v: Value, depth: number): string {
  if (typeof v === "string") return quoted(v);
  if (typeof v !== "object") return String(v);
  if (isExpr(v)) return v.expr;
  if (isCall(v)) return `${v.call}(${value(v.value, depth)})`;
  if (isList(v)) {
    const inline = `[${v.map((x) => value(x, depth)).join(", ")}]`;
    if (!inline.includes("\n") && inline.length <= INLINE_LIST) return inline;
    return `[\n${v.map((x) => `${pad(depth + 1)}${value(x, depth + 1)},\n`).join("")}${pad(depth)}]`;
  }
  const entries = Object.entries(v);
  if (entries.length === 0) return "{}";
  const rows = entries.map(([k, x]): [string, string] => [/^[A-Za-z_][A-Za-z0-9_-]*$/.test(k) ? k : quoted(k), value(x, depth + 1)]);
  return `{\n${aligned(rows, depth + 1).join("\n")}\n${pad(depth)}}`;
}

/** `name = value` rows, `=` aligned across each run of single-line values. */
function aligned(rows: readonly (readonly [string, string])[], depth: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < rows.length; ) {
    let end = i;
    while (end < rows.length && !rows[end]![1].includes("\n")) end++;
    const width = Math.max(0, ...rows.slice(i, end).map(([name]) => name.length));
    for (; i < end; i++) out.push(`${pad(depth)}${rows[i]![0].padEnd(width)} = ${rows[i]![1]}`);
    if (i < rows.length) {
      out.push(`${pad(depth)}${rows[i]![0]} = ${rows[i]![1]}`);
      i++;
    }
  }
  return out;
}

function lines(items: readonly Item[], depth: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < items.length; ) {
    const item = items[i]!;
    // A blank line parts a nested block from what is above it, and a comment stays on what it is about.
    if (i > 0 && items[i - 1]!.kind !== "comment" && (item.kind !== "attr" || items[i - 1]!.kind === "block")) out.push("");
    if (item.kind === "attr") {
      const start = i;
      while (i < items.length && items[i]!.kind === "attr") i++;
      out.push(...aligned(items.slice(start, i).map((a) => [(a as Attr).name, value((a as Attr).value, depth)] as const), depth));
      continue;
    }
    if (item.kind === "comment") out.push(...item.text.split("\n").map((l) => `${pad(depth)}# ${l}`.trimEnd()));
    else {
      const head = `${pad(depth)}${[item.type, ...item.labels.map(quoted)].join(" ")} {`;
      if (item.body.length === 0) out.push(`${head}}`);
      else out.push(item.note === undefined ? head : `${head} # ${item.note}`, ...lines(item.body, depth + 1), `${pad(depth)}}`);
    }
    i++;
  }
  return out;
}

/** A whole file: its header comment, then each item, a blank line between them. */
export function hclFile(header: string, items: readonly Item[]): string {
  return `${[`# ${header}`, "", ...lines(items, 0)].join("\n")}\n`;
}

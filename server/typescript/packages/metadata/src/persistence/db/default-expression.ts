// Which of a field's two defaults applies, and is it a value or a SQL expression?
//
// `@default` is a plain value. `@dbDefault` is a SQL expression the database works out. The
// one overlap is the list below: before `@dbDefault` existed, `@default` carried these
// spellings, and models written that way keep working. The list is matched whole and is the
// same in every port (`fixtures/default-expression-conformance/expected.json`). Nothing else is
// read as SQL, so `Untitled()` is text.

import type { ModelRule, ModelRuleFinding } from "../../model-rules.js";
import { TYPE_FIELD } from "../../shared/base-types.js";
import type { MetaData } from "../../shared/meta-data.js";
import type { MetaRoot } from "../../shared/meta-root.js";
import { FIELD_ATTR_DEFAULT, FIELD_SUBTYPE_ENUM } from "../../core/field/field-constants.js";
import { isOwnTopLevel } from "../../core/systems/systems-rules.js";
import { FIELD_ATTR_DB_DEFAULT } from "./db-constants.js";

/** The `@default` spellings still read as a database expression, lower-cased. Closed: a new
 *  expression is written as `@dbDefault`. */
export const DATABASE_DEFAULT_SPELLINGS = [
  "now",
  "now()",
  "current_timestamp",
  "current_date",
  "current_time",
  "gen_random_uuid()",
] as const;

/** The SQL a listed `@default` spelling stands for, or undefined when the value is plain.
 *  Bare `now` is not SQL, so it reads as `now()`; every other spelling is kept as written. */
export function databaseDefaultSpelling(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const lower = value.toLowerCase();
  if (!(DATABASE_DEFAULT_SPELLINGS as readonly string[]).includes(lower)) return undefined;
  return lower === "now" ? "now()" : value;
}

/** The SQL expression the database fills this field with, or undefined when it has none. */
export function databaseDefaultExpression(field: MetaData): string | undefined {
  // ADR-0039: resolving — both attributes are inherited through extends.
  const declared = field.attr(FIELD_ATTR_DB_DEFAULT);
  if (typeof declared === "string") return declared;
  // An enum's @default names a member, so a member called `now` is a value.
  if (field.subType === FIELD_SUBTYPE_ENUM) return undefined;
  return databaseDefaultSpelling(field.attr(FIELD_ATTR_DEFAULT));
}

/** The field's `@default` when it is a plain value; undefined when the database fills it. */
export function plainDefault(field: MetaData): unknown {
  return databaseDefaultExpression(field) === undefined ? field.attr(FIELD_ATTR_DEFAULT) : undefined;
}

/** True when either attribute gives the field a starting value, so a create may omit it. */
export function hasStartingValue(field: MetaData): boolean {
  return field.attr(FIELD_ATTR_DEFAULT) !== undefined || field.attr(FIELD_ATTR_DB_DEFAULT) !== undefined;
}

/** True when `expression` is the current time in one of its two common spellings. */
export function isCurrentTimestampExpression(expression: string | undefined): boolean {
  const lower = expression?.toLowerCase();
  return lower === "now()" || lower === "current_timestamp";
}

/** A `@default` holds one of the old database-expression spellings. */
export const WARN_DEFAULT_IS_EXPRESSION = "WARN_DEFAULT_IS_EXPRESSION";

/** The rule id registered under `metaobjects-db`. */
export const DEFAULT_IS_EXPRESSION_RULE_ID = "default-is-expression";

function checkField(owner: string | undefined, field: MetaData, out: ModelRuleFinding[]): void {
  if (field.subType === FIELD_SUBTYPE_ENUM) return;
  // ADR-0039 sanctioned own: reported once, on the field that declares the value.
  const value = field.ownAttr(FIELD_ATTR_DEFAULT);
  const expression = databaseDefaultSpelling(value);
  if (expression === undefined) return;
  out.push({
    severity: "warn",
    code: WARN_DEFAULT_IS_EXPRESSION,
    node: field,
    message:
      `field "${owner === undefined ? "" : `${owner}.`}${field.name}" sets @default: "${String(value)}", which is ` +
      `read as a database expression. @default is for a plain value; write @dbDefault: "${expression}" ` +
      "(or run `meta upgrade --apply`).",
  });
}

export const defaultIsExpressionRule: ModelRule = {
  id: DEFAULT_IS_EXPRESSION_RULE_ID,
  description: "Advises when @default holds a database expression that belongs in @dbDefault.",
  check(root: MetaRoot): ModelRuleFinding[] {
    const out: ModelRuleFinding[] = [];
    // ADR-0039 sanctioned own: the root has no super chain, and an inherited field is
    // reported once, on the base that declares it.
    for (const top of root.ownChildren()) {
      if (!isOwnTopLevel(root, top)) continue;
      if (top.type === TYPE_FIELD) checkField(undefined, top, out);
      else for (const child of top.ownChildren()) if (child.type === TYPE_FIELD) checkField(top.name, child, out);
    }
    return out;
  },
};

/** True when one pair of parentheses encloses the whole expression, so `(a) || (b)` is false. */
export function isParenthesizedSql(expression: string): boolean {
  if (!expression.startsWith("(")) return false;
  const bare = expression.replace(/'(?:[^']|'')*'|"(?:[^"]|"")*"/g, (quoted) => "x".repeat(quoted.length));
  let depth = 0;
  for (let i = 0; i < bare.length; i++) {
    if (bare[i] === "(") depth++;
    else if (bare[i] === ")" && --depth === 0) return i === bare.length - 1;
  }
  return false;
}

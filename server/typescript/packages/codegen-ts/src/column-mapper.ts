// Field-type → Drizzle column type mapping. Per design §6.
// Uses the typed MetaField.validators() accessor (effective — includes inherited) for all validator checks.

import type { MetaField, MetaObject, MetaRoot } from "@metaobjectsdev/metadata";
import { isMetaObject, tableLookupIndexesOf } from "@metaobjectsdev/metadata";
import { tphStorageObject } from "./tph.js";
import {
  FIELD_SUBTYPE_STRING,
  FIELD_SUBTYPE_INT,
  FIELD_SUBTYPE_LONG,
  FIELD_SUBTYPE_CURRENCY,
  FIELD_SUBTYPE_DOUBLE,
  FIELD_SUBTYPE_FLOAT,
  FIELD_SUBTYPE_DECIMAL,
  FIELD_SUBTYPE_BOOLEAN,
  FIELD_SUBTYPE_DATE,
  FIELD_SUBTYPE_TIME,
  FIELD_SUBTYPE_TIMESTAMP,
  FIELD_SUBTYPE_OBJECT,
  FIELD_SUBTYPE_MAP,
  FIELD_SUBTYPE_ENUM,
  FIELD_SUBTYPE_UUID,
  FIELD_SUBTYPE_URI,
  FIELD_SUBTYPE_INET,
  FIELD_SUBTYPE_DURATION,
  VALIDATOR_SUBTYPE_REQUIRED,
  VALIDATOR_SUBTYPE_LENGTH,
  FIELD_ATTR_MAX_LENGTH,
  FIELD_ATTR_PRECISION,
  FIELD_ATTR_SCALE,
  FIELD_ATTR_REQUIRED,
  FIELD_ATTR_UNIQUE,
  databaseDefaultExpression,
  hasStartingValue,
  isCurrentTimestampExpression,
  isParenthesizedSql,
  plainDefault,
  FIELD_ATTR_OBJECT_REF,
  FIELD_ATTR_VALUE_TYPE,
  FIELD_ATTR_STORAGE,
  STORAGE_JSONB,
  VALIDATOR_ATTR_MAX,
  FIELD_ATTR_DB_COLUMN_TYPE,
  DB_COLUMN_TYPE_UUID,
  DB_COLUMN_TYPE_JSONB,
  parseDbColumnType,
  FIELD_ATTR_LOCAL_TIME,
  FIELD_ATTR_LENIENT,
  TYPE_ORIGIN,
  ORIGIN_SUBTYPE_AGGREGATE,
  ORIGIN_AGGREGATE_ATTR_AGG,
  AGG_ANY,
  AGG_ALL,
  AGG_COLLECT,
  resolveEnumMaxLength,
  storedEnumValue,
  stringValueMapOf,
  VALIDATOR_ATTR_DB_CHECK,
} from "@metaobjectsdev/metadata";
import { columnNameFromField } from "./naming.js";
import { enumValues, intValueMapOf, intValueForMember } from "./enum-meta.js";
import { DEFAULT_COLUMN_NAMING_STRATEGY, stripPackage } from "@metaobjectsdev/metadata";
import type { Dialect, ColumnNamingStrategy } from "./metaobjects-config.js";
import { dialectModule } from "./dialect-module.js";
import { renamedDocumentOf } from "./templates/json-names.js";

export type { Dialect };

/**
 * Discriminated union describing how a column default should be emitted.
 * - { kind: "now" }              — dialect-aware: sql`CURRENT_TIMESTAMP` (sqlite) or .defaultNow() (postgres)
 * - { kind: "sqlExpr"; raw }     — raw SQL expression wrapped in sql`...` (CURRENT_DATE, CURRENT_TIME, function calls)
 * - { kind: "literal"; value }   — .default(JSON.stringify(value))
 * - { kind: "arrayLiteral"; elements } — .default([...]) for an isArray field. Drizzle's
 *   `.array().default(x)` (postgres) and `.$type<E[]>().default(x)` (sqlite json)
 *   both want a JS array, NOT the raw metadata string ("{}" / "[]" / "{a,b}"),
 *   which would fail `tsc` (TS2345). The metadata @default MUST be a string (the
 *   Java loader rejects a JSON array default), so the array literal is parsed out
 *   of that string here and emitted as a real JS array. Elements are pre-rendered
 *   TS literal source (numbers/booleans bare, strings quoted).
 */
export type DefaultExpr =
  | { kind: "now" }
  | { kind: "sqlExpr"; raw: string }
  | { kind: "literal"; value: unknown }
  | { kind: "arrayLiteral"; elements: string[] };

/**
 * Parse a string @default for an isArray field into the element source-literals
 * that go inside a JS `[...]` array literal, or return undefined when the shape
 * is ambiguous/unsupported (caller then falls back to a raw sql`...` cast so the
 * output ALWAYS typechecks — never a bare string).
 *
 * Recognized input shapes (the metadata @default is always a string — an array
 * default is authored as "[]" / "{}" / "{a,b}", never a JSON array, because the
 * Java loader requires @default to be a string):
 *   - "{}"            → []           (Postgres empty-array literal)
 *   - "[]"            → []           (JSON empty array)
 *   - "{a,b}"         → elements a,b (Postgres array literal, comma-separated)
 *   - '["a","b"]'     → elements a,b (JSON array)
 *
 * `numericElements` controls quoting: numeric/boolean element subtypes emit bare
 * literals (1, true), everything else is quoted as a string literal. A parse that
 * can't be represented safely (nested quotes/commas we don't fully model, mixed
 * shapes) returns undefined.
 */
function parseArrayDefault(
  raw: string,
  numericElements: boolean,
): string[] | undefined {
  const trimmed = raw.trim();

  // JSON array form: '[]' or '["a","b"]' or '[1,2]'.
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return undefined;
    }
    if (!Array.isArray(parsed)) return undefined;
    const out: string[] = [];
    for (const el of parsed) {
      if (numericElements) {
        if (typeof el === "number" || typeof el === "boolean") {
          out.push(String(el));
        } else if (typeof el === "string" && el.trim() !== "" && !Number.isNaN(Number(el))) {
          out.push(String(Number(el)));
        } else {
          return undefined; // numeric column but a non-numeric element — bail to raw SQL
        }
      } else {
        if (typeof el === "string") {
          out.push(JSON.stringify(el));
        } else if (typeof el === "number" || typeof el === "boolean") {
          out.push(JSON.stringify(String(el)));
        } else {
          return undefined;
        }
      }
    }
    return out;
  }

  // Postgres array-literal form: '{}' or '{a,b}'.
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    const inner = trimmed.slice(1, -1).trim();
    if (inner === "") return []; // '{}' → empty array
    // A quote or nested brace means an escaping shape we don't fully model — bail
    // to a raw sql`...` cast rather than mis-split it.
    if (/["{}]/.test(inner)) return undefined;
    const parts = inner.split(",").map((p) => p.trim());
    const out: string[] = [];
    for (const p of parts) {
      if (numericElements) {
        if (p === "" || Number.isNaN(Number(p))) return undefined;
        out.push(String(Number(p)));
      } else {
        out.push(JSON.stringify(p));
      }
    }
    return out;
  }

  return undefined;
}

/**
 * For an isArray:true field stored in SQLite as text(...,{mode:"json"}), return
 * the TS element type used in the emitted .$type<E[]>() chain. Returns undefined
 * when the field's subType doesn't have a stable scalar TS mapping (e.g.,
 * field.object — leave the inferred `unknown[]` so the consumer can layer a
 * richer schema on top).
 */
function sqliteJsonArrayElementTsType(subType: string): string | undefined {
  switch (subType) {
    case FIELD_SUBTYPE_STRING:
    case FIELD_SUBTYPE_ENUM:
    case FIELD_SUBTYPE_UUID:
    case FIELD_SUBTYPE_DATE:
    case FIELD_SUBTYPE_TIME:
    case FIELD_SUBTYPE_TIMESTAMP:
    case FIELD_SUBTYPE_DECIMAL:
    case FIELD_SUBTYPE_DURATION:
      return "string";
    case FIELD_SUBTYPE_INT:
    case FIELD_SUBTYPE_LONG:
    case FIELD_SUBTYPE_CURRENCY:
    case FIELD_SUBTYPE_DOUBLE:
    case FIELD_SUBTYPE_FLOAT:
      return "number";
    case FIELD_SUBTYPE_BOOLEAN:
      return "boolean";
    default:
      return undefined;
  }
}

/** Subtypes whose column builder can spell the current time itself. */
const NOW_SUBTYPES: ReadonlySet<string> = new Set([FIELD_SUBTYPE_TIMESTAMP, FIELD_SUBTYPE_DATE, FIELD_SUBTYPE_TIME]);

/**
 * A database default as the body of a sql`...` tag. Keywords are emitted upper-case; anything
 * else is the author's text, escaped for the template literal. SQLite and MySQL take an
 * expression default only in parentheses. SQLite has no `now()`.
 */
function sqlDefaultText(expression: string, dialect: Dialect): string {
  const upper = dialect === "sqlite" && isCurrentTimestampExpression(expression) ? "CURRENT_TIMESTAMP" : expression.toUpperCase();
  if (upper === "CURRENT_DATE" || upper === "CURRENT_TIME" || upper === "CURRENT_TIMESTAMP") {
    return dialect === "mysql" && upper !== "CURRENT_TIMESTAMP" ? `(${upper})` : upper;
  }
  const text = expression.replace(/\\|`|\$\{/g, (c) => `\\${c}`);
  return dialect === "postgres" || isParenthesizedSql(expression) ? text : `(${text})`;
}

/**
 * An int-backed `field.enum` column: a generated Drizzle `customType` whose
 * `toDriver`/`fromDriver` translate member symbol <-> stored integer, so the
 * codec lives in the COLUMN definition rather than in the query layer.
 *
 * This is the TS analogue of what every other port already does at its own
 * `MetaField` codec seam (EF Core `HasConversion`, OMDB `JdbcFieldCodec`, Exposed
 * `customEnumeration`, Python `ObjectManager` coercion) — which is why it was
 * chosen over a Zod write-transform plus a bespoke read-decode: TS's generated
 * queries hand back raw Drizzle rows and have no decode seam at all, so a
 * query-layer codec would have meant inventing one and wrapping every generated
 * read. Binding through the column type also makes filter values encode for free.
 */
export interface EnumIntCustomType {
  /** Local const name for the customType column helper, e.g. `orderStatusEnumCol`. */
  fnConstName: string;
  /** Local const name for the symbol->int map, e.g. `ORDER_STATUS_TO_INT`. */
  toIntConstName: string;
  /** Local const name for the int->symbol map, e.g. `ORDER_STATUS_FROM_INT`. */
  fromIntConstName: string;
  /** Physical column type for `dataType()` — always integer for an int-backed enum. */
  dataType: string;
  /** Member symbols, in `@values` order (the TS union and the map key order). */
  members: string[];
  /** Member symbol -> stored integer. */
  intByMember: Record<string, number>;
  /**
   * rc.21 — set for a STRING-stored enum with `@stringValueMap` (scalar only; the loader refuses
   * it on an array): member symbol -> stored string. The codec then maps member <-> stored string
   * over a text/varchar column, and `intByMember` is empty.
   */
  storedByMember?: Record<string, string>;
  /**
   * Set only for an `isArray` field. `"native"`: the element codec under Drizzle's
   * Postgres `.array()` (PgArray maps each element through it), so the column is
   * `integer[]`. `"json"`: a whole-array codec for the dialects that keep an array
   * in one JSON column (SQLite text, MySQL json), writing a JSON array of the mapped
   * ints. Either way a null element stays null and an unmapped member throws on
   * write — an array column carries no CHECK to reject it.
   */
  array?: "native" | "json";
}

/**
 * A `field.duration` column: a generated Drizzle `customType` (the module-local const
 * {@link DURATION_COLUMN_FN}) whose `toDriver` binds what the column holds — the Postgres
 * interval text `[-]HH:MM:SS[.f]` (Postgres refuses a signed ISO-8601 duration), a 64-bit integer
 * count of microseconds on SQLite / D1 / MySQL (it orders and compares as the span) — and whose
 * `fromDriver` reads either back as the canonical ISO-8601 form. Drizzle's own pg-core `interval()` reads Postgres's text spelling
 * (`01:30:00`), which is not the wire form. One declaration per module serves every duration
 * column in it (templates/duration-wire-helper.ts).
 */
export const DURATION_COLUMN_FN = "durationColumn";

export interface DurationCustomType {
  /** The local const name, {@link DURATION_COLUMN_FN}. */
  fnConstName: string;
  dialect: Dialect;
}

export interface ColumnSpec {
  /** Drizzle function name, e.g., "text", "integer", "varchar". */
  fnName: string;
  /**
   * When set, `fnName` names a LOCAL generated const (this spec's customType
   * helper) rather than a Drizzle export — the renderer must NOT `imp()` it.
   */
  enumIntCustomType?: EnumIntCustomType;
  /** Set for a scalar `field.duration`: `fnName` is the LOCAL duration codec const — never `imp()` it. */
  durationCustomType?: DurationCustomType;
  /** Set for a JSON column whose documents have renamed fields: the document type, the map flag, and the DDL type. */
  jsonDocument?: { readonly target: MetaObject; readonly map: boolean; readonly dataType: string };
  /** DB column name (snake_case from field name, or @column override). */
  dbName: string;
  /** Positional args after dbName (currently always empty; reserved). */
  fnArgs: unknown[];
  /** Object passed as second arg if non-empty (e.g., { length: 200 }, { mode: 'boolean' }). */
  fnOptions?: Record<string, unknown>;
  /** Method chain modifiers, e.g., [".notNull()", ".unique()"]. */
  modifiers: string[];
  /** Default expression for the column — dialect-specific emission handled by the template. */
  defaultExpr?: DefaultExpr;
  /** Drizzle import module: "drizzle-orm/{sqlite,pg,mysql}-core". */
  importModule: string;
  /** Optional leading line-comment for the generated column (e.g., type-fallback notice). */
  leadingComment?: string;
  /** Optional CHECK constraint expression for the column (e.g., `status IN ('A', 'B')`). */
  checkConstraint?: string;
  /**
   * The member list of {@link checkConstraint}, without the leading column name — e.g.
   * `'A', 'B'` or `0, 5, 9`.
   *
   * Carried separately so the RENDERER can compose the constraint against the column's
   * `<Entity>Names` constant instead of the literal `dbName` baked in above. Splitting it
   * here rather than re-deriving it there keeps ONE builder for the member list, which is
   * the half that must match `migrate-ts`'s `buildChecks` exactly or `meta verify` reports
   * permanent drift. `checkConstraint` stays the composed literal, for the documented arm
   * where no names artifact is in the run.
   */
  checkConstraintValues?: string;
  /**
   * Optional `.$type<...>()` chain target. Renderer (drizzle-schema.ts) emits
   * it ahead of the modifiers chain, using `importName()` for objectRef
   * variants so the cross-module type import auto-hoists. `array` controls the
   * `[]` suffix: a single value (`VO`) vs a collection (`VO[]`).
   * `kind: "scalar"` covers string[]/number[]/boolean[] — no import needed.
   * `kind: "objectRef"` covers SourceLens/Dissent/etc. — only the bare VO `name`
   * is carried; the renderer resolves the import MODULE via the shared
   * `valueObjectModuleSpecifier` (layout/package/extStyle-aware, identical to the
   * field's TS type + Zod schema). A single Postgres jsonb object column
   * (`array: false`) gets `.$type<VO>()`; an array of VOs held in one jsonb
   * column gets `.$type<VO[]>()`.
   */
  dollarTypeRef?:
    | { kind: "scalar"; tsType: "string" | "number" | "boolean"; array: boolean }
    | { kind: "objectRef"; name: string; array: boolean }
    // field.map → Record<string, V>: value is a scalar or a (hoisted) value-object.
    | { kind: "map"; value: { scalar: "string" | "number" | "boolean" } | { objectRef: string } };
}

/**
 * R6 Plan 2b: a physical @dbColumnType override selects the Drizzle COLUMN type
 * instead of the subtype default — mirroring the override-precedence shape in
 * migrate-ts/src/expected-schema.ts (override checked first, wins over the
 * subtype default), so codegen and DDL agree.
 *
 * Postgres-only: uuid/jsonb are Postgres physical column types with no native
 * SQLite analogue, so on SQLite the attribute is ignored (the caller falls
 * through to the subtype default). The native TS binding is keyed on
 * field.subType elsewhere and is unaffected — a `field.string @dbColumnType:uuid`
 * field stays a TS `string`; only the Drizzle column function changes.
 *
 * ADR-0036 Wave 2: the `timestamp_with_tz` value is retired — `field.timestamp`
 * is now instant/tz-aware BY DEFAULT (handled in the subtype switch below), and
 * the naive opt-out is the `@localTime` boolean, not a physical override.
 *
 * The loader has already validated the (subtype × value) pairing, so an
 * unrecognized value never reaches here; an unknown value returns undefined
 * (fall through to subtype default).
 */
function pgColumnTypeOverride(
  field: MetaField,
): { fnName: string; fnOptions?: Record<string, unknown> } | undefined {
  const dbColumnType = field.attr(FIELD_ATTR_DB_COLUMN_TYPE);
  if (typeof dbColumnType !== "string") return undefined;
  switch (dbColumnType) {
    case DB_COLUMN_TYPE_UUID:
      return { fnName: "uuid" };
    case DB_COLUMN_TYPE_JSONB:
      return { fnName: "jsonb" };
  }
  // rc.21 part B (U2): the text spellings, as `meta migrate` creates them.
  const parsed = parseDbColumnType(dbColumnType);
  if (parsed?.kind === "text") return { fnName: "text" };
  if (parsed?.kind === "varchar") return parsed.length !== undefined ? { fnName: "varchar", fnOptions: { length: parsed.length } } : { fnName: "varchar" };
  if (parsed?.kind === "char") return { fnName: "char", fnOptions: { length: parsed.length } };
  return undefined;
}

/** Resolve max length from validator.length child or @maxLength attr.
 *  Uses field.validators() (effective) so inherited validators are seen. */
function getMaxLength(field: MetaField): number | undefined {
  const lenAttr = field.attr(FIELD_ATTR_MAX_LENGTH);
  if (typeof lenAttr === "number") return lenAttr;
  for (const child of field.validators()) {
    if (child.subType === VALIDATOR_SUBTYPE_LENGTH) {
      // ADR-0039: resolving — a validator may inherit @max via extends.
      const max = child.attr(VALIDATOR_ATTR_MAX);
      if (typeof max === "number") return max;
    }
  }
  return undefined;
}

/** Check for validator.required child OR @required attr.
 *  Uses field.validators() (effective) so inherited validators are seen.
 *
 *  Exported because it is load-bearing for FR-035: this predicate drives the
 *  Drizzle column's `.notNull()` (below), and the SAME predicate must drive the
 *  Zod UpdateSchema's `.nullable()` exclusion (zod-validators.ts) — a non-required
 *  column is nullable in BOTH or the two disagree and `.set({field:null})` fails
 *  the typecheck / NOT NULL. Sharing one function keeps them aligned by construction. */
export function isRequired(field: MetaField): boolean {
  if (field.attr(FIELD_ATTR_REQUIRED) === true) return true;
  return field.validators().some((child) => child.subType === VALIDATOR_SUBTYPE_REQUIRED);
}

/**
 * #195 — a field whose value is derived by an origin.aggregate `@agg:any|all|collect`
 * is COALESCE-guaranteed non-null in the synthesized view (any→false, all→true,
 * collect→[]), so its read type is non-null even when the field is not `@required`.
 * Drives `.notNull()` below so the Drizzle view column AND the Zod read schema agree
 * (projection-decl derives its `.nullable()` from these modifiers). origin.first is
 * deliberately NOT here — an empty related set selects no row (→ null); origin.computed
 * nullability is expression-dependent, so it stays the conservative nullable default.
 */
export function originGuaranteedNonNull(field: MetaField): boolean {
  // ADR-0039: own — origin.* never inherits (ADR-0029), so own is correct.
  const origin = field
    .ownChildren()
    .find((c) => c.type === TYPE_ORIGIN && c.subType === ORIGIN_SUBTYPE_AGGREGATE);
  if (origin === undefined) return false;
  const agg = origin.ownAttr(ORIGIN_AGGREGATE_ATTR_AGG);
  return agg === AGG_ANY || agg === AGG_ALL || agg === AGG_COLLECT;
}

/** The bare (package-stripped) @objectRef name on a field.object, or undefined
 *  when unset. Used as the `.$type<VO>()` target + its sibling-module import.
 *  A fully-qualified ref (acme::ai::SourceLens) strips to the short name. */
function objectRefBaseName(field: MetaField): string | undefined {
  const ref = field.attr(FIELD_ATTR_OBJECT_REF);
  if (typeof ref === "string" && ref.length > 0) return stripPackage(ref);
  return undefined;
}

/** SCREAMING_SNAKE_CASE for a generated map const name. */
function screamingSnake(s: string): string {
  return s
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .toUpperCase();
}

/**
 * Build the customType descriptor for an int-backed `field.enum`, or undefined
 * when `@values` is missing (the field then degrades to a plain integer column
 * rather than emitting a codec over an unknown member set).
 *
 * Names are derived from the FIELD name, so the consts are per-entity-file and
 * self-contained. A shared enum consumed by N entities therefore emits N small
 * identical helpers rather than requiring a cross-module import — the same
 * self-contained tradeoff the per-entity enum union already makes.
 */
function buildEnumIntCustomType(
  field: MetaField,
  intByMember: Record<string, number>,
  /** The JSON column type for an array kept in one JSON column; undefined for a scalar or a native array. */
  jsonArrayDataType?: string,
): EnumIntCustomType | undefined {
  const members = enumValues(field);
  if (members === undefined || members.length === 0) return undefined;
  // Every member must map — the loader pins key-set-equals-@values (Check 5b), so a
  // miss is unreachable; throwing beats emitting a codec with a hole in it.
  for (const m of members) {
    intValueForMember(intByMember, m, `customType codec for field '${field.name}'`);
  }
  const base = field.name.replace(/[^A-Za-z0-9]/g, "");
  const camel = base.charAt(0).toLowerCase() + base.slice(1);
  const screaming = screamingSnake(base);
  const shared = {
    toIntConstName: `${screaming}_TO_INT`,
    fromIntConstName: `${screaming}_FROM_INT`,
    members,
    intByMember,
  };
  if (jsonArrayDataType !== undefined) {
    return { fnConstName: `${camel}IntEnumArray`, ...shared, dataType: jsonArrayDataType, array: "json" };
  }
  return {
    fnConstName: `${camel}IntEnum`,
    ...shared,
    dataType: "integer",
    // ADR-0039: resolving — array-ness may be inherited via extends.
    ...(field.resolvedIsArray() ? { array: "native" as const } : {}),
  };
}

/** rc.21 — the codec descriptor of a `@stringValueMap` enum: member <-> stored string. */
function buildEnumStoredCustomType(
  field: MetaField,
  storedByMember: Readonly<Record<string, string>>,
  dataType: string,
): EnumIntCustomType | undefined {
  const members = enumValues(field);
  if (members === undefined || members.length === 0) return undefined;
  const base = field.name.replace(/[^A-Za-z0-9]/g, "");
  const camel = base.charAt(0).toLowerCase() + base.slice(1);
  const screaming = screamingSnake(base);
  return {
    fnConstName: `${camel}StoredEnum`,
    toIntConstName: `${screaming}_TO_STORED`,
    fromIntConstName: `${screaming}_FROM_STORED`,
    members,
    intByMember: {},
    storedByMember: Object.fromEntries(members.map((m) => [m, storedByMember[m] ?? m])),
    dataType,
  };
}

/**
 * The Drizzle pg-core column functions that can carry an IDENTITY clause —
 * i.e. the builders extending `PgIntColumnBaseBuilder`, the only ones declaring
 * `.generatedByDefaultAsIdentity()`.
 *
 * It lives HERE, beside the switch that produces `fnName`, rather than in the
 * template that consumes it: the template must not re-derive "is this an
 * integer column?" from the field subtype, because that is a second answer to a
 * question this file already answers. A subtype newly mapped onto one of these
 * functions becomes identity-capable by editing one switch arm.
 */
export const PG_IDENTITY_CAPABLE_FNS: ReadonlySet<string> = new Set([
  "integer",
  "bigint",
  "smallint",
]);

/**
 * MySQL column mapping. MetaObjects does not own a MySQL schema (the adopter writes the DDL),
 * so this is the Drizzle declaration that matches the DDL a MySQL user would write for the
 * same model:
 *
 * - A string with no `@maxLength` is `TEXT`, except where MySQL requires a length: a key or
 *   indexed column (primary/secondary/reference identity, `index.lookup`, `@unique`) or one
 *   with a `@default` (a `TEXT` column cannot take a literal default). Those are
 *   `VARCHAR(255)`.
 * - `field.uuid` is `VARCHAR(36)` and `field.inet` `VARCHAR(45)`: MySQL has neither type.
 *   `field.duration` is a `BIGINT` count of microseconds, through the local duration codec.
 * - A string enum is `VARCHAR(n)`, `n` the longest member, typed as the member union.
 * - `field.timestamp` is `DATETIME(3)` in Drizzle's "date" mode (see normalizeTimestampMode).
 * - Arrays, `field.object`, `field.map` and `@dbColumnType: jsonb` are `JSON`.
 */
function mapMysqlColumn(
  field: MetaField,
  timestampMode: "date" | "string",
  root?: MetaRoot,
): { fnName: string; fnOptions?: Record<string, unknown>; enumIntCustomType?: EnumIntCustomType } {
  if (field.resolvedIsArray() || field.attr(FIELD_ATTR_DB_COLUMN_TYPE) === DB_COLUMN_TYPE_JSONB) {
    // An int-backed enum array is a JSON array of the mapped ints, through its own codec:
    // a plain json() column would serialize the member symbols.
    const im = field.subType === FIELD_SUBTYPE_ENUM && field.resolvedIsArray() ? intValueMapOf(field) : undefined;
    const t = im !== undefined ? buildEnumIntCustomType(field, im, "json") : undefined;
    if (t !== undefined) return { fnName: t.fnConstName, enumIntCustomType: t };
    return { fnName: "json" };
  }
  const varchar = (length: number) => ({ fnName: "varchar", fnOptions: { length } as Record<string, unknown> });
  const stringColumn = () => {
    const maxLen = getMaxLength(field);
    if (maxLen !== undefined) return varchar(maxLen);
    return needsMysqlLength(field, root) ? varchar(MYSQL_KEY_VARCHAR_LENGTH) : { fnName: "text" };
  };
  switch (field.subType) {
    case FIELD_SUBTYPE_BOOLEAN:
      return { fnName: "boolean" };
    case FIELD_SUBTYPE_INT:
      return { fnName: "int" };
    case FIELD_SUBTYPE_CURRENCY:
    case FIELD_SUBTYPE_LONG:
      return { fnName: "bigint", fnOptions: { mode: "number" } };
    case FIELD_SUBTYPE_DOUBLE:
      return { fnName: "double" };
    case FIELD_SUBTYPE_FLOAT:
      return { fnName: "float" };
    case FIELD_SUBTYPE_DECIMAL: {
      // MySQL DECIMAL reads back as a string (precision-exact), like Postgres numeric.
      const precision = field.attr(FIELD_ATTR_PRECISION);
      const scale = field.attr(FIELD_ATTR_SCALE);
      if (typeof precision === "number" && typeof scale === "number") return { fnName: "decimal", fnOptions: { precision, scale } };
      if (typeof precision === "number") return { fnName: "decimal", fnOptions: { precision } };
      return { fnName: "decimal", fnOptions: { precision: 19, scale: 4 } };
    }
    case FIELD_SUBTYPE_DATE:
      return { fnName: "date", fnOptions: { mode: "string" } };
    case FIELD_SUBTYPE_TIME:
      return { fnName: "time", fnOptions: { fsp: 3 } };
    case FIELD_SUBTYPE_TIMESTAMP:
      return { fnName: "datetime", fnOptions: { mode: timestampMode, fsp: 3 } };
    case FIELD_SUBTYPE_UUID:
      return varchar(36);
    case FIELD_SUBTYPE_INET:
      return varchar(45);
    case FIELD_SUBTYPE_DURATION:
      // A BIGINT count of microseconds (MySQL has no interval type; an integer orders as the span).
      // The column function is the local duration codec.
      return { fnName: DURATION_COLUMN_FN };
    case FIELD_SUBTYPE_OBJECT:
    case FIELD_SUBTYPE_MAP:
      return { fnName: "json" };
    case FIELD_SUBTYPE_ENUM: {
      const im = intValueMapOf(field);
      if (im !== undefined) {
        const t = buildEnumIntCustomType(field, im);
        return t !== undefined ? { fnName: t.fnConstName, enumIntCustomType: t } : { fnName: "int" };
      }
      // The column `meta migrate` creates: the enum's length (core's resolveEnumMaxLength —
      // its @maxLength, else the project's enums.maxLength), else the longest member.
      const sized = resolveEnumMaxLength(field);
      if (sized !== undefined) return varchar(sized);
      const values = enumValues(field) ?? [];
      const longest = values.reduce((n, v) => Math.max(n, v.length), 1);
      return varchar(longest);
    }
    case FIELD_SUBTYPE_STRING:
    case FIELD_SUBTYPE_URI:
    default:
      return stringColumn();
  }
}

/** The VARCHAR length MySQL gets where a `TEXT` column is not allowed and no `@maxLength` says otherwise. */
export const MYSQL_KEY_VARCHAR_LENGTH = 255;

/**
 * Whether MySQL needs a bounded type for this string column: it is part of a key or an index
 * (MySQL cannot key a `TEXT` column without a prefix length), or it has a `@default` or
 * `@dbDefault` (a `TEXT` column cannot take a literal default). Read against the object that declares the field; an
 * identity or index declared on a subclass over an inherited field is not seen, which is the
 * `@maxLength` case — declare one.
 */
function needsMysqlLength(field: MetaField, root?: MetaRoot): boolean {
  if (field.attr(FIELD_ATTR_UNIQUE) === true || hasStartingValue(field)) return true;
  const owner = field.parent;
  if (owner === undefined || !isMetaObject(owner)) return false;
  const obj = owner as MetaObject;
  const lookups =
    root !== undefined
      ? tableLookupIndexesOf(tphStorageObject(obj), root).map((t) => t.lookup)
      : obj.lookupIndexes();
  const keyed = new Set<string>([
    ...(obj.primaryIdentity()?.fields ?? []),
    ...obj.secondaryIdentities().flatMap((i) => i.fields),
    ...obj.referenceIdentities().flatMap((i) => i.fields),
    ...lookups.flatMap((i) => i.fields()),
  ]);
  return keyed.has(field.name);
}

export function mapColumnType(
  field: MetaField,
  dialect: Dialect,
  strategy: ColumnNamingStrategy = DEFAULT_COLUMN_NAMING_STRATEGY,
  timestampMode: "date" | "string" = "string",
  root?: MetaRoot,
): ColumnSpec {
  const dbName = field.column ?? columnNameFromField(field.name, strategy);
  const importModule = dialectModule(dialect).core;
  const subType = field.subType;
  const isArray = field.resolvedIsArray();

  let fnName: string;
  let fnOptions: Record<string, unknown> | undefined;
  // Set only for an int-backed field.enum — see EnumIntCustomType.
  let enumIntCustomType: EnumIntCustomType | undefined;

  let leadingComment: string | undefined;
  if (dialect === "sqlite") {
    const arrayIntMap = isArray && subType === FIELD_SUBTYPE_ENUM ? intValueMapOf(field) : undefined;
    if (arrayIntMap !== undefined) {
      // An int-backed enum array: the JSON text holds the mapped ints, through a
      // whole-array codec. text(…, { mode: "json" }) would store the member symbols.
      enumIntCustomType = buildEnumIntCustomType(field, arrayIntMap, "text");
      if (enumIntCustomType !== undefined) {
        fnName = enumIntCustomType.fnConstName;
      } else {
        fnName = "text";
        fnOptions = { mode: "json" };
      }
    } else if (isArray) {
      // SQLite has no native array type; serialize as JSON in a text column.
      fnName = "text";
      fnOptions = { mode: "json" };
    } else if (field.attr(FIELD_ATTR_DB_COLUMN_TYPE) === DB_COLUMN_TYPE_JSONB) {
      // `@dbColumnType: jsonb` — the open JSON bag. SQLite has no native jsonb, but
      // the attribute is not merely physical here: the wire contract says the value
      // round-trips as a PARSED JSON value on every dialect (the api-contract jsonb
      // corpus: "POST a JSON object, read it back as an object — never a
      // JSON-encoded string"), and the generated Zod/TS type is `unknown` for that
      // reason. Falling through to a plain `text()` gave that column a `string` type
      // while the entity type stayed `unknown`, so the generated queries did not
      // compile — and had they compiled, the value would have come back as a string.
      // text(..., { mode: "json" }) is the same idiomatic form field.object and
      // field.map already take on this dialect, and it keeps both halves agreeing.
      fnName = "text";
      fnOptions = { mode: "json" };
    } else {
      switch (subType) {
        case FIELD_SUBTYPE_BOOLEAN:
          fnName = "integer";
          fnOptions = { mode: "boolean" };
          break;
        case FIELD_SUBTYPE_INT:
        case FIELD_SUBTYPE_CURRENCY:
        case FIELD_SUBTYPE_LONG:
          fnName = "integer";
          break;
        case FIELD_SUBTYPE_DOUBLE:
        case FIELD_SUBTYPE_FLOAT:
          fnName = "real";
          break;
        case FIELD_SUBTYPE_DECIMAL:
          fnName = "text";
          // SQLite has no decimal type; the user must do precision math at the app
          // layer or migrate to Postgres. Surface this in the generated file so it
          // isn't a silent rounding hazard.
          leadingComment = "TODO: SQLite has no decimal type; stored as text. Convert at the application boundary or migrate to Postgres for native numeric.";
          break;
        case FIELD_SUBTYPE_OBJECT:
        case FIELD_SUBTYPE_MAP:
          // A nested object OR an open-keyed map is stored as a single JSON column.
          // SQLite has no native jsonb, so the idiomatic Drizzle form is
          // text(..., { mode: "json" }) — agreeing with migrate-ts/expected-schema
          // (field.object / field.map → { kind: "json" } → JSON on SQLite).
          fnName = "text";
          fnOptions = { mode: "json" };
          break;
        case FIELD_SUBTYPE_DATE:
        case FIELD_SUBTYPE_TIME:
        case FIELD_SUBTYPE_TIMESTAMP:
          // FIELD_SUBTYPE_TIMESTAMP deliberately ignores `timestampMode` here —
          // Drizzle's sqlite-core `text()` has no Date-typed column mode (only
          // pg-core's `timestamp()` does), so a bare string column is the only
          // correct output. Safe: `timestampMode` is normalized to "string" for
          // dialect === "sqlite" upstream, at the config choke points
          // (normalizeConfig / makeRenderContext) — this parameter is always
          // "string" by the time it reaches here for this dialect.
          fnName = "text";
          break;
        case FIELD_SUBTYPE_ENUM:
          // An INT-BACKED enum stores the mapped integer on SQLite too — SQLite has
          // one integer storage class, so this matches migrate-ts's integer{32}.
          {
            const im = intValueMapOf(field);
            if (im !== undefined) {
              enumIntCustomType = buildEnumIntCustomType(field, im);
              fnName = enumIntCustomType?.fnConstName ?? "integer";
            } else {
              const stored = isArray ? undefined : stringValueMapOf(field);
              // rc.21: a @stringValueMap enum maps member <-> stored string at the column.
              enumIntCustomType = stored === undefined ? undefined : buildEnumStoredCustomType(field, stored, "text");
              fnName = enumIntCustomType?.fnConstName ?? "text";
            }
          }
          break;
        case FIELD_SUBTYPE_STRING:
        case FIELD_SUBTYPE_UUID:
        case FIELD_SUBTYPE_URI:
        case FIELD_SUBTYPE_INET:
          // SQLite has no native uuid/inet type; store as TEXT (string native binding).
          fnName = "text";
          break;
        case FIELD_SUBTYPE_DURATION:
          // A 64-bit INTEGER count of microseconds, through the local duration codec.
          fnName = DURATION_COLUMN_FN;
          break;
        default:
          fnName = "text";
          break;
      }
    }
  } else if (dialect === "mysql") {
    const m = mapMysqlColumn(field, timestampMode, root);
    fnName = m.fnName;
    fnOptions = m.fnOptions;
    enumIntCustomType = m.enumIntCustomType;
  } else {
    // A physical @dbColumnType override wins over the subtype default (Postgres
    // only; SQLite has no native analogue and falls through above). Resolved
    // first so the override-precedence matches migrate-ts's expected-schema.
    const override = pgColumnTypeOverride(field);
    if (override !== undefined) {
      // Override fully determines the physical type; skip the subtype switch.
      fnName = override.fnName;
      fnOptions = override.fnOptions;
    } else {
      switch (subType) {
        case FIELD_SUBTYPE_BOOLEAN:
          fnName = "boolean";
          break;
        case FIELD_SUBTYPE_INT:
          fnName = "integer";
          break;
        case FIELD_SUBTYPE_CURRENCY:
        case FIELD_SUBTYPE_LONG:
          fnName = "bigint";
          fnOptions = { mode: "number" };
          break;
        case FIELD_SUBTYPE_DOUBLE:
          fnName = "doublePrecision";
          break;
        case FIELD_SUBTYPE_FLOAT:
          fnName = "real";
          break;
        case FIELD_SUBTYPE_DATE:
          fnName = "date";
          break;
        case FIELD_SUBTYPE_TIME:
          fnName = "time";
          break;
        case FIELD_SUBTYPE_TIMESTAMP:
          // ADR-0036 Wave 2: field.timestamp is instant / tz-aware BY DEFAULT →
          // timestamp({ withTimezone: true }) = timestamptz. A naive wall-clock
          // value opts out with @localTime:true → timestamp({ withTimezone:
          // false }) = `timestamp without time zone`.
          //
          // mode:"string" so the column binds and returns STRINGS — the
          // generated Zod schema validates timestamp fields as z.string() and
          // the cross-port wire format carries timestamps as JSON strings.
          // Drizzle's default timestamp mode is "date" (expects/returns a JS
          // Date and calls value.toISOString() on write), which is internally
          // inconsistent with the string-typed schema + wire contract and
          // throws on a string write. See SP-B api-contract-generated lane.
          //
          // A string read back is NOT ISO 8601: it is Postgres' output text,
          // `2026-09-20 12:00:00+00`, in the session's time zone. The runtime-ts
          // mounts the generated routes delegate to put it in the wire spelling;
          // a hand-written route that sends a row itself should map it through
          // `timestampWire(table)` from the same runtime-ts entry point.
          fnName = "timestamp";
          fnOptions = {
            mode: timestampMode,
            withTimezone: field.attr(FIELD_ATTR_LOCAL_TIME) !== true,
          };
          break;
        case FIELD_SUBTYPE_UUID:
          // Postgres native uuid column; native TS binding stays `string`.
          fnName = "uuid";
          break;
        case FIELD_SUBTYPE_URI:
          // ADR-0036/0037 Wave 3: Postgres has no uri type → text. Native TS
          // binding stays `string` (validated as a URL via Zod .url()).
          fnName = "text";
          break;
        case FIELD_SUBTYPE_INET:
          // ADR-0036/0037 Wave 3: Postgres-native `inet` column (Drizzle's
          // pg-core `inet()` infers as `string`). Native TS binding stays
          // `string` (validated as an IP via the Zod IP regex). #234: a
          // @lenient field.inet stores as `text` — the native `inet` column
          // would itself reject a not-strictly-valid value at INSERT, defeating
          // the opt-out.
          fnName = field.attr(FIELD_ATTR_LENIENT) === true ? "text" : "inet";
          break;
        case FIELD_SUBTYPE_DURATION:
          // The Postgres-native interval, through the local duration codec: it binds the
          // interval spelling and reads the canonical ISO-8601 form. A duration array is
          // interval[] (`.array()` below); Drizzle maps each element through the codec.
          fnName = DURATION_COLUMN_FN;
          break;
        case FIELD_SUBTYPE_DECIMAL: {
          // Drizzle pg `numeric` infers as a TS `string` (precision-exact); the
          // native TS binding for field.decimal is `string` to match. Read the
          // declared @precision/@scale (mirroring migrate-ts/expected-schema so
          // codegen and the DDL agree), falling back to a sane default.
          fnName = "numeric";
          const precision = field.attr(FIELD_ATTR_PRECISION);
          const scale = field.attr(FIELD_ATTR_SCALE);
          if (typeof precision === "number" && typeof scale === "number") {
            fnOptions = { precision, scale };
          } else if (typeof precision === "number") {
            fnOptions = { precision };
          } else {
            fnOptions = { precision: 19, scale: 4 };
          }
          break;
        }
        case FIELD_SUBTYPE_STRING: {
          const maxLen = getMaxLength(field);
          if (maxLen !== undefined) {
            fnName = "varchar";
            fnOptions = { length: maxLen };
          } else {
            fnName = "text";
          }
          break;
        }
        case FIELD_SUBTYPE_OBJECT:
        case FIELD_SUBTYPE_MAP:
          // A nested object OR an open-keyed map is stored as a single jsonb
          // column (field.object / field.map → JSONB), matching
          // migrate-ts/expected-schema. A map never gets native .array().
          fnName = "jsonb";
          break;
        case FIELD_SUBTYPE_ENUM:
          // An INT-BACKED enum (@intValueMap, design D5) stores the mapped integer,
          // so the Drizzle column is integer — matching migrate-ts's expected-schema.
          // The TS-facing type stays the member-string union; the symbol<->int
          // translation happens at the write/read boundary. An ARRAY composes through
          // `.array()` below (Drizzle's PgArray maps each element through the codec),
          // so the column is integer[]; the codec is marked `array: "native"`.
          {
            const im = intValueMapOf(field);
            if (im !== undefined) {
              enumIntCustomType = buildEnumIntCustomType(field, im);
              fnName = enumIntCustomType?.fnConstName ?? "integer";
            } else {
              // A length (core's resolveEnumMaxLength) is the VARCHAR(n) `meta migrate`
              // creates; with none the column is unbounded text, as before. An array enum is
              // a text[] column, whose elements carry no length (migrate's arrayElementSqlType).
              const sized = isArray ? undefined : resolveEnumMaxLength(field);
              const stored = isArray ? undefined : stringValueMapOf(field);
              if (stored !== undefined) {
                // rc.21: the column holds each member's @stringValueMap string, so a codec maps
                // member <-> stored string at the column, as the int-backed codec does.
                enumIntCustomType = buildEnumStoredCustomType(field, stored, sized === undefined ? "text" : `varchar(${sized})`);
                fnName = enumIntCustomType?.fnConstName ?? "text";
              } else if (sized !== undefined) {
                fnName = "varchar";
                fnOptions = { length: sized };
              } else {
                fnName = "text";
              }
            }
          }
          break;
        default:
          fnName = "text";
          break;
      }
    }
  }

  // Enum literal types: pass the values as `{ enum: [...] as const }` to
  // Drizzle's text(...) so the inferred column type is a literal union
  // ("a" | "b" | ...) instead of bare `string`. Skip when isArray — JSON
  // arrays use { mode: "json" }, and the enum members go through Zod
  // validation at the Insert/Update layer instead. Mirrors the Zod
  // emission, which already uses z.enum([...]).
  // A sized enum is a varchar on Postgres too (resolveEnumMaxLength); pg-core's varchar
  // takes the same `enum` option.
  if (subType === FIELD_SUBTYPE_ENUM && !isArray && (fnName === "text" || fnName === "varchar")) {
    const values = enumValues(field);
    if (values !== undefined && values.length > 0) {
      fnOptions = { ...(fnOptions ?? {}), enum: values };
    }
  }

  const modifiers: string[] = [];

  // Postgres native arrays (text[]/integer[]/…) apply to SCALAR array fields
  // only. An object-typed field is stored as a single jsonb column holding the
  // JSON array (storage jsonb/subdocument), so it gets NO native .array() — the
  // array-ness is carried by the .$type<VO[]>() annotation computed below.
  if (dialect === "postgres" && isArray && subType !== FIELD_SUBTYPE_OBJECT && subType !== FIELD_SUBTYPE_MAP) {
    modifiers.push(".array()");
  }

  // SQLite stores arrays as JSON in a text column; Drizzle's text(...,{mode:"json"})
  // infers the column as `unknown` without a $type<T>() annotation. Emit the
  // chain via spec.dollarTypeRef so the renderer can hoist a type-only import
  // for object refs (SourceLens[], Dissent[], etc.). Scalars (string/number/
  // boolean) need no import. Postgres uses .array() above which is already
  // element-typed by Drizzle.
  // Determined ABOVE the modifiers chain so the renderer can position
  // `.$type<>()` ahead of `.notNull()` etc.
  // Note: dollarTypeRef is read alongside (and rendered ahead of) `modifiers`
  // by `renderColumn` — see drizzle-schema.ts.

  if (isRequired(field) || originGuaranteedNonNull(field)) {
    modifiers.push(".notNull()");
  }

  if (field.attr(FIELD_ATTR_UNIQUE) === true) {
    modifiers.push(".unique()");
  }

  let defaultExpr: DefaultExpr | undefined;
  const databaseDefault = databaseDefaultExpression(field);
  const defaultAttr = plainDefault(field);
  if (databaseDefault !== undefined) {
    // The current time on a temporal column gets the dialect-aware emit path (defaultNow for
    // postgres); every other expression goes through the generic sql`...` emit.
    defaultExpr = isCurrentTimestampExpression(databaseDefault) && NOW_SUBTYPES.has(subType)
      ? { kind: "now" }
      : { kind: "sqlExpr", raw: sqlDefaultText(databaseDefault, dialect) };
  } else if (defaultAttr !== undefined) {
    if (
      isArray &&
      subType !== FIELD_SUBTYPE_OBJECT &&
      subType !== FIELD_SUBTYPE_MAP &&
      typeof defaultAttr === "string"
    ) {
      // Array branch (scalar element arrays only). The column is a native
      // Postgres array (.array()) or a sqlite json-mode text column typed
      // .$type<E[]>() — BOTH want a JS array default, not the raw @default
      // string ("{}" / "[]" / "{a,b}"), which fails `tsc` (TS2345). Parse the
      // string into element literals; on an unsupported shape, fall back to a
      // raw sql`...` cast so the emitted default ALWAYS typechecks.
      const numericElements = sqliteJsonArrayElementTsType(subType) === "number"
        || sqliteJsonArrayElementTsType(subType) === "boolean";
      const elements = parseArrayDefault(defaultAttr, numericElements);
      if (elements !== undefined) {
        defaultExpr = { kind: "arrayLiteral", elements };
      } else {
        // Unparseable — emit the raw metadata string as a typed SQL cast. The
        // dialect-specific SQL is resolved in the template (postgres needs a
        // ::type[] cast; sqlite json takes the raw string).
        defaultExpr = { kind: "sqlExpr", raw: defaultAttr };
      }
    } else {
      // Literal branch: use the field-type-converted value so booleans/numbers
      // are real JS booleans/numbers (not strings). field.defaultValue() applies
      // convertToDataType(field.dataType, raw) — Java parity with getDefaultValue().
      // JSON.stringify(false) → "false", JSON.stringify(0) → "0" (unquoted) in templates.
      const typedValue = field.defaultValue() ?? (defaultAttr as string | number | boolean);
      defaultExpr = { kind: "literal", value: typedValue };
    }
  }

  // jsonb / JSON-in-text columns infer as `unknown` in Drizzle without a
  // .$type<>() annotation. Carry the logical TS type so the column is typed:
  //  - SQLite isArray: arrays serialize as JSON-in-text → .$type<E[]>() (scalar
  //    element type, or the @objectRef VO for object arrays).
  //  - field.object on either dialect: a single JSON column → .$type<VO>(), or
  //    .$type<VO[]>() when isArray (the JSON array lives in the one column; no
  //    native .array() is emitted for object storage — see modifiers above).
  //    Scalar Postgres arrays use native .array() (already element-typed by
  //    Drizzle) so they need no $type.
  let dollarTypeRef: ColumnSpec["dollarTypeRef"];
  if (subType === FIELD_SUBTYPE_MAP) {
    // Open-keyed map → Record<string, V> on both dialects. The value type is a
    // VO (@objectRef) or a scalar (@valueType, defaulting to string).
    const vo = objectRefBaseName(field);
    if (vo !== undefined) {
      dollarTypeRef = { kind: "map", value: { objectRef: vo } };
    } else {
      const vt = field.attr(FIELD_ATTR_VALUE_TYPE);
      const scalar = typeof vt === "string" ? sqliteJsonArrayElementTsType(vt) : undefined;
      dollarTypeRef = { kind: "map", value: { scalar: (scalar ?? "string") as "string" | "number" | "boolean" } };
    }
  } else if (dialect !== "postgres" && isArray && enumIntCustomType === undefined) {
    // SQLite (JSON-in-text) and MySQL (json) both hold an array in one JSON column.
    // (An int-backed enum array's codec is already typed as the member array.)
    if (subType === FIELD_SUBTYPE_OBJECT) {
      const base = objectRefBaseName(field);
      if (base !== undefined) {
        dollarTypeRef = { kind: "objectRef", name: base, array: true };
      }
    } else {
      const scalar = sqliteJsonArrayElementTsType(subType);
      if (scalar !== undefined) {
        dollarTypeRef = { kind: "scalar", tsType: scalar as "string" | "number" | "boolean", array: true };
      }
    }
  } else if (subType === FIELD_SUBTYPE_OBJECT) {
    // A single value object (or, on Postgres, an array of them) in one JSON column —
    // jsonb() on Postgres, text(…, { mode: "json" }) on SQLite/D1. Both infer the
    // column as `unknown` without the annotation, so a finder's row read
    // `c?.address?.city` as TS2339 on SQLite until it was typed here too.
    const base = objectRefBaseName(field);
    if (base !== undefined) {
      dollarTypeRef = { kind: "objectRef", name: base, array: isArray };
    }
  }

  const result: ColumnSpec = {
    fnName,
    dbName,
    fnArgs: [],
    modifiers,
    importModule,
  };
  if (fnOptions !== undefined) result.fnOptions = fnOptions;
  if (defaultExpr !== undefined) result.defaultExpr = defaultExpr;
  if (enumIntCustomType !== undefined) result.enumIntCustomType = enumIntCustomType;
  if (fnName === DURATION_COLUMN_FN && subType === FIELD_SUBTYPE_DURATION) {
    result.durationCustomType = { fnConstName: DURATION_COLUMN_FN, dialect };
  }
  if (dollarTypeRef !== undefined) result.dollarTypeRef = dollarTypeRef;
  if (leadingComment !== undefined) result.leadingComment = leadingComment;
  const document = renamedDocumentOf(field);
  if (document !== undefined) {
    result.jsonDocument = { ...document, dataType: fnName };
  }

  // Enum fields: emit a CHECK constraint listing the valid member values — unless the enum opts
  // out (`@dbCheck: false`, ADR-0039 resolving), exactly as migrate-ts's buildChecks decides, or
  // `drizzle-kit push` would re-add the CHECK `meta migrate` leaves out.
  if (subType === FIELD_SUBTYPE_ENUM && !isArray && field.attr(VALIDATOR_ATTR_DB_CHECK) !== false) {
    const values = enumValues(field);
    if (values !== undefined && values.length > 0) {
      const intMap = intValueMapOf(field);
      let list: string;
      if (intMap !== undefined) {
        // Int-backed: the column holds integers, so the CHECK lists them unquoted.
        // Keyed BY MEMBER through the map (not Object.values) so the constraint can
        // never disagree with @values, which stays the SSOT. Must match
        // migrate-ts's buildChecks exactly or `meta verify` reports permanent drift.
        list = values
          .map((v) => String(intValueForMember(intMap, v, `CHECK for column '${dbName}'`)))
          .join(", ");
      } else {
        // rc.21: a member is stored as its @stringValueMap string, else as itself — exactly
        // migrate-ts's buildChecks. A stored string may carry a quote, so it is escaped.
        list = values.map((v) => `'${storedEnumValue(field, v).replace(/'/g, "''")}'`).join(", ");
      }
      result.checkConstraint = `${dbName} IN (${list})`;
      result.checkConstraintValues = list;
    }
  }

  return result;
}

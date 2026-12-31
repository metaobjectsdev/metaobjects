import { flatSurfaceFields } from "@metaobjectsdev/codegen-ts/engine";
import type { Frag } from "@metaobjectsdev/codegen-ts/engine";
import { key as tsKey, TsWriter } from "@metaobjectsdev/codegen-ts/engine";
import { MetaField, MetaObject, refTarget, type MetaRoot, type TextSortCaseValue } from "@metaobjectsdev/metadata";
import {
  FIELD_SUBTYPE_BOOLEAN,
  FIELD_SUBTYPE_INT,
  FIELD_SUBTYPE_LONG,
  FIELD_SUBTYPE_DOUBLE,
  FIELD_SUBTYPE_FLOAT,
  FIELD_SUBTYPE_DECIMAL,
  FIELD_SUBTYPE_DATE,
  FIELD_SUBTYPE_TIME,
  FIELD_SUBTYPE_TIMESTAMP,
  FIELD_SUBTYPE_CURRENCY,
  FIELD_SUBTYPE_UUID,
  FIELD_SUBTYPE_DURATION,
  FIELD_SUBTYPE_ENUM,
  FIELD_ATTR_LOCAL_TIME,
  OBJECT_SUBTYPE_ENTITY,
  RELATIONSHIP_ATTR_CARDINALITY,
  RELATIONSHIP_ATTR_OBJECT_REF,
  RELATIONSHIP_ATTR_THROUGH,
  CARDINALITY_MANY,
  opsForField,
} from "@metaobjectsdev/metadata";
import { FILTER_OP_EQ, FILTER_OP_IN, FILTER_OP_LIKE } from "@metaobjectsdev/metadata/constants";
import { enumValues } from "@metaobjectsdev/codegen-ts/engine";
import {
  credentialFieldNames,
  declaredEntityTextSortCases,
  declaredSortDefaultOrder,
  isFilterableField,
  isSortableField,
  isTextSortField,
} from "./filter-shared.js";
import { isCredentialField } from "@metaobjectsdev/codegen-ts/engine";
import { getPkFields } from "@metaobjectsdev/codegen-ts/engine";
import { resolveInverseFkField } from "@metaobjectsdev/codegen-ts/engine";
import type { RenderContext } from "@metaobjectsdev/codegen-ts/engine";
import { httpRuntimeSpecifier } from "@metaobjectsdev/codegen-ts/engine";
import { DEFAULT_OUTPUT_LAYOUT } from "@metaobjectsdev/codegen-ts/engine";
import { effectivePackage } from "@metaobjectsdev/codegen-ts/engine";

/**
 * Where the allowlist TYPES are imported from — the package, unless an owned generator
 * pointed its render context at the adapter copy `meta eject` placed in the repo
 * (`owned-runtime.ts`). Absent `ctx`, or with no `httpRuntimeImport`, the package: the
 * byte-identical default.
 */
const PACKAGE_DEFAULT = { outputLayout: DEFAULT_OUTPUT_LAYOUT, extStyle: "none" } as const;

function allowlistTypesFrom(entity: MetaObject, ctx: RenderContext | undefined): string {
  return httpRuntimeSpecifier("allowlists", ctx ?? PACKAGE_DEFAULT, effectivePackage(entity));
}

const NUMBER_SUBTYPES = new Set<string>([
  FIELD_SUBTYPE_INT,
  FIELD_SUBTYPE_LONG,
  FIELD_SUBTYPE_DOUBLE,
  FIELD_SUBTYPE_FLOAT,
  FIELD_SUBTYPE_DECIMAL,
  // currency is integer minor units — coerces as a number on the wire.
  FIELD_SUBTYPE_CURRENCY,
]);

const DATETIME_SUBTYPES = new Set<string>([
  FIELD_SUBTYPE_DATE,
  FIELD_SUBTYPE_TIME,
  FIELD_SUBTYPE_TIMESTAMP,
]);

/** Maps a field subtype to the FilterSubType category used in generated FilterAllowlist. */
function filterSubTypeFor(fieldSubType: string): "string" | "number" | "boolean" | "datetime" {
  if (fieldSubType === FIELD_SUBTYPE_BOOLEAN) return "boolean";
  if (NUMBER_SUBTYPES.has(fieldSubType)) return "number";
  if (DATETIME_SUBTYPES.has(fieldSubType)) return "datetime";
  return "string";
}

/**
 * Field subtypes whose filter values have an exact wire format the coarse FilterSubType
 * cannot express ("datetime" is three formats; a uuid is a "string"). The emitted
 * `format` value IS the subtype name — runtime-ts keys its checks on the same constants.
 */
const VALUE_FORMAT_SUBTYPES = new Set<string>([
  FIELD_SUBTYPE_DATE,
  FIELD_SUBTYPE_TIME,
  FIELD_SUBTYPE_TIMESTAMP,
  FIELD_SUBTYPE_UUID,
  FIELD_SUBTYPE_DECIMAL,
  // An ISO-8601 duration: runtime-ts refuses a value that is not one, and the column codec binds
  // the dialect's spelling of it.
  FIELD_SUBTYPE_DURATION,
]);

/** Subtypes whose values are whole numbers — `field.currency` is integer minor units. */
const INTEGER_SUBTYPES = new Set<string>([
  FIELD_SUBTYPE_INT,
  FIELD_SUBTYPE_LONG,
  FIELD_SUBTYPE_CURRENCY,
]);

/**
 * The `format` / `enumValues` / `instant` / `integer` members of a rule, so runtime-ts's
 * filter parser can refuse a value that cannot be the field's type (`invalid_filter_value`)
 * instead of binding it — a malformed date compared as text on SQLite and silently matched
 * nothing, and `filter[dailyRateCents][gte]=40.5` was a 200. `instant` marks a
 * `field.timestamp` that is NOT `@localTime`: the parser reads a zoneless or date-only bound
 * as UTC, the same rule the generated write schema stores it by. Scalar fields only: an
 * array field's filter value is not one element of the declared type.
 */
function valueShape(f: MetaField): FilterRuleValueShape {
  if (f.resolvedIsArray()) return {};
  if (INTEGER_SUBTYPES.has(f.subType)) return { integer: true };
  if (VALUE_FORMAT_SUBTYPES.has(f.subType)) {
    const instant = f.subType === FIELD_SUBTYPE_TIMESTAMP && f.attr(FIELD_ATTR_LOCAL_TIME) !== true;
    return instant ? { format: f.subType, instant: true } : { format: f.subType };
  }
  if (f.subType === FIELD_SUBTYPE_ENUM) {
    // Member SYMBOLS for string- and int-backed enums alike: an int-backed column's codec
    // maps the symbol to its integer when the value is bound.
    const members = enumValues(f);
    if (members !== undefined && members.length > 0) return { enumValues: members };
  }
  return {};
}

/**
 * Whether `?search` matches this filterable field: the runtime's `searchFields` over the rule
 * this field generates. A text rule (`subType` "string") with no `format` and `like` in its
 * band; a uuid or other formatted string and an int-backed enum take no text match.
 */
export function isSearchField(f: MetaField): boolean {
  return filterSubTypeFor(f.subType) === "string" && valueShape(f).format === undefined && opsForField(f).includes(FILTER_OP_LIKE);
}

/** The optional members of a rule beyond `ops` / `subType` / `leadingWildcard`. */
interface FilterRuleValueShape {
  readonly dateValues?: true;
  readonly format?: string;
  readonly instant?: true;
  readonly integer?: true;
  readonly enumValues?: readonly string[];
}

/**
 * One field's filter rule, as data: what `<Entity>FilterAllowlist` carries for it. The
 * runtime-ts `FilterFieldRule` shape, kept structural here so codegen does not depend on
 * the runtime package.
 */
export interface FilterAllowlistRule extends FilterRuleValueShape {
  readonly ops: readonly string[];
  readonly subType: "string" | "number" | "boolean" | "datetime";
  readonly leadingWildcard: false;
}

/** One sortable field's rule, as data: what `<Entity>SortAllowlist` carries for it. */
export interface SortAllowlistRule {
  readonly defaultOrder?: "asc" | "desc";
  readonly textSortCases?: readonly TextSortCaseValue[];
}

/**
 * The fields the generated screens filter by without a mark: the single-field primary key (a
 * reference is read with `filter[id][in]`) and each reference field a to-many relationship points
 * back through (a related list and its "See all" filter by the parent).
 */
function requestKeyFieldNames(entity: MetaObject, root: MetaRoot | undefined): ReadonlySet<string> {
  const names = new Set<string>();
  if (entity.subType !== OBJECT_SUBTYPE_ENTITY) return names;
  const primaryKey = getPkFields(entity);
  if (primaryKey.length === 1) names.add(primaryKey[0]!);
  for (const source of root?.objects() ?? []) {
    for (const rel of source.relationships()) {
      if (rel.attr(RELATIONSHIP_ATTR_CARDINALITY) !== CARDINALITY_MANY) continue;
      if (rel.attr(RELATIONSHIP_ATTR_THROUGH) !== undefined) continue;
      if (refTarget(rel, RELATIONSHIP_ATTR_OBJECT_REF) !== entity) continue;
      const backReference = resolveInverseFkField(source, rel, entity);
      if (backReference !== undefined) names.add(backReference);
    }
  }
  return names;
}

function filterableFields(
  entity: MetaObject,
  exclude: string | undefined,
  ctx: { readonly loadedRoot?: MetaRoot | undefined } | undefined,
): MetaField[] {
  // fields() returns effective fields, so inherited fields (from extends:/super:) are included in allowlists.
  // A credential is never filterable, whatever @filterable says; a column a sibling subtype of the
  // same table marks as a credential is not either (credentialFieldNames).
  const credentials = credentialFieldNames(entity, ctx?.loadedRoot);
  const keys = requestKeyFieldNames(entity, ctx?.loadedRoot);
  return flatSurfaceFields(entity).filter(
    (c) =>
      (isFilterableField(c) || (keys.has(c.name) && !isCredentialField(c))) &&
      !credentials.has(c.name) &&
      c.name !== exclude,
  );
}

/**
 * `exclude` (FR-017): drop a field from the allowlist. Used by per-subtype TPH
 * allowlists to omit the discriminator — it's pinned by the per-subtype route
 * path, so a client must not filter on it.
 *
 * `ctx` supplies `timestampMode`: under `"date"` a `field.timestamp` column binds a JS
 * `Date`, so its rule carries `dateValues: true` and runtime-ts's filter parser coerces
 * the query-string value with `new Date(...)` rather than binding a string against a
 * Date-typed column (which threw at request time). `ctx.timestampMode` is already
 * normalized to `"string"` for sqlite/D1 at both config choke points, so no dialect
 * branching is needed here. Absent `ctx`, or in the default mode, output is unchanged.
 */
export function filterAllowlistRules(
  entity: MetaObject,
  exclude?: string,
  ctx?: { readonly loadedRoot?: MetaRoot | undefined; readonly timestampMode?: RenderContext["timestampMode"] | undefined },
): ReadonlyArray<readonly [string, FilterAllowlistRule]> {
  return filterableFields(entity, exclude, ctx).map((f) => {
    // opsForField, not opsForSubType — an int-backed field.enum (@intValueMap)
    // stores as an integer, so `like` (a substring match) is not in its band.
    const rule: FilterAllowlistRule = {
      ops: isFilterableField(f)
        ? opsForField(f)
        : opsForField(f).filter((op) => op === FILTER_OP_EQ || op === FILTER_OP_IN),
      subType: filterSubTypeFor(f.subType),
      leadingWildcard: false,
      // Only field.timestamp is governed by timestampMode — Drizzle types
      // field.date / field.time as strings under every dialect.
      ...(ctx?.timestampMode === "date" && f.subType === FIELD_SUBTYPE_TIMESTAMP ? { dateValues: true as const } : {}),
      ...valueShape(f),
    };
    return [f.effectiveJsonName, rule] as const;
  });
}

/** One rule as the generated allowlist spells it (members in a fixed order, `as const` on each). */
function filterRuleLiteral(rule: FilterAllowlistRule): string {
  const ops = rule.ops.map((o) => JSON.stringify(o)).join(", ");
  let out = `{ ops: [${ops}] as const, subType: ${JSON.stringify(rule.subType)} as const, leadingWildcard: false`;
  if (rule.dateValues) out += ", dateValues: true as const";
  if (rule.integer) out += ", integer: true as const";
  if (rule.format !== undefined) out += `, format: ${JSON.stringify(rule.format)} as const`;
  if (rule.instant) out += ", instant: true as const";
  if (rule.enumValues !== undefined) out += `, enumValues: [${rule.enumValues.map((m) => JSON.stringify(m)).join(", ")}] as const`;
  return `${out} }`;
}

export function renderFilterAllowlist(entity: MetaObject, exclude?: string, ctx?: RenderContext): Frag {
  const w = new TsWriter();
  writeFilterAllowlist(w, entity, exclude, ctx);
  return w.toFrag();
}

/** Write `<Entity>FilterAllowlist` into `w`, importing its type. */
export function writeFilterAllowlist(w: TsWriter, entity: MetaObject, exclude?: string, ctx?: RenderContext): void {
  const rules = filterAllowlistRules(entity, exclude, ctx);
  const type = w.useType("FilterAllowlist", allowlistTypesFrom(entity, ctx));
  writeAllowlist(w, `${entity.name}FilterAllowlist`, type, rules.map(([name, rule]) => `${tsKey(name)}: ${filterRuleLiteral(rule)}`));
}

/** `export const <name> = { <rows> } as const satisfies <type>;`, on one line when it has no rows. */
function writeAllowlist(w: TsWriter, name: string, type: string, rows: readonly string[]): void {
  w.blank();
  if (rows.length === 0) {
    w.line(`export const ${name} = {} as const satisfies ${type};`);
    return;
  }
  w.block(`export const ${name} = {`, () => {
    for (const r of rows) w.line(r, ",");
  }, `} as const satisfies ${type};`);
}

/** The sortable fields and their rules, as data (what `<Entity>SortAllowlist` carries). */
export function sortAllowlistRules(
  entity: MetaObject,
  exclude?: string,
  ctx?: RenderContext,
): ReadonlyArray<readonly [string, SortAllowlistRule]> {
  // Sortable = explicit @sortable === true, OR (no @sortable AND @filterable === true).
  // @sortable: false explicitly opts out. A credential is never sortable, nor a column a
  // sibling subtype marks as one. `exclude` (FR-017): per-subtype TPH allowlists omit the
  // discriminator.
  const credentials = credentialFieldNames(entity, ctx?.loadedRoot);
  const entityTextCases = declaredEntityTextSortCases(entity);
  return flatSurfaceFields(entity)
    .filter((f) => isSortableField(f) && !credentials.has(f.name) && f.name !== exclude)
    .map((f) => {
      // The DECLARED order only — an undeclared field stays `{}` so the runtime's own
      // `?? "asc"` remains the single place the fallback is spelled.
      const defaultOrder = declaredSortDefaultOrder(f);
      const textSortCases = entityTextCases.length > 0 && isTextSortField(f) ? entityTextCases : undefined;
      const rule: SortAllowlistRule = {
        ...(defaultOrder !== undefined ? { defaultOrder } : {}),
        ...(textSortCases !== undefined ? { textSortCases } : {}),
      };
      return [f.effectiveJsonName, rule] as const;
    });
}

function sortRuleLiteral(rule: SortAllowlistRule): string {
  const parts: string[] = [];
  if (rule.defaultOrder !== undefined) parts.push(`defaultOrder: ${JSON.stringify(rule.defaultOrder)} as const`);
  if (rule.textSortCases !== undefined && rule.textSortCases.length > 0) {
    parts.push(`textSortCases: [${rule.textSortCases.map((c) => JSON.stringify(c)).join(", ")}] as const`);
  }
  return parts.length === 0 ? "{}" : `{ ${parts.join(", ")} }`;
}

export function renderSortAllowlist(entity: MetaObject, exclude?: string, ctx?: RenderContext): Frag {
  const w = new TsWriter();
  writeSortAllowlist(w, entity, exclude, ctx);
  return w.toFrag();
}

/** Write `<Entity>SortAllowlist` into `w`, importing its type. */
export function writeSortAllowlist(w: TsWriter, entity: MetaObject, exclude?: string, ctx?: RenderContext): void {
  const rules = sortAllowlistRules(entity, exclude, ctx);
  const type = w.useType("SortAllowlist", allowlistTypesFrom(entity, ctx));
  writeAllowlist(w, `${entity.name}SortAllowlist`, type, rules.map(([name, rule]) => `${tsKey(name)}: ${sortRuleLiteral(rule)}`));
}

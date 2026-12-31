// Filter type template — emits <Entity>Filter type with subtype-gated operators.
// String fields get eq/ne/in/like; numbers get eq/ne/gt/gte/lt/lte/in; booleans get eq/isNull only;
// datetimes get eq/ne/gt/gte/lt/lte/in. An enum's operand type is its member union.

import { flatSurfaceFields } from "@metaobjectsdev/codegen-ts/engine";
import type { Frag } from "@metaobjectsdev/codegen-ts/engine";
import { key as tsKey, TsWriter } from "@metaobjectsdev/codegen-ts/engine";
import { MetaField, MetaObject, type MetaRoot } from "@metaobjectsdev/metadata";
import {
  FIELD_SUBTYPE_BOOLEAN,
  FIELD_SUBTYPE_INT,
  FIELD_SUBTYPE_LONG,
  FIELD_SUBTYPE_DOUBLE,
  FIELD_SUBTYPE_FLOAT,
  FIELD_SUBTYPE_CURRENCY,
  FIELD_SUBTYPE_ENUM,
} from "@metaobjectsdev/metadata";
import { filterAllowlistRules } from "./filter-allowlist.js";
import { credentialFieldNames, declaredEntityTextSortCases, isSortableField, isTextSortField } from "./filter-shared.js";
import { entityTypeNames } from "./entity-type-names.js";
import { enumValues } from "@metaobjectsdev/codegen-ts/engine";

// currency is integer minor units (allowlist `integer: true`, row schema `z.number().int()`).
// VALUE-type classification only (distinct from the OPERATOR band, which comes from
// opsForSubType). decimal is deliberately NOT here: its operator band stays NUMERIC
// (eq/ne/gt/gte/lt/lte/in/isNull, see OPS_BY_SUBTYPE) but its VALUE type is `string`,
// matching the entity field representation (exact decimal string, not lossy number).
const NUMBER_VALUE_SUBTYPES = new Set<string>([
  FIELD_SUBTYPE_INT,
  FIELD_SUBTYPE_LONG,
  FIELD_SUBTYPE_DOUBLE,
  FIELD_SUBTYPE_FLOAT,
  FIELD_SUBTYPE_CURRENCY,
]);

/**
 * The TS VALUE type a field's filter operands carry.
 *
 * A `field.enum` declaring `@values` narrows to its member union, so a misspelt member is
 * a compile error instead of an empty result. That holds for an int-backed enum
 * (`@intValueMap`) too: the wire value is still the member SYMBOL, which runtime-ts maps
 * to its integer. Read through the resolving accessor (ADR-0039) inside `enumValues`, so
 * a field inheriting `@values` from an abstract enum narrows as well.
 */
function tsNameFor(field: MetaField): string {
  if (field.subType === FIELD_SUBTYPE_BOOLEAN) return "boolean";
  if (NUMBER_VALUE_SUBTYPES.has(field.subType)) return "number";
  if (field.subType === FIELD_SUBTYPE_ENUM) {
    const values = enumValues(field);
    if (values !== undefined && values.length > 0) {
      return values.map((v) => JSON.stringify(v)).join(" | ");
    }
  }
  return "string";
}

function renderFieldUnion(field: MetaField, ops: readonly string[]): string {
  const tsName = tsNameFor(field);
  // A member union needs parentheses before `[]`; a single type name does not.
  const elementType = tsName.includes(" | ") ? `(${tsName})` : tsName;
  const opEntries = ops.map((op) => {
    if (op === "in") return `in?: ${elementType}[]`;
    if (op === "isNull") return `isNull?: boolean`;
    // `like` takes a PATTERN, never a member — it stays a string even on an enum (the
    // band itself is pinned cross-port by fixtures/conformance/filter-ops-matrix).
    if (op === "like") return `like?: string`;
    return `${op}?: ${tsName}`;
  });
  return `${tsName} | { ${opEntries.join("; ")} }`;
}

/**
 * `exclude` (FR-017): drop a field from the client filter type. Used by
 * per-subtype TPH filter types to omit the discriminator (it's pinned by the
 * per-subtype route path), keeping the client `<Sub>Filter` type aligned with
 * the server's per-subtype allowlist.
 */
export function renderFilterType(entity: MetaObject, exclude?: string, root?: MetaRoot): Frag {
  const w = new TsWriter();
  writeFilterType(w, entity, exclude, root);
  return w.toFrag();
}

/** The options every list filter carries; a field of the same name is filtered in a branch. */
const PAGE_KEYS: ReadonlySet<string> = new Set(["limit", "offset", "sort"]);
/** The further options, each offered unless the entity declares a filter field of its name. */
const OPTIONAL_PAGE_MEMBERS: readonly (readonly [name: string, type: string])[] = [
  ["search", "string"],
  ["withCount", "boolean | 1"],
  ["withMore", "boolean | 1"],
  ["withNext", "boolean | 1"],
  ["after", "string"],
  ["format", '"csv" | "json" | "xml"'],
];
/** The keys that join branches; every reader takes them as that, so no field can have one. */
const BRANCH_KEYS: ReadonlySet<string> = new Set(["or", "and"]);

/**
 * The fields `<Entity>Filter` may inspect, in order. A column a sibling subtype of the same table
 * marks as a credential is no more filterable or sortable here than in the server allowlist
 * (credentialFieldNames), or the client type would offer a filter the server answers 400.
 */
function filterSurfaceFields(entity: MetaObject, exclude?: string, root?: MetaRoot): MetaField[] {
  // flatSurfaceFields returns effective fields, so inherited fields (from extends:/super:) are included.
  const credentials = credentialFieldNames(entity, root);
  return flatSurfaceFields(entity).filter((c) => c.name !== exclude && !credentials.has(c.name));
}

type FilterTypeEntry = readonly [field: MetaField, ops: readonly string[]];

function declaredFilterEntries(entity: MetaObject, exclude?: string, root?: MetaRoot): FilterTypeEntry[] {
  const byName = new Map(filterSurfaceFields(entity, exclude, root).map((f) => [f.effectiveJsonName, f]));
  const out: FilterTypeEntry[] = [];
  for (const [name, rule] of filterAllowlistRules(entity, exclude, { loadedRoot: root })) {
    if (BRANCH_KEYS.has(name) || rule.ops.length === 0) continue;
    const field = byName.get(name);
    if (field !== undefined) out.push([field, rule.ops]);
  }
  return out;
}

/** The names of the filter fields `<Entity>Filter` declares; a generated client passes them to `buildFilterQs`. */
export function declaredFilterFieldNames(entity: MetaObject, exclude?: string, root?: MetaRoot): string[] {
  return declaredFilterEntries(entity, exclude, root).map(([f]) => f.effectiveJsonName);
}

/**
 * Write {@link renderFilterType}'s `<Entity>Filter` type into `w`.
 *
 * A field named like a list option is filtered inside an `and` or `or` branch, where the web client,
 * the routes and the node:sqlite lists all read the name as a field.
 */
export function writeFilterType(w: TsWriter, entity: MetaObject, exclude?: string, root?: MetaRoot): void {
  const filterName = entityTypeNames(entity).filter;
  const allFields = filterSurfaceFields(entity, exclude, root);
  const filterEntries = declaredFilterEntries(entity, exclude, root);
  const branchOnly = filterEntries.filter(([f]) => PAGE_KEYS.has(f.effectiveJsonName));
  // Sort union uses isSortableField — same predicate as renderSortAllowlist to prevent
  // client/server mismatches (@filterable: true + @sortable: false must be excluded from both).
  const sortable = allFields.filter(isSortableField);
  const sortFieldNames = sortable.map((f) => JSON.stringify(f.effectiveJsonName));
  const entityTextCases = declaredEntityTextSortCases(entity);
  const textSortFieldNames = entityTextCases.length > 0 ? sortable.filter(isTextSortField).map((f) => JSON.stringify(f.effectiveJsonName)) : [];

  const sortUnion = sortFieldNames.join(" | ");
  const textSortCaseSuffix = textSortFieldNames.length > 0
    ? ` | \`\${${textSortFieldNames.join(" | ")}}:\${"asc" | "desc"}:\${${entityTextCases.map((c) => JSON.stringify(c)).join(" | ")}}\``
    : "";
  const sortKeyType = sortFieldNames.length === 0
    ? "string"
    : `\`\${${sortUnion}}:\${"asc" | "desc"}\` | ${sortUnion}${textSortCaseSuffix}`;
  const sortType = sortFieldNames.length === 0
    ? "string | readonly string[]"
    : `(${sortKeyType}) | readonly (${sortKeyType})[]`;

  const member = ([f, ops]: FilterTypeEntry): string => `${tsKey(f.effectiveJsonName)}?: ${renderFieldUnion(f, ops)};`;
  const branch = branchOnly.length === 0
    ? filterName
    : `(Omit<${filterName}, ${branchOnly.map(([f]) => JSON.stringify(f.effectiveJsonName)).join(" | ")}> & { ${branchOnly.map(member).join(" ")} })`;

  w.blank();
  w.block(`export type ${filterName} = {`, () => {
    w.line("limit?: number;");
    w.line("offset?: number;");
    w.line(`sort?: ${sortType};`);
    const declared = new Set(filterEntries.map(([f]) => f.effectiveJsonName));
    for (const [name, type] of OPTIONAL_PAGE_MEMBERS) if (!declared.has(name)) w.line(`${name}?: ${type};`);
    for (const entry of filterEntries) if (!PAGE_KEYS.has(entry[0].effectiveJsonName)) w.line(member(entry));
    w.line(`or?: ${branch}[];`);
    w.line(`and?: ${branch}[];`);
  }, "};");
}

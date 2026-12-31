// FR-017 Tier 1 — TS discriminated-union + type guards + dispatcher emission.
//
// For an entity that carries `@discriminator`, this template emits:
//   1. `export type <Base> = <Sub1> | <Sub2> | ...` — discriminated union of
//      every concrete subtype declaring @discriminatorValue against this base.
//   2. `export function is<Sub>(value: <Base>): value is <Sub>` — one type
//      guard per subtype, checking the discriminator field's value.
//   3. `export function parse<Base>(row: unknown): <Base>` — runtime dispatcher
//      that reads the discriminator off the raw row and parses with the
//      matching subtype's Zod schema.
//
// When the entity does NOT carry @discriminator, returns null. When the entity
// carries @discriminator but has no concrete subtypes yet (refactor-in-progress
// shape — covered by FR-014 fixture `tph-discriminator-string-no-subtypes`),
// returns null too: there are no subtype names to union.

import type { Frag } from "@metaobjectsdev/codegen-ts/engine";
import { key, TsWriter } from "@metaobjectsdev/codegen-ts/engine";
import { jsonNameColumnMap } from "@metaobjectsdev/codegen-ts/engine";
import {
  type ColumnNamingStrategy,
  type MetaObject,
  type MetaField,
  type MetaRoot,
  isMetaObject,
  physicalNamingOf,
  resolveColumnName,
  OBJECT_ATTR_DISCRIMINATOR,
  OBJECT_ATTR_DISCRIMINATOR_VALUE,
  OBJECT_SUBTYPE_ENTITY,
} from "@metaobjectsdev/metadata";
import { flattenedMembersOf } from "@metaobjectsdev/codegen-ts/engine";

interface SubtypeBinding {
  subtype: MetaObject;
  value: string;
}

/** One concrete subtype in a {@link TphPlan}. */
export interface TphSubtypePlan {
  /** The concrete subtype entity. */
  entity: MetaObject;
  /** Its `@discriminatorValue`. */
  value: string;
  /** The per-subtype REST route segment (e.g. `"bridge"`). The ONE place this
   *  rule is derived — see {@link tphRouteSegment}. */
  routeSegment: string;
}

/**
 * The single source of truth for a TPH base's polymorphic shape: the
 * discriminator field name, the concrete subtypes (stable name-sorted order),
 * each subtype's `@discriminatorValue`, and its per-subtype route segment.
 *
 * Every generator in the stack (entity, queries, routes, hooks, grid, forms)
 * derives its TPH behavior from this one model rather than re-walking the root
 * and re-deriving the segment / write-shape independently — so the route-segment
 * rule and subtype set can never drift between, say, the generated routes and
 * the generated hooks that call them.
 */
export interface TphPlan {
  base: MetaObject;
  discriminatorField: string;
  subtypes: TphSubtypePlan[];
}

// Memoized per base instance — the plan is pure over the (immutable, fully
// resolved) post-load model, and a base belongs to exactly one root, so caching
// by the base node identity is safe and erases the repeated root walks.
const _tphPlanCache = new WeakMap<MetaObject, TphPlan | null>();

/** The per-subtype REST route segment for a discriminator value. The ONE place
 *  this rule lives: `routesFile` and the TanStack hooks both read it through the
 *  plan, so generated hooks can't call a URL the generated routes don't serve. */
export function tphRouteSegment(discriminatorValue: string): string {
  return discriminatorValue.toLowerCase();
}

/** The {@link TphPlan} for a discriminator base, or `null` when `base` is not a
 *  discriminator base (no `@discriminator`, or no concrete subtypes). */
export function tphPlan(base: MetaObject, root: MetaRoot): TphPlan | null {
  const cached = _tphPlanCache.get(base);
  if (cached !== undefined) return cached;
  // ADR-0039: own — TPH super-resolution walk (mirrors C# TphPlan). @discriminator
  // must be read own to identify WHICH hierarchy level owns it (the discriminator
  // base); a subtype must not be treated as a base by inheriting it.
  const discriminatorField = base.ownAttr(OBJECT_ATTR_DISCRIMINATOR);
  let plan: TphPlan | null = null;
  if (typeof discriminatorField === "string" && discriminatorField !== "") {
    const bindings = collectConcreteSubtypes(base, root);
    if (bindings.length > 0) {
      plan = {
        base,
        discriminatorField,
        subtypes: bindings.map((b) => ({
          entity: b.subtype,
          value: b.value,
          routeSegment: tphRouteSegment(b.value),
        })),
      };
    }
  }
  _tphPlanCache.set(base, plan);
  return plan;
}

/** True when this entity is a TPH discriminator base — it carries
 *  `@discriminator` AND at least one concrete subtype declares
 *  `@discriminatorValue` extending it. This is the predicate the generator
 *  stack uses to switch into single-table-inheritance emission. */
export function isTphDiscriminatorBase(obj: MetaObject, root: MetaRoot): boolean {
  return tphPlan(obj, root) !== null;
}

/** The concrete subtypes bound to this discriminator base, in stable
 *  (name-sorted) order. Returns `[]` when `base` is not a discriminator base. */
export function tphConcreteSubtypes(base: MetaObject, root: MetaRoot): MetaObject[] {
  return tphPlan(base, root)?.subtypes.map((s) => s.entity) ?? [];
}

/**
 * The subtype-only fields that must be folded into the base's single TPH table.
 * For each concrete subtype, every effective field NOT already on the base is
 * collected (effective, so fields declared on abstract intermediate levels of a
 * multi-level hierarchy are captured too). Deduplicated by field name across
 * subtypes — two subtypes sharing a column name contribute one column. The
 * caller emits each as a nullable column (rows of other subtypes store NULL).
 */
export function collectTphSubtypeFields(base: MetaObject, root: MetaRoot): MetaField[] {
  // ADR-0039: own — TPH super-resolution walk; @discriminator identifies the base level.
  const discFieldName = base.ownAttr(OBJECT_ATTR_DISCRIMINATOR);
  if (typeof discFieldName !== "string" || discFieldName === "") return [];

  const baseFieldNames = new Set(base.fields().map((f) => f.name));
  const seen = new Set<string>();
  const out: MetaField[] = [];
  for (const { subtype } of collectConcreteSubtypes(base, root)) {
    for (const f of subtype.fields()) {
      if (baseFieldNames.has(f.name)) continue; // base column — already emitted
      if (seen.has(f.name)) continue; // shared subtype column — emit once
      seen.add(f.name);
      out.push(f);
    }
  }
  return out;
}

/** One subtype-only physical column folded into a TPH base's Drizzle table. */
export interface TphTableColumn {
  readonly field: MetaField;
  readonly dbColumn: string;
  readonly key: string;
  readonly subtypes: readonly MetaObject[];
}

/** Physical-column and Drizzle property-key plan for a TPH base's shared table. */
export interface TphColumnPlan {
  readonly discriminatorField: string;
  readonly columns: readonly TphTableColumn[];
  readonly hasCollisions: boolean;
  readonly disambiguatedKeys: readonly string[];
  keyFor(holder: MetaObject, fieldName: string): string;
  /** `jsonName -> field name` for the base fields whose JSON name differs. */
  readonly baseFieldsMap: Readonly<Record<string, string>>;
  subtypeFieldsMap(sub: MetaObject): Readonly<Record<string, string>>;
  subtypeDropKeys(sub: MetaObject): readonly string[];
  polymorphicByValue(): Readonly<Record<string, Readonly<Record<string, string>>>>;
}

const JS_IDENT_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const RESERVED_KEYS = new Set(["__proto__", "constructor", "prototype", "toString", "valueOf"]);
const isUsablePropKey = (name: string): boolean => JS_IDENT_RE.test(name) && !RESERVED_KEYS.has(name);
const lowerFirst = (s: string): string => (s.length === 0 ? s : s.charAt(0).toLowerCase() + s.slice(1));
const upperFirst = (s: string): string => (s.length === 0 ? s : s.charAt(0).toUpperCase() + s.slice(1));

function columnToCamelCase(column: string): string {
  return column.split(/[^A-Za-z0-9]+/).filter(Boolean).map((part, i) => {
    const norm = /^[A-Z0-9]+$/.test(part) ? part.toLowerCase() : part;
    return i === 0 ? lowerFirst(norm) : upperFirst(norm);
  }).join("");
}

const EMPTY_COLUMN_PLAN: TphColumnPlan = {
  discriminatorField: "",
  columns: [],
  hasCollisions: false,
  disambiguatedKeys: [],
  keyFor: (_holder, fieldName) => fieldName,
  baseFieldsMap: {},
  subtypeFieldsMap: (sub) => jsonNameColumnMap(sub),
  subtypeDropKeys: () => [],
  polymorphicByValue: () => ({}),
};

/** Compute the physical-column and property-key plan for a TPH base's Drizzle table. */
export function tphColumnPlan(
  base: MetaObject,
  root: MetaRoot,
  strategy?: ColumnNamingStrategy,
): TphColumnPlan {
  // ADR-0039: own — TPH super-resolution walk; @discriminator identifies the base level.
  const discFieldName = base.ownAttr(OBJECT_ATTR_DISCRIMINATOR);
  if (typeof discFieldName !== "string" || discFieldName === "") return EMPTY_COLUMN_PLAN;
  const bindings = collectConcreteSubtypes(base, root);
  if (bindings.length === 0) return EMPTY_COLUMN_PLAN;

  const colStrategy = strategy ?? physicalNamingOf(base).columns;
  const baseFieldNames = new Set(base.fields().map((f) => f.name));
  const baseColumns = new Set<string>();
  const taken = new Set<string>();
  for (const f of base.fields()) {
    if (f.isDerived()) continue;
    const flat = flattenedMembersOf(f, colStrategy);
    if (flat !== undefined) {
      for (const m of flat) { baseColumns.add(m.column); taken.add(m.key); }
    } else {
      baseColumns.add(resolveColumnName(f, colStrategy));
      taken.add(f.name);
    }
  }

  const groups = new Map<string, Array<{ field: MetaField; dbColumn: string; subtypes: MetaObject[] }>>();
  for (const { subtype } of bindings) {
    for (const f of subtype.fields()) {
      if (baseFieldNames.has(f.name) || f.isDerived()) continue;
      const dbColumn = resolveColumnName(f, colStrategy);
      if (baseColumns.has(dbColumn)) continue;
      const list = groups.get(f.name) ?? [];
      if (!groups.has(f.name)) groups.set(f.name, list);
      const existing = list.find((e) => e.dbColumn === dbColumn);
      if (existing !== undefined) {
        if (!existing.subtypes.includes(subtype)) existing.subtypes.push(subtype);
      } else {
        list.push({ field: f, dbColumn, subtypes: [subtype] });
      }
    }
  }

  const collidingFields = new Set<string>();
  for (const [name, list] of groups) {
    if (list.length > 1) collidingFields.add(name);
    else taken.add(name);
  }

  const columns: TphTableColumn[] = [];
  const keyBySubAndField = new Map<string, string>();
  const keyFor = (holder: MetaObject, fieldName: string): string => keyBySubAndField.get(`${holder.name}\0${fieldName}`) ?? fieldName;
  const fieldsMapOf = (sub: MetaObject): Record<string, string> => Object.fromEntries(
    sub.fields()
      .map((f) => [f.effectiveJsonName, keyFor(sub, f.name)] as const)
      .filter(([jsonName, column]) => jsonName !== column),
  );
  const disambiguatedSet = new Set<string>();
  for (const [fieldName, list] of groups) {
    if (list.length === 1) {
      const e = list[0]!;
      columns.push({ field: e.field, dbColumn: e.dbColumn, key: fieldName, subtypes: e.subtypes });
      continue;
    }
    for (const e of list) {
      const unavailable = (k: string): boolean =>
        !isUsablePropKey(k) || taken.has(k) || (collidingFields.has(k) && k !== fieldName);
      const camel = columnToCamelCase(e.dbColumn);
      const declarer = isMetaObject(e.field.parent) ? e.field.parent.name : e.subtypes[0]!.name;
      const prefixed = `${lowerFirst(declarer)}${upperFirst(fieldName)}`;
      let key = !unavailable(camel) ? camel : !unavailable(prefixed) ? prefixed : "";
      if (key === "") {
        const stem = isUsablePropKey(camel) ? camel : isUsablePropKey(prefixed) ? prefixed : fieldName;
        let n = 2;
        while (unavailable(`${stem}_${n}`)) n++;
        key = `${stem}_${n}`;
      }
      taken.add(key);
      if (key !== fieldName) disambiguatedSet.add(key);
      columns.push({ field: e.field, dbColumn: e.dbColumn, key, subtypes: e.subtypes });
      for (const sub of e.subtypes) keyBySubAndField.set(`${sub.name}\0${fieldName}`, key);
    }
  }

  const disambiguatedKeys = [...disambiguatedSet];
  const hasCollisions = disambiguatedKeys.length > 0;
  const subFieldsBySub = new Map<string, Record<string, string>>();
  if (hasCollisions) {
    for (const { subtype } of bindings) {
      const map: Record<string, string> = {};
      for (const f of subtype.fields()) {
        const k = keyBySubAndField.get(`${subtype.name}\0${f.name}`);
        if (k !== undefined && k !== f.name) map[f.name] = k;
      }
      if (Object.keys(map).length > 0) subFieldsBySub.set(subtype.name, map);
    }
  }

  return {
    discriminatorField: discFieldName,
    columns,
    hasCollisions,
    disambiguatedKeys,
    keyFor,
    baseFieldsMap: jsonNameColumnMap(base),
    subtypeFieldsMap: fieldsMapOf,
    subtypeDropKeys: (sub) => {
      if (!hasCollisions) return [];
      const own = new Set(Object.values(subFieldsBySub.get(sub.name) ?? {}));
      return disambiguatedKeys.filter((k) => !own.has(k));
    },
    polymorphicByValue: () => {
      const renamed = new Set(bindings.flatMap(({ subtype }) => Object.values(fieldsMapOf(subtype))));
      return Object.fromEntries(
        bindings.flatMap(({ subtype, value }) => {
          const kept = subtype.fields().filter((f) => renamed.has(f.name) && f.effectiveJsonName === f.name);
          const m = { ...Object.fromEntries(kept.map((f) => [f.name, f.name])), ...fieldsMapOf(subtype) };
          return Object.keys(m).length === 0 ? [] : [[value, m] as const];
        }),
      );
    },
  };
}

/** Format a subtype's `ColumnMap` literal for generated routes/service, or undefined when none is needed. */
export function formatSubtypeColumnMap(plan: TphColumnPlan, sub: MetaObject): string | undefined {
  const fields = Object.entries(plan.subtypeFieldsMap(sub));
  const drop = plan.subtypeDropKeys(sub);
  if (fields.length === 0 && drop.length === 0) return undefined;
  const parts: string[] = [];
  if (fields.length > 0) parts.push(`fields: { ${fields.map(([k, v]) => `${key(k)}: ${JSON.stringify(v)}`).join(", ")} }`);
  if (drop.length > 0) parts.push(`drop: [${drop.map((k) => JSON.stringify(k)).join(", ")}]`);
  return `{ ${parts.join(", ")} }`;
}

/** Format the base's polymorphic `ColumnMap` literal for generated routes/service, or undefined when none is needed. */
export function formatPolymorphicColumnMap(plan: TphColumnPlan): string | undefined {
  const literal = (fields: Readonly<Record<string, string>>): string =>
    `{ ${Object.entries(fields).map(([k, v]) => `${key(k)}: ${JSON.stringify(v)}`).join(", ")} }`;
  const byValue = Object.entries(plan.polymorphicByValue()).map(([val, fields]) => `${JSON.stringify(val)}: ${literal(fields)}`);
  if (byValue.length === 0) return undefined;
  const base = Object.keys(plan.baseFieldsMap).length === 0 ? "" : ` fields: ${literal(plan.baseFieldsMap)},`;
  return `{ discriminator: ${JSON.stringify(plan.discriminatorField)},${base} byValue: { ${byValue.join(", ")} } }`;
}

/** The `columnMap` literal for M:N target rows read from `storage`'s table, or undefined when none is needed. */
export function formatTargetColumnMap(
  storage: MetaObject,
  targetObjects: readonly MetaObject[],
  pinned: boolean,
  root: MetaRoot,
  strategy?: ColumnNamingStrategy,
): string | undefined {
  const plan = tphColumnPlan(storage, root, strategy);
  if (plan === EMPTY_COLUMN_PLAN) return formatSubtypeColumnMap(plan, storage);
  return pinned && targetObjects.length === 1
    ? formatSubtypeColumnMap(plan, targetObjects[0]!)
    : formatPolymorphicColumnMap(plan);
}

/** True when {@link writeTphDiscriminatorUnion} writes a section for `base`. */
export function hasTphDiscriminatorUnion(base: MetaObject, root: MetaRoot): boolean {
  // ADR-0039: own — TPH super-resolution walk; @discriminator identifies the base level.
  const discFieldName = base.ownAttr(OBJECT_ATTR_DISCRIMINATOR);
  return typeof discFieldName === "string" && discFieldName !== "" && collectConcreteSubtypes(base, root).length > 0;
}

/** Render the TPH union + guards + dispatcher block, or null when the entity
 *  is not a discriminator-bearing base with at least one concrete subtype. */
export function renderTphDiscriminatorUnion(
  base: MetaObject,
  root: MetaRoot,
  strategy?: ColumnNamingStrategy,
): Frag | null {
  const w = new TsWriter();
  return writeTphDiscriminatorUnion(w, base, root, strategy) ? w.toFrag() : null;
}

/** Write {@link renderTphDiscriminatorUnion}'s section into `w`; false, with nothing written, when `base` is no TPH base. */
export function writeTphDiscriminatorUnion(
  w: TsWriter,
  base: MetaObject,
  root: MetaRoot,
  strategy?: ColumnNamingStrategy,
): boolean {
  if (!hasTphDiscriminatorUnion(base, root)) return false;
  const discFieldName = base.ownAttr(OBJECT_ATTR_DISCRIMINATOR) as string; // ADR-0039: own — as below
  const subtypes = collectConcreteSubtypes(base, root);
  const colPlan = tphColumnPlan(base, root, strategy);

  const baseName = base.name;
  const subType = (b: SubtypeBinding): string => w.useType(b.subtype.name, `./${b.subtype.name}.js`);

  // 1. Union type alias.
  w.blank();
  w.line(`export type ${baseName} = ${subtypes.map(subType).join(" | ")};`);

  // 2. Type guards.
  const discKey = base.fields().find((f) => f.name === discFieldName)?.effectiveJsonName ?? discFieldName;
  const discRead = JS_IDENT_RE.test(discKey) ? `value.${discKey}` : `value[${JSON.stringify(discKey)}]`;
  for (const b of subtypes) {
    w.blank();
    w.line(`/** True when value is a ${b.subtype.name} (discriminated by ${discFieldName} === "${b.value}"). */`);
    w.block(`export function is${b.subtype.name}(value: ${baseName}): value is ${subType(b)} {`, () => {
      w.line(`return ${discRead} === "${b.value}";`);
    });
  }

  // 3. Dispatcher. The head-read uses z.object so the discriminator is read
  //    without committing the row to any subtype yet.
  const z = w.use("z", "zod");
  const enumLiterals = subtypes.map((b) => JSON.stringify(b.value)).join(", ");
  w.blank();
  w.text(`
    /**
     * Parse a row from the ${baseName} table, dispatching by the
     * \`${discFieldName}\` discriminator value to the matching subtype's
     * Zod schema. Throws on unknown discriminator values.
     */
  `);
  w.block(`export function parse${baseName}(row: unknown): ${baseName} {`, () => {
    w.line(`const head = ${z}.object({ ${discFieldName}: ${z}.enum([${enumLiterals}]) }).parse(row);`);
    w.block(`switch (head.${discFieldName}) {`, () => {
      for (const b of subtypes) {
        const schema = w.use(`${b.subtype.name}Schema`, `./${b.subtype.name}.js`);
        const remapped = Object.entries(colPlan.subtypeFieldsMap(b.subtype));
        if (remapped.length === 0) {
          w.line(`case ${JSON.stringify(b.value)}: return ${schema}.parse(row);`);
        } else {
          const spreads = remapped.map(([f, k]) => `...(${JSON.stringify(k)} in r ? { ${key(f)}: r.${k} } : {})`).join(", ");
          w.block(`case ${JSON.stringify(b.value)}: {`, () => {
            w.line("const r = row as Record<string, unknown>;");
            w.line(`return ${schema}.parse({ ...r, ${spreads} });`);
          });
        }
      }
    });
  });
  return true;
}

/** Walk every top-level object.entity in the root and return the concrete
 *  subtypes whose @discriminatorValue is bound to this base via extends.
 *  Abstract intermediates are skipped (they don't have polymorphic instances). */
function collectConcreteSubtypes(base: MetaObject, root: MetaRoot): SubtypeBinding[] {
  const bindings: SubtypeBinding[] = [];
  for (const obj of root.objects()) {
    if (obj.subType !== OBJECT_SUBTYPE_ENTITY) continue;
    if (obj.isAbstract === true) continue;
    if (obj === base) continue;

    // ADR-0039: own — each concrete subtype declares its OWN @discriminatorValue;
    // it must NOT inherit a parent's value (super-resolution walk, category 3).
    const value = obj.ownAttr(OBJECT_ATTR_DISCRIMINATOR_VALUE);
    if (typeof value !== "string" || value === "") continue;

    // Walk this entity's extends chain looking for `base`.
    let cursor = obj.superResolved;
    let found = false;
    while (cursor !== undefined) {
      if (cursor === base) {
        found = true;
        break;
      }
      cursor = cursor.superResolved;
    }
    if (!found) continue;

    bindings.push({ subtype: obj, value });
  }
  // Stable order by subtype name so emission is deterministic.
  bindings.sort((a, b) => a.subtype.name.localeCompare(b.subtype.name));
  return bindings;
}

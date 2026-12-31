// `field.object @storage: flattened` — the one place codegen-ts decides what a flattened value
// object looks like in the Drizzle table and in the schemas that validate its writes.
//
// The columns are the ones `meta migrate` creates: one per member of the value object, named
// by core naming (`resolveFlattenedColumnName`), and none for the field itself. The generated
// surface is FLAT, the same surface the Prisma generator exposes: each member is a key
// `<field><Member>` (`shipToStreet`) on the Drizzle table, the Row/Insert types, the Zod
// schemas and the filter allowlist.

import {
  isMetaObject,
  refTarget,
  resolveFlattenedColumnName,
  resolveFlattenedMember,
  physicalNamingOf,
  FIELD_SUBTYPE_OBJECT,
  FIELD_ATTR_OBJECT_REF,
  FIELD_ATTR_STORAGE,
  FIELD_ATTR_FORM_EXCLUDE,
  FIELD_ATTR_JSON_NAME,
  FIELD_ATTR_MUTABILITY,
  FIELD_ATTR_SECRET,
  MUTABILITY_READ_ONLY,
  MUTABILITY_WRITE_ONCE,
  fieldMutability,
  STORAGE_FLATTENED,
  type MetaField,
  type MetaObject,
} from "@metaobjectsdev/metadata";
import type { ColumnNamingStrategy } from "./metaobjects-config.js";
import { hasWritableRdbSource } from "./source-detect.js";
import { tphDiscriminatorBase, tphStorageObject } from "./tph.js";

export interface FlattenedMember {
  /** The value object's own field. */
  readonly member: MetaField;
  /** The member presented under its flat key: what the schemas, types and codec names are derived from. */
  readonly flat: MetaField;
  /** The key of the member on the flat surface: `shipToStreet`. */
  readonly key: string;
  /** The member's column in the database: `ship_to_street`. */
  readonly column: string;
}

function upperFirst(s: string): string {
  return s.length === 0 ? s : s.charAt(0).toUpperCase() + s.slice(1);
}

/** True for a `field.object` whose storage is `flattened` (ADR-0039: resolving read). */
export function isFlattenedObjectField(field: MetaField): boolean {
  return field.subType === FIELD_SUBTYPE_OBJECT && field.attr(FIELD_ATTR_STORAGE) === STORAGE_FLATTENED;
}

/** The members of a flattened field, or undefined when it is not flattened (or names no value object). */
export function flattenedMembersOf(field: MetaField, strategy: ColumnNamingStrategy): FlattenedMember[] | undefined {
  if (!isFlattenedObjectField(field)) return undefined;
  // A derived (origin-bearing) field is materialized on the read side and owns no column, so its
  // members are no columns either; drizzle-schema and migrate's expected schema skip it too.
  if (field.isDerived()) return undefined;
  const valueObject = refTarget(field, FIELD_ATTR_OBJECT_REF);
  if (valueObject === undefined || !isMetaObject(valueObject)) return undefined;
  // ADR-0039: effective fields — members inherited via extends are columns too (as migrate does).
  return valueObject.fields().map((member) => {
    const key = field.name + upperFirst(member.name);
    return { member, flat: asFlatKey(member, key, field), key, column: resolveFlattenedColumnName(field, member, strategy) };
  });
}

/**
 * The key a field PATH names on the flat surface: a plain field name as is, a member of a
 * flattened value object (`address.countryId`, as an identity.reference @fields entry may name
 * it) as its flat key (`addressCountryId`), the Drizzle table property its column is under.
 */
export function flatKeyOfPath(entity: MetaObject, path: string): string {
  if (!path.includes(".")) return path;
  const flattened = resolveFlattenedMember(entity, path);
  return flattened === undefined ? path : flattened.embedding.name + upperFirst(flattened.member.name);
}

const MUTABILITY_TIGHTNESS = [MUTABILITY_READ_ONLY, MUTABILITY_WRITE_ONCE] as const;

/**
 * A member field presented under its flat key: it behaves as the value object's own field in
 * every way (subtype, attributes, validators) except that its `name` is `<field><Member>`,
 * which is what the Zod schema and the filter allowlist key it by, and that the write
 * protection of the flattened `parent` (`@mutability`, `@formExclude`) and its `@secret` apply to
 * every member.
 */
function asFlatKey(member: MetaField, key: string, parent: MetaField): MetaField {
  const attr = (name: string): unknown => {
    if (name === FIELD_ATTR_JSON_NAME) return undefined;
    if (name === FIELD_ATTR_FORM_EXCLUDE && parent.attr(FIELD_ATTR_FORM_EXCLUDE) === true) return true;
    if (name === FIELD_ATTR_SECRET && parent.attr(FIELD_ATTR_SECRET) === true) return true;
    if (name === FIELD_ATTR_MUTABILITY) {
      const modes = [fieldMutability(parent), fieldMutability(member)];
      return MUTABILITY_TIGHTNESS.find((mode) => modes.includes(mode)) ?? member.attr(name);
    }
    return member.attr(name);
  };
  return new Proxy(member, {
    get(target, prop) {
      if (prop === "name" || prop === "effectiveJsonName") return key;
      if (prop === "jsonName") return undefined;
      if (prop === "attr") return attr;
      const value = Reflect.get(target, prop, target) as unknown;
      return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(target) : value;
    },
  });
}

/**
 * Emit one clear warning for each `@jsonName` declared on a `@storage: flattened` field or on
 * a member of its value object (ADR-0079): flat wire keys stay `<field><Member>`, with no
 * mapping and no refusal because the same value object may also be used nested elsewhere.
 */
export function warnFlattenedJsonNames(objects: readonly MetaObject[], warn: (msg: string) => void): void {
  const seen = new Set<string>();
  for (const obj of objects) {
    if (!hasWritableRdbSource(tphStorageObject(obj))) continue;
    const strategy = physicalNamingOf(obj).columns;
    const tphBase = tphDiscriminatorBase(obj);
    const baseFieldNames = tphBase === undefined ? undefined : new Set(tphBase.fields().map((f) => f.name));
    for (const f of obj.fields()) {
      if (baseFieldNames !== undefined && !baseFieldNames.has(f.name)) continue;
      const members = flattenedMembersOf(f, strategy);
      if (members === undefined) continue;
      if (f.jsonName !== undefined) {
        const key = `${obj.name}.${f.name}`;
        if (!seen.has(key)) {
          seen.add(key);
          warn(
            `field "${obj.name}.${f.name}": @jsonName "${f.jsonName}" is ignored on @storage: flattened ` +
              `— wire keys stay "${f.name}<Member>".`,
          );
        }
      }
      for (const m of members) {
        if (m.member.jsonName !== undefined) {
          const key = `${obj.name}.${f.name}.${m.member.name}`;
          if (!seen.has(key)) {
            seen.add(key);
            warn(
              `field "${obj.name}.${f.name}.${m.member.name}": @jsonName "${m.member.jsonName}" is ignored on @storage: flattened ` +
                `— wire key stays "${m.key}".`,
            );
          }
        }
      }
    }
  }
}

/**
 * `obj.fields()` as the flat surface sees them: each flattened `field.object` replaced by its
 * members, keyed `<field><Member>`. Identical to `obj.fields()` for an object with none.
 *
 * Only a table-backed object flattens: a value object has no table, so a flattened field it
 * declares is nested jsonb when embedded. A field a TPH subtype declares beyond its base is
 * folded into the shared table as one jsonb column (`meta migrate` does not expand it), so it
 * stays a single key too.
 */
export function flatSurfaceFields(obj: MetaObject): MetaField[] {
  if (!hasWritableRdbSource(tphStorageObject(obj))) return obj.fields();
  const strategy = physicalNamingOf(obj).columns;
  const tphBase = tphDiscriminatorBase(obj);
  const baseFieldNames = tphBase === undefined ? undefined : new Set(tphBase.fields().map((f) => f.name));
  return obj.fields().flatMap((f) => {
    if (baseFieldNames !== undefined && !baseFieldNames.has(f.name)) return [f];
    const members = flattenedMembersOf(f, strategy);
    return members === undefined ? [f] : members.map((m) => m.flat);
  });
}

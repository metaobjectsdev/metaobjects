// The docs view's `storage` section: the tables and views the model declares, named by the
// port's own naming helpers (docs/features/docs-view.md, "storage").
//
// MODEL-ONLY, like the schema page a port without the expected schema writes (design call 17
// of fixtures/docs-page-conformance/): a table per concrete object whose primary source is a
// writable, managed table (abstract bases and sourceless values have none; a TPH subtype
// shares its base's table and adds its own columns after the base's, nullable; an entity
// extending a stored entity shares that entity's table and adds none), a view per
// object whose primary source is a view. The physical facts (SQL type, default, indexes,
// checks, constraint names, referential actions) are `null` here; the TypeScript run fills
// them from the expected schema when it has one (codegen-ts `withPhysicalStorage`).

import type { MetaData } from "../shared/meta-data.js";
import type { MetaObject } from "../core/object/meta-object.js";
import type { MetaField } from "../core/field/meta-field.js";
import type { MetaSource } from "../persistence/source/meta-source.js";
import { isMetaObject, isMetaSource } from "../shared/node-guards.js";
import { sharedTableBase } from "../persistence/source/shared-table.js";
import { TYPE_IDENTITY, TYPE_ORIGIN, TYPE_VALIDATOR } from "../shared/base-types.js";
import { DOC_ATTR_DESCRIPTION } from "../core/documentation/doc-constants.js";
import { OBJECT_ATTR_DISCRIMINATOR, OBJECT_ATTR_DISCRIMINATOR_VALUE } from "../core/object/object-constants.js";
import {
  FIELD_ATTR_OBJECT_REF,
  FIELD_ATTR_REQUIRED,
  FIELD_ATTR_STORAGE,
  FIELD_SUBTYPE_OBJECT,
  STORAGE_FLATTENED,
} from "../core/field/field-constants.js";
import {
  GENERATION_INCREMENT,
  GENERATION_UUID,
  IDENTITY_ATTR_FIELDS,
  IDENTITY_ATTR_GENERATION,
  IDENTITY_REFERENCE_ATTR_ENFORCE,
  IDENTITY_REFERENCE_ATTR_REFERENCES,
  IDENTITY_SUBTYPE_REFERENCE,
} from "../core/identity/identity-constants.js";
import { VALIDATOR_SUBTYPE_REQUIRED } from "../core/validator/validator-constants.js";
import { SOURCE_ATTR_SCHEMA, SOURCE_KIND_VIEW } from "../persistence/source/source-constants.js";
import {
  applyColumnNamingStrategy,
  physicalNamingOf,
  primaryRdbSource,
  resolveColumnName,
  resolveFlattenedColumnName,
} from "../naming.js";
import { refTarget, splitChildTail } from "../naming-refs.js";
import type {
  DocsViewColumn,
  DocsViewForeignKey,
  DocsViewLink,
  DocsViewStorage,
  DocsViewStoredView,
  DocsViewTable,
  DocsViewViewColumn,
} from "./types.js";

/** Links into the view, from the builder that owns the walk. */
export interface StorageLinks {
  /** The top-level node's link. */
  node(md: MetaData): DocsViewLink;
  /** The link to `field` as a member of the top-level `owner` (its own row of an inherited one). */
  member(owner: MetaData, field: MetaData): DocsViewLink | null;
}

const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function description(node: MetaData): string {
  const v = node.attr(DOC_ATTR_DESCRIPTION);
  return typeof v === "string" ? v : "";
}

function schemaOf(source: MetaSource): string {
  const v = source.attr(SOURCE_ATTR_SCHEMA);
  return typeof v === "string" ? v : "";
}

function isRequired(field: MetaData): boolean {
  // ADR-0039: resolving — @required and validator.required may be inherited via extends.
  if (field.attr(FIELD_ATTR_REQUIRED) === true) return true;
  return field.children().some((c) => c.type === TYPE_VALIDATOR && c.subType === VALIDATOR_SUBTYPE_REQUIRED);
}

function isDerived(field: MetaData): boolean {
  // ADR-0039 own (category 4): origin.* never inherits (ADR-0029).
  return field.ownChildren().some((c) => c.type === TYPE_ORIGIN);
}

/** The `@discriminator`-bearing ANCESTOR of `entity`, or undefined. */
function discriminatorBase(entity: MetaData): MetaData | undefined {
  for (let a = entity.superData; a !== undefined; a = a.superData) {
    // ADR-0039 sanctioned own: an explicit super-resolution walk reads each ancestor's own attr.
    if (a.ownAttr(OBJECT_ATTR_DISCRIMINATOR) !== undefined) return a;
  }
  return undefined;
}

function isTphSubtype(entity: MetaData): boolean {
  return entity.attr(OBJECT_ATTR_DISCRIMINATOR_VALUE) !== undefined && discriminatorBase(entity) !== undefined;
}

function tphConcreteSubtypes(base: MetaObject, objects: readonly MetaObject[]): MetaObject[] {
  if (base.attr(OBJECT_ATTR_DISCRIMINATOR) === undefined) return [];
  return objects.filter(
    (o) => !o.isAbstract && o.attr(OBJECT_ATTR_DISCRIMINATOR_VALUE) !== undefined && discriminatorBase(o) === base,
  );
}

function identityFields(identity: MetaData): string[] {
  const v = identity.attr(IDENTITY_ATTR_FIELDS);
  if (typeof v === "string") return v.split(",").map((s) => s.trim()).filter((s) => s !== "");
  return Array.isArray(v) ? v.map(String) : [];
}

function columnOf(obj: MetaObject, name: string): string {
  const f = obj.findField(name);
  return f !== undefined ? resolveColumnName(f) : applyColumnNamingStrategy(name, physicalNamingOf(obj).columns);
}

function isFlattened(field: MetaField): boolean {
  return field.subType === FIELD_SUBTYPE_OBJECT && field.attr(FIELD_ATTR_STORAGE) === STORAGE_FLATTENED;
}

interface RawColumn {
  name: string;
  nullable: boolean;
  identity: string;
  description: string;
}

function rawColumn(field: MetaData, isPk: boolean, generation: string, name: string): RawColumn {
  return {
    name,
    nullable: !isPk && !isRequired(field),
    identity: isPk && (generation === GENERATION_INCREMENT || generation === GENERATION_UUID) ? generation : "",
    description: description(field),
  };
}

function fieldColumns(field: MetaField, isPk: boolean, generation: string): RawColumn[] {
  if (isFlattened(field)) {
    const target = refTarget(field, FIELD_ATTR_OBJECT_REF);
    if (!isMetaObject(target)) return [];
    return target.fields().map((nested) => rawColumn(nested, false, "", resolveFlattenedColumnName(field, nested)));
  }
  return [rawColumn(field, isPk, generation, resolveColumnName(field))];
}

/** The referenced key's columns: an explicit dotted tail on `@references`, else the target's
 *  primary identity (its first field), else `id`. */
function targetColumns(ref: MetaData, target: MetaObject): string[] {
  const raw = ref.attr(IDENTITY_REFERENCE_ATTR_REFERENCES);
  const tail = typeof raw === "string" ? splitChildTail(raw).tail : "";
  const explicit = tail.replace(/^\./, "").split(",").map((s) => s.trim()).filter((s) => s !== "");
  let names = explicit;
  if (names.length === 0) {
    const identity = target.primaryIdentity();
    const pk = identity !== undefined ? identityFields(identity) : [];
    names = [pk[0] ?? "id"];
  }
  return names.map((n) => columnOf(target, n));
}

function foreignKeys(entity: MetaObject, objects: readonly MetaObject[], tableOf: Map<MetaData, string>): DocsViewForeignKey[] {
  const isRef = (c: MetaData): boolean => c.type === TYPE_IDENTITY && c.subType === IDENTITY_SUBTYPE_REFERENCE;
  const refs: [MetaObject, MetaData][] = entity.children().filter(isRef).map((c) => [entity, c]);
  if (entity.attr(OBJECT_ATTR_DISCRIMINATOR) !== undefined) {
    const baseNames = new Set(refs.map(([, r]) => r.name));
    for (const sub of tphConcreteSubtypes(entity, objects)) {
      for (const c of sub.children()) if (isRef(c) && !baseNames.has(c.name)) refs.push([sub, c]);
    }
  }
  const fks: DocsViewForeignKey[] = [];
  for (const [holder, ref] of refs) {
    if (ref.attr(IDENTITY_REFERENCE_ATTR_ENFORCE) === false) continue; // a logical-only reference is no constraint
    const target = refTarget(ref, IDENTITY_REFERENCE_ATTR_REFERENCES);
    if (!isMetaObject(target)) continue;
    const refTable = tableOf.get(target);
    if (refTable === undefined || refTable === "") continue;
    const names = identityFields(ref);
    if (names.length === 0) continue;
    const fk: DocsViewForeignKey = {
      columns: names.map((n) => columnOf(holder, n)),
      refTable,
      refColumns: targetColumns(ref, target),
      name: null,
      onDelete: null,
      onUpdate: null,
    };
    // Two subtypes may declare the same column: one constraint.
    const same = (a: DocsViewForeignKey): boolean =>
      a.refTable === fk.refTable && a.columns.join("\0") === fk.columns.join("\0") && a.refColumns.join("\0") === fk.refColumns.join("\0");
    if (!fks.some(same)) fks.push(fk);
  }
  return fks;
}

function key(name: string, schema: string): string {
  return schema === "" ? name : `${schema}.${name}`;
}

/** The storage section of the docs view for the top-level nodes of `root`, in declaration order. */
export function buildStorage(root: MetaData, links: StorageLinks): DocsViewStorage {
  const objects = root.children().filter(isMetaObject);

  // Pass 1: which objects own a table, and which are only a foreign-key target.
  const entities: [MetaObject, MetaSource][] = [];
  const targetOnly: [MetaObject, MetaSource][] = [];
  // Objects whose rows live in another object's table: TPH members and table-sharing extensions.
  const sharers: [MetaObject, MetaData][] = [];
  for (const obj of objects) {
    const base = discriminatorBase(obj);
    if (base !== undefined && (obj.isAbstract || isTphSubtype(obj))) {
      sharers.push([obj, base]);
      continue;
    }
    if (obj.isAbstract) continue;
    if (!obj.children().some((c) => isMetaSource(c) && c.isWritable())) continue;
    const tableOwner = sharedTableBase(obj);
    if (tableOwner !== undefined) {
      sharers.push([obj, tableOwner]);
      continue;
    }
    const source = primaryRdbSource(obj);
    if (source === undefined) continue;
    // ADR-0039 sanctioned own: @unmanaged is read off the object's OWN writable source.
    const own = obj.ownChildren().find((c): c is MetaSource => isMetaSource(c) && c.isWritable());
    if (own !== undefined && own.isUnmanaged) {
      targetOnly.push([obj, source]);
      continue;
    }
    entities.push([obj, source]);
  }
  const tableOf = new Map<MetaData, string>([...entities, ...targetOnly].map(([o, s]) => [o, s.physicalName] as const));
  for (const [member, base] of sharers) {
    const name = tableOf.get(base);
    if (name !== undefined && !tableOf.has(member)) tableOf.set(member, name);
  }

  // Every object at each storage key, in declaration order: the column → declaring field map
  // (first writer wins on a shared table) and the objects a page lists.
  const atKey = new Map<string, MetaObject[]>();
  for (const obj of objects) {
    const source = primaryRdbSource(obj);
    if (source === undefined) continue;
    const k = key(source.physicalName, schemaOf(source));
    atKey.set(k, [...(atKey.get(k) ?? []), obj]);
  }
  const fieldOf = (k: string): Map<string, { owner: MetaObject; field: MetaField }> => {
    const map = new Map<string, { owner: MetaObject; field: MetaField }>();
    for (const obj of atKey.get(k) ?? []) {
      for (const field of obj.fields()) {
        const column = resolveColumnName(field);
        if (!map.has(column)) map.set(column, { owner: obj, field });
      }
    }
    return map;
  };

  const tables: DocsViewTable[] = [];
  const keys = new Set<string>();
  for (const [entity, source] of entities) {
    const identity = entity.primaryIdentity();
    const pkNames = identity !== undefined ? identityFields(identity) : [];
    const gen = identity?.attr(IDENTITY_ATTR_GENERATION);
    const generation = typeof gen === "string" ? gen : "";
    const raw: RawColumn[] = [];
    for (const field of entity.fields()) {
      if (isDerived(field)) continue;
      const isPk = pkNames.includes(field.name);
      raw.push(...fieldColumns(field, isPk, isPk ? generation : ""));
    }
    if (entity.attr(OBJECT_ATTR_DISCRIMINATOR) !== undefined) {
      const existing = new Set(raw.map((c) => c.name));
      const baseFields = new Set(entity.fields().map((f) => f.name));
      for (const sub of tphConcreteSubtypes(entity, objects)) {
        for (const field of sub.fields()) {
          if (baseFields.has(field.name) || isDerived(field)) continue;
          const col = rawColumn(field, false, "", resolveColumnName(field));
          if (existing.has(col.name)) continue;
          col.nullable = true; // a row of any other subtype stores NULL here
          raw.push(col);
          existing.add(col.name);
        }
      }
    }
    const schema = schemaOf(source);
    const k = key(source.physicalName, schema);
    const mapping = fieldOf(k);
    const columns: DocsViewColumn[] = raw.map((c) => {
      const m = mapping.get(c.name);
      return {
        name: c.name,
        field: m === undefined ? null : links.member(m.owner, m.field),
        nullable: c.nullable,
        identity: c.identity,
        description: c.description,
        sqlType: null,
        default: null,
      };
    });
    tables.push({
      name: source.physicalName,
      schema,
      declaredBy: links.node(entity),
      objects: (atKey.get(k) ?? []).filter((o) => !o.isAbstract).map((o) => links.node(o)),
      description: description(entity),
      primaryKey: pkNames.map((n) => columnOf(entity, n)),
      columns,
      foreignKeys: foreignKeys(entity, objects, tableOf),
      indexes: null,
      checks: null,
    });
    keys.add(k);
  }

  const views: DocsViewStoredView[] = [];
  for (const obj of objects) {
    if (obj.isAbstract) continue;
    const source = primaryRdbSource(obj);
    if (source === undefined || source.effectiveKind !== SOURCE_KIND_VIEW) continue;
    const schema = schemaOf(source);
    const k = key(source.physicalName, schema);
    if (keys.has(k)) continue;
    keys.add(k);
    const columns: DocsViewViewColumn[] = [...fieldOf(k).entries()].map(([name, m]) => ({
      name,
      field: links.member(m.owner, m.field),
    }));
    views.push({
      name: source.physicalName,
      schema,
      declaredBy: links.node(obj),
      objects: (atKey.get(k) ?? []).filter((o) => !o.isAbstract).map((o) => links.node(o)),
      columns,
    });
  }

  tables.sort((a, b) => byCodeUnit(a.name, b.name));
  views.sort((a, b) => byCodeUnit(a.name, b.name));
  return { physical: false, dialect: "", tables, views };
}

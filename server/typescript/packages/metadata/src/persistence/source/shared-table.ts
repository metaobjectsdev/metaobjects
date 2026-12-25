// Which entity's table an extending entity stores its rows in.
//
// An entity that extends a stored entity and adds only a read-only source has no table of
// its own: its rows are the base's rows, read through one more view. Repeating the base's
// `source.rdb` says the same thing. Both spellings are one table with two objects on it,
// which is not the same as two unrelated objects that resolve to one name (still refused as
// ERR_DUPLICATE_SQL_NAME by `meta migrate`).

import type { AttrValue, MetaData } from "../../shared/meta-data.js";
import type { MetaObject } from "../../core/object/meta-object.js";
import {
  TYPE_FIELD, TYPE_IDENTITY, TYPE_INDEX, TYPE_RELATIONSHIP, TYPE_VALIDATOR,
} from "../../shared/base-types.js";
import { isMetaField, isMetaObject, isMetaSource, isReadOnlySource } from "../../shared/node-guards.js";
import {
  FIELD_ATTR_DEFAULT, FIELD_ATTR_REQUIRED, FIELD_ATTR_MAX_LENGTH, FIELD_ATTR_PRECISION, FIELD_ATTR_SCALE,
  FIELD_ATTR_STORAGE, FIELD_ATTR_OBJECT_REF, FIELD_ATTR_VALUE_TYPE, FIELD_ATTR_VALUES, FIELD_ATTR_INT_VALUE_MAP,
  FIELD_ATTR_STRING_VALUE_MAP, FIELD_ATTR_LENIENT, FIELD_ATTR_UNIQUE, FIELD_ATTR_AUTO_SET,
} from "../../core/field/field-constants.js";
import {
  IDENTITY_ATTR_FIELDS, IDENTITY_ATTR_GENERATION, IDENTITY_REFERENCE_ATTR_REFERENCES,
  IDENTITY_REFERENCE_ATTR_ENFORCE, IDENTITY_REFERENCE_ATTR_ON_DELETE, IDENTITY_REFERENCE_ATTR_ON_UPDATE,
  IDENTITY_SUBTYPE_REFERENCE,
} from "../../core/identity/identity-constants.js";
import {
  OBJECT_ATTR_DISCRIMINATOR, OBJECT_SUBTYPE_ENTITY,
} from "../../core/object/object-constants.js";
import {
  RELATIONSHIP_ATTR_ON_DELETE, RELATIONSHIP_ATTR_ON_UPDATE,
} from "../../core/relationship/relationship-constants.js";
import {
  VALIDATOR_ATTR_DB_CHECK, VALIDATOR_ATTR_MIN, VALIDATOR_ATTR_MAX, VALIDATOR_ATTR_PATTERN, VALIDATOR_ATTR_LEFT,
  VALIDATOR_ATTR_OP, VALIDATOR_ATTR_RIGHT, VALIDATOR_ATTR_FIELD, VALIDATOR_ATTR_WHEN, VALIDATOR_ATTR_EQUALS,
  VALIDATOR_ATTR_CONDITION,
} from "../../core/validator/validator-constants.js";
import {
  FIELD_ATTR_COLUMN, FIELD_ATTR_DB_COLUMN_TYPE, FIELD_ATTR_DB_DEFAULT, FIELD_ATTR_DB_INDEXED,
  FIELD_ATTR_FLATTENED_COLUMN_PREFIX, FIELD_ATTR_LOCAL_TIME, IDENTITY_ATTR_CONSTRAINT_NAME, IDENTITY_ATTR_EXPR,
  IDENTITY_ATTR_WHERE, IDENTITY_ATTR_ORDERS, IDENTITY_ATTR_USING, IDENTITY_ATTR_SEQUENCE_NAME,
  IDENTITY_ATTR_SEQUENCE_START,
} from "../db/db-constants.js";
import { SOURCE_ROLE_PRIMARY } from "./source-constants.js";
import { primaryRdbSource, sourceAddressKey } from "../../naming.js";

/**
 * The attributes that shape a column, a key, an index, a foreign key or a check. A redeclared
 * node may differ from the base's in any other attribute (a title, a view, a filter flag) and
 * still be the base's column. Every port holds the same list
 * (`fixtures/shared-table-conformance/`).
 */
const STORAGE_ATTRS: readonly string[] = [
  FIELD_ATTR_COLUMN, FIELD_ATTR_DB_COLUMN_TYPE, FIELD_ATTR_DB_DEFAULT, FIELD_ATTR_DB_INDEXED,
  FIELD_ATTR_FLATTENED_COLUMN_PREFIX, FIELD_ATTR_DEFAULT, FIELD_ATTR_REQUIRED, FIELD_ATTR_MAX_LENGTH,
  FIELD_ATTR_PRECISION, FIELD_ATTR_SCALE, FIELD_ATTR_STORAGE, FIELD_ATTR_OBJECT_REF, FIELD_ATTR_VALUE_TYPE,
  FIELD_ATTR_VALUES, FIELD_ATTR_INT_VALUE_MAP, FIELD_ATTR_STRING_VALUE_MAP, FIELD_ATTR_LOCAL_TIME,
  FIELD_ATTR_LENIENT, FIELD_ATTR_UNIQUE, FIELD_ATTR_AUTO_SET,
  // `fields` and `constraintName` are one name on identities, indexes and validators.
  IDENTITY_ATTR_FIELDS, IDENTITY_ATTR_CONSTRAINT_NAME, IDENTITY_ATTR_EXPR, IDENTITY_ATTR_WHERE,
  IDENTITY_ATTR_ORDERS, IDENTITY_ATTR_USING, IDENTITY_ATTR_GENERATION, IDENTITY_ATTR_SEQUENCE_NAME,
  IDENTITY_ATTR_SEQUENCE_START, IDENTITY_REFERENCE_ATTR_REFERENCES, IDENTITY_REFERENCE_ATTR_ENFORCE,
  IDENTITY_REFERENCE_ATTR_ON_DELETE, IDENTITY_REFERENCE_ATTR_ON_UPDATE,
  VALIDATOR_ATTR_DB_CHECK, VALIDATOR_ATTR_MIN, VALIDATOR_ATTR_MAX, VALIDATOR_ATTR_PATTERN, VALIDATOR_ATTR_LEFT,
  VALIDATOR_ATTR_OP, VALIDATOR_ATTR_RIGHT, VALIDATOR_ATTR_FIELD, VALIDATOR_ATTR_WHEN, VALIDATOR_ATTR_EQUALS,
  VALIDATOR_ATTR_CONDITION,
];

/**
 * The entity whose table `obj` shares through `extends`, or undefined when `obj` owns its
 * table, has none, or is part of a TPH hierarchy (whose base owns the single table by its own
 * rules). For a chain of extensions it is the entity at the top, the one that owns the table.
 *
 * `obj` must declare a read-only source of its own, and must store nothing the base's table does
 * not: see {@link sharedTableDifferences}.
 */
export function sharedTableBase(obj: MetaData): MetaObject | undefined {
  const owner = tableOwner(obj);
  return owner !== undefined && storageDifferences(obj as MetaObject, owner).length === 0 ? owner : undefined;
}

/**
 * Why an entity that extends a stored entity and adds its own read-only source can NOT share the
 * base's table: one line per field, key, index, reference or check that it adds or stores
 * differently. Empty when it shares the table, and when it is no such entity.
 */
export function sharedTableDifferences(obj: MetaData): string[] {
  const owner = tableOwner(obj);
  return owner === undefined ? [] : storageDifferences(obj as MetaObject, owner);
}

function tableOwner(obj: MetaData): MetaObject | undefined {
  if (!isStoredEntityCandidate(obj)) return undefined;
  // Only an entity extending a concrete entity can share; check before reading any source.
  const bases: MetaObject[] = [];
  for (let a = obj.superData; a !== undefined; a = a.superData) {
    if (isStoredEntityCandidate(a)) bases.push(a);
  }
  if (bases.length === 0 || obj.attr(OBJECT_ATTR_DISCRIMINATOR) !== undefined) return undefined;
  // ADR-0039 own read: the question is whether THIS entity declares a view. An inherited one
  // reads the base's rows as the base, so the two would be one object under two names.
  if (!obj.ownChildren().some(isReadOnlySource)) return undefined;
  const address = tableAddress(obj);
  if (address === undefined) return undefined;
  return bases.filter((b) => tableAddress(b) === address).at(-1);
}

function isStoredEntityCandidate(node: MetaData): node is MetaObject {
  return isMetaObject(node) && node.subType === OBJECT_SUBTYPE_ENTITY && !node.isAbstract;
}

function tableAddress(obj: MetaObject): string | undefined {
  // ADR-0039: resolving - the table may be the inherited one.
  const primaries = obj.children().filter(isMetaSource).filter((s) => s.role === SOURCE_ROLE_PRIMARY);
  if (!primaries.some((s) => s.isWritable())) return undefined;
  const source = primaryRdbSource(obj);
  return source === undefined ? undefined : sourceAddressKey(source);
}

function storageDifferences(obj: MetaObject, base: MetaObject): string[] {
  // ADR-0039: resolving - an inherited node is the base's own and differs in nothing.
  const inherited = new Set<MetaData>(base.children());
  const out: string[] = [];
  for (const node of obj.children()) {
    if (inherited.has(node)) continue;
    const same = base.children().filter((b) => b.type === node.type);
    if (node.type === TYPE_VALIDATOR) {
      // A validator may be unnamed, so it is matched by what it checks.
      if (!same.some((b) => storesTheSame(node, b))) out.push(added(node, obj, base));
      continue;
    }
    const counterpart = same.find((b) => b.name === node.name);
    // A redeclared relationship always counts: its subtype alone decides a default delete action.
    if (counterpart !== undefined && (node.type === TYPE_RELATIONSHIP || isStored(node) || isStored(counterpart))) {
      out.push(...nodeDifferences(node, counterpart, obj, base));
    } else if (counterpart === undefined && isStored(node)) {
      out.push(added(node, obj, base));
    }
  }
  return out;
}

/** A node the table carries as a column, a key, an index, a foreign key or a check. */
function isStored(node: MetaData): boolean {
  switch (node.type) {
    case TYPE_FIELD:
      return isMetaField(node) && !node.isDerived();
    case TYPE_INDEX:
    case TYPE_VALIDATOR:
      return true;
    case TYPE_IDENTITY:
      return !(node.subType === IDENTITY_SUBTYPE_REFERENCE && node.attr(IDENTITY_REFERENCE_ATTR_ENFORCE) === false);
    case TYPE_RELATIONSHIP:
      // Navigation only, unless it sets the foreign key's action.
      return node.attr(RELATIONSHIP_ATTR_ON_DELETE) !== undefined || node.attr(RELATIONSHIP_ATTR_ON_UPDATE) !== undefined;
    default:
      return false;
  }
}

function added(node: MetaData, obj: MetaObject, base: MetaObject): string {
  return `${label(node)} is on ${obj.resolutionKey()} and not on ${base.resolutionKey()}`;
}

function nodeDifferences(node: MetaData, stored: MetaData, obj: MetaObject, base: MetaObject): string[] {
  const [mine, theirs] = [obj.resolutionKey(), base.resolutionKey()];
  if (node.subType !== stored.subType) {
    return [`${label(node)} is ${node.type}.${node.subType} on ${mine} and ${stored.type}.${stored.subType} on ${theirs}`];
  }
  const out: string[] = [];
  if (node.resolvedIsArray() !== stored.resolvedIsArray()) {
    out.push(`${label(node)}: isArray is ${node.resolvedIsArray()} on ${mine} and ${stored.resolvedIsArray()} on ${theirs}`);
  }
  if (isMetaField(node) && isMetaField(stored) && node.isDerived() !== stored.isDerived()) {
    out.push(`${label(node)} is ${node.isDerived() ? "derived" : "stored"} on ${mine} and ` +
      `${stored.isDerived() ? "derived" : "stored"} on ${theirs}`);
  }
  for (const name of STORAGE_ATTRS) {
    const [a, b] = [node.attr(name), stored.attr(name)];
    if (!sameValue(a, b)) out.push(`${label(node)}: @${name} is ${shown(a)} on ${mine} and ${shown(b)} on ${theirs}`);
  }
  if (!sameValidators(node, stored)) out.push(`${label(node)} has other validators on ${mine} than on ${theirs}`);
  return out;
}

function storesTheSame(a: MetaData, b: MetaData): boolean {
  return a.subType === b.subType && STORAGE_ATTRS.every((name) => sameValue(a.attr(name), b.attr(name)));
}

function sameValidators(a: MetaData, b: MetaData): boolean {
  const [as, bs] = [a, b].map((n) => n.children().filter((c) => c.type === TYPE_VALIDATOR)) as [MetaData[], MetaData[]];
  return as.every((x) => bs.some((y) => storesTheSame(x, y))) && bs.every((y) => as.some((x) => storesTheSame(x, y)));
}

function sameValue(a: AttrValue | undefined, b: AttrValue | undefined): boolean {
  return a === b || canonical(a) === canonical(b);
}

/** The value as JSON with every map's keys in order, so two spellings of one map are equal. */
function canonical(v: unknown): string | undefined {
  return JSON.stringify(v, (_key, x: unknown) =>
    typeof x === "object" && x !== null && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x).sort(([p], [q]) => (p < q ? -1 : 1)))
      : x);
}

function shown(v: AttrValue | undefined): string {
  return v === undefined ? "not set" : canonical(v) ?? String(v);
}

function label(node: MetaData): string {
  return node.name === "" ? `${node.type}.${node.subType}` : `${node.type} "${node.name}"`;
}

// Which entity's table an extending entity stores its rows in.
//
// An entity that extends a stored entity and adds only a read-only source has no table of
// its own: its rows are the base's rows, read through one more view. Repeating the base's
// `source.rdb` says the same thing. Both spellings are one table with two objects on it,
// which is not the same as two unrelated objects that resolve to one name (still refused as
// ERR_DUPLICATE_SQL_NAME by `meta migrate`).

import type { MetaData } from "../../shared/meta-data.js";
import type { MetaObject } from "../../core/object/meta-object.js";
import { TYPE_IDENTITY, TYPE_INDEX } from "../../shared/base-types.js";
import { isMetaObject, isMetaSource } from "../../shared/node-guards.js";
import {
  OBJECT_ATTR_DISCRIMINATOR, OBJECT_SUBTYPE_ENTITY,
} from "../../core/object/object-constants.js";
import {
  IDENTITY_ATTR_FIELDS, IDENTITY_REFERENCE_ATTR_ENFORCE, IDENTITY_SUBTYPE_REFERENCE,
} from "../../core/identity/identity-constants.js";
import { SOURCE_ROLE_PRIMARY } from "./source-constants.js";
import { primaryRdbSource, resolveColumnName, sourceAddressKey } from "../../naming.js";

/**
 * The entity whose table `obj` shares through `extends`, or undefined when `obj` owns its
 * table, has none, or is part of a TPH hierarchy (whose base owns the single table by its own
 * rules). For a chain of extensions it is the entity at the top, the one that owns the table.
 *
 * An extension that adds something the base's table would have to store (a field that is not
 * derived, an index, an enforced reference) does not share it: the table belongs to the base,
 * so the addition belongs there too. `meta migrate` then refuses the pair by name instead of
 * dropping the column in silence.
 */
export function sharedTableBase(obj: MetaData): MetaObject | undefined {
  if (!isStoredEntityCandidate(obj)) return undefined;
  // Only an entity extending a concrete entity can share; check before reading any source.
  const bases: MetaObject[] = [];
  for (let a = obj.superData; a !== undefined; a = a.superData) {
    if (isStoredEntityCandidate(a)) bases.push(a);
  }
  if (bases.length === 0 || obj.attr(OBJECT_ATTR_DISCRIMINATOR) !== undefined) return undefined;
  const address = tableAddress(obj);
  if (address === undefined) return undefined;
  const owner = bases.filter((b) => tableAddress(b) === address).at(-1);
  return owner !== undefined && addsNothingStored(obj, owner) ? owner : undefined;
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

function addsNothingStored(obj: MetaObject, base: MetaObject): boolean {
  // By name and column: a field moved to another column is not stored in the base's table.
  const stored = (o: MetaObject): string[] =>
    o.fields().filter((f) => !f.isDerived()).map((f) => `${f.name}|${resolveColumnName(f)}`);
  const columns = new Set(stored(base));
  if (!stored(obj).every((c) => columns.has(c))) return false;
  const keys = new Set(base.children().filter(isConstraint).map(constraintKey));
  return obj.children().filter(isConstraint).every((c) => keys.has(constraintKey(c)));
}

/** A node the table carries as a key, an index or a foreign key. */
function isConstraint(node: MetaData): boolean {
  if (node.type === TYPE_INDEX) return true;
  return node.type === TYPE_IDENTITY &&
    !(node.subType === IDENTITY_SUBTYPE_REFERENCE && node.attr(IDENTITY_REFERENCE_ATTR_ENFORCE) === false);
}

function constraintKey(node: MetaData): string {
  const fields = node.attr(IDENTITY_ATTR_FIELDS);
  return [node.type, node.subType, ...(Array.isArray(fields) ? fields.map(String) : [String(fields ?? "")])].join("|");
}

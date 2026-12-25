// Which fields take input on create and on update?
//
// One rule across all six languages (`fixtures/field-input-conformance/`): a field takes input
// only when the request accepts it. It takes none when it has an `origin.*`, is a generated
// primary key (`increment` / `uuid`), declares `@autoSet`, declares `@mutability: "readOnly"`,
// or belongs to an `object.projection`; a `@mutability: "writeOnce"` field or an assigned
// primary key is open on create only.

import { TYPE_IDENTITY, TYPE_OBJECT, TYPE_ORIGIN } from "../../shared/base-types.js";
import type { MetaData } from "../../shared/meta-data.js";
import {
  GENERATION_INCREMENT,
  GENERATION_UUID,
  IDENTITY_ATTR_FIELDS,
  IDENTITY_ATTR_GENERATION,
  IDENTITY_SUBTYPE_PRIMARY,
} from "../identity/identity-constants.js";
import { OBJECT_SUBTYPE_PROJECTION } from "../object/object-constants.js";
import {
  AUTO_SET_ON_CREATE,
  AUTO_SET_ON_UPDATE,
  FIELD_ATTR_AUTO_SET,
} from "./field-constants.js";
import { isReadOnlyMutability, isWriteOnceMutability } from "./validate-field-mutability.js";

/** Which write request a caller is building input for. */
export type InputMode = "create" | "update";

function primaryIdentityOf(owner: MetaData): MetaData | undefined {
  // ADR-0039: resolving — a subtype inherits its base's identity.primary.
  return owner.children().find((c) => c.type === TYPE_IDENTITY && c.subType === IDENTITY_SUBTYPE_PRIMARY);
}

function primaryFieldNames(identity: MetaData): string[] {
  // ADR-0039: resolving — @fields may be inherited via extends.
  const raw = identity.attr(IDENTITY_ATTR_FIELDS);
  if (Array.isArray(raw)) return raw.map(String);
  if (typeof raw === "string") return [raw];
  return [];
}

/**
 * True when `field` takes caller input in `mode` (`"create"` or `"update"`).
 *
 * Pass `owner` when checking an inherited field in the context of a subtype that may declare
 * its own `identity.primary` or projection kind; omitted, `field.parent` is used.
 */
export function takesInput(field: MetaData, mode: InputMode, owner?: MetaData): boolean {
  const host = owner ?? field.parent;
  if (host !== undefined && host.type === TYPE_OBJECT && host.subType === OBJECT_SUBTYPE_PROJECTION) {
    return false;
  }
  // ADR-0039 own (category 4): origin.* never inherits (ADR-0029).
  if (field.ownChildren().some((c) => c.type === TYPE_ORIGIN)) return false;
  // ADR-0039: resolving — @autoSet and @mutability inherit through extends.
  const autoSet = field.attr(FIELD_ATTR_AUTO_SET);
  if (autoSet === AUTO_SET_ON_CREATE || autoSet === AUTO_SET_ON_UPDATE) return false;
  if (isReadOnlyMutability(field)) return false;
  if (mode === "update" && isWriteOnceMutability(field)) return false;

  if (host !== undefined && host.type === TYPE_OBJECT) {
    const primary = primaryIdentityOf(host);
    if (primary !== undefined && primaryFieldNames(primary).includes(field.name)) {
      const generation = primary.attr(IDENTITY_ATTR_GENERATION);
      if (generation === GENERATION_INCREMENT || generation === GENERATION_UUID) return false;
      // An assigned primary key is supplied on create only; the URL names the row on update.
      if (mode === "update") return false;
    }
  }
  return true;
}

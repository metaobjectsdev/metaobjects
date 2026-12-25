// Core model rule — `WARN_APPEND_ONLY_CASCADE_DELETE`: a relationship whose delete rule
// would delete rows of an append-only object (ADR-0074).
//
// Registered by `metaobjects-core-types` so every port's `verify` runs it through the
// model-rules gate. Advice only (`severity: "warn"`): never fails `meta verify` and never
// fails a load.

import type { ModelRule, ModelRuleFinding } from "../../model-rules.js";
import { TYPE_IDENTITY, TYPE_OBJECT, TYPE_RELATIONSHIP } from "../../shared/base-types.js";
import type { MetaData } from "../../shared/meta-data.js";
import type { MetaRoot } from "../../shared/meta-root.js";
import type { MetaObject } from "./meta-object.js";
import type { MetaRelationship } from "../relationship/meta-relationship.js";
import type { MetaReferenceIdentity } from "../identity/meta-identity.js";
import { OBJECT_SUBTYPE_ENTITY } from "./object-constants.js";
import {
  IDENTITY_REFERENCE_ATTR_ON_DELETE,
  IDENTITY_REFERENCE_ATTR_REFERENCES,
  IDENTITY_SUBTYPE_REFERENCE,
} from "../identity/identity-constants.js";
import {
  ON_DELETE_DEFAULT_BY_SUBTYPE,
  RELATIONSHIP_ATTR_CARDINALITY,
  RELATIONSHIP_ATTR_OBJECT_REF,
  RELATIONSHIP_ATTR_ON_DELETE,
  RELATIONSHIP_ATTR_THROUGH,
} from "../relationship/relationship-constants.js";
const REFERENTIAL_ACTION_CASCADE = "cascade";
import { isAppendOnly } from "../../append-only.js";
import { refTarget } from "../../naming-refs.js";
import { isOwnTopLevel } from "../systems/systems-rules.js";

/** A relationship whose delete rule would delete rows of an append-only object. */
export const WARN_APPEND_ONLY_CASCADE_DELETE = "WARN_APPEND_ONLY_CASCADE_DELETE";

/** The rule id registered under `metaobjects-core-types`. */
export const APPEND_ONLY_CASCADE_DELETE_RULE_ID = "append-only-cascade-delete";

function effectiveOnDelete(rel: MetaRelationship): string | undefined {
  // ADR-0039: resolving — @onDelete may be inherited via extends.
  const explicit = rel.attr(RELATIONSHIP_ATTR_ON_DELETE);
  if (typeof explicit === "string" && explicit !== "") return explicit;
  return ON_DELETE_DEFAULT_BY_SUBTYPE[rel.subType];
}

function hasReferenceTo(child: MetaObject, parent: MetaObject): MetaReferenceIdentity[] {
  return child.referenceIdentities().filter(
    (ref) => ref.enforce && refTarget(ref, IDENTITY_REFERENCE_ATTR_REFERENCES) === parent,
  );
}

/** True when every enforced FK from `child` to `parent` explicitly overrides `@onDelete` away from cascade. */
function overriddenAwayFromCascade(child: MetaObject, parent: MetaObject): boolean {
  const refs = hasReferenceTo(child, parent);
  if (refs.length === 0) return false;
  return refs.every((ref) => {
    const explicit = ref.attr(IDENTITY_REFERENCE_ATTR_ON_DELETE);
    return typeof explicit === "string" && explicit !== "" && explicit !== REFERENTIAL_ACTION_CASCADE;
  });
}

function isToOneCardinality(card: unknown): boolean {
  if (typeof card !== "string") return false;
  const c = card.toLowerCase();
  return c === "one" || c === "many-to-one" || c === "one-to-one";
}

function isToManyCardinality(card: unknown): boolean {
  if (typeof card !== "string") return false;
  const c = card.toLowerCase();
  return c === "many" || c === "one-to-many";
}

function checkRelationship(owner: MetaObject, rel: MetaRelationship, root: MetaRoot, out: ModelRuleFinding[]): void {
  // M:N relationships delegate FKs to the junction entity's own references.
  if (rel.attr(RELATIONSHIP_ATTR_THROUGH) !== undefined) return;
  if (effectiveOnDelete(rel) !== REFERENTIAL_ACTION_CASCADE) return;
  const target = refTarget(rel, RELATIONSHIP_ATTR_OBJECT_REF);
  if (target === undefined || target.type !== TYPE_OBJECT || target.subType !== OBJECT_SUBTYPE_ENTITY) return;
  const targetObj = target as MetaObject;

  const card = rel.attr(RELATIONSHIP_ATTR_CARDINALITY);
  const ownerHoldsFk = hasReferenceTo(owner, targetObj).length > 0;
  const targetHoldsFk = hasReferenceTo(targetObj, owner).length > 0;

  // Parent-side relationship: deleting `owner` would cascade-delete rows of append-only `targetObj`.
  const parentToChild =
    isToManyCardinality(card) ||
    (targetHoldsFk && !ownerHoldsFk) ||
    (!isToOneCardinality(card) && !ownerHoldsFk);
  if (parentToChild && isAppendOnly(targetObj, root) && !overriddenAwayFromCascade(targetObj, owner)) {
    out.push({
      severity: "warn",
      code: WARN_APPEND_ONLY_CASCADE_DELETE,
      node: rel,
      message:
        `relationship "${rel.name}" on "${owner.name}" has delete rule "cascade" targeting append-only entity "${targetObj.name}", ` +
        `which would delete rows of "${targetObj.name}" when a "${owner.name}" is deleted. ` +
        `Set @onDelete: restrict (or no-action) instead.`,
    });
    return;
  }

  // Child-side relationship: deleting `targetObj` would cascade-delete rows of append-only `owner`.
  const childToParent =
    (isToOneCardinality(card) && (!targetHoldsFk || ownerHoldsFk)) ||
    (ownerHoldsFk && !isToManyCardinality(card));
  if (childToParent && isAppendOnly(owner, root) && !overriddenAwayFromCascade(owner, targetObj)) {
    out.push({
      severity: "warn",
      code: WARN_APPEND_ONLY_CASCADE_DELETE,
      node: rel,
      message:
        `relationship "${rel.name}" on append-only entity "${owner.name}" has delete rule "cascade" to "${targetObj.name}", ` +
        `which would delete rows of "${owner.name}" when a "${targetObj.name}" is deleted. ` +
        `Set @onDelete: restrict (or no-action) instead.`,
    });
  }
}

function checkReference(owner: MetaObject, ref: MetaReferenceIdentity, out: ModelRuleFinding[]): void {
  if (!ref.enforce) return;
  const onDelete = ref.attr(IDENTITY_REFERENCE_ATTR_ON_DELETE);
  if (onDelete !== REFERENTIAL_ACTION_CASCADE) return;
  const target = refTarget(ref, IDENTITY_REFERENCE_ATTR_REFERENCES);
  const targetName = target?.name ?? String(ref.attr(IDENTITY_REFERENCE_ATTR_REFERENCES) ?? "");
  out.push({
    severity: "warn",
    code: WARN_APPEND_ONLY_CASCADE_DELETE,
    node: ref,
    message:
      `reference "${ref.name}" on append-only entity "${owner.name}" sets @onDelete: cascade to "${targetName}", ` +
      `which would delete rows of "${owner.name}" when a "${targetName}" is deleted. ` +
      `Set @onDelete: restrict (or no-action) instead.`,
  });
}

export const appendOnlyCascadeDeleteRule: ModelRule = {
  id: APPEND_ONLY_CASCADE_DELETE_RULE_ID,
  description: "Advises when a relationship or reference delete rule would cascade-delete rows of an append-only object.",
  check(root: MetaRoot): ModelRuleFinding[] {
    const out: ModelRuleFinding[] = [];
    // ADR-0039 sanctioned own: the root has no super chain, and walking each object's own
    // declarations reports each cascading relationship once on the declaring object.
    for (const top of root.ownChildren()) {
      if (!isOwnTopLevel(root, top)) continue;
      if (top.type !== TYPE_OBJECT || top.subType !== OBJECT_SUBTYPE_ENTITY) continue;
      const obj = top as MetaObject;
      const objAppendOnly = isAppendOnly(obj, root);
      for (const child of obj.ownChildren()) {
        if (child.type === TYPE_RELATIONSHIP) {
          checkRelationship(obj, child as MetaRelationship, root, out);
        } else if (objAppendOnly && child.type === TYPE_IDENTITY && child.subType === IDENTITY_SUBTYPE_REFERENCE) {
          checkReference(obj, child as MetaReferenceIdentity, out);
        }
      }
    }
    return out;
  },
};

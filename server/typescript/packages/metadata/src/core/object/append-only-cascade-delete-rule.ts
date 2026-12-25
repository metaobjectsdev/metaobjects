// Core model rule — `WARN_APPEND_ONLY_CASCADE_DELETE`: a relationship whose delete rule
// would delete rows of an append-only object (ADR-0074).
//
// Registered by `metaobjects-core-types` so every port's `verify` runs it through the
// model-rules gate. Advice only (`severity: "warn"`): never fails `meta verify` and never
// fails a load.
//
// Walks concrete entities' effective references and relationships (ADR-0039 resolving
// accessors: inherited declarations count on the concrete entity that holds the table) and
// resolves each foreign key's governing delete rule with the same 3-tier precedence as
// `migrate-ts` `resolveReferentialActions` (reference -> correlated sibling relationship ->
// correlated reverse relationship on the target).

import type { ModelRule, ModelRuleFinding } from "../../model-rules.js";
import { TYPE_OBJECT } from "../../shared/base-types.js";
import { PACKAGE_SEPARATOR } from "../../shared/structural.js";
import type { MetaData } from "../../shared/meta-data.js";
import type { MetaRoot } from "../../shared/meta-root.js";
import type { MetaObject } from "./meta-object.js";
import type { MetaRelationship } from "../relationship/meta-relationship.js";
import type { MetaReferenceIdentity } from "../identity/meta-identity.js";
import { OBJECT_SUBTYPE_ENTITY } from "./object-constants.js";
import {
  IDENTITY_REFERENCE_ATTR_ON_DELETE,
  IDENTITY_REFERENCE_ATTR_REFERENCES,
} from "../identity/identity-constants.js";
import {
  ON_DELETE_DEFAULT_BY_SUBTYPE,
  RELATIONSHIP_ATTR_CARDINALITY,
  RELATIONSHIP_ATTR_OBJECT_REF,
  RELATIONSHIP_ATTR_ON_DELETE,
  RELATIONSHIP_ATTR_THROUGH,
} from "../relationship/relationship-constants.js";
import { resolveRelationshipReference } from "../relationship/resolve-relationship-reference.js";
import { isAppendOnly } from "../../append-only.js";
import { effectivePackageOf, refTarget } from "../../naming-refs.js";
import { isOwnTopLevel } from "../systems/systems-rules.js";

const REFERENTIAL_ACTION_CASCADE = "cascade";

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

function allReferencesTo(child: MetaObject, parent: MetaObject): MetaReferenceIdentity[] {
  return child.referenceIdentities().filter(
    (ref) => refTarget(ref, IDENTITY_REFERENCE_ATTR_REFERENCES) === parent,
  );
}

function enforcedReferencesTo(child: MetaObject, parent: MetaObject): MetaReferenceIdentity[] {
  return allReferencesTo(child, parent).filter((ref) => ref.enforce);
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

/**
 * Tier-2 correlation (matches `migrate-ts` `findSiblingRelationship`): the effective
 * non-`@through` relationship on `child` that navigates `ref`.
 */
function findSiblingRelationship(
  child: MetaObject,
  ref: MetaReferenceIdentity,
  parent: MetaObject,
): MetaRelationship | undefined {
  return child.relationships().find((r) => {
    if (r.attr(RELATIONSHIP_ATTR_THROUGH) !== undefined) return false;
    if (refTarget(r, RELATIONSHIP_ATTR_OBJECT_REF) !== parent) return false;
    return resolveRelationshipReference(child, r.name, parent, r.sourceRefField) === ref;
  });
}

/**
 * Tier-3 correlation (matches `migrate-ts` `findReverseRelationship`): the sole effective
 * non-`@through` relationship on `parent` targeting `child`, when `child` holds exactly one
 * enforced reference to `parent`.
 */
function findReverseRelationship(
  child: MetaObject,
  ref: MetaReferenceIdentity,
  parent: MetaObject,
): MetaRelationship | undefined {
  const enforced = enforcedReferencesTo(child, parent);
  if (enforced.length !== 1 || enforced[0] !== ref) return undefined;
  const reverse = parent.relationships().filter((r) => {
    if (r.attr(RELATIONSHIP_ATTR_THROUGH) !== undefined) return false;
    return refTarget(r, RELATIONSHIP_ATTR_OBJECT_REF) === child;
  });
  return reverse.length === 1 ? reverse[0] : undefined;
}

function hasNonThroughRelationshipTo(owner: MetaObject, target: MetaObject): boolean {
  return owner.relationships().some(
    (r) => r.attr(RELATIONSHIP_ATTR_THROUGH) === undefined && refTarget(r, RELATIONSHIP_ATTR_OBJECT_REF) === target,
  );
}

function findingFor(owner: MetaObject, member: MetaData, message: string): ModelRuleFinding {
  if (member.parent === owner) {
    return {
      severity: "warn",
      code: WARN_APPEND_ONLY_CASCADE_DELETE,
      node: member,
      message,
    };
  }
  const pkg = effectivePackageOf(owner);
  const path = pkg === "" ? `${owner.name}.${member.name}` : `${pkg}${PACKAGE_SEPARATOR}${owner.name}.${member.name}`;
  return {
    severity: "warn",
    code: WARN_APPEND_ONLY_CASCADE_DELETE,
    path,
    message,
  };
}

function checkEnforcedReference(
  child: MetaObject,
  ref: MetaReferenceIdentity,
  out: ModelRuleFinding[],
): void {
  if (!ref.enforce) return;

  // Tier 1: explicit @onDelete directly on the identity.reference governs.
  const refOnDelete = ref.attr(IDENTITY_REFERENCE_ATTR_ON_DELETE);
  if (typeof refOnDelete === "string" && refOnDelete !== "") {
    if (refOnDelete === REFERENTIAL_ACTION_CASCADE) {
      const target = refTarget(ref, IDENTITY_REFERENCE_ATTR_REFERENCES);
      const targetName = target?.name ?? String(ref.attr(IDENTITY_REFERENCE_ATTR_REFERENCES) ?? "");
      out.push(
        findingFor(
          child,
          ref,
          `reference "${ref.name}" on append-only entity "${child.name}" sets @onDelete: cascade to "${targetName}", ` +
            `which would delete rows of "${child.name}" when a "${targetName}" is deleted. ` +
            `Set @onDelete: restrict (or no-action) instead.`,
        ),
      );
    }
    return;
  }

  const target = refTarget(ref, IDENTITY_REFERENCE_ATTR_REFERENCES);
  if (target === undefined || target.type !== TYPE_OBJECT || target.subType !== OBJECT_SUBTYPE_ENTITY) return;
  const parent = target as MetaObject;

  // Tier 2: correlated sibling relationship on `child` governs over any parent-side relationship.
  const sibling = findSiblingRelationship(child, ref, parent);
  if (sibling !== undefined) {
    if (effectiveOnDelete(sibling) === REFERENTIAL_ACTION_CASCADE) {
      out.push(
        findingFor(
          child,
          sibling,
          `relationship "${sibling.name}" on append-only entity "${child.name}" has delete rule "cascade" to "${parent.name}", ` +
            `which would delete rows of "${child.name}" when a "${parent.name}" is deleted. ` +
            `Set @onDelete: restrict (or no-action) instead.`,
        ),
      );
    }
    return;
  }

  // Tier 3: correlated reverse relationship on `parent`.
  const reverse = findReverseRelationship(child, ref, parent);
  if (reverse !== undefined && effectiveOnDelete(reverse) === REFERENTIAL_ACTION_CASCADE) {
    out.push(
      findingFor(
        parent,
        reverse,
        `relationship "${reverse.name}" on "${parent.name}" has delete rule "cascade" targeting append-only entity "${child.name}", ` +
          `which would delete rows of "${child.name}" when a "${parent.name}" is deleted. ` +
          `Set @onDelete: restrict (or no-action) instead.`,
      ),
    );
  }
}

function checkConceptualRelationship(
  owner: MetaObject,
  rel: MetaRelationship,
  root: MetaRoot,
  out: ModelRuleFinding[],
): void {
  // M:N relationships delegate FKs to the junction entity's own references.
  if (rel.attr(RELATIONSHIP_ATTR_THROUGH) !== undefined) return;
  if (effectiveOnDelete(rel) !== REFERENTIAL_ACTION_CASCADE) return;
  const target = refTarget(rel, RELATIONSHIP_ATTR_OBJECT_REF);
  if (target === undefined || target.type !== TYPE_OBJECT || target.subType !== OBJECT_SUBTYPE_ENTITY) return;
  const targetObj = target as MetaObject;
  if (targetObj.isAbstract) return;

  // Pairs with any identity.reference are governed solely by the FK pass above.
  if (allReferencesTo(owner, targetObj).length > 0 || allReferencesTo(targetObj, owner).length > 0) return;

  const card = rel.attr(RELATIONSHIP_ATTR_CARDINALITY);
  if ((isToManyCardinality(card) || !isToOneCardinality(card)) && isAppendOnly(targetObj, root)) {
    if (hasNonThroughRelationshipTo(targetObj, owner)) return;
    out.push(
      findingFor(
        owner,
        rel,
        `relationship "${rel.name}" on "${owner.name}" has delete rule "cascade" targeting append-only entity "${targetObj.name}", ` +
          `which would delete rows of "${targetObj.name}" when a "${owner.name}" is deleted. ` +
          `Set @onDelete: restrict (or no-action) instead.`,
      ),
    );
    return;
  }

  if (isToOneCardinality(card) && isAppendOnly(owner, root)) {
    out.push(
      findingFor(
        owner,
        rel,
        `relationship "${rel.name}" on append-only entity "${owner.name}" has delete rule "cascade" to "${targetObj.name}", ` +
          `which would delete rows of "${owner.name}" when a "${targetObj.name}" is deleted. ` +
          `Set @onDelete: restrict (or no-action) instead.`,
      ),
    );
  }
}

export const appendOnlyCascadeDeleteRule: ModelRule = {
  id: APPEND_ONLY_CASCADE_DELETE_RULE_ID,
  description: "Advises when a relationship or reference delete rule would cascade-delete rows of an append-only object.",
  check(root: MetaRoot): ModelRuleFinding[] {
    const out: ModelRuleFinding[] = [];
    // ADR-0039: concrete entities hold tables; walk their effective (resolving) references and relationships.
    for (const top of root.ownChildren()) {
      if (!isOwnTopLevel(root, top)) continue;
      if (top.type !== TYPE_OBJECT || top.subType !== OBJECT_SUBTYPE_ENTITY) continue;
      const obj = top as MetaObject;
      if (obj.isAbstract) continue;

      if (isAppendOnly(obj, root)) {
        for (const ref of obj.referenceIdentities()) {
          checkEnforcedReference(obj, ref, out);
        }
      }
      for (const rel of obj.relationships()) {
        checkConceptualRelationship(obj, rel, root, out);
      }
    }
    return out;
  },
};

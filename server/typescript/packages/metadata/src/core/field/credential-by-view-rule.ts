// Core model rule — `WARN_CREDENTIAL_BY_VIEW`: a field declares `view.password` without
// `@secret: true`.
//
// `view.password` used to be the only way to mark a credential field (a security fact living
// in TypeScript-only UI vocabulary). `@secret: true` is now core vocabulary on `field.*` in
// every port. Until the next major stops treating `view.password` as a credential marker,
// every port's `verify` advises the author to add `@secret: true` (or run
// `meta upgrade --apply`).
//
// Registered by `metaobjects-core-types` so every port's `verify` runs it through the
// model-rules gate, and the loader never runs it (warnings never break a load).
//
// ADR-0039 discipline:
//   - Top-level nodes and an object's declared fields are walked with OWN accessors so a
//     base declaration is reported once, never repeated on every subtype that inherits it.
//   - Checking whether a field declares `view.password` uses `ownChildren()` for the same
//     reason (an inherited `view.password` is reported once on the base field).
//   - A value object's member is the exception: it is asked with the RESOLVING `children()`,
//     because the value is sent from that member however it got the view.
//   - Checking `@secret` uses the RESOLVING `attr()`, so a field that inherits `@secret: true`
//     via `extends` and adds `view.password` is clean.

import type { ModelRule, ModelRuleFinding } from "../../model-rules.js";
import { TYPE_FIELD, TYPE_OBJECT, TYPE_VIEW } from "../../shared/base-types.js";
import type { MetaData } from "../../shared/meta-data.js";
import type { MetaRoot } from "../../shared/meta-root.js";
import { VIEW_SUBTYPE_PASSWORD } from "../../presentation/view/view-constants.js";
import { OBJECT_SUBTYPE_VALUE } from "../object/object-constants.js";
import { FIELD_ATTR_SECRET } from "./field-constants.js";
import { isOwnTopLevel } from "../systems/systems-rules.js";

/** A field declares `view.password` without `@secret: true`. */
export const WARN_CREDENTIAL_BY_VIEW = "WARN_CREDENTIAL_BY_VIEW";

/** The rule id registered under `metaobjects-core-types`. */
export const CREDENTIAL_BY_VIEW_RULE_ID = "credential-by-view";

function ownsPasswordView(field: MetaData): boolean {
  // ADR-0039 sanctioned own: report the declaration once, on the field that declares
  // `view.password`, rather than repeating it on every extending field or subtype.
  return field.ownChildren().some((c) => c.type === TYPE_VIEW && c.subType === VIEW_SUBTYPE_PASSWORD);
}

/**
 * A value object's member: the same marker hides nothing there, because a value object is sent
 * whole. `meta upgrade` does not add `@secret` to it, so this message never suggests that.
 */
function checkValueObjectMember(object: MetaData, field: MetaData, out: ModelRuleFinding[]): void {
  // ADR-0039: resolving — a `view.password` the member takes through `extends` misleads the same way.
  if (!field.children().some((c) => c.type === TYPE_VIEW && c.subType === VIEW_SUBTYPE_PASSWORD)) return;
  if (field.attr(FIELD_ATTR_SECRET) === true) return;
  out.push({
    severity: "warn",
    code: WARN_CREDENTIAL_BY_VIEW,
    node: field,
    message:
      `field "${field.name}" of value object "${object.name}" uses view.password, but its value IS sent: ` +
      "a value object goes into an answer whole, and view.password only masks the form input. " +
      "Move the secret to the entity, as a field of its own, and mark it @secret: true.",
  });
}

function checkField(field: MetaData, out: ModelRuleFinding[]): void {
  if (!ownsPasswordView(field)) return;
  // ADR-0039: resolving — `@secret: true` inherited via `extends` satisfies the check.
  if (field.attr(FIELD_ATTR_SECRET) === true) return;
  out.push({
    severity: "warn",
    code: WARN_CREDENTIAL_BY_VIEW,
    node: field,
    message:
      `field "${field.name}" uses view.password without @secret: true. Marking a credential ` +
      "through a UI view is deprecated and will stop hiding the field at the next major; " +
      "add @secret: true (or run `meta upgrade --apply`).",
  });
}

export const credentialByViewRule: ModelRule = {
  id: CREDENTIAL_BY_VIEW_RULE_ID,
  description: "Advises when a field declares view.password without @secret: true.",
  check(root: MetaRoot): ModelRuleFinding[] {
    const out: ModelRuleFinding[] = [];
    // ADR-0039 sanctioned own: the root has no super chain, and an object's own children are
    // its declared fields (so an inherited field is reported once on its declaring base).
    for (const top of root.ownChildren()) {
      if (!isOwnTopLevel(root, top)) continue;
      if (top.type === TYPE_FIELD) {
        checkField(top, out);
      } else if (top.type === TYPE_OBJECT) {
        for (const child of top.ownChildren()) {
          if (child.type !== TYPE_FIELD) continue;
          if (top.subType === OBJECT_SUBTYPE_VALUE) checkValueObjectMember(top, child, out);
          else checkField(child, out);
        }
      }
    }
    return out;
  },
};

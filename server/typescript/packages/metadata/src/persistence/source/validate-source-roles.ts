// Validation pass: one-primary multi-source rule.
//
// An object that declares ≥1 source.rdb MUST have exactly one with role "primary", its own
// or, for an entity that extends a stored entity and adds only read-only sources, the
// writable one it inherits.
// Zero sources is allowed (object is not persisted). Only source.rdb counts: @role
// is an rdb attr, and a document or search source is never a relational primary. Violations:
//   ERR_SOURCE_NO_PRIMARY      — sources present but none, own or inherited, is role "primary"
//   ERR_SOURCE_MULTIPLE_PRIMARY — more than one source has role "primary"

import type { MetaData } from "../../shared/meta-data.js";
import { ParseError } from "../../errors.js";
import { TYPE_OBJECT } from "../../shared/base-types.js";
import type { MetaSource } from "./meta-source.js";
import { isRdbSource, isWritableSource } from "../../shared/node-guards.js";
import { SOURCE_ROLE_PRIMARY, SOURCE_READ_ONLY_KINDS } from "./source-constants.js";
import { OBJECT_SUBTYPE_ENTITY } from "../../core/object/object-constants.js";

/** ADR-0039: resolving — an entity's writable primary source may be the one it inherits. */
function inheritsWritablePrimary(obj: MetaData): boolean {
  return obj.subType === OBJECT_SUBTYPE_ENTITY &&
    obj.children().some((c) => isWritableSource(c) && c.role === SOURCE_ROLE_PRIMARY);
}

/**
 * Walks every object in the root and enforces the one-primary rule for
 * multi-source objects that declare a source.rdb of their own:
 *  - 0 sources → no error (object is not backed by any store).
 *  - 1+ sources, exactly 1 with role "primary" → OK.
 *  - 1+ sources, 0 with role "primary" → OK when an entity inherits a writable primary
 *    source through `extends`, else ERR_SOURCE_NO_PRIMARY.
 *  - 1+ sources, 2+ with role "primary" → ERR_SOURCE_MULTIPLE_PRIMARY.
 */
export function validateSourceRoles(root: MetaData): ParseError[] {
  const errors: ParseError[] = [];

  // ADR-0039: root has no super; children()==ownChildren() but resolving is the default.
  for (const obj of root.children().filter((c) => c.type === TYPE_OBJECT)) {
    // ADR-0039: own — which sources THIS object declares, so that one repeating its base's
    // table counts one primary and not two. Whether it HAS a primary resolves (below).
    // The role/kind reads below resolve via MetaSource getters.
    const sources: MetaSource[] = obj.ownChildren().filter(isRdbSource);

    if (sources.length === 0) continue;

    const primaryCount = sources.filter((s) => s.role === SOURCE_ROLE_PRIMARY).length;

    if (primaryCount === 0 && !inheritsWritablePrimary(obj)) {
      errors.push(
        new ParseError(
          `object "${obj.name}" declares ${sources.length} source(s) but none has role "${SOURCE_ROLE_PRIMARY}"`,
          { code: "ERR_SOURCE_NO_PRIMARY", source: obj.source },
        ),
      );
    } else if (primaryCount > 1) {
      errors.push(
        new ParseError(
          `object "${obj.name}" declares ${primaryCount} sources with role "${SOURCE_ROLE_PRIMARY}"; exactly one is required`,
          { code: "ERR_SOURCE_MULTIPLE_PRIMARY", source: obj.source },
        ),
      );
    }

    // FR-024 (ADR-0028) — THE HARD CUTOVER: an entity's PRIMARY source must be
    // writable; read-only kinds (view/materializedView/storedProc/tableFunction)
    // are legal only in non-primary (read) roles. The pre-FR-024 spellings
    // (view-primary "projection" entities, proc-result-as-entity) are removed
    // outright — a derived read model is an `object.projection`.
    if (obj.subType === OBJECT_SUBTYPE_ENTITY) {
      for (const s of sources) {
        if (s.role === SOURCE_ROLE_PRIMARY && SOURCE_READ_ONLY_KINDS.has(s.effectiveKind)) {
          errors.push(
            new ParseError(
              `entity "${obj.name}" has a primary source of read-only kind "${s.effectiveKind}" — ` +
                `read-only kinds are legal only in non-primary roles; a derived read model ` +
                `is an object.projection (FR-024, ADR-0028)`,
              { code: "ERR_ENTITY_PRIMARY_SOURCE_READONLY", source: s.source },
            ),
          );
        }
      }
    }
  }

  return errors;
}

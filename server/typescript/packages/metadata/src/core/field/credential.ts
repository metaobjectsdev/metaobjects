// The one definition of a credential field, shared by the loader, the report read model and
// every generator.

import type { MetaData } from "../../shared/meta-data.js";
import { TYPE_VIEW } from "../../shared/base-types.js";
import { VIEW_SUBTYPE_PASSWORD } from "../../presentation/view/view-constants.js";
import { FIELD_ATTR_SECRET } from "./field-constants.js";

/** True when the field carries an effective `@secret: true` (ADR-0039: resolving). */
export function isSecretField(field: MetaData): boolean {
  return field.attr(FIELD_ATTR_SECRET) === true;
}

/** True when the field carries `@secret: true` or declares/inherits a `view.password` (ADR-0039: resolving). */
export function hasCredentialMark(field: MetaData): boolean {
  return (
    isSecretField(field) ||
    field.children().some((c) => c.type === TYPE_VIEW && c.subType === VIEW_SUBTYPE_PASSWORD)
  );
}

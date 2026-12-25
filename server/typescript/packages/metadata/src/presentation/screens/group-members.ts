// groupMembers(object, name) — the single helper every generator and hand code calls to read
// an object's effective member names for a named group, with the section 3 defaults (ADR-0075).
//
// ADR-0039: resolving throughout — reads effective groups, effective members, effective fields,
// effective identities and effective layout.dataGrid @columns.

import type { MetaData } from "../../shared/meta-data.js";
import {
  TYPE_FIELD,
  TYPE_GROUP,
  TYPE_IDENTITY,
  TYPE_LAYOUT,
  TYPE_MEMBER,
  TYPE_ORIGIN,
} from "../../shared/base-types.js";
import {
  FIELD_ATTR_AUTO_SET,
  FIELD_ATTR_DEFAULT,
  FIELD_ATTR_FORM_EXCLUDE,
  FIELD_ATTR_MUTABILITY,
  MUTABILITY_READ_ONLY,
} from "../../core/field/field-constants.js";
import { hasCredentialMark } from "../../core/field/credential.js";
import {
  GENERATION_ASSIGNED,
  IDENTITY_ATTR_FIELDS,
  IDENTITY_ATTR_GENERATION,
  IDENTITY_SUBTYPE_PRIMARY,
} from "../../core/identity/identity-constants.js";
import {
  LAYOUT_DATA_GRID_ATTR_COLUMNS,
  LAYOUT_SUBTYPE_DATA_GRID,
} from "../layout/layout-constants.js";
import {
  GROUP_NAME_CREATE,
  GROUP_NAME_LIST,
  GROUP_NAME_UPDATE,
  GROUP_NAME_VIEW,
  GROUP_SUBTYPE_MEMBERS,
  MEMBER_SUBTYPE_FIELD,
} from "./screens-constants.js";

function isDbAutoDefault(field: MetaData): boolean {
  const def = field.attr(FIELD_ATTR_DEFAULT);
  if (typeof def !== "string") return false;
  const upper = def.toUpperCase();
  return upper === "CURRENT_TIMESTAMP" || upper === "NOW" || upper === "NOW()";
}

function generatedPrimaryKeyFields(object: MetaData): Set<string> {
  const out = new Set<string>();
  for (const child of object.children()) {
    if (child.type !== TYPE_IDENTITY || child.subType !== IDENTITY_SUBTYPE_PRIMARY) continue;
    const gen = child.attr(IDENTITY_ATTR_GENERATION);
    if (typeof gen !== "string" || gen === "" || gen === GENERATION_ASSIGNED) continue;
    const fields = child.attr(IDENTITY_ATTR_FIELDS);
    if (Array.isArray(fields)) {
      for (const f of fields) {
        if (typeof f === "string") out.add(f);
      }
    }
  }
  return out;
}

function isServerSetForCreate(field: MetaData, generatedPks: Set<string>): boolean {
  if (field.attr(FIELD_ATTR_FORM_EXCLUDE) === true) return true;
  if (hasCredentialMark(field)) return true;
  if (field.attr(FIELD_ATTR_MUTABILITY) === MUTABILITY_READ_ONLY) return true;
  const autoSet = field.attr(FIELD_ATTR_AUTO_SET);
  if (typeof autoSet === "string" && autoSet !== "") return true;
  if (field.children().some((c) => c.type === TYPE_ORIGIN)) return true;
  if (generatedPks.has(field.name)) return true;
  if (isDbAutoDefault(field)) return true;
  return false;
}

function effectiveFields(object: MetaData): MetaData[] {
  return object.children().filter((c) => c.type === TYPE_FIELD);
}

function effectiveGroup(object: MetaData, name: string): MetaData | undefined {
  return object
    .children()
    .find((c) => c.type === TYPE_GROUP && c.subType === GROUP_SUBTYPE_MEMBERS && c.name === name);
}

function dataGridColumns(object: MetaData): string[] | undefined {
  const grids = object
    .children()
    .filter((c) => c.type === TYPE_LAYOUT && c.subType === LAYOUT_SUBTYPE_DATA_GRID);
  // Prefer a grid named "list" when several grids exist; otherwise take the first with @columns.
  const ordered = [
    ...grids.filter((g) => g.name === GROUP_NAME_LIST),
    ...grids.filter((g) => g.name !== GROUP_NAME_LIST),
  ];
  for (const grid of ordered) {
    const cols = grid.attr(LAYOUT_DATA_GRID_ATTR_COLUMNS);
    if (Array.isArray(cols) && cols.length > 0) {
      return cols.filter((c): c is string => typeof c === "string");
    }
  }
  return undefined;
}

/**
 * Return the ordered field names of group `name` on `object`.
 *
 * When `object` declares (or inherits) a `group.members` named `name`, returns its effective
 * `member.field` names in display order. Otherwise applies the standard defaults (ADR-0075):
 *   - `create`: effective fields that are not `@formExclude` and not server-set
 *   - `update`: `groupMembers(object, "create")`
 *   - `view`: every effective field of `object`, in order
 *   - `list`: `layout.dataGrid @columns` when written, else every effective field
 *   - any other name (including `choice`): empty list `[]`
 */
export function groupMembers(object: MetaData, name: string): readonly string[] {
  const group = effectiveGroup(object, name);
  if (group !== undefined) {
    return group
      .children()
      .filter((c) => c.type === TYPE_MEMBER && c.subType === MEMBER_SUBTYPE_FIELD)
      .map((m) => m.name);
  }
  if (name === GROUP_NAME_UPDATE) {
    return groupMembers(object, GROUP_NAME_CREATE);
  }
  if (name === GROUP_NAME_CREATE) {
    const generatedPks = generatedPrimaryKeyFields(object);
    return effectiveFields(object)
      .filter((f) => !isServerSetForCreate(f, generatedPks))
      .map((f) => f.name);
  }
  if (name === GROUP_NAME_VIEW) {
    return effectiveFields(object).map((f) => f.name);
  }
  if (name === GROUP_NAME_LIST) {
    const cols = dataGridColumns(object);
    if (cols !== undefined) return cols;
    return effectiveFields(object).map((f) => f.name);
  }
  return [];
}

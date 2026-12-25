// groupViews(object, name) — the single helper every generator and hand code calls to read
// an object's effective view entries for a named group, with the section 3.3 defaults (ADR-0075).
//
// ADR-0039: resolving throughout — reads effective groups, effective `@views`, effective fields,
// effective views on fields, effective identities and effective `layout.dataGrid @columns`.

import type { MetaData } from "../../shared/meta-data.js";
import type { MetaField } from "../../core/field/meta-field.js";
import type { MetaView } from "../view/meta-view.js";
import {
  TYPE_FIELD,
  TYPE_GROUP,
  TYPE_IDENTITY,
  TYPE_LAYOUT,
  TYPE_ORIGIN,
  TYPE_VALIDATOR,
  TYPE_VIEW,
} from "../../shared/base-types.js";
import {
  FIELD_ATTR_AUTO_SET,
  FIELD_ATTR_FORM_EXCLUDE,
  FIELD_ATTR_MUTABILITY,
  FIELD_ATTR_REQUIRED,
  FIELD_SUBTYPE_STRING,
  MUTABILITY_READ_ONLY,
  MUTABILITY_WRITE_ONCE,
} from "../../core/field/field-constants.js";
import { VALIDATOR_SUBTYPE_REQUIRED } from "../../core/validator/validator-constants.js";
import { hasCredentialMark } from "../../core/field/credential.js";
import {
  databaseDefaultExpression,
  isCurrentTimestampExpression,
} from "../../persistence/db/default-expression.js";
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
  GROUP_ATTR_VIEWS,
  GROUP_NAME_CHOICE,
  GROUP_NAME_CREATE,
  GROUP_NAME_LIST,
  GROUP_NAME_UPDATE,
  GROUP_NAME_VIEW,
  GROUP_SUBTYPE_VIEWS,
} from "./screens-constants.js";

/** One resolved entry of a view group (`groupViews(object, name)`). */
export interface GroupViewEntry {
  /** The entry's text (`"id"`, `"id.link"`, `"orderNumber"`). */
  readonly text: string;
  /** The resolved effective `field.*` node, or `undefined` when the object has no field node for it (e.g. derived report fields). */
  readonly field: MetaField | undefined;
  /** The resolved effective `view.*` node (explicitly named or the field's first declared view), or `undefined` meaning derived from the field's type. */
  readonly view: MetaView | undefined;
}

function isDbAutoDefault(field: MetaData): boolean {
  return isCurrentTimestampExpression(databaseDefaultExpression(field));
}

function primaryKeyFieldNames(object: MetaData): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const child of object.children()) {
    if (child.type !== TYPE_IDENTITY || child.subType !== IDENTITY_SUBTYPE_PRIMARY) continue;
    const fields = child.attr(IDENTITY_ATTR_FIELDS);
    if (Array.isArray(fields)) {
      for (const f of fields) {
        if (typeof f === "string" && !seen.has(f)) {
          seen.add(f);
          out.push(f);
        }
      }
    }
  }
  return out;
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

function isSettable(
  field: MetaData,
  generatedPks: Set<string>,
  mode: "create" | "update",
): boolean {
  if (field.attr(FIELD_ATTR_FORM_EXCLUDE) === true) return false;
  if (hasCredentialMark(field)) return false;
  const mut = field.attr(FIELD_ATTR_MUTABILITY);
  if (mut === MUTABILITY_READ_ONLY) return false;
  if (mode === "update" && mut === MUTABILITY_WRITE_ONCE) return false;
  const autoSet = field.attr(FIELD_ATTR_AUTO_SET);
  if (typeof autoSet === "string" && autoSet !== "") return false;
  if (field.children().some((c) => c.type === TYPE_ORIGIN)) return false;
  if (generatedPks.has(field.name)) return false;
  if (isDbAutoDefault(field)) return false;
  return true;
}

function isFieldRequired(field: MetaData): boolean {
  if (field.attr(FIELD_ATTR_REQUIRED) === true) return true;
  return field
    .children()
    .some((c) => c.type === TYPE_VALIDATOR && c.subType === VALIDATOR_SUBTYPE_REQUIRED);
}

function isTextFieldForChoice(field: MetaData): boolean {
  return (
    field.subType === FIELD_SUBTYPE_STRING &&
    !field.isArray &&
    !hasCredentialMark(field)
  );
}

function effectiveFields(object: MetaData): MetaField[] {
  return object.children().filter((c): c is MetaField => c.type === TYPE_FIELD);
}

function defaultViewForField(field: MetaData): MetaView | undefined {
  return field.children().find((c): c is MetaView => c.type === TYPE_VIEW);
}

function fieldDefaultEntry(field: MetaField): GroupViewEntry {
  return {
    text: field.name,
    field,
    view: defaultViewForField(field),
  };
}

function resolveEntry(fieldMap: Map<string, MetaField>, text: string): GroupViewEntry {
  const dotIdx = text.indexOf(".");
  if (dotIdx === -1) {
    const field = fieldMap.get(text);
    return {
      text,
      field,
      view: field !== undefined ? defaultViewForField(field) : undefined,
    };
  }
  const fieldName = text.slice(0, dotIdx);
  const viewName = text.slice(dotIdx + 1);
  if (fieldName.length === 0 || viewName.length === 0 || viewName.includes(".")) {
    return { text, field: undefined, view: undefined };
  }
  const field = fieldMap.get(fieldName);
  if (field === undefined) {
    return { text, field: undefined, view: undefined };
  }
  const view = field
    .children()
    .find((c): c is MetaView => c.type === TYPE_VIEW && c.name === viewName);
  return { text, field, view };
}

function effectiveGroup(object: MetaData, name: string): MetaData | undefined {
  return object
    .children()
    .find((c) => c.type === TYPE_GROUP && c.subType === GROUP_SUBTYPE_VIEWS && c.name === name);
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
 * Return the ordered view entries of group `name` on `object`.
 *
 * When `object` declares (or inherits) a `group.views` named `name`, resolves each entry of
 * its effective `@views` list to `{ text, field, view }` (where a bare `field` takes the
 * first effective `view.*` declared on that field, else `undefined` meaning derived from
 * the field's type). Otherwise applies the section 3.3 defaults (ADR-0075):
 *   - `list`: `layout.dataGrid @columns` when written, else every effective field
 *   - `view`: every effective field of `object`, in order
 *   - `create`: effective fields settable on create
 *   - `update`: effective fields settable on update (excludes `@mutability: "writeOnce"`)
 *   - `choice`: first required non-credential `field.string`, else first non-credential
 *     `field.string`, else the primary key field(s)
 *   - any other name: empty list `[]`
 */
export function groupViews(object: MetaData, name: string): readonly GroupViewEntry[] {
  const fields = effectiveFields(object);
  const fieldMap = new Map<string, MetaField>(fields.map((f) => [f.name, f]));

  const group = effectiveGroup(object, name);
  if (group !== undefined) {
    const raw = group.attr(GROUP_ATTR_VIEWS);
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((v): v is string => typeof v === "string")
      .map((entry) => resolveEntry(fieldMap, entry));
  }

  if (name === GROUP_NAME_LIST) {
    const cols = dataGridColumns(object);
    if (cols !== undefined) {
      return cols.map((col) => resolveEntry(fieldMap, col));
    }
    return fields.map(fieldDefaultEntry);
  }
  if (name === GROUP_NAME_VIEW) {
    return fields.map(fieldDefaultEntry);
  }
  if (name === GROUP_NAME_CREATE) {
    const generatedPks = generatedPrimaryKeyFields(object);
    return fields.filter((f) => isSettable(f, generatedPks, "create")).map(fieldDefaultEntry);
  }
  if (name === GROUP_NAME_UPDATE) {
    const generatedPks = generatedPrimaryKeyFields(object);
    return fields.filter((f) => isSettable(f, generatedPks, "update")).map(fieldDefaultEntry);
  }
  if (name === GROUP_NAME_CHOICE) {
    const reqText = fields.find((f) => isTextFieldForChoice(f) && isFieldRequired(f));
    if (reqText !== undefined) return [fieldDefaultEntry(reqText)];
    const firstText = fields.find((f) => isTextFieldForChoice(f));
    if (firstText !== undefined) return [fieldDefaultEntry(firstText)];
    const pkEntries: GroupViewEntry[] = [];
    for (const pkName of primaryKeyFieldNames(object)) {
      const f = fieldMap.get(pkName);
      if (f !== undefined) pkEntries.push(fieldDefaultEntry(f));
    }
    return pkEntries;
  }
  return [];
}

// groupViews(object, name) — the single helper every generator and hand code calls to read
// an object's effective view entries for a named group, with the section 3.3 defaults (ADR-0075).
//
// Sections (nested groups of the same object) are opened in place, returning a flat list
// where each entry states its kind (`field`, `relationship`, `relationshipGroup`, `action`,
// or `unresolved`) and what it resolved to.
//
// ADR-0039: resolving throughout — reads effective groups, effective `@views`, effective fields,
// effective views on fields, effective relationships, effective actions, effective identities
// and effective `layout.dataGrid @columns`.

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
import {
  OBJECT_SUBTYPE_PROJECTION,
  OBJECT_SUBTYPE_REPORT,
} from "../../core/object/object-constants.js";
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
import { reportShape } from "../../core/reporting/report-shape.js";
import { isMetaObject, isMetaRoot } from "../../shared/node-guards.js";
import {
  GROUP_ATTR_VIEWS,
  GROUP_NAME_CHOICE,
  GROUP_NAME_CREATE,
  GROUP_NAME_LIST,
  GROUP_NAME_UPDATE,
  GROUP_NAME_VIEW,
  GROUP_SUBTYPE_VIEWS,
} from "./screens-constants.js";
import {
  buildObjectGroupEntryScope,
  resolveRelationSectionActionTarget,
  type ObjectGroupEntryScope,
} from "./group-entry-resolver.js";

/** What kind of element a flattened entry of `groupViews(object, name)` resolved to. */
export type GroupViewEntryKind =
  | "field"
  | "relationship"
  | "relationshipGroup"
  | "action"
  | "unresolved";

/** Which kind of action a `kind: "action"` entry resolved to. */
export type GroupViewActionKind = "builtin" | "transition" | "command";

/** One resolved entry of a view group (`groupViews(object, name)`). */
export interface GroupViewEntry {
  /** The entry's text (`"id"`, `"id.link"`, `"customer"`, `"customer.contact"`, `"ship"`, `"create"`). */
  readonly text: string;
  /** What kind of target this entry resolved to. */
  readonly kind: GroupViewEntryKind;
  /** The resolved effective `field.*` node when `kind === "field"`, else `undefined` (also `undefined` for derived report fields). */
  readonly field: MetaField | undefined;
  /** The resolved effective `view.*` node when `kind === "field"` (explicitly named or the field's first declared view), else `undefined`. */
  readonly view: MetaView | undefined;
  /** The resolved effective `relationship.*` node when `kind === "relationship"` or `"relationshipGroup"`, else `undefined`. */
  readonly relationship: MetaData | undefined;
  /** The resolved effective `group.views` node on the relationship's target when `kind === "relationshipGroup"`, else `undefined`. */
  readonly targetGroup: MetaData | undefined;
  /** The resolved `transition.action` or `operation.command` node when `kind === "action"`, or `undefined` for built-in CRUD actions (`create`, `update`, `delete`). */
  readonly action: MetaData | undefined;
  /** Which kind of action (`"builtin"`, `"transition"`, `"command"`) when `kind === "action"`, else `undefined`. */
  readonly actionKind: GroupViewActionKind | undefined;
  /** The section `group.views` node this entry was opened from when nested inside a section, else `undefined`. */
  readonly section: MetaData | undefined;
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

function makeFieldEntry(
  text: string,
  field: MetaField | undefined,
  view: MetaView | undefined,
  section: MetaData | undefined,
): GroupViewEntry {
  return {
    text,
    kind: "field",
    field,
    view,
    relationship: undefined,
    targetGroup: undefined,
    action: undefined,
    actionKind: undefined,
    section,
  };
}

function fieldDefaultEntry(field: MetaField): GroupViewEntry {
  return makeFieldEntry(field.name, field, defaultViewForField(field), undefined);
}

function reportFieldNames(object: MetaData): Set<string> | undefined {
  if (object.subType !== OBJECT_SUBTYPE_REPORT || !isMetaObject(object)) return undefined;
  const root = object.root();
  if (!isMetaRoot(root)) return undefined;
  try {
    const shape = reportShape(object, root);
    return new Set(shape.fields.map((f) => f.name));
  } catch {
    return undefined;
  }
}

function resolveFieldEntry(
  fieldMap: Map<string, MetaField>,
  reportFields: Set<string> | undefined,
  text: string,
  section: MetaData | undefined,
): GroupViewEntry | undefined {
  const dotIdx = text.indexOf(".");
  if (dotIdx === -1) {
    const field = fieldMap.get(text);
    if (field !== undefined) {
      return makeFieldEntry(text, field, defaultViewForField(field), section);
    }
    if (reportFields !== undefined && reportFields.has(text)) {
      return makeFieldEntry(text, undefined, undefined, section);
    }
    return undefined;
  }
  const fieldName = text.slice(0, dotIdx);
  const viewName = text.slice(dotIdx + 1);
  if (fieldName.length === 0 || viewName.length === 0 || viewName.includes(".")) {
    return undefined;
  }
  const field = fieldMap.get(fieldName);
  if (field === undefined) return undefined;
  const view = field
    .children()
    .find((c): c is MetaView => c.type === TYPE_VIEW && c.name === viewName);
  if (view === undefined) return undefined;
  return makeFieldEntry(text, field, view, section);
}

function makeUnresolvedEntry(text: string, section: MetaData | undefined): GroupViewEntry {
  return {
    text,
    kind: "unresolved",
    field: undefined,
    view: undefined,
    relationship: undefined,
    targetGroup: undefined,
    action: undefined,
    actionKind: undefined,
    section,
  };
}

function readGroupViewTexts(group: MetaData): string[] {
  const raw = group.attr(GROUP_ATTR_VIEWS);
  if (!Array.isArray(raw)) return [];
  return raw.filter((v): v is string => typeof v === "string");
}

function expandGroupEntries(
  group: MetaData,
  fieldMap: Map<string, MetaField>,
  reportFields: Set<string> | undefined,
  scope: ObjectGroupEntryScope,
  section: MetaData | undefined,
  visiting: Set<MetaData>,
  out: GroupViewEntry[],
): void {
  for (const text of readGroupViewTexts(group)) {
    const fieldEntry = resolveFieldEntry(fieldMap, reportFields, text, section);
    if (fieldEntry !== undefined) {
      out.push(fieldEntry);
      continue;
    }
    const extended = resolveRelationSectionActionTarget(scope, text);
    if (extended !== undefined) {
      if (extended.kind === "section") {
        if (!visiting.has(extended.group)) {
          visiting.add(extended.group);
          expandGroupEntries(
            extended.group,
            fieldMap,
            reportFields,
            scope,
            extended.group,
            visiting,
            out,
          );
          visiting.delete(extended.group);
        }
        continue;
      }
      if (extended.kind === "relationship") {
        out.push({
          text,
          kind: "relationship",
          field: undefined,
          view: undefined,
          relationship: extended.relationship,
          targetGroup: undefined,
          action: undefined,
          actionKind: undefined,
          section,
        });
        continue;
      }
      if (extended.kind === "relationshipGroup") {
        out.push({
          text,
          kind: "relationshipGroup",
          field: undefined,
          view: undefined,
          relationship: extended.relationship,
          targetGroup: extended.targetGroup,
          action: undefined,
          actionKind: undefined,
          section,
        });
        continue;
      }
      out.push({
        text,
        kind: "action",
        field: undefined,
        view: undefined,
        relationship: undefined,
        targetGroup: undefined,
        action: extended.action,
        actionKind: extended.actionKind,
        section,
      });
      continue;
    }
    out.push(makeUnresolvedEntry(text, section));
  }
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
 * Return the flat ordered view entries of group `name` on `object`, opening nested sections
 * in place and stating each entry's kind and resolved target.
 *
 * When `object` declares (or inherits) a `group.views` named `name`, expands its effective
 * `@views` list. Otherwise applies the section 3.3 defaults (ADR-0075):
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
  const reportFields = reportFieldNames(object);

  const group = effectiveGroup(object, name);
  if (group !== undefined) {
    const scope = buildObjectGroupEntryScope(object);
    const out: GroupViewEntry[] = [];
    const visiting = new Set<MetaData>([group]);
    expandGroupEntries(group, fieldMap, reportFields, scope, undefined, visiting, out);
    return out;
  }

  if (name === GROUP_NAME_LIST) {
    const cols = dataGridColumns(object);
    if (cols !== undefined) {
      return cols.map(
        (col) => resolveFieldEntry(fieldMap, reportFields, col, undefined) ?? makeUnresolvedEntry(col, undefined),
      );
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

/**
 * Return the distinct settable fields of `object`'s `create` or `update` group, counting
 * fields inside nested sections and excluding non-field and non-settable entries (ADR-0075 §3.3).
 */
export function groupSettableFields(
  object: MetaData,
  mode: "create" | "update",
): readonly MetaField[] {
  if (object.subType === OBJECT_SUBTYPE_PROJECTION || object.subType === OBJECT_SUBTYPE_REPORT) {
    return [];
  }
  const generatedPks = generatedPrimaryKeyFields(object);
  const seen = new Set<string>();
  const out: MetaField[] = [];
  for (const entry of groupViews(object, mode)) {
    if (entry.kind !== "field" || entry.field === undefined) continue;
    if (seen.has(entry.field.name)) continue;
    if (!isSettable(entry.field, generatedPks, mode)) continue;
    seen.add(entry.field.name);
    out.push(entry.field);
  }
  return out;
}

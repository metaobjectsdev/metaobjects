/**
 * One check on a write body that ObjectManager's `runValidators` does not make: a value
 * object may carry only the members its definition declares. Without it an undeclared
 * member fails nowhere at all — it is written into the JSON column — so this walks the
 * body against the loaded metadata, like everything else here.
 *
 * The enum-membership and real-calendar-date checks this file used to carry are now made
 * by `runValidators`, at the top level and inside every value object it recurses into —
 * the generated Zod schemas make them there too. Keeping them here as well would report
 * one mistake twice.
 */
import {
  FIELD_ATTR_OBJECT_REF,
  FIELD_SUBTYPE_OBJECT,
  isMetaObject,
  OBJECT_SUBTYPE_VALUE,
  refTarget,
  type MetaField,
  type MetaObject,
} from "@metaobjectsdev/metadata";
import { isRecord } from "./list-query";

/** One problem with a write, in the shape the `validation` 400 lists them. */
export interface WriteIssue {
  readonly path: readonly string[];
  readonly code: string;
  readonly message: string;
}

const CODE_UNKNOWN_MEMBER = "unknown_member";

/** The value object a `field.object` holds, when its `@objectRef` names one. */
export function valueObjectOf(field: MetaField): MetaObject | undefined {
  if (field.subType !== FIELD_SUBTYPE_OBJECT) return undefined;
  const target = refTarget(field, FIELD_ATTR_OBJECT_REF);
  return target !== undefined && isMetaObject(target) && target.subType === OBJECT_SUBTYPE_VALUE ? target : undefined;
}

/** Format a member path (`["routes", "0", "stops", "1"]`) as a readable place (`routes[0].stops[1]`). */
function formatLocation(segments: readonly string[]): string {
  let out = "";
  for (const segment of segments) {
    if (/^\d+$/.test(segment)) {
      out += `[${segment}]`;
    } else {
      out += out.length === 0 ? segment : `.${segment}`;
    }
  }
  return out;
}

/** The issues with the values in `body`, a row of `object` (an entity or a value object). */
export function declaredValueIssues(
  object: MetaObject,
  body: Readonly<Record<string, unknown>>,
  under: readonly string[] = [],
): WriteIssue[] {
  const issues: WriteIssue[] = [];
  for (const [name, value] of Object.entries(body)) {
    if (value === undefined) continue;
    const path = [...under, name];
    const field = object.findField(name);
    if (field === undefined) {
      // The top level was already checked against the entity; this is a value object's member.
      const location = formatLocation(under);
      const place = location.length > 0 ? ` at ${location}` : "";
      issues.push({ path, code: CODE_UNKNOWN_MEMBER, message: `${object.name}${place} has no member '${name}'.` });
      continue;
    }
    if (value === null) continue;
    // runValidators covers the members a value object declares (required, type, enum,
    // date); only an undeclared member is this file's to find, at every depth — inside
    // single value objects and inside lists of value objects alike.
    const valueObject = valueObjectOf(field);
    if (valueObject === undefined) continue;
    // ADR-0039: resolving — `isArray` may be inherited via extends.
    if (field.resolvedIsArray()) {
      if (!Array.isArray(value)) continue;
      for (const [index, item] of value.entries()) {
        if (isRecord(item)) {
          issues.push(...declaredValueIssues(valueObject, item, [...path, String(index)]));
        }
      }
    } else if (isRecord(value)) {
      issues.push(...declaredValueIssues(valueObject, value, path));
    }
  }
  return issues;
}

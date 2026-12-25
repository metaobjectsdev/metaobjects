// Load-time validation for `group.members` and `member.field` (ADR-0075).
//
// Runs once after `extends` is resolved, on effective members, across every port with the
// same four error codes, same source locations, and same messages:
//   1. ERR_GROUP_EXTENDS_NOT_GROUP    — a group's `extends` resolves to a non-group node
//   2. ERR_GROUP_EXTENDS_CYCLE        — a group's `extends` chain forms a cycle
//   3. ERR_GROUP_MEMBER_UNRESOLVED    — an effective `member.field` names no effective field
//                                       of the object that owns the group
//   4. ERR_GROUP_MEMBER_FORM_EXCLUDED — an effective `member.field` of `create` or `update`
//                                       names a field whose effective `@formExclude` is true

import type { MetaData } from "../../shared/meta-data.js";
import type { MetaRoot } from "../../shared/meta-root.js";
import { ParseError } from "../../errors.js";
import {
  TYPE_FIELD,
  TYPE_GROUP,
  TYPE_MEMBER,
  TYPE_OBJECT,
} from "../../shared/base-types.js";
import { FIELD_ATTR_FORM_EXCLUDE } from "../../core/field/field-constants.js";
import { OBJECT_SUBTYPE_REPORT } from "../../core/object/object-constants.js";
import { reportShape } from "../../core/reporting/report-shape.js";
import { isMetaObject, isMetaRoot } from "../../shared/node-guards.js";
import {
  GROUP_NAME_CREATE,
  GROUP_NAME_UPDATE,
  GROUP_SUBTYPE_MEMBERS,
  MEMBER_SUBTYPE_FIELD,
} from "./screens-constants.js";

function isMembersGroup(node: MetaData): boolean {
  return node.type === TYPE_GROUP && node.subType === GROUP_SUBTYPE_MEMBERS;
}

function isFieldMember(node: MetaData): boolean {
  return node.type === TYPE_MEMBER && node.subType === MEMBER_SUBTYPE_FIELD;
}

function ownerName(node: MetaData): string {
  return node.parent?.name ?? "";
}

/**
 * Effective field names of `obj`. For `object.report` (whose fields are derived from
 * `@dimensions` and `@measures`, never declared as `field.*`), returns the derived report
 * field names when the report's shape resolves; returns `undefined` if the report itself is
 * malformed (so `validateReporting` reports the real defect without cascading noise here).
 */
function effectiveFieldMap(
  obj: MetaData,
  root: MetaRoot | undefined,
): Map<string, MetaData | null> | undefined {
  if (obj.subType === OBJECT_SUBTYPE_REPORT) {
    if (root === undefined || !isMetaObject(obj)) return undefined;
    try {
      const shape = reportShape(obj, root);
      return new Map(shape.fields.map((f) => [f.name, null]));
    } catch {
      return undefined;
    }
  }
  const map = new Map<string, MetaData | null>();
  // ADR-0039: resolving — inherited fields belong to the object.
  for (const child of obj.children()) {
    if (child.type === TYPE_FIELD) {
      map.set(child.name, child);
    }
  }
  return map;
}

/**
 * Walk `group`'s `superData` chain to detect:
 *  - a direct or indirect non-group target (Check 2 is reported directly on the group that
 *    declared the bad `extends`, so we still skip member checks for descendants of a bad chain);
 *  - a cycle anywhere in the chain (Check 3).
 */
function findSuperCycle(group: MetaData): { cycle: MetaData[]; badTarget: boolean } {
  const path: MetaData[] = [group];
  const indexByNode = new Map<MetaData, number>([[group, 0]]);
  let cur: MetaData | undefined = group.superData;
  while (cur !== undefined) {
    if (cur.type !== TYPE_GROUP) {
      return { cycle: [], badTarget: true };
    }
    const existing = indexByNode.get(cur);
    if (existing !== undefined) {
      return { cycle: [...path.slice(existing), cur], badTarget: false };
    }
    indexByNode.set(cur, path.length);
    path.push(cur);
    cur = cur.superData;
  }
  return { cycle: [], badTarget: false };
}

export function validateGroups(root: MetaData): ParseError[] {
  const errors: ParseError[] = [];
  const metaRoot = isMetaRoot(root) ? root : undefined;
  const reportedCycleGroups = new Set<MetaData>();
  const brokenGroups = new Set<MetaData>();

  // Collect all top-level objects in declaration order.
  // ADR-0039 sanctioned own: root has no super chain, so ownChildren() are its top-level nodes.
  const objects = root.ownChildren().filter((c) => c.type === TYPE_OBJECT);

  // Pass 1: Checks 2 & 3 on declared (`ownChildren`) groups before reading effective members.
  for (const obj of objects) {
    // ADR-0039 sanctioned own: check each declared `extends` once at its declaration site.
    for (const child of obj.ownChildren()) {
      if (!isMembersGroup(child)) continue;
      const sup = child.superData;
      if (sup !== undefined && sup.type !== TYPE_GROUP) {
        brokenGroups.add(child);
        errors.push(
          new ParseError(
            `group "${child.name}" on "${obj.name}" extends ${sup.type}.${sup.subType} "${sup.name}", ` +
              "which is not a group — a group may only extend another group.",
            { code: "ERR_GROUP_EXTENDS_NOT_GROUP", source: child.source },
          ),
        );
        continue;
      }
      const { cycle, badTarget } = findSuperCycle(child);
      if (badTarget) {
        brokenGroups.add(child);
        continue;
      }
      if (cycle.length > 0) {
        brokenGroups.add(child);
        const start = cycle[0]!;
        if (!reportedCycleGroups.has(start)) {
          for (const node of cycle) reportedCycleGroups.add(node);
          const chain = cycle.map((n) => `${ownerName(n)}.${n.name}`).join(" -> ");
          errors.push(
            new ParseError(
              `group "${start.name}" on "${ownerName(start)}" has an extends cycle: ${chain}`,
              { code: "ERR_GROUP_EXTENDS_CYCLE", source: start.source },
            ),
          );
        }
      }
    }
  }

  // Pass 2: Checks 1 & 4 on effective members of valid groups.
  for (const obj of objects) {
    const fieldMap = effectiveFieldMap(obj, metaRoot);
    if (fieldMap === undefined) continue;

    // Check 1 & Check 4 on own groups (with effective members via ADR-0039).
    // ADR-0039 sanctioned own for the group loop: Check 1 on an inherited group is guaranteed
    // by the base object (an object extends only adds/replaces fields); Check 4 on an
    // inherited group where the child newly sets @formExclude is handled right below.
    for (const group of obj.ownChildren()) {
      if (!isMembersGroup(group) || brokenGroups.has(group)) continue;
      const checkFormExclude = group.name === GROUP_NAME_CREATE || group.name === GROUP_NAME_UPDATE;
      // ADR-0039: resolving — inspect effective members (own + inherited via group extends).
      for (const member of group.children()) {
        if (!isFieldMember(member)) continue;
        const memberSource = member.parent === group ? member.source : group.source;
        if (!fieldMap.has(member.name)) {
          errors.push(
            new ParseError(
              `group "${group.name}" on "${obj.name}" names member "${member.name}", ` +
                `which is not a field of "${obj.name}"`,
              { code: "ERR_GROUP_MEMBER_UNRESOLVED", source: memberSource },
            ),
          );
          continue;
        }
        if (checkFormExclude) {
          const field = fieldMap.get(member.name);
          // ADR-0039: resolving — @formExclude may be inherited via field extends.
          if (field !== null && field !== undefined && field.attr(FIELD_ATTR_FORM_EXCLUDE) === true) {
            errors.push(
              new ParseError(
                `group "${group.name}" on "${obj.name}" includes field "${member.name}", ` +
                  "which has @formExclude: true — remove the member from the group or drop @formExclude",
                { code: "ERR_GROUP_MEMBER_FORM_EXCLUDED", source: memberSource },
              ),
            );
          }
        }
      }
    }

    // Check 4 edge case: inherited `create`/`update` group on `obj` where `obj` itself
    // introduced `@formExclude: true` on a field that was NOT excluded on the group's owner.
    for (const group of obj.children()) {
      if (!isMembersGroup(group) || group.parent === obj || brokenGroups.has(group)) continue;
      if (group.name !== GROUP_NAME_CREATE && group.name !== GROUP_NAME_UPDATE) continue;
      const baseOwner = group.parent;
      const baseFields = baseOwner !== undefined ? effectiveFieldMap(baseOwner, metaRoot) : undefined;
      for (const member of group.children()) {
        if (!isFieldMember(member)) continue;
        const field = fieldMap.get(member.name);
        if (field === null || field === undefined) continue;
        if (field.attr(FIELD_ATTR_FORM_EXCLUDE) !== true) continue;
        const baseField = baseFields?.get(member.name);
        if (baseField !== null && baseField !== undefined && baseField.attr(FIELD_ATTR_FORM_EXCLUDE) === true) {
          continue; // Already reported on the base object.
        }
        errors.push(
          new ParseError(
            `group "${group.name}" on "${obj.name}" includes field "${member.name}", ` +
              "which has @formExclude: true — remove the member from the group or drop @formExclude",
            { code: "ERR_GROUP_MEMBER_FORM_EXCLUDED", source: field.source },
          ),
        );
      }
    }
  }

  return errors;
}

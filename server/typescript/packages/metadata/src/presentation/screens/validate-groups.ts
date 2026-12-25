// Load-time validation for `group.views` (ADR-0075).
//
// Runs once after `extends` is resolved, on effective nodes read through the resolving
// accessors (ADR-0039), across every port with the same error codes, locations and text:
//   1. ERR_GROUP_EXTENDS_NOT_GROUP — a group's `extends` resolves to a non-group node
//   2. ERR_GROUP_EXTENDS_CYCLE     — a group's `extends` chain forms a cycle
//   3. ERR_GROUP_VIEW_UNRESOLVED   — an entry in effective `@views` names no effective field
//                                    or `field.view` of the owning object
//   4. ERR_GROUP_VIEW_AMBIGUOUS    — an entry in effective `@views` matches more than one
//                                    target on the owning object (written now; unreachable
//                                    with field/field.view alone until later entry kinds arrive)

import type { MetaData } from "../../shared/meta-data.js";
import type { MetaRoot } from "../../shared/meta-root.js";
import { ParseError } from "../../errors.js";
import {
  TYPE_FIELD,
  TYPE_GROUP,
  TYPE_OBJECT,
  TYPE_VIEW,
} from "../../shared/base-types.js";
import { OBJECT_SUBTYPE_REPORT } from "../../core/object/object-constants.js";
import { reportShape } from "../../core/reporting/report-shape.js";
import { isMetaObject, isMetaRoot } from "../../shared/node-guards.js";
import { GROUP_ATTR_VIEWS, GROUP_SUBTYPE_VIEWS } from "./screens-constants.js";
import { resolveGroupPlaceEntry } from "./places.js";

function isViewsGroup(node: MetaData): boolean {
  return node.type === TYPE_GROUP && node.subType === GROUP_SUBTYPE_VIEWS;
}

function ownerName(node: MetaData): string {
  return node.parent?.name ?? "";
}

function effectiveViews(group: MetaData): string[] {
  // ADR-0039: resolving — `@views` is inherited whole or replaced whole via group `extends`.
  const raw = group.attr(GROUP_ATTR_VIEWS);
  if (!Array.isArray(raw)) return [];
  return raw.filter((v): v is string => typeof v === "string");
}

/**
 * Effective field map of `obj`. For `object.report` (whose fields are derived from
 * `@dimensions` and `@measures`, never declared as `field.*`), returns the derived report
 * field names mapped to `null` when the report's shape resolves; returns `undefined` if the
 * report itself is malformed (so `validateReporting` reports the real defect without noise).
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
 * Resolve every candidate target on `obj` that matches `entry`.
 *
 * Build 1 supports `field` and `field.view`. Adding further entry kinds (relationship,
 * relationship.group, nested group, action, place) in follow-up builds appends to this
 * candidate list, which only relaxes `ERR_GROUP_VIEW_UNRESOLVED` and activates
 * `ERR_GROUP_VIEW_AMBIGUOUS`.
 */
function resolveEntryCandidates(
  fieldMap: Map<string, MetaData | null>,
  entry: string,
): string[] {
  const candidates: string[] = [];
  if (entry.length === 0) return candidates;

  const dotIdx = entry.indexOf(".");
  if (dotIdx === -1) {
    if (fieldMap.has(entry)) {
      candidates.push(`field "${entry}"`);
    }
  } else {
    const fieldName = entry.slice(0, dotIdx);
    const viewName = entry.slice(dotIdx + 1);
    if (fieldName.length > 0 && viewName.length > 0 && !viewName.includes(".")) {
      const field = fieldMap.get(fieldName);
      if (field !== null && field !== undefined) {
        // ADR-0039: resolving — views inherited via object or field `extends` belong to the field.
        for (const child of field.children()) {
          if (child.type === TYPE_VIEW && child.name === viewName) {
            candidates.push(`view "${fieldName}.${viewName}"`);
          }
        }
      }
    }
  }
  return candidates;
}

/**
 * Walk `group`'s `superData` chain to detect:
 *  - a direct or indirect non-group target (`badTarget`);
 *  - a cycle anywhere in the chain (`cycle`).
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

  // ADR-0039 sanctioned own: root has no super chain, so ownChildren() are its top-level nodes.
  const objects = root.ownChildren().filter((c) => c.type === TYPE_OBJECT);

  // Pass 1: Checks on declared (`ownChildren`) group `extends` before reading effective `@views`.
  for (const obj of objects) {
    // ADR-0039 sanctioned own: check each declared `extends` once at its declaration site.
    for (const child of obj.ownChildren()) {
      if (!isViewsGroup(child)) continue;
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

  // Pass 2: Entry resolution on effective `group.views` and effective `@views` (ADR-0039).
  for (const obj of objects) {
    const fieldMap = effectiveFieldMap(obj, metaRoot);
    if (fieldMap === undefined) continue;

    // ADR-0039: resolving — check every effective group (own and inherited).
    for (const group of obj.children()) {
      if (!isViewsGroup(group) || brokenGroups.has(group)) continue;
      const entries = effectiveViews(group);
      if (entries.length === 0) continue;

      const isInherited = group.parent !== obj;
      const baseFieldMap =
        isInherited && group.parent !== undefined
          ? effectiveFieldMap(group.parent, metaRoot)
          : undefined;
      const errSource = isInherited ? obj.source : group.source;

      for (const entry of entries) {
        const candidates = resolveEntryCandidates(fieldMap, entry);
        if (candidates.length === 0) {
          if (resolveGroupPlaceEntry(root, obj, entry) !== undefined) {
            continue;
          }
          if (
            isInherited &&
            baseFieldMap !== undefined &&
            resolveEntryCandidates(baseFieldMap, entry).length === 0 &&
            resolveGroupPlaceEntry(root, group.parent!, entry) === undefined
          ) {
            continue; // Already reported on the base object that owns this group.
          }
          errors.push(
            new ParseError(
              `group "${group.name}" on "${obj.name}" names view entry "${entry}", ` +
                `which does not resolve — an entry must name a field of "${obj.name}" ` +
                'or a "<field>.<view>" declared on one of its fields',
              { code: "ERR_GROUP_VIEW_UNRESOLVED", source: errSource },
            ),
          );
        } else if (candidates.length > 1) {
          if (
            isInherited &&
            baseFieldMap !== undefined &&
            resolveEntryCandidates(baseFieldMap, entry).length > 1
          ) {
            continue; // Already reported on the base object that owns this group.
          }
          errors.push(
            new ParseError(
              `group "${group.name}" on "${obj.name}" names view entry "${entry}", ` +
                `which is ambiguous (${candidates.join(", ")})`,
              { code: "ERR_GROUP_VIEW_AMBIGUOUS", source: errSource },
            ),
          );
        }
      }
    }
  }

  return errors;
}

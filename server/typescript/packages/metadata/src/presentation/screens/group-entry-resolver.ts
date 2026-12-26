// Resolution helpers for relationship, relationship.group, nested section group, and
// action entries in `group.views @views` (ADR-0075 build 5).
//
// Kept in its own module/functions so sibling entry kinds (such as `place`) merge cleanly
// alongside `validate-groups.ts` and `group-views.ts`.
//
// ADR-0039: every read is resolving — inherited relationships, inherited groups, inherited
// transitions, and commands targeting an ancestor entity all belong to the object.

import type { MetaData } from "../../shared/meta-data.js";
import {
  TYPE_API,
  TYPE_GROUP,
  TYPE_OBJECT,
  TYPE_OPERATION,
  TYPE_RELATIONSHIP,
} from "../../shared/base-types.js";
import { OBJECT_SUBTYPE_ENTITY } from "../../core/object/object-constants.js";
import { RELATIONSHIP_ATTR_OBJECT_REF } from "../../core/relationship/relationship-constants.js";
import {
  API_SUBTYPE_OPERATIONAL,
  OPERATION_ATTR_TRANSITIONS,
  OPERATION_SUBTYPE_COMMAND,
} from "../../core/api/api-constants.js";
import {
  entityLineage,
  entityTransitions,
  operationTarget,
  resolveObjectOn,
  stringList,
} from "../../core/transition/lifecycle.js";
import { effectivePackageOf } from "../../naming-refs.js";
import {
  BUILT_IN_GROUP_ACTIONS,
  GROUP_NAME_CREATE,
  GROUP_NAME_UPDATE,
  GROUP_SUBTYPE_VIEWS,
} from "./screens-constants.js";

const BUILT_IN_ACTION_SET: ReadonlySet<string> = new Set(BUILT_IN_GROUP_ACTIONS);

/** Reserved screen group names that overlap with built-in CRUD action names on entities. */
const RESERVED_ACTION_GROUP_NAMES: ReadonlySet<string> = new Set([
  GROUP_NAME_CREATE,
  GROUP_NAME_UPDATE,
]);

/** Effective relationships, section groups, and actions available on one object. */
export interface ObjectGroupEntryScope {
  readonly object: MetaData;
  readonly relationships: ReadonlyMap<string, MetaData>;
  readonly sectionGroups: ReadonlyMap<string, MetaData>;
  readonly transitions: ReadonlyMap<string, MetaData>;
  readonly commands: ReadonlyMap<string, readonly MetaData[]>;
  readonly hasBuiltInActions: boolean;
}

export type ResolvedExtendedEntry =
  | { readonly kind: "relationship"; readonly relationship: MetaData }
  | {
      readonly kind: "relationshipGroup";
      readonly relationship: MetaData;
      readonly targetGroup: MetaData;
    }
  | { readonly kind: "section"; readonly group: MetaData }
  | {
      readonly kind: "action";
      readonly action: MetaData | undefined;
      readonly actionKind: "builtin" | "transition" | "command";
    };

function isViewsGroup(node: MetaData): boolean {
  return node.type === TYPE_GROUP && node.subType === GROUP_SUBTYPE_VIEWS;
}

/**
 * Resolve `rel`'s `@objectRef` to its target `object.*`, then find an effective `group.views`
 * named `groupName` on that target (ADR-0039 resolving).
 */
export function resolveRelationshipTargetGroup(
  rel: MetaData,
  groupName: string,
): MetaData | undefined {
  const ref = rel.attr(RELATIONSHIP_ATTR_OBJECT_REF);
  if (typeof ref !== "string" || ref.length === 0) return undefined;
  const target = resolveObjectOn(rel, ref);
  if (target === undefined || target.type !== TYPE_OBJECT) return undefined;
  return target
    .children()
    .find((c) => isViewsGroup(c) && c.name === groupName);
}

/**
 * Build the effective relationship / section-group / action lookup scope for `obj`.
 *
 * Pass `root` when available; when omitted, walks to `obj.root()`.
 */
export function buildObjectGroupEntryScope(
  obj: MetaData,
  root?: MetaData,
): ObjectGroupEntryScope {
  const isEntity = obj.subType === OBJECT_SUBTYPE_ENTITY;
  const relationships = new Map<string, MetaData>();
  const sectionGroups = new Map<string, MetaData>();

  // ADR-0039: resolving — inherited relationships and groups belong to the object.
  for (const child of obj.children()) {
    if (child.type === TYPE_RELATIONSHIP) {
      relationships.set(child.name, child);
    } else if (isViewsGroup(child)) {
      // On an entity, the reserved `create` and `update` groups define forms, while bare
      // `create` / `update` entries in another group's @views name the built-in CRUD actions.
      if (isEntity && RESERVED_ACTION_GROUP_NAMES.has(child.name)) continue;
      sectionGroups.set(child.name, child);
    }
  }

  const transitions = new Map<string, MetaData>();
  const commands = new Map<string, MetaData[]>();

  if (isEntity) {
    const lineage = entityLineage(obj);
    const claimedSameNameTransitions = new Set<string>();
    const treeRoot = root ?? obj.root();

    // Collect `operation.command` nodes across every `api.operational` whose target is in
    // `obj`'s entity lineage (ADR-0066 + report §5.2: extended objects inherit base commands).
    // Two APIs in the same package declaring the same operation represent one logical command
    // (rules-validation O6), so deduplicate by (api package, command name).
    const seenPkgCmd = new Set<string>();
    for (const top of treeRoot.ownChildren()) {
      if (top.type !== TYPE_API || top.subType !== API_SUBTYPE_OPERATIONAL) continue;
      const apiPkg = effectivePackageOf(top);
      for (const op of top.children()) {
        if (op.type !== TYPE_OPERATION || op.subType !== OPERATION_SUBTYPE_COMMAND) continue;
        const target = operationTarget(op);
        if (target === undefined || !lineage.includes(target)) continue;
        const dedupeKey = `${apiPkg}\u0000${op.name}`;
        if (seenPkgCmd.has(dedupeKey)) continue;
        seenPkgCmd.add(dedupeKey);
        const list = commands.get(op.name) ?? [];
        list.push(op);
        commands.set(op.name, list);
        for (const tName of stringList(op, OPERATION_ATTR_TRANSITIONS)) {
          if (tName === op.name) {
            claimedSameNameTransitions.add(tName);
          }
        }
      }
    }

    for (const t of entityTransitions(obj)) {
      // When a command of the same name explicitly claims this transition via @transitions,
      // ADR-0066 gives it no separate derived command: the one action is the command.
      if (claimedSameNameTransitions.has(t.name)) continue;
      transitions.set(t.name, t);
    }
  }

  return {
    object: obj,
    relationships,
    sectionGroups,
    transitions,
    commands,
    hasBuiltInActions: isEntity,
  };
}

/**
 * Resolve candidate labels for relationship, `relationship.group`, nested section group, and
 * action entries on `scope`. Used by `validateGroups` alongside field / `field.view` candidates.
 */
export function resolveRelationSectionActionCandidates(
  scope: ObjectGroupEntryScope,
  entry: string,
): string[] {
  const candidates: string[] = [];
  if (entry.length === 0) return candidates;

  const dotIdx = entry.indexOf(".");
  if (dotIdx === -1) {
    if (scope.relationships.has(entry)) {
      candidates.push(`relationship "${entry}"`);
    }
    if (scope.sectionGroups.has(entry)) {
      candidates.push(`group "${entry}"`);
    }
    if (scope.hasBuiltInActions && BUILT_IN_ACTION_SET.has(entry)) {
      candidates.push(`action "${entry}"`);
    }
    if (scope.transitions.has(entry)) {
      candidates.push(`transition "${entry}"`);
    }
    const cmds = scope.commands.get(entry);
    if (cmds !== undefined) {
      for (let i = 0; i < cmds.length; i++) {
        candidates.push(`command "${entry}"`);
      }
    }
  } else {
    const relName = entry.slice(0, dotIdx);
    const groupName = entry.slice(dotIdx + 1);
    if (relName.length > 0 && groupName.length > 0 && !groupName.includes(".")) {
      const rel = scope.relationships.get(relName);
      if (rel !== undefined) {
        const targetGroup = resolveRelationshipTargetGroup(rel, groupName);
        if (targetGroup !== undefined) {
          candidates.push(`relationship group "${relName}.${groupName}"`);
        }
      }
    }
  }
  return candidates;
}

/**
 * Resolve `entry` to a concrete relationship, `relationship.group`, nested section group, or
 * action target on `scope`, or `undefined` when it matches none of these kinds.
 */
export function resolveRelationSectionActionTarget(
  scope: ObjectGroupEntryScope,
  entry: string,
): ResolvedExtendedEntry | undefined {
  if (entry.length === 0) return undefined;

  const dotIdx = entry.indexOf(".");
  if (dotIdx === -1) {
    const rel = scope.relationships.get(entry);
    if (rel !== undefined) {
      return { kind: "relationship", relationship: rel };
    }
    const section = scope.sectionGroups.get(entry);
    if (section !== undefined) {
      return { kind: "section", group: section };
    }
    if (scope.hasBuiltInActions && BUILT_IN_ACTION_SET.has(entry)) {
      return { kind: "action", action: undefined, actionKind: "builtin" };
    }
    const transition = scope.transitions.get(entry);
    if (transition !== undefined) {
      return { kind: "action", action: transition, actionKind: "transition" };
    }
    const cmds = scope.commands.get(entry);
    if (cmds !== undefined && cmds.length > 0) {
      return { kind: "action", action: cmds[0]!, actionKind: "command" };
    }
    return undefined;
  }

  const relName = entry.slice(0, dotIdx);
  const groupName = entry.slice(dotIdx + 1);
  if (relName.length === 0 || groupName.length === 0 || groupName.includes(".")) {
    return undefined;
  }
  const rel = scope.relationships.get(relName);
  if (rel === undefined) return undefined;
  const targetGroup = resolveRelationshipTargetGroup(rel, groupName);
  if (targetGroup === undefined) return undefined;
  return { kind: "relationshipGroup", relationship: rel, targetGroup };
}

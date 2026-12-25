// Authoring lint for `group.members` (ADR-0075, TypeScript `meta verify` advice — never fails).
//
// Registered by `metaobjects-screens` as a ModelRule so `meta verify` runs it over every loaded
// model:
//   - WARN_GROUP_REPLACES_BASE: a group has the name of a group its object inherits and does
//     not extend it.
//   - WARN_GROUP_EMPTY: a group has no effective member and nothing extends it.

import type { MetaData } from "../../shared/meta-data.js";
import type { MetaRoot } from "../../shared/meta-root.js";
import type { ModelRule, ModelRuleFinding } from "../../model-rules.js";
import { TYPE_GROUP, TYPE_MEMBER, TYPE_OBJECT } from "../../shared/base-types.js";
import { isOwnTopLevel } from "../../core/systems/systems-rules.js";
import { GROUP_SUBTYPE_MEMBERS, MEMBER_SUBTYPE_FIELD } from "./screens-constants.js";

/** A group has the name of a group its object inherits and does not extend it. */
export const WARN_GROUP_REPLACES_BASE = "WARN_GROUP_REPLACES_BASE";

/** A group has no effective member and nothing extends it. */
export const WARN_GROUP_EMPTY = "WARN_GROUP_EMPTY";

/** The rule id registered under `metaobjects-screens`. */
export const GROUPS_RULE_ID = "groups";

function isMembersGroup(node: MetaData): boolean {
  return node.type === TYPE_GROUP && node.subType === GROUP_SUBTYPE_MEMBERS;
}

function isFieldMember(node: MetaData): boolean {
  return node.type === TYPE_MEMBER && node.subType === MEMBER_SUBTYPE_FIELD;
}

function extendsGroup(group: MetaData, target: MetaData): boolean {
  const seen = new Set<MetaData>();
  for (let cur = group.superData; cur !== undefined && !seen.has(cur); cur = cur.superData) {
    seen.add(cur);
    if (cur === target) return true;
  }
  return false;
}

export function* groupsFindings(root: MetaRoot): Iterable<ModelRuleFinding> {
  // ADR-0039 sanctioned own: root has no super chain, so ownChildren() are its top-level nodes.
  const objects = root.ownChildren().filter((c) => c.type === TYPE_OBJECT);

  // Collect every group referenced along any group's `extends` chain across the whole model.
  const extended = new Set<MetaData>();
  for (const obj of objects) {
    for (const child of obj.ownChildren()) {
      if (!isMembersGroup(child)) continue;
      const seen = new Set<MetaData>([child]);
      for (let cur = child.superData; cur !== undefined && !seen.has(cur); cur = cur.superData) {
        seen.add(cur);
        extended.add(cur);
      }
    }
  }

  for (const obj of objects) {
    if (!isOwnTopLevel(root, obj)) continue;

    // Effective groups on the parent object (ADR-0039: resolving on superData).
    const inheritedGroups = new Map<string, MetaData>();
    if (obj.superData !== undefined) {
      for (const g of obj.superData.children()) {
        if (isMembersGroup(g)) inheritedGroups.set(g.name, g);
      }
    }

    // ADR-0039 sanctioned own: advise once at each group's declaration site.
    for (const group of obj.ownChildren()) {
      if (!isMembersGroup(group)) continue;

      const baseGroup = inheritedGroups.get(group.name);
      if (baseGroup !== undefined && !extendsGroup(group, baseGroup)) {
        const baseOwner = baseGroup.parent?.name ?? obj.superData?.name ?? "base";
        yield {
          severity: "warn",
          code: WARN_GROUP_REPLACES_BASE,
          node: group,
          message:
            `group "${group.name}" on "${obj.name}" replaces inherited group "${baseOwner}.${group.name}" without extending it. ` +
            `Add \`extends: ${baseOwner}.${group.name}\` to add to it, or keep it as-is if replacement is intentional.`,
        };
      }

      // ADR-0039: resolving — check effective members of this group.
      const hasMembers = group.children().some(isFieldMember);
      if (!hasMembers && !extended.has(group)) {
        yield {
          severity: "warn",
          code: WARN_GROUP_EMPTY,
          node: group,
          message:
            `group "${group.name}" on "${obj.name}" has no effective members and nothing extends it. ` +
            "Add member entries or remove the unused group.",
        };
      }
    }
  }
}

export const groupsRule: ModelRule = {
  id: GROUPS_RULE_ID,
  description:
    "ADR-0075: advises when a group replaces an inherited group without extending it, or has no effective members and nothing extends it.",
  check: (root) => [...groupsFindings(root)],
};

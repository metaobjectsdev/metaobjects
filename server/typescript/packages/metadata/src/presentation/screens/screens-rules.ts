// Authoring lint for `group.views` (ADR-0075, TypeScript `meta verify` advice — never fails).
//
// Registered by `metaobjects-screens` as a ModelRule so `meta verify` runs it over every loaded
// model:
//   - WARN_GROUP_REPLACES_BASE: a group has the name of a group its object inherits and does
//     not extend it.
//   - WARN_GROUP_EMPTY: a group has no effective views and nothing extends it.

import type { MetaData } from "../../shared/meta-data.js";
import type { MetaRoot } from "../../shared/meta-root.js";
import type { ModelRule, ModelRuleFinding } from "../../model-rules.js";
import { TYPE_GROUP, TYPE_OBJECT } from "../../shared/base-types.js";
import { isOwnTopLevel } from "../../core/systems/systems-rules.js";
import { GROUP_ATTR_VIEWS, GROUP_SUBTYPE_VIEWS } from "./screens-constants.js";

/** A group has the name of a group its object inherits and does not extend it. */
export const WARN_GROUP_REPLACES_BASE = "WARN_GROUP_REPLACES_BASE";

/** A group has no effective views and nothing extends it. */
export const WARN_GROUP_EMPTY = "WARN_GROUP_EMPTY";

/** A place on the screen map that no arrow reaches from any frame. */
export const WARN_PLACE_UNREACHABLE = "WARN_PLACE_UNREACHABLE";

/** A written place with no component bound in `defineScreens({ pages })`. */
export const WARN_PLACE_NO_COMPONENT = "WARN_PLACE_NO_COMPONENT";

/** The rule id registered under `metaobjects-screens`. */
export const GROUPS_RULE_ID = "groups";

function isViewsGroup(node: MetaData): boolean {
  return node.type === TYPE_GROUP && node.subType === GROUP_SUBTYPE_VIEWS;
}

function hasEffectiveViews(group: MetaData): boolean {
  // ADR-0039: resolving — `@views` is inherited whole or replaced whole via group `extends`.
  const raw = group.attr(GROUP_ATTR_VIEWS);
  return Array.isArray(raw) && raw.some((v) => typeof v === "string");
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
      if (!isViewsGroup(child)) continue;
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
        if (isViewsGroup(g)) inheritedGroups.set(g.name, g);
      }
    }

    // ADR-0039 sanctioned own: advise once at each group's declaration site.
    for (const group of obj.ownChildren()) {
      if (!isViewsGroup(group)) continue;

      const baseGroup = inheritedGroups.get(group.name);
      if (baseGroup !== undefined && !extendsGroup(group, baseGroup)) {
        const baseOwner = baseGroup.parent?.name ?? obj.superData?.name ?? "base";
        yield {
          severity: "warn",
          code: WARN_GROUP_REPLACES_BASE,
          node: group,
          message:
            `group "${group.name}" on "${obj.name}" replaces inherited group "${baseOwner}.${group.name}" without extending it. ` +
            `Add \`extends: ${baseOwner}.${group.name}\` to inherit from it, or keep it as-is if replacement is intentional.`,
        };
      }

      if (!hasEffectiveViews(group) && !extended.has(group)) {
        yield {
          severity: "warn",
          code: WARN_GROUP_EMPTY,
          node: group,
          message:
            `group "${group.name}" on "${obj.name}" has no effective views and nothing extends it. ` +
            "Add entries to @views or remove the unused group.",
        };
      }
    }
  }
}

export const groupsRule: ModelRule = {
  id: GROUPS_RULE_ID,
  description:
    "ADR-0075: advises when a group replaces an inherited group without extending it, or has no effective views and nothing extends it.",
  check: (root) => [...groupsFindings(root)],
};

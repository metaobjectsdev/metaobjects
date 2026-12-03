// maxOccurs enforcement — a type definition may declare `maxOccurs` (the max
// number of children of that `type.subType` permitted under one parent; `1` =
// singleton, e.g. identity.primary). This pass enforces it. It is the safety
// complement to config-driven `defaultName`: a singleton's static default name is
// only collision-free if the singleton constraint is actually enforced (two
// nameless identity.primary nodes would otherwise both default to "primary").
//
// It also enforces a child rule's `max` (an app has at most one `build.*`, of any
// kind). That bound is on the parent's EFFECTIVE children, so a child inherited
// through `extends` counts: inherited children are taken first, and each declared
// child past the bound is reported.
import type { MetaData } from "./shared/meta-data.js";
import { childRuleMatches, type TypeRegistry } from "./registry.js";
import { TYPE_ATTR } from "./shared/base-types.js";
import { ParseError } from "./errors.js";

export function validateMaxOccurs(root: MetaData, registry: TypeRegistry): ParseError[] {
  const errors: ParseError[] = [];
  walk(root, registry, errors);
  return errors;
}

function walk(node: MetaData, registry: TypeRegistry, errors: ParseError[]): void {
  const counts = new Map<string, MetaData[]>();
  // ADR-0039: own — maxOccurs constrains the AUTHORED declaration layer (how many
  // children a node may DECLARE); inherited children were counted at their
  // declaring parent, so only own children count against this node's limit.
  for (const child of node.ownChildren()) {
    const key = `${child.type}.${child.subType}`;
    const list = counts.get(key);
    if (list === undefined) counts.set(key, [child]);
    else list.push(child);
  }
  for (const [key, group] of counts) {
    const [type, subType] = key.split(".") as [string, string];
    const max = registry.find(type, subType)?.maxOccurs;
    if (max !== undefined && group.length > max) {
      const owner = node.name !== "" ? ` under '${node.name}'` : "";
      errors.push(
        new ParseError(
          `${key} appears ${group.length} times${owner} but at most ${max} is allowed`,
          { code: "ERR_TOO_MANY_OCCURRENCES", source: group[max]!.source },
        ),
      );
    }
  }
  checkChildRuleMax(node, registry, errors);
  // ADR-0039: own — structural walk over the physical declaration tree (each
  // declared node is visited once at its declaration site).
  for (const child of node.ownChildren()) walk(child, registry, errors);
}

function checkChildRuleMax(node: MetaData, registry: TypeRegistry, errors: ParseError[]): void {
  for (const rule of registry.find(node.type, node.subType)?.childRules ?? []) {
    const max = rule.max;
    if (max === undefined || max === null || rule.childType === TYPE_ATTR) continue;
    // ADR-0039: resolving, so a child inherited through `extends` counts against the bound.
    const matching = node.children().filter((c) => childRuleMatches(rule, c));
    if (matching.length <= max) continue;
    // ADR-0039: own — the declared children are the ones this node can be blamed for.
    const own = new Set(node.ownChildren());
    const ordered = [...matching.filter((c) => !own.has(c)), ...matching.filter((c) => own.has(c))];
    const owner = node.name !== "" ? ` '${node.name}'` : "";
    for (const extra of ordered.slice(max)) {
      if (!own.has(extra)) continue;
      errors.push(
        new ParseError(
          `${extra.type}.${extra.subType} '${extra.name}' is one too many under ${node.type}.${node.subType}${owner}: at most ${max} ${rule.childType}.${String(rule.childSubType)} is allowed`,
          { code: "ERR_TOO_MANY_OCCURRENCES", source: extra.source },
        ),
      );
    }
  }
}

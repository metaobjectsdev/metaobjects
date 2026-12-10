// References a pack resolves in its own code, and the factory maps its definition needs.
//
// A pack attribute whose target the reference facet can state is declared with the facet,
// and the loader resolves it. The few left here (a platform deployment's @app, a value's
// @producedBy, and what a model rule or generator follows after load) go through the
// loader's own lookup, `lookupReference`: `System.child` (`Shop.web`) or `pkg::System.child`
// walks to a child of a top-level node, and a bare name is looked for in the referrer's own
// containers, nearest first, before the top level, typed by the kind wanted.

import {
  CHILD_REF_SEPARATOR,
  MetaData,
  PACKAGE_SEPARATOR,
  TYPE_APP,
  TYPE_RESOURCE,
  lookupReference,
  type FactoryMap,
  type NodeValidator,
  type ProviderDefinition,
  type TypeId,
  type ValidationContext,
  type ValidatorMap,
} from "@metaobjectsdev/metadata";

/** The string entries of a string or string-array attribute (absent: none). */
export function refList(node: MetaData, attr: string): string[] {
  // ADR-0039: resolving, so an inherited value counts.
  const raw = node.attr(attr);
  if (typeof raw === "string") return raw === "" ? [] : [raw];
  return Array.isArray(raw) ? raw.filter((v): v is string => typeof v === "string") : [];
}

/** Whether `node` is one of `kinds` (each a type, or a `type.subType`). */
function isKind(node: MetaData, kinds: readonly string[]): boolean {
  return kinds.some((k) => k === node.type || k === `${node.type}.${node.subType}`);
}

/** The node `ref` (a value of `from`'s `attr`) names among `kinds`, each a type or a `type.subType`. */
function lookup(
  from: MetaData,
  attr: string,
  ref: string,
  kinds: readonly string[],
): { node?: MetaData; wrongKind?: MetaData; ambiguous?: readonly MetaData[] } {
  const types = [...new Set(kinds.map((k) => k.split(".")[0]!))];
  const found = lookupReference(from, attr, ref, { targetType: types.length === 1 ? types[0]! : types });
  // Two nodes of the wanted types share the name at the step that finds them: neither is picked.
  if (found.ambiguous !== undefined) return { ambiguous: found.ambiguous };
  const node = found.path?.[found.path.length - 1];
  if (node !== undefined) return isKind(node, kinds) ? { node } : { wrongKind: node };
  return found.wrongKind !== undefined ? { wrongKind: found.wrongKind } : {};
}

/**
 * The node `ref`, a value of `from`'s `attr`, names, when it is one of `kinds` (each a type,
 * or a `type.subType`); undefined when it names nothing, another kind of node, or two
 * nodes of the wanted kinds at once.
 */
export function resolveIn(from: MetaData, attr: string, ref: string, kinds: readonly string[]): MetaData | undefined {
  return lookup(from, attr, ref, kinds).node;
}

/**
 * Check every reference in `attr` resolves to a node of one of `kinds` (a type, or a
 * `type.subType`), reporting each one that does not under `code`.
 */
export function checkRefs(node: MetaData, attr: string, kinds: readonly string[], code: string, ctx: ValidationContext): void {
  for (const ref of refList(node, attr)) {
    const found = lookup(node, attr, ref, kinds);
    if (found.node !== undefined) continue;
    const label = `${node.type}.${node.subType} "${node.name}" @${attr} "${ref}"`;
    const want = kinds.map((k) => `${/^[aeiou]/.test(k) ? "an" : "a"} ${k}`).join(" or ");
    if (found.ambiguous !== undefined) {
      const named = found.ambiguous.map((n) => `${n.type}.${n.subType}`).join(" and ");
      ctx.error(code, node, `${label} is ambiguous: it names ${named}. Rename one of them.`);
      continue;
    }
    const w = found.wrongKind;
    if (w !== undefined) {
      ctx.error(code, node, `${label} resolves to ${w.type}.${w.subType}, not ${want}.`);
      continue;
    }
    // A bare name finds a node of the referrer's own containers or a top-level node; one
    // inside another system, or seen from outside any system, needs its system's name.
    const bare = !ref.includes(CHILD_REF_SEPARATOR) && !ref.includes(PACKAGE_SEPARATOR);
    const nested = kinds.some((k) => [TYPE_APP, TYPE_RESOURCE].includes(k.split(".")[0]!));
    const hint = bare && nested ? ` A node inside a system is named System.${ref}.` : "";
    ctx.error(code, node, `${label} does not resolve to ${want}.${hint}`);
  }
}

/** A node of a pack's vocabulary. Its attributes are read with the resolving accessors. */
export class MetaPackNode extends MetaData {}

/**
 * A factory for every type a definition declares, and a validator for each of `validated`'s
 * entries, keyed by a type (every subtype of it) or by one `type.subType`.
 */
export function packTypeMaps(
  data: ProviderDefinition,
  validated: Readonly<Record<string, NodeValidator>>,
): { factories: FactoryMap; validators: ValidatorMap } {
  const factories: FactoryMap = {};
  const validators: ValidatorMap = {};
  for (const def of data.types ?? []) {
    const key = `${def.type}.${def.subType}`;
    factories[key] = (typeId: TypeId, name: string) => new MetaPackNode(typeId, name);
    const validate = validated[key] ?? validated[def.type];
    if (validate !== undefined) validators[key] = validate;
  }
  return { factories, validators };
}

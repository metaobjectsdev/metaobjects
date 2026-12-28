// The validation walk — implementation of the contract in ../validation-types.ts.
//
// Validation is DERIVED FROM THE TYPE REGISTRY: each node's TypeDefinition carries its
// reference descriptors + imperative validator, so a downstream provider's type validates
// itself with no separate registry and no core changes. One recursive walk over a
// built-once symbol table: per node, apply declared references, invoke the type's
// validator, recurse. See docs/superpowers/specs/2026-06-19-metadata-validation-architecture-design.md.

import type { MetaData } from "../shared/meta-data.js";
import { ParseError } from "../errors.js";
import { declaringNodeFor, didYouMeanHint, effectivePackageOf, topLevelNodeOf } from "../naming-refs.js";
import { TYPE_CREDENTIAL, TYPE_OBJECT, TYPE_SYSTEM } from "../shared/base-types.js";
import type { TypeDefinition, TypeRegistry } from "../registry.js";
import {
  REF_UNRESOLVED_CODE,
  referenceTargetTypes,
  REF_WRONG_KIND_CODE,
  type LoaderCode,
  type ReferenceDescriptor,
  type SymbolTable,
  type ValidationContext,
} from "../validation-types.js";
import { SymbolTableImpl } from "./symbol-table.js";

class ValidationContextImpl implements ValidationContext {
  readonly errors: ParseError[] = [];
  constructor(readonly symbols: SymbolTable) {}
  error(code: LoaderCode, node: MetaData, message: string): void {
    this.errors.push(new ParseError(message, { code, source: node.source }));
  }
}

/**
 * Run validation derived from `registry` over the tree. Per node: look up its
 * TypeDefinition, apply its declared reference descriptors (resolve against the symbol
 * table), invoke its imperative validator, then recurse into own children.
 */
export function runRegisteredValidation(root: MetaData, registry: TypeRegistry): ParseError[] {
  const ctx = new ValidationContextImpl(SymbolTableImpl.build(root));
  const descriptorCache = new Map<TypeDefinition, readonly ReferenceDescriptor[]>();
  walk(root, "", false);
  return ctx.errors;

  /** A type's references: the descriptors set in code plus every attribute (its own
   *  and the common ones) whose schema carries the reference facet. */
  function descriptorsOf(def: TypeDefinition, node: MetaData): readonly ReferenceDescriptor[] {
    let out = descriptorCache.get(def);
    if (out === undefined) {
      out = [...codeDescriptors(def, node, ctx), ...referenceAttrDescriptors(def, registry)];
      descriptorCache.set(def, out);
    }
    return out;
  }

  /** Enforce one reference attribute on `node`, every value of it when it is a list
   *  (spec/metamodel-definitions.md, "What the loader checks, in order"). */
  function checkReference(node: MetaData, desc: ReferenceDescriptor, siblings: readonly ReferenceDescriptor[]): void {
    // ADR-0039: resolving — a reference attr (e.g. @objectRef/@through) may be
    // inherited via extends; read the effective value.
    const raw = node.attr(desc.attr);
    const values =
      typeof raw === "string"
        ? [raw]
        : Array.isArray(raw)
          ? raw.filter((v): v is string => typeof v === "string")
          : [];
    // ADR-0059 R3 and rule 5: an inherited reference is looked up from the node that
    // physically declares it, in that node's package, not from the inheritor.
    const declarer = declaringNodeFor(node, desc.attr);
    const refPkg = effectivePackageOf(topLevelNodeOf(declarer));
    // Qualify the node name with its owning entity (e.g. "Order.items") so the error is
    // locatable from the message alone, not just the source envelope.
    const qname = node.parent?.name ? `${node.parent.name}.${node.name}` : node.name;
    const label = (value: string): string => `${node.type}.${node.subType} "${qname}" @${desc.attr} "${value}"`;
    const targetTypes = referenceTargetTypes(desc);
    const article = (t: string): string => `${/^[aeiou]/i.test(t) ? "an" : "a"} ${t}`;
    const wantKind =
      desc.targetSubTypes === undefined
        ? targetTypes.map(article).join(" or ")
        : targetTypes.length === 1
          ? desc.targetSubTypes.map((s) => article(`${targetTypes[0]}.${s}`)).join(" or ")
          : `${targetTypes.map(article).join(" or ")} of subtype ${desc.targetSubTypes.join(" or ")}`;
    if (desc.within !== undefined) {
      checkWithin(node, desc, values, siblings, label, wantKind);
      return;
    }
    for (const value of values) {
      if (value === "") continue; // absence is the required-attr pass's job
      const found = ctx.symbols.lookup(declarer, value, desc, refPkg);
      if (found.overDrop === true) {
        ctx.error(
          "ERR_BAD_ATTR_VALUE",
          node,
          `${label(value)} climbs above the root package — each '..::' drops one segment of the declaring package.`,
        );
        continue;
      }
      if (found.ambiguous !== undefined) {
        const names = found.ambiguous.map((n) => `${n.type}.${n.subType} "${n.name}"`).join(" and ");
        ctx.error(
          desc.errorCode ?? REF_UNRESOLVED_CODE,
          node,
          `${label(value)} is ambiguous: it names both ${names}. Rename one of them.`,
        );
        continue;
      }
      const path = found.path;
      if (path === undefined) {
        // `did-you-mean` is object-scoped (its candidate scan is over objects), so only
        // append it for object targets; a non-object target names its own kind.
        const hint = targetTypes.includes(TYPE_OBJECT) ? didYouMeanHint(root, value) : "";
        if (found.wrongKind !== undefined) {
          const w = found.wrongKind;
          ctx.error(
            desc.errorCode ?? REF_WRONG_KIND_CODE,
            node,
            `${label(value)} names ${w.type}.${w.subType} "${w.name}", not ${wantKind}.${hint}`,
          );
          continue;
        }
        ctx.error(
          desc.errorCode ?? REF_UNRESOLVED_CODE,
          node,
          `${label(value)} does not resolve to ${wantKind}.${hint}${credentialHint(targetTypes)}`,
        );
        continue;
      }
      const target = path[path.length - 1]!;
      const theirs = path.findLast((n) => n.type === TYPE_SYSTEM);
      const where = theirs === undefined ? "no system" : `system "${theirs.resolutionKey()}"`;
      const resolved = `${label(value)} resolves to ${target.type}.${target.subType} "${target.name}" in ${where}`;
      if (desc.targetSubTypes !== undefined && !desc.targetSubTypes.includes(target.subType)) {
        // The typed lookup already guarantees target.type is a listed type; only the
        // subType can still mismatch.
        ctx.error(
          desc.errorCode ?? REF_WRONG_KIND_CODE,
          node,
          `${resolved}, not ${wantKind}.`,
        );
        continue;
      }
      if (desc.sameSystem === true) {
        const mine = systemOf(declarer);
        if (mine === undefined || mine !== theirs) {
          const from = mine === undefined ? "a node outside any system" : `system "${mine.resolutionKey()}"`;
          ctx.error(
            desc.wrongSystemCode ?? REF_WRONG_KIND_CODE,
            node,
            `${resolved}, but it must be in the same system as the node that declares it, which is in ${from}.`,
          );
        }
      }
    }
  }

  /** A facet with `within`: each value is the bare name of a child of the node the sibling
   *  reference attribute `within` resolves to (spec/metamodel-definitions.md, "within").
   *  When that attribute is absent or does not resolve, its own check reports it and the
   *  values here are not checked. */
  function checkWithin(
    node: MetaData,
    desc: ReferenceDescriptor,
    values: readonly string[],
    siblings: readonly ReferenceDescriptor[],
    label: (value: string) => string,
    wantKind: string,
  ): void {
    const scopeDesc = siblings.find((d) => d.attr === desc.within);
    // ADR-0039: resolving — the scope reference may be inherited.
    const scopeRaw = node.attr(desc.within!);
    if (scopeDesc === undefined || typeof scopeRaw !== "string" || scopeRaw === "") return;
    const scopeDeclarer = declaringNodeFor(node, scopeDesc.attr);
    const scopePkg = effectivePackageOf(topLevelNodeOf(scopeDeclarer));
    const scope = ctx.symbols.lookup(scopeDeclarer, scopeRaw, scopeDesc, scopePkg).path?.at(-1);
    if (scope === undefined) return;
    const targetTypes = referenceTargetTypes(desc);
    // ADR-0039: resolving — the scope's effective children, inherited ones included.
    const children = scope.children();
    const declared = children.filter((c) => targetTypes.includes(c.type)).map((c) => c.name);
    const of = `${scope.type}.${scope.subType} "${scope.name}"`;
    for (const value of values) {
      if (value === "") continue;
      const named = children.filter((c) => c.name === value);
      const typed = named.find((c) => targetTypes.includes(c.type));
      if (typed !== undefined && (desc.targetSubTypes === undefined || desc.targetSubTypes.includes(typed.subType))) {
        continue;
      }
      const wrong = typed ?? named[0];
      if (wrong !== undefined) {
        ctx.error(
          desc.errorCode ?? REF_WRONG_KIND_CODE,
          node,
          `${label(value)} names ${wrong.type}.${wrong.subType} "${wrong.name}" of ${of}, not ${wantKind}.`,
        );
        continue;
      }
      const list = declared.length === 0 ? "it declares none" : `it declares ${declared.map((n) => `"${n}"`).join(", ")}`;
      ctx.error(
        desc.errorCode ?? REF_UNRESOLVED_CODE,
        node,
        `${label(value)} is not ${wantKind} of ${of} (@${desc.within}): ${list}.`,
      );
    }
  }

  function walk(node: MetaData, referrerPkg: string, isTopLevel: boolean): void {
    // ADR-0042: a TOP-LEVEL node establishes the package context for its subtree;
    // nested ref-bearing nodes (relationship/field.object/identity.reference) resolve
    // BARE refs against it. Nested nodes carry no `package`, so they inherit the
    // enclosing object's (via fileDefaultPackage, else the threaded context). A
    // top-level node of ANY type sets the context — including a provider's custom
    // top-level type — so a non-object top-level ref-bearing node resolves its bare
    // refs in its own package, not at root level (#194 item 2). Objects still set
    // context whether top-level or nested; behavior for every pre-existing case is
    // unchanged (a nested non-object still inherits the threaded context).
    const pkg =
      isTopLevel || node.type === TYPE_OBJECT
        ? (node.package ?? node.fileDefaultPackage ?? referrerPkg)
        : referrerPkg;
    const def = registry.find(node.type, node.subType);
    if (def) {
      const descs = descriptorsOf(def, node);
      for (const desc of descs) checkReference(node, desc, descs);
      def.validate?.(node, ctx);
    }
    // ADR-0039: own — structural walk visiting every physical node once at its
    // declaration site (an inherited child is validated on its declaring parent).
    // The root's own children ARE the top-level nodes (each sets its own package
    // context); everything deeper is nested.
    const childrenAreTopLevel = node === root;
    for (const child of node.ownChildren()) walk(child, pkg, childrenAreTopLevel);
  }
}

/** The descriptors a provider set in code, with the 1.3.6 names read as their 1.4.0
 *  replacements — THE one place the old names are read, so every check below sees only
 *  the new names: `targetSubType` (one name) becomes a one-element `targetSubTypes`,
 *  and `dottedFieldPath` becomes `fieldPath`. Both spellings with the same meaning are
 *  fine (the new name is what the checks read); in conflict one error per pair, naming
 *  the attribute and both settings — a registry-state condition, so it is reported once
 *  per type, on the first node that uses it (the shape the attr-schema conflicts take),
 *  and the new name still wins for enforcement. */
function codeDescriptors(
  def: TypeDefinition,
  node: MetaData,
  ctx: ValidationContext,
): ReferenceDescriptor[] {
  const out: ReferenceDescriptor[] = [];
  for (const desc of def.references ?? []) {
    // The rest-spread drops the deprecated keys, so the checks read only the new names.
    const { targetSubType, dottedFieldPath, ...facet } = desc;
    let resolved: ReferenceDescriptor = facet;
    if (targetSubType !== undefined) {
      if (facet.targetSubTypes === undefined) {
        resolved = { ...resolved, targetSubTypes: [targetSubType] };
      } else if (
        facet.targetSubTypes.length === 0 ||
        !facet.targetSubTypes.every((s) => s === targetSubType)
      ) {
        ctx.error(
          "ERR_BAD_ATTR_VALUE",
          node,
          `reference descriptor for attr "${desc.attr}" on ${def.typeId} sets both ` +
            `targetSubType "${targetSubType}" and targetSubTypes [${facet.targetSubTypes.map((s) => `"${s}"`).join(", ")}] — ` +
            `the deprecated name and its replacement disagree; keep one (targetSubTypes replaces targetSubType).`,
        );
      }
    }
    if (dottedFieldPath !== undefined) {
      if (facet.fieldPath === undefined) {
        resolved = { ...resolved, fieldPath: dottedFieldPath };
      } else if (facet.fieldPath !== dottedFieldPath) {
        ctx.error(
          "ERR_BAD_ATTR_VALUE",
          node,
          `reference descriptor for attr "${desc.attr}" on ${def.typeId} sets both ` +
            `dottedFieldPath ${dottedFieldPath} and fieldPath ${facet.fieldPath} — ` +
            `the deprecated name and its replacement disagree; keep one (fieldPath replaces dottedFieldPath).`,
        );
      }
    }
    out.push(resolved);
  }
  return out;
}

/** Reference descriptors for every attribute of `def` (and every common attribute)
 *  whose schema carries the reference facet (spec/metamodel-definitions.md). */
function referenceAttrDescriptors(def: TypeDefinition, registry: TypeRegistry): ReferenceDescriptor[] {
  const out: ReferenceDescriptor[] = [];
  const seen = new Set<string>();
  for (const attr of [...def.attributes, ...registry.getCommonAttrs()]) {
    if (attr.ref === undefined || seen.has(attr.name)) continue;
    seen.add(attr.name);
    out.push({ attr: attr.name, ...attr.ref });
  }
  return out;
}

/** What an unresolved credential reference adds to its message: how to declare the credential.
 *  A value from before the credential type (`keys/LARKSPUR_API_KEY`, a key's name in its
 *  store) lands here. */
function credentialHint(targetTypes: readonly string[]): string {
  if (!targetTypes.includes(TYPE_CREDENTIAL)) return "";
  return (
    " A credential is a node: declare it as a `credential.secret` child of the system (`name: larkspurApiKey`," +
    " with `issuerSystem` or `issuerOrganization` when another party issued it) and name that node here. The name of the key in its store is" +
    " a setting, `credentials` keyed by the credential's fully qualified name (`key`, `store`), never part of the model."
  );
}

/** The system of a node: its nearest ancestor, or itself, of type `system`. */
function systemOf(node: MetaData): MetaData | undefined {
  for (let n: MetaData | undefined = node; n !== undefined; n = n.parent) {
    if (n.type === TYPE_SYSTEM) return n;
  }
  return undefined;
}

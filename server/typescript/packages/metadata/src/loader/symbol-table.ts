// The symbol table every reference check resolves against — built once per load (the
// binder analogue). Two lookups:
//
//   `resolve(type, ref, pkg)` — a top-level node of one type, by ADR-0059 R2 form.
//   `lookup(referrer, value, facet, pkg)` — the reference facet's lookup
//     (spec/metamodel-definitions.md, "How a reference is looked up"): the final
//     segment is typed by the facet, a dotted value walks `System.child` (or
//     `pkg::System.child`) through children by name, and a bare value is looked for in
//     the referrer's own containers, nearest first, before the top level. When the
//     typed lookup finds nothing, an untyped one along the same order tells a value
//     that names the wrong kind of node from one that names nothing.

import type { MetaData } from "../shared/meta-data.js";
import {
  declaringNodeFor,
  effectivePackageOf,
  ownerCandidateKeys,
  RefOverDropError,
  splitChildTail,
  topLevelNodeOf,
} from "../naming-refs.js";
import { CHILD_REF_SEPARATOR, PACKAGE_SEPARATOR } from "../shared/structural.js";
import { TYPE_OBJECT } from "../shared/base-types.js";
import { referenceTargetTypes, type ReferenceFacet, type ReferenceMatch, type SymbolTable } from "../validation-types.js";

/** Nodes of two or more of a facet's listed types sharing one name at one step (rule 1). */
interface Ambiguous {
  readonly ambiguous: readonly MetaData[];
}

/** Children of one node grouped by name, in child order (ADR-0039: resolving). */
type ChildIndex = Map<string, MetaData[]>;

export class SymbolTableImpl implements SymbolTable {
  /** Top-level nodes per type, keyed by resolution key. Indexed PER TYPE so a
   *  reference can target a non-`object` node kind and so a template and an object
   *  sharing `pkg::Name` never collide. */
  private readonly byType = new Map<string, Map<string, MetaData>>();
  /** Every top-level node by resolution key, of any type: the owner of a dotted path
   *  matches by name of any type, and two of different types under one key are
   *  ambiguous. */
  private readonly byKey = new Map<string, MetaData[]>();
  /** Per-node child index, built the first time a lookup steps into the node. */
  private readonly childIndexes = new Map<MetaData, ChildIndex>();

  private constructor(private readonly root: MetaData) {}

  static build(root: MetaData): SymbolTableImpl {
    const t = new SymbolTableImpl(root);
    // ADR-0039: root has no super; children()==ownChildren() but resolving is the default.
    for (const child of root.children()) {
      let bucket = t.byType.get(child.type);
      if (bucket === undefined) {
        bucket = new Map<string, MetaData>();
        t.byType.set(child.type, bucket);
      }
      // ADR-0042: key by the canonical resolution key ONLY (the FQN, or the bare
      // name for a root-level/empty-package object) — NO bare-name fallback, so a
      // bare ref never binds a same-named node in another package.
      const key = child.resolutionKey();
      bucket.set(key, child);
      const all = t.byKey.get(key);
      if (all === undefined) t.byKey.set(key, [child]);
      else all.push(child);
    }
    return t;
  }

  /** ADR-0059 R2 resolution within the `type` bucket: `::Rest` root-absolute,
   *  `..::Rest` parent-relative, `pkg::Name` exact, bare `Name` in the referrer's own
   *  package then root-level. Exact keys only. An over-dropping `..::` resolves to
   *  nothing here; the walk reports it as ERR_BAD_ATTR_VALUE. */
  resolve(type: string, ref: string, referrerPkg: string): MetaData | undefined {
    const bucket = this.byType.get(type);
    if (bucket === undefined) return undefined;
    let keys: readonly string[];
    try {
      keys = ownerCandidateKeys(ref, referrerPkg);
    } catch (e) {
      if (e instanceof RefOverDropError) return undefined;
      throw e;
    }
    for (const key of keys) {
      const hit = bucket.get(key);
      if (hit !== undefined) return hit;
    }
    return undefined;
  }

  resolveObject(ref: string, referrerPkg: string): MetaData | undefined {
    return this.resolve(TYPE_OBJECT, ref, referrerPkg);
  }

  lookup(referrer: MetaData, value: string, facet: ReferenceFacet, referrerPkg: string): ReferenceMatch {
    // A `fieldPath` value is `Target.field`: only the top-level `Target` is resolved.
    const ref = facet.fieldPath === true ? splitChildTail(value).owner : value;
    try {
      ownerCandidateKeys(splitChildTail(ref).owner, referrerPkg);
    } catch (e) {
      if (e instanceof RefOverDropError) return { overDrop: true };
      throw e;
    }
    // A `fieldPath` target is top-level: the referrer's containers are not searched.
    const from = facet.fieldPath === true ? undefined : referrer;
    const found = this.find(from, ref, referenceTargetTypes(facet), referrerPkg);
    if (found !== undefined && "ambiguous" in found) return { ambiguous: found.ambiguous };
    if (found !== undefined) return { path: found };
    // Rule 6: the untyped lookup, along the same order, only picks the error code.
    const wrongKind = this.find(from, ref, undefined, referrerPkg);
    return wrongKind !== undefined && !("ambiguous" in wrongKind) ? { wrongKind: wrongKind[wrongKind.length - 1]! } : {};
  }

  /** The path, top-level owner first, to the node `ref` names whose final segment is
   *  of one of `types` (any type when undefined), or the nodes of two or more of
   *  `types` that share the name at the step that finds it (rule 1). With no
   *  `referrer`, no container is searched. */
  private find(
    referrer: MetaData | undefined,
    ref: string,
    types: readonly string[] | undefined,
    referrerPkg: string,
  ): readonly MetaData[] | Ambiguous | undefined {
    const { owner, tail } = splitChildTail(ref);
    if (tail === "") {
      // Rule 4: a bare value is looked for among the children of each container of
      // the referrer, nearest first, up to and including its top-level node.
      if (referrer !== undefined && !owner.includes(PACKAGE_SEPARATOR)) {
        for (let c = referrer.parent; c !== undefined && c !== this.root; c = c.parent) {
          const hit = this.childNamed(c, owner, types);
          if (hit !== undefined) return Array.isArray(hit) ? [...this.containersTo(c), hit[0]!] : hit;
        }
      }
      if (types === undefined) {
        const top = this.topLevelNamed(owner, referrerPkg)[0];
        return top !== undefined ? [top] : undefined;
      }
      return this.resolveTyped(types, owner, referrerPkg);
    }
    // Rule 3: `Owner.child[.grand]` — the owner by its form, then each segment by name.
    const segments = tail.slice(CHILD_REF_SEPARATOR.length).split(CHILD_REF_SEPARATOR);
    if (segments.some((p) => p === "")) return undefined;
    const owners = this.topLevelNamed(owner, referrerPkg);
    if (owners.length !== 1) return undefined;
    const path: MetaData[] = [owners[0]!];
    // Rule 2: an intermediate segment matches a child by name, of any type; two
    // children sharing the name make the step ambiguous.
    for (let i = 0; i < segments.length - 1; i++) {
      const named = this.childIndex(path[path.length - 1]!).get(segments[i]!) ?? [];
      if (named.length !== 1) return undefined;
      path.push(named[0]!);
    }
    // Rule 1: the final segment is typed.
    const last = this.childNamed(path[path.length - 1]!, segments[segments.length - 1]!, types);
    if (last === undefined || !Array.isArray(last)) return last;
    return [...path, last[0]!];
  }

  /** A top-level node of one of `types` by ADR-0059 R2 form: the first candidate key
   *  that holds any, ambiguous when it holds nodes of two of them. */
  private resolveTyped(types: readonly string[], ref: string, referrerPkg: string): readonly MetaData[] | Ambiguous | undefined {
    if (types.length === 1) {
      const hit = this.resolve(types[0]!, ref, referrerPkg);
      return hit !== undefined ? [hit] : undefined;
    }
    let keys: readonly string[];
    try {
      keys = ownerCandidateKeys(ref, referrerPkg);
    } catch (e) {
      if (e instanceof RefOverDropError) return undefined;
      throw e;
    }
    for (const key of keys) {
      const hits = types.flatMap((t) => {
        const hit = this.byType.get(t)?.get(key);
        return hit !== undefined ? [hit] : [];
      });
      if (hits.length === 1) return hits;
      if (hits.length > 1) return { ambiguous: hits };
    }
    return undefined;
  }

  /** The physical containers from the top-level node down to `container`, inclusive. */
  private containersTo(container: MetaData): MetaData[] {
    const out: MetaData[] = [];
    for (let c: MetaData | undefined = container; c !== undefined && c !== this.root; c = c.parent) out.unshift(c);
    return out;
  }

  /** The top-level nodes of any type under the first key, by ADR-0059 R2 form, that has any. */
  private topLevelNamed(owner: string, referrerPkg: string): readonly MetaData[] {
    let keys: readonly string[];
    try {
      keys = ownerCandidateKeys(owner, referrerPkg);
    } catch (e) {
      if (e instanceof RefOverDropError) return [];
      throw e;
    }
    for (const key of keys) {
      const hits = this.byKey.get(key);
      if (hits !== undefined) return hits;
    }
    return [];
  }

  /** The first child of `parent` named `name`, of one of `types` when given (as a
   *  one-element list), or the children of two or more of `types` sharing the name. */
  private childNamed(
    parent: MetaData,
    name: string,
    types: readonly string[] | undefined,
  ): readonly [MetaData] | Ambiguous | undefined {
    const named = this.childIndex(parent).get(name);
    if (named === undefined) return undefined;
    if (types === undefined) return [named[0]!];
    // Names are unique per type within one parent, so each listed type has at most one.
    const hits = types.flatMap((t) => {
      const hit = named.find((c) => c.type === t);
      return hit !== undefined ? [hit] : [];
    });
    if (hits.length === 0) return undefined;
    return hits.length === 1 ? [hits[0]!] : { ambiguous: hits };
  }

  private childIndex(parent: MetaData): ChildIndex {
    let index = this.childIndexes.get(parent);
    if (index === undefined) {
      index = new Map();
      // ADR-0039: resolving — a child inherited through `extends` is addressable too.
      for (const child of parent.children()) {
        const list = index.get(child.name);
        if (list === undefined) index.set(child.name, [child]);
        else list.push(child);
      }
      this.childIndexes.set(parent, index);
    }
    return index;
  }
}

/**
 * Look up one value of a reference attribute the way the loader does (the reference facet's
 * lookup, spec/metamodel-definitions.md, "How a reference is looked up"), for code that runs
 * over a loaded model without a validation context: a pack's model rule or generator. As in
 * the loader, an inherited reference is looked up from the node that physically declares
 * `attr`, in that node's package (ADR-0059 R3). The facet's `targetSubTypes`, `sameSystem`
 * and codes are not applied: the caller reads them off the returned path.
 */
export function lookupReference(referrer: MetaData, attr: string, value: string, facet: ReferenceFacet): ReferenceMatch {
  const declarer = declaringNodeFor(referrer, attr);
  const top = topLevelNodeOf(declarer);
  const root = top.parent;
  if (root === undefined) return {};
  return tableFor(root).lookup(declarer, value, facet, effectivePackageOf(top));
}

/** One table per frozen (immutable) model, built at its first lookup; a model still being
 *  built gets a fresh one each time, since its nodes may change between lookups. */
const frozenTables = new WeakMap<MetaData, SymbolTableImpl>();

function tableFor(root: MetaData): SymbolTableImpl {
  if (!root.isFrozen()) return SymbolTableImpl.build(root);
  let table = frozenTables.get(root);
  if (table === undefined) {
    table = SymbolTableImpl.build(root);
    frozenTables.set(root, table);
  }
  return table;
}

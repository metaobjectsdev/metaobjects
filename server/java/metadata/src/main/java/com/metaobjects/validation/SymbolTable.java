package com.metaobjects.validation;

import com.metaobjects.MetaData;
import com.metaobjects.MetaRoot;
import com.metaobjects.attr.MetaAttribute;
import com.metaobjects.loader.References;
import com.metaobjects.object.MetaObject;

import java.util.ArrayList;
import java.util.IdentityHashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * The symbol table every reference check resolves against, built once per load — the
 * compiler-binder analogue, so reference resolution reads this instead of re-scanning the tree
 * per ref. Two lookups:
 *
 * <ul>
 *   <li>{@link #resolve(String, String, String)} — a top-level node of one type, by ADR-0059 R2
 *       form.</li>
 *   <li>{@link #lookup(MetaData, String, ReferenceFacet, String)} — the reference facet's lookup
 *       ({@code spec/metamodel-definitions.md}, "How a reference is looked up"): the final segment
 *       is typed by the facet, a dotted value walks {@code System.child} (or
 *       {@code pkg::System.child}) through children by name, and a bare value is looked for in
 *       the referrer's own containers, nearest first, before the top level. When the typed lookup
 *       finds nothing, an untyped one along the same order tells a value that names the wrong kind
 *       of node from one that names nothing.</li>
 * </ul>
 *
 * <p>ADR-0042 — package-local resolution. Top-level nodes are keyed by their canonical
 * resolution key ({@link MetaData#getName()} — the FQN, or the bare name for a root-level node)
 * ONLY, with NO bare-name fallback: a bare ref never binds a same-named node in another package.
 * Mirrors the TS {@code loader/symbol-table.ts} and the C# {@code SymbolTable}.</p>
 */
public final class SymbolTable {

    private final MetaRoot root;

    /** Top-level nodes per type, keyed by resolution key, so a reference can target any node kind. */
    private final Map<String, Map<String, MetaData>> byType = new LinkedHashMap<>();

    /** Every top-level node by resolution key, of any type: the owner of a dotted path matches by
     *  name of any type, and two of different types under one key are ambiguous. */
    private final Map<String, List<MetaData>> byKey = new LinkedHashMap<>();

    /** Per-node child index, built the first time a lookup steps into the node. */
    private final Map<MetaData, Map<String, List<MetaData>>> childIndexes = new IdentityHashMap<>();

    private SymbolTable(MetaRoot root) {
        this.root = root;
    }

    public static SymbolTable build(MetaRoot root) {
        SymbolTable t = new SymbolTable(root);
        // ADR-0039: root-level scan — root is never extended, so own children is the complete
        // top-level set.
        for (MetaData child : root.getChildren(MetaData.class, false)) {
            if (child instanceof MetaAttribute || child.getName() == null) continue;
            // ADR-0042: key by the canonical resolution key (getName()) ONLY — the FQN, or the
            // bare name for a root-level node. NO bare-name fallback.
            String key = child.getName();
            t.byType.computeIfAbsent(child.getType(), k -> new LinkedHashMap<>()).put(key, child);
            t.byKey.computeIfAbsent(key, k -> new ArrayList<>()).add(child);
        }
        return t;
    }

    /**
     * ADR-0059 R2 resolution within the {@code type} bucket: {@code ::Rest} root-absolute,
     * {@code ..::Rest} parent-relative, {@code pkg::Name} exact, bare {@code Name} in the
     * referrer's own package then root-level. Exact keys only. An over-dropping {@code ..::}
     * resolves to nothing here; the walk reports it.
     *
     * @param type        the top-level node type to look among
     * @param ref         the reference value (an owner, no dotted tail)
     * @param referrerPkg the effective package of the declaring node ("" for root-level)
     */
    public MetaData resolve(String type, String ref, String referrerPkg) {
        Map<String, MetaData> bucket = byType.get(type);
        if (bucket == null) return null;
        List<String> keys;
        try {
            keys = References.ownerCandidateKeys(ref, referrerPkg);
        } catch (References.OverDropException e) {
            return null;
        }
        for (String key : keys) {
            MetaData hit = bucket.get(key);
            if (hit != null) return hit;
        }
        return null;
    }

    /** The common case — an {@code object}-target reference, under {@link #resolve}. */
    public MetaObject resolveObject(String ref, String referrerPkg) {
        MetaData hit = resolve(MetaObject.TYPE_OBJECT, ref, referrerPkg);
        return hit instanceof MetaObject ? (MetaObject) hit : null;
    }

    /**
     * Look up one reference value under a facet ({@code spec/metamodel-definitions.md}, "How a
     * reference is looked up"): kind-typed final segment, {@code System.child} and
     * {@code pkg::System.child} paths, a bare value found in the referrer's own containers first,
     * and an untyped second lookup that only tells "wrong kind" from "unresolved".
     *
     * @param referrer    the node that declares the attribute
     * @param value       the reference value as written
     * @param facet       what the value must resolve to
     * @param referrerPkg the referrer's ADR-0059 R3 package
     */
    public ReferenceMatch lookup(MetaData referrer, String value, ReferenceFacet facet, String referrerPkg) {
        // A `fieldPath` value is `Target.field`: only the top-level `Target` is resolved.
        String reference = facet.fieldPath() ? References.splitChildTail(value).owner() : value;
        try {
            References.ownerCandidateKeys(References.splitChildTail(reference).owner(), referrerPkg);
        } catch (References.OverDropException e) {
            return new ReferenceMatch(null, null, null, true);
        }
        // A `fieldPath` target is top-level: the referrer's containers are not searched.
        MetaData from = facet.fieldPath() ? null : referrer;
        Found found = find(from, reference, facet.targetTypes(), referrerPkg);
        if (found != null && found.ambiguous != null) return new ReferenceMatch(null, null, found.ambiguous, false);
        if (found != null) return new ReferenceMatch(found.path, null, null, false);
        // Rule 6: the untyped lookup, along the same order, only picks the error code.
        Found wrongKind = find(from, reference, null, referrerPkg);
        return wrongKind != null && wrongKind.path != null
                ? new ReferenceMatch(null, wrongKind.path.get(wrongKind.path.size() - 1), null, false)
                : ReferenceMatch.NONE;
    }

    /** What {@link #find} found: a path, or the nodes of two or more listed types sharing the name
     *  at the step that finds it (rule 1: the value is ambiguous). Exactly one is non-null. */
    private record Found(List<MetaData> path, List<MetaData> ambiguous) {
        static Found ofPath(List<MetaData> path) {
            return new Found(path, null);
        }
    }

    /** The path, top-level owner first, to the node {@code reference} names whose final segment is
     *  of one of {@code types} (any type when null), or the nodes of two or more of {@code types}
     *  that share the name at the step that finds it. With no {@code referrer}, no container is
     *  searched. */
    private Found find(MetaData referrer, String reference, List<String> types, String referrerPkg) {
        References.Split split = References.splitChildTail(reference);
        String owner = split.owner();
        String tail = split.tail();
        if (tail.isEmpty()) {
            // Rule 4: a bare value is looked for among the children of each container of the
            // referrer, nearest first, up to and including its top-level node.
            if (referrer != null && !owner.contains(MetaData.PKG_SEPARATOR)) {
                for (MetaData c = referrer.getParent(); c != null && c != root; c = c.getParent()) {
                    List<MetaData> hits = childNamed(c, owner, types);
                    if (hits.size() > 1) return new Found(null, hits);
                    if (hits.size() == 1) {
                        List<MetaData> path = containersTo(c);
                        path.add(hits.get(0));
                        return Found.ofPath(path);
                    }
                }
            }
            if (types == null) {
                MetaData top = first(topLevelNamed(owner, referrerPkg));
                return top != null ? Found.ofPath(new ArrayList<>(List.of(top))) : null;
            }
            return resolveTyped(types, owner, referrerPkg);
        }
        // Rule 3: `Owner.child[.grand]` — the owner by its form, then each segment by name.
        String[] segments = tail.substring(1).split("\\.", -1);
        for (String s : segments) {
            if (s.isEmpty()) return null;
        }
        List<MetaData> owners = topLevelNamed(owner, referrerPkg);
        if (owners.size() != 1) return null;
        List<MetaData> walked = new ArrayList<>();
        walked.add(owners.get(0));
        // Rule 2: an intermediate segment matches a child by name, of any type; two children
        // sharing the name make the step ambiguous.
        for (int i = 0; i < segments.length - 1; i++) {
            List<MetaData> named = childIndex(walked.get(walked.size() - 1)).get(segments[i]);
            if (named == null || named.size() != 1) return null;
            walked.add(named.get(0));
        }
        // Rule 1: the final segment is typed.
        List<MetaData> lasts = childNamed(walked.get(walked.size() - 1), segments[segments.length - 1], types);
        if (lasts.isEmpty()) return null;
        if (lasts.size() > 1) return new Found(null, lasts);
        walked.add(lasts.get(0));
        return Found.ofPath(walked);
    }

    /** A top-level node of one of {@code types} by ADR-0059 R2 form: the first candidate key that
     *  holds any, ambiguous when it holds nodes of two of them. */
    private Found resolveTyped(List<String> types, String ref, String referrerPkg) {
        List<String> keys;
        try {
            keys = References.ownerCandidateKeys(ref, referrerPkg);
        } catch (References.OverDropException e) {
            return null;
        }
        for (String key : keys) {
            List<MetaData> hits = new ArrayList<>();
            for (String t : types) {
                Map<String, MetaData> bucket = byType.get(t);
                MetaData hit = bucket == null ? null : bucket.get(key);
                if (hit != null) hits.add(hit);
            }
            if (hits.size() == 1) return Found.ofPath(hits);
            if (hits.size() > 1) return new Found(null, hits);
        }
        return null;
    }

    private static MetaData first(List<MetaData> nodes) {
        return nodes.isEmpty() ? null : nodes.get(0);
    }

    /** The physical containers from the top-level node down to {@code container}, inclusive. */
    private List<MetaData> containersTo(MetaData container) {
        List<MetaData> path = new ArrayList<>();
        for (MetaData c = container; c != null && c != root; c = c.getParent()) path.add(0, c);
        return path;
    }

    /** The top-level nodes of any type under the first key, by ADR-0059 R2 form, that has any. */
    private List<MetaData> topLevelNamed(String owner, String referrerPkg) {
        List<String> keys;
        try {
            keys = References.ownerCandidateKeys(owner, referrerPkg);
        } catch (References.OverDropException e) {
            return List.of();
        }
        for (String key : keys) {
            List<MetaData> hits = byKey.get(key);
            if (hits != null) return hits;
        }
        return List.of();
    }

    /** The first child of {@code parent} named {@code name}, of one of {@code types} when given (as
     *  a one-element list), or the children of two or more of {@code types} sharing the name.
     *  Empty when none. */
    private List<MetaData> childNamed(MetaData parent, String name, List<String> types) {
        List<MetaData> named = childIndex(parent).get(name);
        if (named == null) return List.of();
        if (types == null) return List.of(named.get(0));
        // Names are unique per type within one parent, so each listed type has at most one.
        List<MetaData> hits = new ArrayList<>();
        for (String t : types) {
            for (MetaData c : named) {
                if (t.equals(c.getType())) {
                    hits.add(c);
                    break;
                }
            }
        }
        return hits;
    }

    private Map<String, List<MetaData>> childIndex(MetaData parent) {
        Map<String, List<MetaData>> index = childIndexes.get(parent);
        if (index != null) return index;
        index = new LinkedHashMap<>();
        // ADR-0039: resolving — a child inherited through `extends` is addressable too.
        for (MetaData child : parent.getChildren(MetaData.class, true)) {
            if (child instanceof MetaAttribute || child.getShortName() == null) continue;
            index.computeIfAbsent(child.getShortName(), k -> new ArrayList<>()).add(child);
        }
        childIndexes.put(parent, index);
        return index;
    }
}

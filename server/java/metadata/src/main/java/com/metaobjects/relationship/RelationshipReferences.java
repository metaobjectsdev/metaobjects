/*
 * Copyright 2003 Doug Mealing LLC dba Meta Objects
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */
package com.metaobjects.relationship;

import com.metaobjects.identity.MetaIdentity;
import com.metaobjects.identity.ReferenceIdentity;
import com.metaobjects.loader.References;
import com.metaobjects.object.MetaObject;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;

/**
 * Association -&gt; identity.reference resolution (issue #368).
 *
 * <p>An entity may declare more than one identity.reference onto the SAME target
 * entity (Match.homeTeamRef and Match.awayTeamRef both -&gt; Team). A
 * {@code @cardinality: one} relationship names only its target, so when two
 * references match, the target alone cannot say which FK the navigation uses.
 * Taking the first match emits a join on the wrong column that typechecks, has
 * correct DDL and passes verify — so the ladder below resolves it explicitly or
 * not at all. ADR-0029 §5: ambiguity is a load error naming the candidates.</p>
 *
 * <p>Ported 1:1 from
 * {@code typescript/packages/metadata/src/core/relationship/resolve-relationship-reference.ts}
 * (see also the Python port, {@code relationship_references.py}, and the C# port,
 * {@code MetaObjects.Core.Relationship.RelationshipReferences}) — that file is the
 * authoritative spec; this class mirrors it exactly (same suffix list, same order,
 * same "candidate side only" stripping).</p>
 */
public final class RelationshipReferences {

    private RelationshipReferences() {
        // static utility class
    }

    /**
     * Trailing suffixes stripped from a CANDIDATE's name/FK field when building its
     * pairing keys. Ordered — first match wins, so "reference" is tested before
     * "ref". Never applied to the relationship name (see {@link #referencePairingKeys}).
     */
    private static final List<String> PAIRING_SUFFIXES = List.of("reference", "ref", "id", "key");

    private static String stripOneSuffix(String value) {
        for (String suffix : PAIRING_SUFFIXES) {
            if (value.length() > suffix.length() && value.endsWith(suffix)) {
                return value.substring(0, value.length() - suffix.length());
            }
        }
        return value;
    }

    /** Result of matching {@code @sourceRefField} against candidate references. */
    public enum SourceRefFieldMatchKind { MATCHED, AMBIGUOUS, NONE }

    /** Outcome of matching {@code @sourceRefField} against candidate references. */
    public record SourceRefFieldMatch(
            SourceRefFieldMatchKind kind,
            ReferenceIdentity reference,
            int matchCount) {}

    /**
     * Render candidate references as {@code name(fkField)} or {@code name(fieldA, fieldB, ...)}
     * so composite references sharing a prefix column print distinguishably.
     */
    public static String formatReferenceCandidates(List<ReferenceIdentity> candidates) {
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < candidates.size(); i++) {
            if (i > 0) sb.append(", ");
            ReferenceIdentity c = candidates.get(i);
            sb.append(c.getShortName()).append('(').append(String.join(", ", c.getFields())).append(')');
        }
        return sb.toString();
    }

    /**
     * Pick one candidate reference by {@code @sourceRefField}:
     * (1) candidates whose first column is {@code declared}: exactly one -&gt; take it;
     * (2) otherwise candidates that have {@code declared} as any column: exactly one -&gt; take it;
     * (3) otherwise ambiguous (&gt; 1) or none (0).
     */
    public static SourceRefFieldMatch matchReferenceBySourceRefField(
            List<ReferenceIdentity> candidates, String declared) {
        List<ReferenceIdentity> firstMatches = new ArrayList<>();
        for (ReferenceIdentity c : candidates) {
            List<String> fields = c.getFields();
            if (!fields.isEmpty() && declared.equals(fields.get(0))) firstMatches.add(c);
        }
        if (firstMatches.size() == 1) {
            return new SourceRefFieldMatch(SourceRefFieldMatchKind.MATCHED, firstMatches.get(0), 1);
        }
        List<ReferenceIdentity> anyMatches = new ArrayList<>();
        for (ReferenceIdentity c : candidates) {
            if (c.getFields().contains(declared)) anyMatches.add(c);
        }
        if (anyMatches.size() == 1) {
            return new SourceRefFieldMatch(SourceRefFieldMatchKind.MATCHED, anyMatches.get(0), 1);
        }
        if (anyMatches.size() > 1) {
            return new SourceRefFieldMatch(SourceRefFieldMatchKind.AMBIGUOUS, null, anyMatches.size());
        }
        return new SourceRefFieldMatch(SourceRefFieldMatchKind.NONE, null, 0);
    }

    private static Set<String> pairingKeysFor(ReferenceIdentity ref, List<String> fields) {
        Set<String> keys = new HashSet<>();
        addPairingKey(keys, ref.getShortName());
        for (String field : fields) {
            addPairingKey(keys, field);
        }
        return keys;
    }

    /**
     * The set of lowercased names a candidate reference answers to: its own name
     * (short name — a reference is never itself package-qualified) and every FK
     * column in its {@code @fields}, each with and without one stripped suffix.
     *
     * <p>{@code toLowerCase(Locale.ROOT)} — never the no-arg {@code toLowerCase()} — so
     * behaviour does not depend on the JVM's default locale (a Turkish-locale JVM lower-
     * cases {@code "I"} to {@code "ı"}, not {@code "i"}).</p>
     */
    public static Set<String> referencePairingKeys(ReferenceIdentity ref) {
        return pairingKeysFor(ref, ref.getFields());
    }

    private static void addPairingKey(Set<String> keys, String value) {
        if (value == null || value.isEmpty()) return;
        String lower = value.toLowerCase(Locale.ROOT);
        keys.add(lower);
        keys.add(stripOneSuffix(lower));
    }

    /**
     * Every {@code identity.reference} on {@code holder} whose {@code @references} targets
     * {@code targetEntity}. Package-insensitive on both sides: {@code @references} and
     * {@code @objectRef} may each be bare or fully qualified.
     *
     * <p>ADR-0039: resolving — {@code holder.getIdentities()} (no-arg, includeParentData
     * defaulting true) honors references inherited via extends.</p>
     */
    public static List<ReferenceIdentity> referenceCandidatesFor(MetaObject holder, MetaObject targetNode) {
        List<ReferenceIdentity> out = new ArrayList<>();
        if (targetNode == null) return out;
        for (MetaIdentity id : holder.getIdentities()) {
            if (!(id instanceof ReferenceIdentity)) continue;
            ReferenceIdentity ref = (ReferenceIdentity) id;
            if (ReferenceFkUtil.refFkField(ref) == null) continue;
            if (References.refTarget(ref, MetaIdentity.ATTR_REFERENCES) == targetNode) out.add(ref);
        }
        return out;
    }

    /**
     * Which identity.reference does this {@code @cardinality: one} relationship navigate
     * through? The ladder, in order:
     * <ol>
     *   <li>exactly one candidate -&gt; that one (the common case; unchanged behaviour)</li>
     *   <li>{@code @sourceRefField} declared -&gt; unique first-column match, else unique
     *       any-column match, SHORT-CIRCUITING (does not fall through to name-pairing on a miss)</li>
     *   <li>exactly one candidate name-pairs (unique match on name + first column, else unique
     *       match on name + any column) -&gt; that one</li>
     *   <li>otherwise -&gt; {@code null} (caller reports the ambiguity)</li>
     * </ol>
     * Returns {@code null} for "no candidate" and "cannot choose" alike; callers that need
     * to tell them apart use {@link #referenceCandidatesFor}. A reference matches when its {@code @references}
     * is bound to the target node, never by short name.
     *
     * @param holder the entity whose effective reference set is searched
     * @param relationshipName the relationship's own (short) name, used for name-pairing
     * @param targetNode the node the relationship's {@code @objectRef} is bound to
     * @param sourceRefField the relationship's declared {@code @sourceRefField}, or
     *                        {@code null}/empty when absent
     */
    public static ReferenceIdentity resolveRelationshipReference(
            MetaObject holder, String relationshipName, MetaObject targetNode, String sourceRefField) {
        return pick(referenceCandidatesFor(holder, targetNode), relationshipName, sourceRefField);
    }

    /**
     * The earlier signature, kept so a generator ejected before 1.1.0 still compiles unchanged.
     * {@code targetEntity} is read as a CANONICAL reference value and looked up exactly
     * (ADR-0059 R7); it is never matched by short name.
     *
     * @deprecated pass the bound target node, e.g. {@code References.refTarget(rel, "objectRef")}
     */
    @Deprecated
    public static ReferenceIdentity resolveRelationshipReference(
            MetaObject holder, String relationshipName, String targetEntity, String sourceRefField) {
        return resolveRelationshipReference(holder, relationshipName, canonicalTarget(holder, targetEntity),
                sourceRefField);
    }

    /**
     * The earlier no-{@code @sourceRefField} overload, kept for generators ejected before 1.1.0.
     *
     * @deprecated pass the bound target node
     */
    @Deprecated
    public static ReferenceIdentity resolveRelationshipReference(
            MetaObject holder, String relationshipName, String targetEntity) {
        return resolveRelationshipReference(holder, relationshipName, targetEntity, null);
    }

    /**
     * The earlier signature, kept for generators ejected before 1.1.0: {@code targetEntity} is
     * looked up as an exact canonical value.
     *
     * @deprecated pass the bound target node
     */
    @Deprecated
    public static List<ReferenceIdentity> referenceCandidatesFor(MetaObject holder, String targetEntity) {
        return referenceCandidatesFor(holder, canonicalTarget(holder, targetEntity));
    }

    private static MetaObject canonicalTarget(MetaObject holder, String value) {
        if (holder == null) return null;
        com.metaobjects.MetaData root = References.topLevelRoot(holder);
        return root == null ? null : References.lookupCanonical(root, value);
    }

    private static ReferenceIdentity pick(List<ReferenceIdentity> candidates, String relationshipName,
                                          String sourceRefField) {
        if (candidates.isEmpty()) return null;
        if (candidates.size() == 1) return candidates.get(0);

        if (sourceRefField != null && !sourceRefField.isEmpty()) {
            SourceRefFieldMatch match = matchReferenceBySourceRefField(candidates, sourceRefField);
            return match.kind() == SourceRefFieldMatchKind.MATCHED ? match.reference() : null;
        }

        String wanted = relationshipName.toLowerCase(Locale.ROOT);
        List<ReferenceIdentity> pairedFirst = new ArrayList<>();
        for (ReferenceIdentity ref : candidates) {
            List<String> fields = ref.getFields();
            List<String> firstOnly = fields.isEmpty() ? List.of() : List.of(fields.get(0));
            if (pairingKeysFor(ref, firstOnly).contains(wanted)) pairedFirst.add(ref);
        }
        if (pairedFirst.size() == 1) return pairedFirst.get(0);

        List<ReferenceIdentity> pairedAny = new ArrayList<>();
        for (ReferenceIdentity ref : candidates) {
            if (referencePairingKeys(ref).contains(wanted)) pairedAny.add(ref);
        }
        return pairedAny.size() == 1 ? pairedAny.get(0) : null;
    }
}

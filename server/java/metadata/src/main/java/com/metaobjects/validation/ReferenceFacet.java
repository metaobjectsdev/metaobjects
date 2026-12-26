package com.metaobjects.validation;

import java.util.List;
import java.util.Set;

/**
 * The reference facet ({@code spec/metamodel-definitions.md}, "The reference facet"): what a
 * reference attribute may point at. A provider definition carries it as {@code ref} on a
 * {@code type: "attr"} child; the spec reader lowers it onto the attribute's requirement, and the
 * loader enforces it with no code per provider. Mirrors the TS {@code ReferenceFacet} and the C#
 * {@code ReferenceFacet}.
 *
 * @param targetTypes     the type the value must resolve to (one entry), or the two or more distinct
 *                        types it may resolve to. Never {@code *}. One entry is written to the
 *                        registry manifest as a string, several as a sorted list.
 * @param targetSubTypes  the subtypes of the listed types the value may resolve to; {@code null}
 *                        for any. Never empty.
 * @param fieldPath       the value is {@code Target.field}: only the top-level {@code Target} is
 *                        resolved
 * @param sameSystem      the target must be in the same system as the node that declares the
 *                        attribute
 * @param errorCode       raised when the value does not resolve or resolves to the wrong kind;
 *                        {@code null} for {@link #UNRESOLVED_CODE} and {@link #WRONG_KIND_CODE}
 * @param wrongSystemCode raised when {@code sameSystem} fails; present exactly when
 *                        {@code sameSystem} is true
 */
public record ReferenceFacet(List<String> targetTypes, List<String> targetSubTypes, boolean fieldPath,
                             boolean sameSystem, String errorCode, String wrongSystemCode, String within) {

    /** The code a facet with no {@code errorCode} raises when its value names no node. */
    public static final String UNRESOLVED_CODE = "ERR_REF_UNRESOLVED";

    /** The code a facet with no {@code errorCode} raises when its value names a node of the wrong kind. */
    public static final String WRONG_KIND_CODE = "ERR_REF_WRONG_KIND";

    /** A facet with no {@code within}. */
    public ReferenceFacet(List<String> targetTypes, List<String> targetSubTypes, boolean fieldPath,
                          boolean sameSystem, String errorCode, String wrongSystemCode) {
        this(targetTypes, targetSubTypes, fieldPath, sameSystem, errorCode, wrongSystemCode, null);
    }

    public ReferenceFacet {
        targetTypes = List.copyOf(targetTypes);
        targetSubTypes = targetSubTypes == null ? null : List.copyOf(targetSubTypes);
        requireNames(targetTypes, "targetTypes must name one or more distinct types, never \"*\"");
        if (targetSubTypes != null) {
            requireNames(targetSubTypes, "targetSubTypes must list one or more distinct subtypes, never \"*\"");
        }
        if (fieldPath && sameSystem) {
            throw new IllegalArgumentException("fieldPath and sameSystem cannot both be true");
        }
        if (within != null && (within.isEmpty() || fieldPath || sameSystem)) {
            throw new IllegalArgumentException(
                "within must name another attribute, and cannot be used with fieldPath or sameSystem");
        }
        if (sameSystem != (wrongSystemCode != null)) {
            throw new IllegalArgumentException("wrongSystemCode is present exactly when sameSystem is true");
        }
    }

    /** A facet on {@code targetTypes} with the shared codes, {@link #UNRESOLVED_CODE} and
     *  {@link #WRONG_KIND_CODE}. */
    public static ReferenceFacet to(String... targetTypes) {
        return new ReferenceFacet(List.of(targetTypes), null, false, false, null, null);
    }

    private static void requireNames(List<String> names, String rule) {
        if (names.isEmpty() || Set.copyOf(names).size() != names.size()
                || names.contains("") || names.contains("*")) {
            throw new IllegalArgumentException(rule);
        }
    }

    /** A facet on {@code targetType} that raises {@code errorCode} — the shape the core object references use. */
    public static ReferenceFacet of(String targetType, String errorCode) {
        return new ReferenceFacet(List.of(targetType), null, false, false, errorCode, null);
    }
}

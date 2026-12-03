package com.metaobjects.validation;

import java.util.List;

/**
 * The reference facet ({@code spec/metamodel-definitions.md}, "The reference facet"): what a
 * reference attribute may point at. A provider definition carries it as {@code ref} on a
 * {@code type: "attr"} child; the spec reader lowers it onto the attribute's requirement, and the
 * loader enforces it with no code per provider. Mirrors the TS {@code ReferenceFacet} and the C#
 * {@code ReferenceFacet}.
 *
 * @param targetType      the type the value must resolve to. Never {@code *}.
 * @param targetSubTypes  the subtypes of {@code targetType} the value may resolve to; {@code null}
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
public record ReferenceFacet(String targetType, List<String> targetSubTypes, boolean fieldPath,
                             boolean sameSystem, String errorCode, String wrongSystemCode) {

    /** The code a facet with no {@code errorCode} raises when its value names no node. */
    public static final String UNRESOLVED_CODE = "ERR_REF_UNRESOLVED";

    /** The code a facet with no {@code errorCode} raises when its value names a node of the wrong kind. */
    public static final String WRONG_KIND_CODE = "ERR_REF_WRONG_KIND";

    public ReferenceFacet {
        targetSubTypes = targetSubTypes == null ? null : List.copyOf(targetSubTypes);
    }

    /** A facet on {@code targetType} that raises {@code errorCode} — the shape the core object references use. */
    public static ReferenceFacet of(String targetType, String errorCode) {
        return new ReferenceFacet(targetType, null, false, false, errorCode, null);
    }
}

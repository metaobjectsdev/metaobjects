package com.metaobjects.validation;

import com.metaobjects.MetaData;

import java.util.List;

/**
 * What one reference value names: the path to the target, or the wrong-kind node the untyped
 * lookup found instead, or neither. {@code overDrop} marks a {@code ..::} that climbs above the
 * root package. Mirrors the C# {@code ReferenceMatch}.
 *
 * @param path      the nodes the lookup walked, from the top-level owner to the target (the last
 *                  entry); {@code null} when nothing of the target type was found. A child
 *                  inherited through {@code extends} is reached through the node it was looked up
 *                  in, so the path is the address the value used, not the target's physical parents.
 * @param wrongKind a same-named node of another kind the untyped lookup found, or {@code null}
 * @param ambiguous nodes of two or more of the facet's listed types that share the name at the step
 *                  that finds the target: the value resolves to none of them; {@code null} otherwise
 * @param overDrop  the value's {@code ..::} climbs above the root package
 */
public record ReferenceMatch(List<MetaData> path, MetaData wrongKind, List<MetaData> ambiguous,
                             boolean overDrop) {

    static final ReferenceMatch NONE = new ReferenceMatch(null, null, null, false);

    public ReferenceMatch {
        path = path == null ? null : List.copyOf(path);
        ambiguous = ambiguous == null ? null : List.copyOf(ambiguous);
    }

    /** The node the value names, or {@code null}. */
    public MetaData target() {
        return path == null || path.isEmpty() ? null : path.get(path.size() - 1);
    }
}

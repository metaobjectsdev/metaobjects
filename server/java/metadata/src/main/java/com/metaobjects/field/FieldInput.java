package com.metaobjects.field;

import com.metaobjects.MetaData;
import com.metaobjects.identity.PrimaryIdentity;
import com.metaobjects.object.MetaObject;
import com.metaobjects.object.ProjectionMetaObject;

/**
 * Which fields take caller input on create and on update ({@code fixtures/field-input-conformance/}).
 *
 * <p>A field takes input only when the request accepts it. It takes none when it carries an
 * {@code origin.*}, is a generated primary key ({@code increment} / {@code uuid}), declares
 * {@code @autoSet}, declares {@code @mutability: "readOnly"}, or belongs to an
 * {@code object.projection}; a {@code @mutability: "writeOnce"} field or an assigned primary key
 * is open on {@link InputMode#CREATE} only.</p>
 */
public final class FieldInput {

    private FieldInput() {}

    /** True when {@code field} takes caller input in {@code mode}, using {@code field}'s parent as owner. */
    public static boolean takesInput(MetaField<?> field, InputMode mode) {
        MetaData parent = field.getParent();
        MetaObject owner = parent instanceof MetaObject mo ? mo : null;
        return takesInput(owner, field, mode);
    }

    /**
     * True when {@code field} takes caller input in {@code mode} in the context of {@code owner}
     * (pass {@code owner} when checking an inherited field on a subtype that may declare its own
     * {@code identity.primary} or projection kind).
     */
    public static boolean takesInput(MetaObject owner, MetaField<?> field, InputMode mode) {
        if (field == null || mode == null) {
            throw new IllegalArgumentException("field and mode must not be null");
        }
        if (owner != null && ProjectionMetaObject.SUBTYPE_PROJECTION.equals(owner.getSubType())) {
            return false;
        }
        // ADR-0039 own (category 4): origin.* never inherits (ADR-0029).
        if (field.isDerived()) {
            return false;
        }
        // ADR-0039: resolving — @autoSet and @mutability inherit through extends.
        if (field.hasMetaAttr(MetaField.ATTR_AUTO_SET)) {
            String autoSet = field.getMetaAttr(MetaField.ATTR_AUTO_SET).getValueAsString();
            if ("onCreate".equals(autoSet) || "onUpdate".equals(autoSet)) {
                return false;
            }
        }
        if (field.isReadOnlyMutability()) {
            return false;
        }
        if (mode == InputMode.UPDATE && field.isWriteOnceMutability()) {
            return false;
        }
        if (owner != null) {
            PrimaryIdentity primary = owner.getPrimaryIdentity();
            if (primary != null && primary.getFields().contains(field.getShortName())) {
                if (primary.hasAutoGeneration()) {
                    return false;
                }
                // An assigned primary key is supplied on create only; the URL names the row on update.
                if (mode == InputMode.UPDATE) {
                    return false;
                }
            }
        }
        return true;
    }
}

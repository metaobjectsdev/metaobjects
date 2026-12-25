package com.metaobjects.source;

import com.metaobjects.MetaData;
import com.metaobjects.field.MetaField;
import com.metaobjects.identity.MetaIdentity;
import com.metaobjects.identity.ReferenceIdentity;
import com.metaobjects.index.Index;
import com.metaobjects.io.util.IOUtil;
import com.metaobjects.object.MetaObject;
import com.metaobjects.validator.MetaValidator;

import java.util.ArrayList;
import java.util.Collections;
import java.util.IdentityHashMap;
import java.util.List;
import java.util.Set;

/**
 * Which entity's table an extending entity stores its rows in. Ported from
 * {@code typescript/packages/metadata/src/persistence/source/shared-table.ts}.
 *
 * <p>An entity that extends a stored entity and adds only a read-only source has no table of
 * its own: its rows are the base's rows, read through one more view. Repeating the base's
 * {@code source.rdb} says the same thing. Both spellings are one table with two objects on it.</p>
 */
public final class SharedTable {

    private SharedTable() {}

    /**
     * The entity whose table {@code obj} shares through {@code extends}, or {@code null} when it
     * owns its table, has none, or is part of a TPH hierarchy (whose base owns the single table by
     * its own rules). For a chain of extensions it is the entity at the top.
     *
     * <p>An extension that declares something the base's table would have to store (a field that is
     * not derived, a key, an index, an enforced reference, a validator), new or redeclared, does
     * not share it.</p>
     */
    public static MetaObject baseOf(MetaObject obj) {
        if (!isStoredEntityCandidate(obj)) return null;
        // Only an entity extending a concrete entity can share; check before reading any source.
        List<MetaObject> bases = new ArrayList<>();
        for (MetaData a = obj.getSuperData(); a != null; a = a.getSuperData()) {
            if (a instanceof MetaObject o && isStoredEntityCandidate(o)) bases.add(0, o);
        }
        if (bases.isEmpty() || obj.hasMetaAttr(MetaObject.ATTR_DISCRIMINATOR)) return null;
        String address = tableAddress(obj);
        if (address == null) return null;
        for (MetaObject base : bases) {
            if (address.equals(tableAddress(base))) return addsNothingStored(obj, base) ? base : null;
        }
        return null;
    }

    private static boolean isStoredEntityCandidate(MetaObject obj) {
        return MetaObject.SUBTYPE_ENTITY.equals(obj.getSubType()) && !IOUtil.isAbstract(obj);
    }

    private static String tableAddress(MetaObject obj) {
        // ADR-0039: resolving - the table may be the inherited one. Own sources come first, so an
        // entity that names another table is on that one; the refusal of two addresses stays with
        // the code that binds one (SourceResolution).
        return obj.getSources(true).stream()
            .filter(s -> s.isRdb() && MetaSource.ROLE_PRIMARY.equals(s.getRole()) && s.isWritable())
            .findFirst().map(SourceResolution::addressKey).orElse(null);
    }

    private static boolean addsNothingStored(MetaObject obj, MetaObject base) {
        // Only the inherited node itself is already stored: a redeclaration may shape the column
        // or constraint differently. By identity, because MetaData.equals ignores attribute values.
        Set<MetaData> inherited = Collections.newSetFromMap(new IdentityHashMap<>());
        inherited.addAll(storedNodes(base));
        return inherited.containsAll(storedNodes(obj));
    }

    /** What the table carries as a column, a key, an index, a foreign key or a check. */
    private static List<MetaData> storedNodes(MetaObject obj) {
        List<MetaData> out = new ArrayList<>();
        for (MetaField<?> f : obj.getMetaFields()) {
            if (!f.isDerived()) out.add(f);
        }
        for (MetaIdentity i : obj.getIdentities(true)) {
            // A logical-only reference is no constraint.
            if (i.hasMetaAttr(ReferenceIdentity.ATTR_ENFORCE)
                && Boolean.FALSE.equals(i.getMetaAttr(ReferenceIdentity.ATTR_ENFORCE).getValue())) continue;
            out.add(i);
        }
        out.addAll(obj.getChildren(Index.class, true));
        out.addAll(obj.getChildren(MetaValidator.class, true));
        return out;
    }
}

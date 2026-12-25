package com.metaobjects.source;

import com.metaobjects.MetaData;
import com.metaobjects.database.ColumnNaming;
import com.metaobjects.field.MetaField;
import com.metaobjects.identity.MetaIdentity;
import com.metaobjects.identity.ReferenceIdentity;
import com.metaobjects.index.Index;
import com.metaobjects.io.util.IOUtil;
import com.metaobjects.object.MetaObject;

import java.util.ArrayList;
import java.util.HashSet;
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
     * <p>An extension that adds something the base's table would have to store (a field that is
     * not derived, an index, an enforced reference) does not share it.</p>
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
        return storedFields(base).containsAll(storedFields(obj))
            && constraints(base).containsAll(constraints(obj));
    }

    private static Set<String> storedFields(MetaObject obj) {
        // By name and column: a field moved to another column is not stored in the base's table.
        Set<String> out = new HashSet<>();
        for (MetaField<?> f : obj.getMetaFields()) {
            if (!f.isDerived()) out.add(f.getName() + "|" + ColumnNaming.resolve(f));
        }
        return out;
    }

    /** What the table carries as a key, an index or a foreign key. */
    private static Set<String> constraints(MetaObject obj) {
        Set<String> out = new HashSet<>();
        for (MetaIdentity i : obj.getIdentities(true)) {
            // A logical-only reference is no constraint.
            if (i.hasMetaAttr(ReferenceIdentity.ATTR_ENFORCE)
                && Boolean.FALSE.equals(i.getMetaAttr(ReferenceIdentity.ATTR_ENFORCE).getValue())) continue;
            out.add(i.getType() + "|" + i.getSubType() + "|" + String.join("|", i.getFields()));
        }
        for (Index i : obj.getChildren(Index.class, true)) {
            out.add(i.getType() + "|" + i.getSubType() + "|" + String.join("|", i.getFields()));
        }
        return out;
    }
}

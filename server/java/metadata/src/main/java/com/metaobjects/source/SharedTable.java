package com.metaobjects.source;

import com.metaobjects.MetaData;
import com.metaobjects.database.CoreDBMetaDataProvider;
import com.metaobjects.field.EnumField;
import com.metaobjects.field.InetField;
import com.metaobjects.field.MetaField;
import com.metaobjects.identity.MetaIdentity;
import com.metaobjects.identity.PrimaryIdentity;
import com.metaobjects.identity.SecondaryIdentity;
import com.metaobjects.index.Index;
import com.metaobjects.io.util.IOUtil;
import com.metaobjects.object.MetaObject;
import com.metaobjects.relationship.MetaRelationship;
import com.metaobjects.validator.ComparisonValidator;
import com.metaobjects.validator.MetaValidator;
import com.metaobjects.validator.RegexValidator;
import com.metaobjects.validator.RequiredWhenValidator;

import java.util.ArrayList;
import java.util.Collections;
import java.util.IdentityHashMap;
import java.util.List;
import java.util.Objects;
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

    /**
     * The attributes that shape a column, a key, an index, a foreign key or a check. A redeclared
     * node may differ from the base's in any other attribute and still be the base's column. Every
     * port holds the same list ({@code fixtures/shared-table-conformance/}).
     */
    private static final List<String> STORAGE_ATTRS = List.of(
        MetaField.ATTR_COLUMN, MetaField.ATTR_DB_COLUMN_TYPE, MetaField.ATTR_DB_DEFAULT, MetaField.ATTR_DB_INDEXED,
        CoreDBMetaDataProvider.FLATTENED_COLUMN_PREFIX, MetaField.ATTR_DEFAULT, MetaField.ATTR_REQUIRED,
        MetaField.ATTR_MAX_LENGTH, MetaField.ATTR_PRECISION, MetaField.ATTR_SCALE, MetaField.ATTR_STORAGE,
        MetaField.ATTR_OBJECT_REF, MetaField.ATTR_VALUE_TYPE, EnumField.ATTR_VALUES, EnumField.ATTR_INT_VALUE_MAP,
        EnumField.ATTR_STRING_VALUE_MAP, CoreDBMetaDataProvider.LOCAL_TIME, InetField.ATTR_LENIENT,
        MetaField.ATTR_UNIQUE, MetaField.ATTR_AUTO_SET,
        // "fields" and "constraintName" are one name on identities, indexes and validators.
        MetaIdentity.ATTR_FIELDS, MetaIdentity.ATTR_CONSTRAINT_NAME, SecondaryIdentity.ATTR_EXPR,
        SecondaryIdentity.ATTR_WHERE, SecondaryIdentity.ATTR_ORDERS, SecondaryIdentity.ATTR_USING,
        MetaIdentity.ATTR_GENERATION, PrimaryIdentity.ATTR_SEQUENCE_NAME, PrimaryIdentity.ATTR_SEQUENCE_START,
        MetaIdentity.ATTR_REFERENCES, MetaIdentity.ATTR_ENFORCE,
        // A reference and a relationship name the foreign key's actions alike.
        MetaRelationship.ATTR_ON_DELETE, MetaRelationship.ATTR_ON_UPDATE,
        MetaValidator.ATTR_DB_CHECK, MetaValidator.ATTR_MIN, MetaValidator.ATTR_MAX, RegexValidator.ATTR_PATTERN,
        ComparisonValidator.ATTR_LEFT, ComparisonValidator.ATTR_OP, ComparisonValidator.ATTR_RIGHT,
        RequiredWhenValidator.ATTR_FIELD, RequiredWhenValidator.ATTR_WHEN, RequiredWhenValidator.ATTR_EQUALS,
        MetaValidator.ATTR_CONDITION);

    private SharedTable() {}

    /**
     * The entity whose table {@code obj} shares through {@code extends}, or {@code null} when it
     * owns its table, has none, or is part of a TPH hierarchy (whose base owns the single table by
     * its own rules). For a chain of extensions it is the entity at the top.
     *
     * <p>The extension must declare a read-only source of its own, and must store nothing the
     * base's table does not. It may redeclare an inherited field or constraint whose column or
     * constraint stays the base's, for example to give it a view.</p>
     */
    public static MetaObject baseOf(MetaObject obj) {
        if (!isStoredEntityCandidate(obj)) return null;
        // Only an entity extending a concrete entity can share; check before reading any source.
        List<MetaObject> bases = new ArrayList<>();
        for (MetaData a = obj.getSuperData(); a != null; a = a.getSuperData()) {
            if (a instanceof MetaObject o && isStoredEntityCandidate(o)) bases.add(0, o);
        }
        if (bases.isEmpty() || obj.hasMetaAttr(MetaObject.ATTR_DISCRIMINATOR)) return null;
        // ADR-0039 own read: the question is whether THIS entity declares a view. An inherited one
        // reads the base's rows as the base, so the two would be one object under two names.
        if (obj.getSources(false).stream().noneMatch(MetaSource::isReadOnly)) return null;
        String address = tableAddress(obj);
        if (address == null) return null;
        for (MetaObject base : bases) {
            if (address.equals(tableAddress(base))) return storesNothingElse(obj, base) ? base : null;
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

    private static boolean storesNothingElse(MetaObject obj, MetaObject base) {
        // ADR-0039: resolving - an inherited node is the base's own and differs in nothing. By
        // identity, because MetaData.equals ignores attribute values.
        List<MetaData> baseNodes = base.getChildren(MetaData.class, true);
        Set<MetaData> inherited = Collections.newSetFromMap(new IdentityHashMap<>());
        inherited.addAll(baseNodes);
        return obj.getChildren(MetaData.class, true).stream()
            .allMatch(n -> inherited.contains(n) || isStoredBy(n, baseNodes));
    }

    private static boolean isStoredBy(MetaData node, List<MetaData> baseNodes) {
        List<MetaData> same = baseNodes.stream().filter(b -> b.getType().equals(node.getType())).toList();
        // A validator may be unnamed, so it is matched by what it checks.
        if (node instanceof MetaValidator) return same.stream().anyMatch(b -> storesTheSame(node, b));
        MetaData counterpart = same.stream()
            .filter(b -> b.getShortName().equals(node.getShortName())).findFirst().orElse(null);
        if (counterpart == null) return !isStored(node);
        // A redeclared relationship always counts: its subtype alone decides a default delete action.
        if (!(node instanceof MetaRelationship) && !isStored(node) && !isStored(counterpart)) return true;
        return storesTheSame(node, counterpart)
            && isArray(node) == isArray(counterpart)
            && isDerived(node) == isDerived(counterpart)
            && sameValidators(node, counterpart);
    }

    /** A node the table carries as a column, a key, an index, a foreign key or a check. */
    private static boolean isStored(MetaData node) {
        if (node instanceof MetaField<?> f) return !f.isDerived();
        // A logical-only reference is no constraint.
        if (node instanceof MetaIdentity) return !Boolean.FALSE.equals(value(node, MetaIdentity.ATTR_ENFORCE));
        // Navigation only, unless it sets the foreign key's action.
        if (node instanceof MetaRelationship) {
            return node.hasMetaAttr(MetaRelationship.ATTR_ON_DELETE) || node.hasMetaAttr(MetaRelationship.ATTR_ON_UPDATE);
        }
        return node instanceof Index || node instanceof MetaValidator;
    }

    private static boolean isDerived(MetaData node) {
        return node instanceof MetaField<?> f && f.isDerived();
    }

    private static boolean isArray(MetaData node) {
        return node instanceof MetaField<?> f && f.isArrayType();
    }

    private static boolean storesTheSame(MetaData a, MetaData b) {
        return a.getSubType().equals(b.getSubType())
            && STORAGE_ATTRS.stream().allMatch(name -> Objects.equals(value(a, name), value(b, name)));
    }

    private static Object value(MetaData node, String name) {
        return node.hasMetaAttr(name) ? node.getMetaAttr(name).getValue() : null;
    }

    private static boolean sameValidators(MetaData a, MetaData b) {
        List<MetaValidator> xs = a.getChildren(MetaValidator.class, true);
        List<MetaValidator> ys = b.getChildren(MetaValidator.class, true);
        return xs.stream().allMatch(x -> ys.stream().anyMatch(y -> storesTheSame(x, y)))
            && ys.stream().allMatch(y -> xs.stream().anyMatch(x -> storesTheSame(x, y)));
    }
}

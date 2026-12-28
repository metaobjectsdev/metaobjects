package com.metaobjects.generator.util;

import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.loader.References;
import com.metaobjects.object.AppendOnly;
import com.metaobjects.object.MetaObject;
import com.metaobjects.relationship.MetaRelationship;
import com.metaobjects.reporting.ReportReadModel;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;

/**
 * Derived CRUD permission points (ADR-0066 Amendment 1), shared by the Java and Kotlin
 * {@code service} and {@code routes} generators under {@code api.guard: required}.
 *
 * <p>Engine, not emit: ejected copies of the Java or Kotlin generators continue calling these
 * helpers so every port agrees on permission names and on which packages emit a policy.</p>
 */
public final class CrudPermissions {

    public static final String VERB_LIST = "list";
    public static final String VERB_GET = "get";
    public static final String VERB_CREATE = "create";
    public static final String VERB_UPDATE = "update";
    public static final String VERB_DELETE = "delete";

    private static final List<String> ALL_VERBS = List.of(
            VERB_LIST, VERB_GET, VERB_CREATE, VERB_UPDATE, VERB_DELETE);

    private static final List<String> APPEND_ONLY_VERBS = List.of(
            VERB_LIST, VERB_GET, VERB_CREATE);

    private CrudPermissions() {
    }

    /**
     * The metadata package of {@code entity} ({@code ""} for the root package), unwrapping a
     * synthetic {@link ReportReadModel} back to its declared report node.
     */
    public static String effectivePackage(MetaObject entity) {
        MetaObject target = unwrap(entity);
        String pkg = References.effectivePackageOf(target);
        if (pkg.isEmpty() && target.getPackage() != null) pkg = target.getPackage();
        return pkg == null ? "" : pkg;
    }

    /**
     * The derived CRUD permission name for {@code entity} and {@code verb}:
     * {@code <package>.<Entity>.<verb>}, dropping {@code <package>.} when in the root package
     * (ADR-0066 Amendment 1 §2).
     */
    public static String permission(MetaObject entity, String verb) {
        MetaObject target = unwrap(entity);
        String pkg = effectivePackage(target);
        String path = target.getShortName() + "." + verb;
        return pkg.isEmpty() ? path : pkg + "." + path;
    }

    /**
     * The permission asked by an M:N traversal route ({@code GET /<source>/{id}/<relation>}):
     * the target entity's {@code list} permission ({@code <targetPackage>.<TargetEntity>.list}).
     */
    public static String m2mTargetListPermission(MetaObject source, String relationName) {
        for (MetaRelationship rel : source.getRelationships()) {
            if (!relationName.equals(rel.getShortName())) continue;
            MetaObject target = References.refTarget(rel, MetaRelationship.ATTR_OBJECT_REF);
            if (target != null) return permission(target, VERB_LIST);
        }
        throw new IllegalStateException("could not resolve M:N target for "
                + source.getName() + "." + relationName);
    }

    /**
     * Every metadata package that holds a REST-served object, mapped to the derived CRUD
     * permission names its generated controllers ask under {@code api.guard: required}
     * (sorted by package; permission names in declaration order).
     */
    public static Map<String, Set<String>> permissionsByPackage(MetaDataLoader loader) {
        Map<String, Set<String>> out = new TreeMap<>();
        for (MetaObject declared : loader.getMetaObjects()) {
            MetaObject entity = RestSurfaceGate.restShapeOf(declared);
            if (entity == null) continue;
            if (GeneratorUtil.isAbstract(entity)) continue;
            if (isTphSubtype(entity)) continue;
            if (!RestSurfaceGate.emitsRestSurface(entity)) continue;

            String pkg = effectivePackage(entity);
            Set<String> perms = out.computeIfAbsent(pkg, k -> new LinkedHashSet<>());
            if (RestSurfaceGate.isReadOnly(entity)) {
                perms.add(permission(entity, VERB_LIST));
                if (RestSurfaceGate.hasItemRoute(entity)) {
                    perms.add(permission(entity, VERB_GET));
                }
                continue;
            }
            boolean keyed = !RestSurfaceGate.hasCompositeKey(entity);
            List<MetaObject> subtypes = tphSubtypes(entity, loader);
            if (!subtypes.isEmpty()) {
                perms.add(permission(entity, VERB_LIST));
                if (keyed) {
                    perms.add(permission(entity, VERB_GET));
                    addM2mPermissions(entity, perms);
                }
                for (MetaObject st : subtypes) {
                    for (String verb : writableVerbs(st, loader, keyed)) perms.add(permission(st, verb));
                    if (keyed) addM2mPermissions(st, perms);
                }
            } else {
                for (String verb : writableVerbs(entity, loader, keyed)) perms.add(permission(entity, verb));
                if (keyed) addM2mPermissions(entity, perms);
            }
        }
        return out;
    }

    private static List<String> writableVerbs(MetaObject entity, MetaDataLoader loader, boolean keyed) {
        if (!keyed) return List.of(VERB_LIST, VERB_CREATE);
        return AppendOnly.isAppendOnly(entity, loader.getRoot()) ? APPEND_ONLY_VERBS : ALL_VERBS;
    }

    private static void addM2mPermissions(MetaObject source, Set<String> out) {
        for (MetaRelationship rel : source.getRelationships()) {
            if (!MetaRelationship.CARDINALITY_MANY.equals(rel.getCardinality())) continue;
            String through = rel.getThrough();
            if (through == null || through.isEmpty()) continue;
            MetaObject target = References.refTarget(rel, MetaRelationship.ATTR_OBJECT_REF);
            if (target != null) out.add(permission(target, VERB_LIST));
        }
    }

    private static MetaObject unwrap(MetaObject entity) {
        if (entity instanceof ReportReadModel r && r.report() != null) return r.report();
        return entity;
    }

    private static MetaObject discriminatorRoot(MetaObject obj) {
        for (MetaObject cursor = obj; cursor != null; cursor = cursor.getSuperObject()) {
            if (cursor.hasMetaAttr(MetaObject.ATTR_DISCRIMINATOR, false)) return cursor;
        }
        return null;
    }

    private static boolean isTphSubtype(MetaObject obj) {
        if (!obj.hasMetaAttr(MetaObject.ATTR_DISCRIMINATOR_VALUE, false)) return false;
        MetaObject root = discriminatorRoot(obj);
        return root != null && root != obj;
    }

    private static List<MetaObject> tphSubtypes(MetaObject base, MetaDataLoader loader) {
        if (!base.hasMetaAttr(MetaObject.ATTR_DISCRIMINATOR, false)) return List.of();
        String discField = base.getMetaAttr(MetaObject.ATTR_DISCRIMINATOR, false).getValueAsString();
        if (discField == null || discField.isEmpty()) return List.of();
        List<MetaObject> subtypes = new ArrayList<>();
        for (MetaObject obj : loader.getMetaObjects()) {
            if (obj == base) continue;
            if (!MetaObject.SUBTYPE_ENTITY.equals(obj.getSubType())) continue;
            if (GeneratorUtil.isAbstract(obj)) continue;
            if (!obj.hasMetaAttr(MetaObject.ATTR_DISCRIMINATOR_VALUE, false)) continue;
            String value = obj.getMetaAttr(MetaObject.ATTR_DISCRIMINATOR_VALUE, false).getValueAsString();
            if (value == null || value.isEmpty()) continue;
            boolean found = false;
            for (MetaObject cursor = obj.getSuperObject(); cursor != null; cursor = cursor.getSuperObject()) {
                if (cursor == base) { found = true; break; }
            }
            if (found) subtypes.add(obj);
        }
        subtypes.sort(Comparator.comparing(MetaObject::getName));
        return subtypes;
    }
}

package com.metaobjects.api;

import com.metaobjects.MetaData;
import com.metaobjects.MetaRoot;
import com.metaobjects.attr.MetaAttribute;
import com.metaobjects.config.ApiSettings;
import com.metaobjects.config.RulesSettings;
import com.metaobjects.database.ColumnNaming;
import com.metaobjects.field.MetaField;
import com.metaobjects.loader.References;
import com.metaobjects.object.MetaObject;
import com.metaobjects.origin.MetaOrigin;
import com.metaobjects.renames.RenamedFrom;
import com.metaobjects.requirement.RequirementCheck.Diagnostic;
import com.metaobjects.requirement.RequirementCheck.Severity;
import com.metaobjects.source.DocumentSource;
import com.metaobjects.source.MetaSource;
import com.metaobjects.source.SearchSource;

import java.util.ArrayList;
import java.util.IdentityHashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.Function;

/**
 * What a {@code @renamedFrom} entry (ADR-0076) means for the things MetaObjects cannot rename.
 *
 * <p>{@code meta migrate} renames the relational names: schemas, tables, views and columns.
 * Everything else an old name reaches outside the repo keeps it: a topic, a key inside stored
 * JSON, a permission somebody was granted. This check says so, once per entry, from the model
 * alone. It never fails a build.</p>
 *
 * <p>Java port of the TypeScript reference, {@code renames-check.ts}: the codes, paths and
 * message text are copied from it, and {@code fixtures/renamed-from-check-conformance/} holds
 * this port to it.</p>
 */
public final class RenamesCheck {

    private RenamesCheck() {}

    public static final String WARN_RENAMED_FROM_NOT_APPLIED = "WARN_RENAMED_FROM_NOT_APPLIED";
    public static final String WARN_RENAMED_FROM_STORED_JSON = "WARN_RENAMED_FROM_STORED_JSON";
    public static final String WARN_RENAMED_FROM_PERMISSION = "WARN_RENAMED_FROM_PERMISSION";

    /** The keys {@code meta migrate} renames, as {@code <type>.<attribute>} of a relational item. */
    private static final Set<String> MIGRATED_KEYS = Set.of(
        MetaField.TYPE_FIELD + "." + MetaField.ATTR_COLUMN,
        MetaSource.TYPE_SOURCE + "." + MetaSource.ATTR_TABLE,
        MetaSource.TYPE_SOURCE + "." + MetaSource.ATTR_VIEW);

    /** Stands for each of list, get, create, update and delete: one message for the five names. */
    private static final String EVERY_VERB = "<verb>";

    /** Every advisory for the model's {@code @renamedFrom} entries, in model order within each code. */
    public static List<Diagnostic> check(MetaRoot root, RulesSettings settings) {
        List<Diagnostic> out = new ArrayList<>();
        notApplied(root, out);
        storedJson(root, out);
        movedPermissions(root, settings, out);
        return out;
    }

    private static Diagnostic warn(String code, String path, String message) {
        return new Diagnostic(Severity.WARN, code, path, message);
    }

    /** {@code "a"}, or {@code "a" or "b"}: the old names of one entry, each written once. */
    private static String eitherOf(Iterable<String> names) {
        Set<String> distinct = new LinkedHashSet<>();
        for (String n : names) distinct.add("\"" + n + "\"");
        return String.join(" or ", distinct);
    }

    /** A node's address: its own when it has a name, else its owner's (a source is often unnamed). */
    private static String addressOf(MetaData node) {
        MetaData named = !RenamedFrom.isNamed(node) && node.getParent() != null ? node.getParent() : node;
        return String.join(".", RenamedFrom.presentNamePath(named));
    }

    // ------------------------------------------------------------------
    // A marked attribute whose store no tool here changes
    // ------------------------------------------------------------------

    private static void notApplied(MetaData node, List<Diagnostic> out) {
        for (RenamedFrom.Entry entry : RenamedFrom.entries(node)) {
            String key = entry.key();
            if (RenamedFrom.KEY_NAME.equals(key) || MIGRATED_KEYS.contains(node.getType() + "." + key)) continue;
            List<String> now = RenamedFrom.presentFullName(node, key);
            String kind = node.getType() + "." + node.getSubType();
            String article = "aeiou".indexOf(kind.charAt(0)) >= 0 ? "an" : "a";
            String address = addressOf(node);
            out.add(warn(WARN_RENAMED_FROM_NOT_APPLIED, address,
                address + " @" + key + " was renamed from "
                    + eitherOf(entry.oldNames().stream().map(n -> String.join(".", n)).toList())
                    + (now != null ? " to \"" + String.join(".", now) + "\"" : "") + ". "
                    + "MetaObjects has no tool that renames " + article + " " + kind + " @" + key
                    + ". Nothing was changed."));
        }
        // ADR-0039: own — an entry belongs to the node that declares it, and each is visited once.
        for (MetaData child : node.getChildren(MetaData.class, false)) {
            if (!(child instanceof MetaAttribute)) notApplied(child, out);
        }
    }

    // ------------------------------------------------------------------
    // Stored JSON and documents, keyed by field name
    // ------------------------------------------------------------------

    @SuppressWarnings("rawtypes")
    private static List<MetaField> fieldsOf(MetaData object) {
        // ADR-0039: resolving — an inherited field is stored under its name too.
        return object.getChildren(MetaField.class, true);
    }

    private static List<MetaSource> sourcesOf(MetaData object) {
        // ADR-0039: resolving — an inherited source stores the object too.
        return object.getChildren(MetaSource.class, true);
    }

    /** The value object a field holds, or {@code null} for a field that holds a plain value. */
    private static MetaData heldObject(MetaData field) {
        return References.refTarget(field, MetaField.ATTR_OBJECT_REF);
    }

    private static boolean isFlattened(MetaData field) {
        // ADR-0039: resolving — @storage may be inherited through `extends`.
        return field.hasMetaAttr(MetaField.ATTR_STORAGE) && com.metaobjects.field.ObjectField.STORAGE_FLATTENED
            .equals(field.getMetaAttr(MetaField.ATTR_STORAGE).getValueAsString());
    }

    /** A field an {@code origin} fills is read, never stored. */
    private static boolean isDerivedField(MetaData field) {
        return field.getChildren(MetaData.class, true).stream()
            .anyMatch(c -> MetaOrigin.TYPE_ORIGIN.equals(c.getType()));
    }

    /** {@code schema.table} of the one table an object is written to, or {@code null} when it has none. */
    private static String tableOf(List<MetaSource> sources) {
        for (MetaSource source : sources) {
            if (!source.isWritable() || !MetaSource.ROLE_PRIMARY.equals(source.getRole())) continue;
            List<String> table = RenamedFrom.presentFullName(source, MetaSource.ATTR_TABLE);
            return table == null ? null : String.join(".", table);
        }
        return null;
    }

    private static void keysIn(Map<MetaData, Set<String>> places, MetaData object, String place, Set<MetaData> seen) {
        if (!seen.add(object)) return;
        for (MetaField<?> field : fieldsOf(object)) {
            if (!RenamedFrom.formerSimpleNames(field).isEmpty()) {
                places.computeIfAbsent(field, f -> new LinkedHashSet<>()).add(place);
            }
            MetaData held = heldObject(field);
            if (held != null) keysIn(places, held, place, seen);
        }
    }

    private static Set<MetaData> identitySet() {
        return java.util.Collections.newSetFromMap(new IdentityHashMap<>());
    }

    private static void storedJson(MetaRoot root, List<Diagnostic> out) {
        // The renamed fields in the order they are met, each with every place that stores its name.
        Map<MetaData, Set<String>> places = new LinkedHashMap<>();
        for (MetaData object : root.getChildren(MetaData.class, true)) {
            if (!MetaObject.TYPE_OBJECT.equals(object.getType()) || Lifecycles.isAbstract(object)) continue;
            List<MetaSource> sources = sourcesOf(object);
            for (MetaSource s : sources) {
                String subType = s.getSubType();
                if (DocumentSource.SUBTYPE_DOCUMENT.equals(subType) || SearchSource.SUBTYPE_SEARCH.equals(subType)) {
                    keysIn(places, object, object.getName() + " (source." + subType + ")", identitySet());
                }
            }
            String table = tableOf(sources);
            if (table == null) continue;
            for (MetaField<?> field : fieldsOf(object)) {
                MetaData held = heldObject(field);
                if (held == null || isDerivedField(field)) continue;
                if (!isFlattened(field)) {
                    keysIn(places, held, table + "." + ColumnNaming.resolve(field), identitySet());
                    continue;
                }
                // Each member of a flattened object is a column of its own, which `meta migrate`
                // renames; only a member that itself holds an object is stored as JSON.
                for (MetaField<?> member : fieldsOf(held)) {
                    MetaData inner = heldObject(member);
                    if (inner == null) continue;
                    keysIn(places, inner, table + "." + ColumnNaming.resolveFlattened(field, member), identitySet());
                }
            }
        }

        places.forEach((field, at) -> {
            String address = addressOf(field);
            out.add(warn(WARN_RENAMED_FROM_STORED_JSON, address,
                address + " was renamed from " + eitherOf(RenamedFrom.formerSimpleNames(field)) + " to \""
                    + field.getShortName() + "\". What is already stored keeps the old key, in: "
                    + String.join(", ", at) + ". MetaObjects does not rewrite stored data; rewrite those keys yourself."));
        });
    }

    // ------------------------------------------------------------------
    // Permission names built from the names in the model
    // ------------------------------------------------------------------

    /** The names an item was known by before its rename, or its present one when it was not renamed. */
    private static List<String> before(List<String> former, String present) {
        return former.isEmpty() ? List.of(present) : former;
    }

    /** The permission names {@code owner} (a root-level item) gave before, for the paths under it. */
    private static List<String> formerPermissions(MetaData owner, Function<String, List<String>> paths, String now) {
        List<String> owners = RenamedFrom.oldNamesOf(owner, RenamedFrom.KEY_NAME).stream().map(n -> n.get(0)).toList();
        Set<String> names = new LinkedHashSet<>();
        for (String fqn : before(owners, RenamedFrom.presentNamePath(owner).get(0))) {
            int at = fqn.lastIndexOf(MetaData.PKG_SEPARATOR);
            String pkg = at < 0 ? "" : fqn.substring(0, at);
            String shortName = at < 0 ? fqn : fqn.substring(at + MetaData.PKG_SEPARATOR.length());
            for (String path : paths.apply(shortName)) names.add(pkg.isEmpty() ? path : pkg + "." + path);
        }
        names.remove(now);
        return new ArrayList<>(names);
    }

    private static void report(List<Diagnostic> out, String path, String now, List<String> former, String keep) {
        if (now == null || former.isEmpty()) return;
        out.add(warn(WARN_RENAMED_FROM_PERMISSION, path,
            path + " now asks for permission \"" + now + "\", which was " + eitherOf(former) + " before the rename. "
                + "Grant the new name to everybody who holds the old one" + keep + "."));
    }

    private static void movedPermissions(MetaRoot root, RulesSettings settings, List<Diagnostic> out) {
        String orDeclare = ", or keep the old one with @permission";

        for (MetaData op : RulesCheck.modelOperations(root)) {
            String now = RulesCheck.needsPermissionName(op) ? RulesCheck.operationPermission(op) : null;
            if (now == null || op.getParent() == null) continue;
            List<String> opNames = before(RenamedFrom.formerSimpleNames(op), op.getShortName());
            report(out, addressOf(op), now, formerPermissions(op.getParent(), name -> opNames, now), orDeclare);
        }

        List<MetaData> objects = new ArrayList<>();
        for (MetaData c : root.getChildren(MetaData.class, true)) {
            if (MetaObject.TYPE_OBJECT.equals(c.getType())) objects.add(c);
        }
        for (MetaData entity : objects) {
            if (!Lifecycles.isEntity(entity)) continue;
            for (MetaData t : RulesCheck.commandTransitions(root, settings, entity)) {
                String now = RulesCheck.needsPermissionName(t) ? RulesCheck.transitionCommandPermission(entity, t) : null;
                if (now == null) continue;
                List<String> transitions = before(RenamedFrom.formerSimpleNames(t), t.getShortName());
                Function<String, List<String>> paths =
                    name -> transitions.stream().map(n -> name + "." + n).toList();
                // Named by the concrete entity: a transition on a shared base gives each of them its own.
                List<String> at = RenamedFrom.presentNamePath(t);
                at.set(0, entity.getName());
                report(out, String.join(".", at), now, formerPermissions(entity, paths, now), orDeclare);
            }
        }

        if (root.getApiSettings().guard() != ApiSettings.Guard.REQUIRED) return;
        for (MetaData object : objects) {
            if (Lifecycles.isAbstract(object) || sourcesOf(object).stream().noneMatch(MetaSource::isRdb)) continue;
            Function<String, List<String>> verbs = name -> List.of(name + "." + EVERY_VERB);
            String now = RulesCheck.derivedPermissionName(object, verbs.apply(object.getShortName()).get(0));
            report(out, object.getName(), now, formerPermissions(object, verbs, now), "");
        }
    }
}

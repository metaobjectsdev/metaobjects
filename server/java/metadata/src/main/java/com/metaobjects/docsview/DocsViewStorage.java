package com.metaobjects.docsview;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonNull;
import com.google.gson.JsonObject;
import com.metaobjects.MetaData;
import com.metaobjects.database.ColumnNaming;
import com.metaobjects.database.PhysicalNaming;
import com.metaobjects.documentation.DocumentationConstants;
import com.metaobjects.field.MetaField;
import com.metaobjects.field.ObjectField;
import com.metaobjects.identity.MetaIdentity;
import com.metaobjects.identity.ReferenceIdentity;
import com.metaobjects.loader.References;
import com.metaobjects.object.MetaObject;
import com.metaobjects.origin.MetaOrigin;
import com.metaobjects.source.MetaSource;
import com.metaobjects.source.SharedTable;
import com.metaobjects.source.SourceResolution;
import com.metaobjects.validator.MetaValidator;
import com.metaobjects.validator.RequiredValidator;

import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.IdentityHashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.BiFunction;
import java.util.function.Function;

/**
 * The docs view's {@code storage} section: the tables and views the model declares, named by this
 * port's own naming helpers ({@code docs/features/docs-view.md}, "storage"). The Java port of
 * TypeScript's {@code buildStorage} ({@code docs-view/storage.ts}), held to the same bytes by
 * {@code fixtures/explorer-conformance/}.
 *
 * <p>MODEL-ONLY: a table per concrete object whose primary source is a writable, managed table
 * (abstract bases and sourceless values have none; a TPH subtype shares its base's table and adds
 * its own columns after the base's, nullable), a view per object whose primary source is a view.
 * The physical facts (SQL type, default, indexes, checks, constraint names, referential actions)
 * are {@code null} here; only the TypeScript run fills them.</p>
 */
final class DocsViewStorage {

    private DocsViewStorage() {}

    /** A column as the walk finds it, before its field link is attached. */
    private record RawColumn(String name, boolean nullable, String identity, String description) {
        RawColumn withNullable(boolean n) {
            return new RawColumn(name, n, identity, description);
        }
    }

    private record Mapped(MetaObject owner, MetaData field) {}

    /**
     * @param children the effective structural children of a node (the walk's own accessor)
     * @param node     the link to a top-level node
     * @param member   the link to a field as a member of its top-level owner, or null
     */
    static JsonObject build(MetaData root,
                            Function<MetaData, List<MetaData>> children,
                            Function<MetaData, JsonObject> node,
                            BiFunction<MetaData, MetaData, JsonObject> member) {
        return new Run(children, node, member).build(root);
    }

    private static final class Run {
        final Function<MetaData, List<MetaData>> kids;
        final Function<MetaData, JsonObject> node;
        final BiFunction<MetaData, MetaData, JsonObject> member;

        Run(Function<MetaData, List<MetaData>> kids, Function<MetaData, JsonObject> node,
            BiFunction<MetaData, MetaData, JsonObject> member) {
            this.kids = kids;
            this.node = node;
            this.member = member;
        }

        // ---- model reads -------------------------------------------------------------

        List<MetaField> fieldsOf(MetaObject obj) {
            List<MetaField> out = new ArrayList<>();
            for (MetaData c : kids.apply(obj)) if (c instanceof MetaField f) out.add(f);
            return out;
        }

        static String description(MetaData md) {
            if (!md.hasMetaAttr(DocumentationConstants.DOC_ATTR_DESCRIPTION)) return "";
            Object v = md.getMetaAttr(DocumentationConstants.DOC_ATTR_DESCRIPTION).getValue();
            return v instanceof String s ? s : "";
        }

        static String schemaOf(MetaSource source) {
            String s = source.getSchema();
            return s == null ? "" : s;
        }

        static boolean isRequired(MetaData field) {
            // ADR-0039: resolving, since @required and validator.required may be inherited via extends.
            if (field.hasMetaAttr(MetaField.ATTR_REQUIRED)
                && Boolean.TRUE.equals(field.getMetaAttr(MetaField.ATTR_REQUIRED).getValue())) return true;
            for (MetaData c : field.getChildren(MetaData.class, true)) {
                if (MetaValidator.TYPE_VALIDATOR.equals(c.getType())
                    && RequiredValidator.SUBTYPE_REQUIRED.equals(c.getSubType())) return true;
            }
            return false;
        }

        static boolean isDerived(MetaData field) {
            // ADR-0039 own (category 4): origin.* never inherits (ADR-0029).
            return !field.getChildren(MetaOrigin.class, false).isEmpty();
        }

        static boolean isAbstract(MetaData md) {
            return DocsView.isAbstract(md);
        }

        static boolean hasAttr(MetaData md, String name) {
            return md.hasMetaAttr(name);
        }

        /** The {@code @discriminator}-bearing ANCESTOR of {@code entity}, or null. */
        static MetaData discriminatorBase(MetaData entity) {
            Set<MetaData> seen = Collections.newSetFromMap(new IdentityHashMap<>());
            for (MetaData a = entity.hasSuperData() ? entity.getSuperData() : null;
                 a != null && seen.add(a); a = a.hasSuperData() ? a.getSuperData() : null) {
                // ADR-0039 sanctioned own: an explicit super-resolution walk reads each ancestor's own attr.
                if (a.hasMetaAttr(MetaObject.ATTR_DISCRIMINATOR, false)) return a;
            }
            return null;
        }

        static boolean isTphSubtype(MetaData entity) {
            return hasAttr(entity, MetaObject.ATTR_DISCRIMINATOR_VALUE) && discriminatorBase(entity) != null;
        }

        static List<MetaObject> tphConcreteSubtypes(MetaObject base, List<MetaObject> objects) {
            List<MetaObject> out = new ArrayList<>();
            if (!hasAttr(base, MetaObject.ATTR_DISCRIMINATOR)) return out;
            for (MetaObject o : objects) {
                if (!isAbstract(o) && hasAttr(o, MetaObject.ATTR_DISCRIMINATOR_VALUE) && discriminatorBase(o) == base) out.add(o);
            }
            return out;
        }

        static List<String> identityFields(MetaIdentity identity) {
            List<String> out = new ArrayList<>();
            for (String s : identity.getFields()) {
                String t = s.trim();
                if (!t.isEmpty()) out.add(t);
            }
            return out;
        }

        static String columnOf(MetaObject obj, String name) {
            MetaField<?> f = obj.findMetaField(name).orElse(null);
            return f != null ? ColumnNaming.resolve(f) : ColumnNaming.apply(name, PhysicalNaming.of(obj).columns());
        }

        static boolean isFlattened(MetaField<?> field) {
            return ObjectField.SUBTYPE_OBJECT.equals(field.getSubType())
                && hasAttr(field, MetaField.ATTR_STORAGE)
                && ObjectField.STORAGE_FLATTENED.equals(field.getMetaAttr(MetaField.ATTR_STORAGE).getValue());
        }

        static RawColumn rawColumn(MetaData field, boolean isPk, String generation, String name) {
            String identity = isPk && (MetaIdentity.GENERATION_INCREMENT.equals(generation)
                || MetaIdentity.GENERATION_UUID.equals(generation)) ? generation : "";
            return new RawColumn(name, !isPk && !isRequired(field), identity, description(field));
        }

        List<RawColumn> fieldColumns(MetaField<?> field, boolean isPk, String generation) {
            if (isFlattened(field)) {
                MetaObject target = References.refTarget(field, MetaField.ATTR_OBJECT_REF);
                List<RawColumn> out = new ArrayList<>();
                if (target == null) return out;
                for (MetaField<?> nested : fieldsOf(target)) {
                    out.add(rawColumn(nested, false, "", ColumnNaming.resolveFlattened(field, nested)));
                }
                return out;
            }
            return List.of(rawColumn(field, isPk, generation, ColumnNaming.resolve(field)));
        }

        /** The referenced key's columns: an explicit dotted tail on {@code @references}, else the
         *  target's primary identity (its first field), else {@code id}. */
        static List<String> targetColumns(MetaData ref, MetaObject target) {
            String tail = "";
            if (ref.hasMetaAttr(ReferenceIdentity.ATTR_REFERENCES)) {
                Object raw = ref.getMetaAttr(ReferenceIdentity.ATTR_REFERENCES).getValue();
                if (raw instanceof String s) tail = References.splitChildTail(s).tail();
            }
            List<String> names = new ArrayList<>();
            for (String s : (tail.startsWith(".") ? tail.substring(1) : tail).split(",")) {
                String t = s.trim();
                if (!t.isEmpty()) names.add(t);
            }
            if (names.isEmpty()) {
                MetaIdentity identity = target.getPrimaryIdentity();
                List<String> pk = identity != null ? identityFields(identity) : List.of();
                names = List.of(pk.isEmpty() ? "id" : pk.get(0));
            }
            List<String> out = new ArrayList<>();
            for (String n : names) out.add(columnOf(target, n));
            return out;
        }

        static boolean isRef(MetaData c) {
            return MetaIdentity.TYPE_IDENTITY.equals(c.getType()) && ReferenceIdentity.SUBTYPE_REFERENCE.equals(c.getSubType());
        }

        JsonArray foreignKeys(MetaObject entity, List<MetaObject> objects, Map<MetaData, String> tableOf) {
            List<Map.Entry<MetaObject, MetaData>> refs = new ArrayList<>();
            for (MetaData c : entity.getChildren(MetaData.class, true)) if (isRef(c)) refs.add(Map.entry(entity, c));
            if (hasAttr(entity, MetaObject.ATTR_DISCRIMINATOR)) {
                Set<String> baseNames = new HashSet<>();
                for (Map.Entry<MetaObject, MetaData> e : refs) baseNames.add(e.getValue().getName());
                for (MetaObject sub : tphConcreteSubtypes(entity, objects)) {
                    for (MetaData c : sub.getChildren(MetaData.class, true)) {
                        if (isRef(c) && !baseNames.contains(c.getName())) refs.add(Map.entry(sub, c));
                    }
                }
            }
            JsonArray fks = new JsonArray();
            Set<String> seen = new HashSet<>();
            for (Map.Entry<MetaObject, MetaData> e : refs) {
                MetaObject holder = e.getKey();
                MetaData ref = e.getValue();
                // A logical-only reference is no constraint.
                if (ref.hasMetaAttr(ReferenceIdentity.ATTR_ENFORCE)
                    && Boolean.FALSE.equals(ref.getMetaAttr(ReferenceIdentity.ATTR_ENFORCE).getValue())) continue;
                MetaObject target = References.refTarget(ref, ReferenceIdentity.ATTR_REFERENCES);
                if (target == null) continue;
                String refTable = tableOf.get(target);
                if (refTable == null || refTable.isEmpty()) continue;
                List<String> names = identityFields((MetaIdentity) ref);
                if (names.isEmpty()) continue;
                List<String> columns = new ArrayList<>();
                for (String n : names) columns.add(columnOf(holder, n));
                List<String> refColumns = targetColumns(ref, target);
                // Two subtypes may declare the same column: one constraint.
                String sig = refTable + "\0" + String.join("\0", columns) + "\1" + String.join("\0", refColumns);
                if (!seen.add(sig)) continue;
                JsonObject fk = new JsonObject();
                fk.add("columns", strings(columns));
                fk.addProperty("refTable", refTable);
                fk.add("refColumns", strings(refColumns));
                fk.add("name", JsonNull.INSTANCE);
                fk.add("onDelete", JsonNull.INSTANCE);
                fk.add("onUpdate", JsonNull.INSTANCE);
                fks.add(fk);
            }
            return fks;
        }

        static String key(String name, String schema) {
            return schema.isEmpty() ? name : schema + "." + name;
        }

        static JsonArray strings(List<String> items) {
            JsonArray a = new JsonArray();
            for (String s : items) a.add(s);
            return a;
        }

        // ---- the section -------------------------------------------------------------

        JsonObject build(MetaData root) {
            List<MetaObject> objects = new ArrayList<>();
            for (MetaData c : kids.apply(root)) if (c instanceof MetaObject o) objects.add(o);

            // Pass 1: which objects own a table, and which are only a foreign-key target.
            List<Map.Entry<MetaObject, MetaSource>> entities = new ArrayList<>();
            List<Map.Entry<MetaObject, MetaSource>> targetOnly = new ArrayList<>();
            // An object whose rows are in another object's table, paired with that object: a TPH
            // subtype, or an extension that adds only a view.
            List<Map.Entry<MetaObject, MetaData>> sharers = new ArrayList<>();
            for (MetaObject obj : objects) {
                MetaData base = discriminatorBase(obj);
                if (base != null && (isAbstract(obj) || isTphSubtype(obj))) {
                    sharers.add(Map.entry(obj, base));
                    continue;
                }
                if (isAbstract(obj)) continue;
                MetaObject shared = SharedTable.baseOf(obj);
                if (shared != null) {
                    sharers.add(Map.entry(obj, shared));
                    continue;
                }
                boolean writable = false;
                for (MetaSource s : obj.getSources(true)) if (s.isWritable()) writable = true;
                if (!writable) continue;
                MetaSource source = SourceResolution.primaryRdbSource(obj);
                if (source == null) continue;
                // ADR-0039 sanctioned own: @unmanaged is read off the object's OWN writable source.
                MetaSource own = null;
                for (MetaSource s : obj.getSources(false)) {
                    if (s.isWritable()) { own = s; break; }
                }
                if (own != null && own.isUnmanaged()) {
                    targetOnly.add(Map.entry(obj, source));
                    continue;
                }
                entities.add(Map.entry(obj, source));
            }
            Map<MetaData, String> tableOf = new IdentityHashMap<>();
            for (Map.Entry<MetaObject, MetaSource> e : entities) tableOf.put(e.getKey(), e.getValue().getPhysicalName());
            for (Map.Entry<MetaObject, MetaSource> e : targetOnly) tableOf.put(e.getKey(), e.getValue().getPhysicalName());
            for (Map.Entry<MetaObject, MetaData> m : sharers) {
                String name = tableOf.get(m.getValue());
                if (name != null && !tableOf.containsKey(m.getKey())) tableOf.put(m.getKey(), name);
            }

            // Every object at each storage key, in declaration order.
            Map<String, List<MetaObject>> atKey = new LinkedHashMap<>();
            for (MetaObject obj : objects) {
                MetaSource source = SourceResolution.primaryRdbSource(obj);
                if (source == null) continue;
                atKey.computeIfAbsent(key(source.getPhysicalName(), schemaOf(source)), k -> new ArrayList<>()).add(obj);
            }

            List<JsonObject> tables = new ArrayList<>();
            Set<String> keys = new HashSet<>();
            for (Map.Entry<MetaObject, MetaSource> e : entities) {
                MetaObject entity = e.getKey();
                MetaSource source = e.getValue();
                MetaIdentity identity = entity.getPrimaryIdentity();
                List<String> pkNames = identity != null ? identityFields(identity) : List.of();
                String generation = "";
                if (identity != null && identity.hasMetaAttr(MetaIdentity.ATTR_GENERATION)
                    && identity.getMetaAttr(MetaIdentity.ATTR_GENERATION).getValue() instanceof String g) generation = g;
                List<RawColumn> raw = new ArrayList<>();
                for (MetaField<?> field : fieldsOf(entity)) {
                    if (isDerived(field)) continue;
                    boolean isPk = pkNames.contains(field.getName());
                    raw.addAll(fieldColumns(field, isPk, isPk ? generation : ""));
                }
                if (hasAttr(entity, MetaObject.ATTR_DISCRIMINATOR)) {
                    Set<String> existing = new HashSet<>();
                    for (RawColumn c : raw) existing.add(c.name());
                    Set<String> baseFields = new HashSet<>();
                    for (MetaField<?> f : fieldsOf(entity)) baseFields.add(f.getName());
                    for (MetaObject sub : tphConcreteSubtypes(entity, objects)) {
                        for (MetaField<?> field : fieldsOf(sub)) {
                            if (baseFields.contains(field.getName()) || isDerived(field)) continue;
                            RawColumn col = rawColumn(field, false, "", ColumnNaming.resolve(field));
                            if (existing.contains(col.name())) continue;
                            // A row of any other subtype stores NULL here.
                            raw.add(col.withNullable(true));
                            existing.add(col.name());
                        }
                    }
                }
                String schema = schemaOf(source);
                String k = key(source.getPhysicalName(), schema);
                Map<String, Mapped> mapping = fieldMap(atKey.get(k));
                JsonArray columns = new JsonArray();
                for (RawColumn c : raw) {
                    Mapped m = mapping.get(c.name());
                    JsonObject col = new JsonObject();
                    col.addProperty("name", c.name());
                    col.add("field", m == null ? JsonNull.INSTANCE : orNull(member.apply(m.owner(), m.field())));
                    col.addProperty("nullable", c.nullable());
                    col.addProperty("identity", c.identity());
                    col.addProperty("description", c.description());
                    col.add("sqlType", JsonNull.INSTANCE);
                    col.add("default", JsonNull.INSTANCE);
                    columns.add(col);
                }
                List<String> pk = new ArrayList<>();
                for (String n : pkNames) pk.add(columnOf(entity, n));
                JsonObject table = new JsonObject();
                table.addProperty("name", source.getPhysicalName());
                table.addProperty("schema", schema);
                table.add("declaredBy", node.apply(entity));
                table.add("objects", concreteLinks(atKey.get(k)));
                table.addProperty("description", description(entity));
                table.add("primaryKey", strings(pk));
                table.add("columns", columns);
                table.add("foreignKeys", foreignKeys(entity, objects, tableOf));
                table.add("indexes", JsonNull.INSTANCE);
                table.add("checks", JsonNull.INSTANCE);
                tables.add(table);
                keys.add(k);
            }

            List<JsonObject> views = new ArrayList<>();
            for (MetaObject obj : objects) {
                if (isAbstract(obj)) continue;
                MetaSource source = SourceResolution.primaryRdbSource(obj);
                if (source == null || !MetaSource.KIND_VIEW.equals(source.getEffectiveKind())) continue;
                String schema = schemaOf(source);
                String k = key(source.getPhysicalName(), schema);
                if (!keys.add(k)) continue;
                JsonArray columns = new JsonArray();
                for (Map.Entry<String, Mapped> c : fieldMap(atKey.get(k)).entrySet()) {
                    JsonObject col = new JsonObject();
                    col.addProperty("name", c.getKey());
                    col.add("field", orNull(member.apply(c.getValue().owner(), c.getValue().field())));
                    columns.add(col);
                }
                JsonObject view = new JsonObject();
                view.addProperty("name", source.getPhysicalName());
                view.addProperty("schema", schema);
                view.add("declaredBy", node.apply(obj));
                view.add("objects", concreteLinks(atKey.get(k)));
                view.add("columns", columns);
                views.add(view);
            }

            tables.sort((a, b) -> a.get("name").getAsString().compareTo(b.get("name").getAsString()));
            views.sort((a, b) -> a.get("name").getAsString().compareTo(b.get("name").getAsString()));
            JsonObject storage = new JsonObject();
            storage.addProperty("physical", false);
            storage.addProperty("dialect", "");
            storage.add("tables", array(tables));
            storage.add("views", array(views));
            return storage;
        }

        /** The column to declaring field map of a storage key (first writer wins on a shared table). */
        Map<String, Mapped> fieldMap(List<MetaObject> atKey) {
            Map<String, Mapped> map = new LinkedHashMap<>();
            if (atKey == null) return map;
            for (MetaObject obj : atKey) {
                for (MetaField<?> field : fieldsOf(obj)) {
                    map.putIfAbsent(ColumnNaming.resolve(field), new Mapped(obj, field));
                }
            }
            return map;
        }

        JsonArray concreteLinks(List<MetaObject> atKey) {
            JsonArray out = new JsonArray();
            if (atKey != null) for (MetaObject o : atKey) if (!isAbstract(o)) out.add(node.apply(o));
            return out;
        }

        static JsonElement orNull(JsonObject o) {
            return o == null ? JsonNull.INSTANCE : o;
        }

        static JsonArray array(List<JsonObject> items) {
            JsonArray a = new JsonArray();
            for (JsonObject o : items) a.add(o);
            return a;
        }
    }
}

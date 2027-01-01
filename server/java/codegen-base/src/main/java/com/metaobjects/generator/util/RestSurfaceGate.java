package com.metaobjects.generator.util;

import com.metaobjects.MetaData;
import com.metaobjects.field.EnumField;
import com.metaobjects.field.MetaField;
import com.metaobjects.field.StringField;
import com.metaobjects.generator.ModelWalk;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.loader.References;
import com.metaobjects.identity.MetaIdentity;
import com.metaobjects.identity.PrimaryIdentity;
import com.metaobjects.identity.ReferenceIdentity;
import com.metaobjects.layout.DataGridLayout;
import com.metaobjects.layout.MetaLayout;
import com.metaobjects.object.MetaObject;
import com.metaobjects.relationship.MetaRelationship;
import com.metaobjects.relationship.RelationshipReferences;
import com.metaobjects.reporting.ReportReadModel;
import com.metaobjects.reporting.ReportShape;
import com.metaobjects.source.MetaSource;
import com.metaobjects.source.RdbSource;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * THE predicate deciding which objects get a generated REST surface, shared by every
 * JVM generator that emits one.
 *
 * <p>A "REST surface" is a TRIO — the controller, the consumer-seam repository
 * interface it delegates to, and the filter allowlist its list handler reads. The three
 * must pick the same objects or the emitted tree does not compile: the controller NAMES
 * the other two. That is not a style preference, it is the failure mode — Java's three
 * generators each carried a verbatim copy of this predicate, and Kotlin carried a fifth.
 * Widening one and forgetting another produces an emitted controller importing an
 * allowlist nothing generated, and {@code generate} still exits 0.</p>
 *
 * <p><b>Two shapes qualify.</b> A WRITABLE object ({@code object.entity} over a
 * {@code @kind: table} source, or a write-through entity owning both a table and a
 * replica view) gets the full CRUD surface. A READ-ONLY {@code object.projection} over a
 * view / materializedView source gets a read-only surface — reads served, every write
 * verb answering {@code 405 {"error": "method_not_allowed"}} (F22). Everything else —
 * abstract objects, {@code object.value}, sourceless projections, and the proc /
 * table-function kinds that have no controller story on the JVM — gets nothing.</p>
 *
 * <p><b>A third, since FR-044 Plan 3.</b> A SERVED {@code object.report}
 * ({@link #isServedReport}: its read source is {@code @kind: view}) gets the read-only
 * surface too, keyless: the list, the collection {@code 405}, and no item route. A report
 * declares no fields, so a generator never emits from the declared node — it emits from
 * {@link #restShapeOf}, the report's read model, which carries one field per derived
 * column. Every generator loop asks {@code restShapeOf} FIRST and skips on {@code null};
 * that one call is what keeps a report that is not served inert.</p>
 *
 * <p>Lives beside {@link RouteNaming} and for the same reason: two hand-maintained
 * copies of a rule, with nothing tying them together, is exactly what let that one go
 * stale across the JVM ports.</p>
 */
public final class RestSurfaceGate {

    private RestSurfaceGate() { /* no instances */ }

    /**
     * First {@link RdbSource} child of {@code obj}, or {@code null} when absent.
     * OWN children, and ORDER-DEPENDENT — which is why the write-through arm of
     * {@link #emitsRestSurface(MetaObject)} asks {@link MetaObject#isWriteThrough()}
     * rather than reading this source's kind (a write-through object may declare its
     * replica view first).
     */
    public static RdbSource firstRdbSource(MetaObject obj) {
        for (MetaData child : obj.getChildren()) {
            if (child instanceof RdbSource) return (RdbSource) child;
        }
        return null;
    }

    /**
     * True iff the controller / repository / filter-allowlist trio emits for {@code obj}.
     * Use {@link #isReadOnly(MetaObject)} to choose WHICH surface to emit.
     */
    public static boolean emitsRestSurface(MetaObject obj) {
        if (GeneratorUtil.isAbstract(obj)) return false;
        if (isWritable(obj)) return true;
        return isReadOnly(obj);
    }

    /**
     * True iff {@code obj} gets the WRITABLE (full CRUD) surface: a concrete
     * {@code object.entity} whose first {@code source.rdb} is {@code @kind: table}, or a
     * write-through entity (owning both a writable table and a read-only replica view,
     * in either declaration order).
     *
     * <p>Extracted verbatim from the three generators' former copies — the semantics
     * here are unchanged, so no object that used to get a controller stops getting one.</p>
     */
    public static boolean isWritable(MetaObject obj) {
        if (!MetaObject.SUBTYPE_ENTITY.equals(obj.getSubType())) return false;
        if (GeneratorUtil.isAbstract(obj)) return false;
        RdbSource sourceRdb = firstRdbSource(obj);
        if (sourceRdb == null) return false;
        return obj.isWriteThrough() || MetaSource.KIND_TABLE.equals(sourceRdb.getEffectiveKind());
    }

    /**
     * True iff {@code obj} gets the READ-ONLY surface (F22): a concrete
     * {@code object.projection} whose sources are ALL view / materializedView.
     *
     * <p>Restricted to those two kinds rather than to {@link MetaSource#isReadOnly()},
     * which also covers {@code storedProc} and {@code tableFunction}. Those have no
     * controller story on the JVM — a proc is invoked, not listed and filtered — and
     * admitting them here would mount a REST collection over something no repository
     * method can page.</p>
     *
     * <p>A write-through entity is NOT read-only: it owns a writable table too, and
     * {@link #isWritable(MetaObject)} has already claimed it. A SOURCELESS projection
     * (#248) has no backing store, generates nothing and is excluded by the
     * "at least one view source" requirement.</p>
     */
    public static boolean isReadOnly(MetaObject obj) {
        // FR-044: a served report (the declared node or its read model) is read-only and
        // keyless. Any other report has no surface at all.
        if (isServedReport(obj)) return true;
        if (!MetaObject.SUBTYPE_PROJECTION.equals(obj.getSubType())) return false;
        if (GeneratorUtil.isAbstract(obj)) return false;
        boolean anyView = false;
        // ADR-0039: RESOLVING (includeParentData=true) — a projection that inherits its
        // source through `extends` is backed by exactly the same store as one declaring it.
        for (MetaSource src : obj.getSources(true)) {
            if (!src.isRdb()) continue;
            String kind = src.getEffectiveKind();
            if (MetaSource.KIND_VIEW.equals(kind) || MetaSource.KIND_MATERIALIZED_VIEW.equals(kind)) {
                anyView = true;
            } else {
                return false;
            }
        }
        return anyView;
    }

    /**
     * Table A (FR-044 Plan 3): true iff {@code obj} is a SERVED report — a non-abstract
     * {@code object.report} whose read source ({@link ReportShape#readSource}: its own
     * read-only source with {@code @role: primary}, else its first own read-only source) is
     * {@code @kind: view}. Answers the same for the declared report and for its
     * {@link ReportReadModel}.
     *
     * <p>A sourceless report is not served, and neither is one over a
     * {@code materializedView}, {@code storedProc} or {@code tableFunction}: the lowering
     * skips those kinds, so no relation with the derived columns is promised.</p>
     */
    public static boolean isServedReport(MetaObject obj) {
        if (obj == null || !MetaObject.SUBTYPE_REPORT.equals(obj.getSubType())) return false;
        // A read model answers for the report it was built from (it has no parent, so its
        // own abstract flag and sources are a copy; the declared node is the authority).
        MetaObject declared = obj instanceof ReportReadModel && ((ReportReadModel) obj).report() != null
                ? ((ReportReadModel) obj).report() : obj;
        if (GeneratorUtil.isAbstract(declared)) return false;
        MetaSource source = ReportShape.readSource(declared);
        return source != null && MetaSource.KIND_VIEW.equals(source.getEffectiveKind());
    }

    /**
     * The object a REST-surface generator emits for {@code obj}: the report's read model
     * for a served report, {@code null} for any other report, {@code obj} itself otherwise.
     *
     * <p>Every generator that emits part of the REST surface (DTO, repository, filter
     * allowlist, controller, api docs) maps each loaded object through this before any
     * other test and skips on {@code null}. The read model keeps the report's name and
     * package, so the emitted names and paths are the report's; it carries one ordinary
     * {@code field.*} per derived column and no identity, so the existing read-only emit
     * path produces the keyless surface with no report branch of its own. Passing a read
     * model returns it unchanged.</p>
     *
     * @throws com.metaobjects.MetaDataException naming the report, when a derived field is
     *         typed by a {@code field.object} (the read model refuses it), so {@code gen}
     *         stops rather than emitting a row it cannot bind
     */
    public static MetaObject restShapeOf(MetaObject obj) {
        // FR-023: an object a metadata dependency owns is that project's to serve. Every caller is
        // an emission loop, so this one test keeps the whole REST tier off an imported object.
        if (GeneratorUtil.isImported(obj)) return null;
        if (obj == null || !MetaObject.SUBTYPE_REPORT.equals(obj.getSubType())) return obj;
        return isServedReport(obj) ? ReportReadModel.of(obj) : null;
    }

    /**
     * True iff {@code obj} is addressable by a single-column primary key, i.e. its REST
     * surface carries the {@code /{id}} item routes at all.
     *
     * <p>Only the read-only surface asks: a projection's identity is OPTIONAL
     * (ADR-0028), and a keyless one mounts no item GET — so it must refuse no item
     * write either, or it would advertise an address the port never serves. The writable
     * surface has always emitted item routes unconditionally and is untouched.</p>
     */
    public static boolean hasItemRoute(MetaObject obj) {
        // ADR-0039: resolving — a projection's `identity.primary` typically EXTENDS the
        // base entity's, and an own-only read would miss an inherited one entirely.
        return primaryKeyFields(obj).size() == 1;
    }

    /** Primary-key field names of {@code obj} (resolving through {@code extends}), or empty. */
    public static List<String> primaryKeyFields(MetaObject obj) {
        if (obj == null) return List.of();
        for (MetaIdentity identity : obj.getIdentities(true)) {
            if (identity.isPrimary()) {
                return identity.getFields() != null ? identity.getFields() : List.of();
            }
        }
        return List.of();
    }

    /** True iff {@code obj} declares or inherits a composite (multi-column) primary key. */
    public static boolean hasCompositeKey(MetaObject obj) {
        return primaryKeyFields(obj).size() > 1;
    }

    /**
     * True iff {@code obj} is a record whose store MetaObjects does not manage: a concrete
     * object with a primary identity and no relational ({@code source.rdb}) source, declared or
     * inherited (a MongoDB collection, a Cassandra table, a Neo4j node, a remote API). It gets NO REST
     * surface (#248 — no controller or repository), but it keeps its wire contract, because
     * the identity makes it addressable: the DTO, a {@code <E>Patch} and the filter allowlist
     * for the endpoint its adopter writes. Nothing generated references those, so the trio
     * rule in the class comment is not at stake.
     *
     * <p>Keyed on the identity rather than the object subtype (#248): ADR-0028 forbids a
     * value object any identity. The projection exclusion is ADR-0028's own rule — a
     * projection is read-only because of its subtype. Mirrors TypeScript's
     * {@code isSourcelessEntity} and Python's {@code is_sourceless_entity}. A
     * {@code source.document} or {@code source.search} does not count: no generator writes from
     * one yet, so an object whose only sources are those keeps the sourceless output.</p>
     */
    public static boolean isSourcelessEntity(MetaObject obj) {
        if (GeneratorUtil.isAbstract(obj)) return false;
        if (MetaObject.SUBTYPE_PROJECTION.equals(obj.getSubType())) return false;
        boolean identified = false;
        // ADR-0039: resolving — an identity or a source inherited through `extends` counts.
        for (MetaIdentity identity : obj.getIdentities(true)) {
            if (identity.isPrimary()) { identified = true; break; }
        }
        return identified && obj.getSources(true).stream().noneMatch(MetaSource::isRdb);
    }

    /**
     * The names of the generated classes that are a create or update request body: every entity
     * with a generated write route ({@link #isWritable}, or a TPH subtype folded into a writable
     * base), and every value object reachable from one through its {@code @objectRef} members,
     * transitively.
     *
     * <p>Only these classes are marked to DROP an undeclared key. A stored-proc argument class, a
     * response parser's decode target, a prompt payload or a read-only projection is not a request
     * body, so it keeps the host mapper's own strictness: a model reply carrying an extra key must
     * still be refused where the host refuses it.</p>
     */
    public static Set<String> requestBodyShapes(MetaDataLoader loader) {
        Set<String> names = new HashSet<>();
        Deque<MetaObject> pending = new ArrayDeque<>();
        for (MetaObject obj : GeneratorUtil.ownMetaObjects(loader)) {
            if (isWritable(obj) || isFoldedIntoWritableBase(obj)) {
                if (names.add(obj.getName())) pending.add(obj);
            }
        }
        while (!pending.isEmpty()) {
            for (MetaField field : pending.poll().getMetaFields()) {
                MetaObject target = ModelWalk.objectRefTarget(field);
                if (target != null && names.add(target.getName())) pending.add(target);
            }
        }
        return names;
    }

    /**
     * The field names of {@code entity} that generated screens filter by without a
     * {@code @filterable} mark (admitted with {@code eq} and {@code in} only): the single-field
     * primary key and each reference field that a to-many relationship of another entity points
     * back through. Entities only; projections, reports and value objects get none.
     */
    public static Set<String> requestKeyFieldNames(MetaObject entity, MetaDataLoader loader) {
        Set<String> names = new LinkedHashSet<>();
        if (entity == null || !MetaObject.SUBTYPE_ENTITY.equals(entity.getSubType())) return names;
        PrimaryIdentity pk = entity.getPrimaryIdentity();
        if (pk != null && pk.getFields() != null && pk.getFields().size() == 1) {
            names.add(pk.getFields().get(0));
        }
        if (loader == null) return names;
        for (MetaObject source : loader.getMetaObjects()) {
            for (MetaRelationship rel : source.getRelationships()) {
                if (!MetaRelationship.CARDINALITY_MANY.equals(rel.getCardinality())) continue;
                String through = rel.getThrough();
                if (through != null && !through.isEmpty()) continue;
                if (References.refTarget(rel, MetaRelationship.ATTR_OBJECT_REF) != entity) continue;
                String backRef = resolveInverseFkField(source, rel, entity);
                if (backRef != null) names.add(backRef);
            }
        }
        return names;
    }

    /**
     * The suffix of the filter-rules constant a TPH subtype route reads: empty when the route has
     * the base route's request keys and no field of the hierarchy is renamed, so it reads the
     * base's constant.
     */
    public static String routeRulesSuffix(MetaObject base, MetaObject subtype, String discriminatorValue,
                                          MetaDataLoader loader) {
        // A hierarchy that renames a field gives each subtype route rules in its own words.
        if (hierarchyRenames(base, loader)) return "_" + discriminatorValue;
        if (requestKeyFieldNames(subtype, loader).equals(requestKeyFieldNames(base, loader))) return "";
        return "_" + discriminatorValue;
    }

    /** Whether any field of {@code entity} has a JSON name ({@code @jsonName}) that is not its model name. */
    public static boolean renames(MetaObject entity) {
        for (MetaField<?> f : entity.getMetaFields()) {
            if (!f.getJsonName().equals(f.getName())) return true;
        }
        return false;
    }

    /** Whether the TPH hierarchy under {@code base} renames a field anywhere; false when it is no hierarchy. */
    public static boolean hierarchyRenames(MetaObject base, MetaDataLoader loader) {
        List<MetaObject> subtypes = tphSubtypes(base, loader);
        return !subtypes.isEmpty() && (renames(base) || subtypes.stream().anyMatch(RestSurfaceGate::renames));
    }

    /**
     * Whether a controller of {@code entity} sends a row with a renamed field: its own, one of its
     * hierarchy, or one of an object a relationship of them leads to.
     */
    public static boolean sendsRenamedRows(MetaObject entity, MetaDataLoader loader) {
        List<MetaObject> sources = new ArrayList<>(tphSubtypes(entity, loader));
        sources.add(entity);
        for (MetaObject source : sources) {
            if (renames(source)) return true;
            for (com.metaobjects.relationship.MetaRelationship rel : source.getRelationships()) {
                MetaObject target = com.metaobjects.loader.References.refTarget(
                    rel, com.metaobjects.relationship.MetaRelationship.ATTR_OBJECT_REF);
                if (target != null && (renames(target) || hierarchyRenames(target, loader))) return true;
            }
        }
        return false;
    }

    /**
     * The query words the whole-table route of {@code base} refuses, each with the discriminator
     * values of the subtypes that have it. A word is clear only when it names the same field in
     * every subtype that has it, and the repository, which is asked by model name, can tell that
     * field apart. Only a hierarchy that renames a field has any.
     */
    public static Map<String, List<String>> unclearWords(MetaObject base, MetaDataLoader loader) {
        if (!hierarchyRenames(base, loader)) return Map.of();
        List<MetaObject> subtypes = tphSubtypes(base, loader);
        Map<String, Set<String>> modelsOfWord = new LinkedHashMap<>();
        Map<String, Set<String>> wordsOfModel = new LinkedHashMap<>();
        for (MetaObject st : subtypes) {
            for (MetaField<?> f : st.getMetaFields()) {
                modelsOfWord.computeIfAbsent(f.getJsonName(), k -> new LinkedHashSet<>()).add(f.getName());
                wordsOfModel.computeIfAbsent(f.getName(), k -> new LinkedHashSet<>()).add(f.getJsonName());
            }
        }
        Map<String, List<String>> out = new LinkedHashMap<>();
        for (MetaObject st : subtypes) {
            String value = st.getMetaAttr(MetaObject.ATTR_DISCRIMINATOR_VALUE, false).getValueAsString();
            for (MetaField<?> f : st.getMetaFields()) {
                if (modelsOfWord.get(f.getJsonName()).size() == 1 && wordsOfModel.get(f.getName()).size() == 1) continue;
                List<String> values = out.computeIfAbsent(f.getJsonName(), k -> new ArrayList<>());
                if (!values.contains(value)) values.add(value);
            }
        }
        return out;
    }

    /** What the whole-table route at {@code path} answers for a word only its subtype routes take. */
    public static String unclearWordMessage(String word, String path, List<String> discriminatorValues) {
        List<String> routes = new ArrayList<>();
        for (String value : discriminatorValues) routes.add(path + "/" + value.toLowerCase(Locale.ROOT));
        return "\"" + word + "\" names a different field in each subtype here: ask " + String.join(" or ", routes);
    }

    /** The concrete TPH subtypes of {@code base}, by name; empty when it is not a discriminator base. */
    private static List<MetaObject> tphSubtypes(MetaObject base, MetaDataLoader loader) {
        List<MetaObject> out = new ArrayList<>();
        // ADR-0039: @discriminator and @discriminatorValue are declaration-layer markers, read own-only.
        if (!base.hasMetaAttr(MetaObject.ATTR_DISCRIMINATOR, false)) return out;
        for (MetaObject obj : loader.getMetaObjects()) {
            if (obj == base || GeneratorUtil.isAbstract(obj)
                || !obj.hasMetaAttr(MetaObject.ATTR_DISCRIMINATOR_VALUE, false)) continue;
            for (MetaObject up = obj.getSuperObject(); up != null; up = up.getSuperObject()) {
                if (up != base) continue;
                out.add(obj);
                break;
            }
        }
        out.sort(java.util.Comparator.comparing(MetaObject::getName));
        return out;
    }

    /** Restrict a field's filter operators to the request-key band ({@code eq} and {@code in} only). */
    public static Set<String> requestKeyOps(Set<String> ops) {
        Set<String> out = new LinkedHashSet<>();
        for (String op : ops) {
            if ("eq".equals(op) || "in".equals(op)) out.add(op);
        }
        return out;
    }

    private static String resolveInverseFkField(MetaObject source, MetaRelationship rel, MetaObject target) {
        List<MetaObject> lineage = new ArrayList<>();
        for (MetaObject cur = source; cur != null && !lineage.contains(cur); cur = cur.getSuperObject()) {
            lineage.add(cur);
        }
        List<ReferenceIdentity> candidates = new ArrayList<>();
        for (MetaIdentity id : target.getIdentities()) {
            if (!(id instanceof ReferenceIdentity ref)) continue;
            if (ref.getFields() == null || ref.getFields().size() != 1) continue;
            MetaData refObj = References.refTarget(ref, MetaIdentity.ATTR_REFERENCES);
            if (refObj instanceof MetaObject mo && lineage.contains(mo)) candidates.add(ref);
        }
        if (candidates.isEmpty()) return null;
        if (candidates.size() == 1) return candidates.get(0).getFields().get(0);

        String sourceRefField = rel.getSourceRefField();
        if (sourceRefField != null && !sourceRefField.isEmpty()) {
            for (ReferenceIdentity ref : candidates) {
                if (sourceRefField.equals(ref.getFields().get(0))) return ref.getFields().get(0);
            }
        }

        String wanted = rel.getShortName().toLowerCase(Locale.ROOT);
        List<ReferenceIdentity> paired = new ArrayList<>();
        for (ReferenceIdentity ref : candidates) {
            if (RelationshipReferences.referencePairingKeys(ref).contains(wanted)) paired.add(ref);
        }
        if (paired.size() == 1) return paired.get(0).getFields().get(0);

        for (ReferenceIdentity ref : candidates) {
            if (References.refTarget(ref, MetaIdentity.ATTR_REFERENCES) == source) return ref.getFields().get(0);
        }
        return candidates.get(0).getFields().get(0);
    }

    /** True iff {@code field} is a scalar text column eligible for {@code @textSortCase} sorting. */
    public static boolean isTextSortField(MetaField<?> field) {
        if (field.isArrayType()) return false;
        if (field instanceof StringField) {
            if (field.hasMetaAttr("dbColumnType", true)) {
                String dbType = field.getMetaAttr("dbColumnType", true).getValueAsString();
                if ("uuid".equals(dbType) || "jsonb".equals(dbType)) return false;
            }
            return true;
        }
        if ("uri".equals(field.getSubType())) return true;
        if (field instanceof EnumField) {
            return !field.hasMetaAttr("intValueMap", true);
        }
        return false;
    }

    /** Distinct {@code @textSortCase} modes declared on {@code layout.dataGrid} children of {@code entity}. */
    public static List<String> declaredEntityTextSortCases(MetaObject entity) {
        boolean insensitive = false;
        boolean sensitive = false;
        for (MetaLayout layout : entity.getChildren(MetaLayout.class)) {
            if (!DataGridLayout.SUBTYPE_DATA_GRID.equals(layout.getSubType())) continue;
            if (!layout.hasMetaAttr(DataGridLayout.ATTR_TEXT_SORT_CASE)) continue;
            String mode = layout.getMetaAttr(DataGridLayout.ATTR_TEXT_SORT_CASE).getValueAsString();
            if ("insensitive".equals(mode)) insensitive = true;
            else if ("sensitive".equals(mode)) sensitive = true;
        }
        List<String> out = new ArrayList<>(2);
        if (insensitive) out.add("insensitive");
        if (sensitive) out.add("sensitive");
        return out;
    }

    private static boolean isFoldedIntoWritableBase(MetaObject obj) {
        if (!obj.hasMetaAttr(MetaObject.ATTR_DISCRIMINATOR_VALUE, false)) return false;
        for (MetaObject cursor = obj.getSuperObject(); cursor != null; cursor = cursor.getSuperObject()) {
            if (isWritable(cursor)) return true;
        }
        return false;
    }
}

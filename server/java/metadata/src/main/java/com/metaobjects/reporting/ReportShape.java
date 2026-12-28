/*
 * Copyright 2026 Doug Mealing LLC dba Meta Objects
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */
package com.metaobjects.reporting;

import com.metaobjects.MetaData;
import com.metaobjects.MetaDataException;
import com.metaobjects.MetaRoot;
import com.metaobjects.field.BooleanField;
import com.metaobjects.field.CurrencyField;
import com.metaobjects.field.DateField;
import com.metaobjects.field.DecimalField;
import com.metaobjects.field.DoubleField;
import com.metaobjects.field.FloatField;
import com.metaobjects.field.IntegerField;
import com.metaobjects.field.LongField;
import com.metaobjects.field.MetaField;
import com.metaobjects.field.TimestampField;
import com.metaobjects.identity.MetaIdentity;
import com.metaobjects.identity.PrimaryIdentity;
import com.metaobjects.identity.ReferenceIdentity;
import com.metaobjects.loader.References;
import com.metaobjects.loader.ValidationPhase;
import com.metaobjects.object.MetaObject;
import com.metaobjects.relationship.MetaRelationship;
import com.metaobjects.relationship.RelationshipReferences;
import com.metaobjects.reporting.ReportAccessors.ReportDimensionItem;
import com.metaobjects.source.MetaSource;
import com.metaobjects.validator.RequiredValidator;

import java.util.ArrayList;
import java.util.Collections;
import java.util.IdentityHashMap;
import java.util.List;
import java.util.Set;

/**
 * A report's derived fields (FR-044, contract Table B): the read shape of an
 * {@code object.report}, which declares no fields of its own. One field per
 * {@code @dimensions} item in listed order, then one per {@code @measures} item in
 * listed order. {@code required} follows Table C of
 * {@code docs/superpowers/plans/2026-10-09-fr-044-zero-rows-and-measure-defaults.md}, which
 * amends Table B for a report with {@code @spine} and a measure with {@code @default}.
 *
 * <p>The single definition in the JVM ports — the Kotlin generators consume this class
 * rather than restating the table. Rule-for-rule the TypeScript {@code report-shape.ts};
 * gated by {@code fixtures/persistence-conformance/report-shapes.json}, which every port
 * byte-matches. Every read is RESOLVING (ADR-0039) unless a comment says otherwise.</p>
 *
 * <p>Pure metadata: nothing here touches a database, emits SQL (ADR-0015) or mutates the
 * loaded tree.</p>
 */
public final class ReportShape {

    /** Whether a derived field comes from a dimension or from a measure. */
    public enum Role {
        DIMENSION("dimension"),
        MEASURE("measure");

        private final String wireName;

        Role(String wireName) {
            this.wireName = wireName;
        }

        /** The role as the shapes artifact spells it. */
        public String wireName() {
            return wireName;
        }
    }

    /**
     * One derived field.
     *
     * @param name       the derived field name: the dimension name, {@code <dimension><Grain>}
     *                   for a time dimension, or the measure name. The physical column is the
     *                   naming strategy applied to THIS name; an {@code @column} on the
     *                   {@code @of} field is never inherited
     * @param role       dimension or measure
     * @param subType    a field subtype name ({@code long}, {@code decimal}, {@code date}, …)
     * @param required   whether the column can never be null
     * @param typeSource the {@code @of} field whose type-shaping attrs the derived field
     *                   carries ({@code @currency}, {@code @values}, {@code @intValueMap},
     *                   {@code @maxLength}, {@code @precision}, {@code @scale},
     *                   {@code @localTime}, {@code @objectRef}, {@code @storage},
     *                   {@code @dbColumnType} and array-ness), or {@code null} when it carries none
     * @param dimension  the dimension node, for a dimension field; else {@code null}
     * @param grain      the time grain, for a time dimension; else {@code null}
     * @param measure    the measure node, for a measure field; else {@code null}
     */
    public record Field(String name, Role role, String subType, boolean required, MetaField<?> typeSource,
                        MetaDimension dimension, String grain, MetaMeasure measure) {

        /**
         * {@code <resolution key of the entity that DECLARES the type source>.<field name>},
         * or {@code null} without a type source. The form the shapes artifact records.
         */
        public String typeSourceKey() {
            if (typeSource == null) return null;
            // The parent of a field is the object that declares it — for a field the
            // @of entity inherits through extends, that is the base, not the @of entity.
            MetaData owner = typeSource.getParent();
            if (owner == null) {
                throw new MetaDataException("field '" + typeSource.getName() + "' has no owning entity.");
            }
            return owner.getName() + SEP + typeSource.getName();
        }
    }

    /** The member separator of an {@code Entity.field} reference. */
    private static final String SEP = ".";

    /** The package separator of a qualified entity name. */
    private static final String PKG_SEP = MetaData.PKG_SEPARATOR;

    private static final Set<String> SUM_LONG = Set.of(IntegerField.SUBTYPE_INT, LongField.SUBTYPE_LONG);
    private static final Set<String> FLOATING = Set.of(DoubleField.SUBTYPE_DOUBLE, FloatField.SUBTYPE_FLOAT);

    private final MetaObject report;
    private final MetaObject from;
    private final MetaRoot root;
    private final List<Field> fields;

    private ReportShape(MetaObject report, MetaObject from, MetaRoot root, List<Field> fields) {
        this.report = report;
        this.from = from;
        this.root = root;
        this.fields = Collections.unmodifiableList(fields);
    }

    /** The {@code object.report} node this shape was derived from. */
    public MetaObject report() {
        return report;
    }

    /** The {@code @from} entity. */
    public MetaObject from() {
        return from;
    }

    /** The derived fields, dimensions then measures, each in listed order. */
    public List<Field> fields() {
        return fields;
    }

    /**
     * The entity a derived field's {@code @of} field is READ from, by the rule that derived
     * the field ({@link #resolveFieldRef}): the {@code @from} entity for a measure or a
     * dimension without {@code @via}, and the entity the {@code @of} reference names for a
     * dimension with {@code @via} — resolved in the package of the entity the {@code @via}
     * reaches (the terminal), not the declaring entity's package (D1). {@code null} when that
     * entity does not resolve, which a shape derived from a loaded model cannot reach.
     *
     * <p>It is the entity whose generated artifacts describe the field (a Kotlin enum class,
     * say), which for an inherited field is not the object that declares it.</p>
     */
    public MetaObject ofEntity(Field field) {
        MetaDimension dim = field.dimension();
        String via = dim == null ? null : dim.getVia();
        if (via == null) return from;
        MetaObject terminal = reportingViaTerminal(via, memberOwner(dim, from), from, root);
        return terminal == null ? null : resolveFieldRefEntity(dim.getOf(), terminal, root);
    }

    /**
     * The physical name of the view the report is read from, or {@code null} when the
     * report declares no read-only source (Table A: not lowered, not served).
     */
    public String viewName() {
        MetaSource source = readSource(report);
        return source == null ? null : source.getPhysicalName();
    }

    /**
     * The source a report is READ from: its own read-only source with {@code @role: primary},
     * else its first own read-only source; {@code null} when it declares none.
     *
     * <p>This is the rule that NAMES the lowered view in the TypeScript toolchain
     * ({@code viewName} / {@code projectionViewSource}). It is restated here because no port
     * but TypeScript lowers a report; the two must stay the same rule, or a runtime reads a
     * relation the lowering did not create. For every model that loads, the primary branch
     * fires (a report whose sources include no primary is refused at load); the fallback
     * covers a tree built in code.</p>
     */
    public static MetaSource readSource(MetaObject report) {
        MetaSource first = null;
        // ADR-0039: own — source classification reads the sources the report declares
        // ITSELF (getSources(false)), exactly as the lowering does. A report inherits no source.
        for (MetaSource source : report.getSources(false)) {
            if (!source.isReadOnly()) continue;
            if (MetaSource.ROLE_PRIMARY.equals(source.getRole())) return source;
            if (first == null) first = source;
        }
        return first;
    }

    /**
     * Table B for a report attached to a loaded model; the root is found from the report.
     *
     * @throws MetaDataException naming the report, when it is not under a root or a
     *                           reference does not resolve
     */
    public static ReportShape of(MetaObject report) {
        return of(report, rootOf(report));
    }

    /**
     * Table B, with Table C's {@code required}.
     *
     * @param report an {@code object.report}
     * @param root   the model its references resolve in
     * @throws MetaDataException naming the report, when a reference does not resolve (a
     *                           report that passed the loader's reporting validation always resolves)
     */
    public static ReportShape of(MetaObject report, MetaRoot root) {
        String fromName = ReportAccessors.reportFrom(report);
        if (fromName == null) throw unresolved(report, "@from");
        MetaObject from = ValidationPhase.resolveRootObject(root, fromName, packageOf(report));
        if (from == null) throw unresolved(report, "@from '" + fromName + "'");

        List<String> spine = reportSpineHops(report, from, root);
        List<Field> fields = new ArrayList<>();
        for (ReportDimensionItem item : ReportAccessors.reportDimensionItems(report)) {
            fields.add(dimensionField(item, from, root, report, spine));
        }
        for (String item : ReportAccessors.reportMeasureNames(report)) {
            fields.add(measureField(item, from, root, report));
        }
        return new ReportShape(report, from, root, fields);
    }

    /**
     * The entity that DECLARES a dimension or measure reached through {@code from}: the
     * member's parent, which is {@code from} itself or an entity {@code from} extends. A bare
     * entity name inside the member ({@code @of}, {@code @via}) resolves in THIS entity's
     * package, exactly as the loader's reporting validation resolves it
     * ({@code pkgOf(ctx.declaring())}), never in {@code from}'s package or the report's.
     */
    public static MetaData memberOwner(MetaData member, MetaObject from) {
        MetaData parent = member.getParent();
        return parent != null ? parent : from;
    }

    /**
     * Resolve a dimension's or measure's {@code Entity.field} reference to the field node,
     * or {@code null}. The ONE rule, the same as the loader's (reporting validation D1 / M1)
     * and as the TypeScript {@code resolveReportingFieldRef}:
     *
     * <ol>
     *   <li>The reference is {@code Entity.field} or, for a member of a value object stored
     *       flattened, {@code Entity.field.member} (FR-044 R12). A package qualifier uses
     *       {@code ::} and holds no dot, so the entity half ends at the first dot after the
     *       last {@code ::}.
     *       The entity half resolves relative to the package of {@code declaring}, the
     *       entity that declares the member ({@link #memberOwner}; ADR-0042).</li>
     *   <li>With {@code host} (a measure, or a dimension without {@code @via}: the reference
     *       is about the {@code @from} entity's own rows) the named entity must be
     *       {@code host} or an entity it extends, and the field is read from {@code host},
     *       so a field {@code host} redeclares wins.</li>
     *   <li>Without {@code host} ({@code null}: a dimension with {@code @via}) the field is
     *       read from the named entity.</li>
     * </ol>
     */
    public static MetaField<?> resolveFieldRef(String ref, MetaData declaring, MetaRoot root, MetaObject host) {
        MetaObject named = resolveFieldRefEntity(ref, declaring, root);
        if (named == null) return null;
        if (host != null && !isSelfOrAncestor(named, host)) return null;
        String[] path = ref.substring(ownerEnd(ref) + SEP.length()).split(java.util.regex.Pattern.quote(SEP), -1);
        if (path.length > 2) return null;
        MetaField<?> field = fieldNamed(host != null ? host : named, path[0]);
        if (field == null || path.length == 1) return field;
        return flattenedMemberOf(field, path[1]);
    }

    /** A field of {@code obj} by name (ADR-0039: resolving, so a field inherited through extends is found). */
    private static MetaField<?> fieldNamed(MetaObject obj, String name) {
        for (MetaField<?> f : obj.getMetaFields()) {
            if (name.equals(f.getName())) return f;
        }
        return null;
    }

    /**
     * FR-044 R12: member {@code name} of the value object a flattened {@code field.object}
     * embeds (resolving, so an inherited member counts). {@code null} when the field is not
     * flattened, names no value object, or the value object has no such member.
     */
    public static MetaField<?> flattenedMemberOf(MetaField<?> embedding, String name) {
        if (!isFlattenedField(embedding)) return null;
        MetaObject valueObject = References.refTarget(embedding, MetaObject.ATTR_OBJECT_REF);
        return valueObject == null ? null : fieldNamed(valueObject, name);
    }

    /** True for a {@code field.object} whose {@code @storage} is {@code flattened} (ADR-0039: resolving). */
    public static boolean isFlattenedField(MetaData field) {
        if (!com.metaobjects.field.ObjectField.SUBTYPE_OBJECT.equals(field.getSubType())
                || !field.hasMetaAttr(com.metaobjects.field.ObjectField.ATTR_STORAGE)) return false;
        return com.metaobjects.field.ObjectField.STORAGE_FLATTENED.equals(
                field.getMetaAttr(com.metaobjects.field.ObjectField.ATTR_STORAGE).getValue());
    }

    /** Index of the dot that ends a reference's entity half: the first dot after the last {@code ::}. */
    private static int ownerEnd(String ref) {
        int lastSep = ref.lastIndexOf(PKG_SEP);
        return ref.indexOf(SEP, lastSep == -1 ? 0 : lastSep + PKG_SEP.length());
    }

    /**
     * The entity an {@code Entity.field} reference NAMES, or {@code null}: the entity half
     * of {@link #resolveFieldRef}, resolved relative to the package of {@code declaring}
     * (the entity that declares the dimension or measure carrying the reference). It is the
     * entity the reference is written against, which for an inherited field is not the
     * object that declares it.
     */
    public static MetaObject resolveFieldRefEntity(String ref, MetaData declaring, MetaRoot root) {
        if (ref == null) return null;
        int dot = ownerEnd(ref);
        if (dot <= 0) return null;
        return ValidationPhase.resolveRootObject(root, ref.substring(0, dot), packageOf(declaring));
    }

    /**
     * The hop names of a dimension's {@code @via} ({@code Owner.hop[.hop...]}), read as the
     * loader reads it (reporting validation rule D2): {@code Owner} resolves in the package of
     * {@code declaring} ({@link #memberOwner}) and must be {@code from} or an entity
     * {@code from} extends. The walk itself then starts AT {@code from}, whichever of the two
     * {@code Owner} named. {@code null} when the reference has no owner, no hop, or an owner
     * that is not {@code from} or an ancestor of it.
     */
    public static List<String> reportingViaHops(String via, MetaData declaring, MetaObject from, MetaRoot root) {
        // The owner ends at the first `.` after the last `::` (a package qualifier has no `.`).
        int lastSep = via.lastIndexOf(PKG_SEP);
        int segStart = lastSep == -1 ? 0 : lastSep + PKG_SEP.length();
        int dot = via.indexOf(SEP, segStart);
        if (dot <= segStart) return null;
        List<String> hops = List.of(via.substring(dot + SEP.length()).split(java.util.regex.Pattern.quote(SEP), -1));
        for (String h : hops) {
            if (h.isEmpty()) return null;
        }
        MetaObject owner = ValidationPhase.resolveRootObject(root, via.substring(0, dot), packageOf(declaring));
        if (owner == null || !isSelfOrAncestor(owner, from)) return null;
        return hops;
    }

    /**
     * The hop names of a report's {@code @spine} ({@code Owner.hop[.hop...]}), read as
     * {@link #reportingViaHops} reads a {@code @via}, the owner resolving in {@code @from}'s
     * package (loader rule R8): Owner must be {@code @from} or an entity it extends, so a
     * bare name means {@code @from}'s package even when the report lives in another one.
     * {@code null} when the report declares no {@code @spine}.
     *
     * @throws MetaDataException naming the report, when a declared {@code @spine} does not
     *                           resolve (a report that passed the loader's reporting validation
     *                           always resolves): reading it as "no spine" would claim a column
     *                           non-null that a spine row with no facts leaves null
     */
    public static List<String> reportSpineHops(MetaObject report, MetaObject from, MetaRoot root) {
        String spine = ReportAccessors.reportSpine(report);
        if (spine == null) return null;
        List<String> hops = reportingViaHops(spine, from, from, root);
        if (hops == null) throw unresolved(report, "@spine '" + spine + "'");
        return hops;
    }

    /** True when {@code field} is one of the {@code @fields} of {@code entity}'s {@code identity.primary}. */
    private static boolean isPrimaryKeyField(MetaObject entity, MetaField<?> field) {
        // ADR-0039: resolving — an identity.primary (and its @fields) inherited from an
        // abstract base counts (getPrimaryIdentity and getFields both read through extends).
        PrimaryIdentity pk = entity.getPrimaryIdentity();
        return pk != null && pk.getFields().contains(field.getName());
    }

    /**
     * True when every hop of {@code hops}, walked from {@code from}, is a belongs-to hop over a
     * required foreign key: the hops the view's LEFT OUTER join is guaranteed a match on (every
     * join is LEFT OUTER; an enforced reference means it never nulls the column either). The
     * reference is held by the entity the hop leaves, is enforced, every one of its FK fields
     * exists and is effectively required, its target hides no rows ({@link #hidesRows}), and
     * every earlier hop matches too. A hop that does not resolve, an ambiguous reference or a
     * has-many hop does not.
     */
    private static boolean viaJoinsInner(List<String> hops, MetaObject from, MetaRoot root) {
        MetaObject current = from;
        for (String hopName : hops) {
            // ADR-0039: resolving getRelationships()/getIdentities(), so an inherited hop is found.
            MetaRelationship rel = null;
            for (MetaRelationship r : current.getRelationships()) {
                if (hopName.equals(r.getShortName())) { rel = r; break; }
            }
            ReferenceIdentity refNode = null;
            if (rel == null) {
                for (MetaIdentity id : current.getIdentities()) {
                    if (id instanceof ReferenceIdentity && hopName.equals(id.getShortName())) {
                        refNode = (ReferenceIdentity) id;
                        break;
                    }
                }
            }
            MetaObject target = rel != null
                    ? References.refTarget(rel, MetaRelationship.ATTR_OBJECT_REF)
                    : refNode != null ? References.refTarget(refNode, MetaIdentity.ATTR_REFERENCES) : null;
            if (target == null) return false;

            // The reference the hop crosses, as the lowering resolves it. A has-many hop, whose FK
            // sits on the child, matches none of the current entity's own references.
            ReferenceIdentity reference = refNode != null
                    ? refNode
                    : RelationshipReferences.resolveRelationshipReference(
                            current, rel.getShortName(), target, rel.getSourceRefField());
            if (reference == null || !reference.isEnforced() || reference.getFields().isEmpty()) return false;
            for (String fkName : reference.getFields()) {
                MetaField<?> fk = current.findMetaField(fkName).orElse(null);
                if (fk == null || !isRequiredField(fk)) return false;
            }
            if (hidesRows(target)) return false;
            current = target;
        }
        return true;
    }

    /**
     * True when a join onto {@code obj} carries a row scope of its own: a TPH subtype, or an
     * abstract level beneath a TPH base (both scoped by the discriminator), whose FK may name a
     * sibling's row. The model has no soft-delete or query-filter vocabulary, so this is the only
     * row-hiding scope.
     */
    private static boolean hidesRows(MetaObject obj) {
        // ADR-0039: own — the discriminator is declared on the level that owns it.
        if (obj.hasMetaAttr(MetaObject.ATTR_DISCRIMINATOR, false)) return false;
        java.util.Set<MetaData> seen = java.util.Collections.newSetFromMap(new java.util.IdentityHashMap<>());
        seen.add(obj);
        for (MetaData s = obj.getSuperData(); s != null && seen.add(s); s = s.getSuperData()) {
            // ADR-0039: own — the TPH base is the ancestor that declares @discriminator.
            if (s.hasMetaAttr(MetaObject.ATTR_DISCRIMINATOR, false)) return true;
        }
        return false;
    }

    /** Effective required-ness, resolving (ADR-0039): the {@code @required} attr OR a validator.required child. */
    private static boolean isRequiredField(MetaField<?> field) {
        return ReportingAttrs.isTrue(field, MetaField.ATTR_REQUIRED)
                || field.getValidators().stream().anyMatch(v -> RequiredValidator.SUBTYPE_REQUIRED.equals(v.getSubType()));
    }

    /**
     * Table C ({@code required} of a dimension). Without {@code @spine}: only a dimension over an
     * {@code @of} field whose effective {@code @required} is true and, when it has a {@code @via},
     * only when every hop is a required, enforced belongs-to reference onto targets that hide no
     * rows ({@link #viaJoinsInner}) — the hops the view's LEFT OUTER join is guaranteed a match
     * on, so it never nulls the column. With
     * {@code @spine}: only a dimension whose {@code @via} hops equal the spine's (a column of
     * the spine entity itself, whose rows are the report's rows) over an {@code @of} field that
     * is {@code @required} or a primary-key column of the entity {@code @of} names. A dimension
     * beyond the spine is reached by a LEFT OUTER join.
     */
    private static boolean dimensionRequired(MetaDimension dim, MetaObject named, MetaField<?> of, MetaObject from,
                                             MetaRoot root, List<String> spine, MetaObject report) {
        String via = dim.getVia();
        boolean ofRequired = isRequiredField(of);
        if (spine == null) {
            if (via == null) return ofRequired;
            if (!ofRequired) return false;
            List<String> hops = reportingViaHops(via, memberOwner(dim, from), from, root);
            if (hops == null) throw unresolved(report, "dimension '" + dim.getShortName() + "' @via '" + via + "'");
            return viaJoinsInner(hops, from, root);
        }
        if (via == null) return false; // a column of @from: null in a spine row with no facts
        List<String> hops = reportingViaHops(via, memberOwner(dim, from), from, root);
        if (hops == null) throw unresolved(report, "dimension '" + dim.getShortName() + "' @via '" + via + "'");
        return hops.equals(spine) && (ofRequired || isPrimaryKeyField(named, of));
    }

    /**
     * The entity at the end of a dimension's {@code @via}, walked from {@code from} (hop
     * names as {@link #reportingViaHops} reads them — Owner resolving in the package of
     * {@code declaring}, the entity that declares the dimension). {@code null} when the
     * owner or any hop does not resolve: the loader's D2 rule has already validated a model
     * that reaches {@link #of(MetaObject, MetaRoot)}, so this path is reached only by a tree
     * built in code. Same hop-resolution rule as {@link #viaJoinsInner} (relationship or
     * identity.reference, target resolved in the package of the entity declaring the hop),
     * without the required-ness check that rule also makes.
     */
    private static MetaObject reportingViaTerminal(String via, MetaData declaring, MetaObject from, MetaRoot root) {
        List<String> hops = reportingViaHops(via, declaring, from, root);
        if (hops == null) return null;
        MetaObject current = from;
        for (String hopName : hops) {
            // ADR-0039: resolving getRelationships()/getIdentities(), so an inherited hop is found.
            MetaRelationship rel = null;
            for (MetaRelationship r : current.getRelationships()) {
                if (hopName.equals(r.getShortName())) { rel = r; break; }
            }
            ReferenceIdentity refNode = null;
            if (rel == null) {
                for (MetaIdentity id : current.getIdentities()) {
                    if (id instanceof ReferenceIdentity && hopName.equals(id.getShortName())) {
                        refNode = (ReferenceIdentity) id;
                        break;
                    }
                }
            }
            MetaObject target = rel != null
                    ? References.refTarget(rel, MetaRelationship.ATTR_OBJECT_REF)
                    : refNode != null ? References.refTarget(refNode, MetaIdentity.ATTR_REFERENCES) : null;
            if (target == null) return null;
            current = target;
        }
        return current;
    }

    /** True when {@code candidate} is {@code entity} or an entity it extends (the super chain). */
    private static boolean isSelfOrAncestor(MetaData candidate, MetaData entity) {
        Set<MetaData> visited = Collections.newSetFromMap(new IdentityHashMap<>());
        for (MetaData n = entity; n != null && !visited.contains(n); n = n.getSuperData()) {
            if (n == candidate) return true;
            visited.add(n);
        }
        return false;
    }

    /**
     * The field a dimension's {@code @of} names, read after its {@code @via} (rule D1), or
     * {@code null} when either does not resolve. R13 reads it to check a dimension operand is numeric.
     */
    public static MetaField<?> resolveDimensionOf(MetaDimension dim, MetaObject from, MetaRoot root) {
        if (dim.getOf() == null) return null;
        MetaData ofDeclaring = memberOwner(dim, from);
        MetaObject ofHost = from;
        if (dim.getVia() != null) {
            MetaObject terminal = reportingViaTerminal(dim.getVia(), ofDeclaring, from, root);
            if (terminal == null) return null;
            ofDeclaring = terminal;
            ofHost = terminal;
        }
        return resolveFieldRef(dim.getOf(), ofDeclaring, root, ofHost);
    }

    private static Field dimensionField(ReportDimensionItem item, MetaObject from, MetaRoot root, MetaObject report,
                                        List<String> spine) {
        MetaDimension dim = declaredMember(from, MetaDimension.class, item.name());
        if (dim == null) throw unresolved(report, "dimension '" + item.name() + "' on '" + from.getShortName() + "'");
        MetaData declaring = memberOwner(dim, from);
        String via = dim.getVia();
        // D1 — after @via, @of resolves (owner package + host) against the entity the @via
        // reaches, not the declaring entity. A @via that does not walk is the @via's error,
        // not the @of's: it is reported as such, instead of falling through to a generic
        // "@of does not resolve" below.
        MetaData ofDeclaring = declaring;
        MetaObject ofHost = from;
        if (via != null) {
            MetaObject terminal = reportingViaTerminal(via, declaring, from, root);
            if (terminal == null) throw unresolved(report, "dimension '" + item.name() + "' @via '" + via + "'");
            ofDeclaring = terminal;
            ofHost = terminal;
        }
        MetaField<?> of = dim.getOf() == null ? null : resolveFieldRef(dim.getOf(), ofDeclaring, root, ofHost);
        if (of == null) throw unresolved(report, "dimension '" + item.name() + "' @of");
        // The entity @of names (with a host, it may be an ancestor of the entity the field is
        // read from); Table C reads its primary identity. Non-null: resolveFieldRef resolved it.
        MetaObject named = resolveFieldRefEntity(dim.getOf(), ofDeclaring, root);

        String name = ReportAccessors.reportDerivedFieldName(item);
        boolean required = dimensionRequired(dim, named, of, from, root, spine, report);
        if (dim.isTime()) {
            // Loader rule R2 guarantees a grain from the closed set; a tree built in code does not.
            String grain = item.grain();
            if (grain == null || !ReportingConstants.TIME_GRAINS.contains(grain)) {
                throw unresolved(report, "time dimension '" + item.name() + "' grain '" + (grain == null ? "" : grain) + "'");
            }
            if (ReportingConstants.GRAIN_HOUR.equals(grain)) {
                return new Field(name, Role.DIMENSION, TimestampField.SUBTYPE_TIMESTAMP, required, of, dim, grain, null);
            }
            // day / week / month / quarter / year: the first day of the bucket.
            return new Field(name, Role.DIMENSION, DateField.SUBTYPE_DATE, required, null, dim, grain, null);
        }
        return new Field(name, Role.DIMENSION, of.getSubType(), required, of, dim, null, null);
    }

    /**
     * One {@code @measures} item, bare ({@code total}) or dotted ({@code Sale.total}, loader
     * rule R3). The measure is named by the item's last segment and looked up on
     * {@code from}; a qualifier resolves in the REPORT's package and must be {@code from} or
     * an entity {@code from} extends.
     */
    private static Field measureField(String item, MetaObject from, MetaRoot root, MetaObject report) {
        String name = ReportAccessors.reportMeasureItemName(item);
        String qualifier = ReportAccessors.reportMeasureItemOwner(item);
        if (qualifier != null) {
            MetaObject owner = ValidationPhase.resolveRootObject(root, qualifier, packageOf(report));
            if (owner == null || !isSelfOrAncestor(owner, from)) {
                throw unresolved(report, "measure '" + item + "' on '" + from.getShortName() + "'");
            }
        }
        MetaMeasure m = declaredMember(from, MetaMeasure.class, name);
        if (m == null) throw unresolved(report, "measure '" + item + "' on '" + from.getShortName() + "'");
        MeasureDerivation derived = deriveMeasure(m, from, root);
        if (derived == null) throw unresolved(report, "measure '" + name + "' @of");
        // Table C: a count is never null (with or without @distinct); any other measure is
        // not null when it has a @default.
        boolean required = (!m.isRatio() && ReportingConstants.AGG_COUNT.equals(m.getAgg()))
                || m.getDefaultValue() != null;
        return new Field(name, Role.MEASURE, derived.subType(), required, derived.typeSource(), null, null, m);
    }

    /** One measure's Table B subtype, and the {@code @of} field it carries type attrs from (if any). */
    private record MeasureDerivation(String subType, MetaField<?> typeSource) {}

    /** Table B for one measure. {@code null} when its {@code @of} does not resolve. */
    private static MeasureDerivation deriveMeasure(MetaMeasure m, MetaObject from, MetaRoot root) {
        if (m.isRatio() || m.isDerived()) return new MeasureDerivation(DecimalField.SUBTYPE_DECIMAL, null);
        String agg = m.getAgg();
        if (ReportingConstants.AGG_COUNT.equals(agg)) return new MeasureDerivation(LongField.SUBTYPE_LONG, null);
        // any / all are boolean whatever the source (the loader's M4 refuses a non-boolean @of).
        if (ReportingConstants.AGG_ANY.equals(agg) || ReportingConstants.AGG_ALL.equals(agg)) {
            return new MeasureDerivation(BooleanField.SUBTYPE_BOOLEAN, null);
        }
        List<String> columns = m.getOfColumns();
        MetaField<?> of = columns.isEmpty() ? null
                : resolveFieldRef(columns.get(0), memberOwner(m, from), root, from);
        if (of == null) return null;
        String src = of.getSubType();
        if (ReportingConstants.AGG_SUM.equals(agg)) {
            if (CurrencyField.SUBTYPE_CURRENCY.equals(src)) {
                return new MeasureDerivation(CurrencyField.SUBTYPE_CURRENCY, of);
            }
            String subType = SUM_LONG.contains(src) ? LongField.SUBTYPE_LONG
                    : FLOATING.contains(src) ? DoubleField.SUBTYPE_DOUBLE
                    : DecimalField.SUBTYPE_DECIMAL;
            return new MeasureDerivation(subType, null);
        }
        if (ReportingConstants.AGG_AVG.equals(agg)) {
            return new MeasureDerivation(
                    FLOATING.contains(src) ? DoubleField.SUBTYPE_DOUBLE : DecimalField.SUBTYPE_DECIMAL, null);
        }
        // min / max keep the source field's type.
        return new MeasureDerivation(src, of);
    }

    /**
     * Table B's subtype for one measure of {@code from}, whether or not a report lists it (a
     * ratio's operands are measures a report need not list). The same rule {@link #of(MetaObject, MetaRoot)} applies
     * to a listed measure. {@code null} when its {@code @of} does not resolve, which the loader
     * (rule M6) reads before the model is known to be valid.
     */
    public static String measureResultSubType(MetaMeasure measure, MetaObject from, MetaRoot root) {
        MeasureDerivation derived = deriveMeasure(measure, from, root);
        return derived == null ? null : derived.subType();
    }

    private static <T extends MetaData> T declaredMember(MetaObject from, Class<T> type, String name) {
        // ADR-0039: resolving children, so a member declared on an abstract base is found.
        for (T member : from.getChildren(type, true)) {
            if (name.equals(member.getShortName())) return member;
        }
        return null;
    }

    /** The node's package for ADR-0042 bare-reference resolution. */
    private static String packageOf(MetaData node) {
        return node.getPackage() == null ? "" : node.getPackage();
    }

    private static MetaRoot rootOf(MetaObject report) {
        for (MetaData node = report.getParent(); node != null; node = node.getParent()) {
            if (node instanceof MetaRoot) return (MetaRoot) node;
        }
        throw new MetaDataException("report '" + report.getShortName()
                + "': is not attached to a model root; pass the root its references resolve in.");
    }

    private static MetaDataException unresolved(MetaObject report, String what) {
        return new MetaDataException("report '" + report.getShortName() + "': " + what + " does not resolve.");
    }
}

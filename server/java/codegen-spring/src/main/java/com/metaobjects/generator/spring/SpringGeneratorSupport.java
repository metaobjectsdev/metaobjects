package com.metaobjects.generator.spring;

import com.metaobjects.generator.writer.CodeWriter;

// Eject note (ADR-0034, JVM eject design): `mvn metaobjects:eject` copies this class beside
// every generator that imports it and renames its package. These siblings stay in
// com.metaobjects.generator.spring, so an explicit import, not same-package bare-name
// resolution, is what keeps the copy compiling.
import com.metaobjects.generator.spring.AutoSetSupport;
import com.metaobjects.generator.spring.SpringM2mSupport;
import com.metaobjects.generator.spring.SpringNaming;
import com.metaobjects.generator.spring.SpringTypeMapper;
import com.metaobjects.generator.spring.TphPlan;

import com.metaobjects.MetaData;
import com.metaobjects.config.WireFormat;
import com.metaobjects.field.BooleanField;
import com.metaobjects.field.CurrencyField;
import com.metaobjects.field.DateField;
import com.metaobjects.field.DecimalField;
import com.metaobjects.field.DoubleField;
import com.metaobjects.field.DurationField;
import com.metaobjects.field.EnumField;
import com.metaobjects.field.FloatField;
import com.metaobjects.field.IntegerField;
import com.metaobjects.field.LongField;
import com.metaobjects.field.MetaField;
import com.metaobjects.field.ObjectField;
import com.metaobjects.field.StringField;
import com.metaobjects.field.TimeField;
import com.metaobjects.field.TimestampField;
import com.metaobjects.field.InetField;
import com.metaobjects.field.UriField;
import com.metaobjects.field.UuidField;
import com.metaobjects.generator.GeneratorException;
import com.metaobjects.generator.util.GeneratorUtil;
import com.metaobjects.generator.util.RestSurfaceGate;
import com.metaobjects.identity.MetaIdentity;
import com.metaobjects.identity.PrimaryIdentity;
import com.metaobjects.object.MetaObject;
import com.metaobjects.origin.AggregateOrigin;
import com.metaobjects.origin.MetaOrigin;
import com.metaobjects.screens.GroupViewEntry;
import com.metaobjects.screens.MetaGroup;
import com.metaobjects.screens.MetaGroups;
import com.metaobjects.validator.ArrayValidator;
import com.metaobjects.validator.AtLeastOneValidator;
import com.metaobjects.validator.ComparisonValidator;
import com.metaobjects.validator.ExactlyOneValidator;
import com.metaobjects.validator.PresentIffValidator;
import com.metaobjects.validator.RequiredWhenValidator;
import com.metaobjects.validator.LengthValidator;
import com.metaobjects.validator.MetaValidator;
import com.metaobjects.validator.NumericValidator;
import com.metaobjects.validator.RegexValidator;
import com.metaobjects.validator.RequiredValidator;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/**
 * The static helpers the Spring generators share: which fields a DTO / patch carries, the
 * value-object column predicates, component types, validation annotations, and the M:N
 * finder naming the repository declares and the controller calls.
 *
 * <p>They live here, in one public class, rather than on {@link SpringDtoGenerator} and
 * {@link SpringRepositoryGenerator}, so that a generator copied out by
 * {@code mvn metaobjects:eject} reaches them through one explicit import and never through
 * a sibling generator. An owned {@code routes} must not call a packaged {@code dto}: a call
 * on a same-package sibling does not compile in the copy, and one that did would run the
 * packaged generator's logic instead of the adopter's own.</p>
 *
 * <p>These are emit rules, so eject hands them over too. This file ships as an eject support
 * source ({@code GeneratorRegistry.EJECT_SUPPORT}): ejecting a generator that imports it
 * writes one copy beside the owned generators, in their package, and points their import at
 * that copy. No packaged class an owned generator reaches refers to this packaged class:
 * {@link AutoSetSupport}, {@link SpringTypeMapper}, {@link SpringNaming}, {@link SpringM2mSupport}
 * and {@link TphPlan} do not call into it ({@code OwnedPathNeverReachesPackagedSupportTest}),
 * so an owned generator runs owned rules only.</p>
 */
public final class SpringGeneratorSupport {

    private SpringGeneratorSupport() {}

    /**
     * The vanilla {@code <Entity>Patch} settable set: DTO component fields (scalars PLUS
     * value-object jsonb columns, Program D) MINUS the primary-key field(s) MINUS any
     * {@code @autoSet} column.
     *
     * <p>Review-gate fix (write-once contract): {@code @autoSet} is server-owned — onCreate
     * columns (e.g. {@code createdAt}) are write-once and nothing else in the generated CRUD
     * ever overwrites them past insert, so leaving one caller-bindable here let a PATCH mutate
     * it directly. onUpdate columns (e.g. {@code updatedAt}) are always overwritten by the
     * separately-emitted {@code stampAutoSetOnUpdate()} hook regardless of this list, but are
     * excluded too for consistency with the TPH {@link #settableFields(MetaObject, String)}
     * 2-arg overload below, which already excludes {@code @autoSet} entirely — this is the
     * SSOT alignment the 2-arg overload's own comment calls out as remaining scope.</p>
     */
    /** Resolved reserved {@code create} or {@code update} view group for an entity (ADR-0075). */
    public record WriteGroupResolution(
            boolean explicit,
            java.util.Set<String> allowedFields,
            Map<String, List<MetaValidator>> viewValidatorsByField) {
        public static final WriteGroupResolution EMPTY =
            new WriteGroupResolution(false, null, Map.of());
    }

    /** True when {@code entity} declares or inherits an explicit {@code group.views} named {@code verb}. */
    public static boolean hasExplicitGroup(MetaObject entity, String verb) {
        for (MetaData c : MetaGroups.effectiveChildrenInOrder(entity)) {
            if (MetaGroup.TYPE_GROUP.equals(c.getType())
                    && MetaGroup.SUBTYPE_VIEWS.equals(c.getSubType())
                    && verb.equals(c.getShortName())) {
                return true;
            }
        }
        return false;
    }

    /**
     * Resolve the reserved {@code create} or {@code update} view group for {@code entity} (ADR-0075).
     * Only writable {@code object.entity} declarations participate; value objects, projections and
     * reports return {@link WriteGroupResolution#EMPTY}. When a field appears more than once in the
     * group, its first entry supplies any view-level validators.
     */
    public static WriteGroupResolution resolveWriteGroup(MetaObject entity, String verb) {
        if (!MetaObject.SUBTYPE_ENTITY.equals(entity.getSubType())
                || RestSurfaceGate.isReadOnly(entity)) {
            return WriteGroupResolution.EMPTY;
        }
        boolean explicit = hasExplicitGroup(entity, verb);
        List<GroupViewEntry> entries = MetaGroups.groupViews(entity, verb);
        java.util.Set<String> allowed = explicit ? new java.util.LinkedHashSet<>() : null;
        java.util.Set<String> seen = new java.util.HashSet<>();
        Map<String, List<MetaValidator>> viewVals = new java.util.LinkedHashMap<>();
        for (GroupViewEntry entry : entries) {
            if (entry.field() == null) continue;
            String name = entry.field().getShortName();
            if (allowed != null) allowed.add(name);
            if (!seen.add(name)) continue;
            if (entry.view() != null) {
                List<MetaValidator> vals = new ArrayList<>();
                for (MetaData c : MetaGroups.effectiveChildrenInOrder(entry.view())) {
                    if (c instanceof MetaValidator mv) vals.add(mv);
                }
                if (!vals.isEmpty()) viewVals.put(name, vals);
            }
        }
        return new WriteGroupResolution(explicit, allowed, viewVals);
    }

    /** True when {@code validators} carries a {@code validator.required}. */
    public static boolean hasRequiredValidator(List<MetaValidator> validators) {
        if (validators == null || validators.isEmpty()) return false;
        for (MetaValidator v : validators) {
            if (v instanceof RequiredValidator) return true;
        }
        return false;
    }

    /**
     * Refuse an explicit {@code create} group on a concrete entity that omits a required
     * caller-supplied field with no default or generated value (ADR-0075 §5.2).
     */
    public static void checkCreateGroupRequiredFields(MetaObject entity, WriteGroupResolution createGroup) {
        if (!createGroup.explicit() || createGroup.allowedFields() == null) return;
        if (!MetaObject.SUBTYPE_ENTITY.equals(entity.getSubType())
                || GeneratorUtil.isAbstract(entity)
                || RestSurfaceGate.isReadOnly(entity)) {
            return;
        }
        PrimaryIdentity pk = entity.getPrimaryIdentity();
        java.util.Set<String> autoGenPk = (pk != null && pk.isAutoGenerated())
            ? new java.util.HashSet<>(pk.getFields()) : java.util.Set.of();
        java.util.Set<String> assignedPk = new java.util.HashSet<>();
        if (pk != null) {
            for (String f : pk.getFields()) {
                if (!autoGenPk.contains(f)) assignedPk.add(f);
            }
        }
        String discField = TphPlan.discriminatorFieldOf(entity);
        String shortName = SpringNaming.splitFqn(entity.getName())[1];
        for (MetaField f : entity.getMetaFields()) {
            if (createGroup.allowedFields().contains(f.getName())) continue;
            if (autoGenPk.contains(f.getName())) continue;
            if (MetaField.MUTABILITY_READ_ONLY.equals(f.getMutability()) || f.isDerived()) continue;
            if (discField != null && discField.equals(f.getName())) continue;
            if (AutoSetSupport.isAutoSet(f)) continue;
            if (isApiWriteDenied(f)) continue;
            if (com.metaobjects.database.DatabaseDefault.hasStartingValue(f)) continue;
            if (isRequired(f) || assignedPk.contains(f.getName())) {
                throw new GeneratorException(
                    "Entity \"" + shortName + "\" omits required field \"" + f.getName()
                    + "\" from its \"create\" group with no default or generated value.");
            }
        }
    }

    public static List<MetaField> settableFields(MetaObject entity) {
        WriteGroupResolution updateGroup = resolveWriteGroup(entity, MetaGroup.NAME_UPDATE);
        List<MetaField> out = new ArrayList<>();
        for (MetaField field : minusPk(entity, dtoComponentFields(entity), null)) {
            if (AutoSetSupport.isAutoSet(field)) continue;
            // FR-037 R1: both non-readWrite @mutability modes leave the PATCH settable
            // set — `readOnly` is never written at all, `writeOnce` is frozen after
            // create. A value presented for one is STRIPPED (simply not in the settable
            // set), never 400'd — the uniform behaviour of every excluded key here.
            if (isNonReadWriteMutability(field)) continue;
            // #484: a @formExclude / credential field is not writable through the HTTP boundary.
            if (isApiWriteDenied(field)) continue;
            if (updateGroup.allowedFields() != null && !updateGroup.allowedFields().contains(field.getName())) continue;
            out.add(field);
        }
        return out;
    }

    /** The {@code @formExclude} attribute (boolean): the field is left out of generated forms. */
    public static final String ATTR_FORM_EXCLUDE = "formExclude";

    /**
     * #484 — a credential: the field carries {@code @secret: true} or declares (or inherits,
     * ADR-0039) a child {@code view.password}. A credential is never returned by a generated
     * route and never written through one.
     */
    public static boolean isCredentialField(MetaField field) {
        return com.metaobjects.field.CredentialFields.isCredential((MetaField<?>) field);
    }

    /**
     * Refuse an answer of {@code entity}'s rows ({@code subject} names who answers) that would carry a
     * {@code @secret} member the route cannot leave out: one inside an object the DTO carries. The DTO
     * of a TPH base is the union of its subtypes and carries no {@code field.object}.
     */
    public static void refuseSentSecrets(String subject, MetaObject entity, java.util.Collection<String> hidden) {
        TphPlan.Plan plan = TphPlan.planFor(entity, entity.getLoader());
        if (plan == null) {
            com.metaobjects.generator.util.SentSecrets.refuse(subject, List.of(entity), hidden,
                f -> !(f instanceof ObjectField) || isValueObjectJsonbField(f));
            return;
        }
        List<MetaObject> rows = new ArrayList<>(List.of(entity));
        for (TphPlan.Subtype st : plan.subtypes()) rows.add(st.entity());
        com.metaobjects.generator.util.SentSecrets.refuse(subject, rows, hidden, f -> !(f instanceof ObjectField));
    }

    /** The record component names of {@code object}'s credentials, whichever declaration in its hierarchy marks them. */
    public static java.util.Set<String> credentialComponents(MetaObject object) {
        java.util.Set<String> out = new java.util.LinkedHashSet<>();
        List<String> names = com.metaobjects.generator.util.GeneratorUtil.isReport(object)
            ? credentialNames(object) : hierarchyCredentialNames(object);
        for (String name : names) out.add(SpringNaming.recordComponentName(name));
        return out;
    }

    /**
     * #484 — true when a generated create / PATCH / PUT route must IGNORE a value for this field
     * (strip it, never reject it, so a form that submits every field still saves): its effective
     * {@code @formExclude} is true, or it is a {@link #isCredentialField credential}. Resolving
     * (ADR-0039): an inherited mark counts.
     */
    public static boolean isApiWriteDenied(MetaField field) {
        if (field.hasMetaAttr(ATTR_FORM_EXCLUDE, true)
                && "true".equalsIgnoreCase(field.getMetaAttr(ATTR_FORM_EXCLUDE, true).getValueAsString())) {
            return true;
        }
        return isCredentialField(field);
    }

    /** #484 — the distinct wire names of the credential fields among {@code fields}, in declared order. */
    public static List<String> credentialNames(java.util.Collection<? extends MetaField> fields) {
        java.util.Set<String> out = new java.util.LinkedHashSet<>();
        for (MetaField f : fields) if (isCredentialField(f)) out.add(f.getName());
        return new ArrayList<>(out);
    }

    /** #484 — the distinct wire names of the write-denied fields among {@code fields}. */
    public static java.util.Set<String> writeDeniedNames(java.util.Collection<? extends MetaField> fields) {
        java.util.Set<String> out = new java.util.LinkedHashSet<>();
        for (MetaField f : fields) if (isApiWriteDenied(f)) out.add(f.getName());
        return out;
    }

    /**
     * #484 — the write-denied names of {@code entity}, widened to its whole TPH hierarchy (the base
     * and every subtype) when it is in one: a mark on any declaration of a shared column counts.
     */
    public static java.util.Set<String> hierarchyWriteDeniedNames(MetaObject entity) {
        List<MetaField> fields = new ArrayList<>(entity.getMetaFields());
        MetaObject root = TphPlan.discriminatorRoot(entity);
        if (root != null) {
            fields.addAll(root.getMetaFields());
            fields.addAll(TphPlan.everySubtypeField(root, root.getLoader()));
        }
        return writeDeniedNames(fields);
    }

    /**
     * #484 — the credential names of {@code entity}, widened to its whole TPH hierarchy (the base and
     * every subtype) when it is in one: a column any declaration marks as a credential is one for all.
     */
    public static List<String> hierarchyCredentialNames(MetaObject entity) {
        List<MetaField> fields = new ArrayList<>(entity.getMetaFields());
        MetaObject root = TphPlan.discriminatorRoot(entity);
        if (root != null) {
            fields.addAll(root.getMetaFields());
            fields.addAll(TphPlan.everySubtypeField(root, root.getLoader()));
        }
        return credentialNames(fields);
    }

    /** #484 — the credential wire names of {@code entity}'s DTO components. */
    public static List<String> credentialNames(MetaObject entity) {
        // A served report's columns are DERIVED from their @of fields and carry only type-shaping
        // attrs, so a view.password on the source does not reach the derived field. The column is a
        // credential when its type source is (resolving, ADR-0039).
        if (entity instanceof com.metaobjects.reporting.ReportReadModel model) {
            List<String> out = new ArrayList<>();
            for (com.metaobjects.reporting.ReportShape.Field f
                    : com.metaobjects.reporting.ReportShape.of(model.report()).fields()) {
                if (f.typeSource() != null && isCredentialField(f.typeSource())) out.add(f.name());
            }
            return out;
        }
        return credentialNames(dtoComponentFields(entity));
    }

    /**
     * FR-037 R1 — true when the field's EFFECTIVE {@code @mutability} is anything other
     * than {@code readWrite}, i.e. it is excluded from the PATCH settable set. Resolving
     * (ADR-0039), so a mode inherited through {@code extends} is honoured.
     *
     * <p>The two modes differ on CREATE, not here: {@code readOnly} is additionally
     * dropped from the create shape, while {@code writeOnce} stays settable there
     * exactly once. That split lives in the create-shape emitters.</p>
     */
    public static boolean isNonReadWriteMutability(MetaField field) {
        return !MetaField.MUTABILITY_READ_WRITE.equals(field.getMutability());
    }

    /**
     * The TPH per-subtype settable set: {@link #scalarFields(MetaObject)} MINUS the primary key
     * MINUS the field named {@code alsoExclude} (the immutable discriminator, or nothing when
     * {@code null}). Scalar-only — value-object columns on a TPH hierarchy are out of scope
     * (Program D), so a TPH base's union DTO and per-subtype patch stay VO-free.
     *
     * <p>Public so {@link SpringControllerGenerator#emitTph} can validate a TPH per-subtype CREATE
     * body against exactly the field set the sibling {@code <Sub>Patch} covers (effective scalars
     * MINUS the primary key MINUS the discriminator), keeping create + patch validation on one
     * SSOT: the PK is auto-generated and the discriminator is injected from the URL, so neither is
     * validated from the body.</p>
     */
    public static List<MetaField> settableFields(MetaObject entity, String alsoExclude) {
        return settableFieldsForGroup(entity, alsoExclude, MetaGroup.NAME_UPDATE);
    }

    /** TPH per-subtype create-validated fields, narrowed by an explicit {@code create} group when declared. */
    public static List<MetaField> tphCreateValidatedFields(MetaObject entity, String alsoExclude) {
        return settableFieldsForGroup(entity, alsoExclude, MetaGroup.NAME_CREATE);
    }

    private static List<MetaField> settableFieldsForGroup(MetaObject entity, String alsoExclude, String verb) {
        WriteGroupResolution group = resolveWriteGroup(entity, verb);
        java.util.Set<String> denied = hierarchyWriteDeniedNames(entity);
        List<MetaField> out = new ArrayList<>();
        for (MetaField field : minusPk(entity, scalarFields(entity), alsoExclude)) {
            // ADR-0045 (#203/#229): @autoSet is server-owned — never a caller-settable TPH
            // per-subtype field. Excluding it here is the SSOT for both the create-validated set
            // (SpringControllerGenerator#emitTph's createValidated) and the sibling <Sub>Patch's
            // settable/bindable set, so a caller can neither be required to supply it on POST nor
            // mutate it via PATCH. (The single-arg vanilla settableFields(entity) overload above,
            // used by the non-TPH <Entity>Patch, applies the identical exclusion — review-gate fix,
            // see its javadoc.)
            if (AutoSetSupport.isAutoSet(field)) continue;
            // FR-037 R1: the same exclusion as the vanilla overload above — ADR-0045
            // says the OUTERMOST generated write artifact enforces the mode, and TPH is
            // a separate code path (the 0.19.4 lesson), so it is stated here too rather
            // than assumed to fall out of the vanilla walk.
            if (isNonReadWriteMutability(field)) continue;
            // #484: a @formExclude / credential column, marked on any declaration in the hierarchy.
            if (denied.contains(field.getName())) continue;
            if (group.allowedFields() != null && !group.allowedFields().contains(field.getName())) continue;
            out.add(field);
        }
        return out;
    }

    /** {@code pool} MINUS the entity's primary-key field(s) MINUS {@code alsoExclude} (when non-null). */
    private static List<MetaField> minusPk(MetaObject entity, List<MetaField> pool, String alsoExclude) {
        List<String> pkFields = entity.getIdentities(true).stream()
            .filter(MetaIdentity::isPrimary)
            .findFirst()
            .map(MetaIdentity::getFields)
            .orElse(List.of());
        List<MetaField> out = new ArrayList<>();
        for (MetaField field : pool) {
            if (pkFields.contains(field.getName())) continue;
            if (alsoExclude != null && alsoExclude.equals(field.getName())) continue;
            // FR-024 §7 (#214): a DERIVED field (origin.*) is view-computed, not stored on the
            // writable table, so it is excluded from every write-input shape (the <Entity>Patch
            // and the TPH per-subtype settable set). The read <Entity>Dto still carries it (via
            // dtoComponentFields) — only the settable/write pools drop it.
            if (field.isDerived()) continue;
            out.add(field);
        }
        return out;
    }

    /**
     * Return the entity's scalar fields — i.e. every {@link MetaField} that is
     * not an {@link ObjectField}. Value-object {@code field.object} columns are
     * carried separately by {@link #dtoComponentFields(MetaObject)}; this
     * scalar-only view still backs the TPH union / abstract-shape / sort surfaces
     * (which are value-object-agnostic).
     */
    public static List<MetaField> scalarFields(MetaObject entity) {
        List<MetaField> out = new ArrayList<>();
        for (MetaField field : entity.getMetaFields()) {
            if (field instanceof ObjectField) continue;
            out.add(field);
        }
        return out;
    }

    /** The single legal {@code @storage} value for a value-object jsonb column (Program D);
     *  {@code flattened} / {@code subdocument} owned-object storage is out of scope. */
    public static final String STORAGE_JSONB = "jsonb";

    /**
     * The vanilla {@code <Entity>Dto} / {@code <Entity>Patch} component fields: every scalar
     * field PLUS every value-object jsonb column ({@code field.object @objectRef=<value> @storage:jsonb},
     * single or {@code @isArray}), in declared order. Program D: the VO columns become
     * strongly-typed record components (bound to the generated {@code <VO>} record) so they
     * POST + PATCH with nested validation. A non-VO {@link ObjectField} (flattened / subdocument
     * storage, or an unresolved / non-value {@code @objectRef}) is still skipped.
     */
    public static List<MetaField> dtoComponentFields(MetaObject entity) {
        List<MetaField> out = new ArrayList<>();
        for (MetaField field : entity.getMetaFields()) {
            if (field instanceof ObjectField) {
                if (isValueObjectJsonbField(field)) out.add(field);
                continue;
            }
            out.add(field);
        }
        return out;
    }

    /**
     * The DTO component fields of {@code entity} carrying a STAMPABLE {@code @autoSet}
     * (onCreate OR onUpdate) marker, in declared order — the fields {@code stampForInsert}
     * overwrites with {@code now()}. Reuses {@link #dtoComponentFields} so the set matches
     * the DTO record's component order exactly.
     */
    public static List<MetaField> stampFields(MetaObject entity) {
        List<MetaField> out = new ArrayList<>();
        for (MetaField field : dtoComponentFields(entity)) {
            if (AutoSetSupport.isAutoSet(field) && AutoSetSupport.nowExpr(field) != null) out.add(field);
        }
        return out;
    }

    /**
     * The DTO component fields of {@code entity} carrying {@code @autoSet: onUpdate}, in
     * declared order — the fields stamped on update / patch ({@code onCreate} is skipped).
     */
    public static List<MetaField> onUpdateFields(MetaObject entity) {
        List<MetaField> out = new ArrayList<>();
        for (MetaField field : dtoComponentFields(entity)) {
            if (AutoSetSupport.isOnUpdate(field) && AutoSetSupport.nowExpr(field) != null) out.add(field);
        }
        return out;
    }

    /** True iff {@code entity} declares at least one stampable {@code @autoSet} field. */
    public static boolean hasAutoSetFields(MetaObject entity) {
        return !stampFields(entity).isEmpty();
    }

    /** True iff {@code entity} declares at least one {@code @autoSet: onUpdate} field. */
    public static boolean hasOnUpdateFields(MetaObject entity) {
        return !onUpdateFields(entity).isEmpty();
    }

    /** The value-object jsonb columns of {@code entity}, in declared order (Program D) — the
     *  fields the controller runs explicit nested-VO validation over on PATCH (spec section 0). */
    public static List<ObjectField> valueObjectJsonbFields(MetaObject entity) {
        List<ObjectField> out = new ArrayList<>();
        for (MetaField field : entity.getMetaFields()) {
            if (isValueObjectJsonbField(field)) out.add((ObjectField) field);
        }
        return out;
    }

    /** The {@code field.map @objectRef} columns of {@code entity}, in declared order — the map
     *  analog of {@link #valueObjectJsonbFields}. The controller runs the same nested-VO
     *  validation over their VALUES on PATCH. */
    public static List<MetaField> valueObjectMapFields(MetaObject entity) {
        List<MetaField> out = new ArrayList<>();
        for (MetaField field : entity.getMetaFields()) {
            if (SpringTypeMapper.mapValueObjectRefOf(field) != null) out.add(field);
        }
        return out;
    }

    /**
     * True iff {@code field} is a value-object jsonb column: a {@link ObjectField} whose
     * {@code @objectRef} resolves to an {@code object.value} and whose {@code @storage} is
     * jsonb (explicit, or the single-jsonb-column default when {@code @storage} is absent).
     * Flattened / subdocument owned-object storage is out of scope (Program D).
     */
    public static boolean isValueObjectJsonbField(MetaField<?> field) {
        if (!(field instanceof ObjectField of)) return false;
        if (!of.hasMetaAttr(ObjectField.ATTR_OBJECTREF)) return false;
        MetaObject ref;
        try {
            ref = of.getObjectRef();
        } catch (RuntimeException unresolved) {
            return false;
        }
        if (ref == null || !MetaObject.SUBTYPE_VALUE.equals(ref.getSubType())) return false;
        if (!of.hasMetaAttr(ObjectField.ATTR_STORAGE)) return true; // default single-jsonb-column
        Object storage = of.getMetaAttr(ObjectField.ATTR_STORAGE).getValue();
        return STORAGE_JSONB.equalsIgnoreCase(String.valueOf(storage).trim());
    }

    /**
     * The {@code object.value} that {@code field} carries by reference, else {@code null}.
     * TWO field shapes carry one, and both must be reached:
     * <ul>
     *   <li>a {@code field.object @objectRef} jsonb column ({@link #isValueObjectJsonbField});</li>
     *   <li>a {@code field.map @objectRef} -- a {@code Map<String, VO>}. A map's storage is
     *       ALWAYS the single jsonb column, so unlike {@code field.object} it has no
     *       {@code @storage} axis to gate on.</li>
     * </ul>
     * Mirrors the C# {@code EntityGenerator.ReferencesValueObject} predicate, which already
     * spans both. Drives {@link SpringValueObjectGenerator}'s reachability walk (a VO reached
     * only through a map would otherwise never be EMITTED, leaving the DTO naming a record
     * that does not exist) and the {@code @Valid} cascade on the DTO component.
     */
    public static MetaObject valueObjectRefOf(MetaField<?> field) {
        if (isValueObjectJsonbField(field)) return ((ObjectField) field).getObjectRef();
        return SpringTypeMapper.mapValueObjectRefOf(field);
    }

    /**
     * Java DTO-record component type for {@code field} owned by {@code owner}. A
     * {@code field.enum} is typed as the value-constrained nested Java {@code enum}
     * ({@link SpringTypeMapper#enumTypeName}, single or {@code List<Enum>}) whose declaration
     * {@code SpringDtoGenerator.writeEnumDecls} writes inside the record body — parity with the other ports and
     * with {@link SpringValueObjectGenerator}. Other scalars delegate to {@link SpringTypeMapper};
     * array fields ({@code isArray=true}) are wrapped as {@code List<elementType>} (the wrapped
     * element type so an omitted JSON element deserialises to {@code null}).
     */
    public static String componentType(MetaField<?> field, MetaObject owner) {
        if (field instanceof EnumField) {
            return SpringTypeMapper.payloadJavaTypeName(field, owner, "");
        }
        String element = SpringTypeMapper.javaTypeName(field);
        return SpringTypeMapper.wrapsAsList(field) ? "java.util.List<" + element + ">" : element;
    }

    /** True iff {@code field} is {@code @required} — its own {@code @required} attr OR a
     *  {@code validator.required} child. The SINGLE required-predicate reused across the
     *  DTO's {@code @NotNull} and the FR-035 patch's present-null-on-@required → 400 rule
     *  (the FR-035 patch emit below), so the two cannot drift. */
    public static boolean isRequired(MetaField<?> field) {
        return attrBool(field, MetaField.ATTR_REQUIRED) || hasValidator(field, RequiredValidator.class);
    }

    /**
     * #195 — a field whose value is derived by an {@code origin.aggregate}
     * {@code @agg:any|all|collect} is COALESCE-guaranteed non-null in the synthesized
     * view (any&rarr;false, all&rarr;true, collect&rarr;empty-array), so its read type
     * is non-null even when the field is not {@code @required}. Drives {@code @NotNull}
     * in {@link #validationAnnotations} so a projection DTO's read shape agrees with its
     * view column — adopters no longer handle a null that never occurs.
     *
     * <p>{@code origin.first} is deliberately NOT here (an empty related set selects no
     * row &rarr; null); {@code origin.computed} nullability is expression-dependent, so
     * it stays the conservative nullable default. Mirrors the TS
     * {@code originGuaranteedNonNull} (codegen-ts {@code column-mapper}).</p>
     */
    public static boolean originGuaranteedNonNull(MetaField<?> field) {
        // ADR-0039: own — origin.* never inherits (ADR-0029), so an own-only read is correct.
        for (MetaData c : field.getChildren(MetaData.class, false)) {
            if (!(c instanceof MetaOrigin)) continue;
            if (!AggregateOrigin.SUBTYPE_AGGREGATE.equals(c.getSubType())) continue;
            String agg = ((MetaOrigin) c).getAgg();
            return MetaOrigin.AGG_ANY.equals(agg) || MetaOrigin.AGG_ALL.equals(agg)
                || MetaOrigin.AGG_COLLECT.equals(agg);
        }
        return false;
    }

    /**
     * Build the space-joined jakarta.validation annotation string for a record
     * component from the field's constraint metadata — both field attrs
     * ({@code @required}, {@code @maxLength}) and {@code validator.*} children
     * (length / regex / numeric / array). Returns {@code ""} when the field
     * carries no constraints.
     *
     * <p>Cross-port semantics (see the SP-C validator-parity contract):</p>
     * <ul>
     *   <li>required (field {@code @required} or {@code validator.required}) →
     *       {@code @NotNull}; a required non-array string additionally gets an
     *       implicit {@code @Size(min = 1)} (FR-036 Ruling 1: reject {@code null} +
     *       {@code ""}, ACCEPT whitespace-only) — never {@code @NotBlank}, which
     *       trims and would wrongly reject a whitespace value. An explicitly
     *       authored {@code validator.length @min} is always authoritative over
     *       that implicit floor (#224); {@code @min: 0} opts back to
     *       presence-only and emits no {@code @Size} minimum at all.</li>
     *   <li>{@code validator.length} + field {@code @maxLength} →
     *       {@code @Size(min=…, max=…)} on a NON-array string; the effective max is
     *       {@code min(validator.max, @maxLength)} (FR-036 A3 strictest-wins).</li>
     *   <li>{@code validator.regex @pattern} → {@code @Pattern(regexp=…)} (jakarta
     *       {@code matches()} is full-match — FR-036 Ruling 2, no anchoring needed).</li>
     *   <li>{@code validator.numeric @min/@max} → {@code @Min(…)} / {@code @Max(…)}.</li>
     *   <li>{@code validator.array @min/@max} → {@code @Size(min=…, max=…)} on the {@code List}.</li>
     * </ul>
     */
    /**
     * True when {@code field} participates in its owner's ASSIGNED primary key — an
     * {@code identity.primary} carrying no {@code @generation} (or an explicit
     * {@code assigned}) — and has no {@code @default} or
     * {@code @dbDefault} to fill it.
     *
     * <p>Such a key is create-REQUIRED regardless of {@code @required}: a natural key or
     * an externally-issued id has no other source, so a create body omitting it can only
     * fail at the database. An {@code increment}/{@code uuid} key is the opposite — the
     * server supplies it, so it must stay optional (and TS omits it from the insert shape
     * entirely). A key carrying a {@code @default} also stays optional: the column has
     * that default.</p>
     *
     * <p>Mirrors the TS {@code assignedPkFieldNames}; gated cross-port by the
     * {@code assigned-pk-missing} case in {@code fixtures/validation-conformance}.</p>
     */
    public static boolean isAssignedPrimaryKeyField(MetaField<?> field) {
        if (!(field.getParent() instanceof MetaObject owner)) return false;
        PrimaryIdentity pk = owner.getPrimaryIdentity();
        if (pk == null || pk.isAutoGenerated()) return false;
        if (!pk.getFields().contains(field.getName())) return false;
        return !com.metaobjects.database.DatabaseDefault.hasStartingValue(field);
    }

    public static String validationAnnotations(MetaField<?> field) {
        // Issue #203: an @autoSet field is CRUD-owned (server stamps now() on insert/update),
        // so it is never caller-required and never caller-validated. Emit NO constraint
        // annotations — parity with TS, whose InsertSchema makes @autoSet fields
        // `.optional().transform(...)` (a @required @autoSet field would otherwise emit
        // @NotNull and wrongly 400 a POST that omits the server-filled timestamp).
        if (AutoSetSupport.isAutoSet(field)) return "";

        // FR-024 §7 (#214): a DERIVED field (origin.*) on a WRITE-THROUGH entity is view-computed
        // and read-only — never client-supplied. Java shares one <Entity>Dto for read AND create,
        // and the generated POST-create validates the whole DTO (SpringControllerGenerator), so a
        // guaranteed-non-null aggregate's @NotNull (from originGuaranteedNonNull, #195) would wrongly
        // 400 a create that omits the view-computed field. Emit NO client-validation constraints for
        // such a field (parity with the @autoSet early-return above). A PROJECTION is read-only
        // (isWriteThrough()=false), so its derived fields keep @NotNull for read-nullability agreement.
        if (field.isDerived() && field.getParent() instanceof MetaObject
                && ((MetaObject) field.getParent()).isWriteThrough()) {
            return "";
        }

        boolean isArray = field.isArrayType();
        boolean isString = field instanceof StringField;
        List<String> out = new ArrayList<>();

        boolean required = isRequired(field) || isAssignedPrimaryKeyField(field);
        // FR-036 Ruling 1: a @required value → @NotNull (rejects null). Non-empty for a
        // @required NON-ARRAY string is enforced by @Size(min>=1) in the string-length arm
        // below — NOT @NotBlank, which trims and would wrongly reject a whitespace-only value.
        // A @required array keeps @NotNull only (no @NotEmpty).
        // #195: an origin.aggregate any/all/collect field is COALESCE-guaranteed non-null on
        // read (any→false / all→true / collect→[]), so it is @NotNull even when not @required
        // (the non-empty @Size(min=1) floor below stays keyed on @required only — such fields
        // are boolean or array, never a non-array string).
        if (required || originGuaranteedNonNull(field)) {
            out.add("@NotNull");
        }

        // String character-length @Size — a NON-array string field only (FR-036 A3): a
        // field.string @isArray @maxLength must NOT carry a char-count @Size on its List
        // (element-count bounds come solely from the validator.array arm below). Combines
        // the explicit validator.length bounds with the field-level @maxLength.
        if (isString && !isArray) {
            Integer lengthMin = null;
            Integer lengthMax = null;
            LengthValidator length = validator(field, LengthValidator.class);
            if (length != null) {
                lengthMin = attrInt(length, LengthValidator.ATTR_MIN);
                lengthMax = attrInt(length, LengthValidator.ATTR_MAX);
            }
            Integer fieldMaxLength = attrInt(field, StringField.ATTR_MAX_LENGTH);
            if (fieldMaxLength != null) {
                // FR-036 A3 precedence: strictest-wins — min(validator.length @max, @maxLength).
                lengthMax = (lengthMax == null) ? fieldMaxLength : Math.min(lengthMax, fieldMaxLength);
            }
            if (required) {
                // FR-036 Ruling 1 non-empty floor — applies ONLY when no
                // validator.length @min was authored. An explicitly authored @min
                // is always AUTHORITATIVE over the implicit floor (#224 / ADR-0044):
                // @min: 0 opts back to presence-only and, per the cross-port
                // emission pin, emits NO minimum constraint at all (no
                // @Size(min=0)) — cleanest, deterministic output across ports.
                if (lengthMin == null) {
                    lengthMin = 1;
                } else if (lengthMin == 0) {
                    lengthMin = null;
                }
            }
            if (lengthMin != null || lengthMax != null) {
                out.add(sizeAnnotation(lengthMin, lengthMax));
            }
        }

        // Regex pattern.
        RegexValidator regex = validator(field, RegexValidator.class);
        if (regex != null) {
            String pattern = regex.resolvePattern();
            if (pattern != null) {
                out.add("@Pattern(regexp = \"" + escapeJavaString(pattern) + "\")");
            }
        }

        // Numeric value bounds.
        NumericValidator numeric = validator(field, NumericValidator.class);
        if (numeric != null) {
            Integer min = attrInt(numeric, NumericValidator.ATTR_MIN);
            Integer max = attrInt(numeric, NumericValidator.ATTR_MAX);
            if (min != null) out.add("@Min(" + min + ")");
            if (max != null) out.add("@Max(" + max + ")");
        }

        // Array element-count bounds → @Size on the List component.
        ArrayValidator array = validator(field, ArrayValidator.class);
        if (array != null) {
            Integer min = attrInt(array, ArrayValidator.ATTR_MIN);
            Integer max = attrInt(array, ArrayValidator.ATTR_MAX);
            if (min != null || max != null) {
                out.add(sizeAnnotation(min, max));
            }
        }

        // ADR-0036/0037 Wave 3 — @stringFormat on a plain string field. The canonical
        // matcher per format lives HERE in codegen (NOT author validator.regex), since
        // cross-language regex engines diverge. email → Jakarta @Email; hostname → a
        // canonical DNS-hostname @Pattern check.
        if (isString && !isArray && field.hasMetaAttr(StringField.ATTR_STRING_FORMAT)) {
            String format = String.valueOf(
                field.getMetaAttr(StringField.ATTR_STRING_FORMAT).getValue()).trim();
            if (StringField.STRING_FORMAT_EMAIL.equals(format)) {
                out.add("@Email");
            } else if (StringField.STRING_FORMAT_HOSTNAME.equals(format)) {
                out.add("@Pattern(regexp = \"" + escapeJavaString(HOSTNAME_REGEX) + "\")");
            }
        }

        return String.join(" ", out);
    }

    /**
     * Canonical DNS-hostname matcher for {@code @stringFormat: hostname} (ADR-0036/0037
     * Wave 3). Codegen-owned — one or more dot-separated labels, each 1–63 chars of
     * alphanumerics/hyphens not starting or ending with a hyphen. Mirrors the cross-port
     * hostname matcher (TS Zod hostname check).
     */
    public static final String HOSTNAME_REGEX =
        "^(?=.{1,253}$)([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)(\\.[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$";

    public static String sizeAnnotation(Integer min, Integer max) {
        StringBuilder b = new StringBuilder("@Size(");
        boolean wrote = false;
        if (min != null) { b.append("min = ").append(min); wrote = true; }
        if (max != null) { if (wrote) b.append(", "); b.append("max = ").append(max); }
        return b.append(')').toString();
    }

    public static boolean attrBool(MetaField<?> field, String attr) {
        if (!field.hasMetaAttr(attr)) return false;
        Object raw = field.getMetaAttr(attr).getValue();
        if (raw instanceof Boolean b) return b;
        return Boolean.parseBoolean(String.valueOf(raw));
    }

    /** Read an int-valued attr from a node, trying each name in order; {@code null} when absent. */
    public static Integer attrInt(MetaData node, String... attrNames) {
        for (String attr : attrNames) {
            if (node.hasMetaAttr(attr)) {
                try {
                    return Integer.valueOf(node.getMetaAttr(attr).getValueAsString().trim());
                } catch (NumberFormatException ignore) {
                    return null;
                }
            }
        }
        return null;
    }

    @SuppressWarnings("unchecked")
    private static <V extends MetaValidator> V validator(MetaField<?> field, Class<V> type) {
        for (MetaData child : field.getChildren()) {
            if (type.isInstance(child)) return (V) child;
        }
        return null;
    }

    public static boolean hasValidator(MetaField<?> field, Class<? extends MetaValidator> type) {
        return validator(field, type) != null;
    }

    // === entity-scoped cross-field validators (class-level Bean Validation) ==========

    private static boolean isNumericCrossField(MetaField<?> f) {
        return f instanceof IntegerField || f instanceof LongField || f instanceof DoubleField
            || f instanceof FloatField || f instanceof DecimalField || f instanceof CurrencyField;
    }

    private static boolean isTemporalCrossField(MetaField<?> f) {
        return f instanceof DateField || f instanceof TimeField || f instanceof TimestampField;
    }

    /**
     * The comparison expression for two fields, or null when the pair has no sound one. Mirrors the
     * C# generator: numerics compare with each other, strings, temporals and durations only with their own
     * subtype and Java type (a date has no ordering against a timestamp, nor an Instant against a
     * {@code @localTime} LocalDateTime, and casting both to Comparable would
     * throw ClassCastException inside the constraint method, turning a create into a 500), and
     * boolean, enum, uuid, uri and inet fields only test equality. Anything else is skipped, like every other port.
     */
    private static boolean orderableCrossField(MetaField<?> f) {
        return isNumericCrossField(f) || f instanceof StringField || isTemporalCrossField(f) || f instanceof DurationField;
    }

    private static boolean equatableCrossField(MetaField<?> f) {
        return f instanceof BooleanField || f instanceof EnumField || f instanceof UuidField
                || f instanceof UriField || f instanceof InetField;
    }

    /** Whether the pair has a sound comparison (see {@link #crossComparison}); emits nothing. */
    private static boolean crossComparable(MetaField<?> l, MetaField<?> r, String op) {
        boolean ordering = op.equals("gt") || op.equals("gte") || op.equals("lt") || op.equals("lte");
        boolean sameSubType = l.getSubType().equals(r.getSubType());
        if (isNumericCrossField(l) && isNumericCrossField(r) && !sameSubType) return true;
        if (!sameSubType) return false;
        if (!orderableCrossField(l) && !(!ordering && equatableCrossField(l))) return false;
        return SpringTypeMapper.javaTypeName(l).equals(SpringTypeMapper.javaTypeName(r));
    }

    private static String crossComparison(MetaField<?> l, MetaField<?> r, String lc, String rc, String op, String jop) {
        if (!crossComparable(l, r, op)) return null;
        if (isNumericCrossField(l) && isNumericCrossField(r) && !l.getSubType().equals(r.getSubType())) {
            return "new java.math.BigDecimal(String.valueOf(" + lc + ")).compareTo(new java.math.BigDecimal(String.valueOf(" + rc + "))) " + jop + " 0";
        }
        if (orderableCrossField(l)) {
            return "((Comparable<Object>) (Object) " + lc + ").compareTo(" + rc + ") " + jop + " 0";
        }
        return (op.equals("eq") ? "" : "!") + "java.util.Objects.equals(" + lc + ", " + rc + ")";
    }

    private static String crossAttr(MetaData v, String attr) {
        if (!v.hasMetaAttr(attr)) return null;
        Object raw = v.getMetaAttr(attr).getValue();
        return raw == null ? null : String.valueOf(raw);
    }

    /**
     * Resolve a by-name field reference through the resolving accessor; null when unknown or when
     * the create body never carries the field (readOnly, derived, or a store-generated key).
     */
    private static MetaField<?> crossField(MetaObject entity, String name, List<MetaField> components) {
        if (name == null || name.isEmpty()) return null;
        PrimaryIdentity pk = entity.getPrimaryIdentity();
        for (MetaField f : components) {
            if (!f.getName().equals(name)) continue;
            if (f.isReadOnlyMutability() || f.isDerived()) return null;
            if (pk != null && pk.isAutoGenerated() && pk.getFields().contains(name)) return null;
            return f;
        }
        return null;
    }

    /** Java boolean expression: does the gating field equal the @equals literal (null gate = false)? */
    private static String crossEqualsExpr(String ref, MetaField<?> when, String raw) {
        String s = raw == null ? "" : raw;
        if (when instanceof BooleanField) {
            boolean truthy = s.equals("true") || s.equals("1") || s.equals("TRUE");
            return "(" + ref + " != null && " + ref + ".booleanValue() == " + truthy + ")";
        }
        if (isNumericCrossField(when) && s.matches("-?\\d+(\\.\\d+)?")) {
            return "(" + ref + " != null && new java.math.BigDecimal(String.valueOf(" + ref
                + ")).compareTo(new java.math.BigDecimal(\"" + s + "\")) == 0)";
        }
        return "(" + ref + " != null && \"" + escapeJavaString(s) + "\".equals(String.valueOf(" + ref + ")))";
    }

    /**
     * Record-body members enforcing the entity-scoped cross-field validators
     * ({@code validator.comparison / requiredWhen / presentIff / atLeastOne / exactlyOne}, each with an optional
     * {@code @condition}) on the FULL create
     * DTO: one {@code @AssertTrue} {@code isXxxValid()} method per validator (Bean Validation
     * reads it as a class-level rule; {@code @JsonIgnore} keeps it off the wire). Null-safe in
     * the DB CHECK sense (SQL NULL = Java null; "" is not null). A validator whose referenced
     * field is missing is skipped. NOT added to the PATCH body: a partial body cannot see the
     * merged row, so the DB CHECK stays the enforcement there. Written at the writer's current
     * indent, each member after a blank line.
     */
    public static void writeCrossFieldValidationMembers(CodeWriter w, MetaObject entity, List<MetaField> components) {
        java.util.Set<String> used = new java.util.HashSet<>();
        for (Map.Entry<MetaValidator, String> rule : crossFieldRules(
                entity, components, f -> "this." + SpringNaming.recordComponentName(f.getName()))) {
            MetaValidator v = rule.getKey();
            StringBuilder id = new StringBuilder();
            for (char ch : v.getName().toCharArray()) id.append(Character.isJavaIdentifierPart(ch) ? ch : '_');
            String base = id.length() == 0 ? "CrossField" : Character.toUpperCase(id.charAt(0)) + id.substring(1);
            String method = "is" + base + "Valid";
            for (int n = 2; !used.add(method); n++) method = "is" + base + n + "Valid";
            w.blank();
            w.line("/** Cross-field validator " + v.getName().replace("*/", "* /")
                + " (class-level Bean Validation; the DB CHECK enforces the PATCH path). */");
            w.line("@com.fasterxml.jackson.annotation.JsonIgnore");
            w.line("@AssertTrue(message = \"validator " + escapeJavaString(v.getName()) + " violated\")");
            w.line("@SuppressWarnings(\"unchecked\")");
            try (CodeWriter.Block m = w.block("public boolean " + method + "() {")) {
                w.line("return " + rule.getValue() + ";");
            }
        }
    }

    /**
     * The entity-scoped cross-field validators as Java boolean expressions (true = satisfied), in
     * declaration order. {@code ref} renders a field reference: {@code this.<component>} inside the
     * DTO, or a body accessor / pinned literal in a controller that validates a different bean.
     */
    public static List<Map.Entry<MetaValidator, String>> crossFieldRules(
            MetaObject entity, List<MetaField> components, java.util.function.Function<MetaField<?>, String> ref) {
        List<Map.Entry<MetaValidator, String>> out = new ArrayList<>();
        if (!MetaObject.SUBTYPE_ENTITY.equals(entity.getSubType())) return out;
        for (MetaValidator v : entity.getChildren(MetaValidator.class)) {
            String expr = null;
            if (v instanceof ComparisonValidator) {
                MetaField<?> l = crossField(entity, crossAttr(v, ComparisonValidator.ATTR_LEFT), components);
                MetaField<?> r = crossField(entity, crossAttr(v, ComparisonValidator.ATTR_RIGHT), components);
                String op = crossAttr(v, ComparisonValidator.ATTR_OP);
                String jop = op == null ? null : switch (op) {
                    case "gt" -> ">"; case "gte" -> ">="; case "lt" -> "<"; case "lte" -> "<=";
                    case "ne" -> "!="; case "eq" -> "=="; default -> null; };
                if (l == null || r == null || jop == null || l.isArrayType() || r.isArrayType()) continue;
                String lc = ref.apply(l);
                String rc = ref.apply(r);
                String cmp = crossComparison(l, r, lc, rc, op, jop);
                if (cmp == null) continue;
                expr = lc + " == null || " + rc + " == null || " + cmp;
            } else if (v instanceof RequiredWhenValidator || v instanceof PresentIffValidator) {
                MetaField<?> t = crossField(entity, crossAttr(v, RequiredWhenValidator.ATTR_FIELD), components);
                MetaField<?> w = crossField(entity, crossAttr(v, RequiredWhenValidator.ATTR_WHEN), components);
                if (t == null || w == null || w.isArrayType()) continue;
                String tc = ref.apply(t);
                String gate = crossEqualsExpr(ref.apply(w), w,
                    crossAttr(v, RequiredWhenValidator.ATTR_EQUALS));
                expr = v instanceof RequiredWhenValidator
                    ? "!" + gate + " || " + tc + " != null"
                    : "(" + tc + " != null) == " + gate;
            } else if (v instanceof AtLeastOneValidator || v instanceof ExactlyOneValidator) {
                // atLeastOne and exactlyOne both name @fields; they differ only in the count they allow.
                Object raw = v.hasMetaAttr(AtLeastOneValidator.ATTR_FIELDS)
                    ? v.getMetaAttr(AtLeastOneValidator.ATTR_FIELDS).getValue() : null;
                List<String> names = new ArrayList<>();
                if (raw instanceof java.util.Collection<?> c) { for (Object o : c) names.add(String.valueOf(o)); }
                else if (raw != null) names.add(String.valueOf(raw));
                List<String> parts = new ArrayList<>();
                boolean missing = names.isEmpty();
                for (String n : names) {
                    MetaField<?> f = crossField(entity, n, components);
                    if (f == null) { missing = true; break; }
                    parts.add(ref.apply(f) + (v instanceof AtLeastOneValidator ? " != null" : " != null ? 1 : 0"));
                }
                if (missing) continue;
                expr = v instanceof AtLeastOneValidator
                    ? String.join(" || ", parts)
                    : "((" + String.join(") + (", parts) + ")) == 1";
            }
            if (expr != null && v.hasMetaAttr(MetaValidator.ATTR_CONDITION)) {
                // The CHECK is NOT (condition) OR (rule): the rule binds only when the condition is TRUE
                // under SQL three-valued logic; FALSE and NULL (unknown) let the record through.
                String cond = conditionExpr(v.getMetaAttr(MetaValidator.ATTR_CONDITION).getValue(), entity, components, ref);
                if (cond == null) continue; // names a field the create model lacks: left to the database
                expr = "!Boolean.TRUE.equals(" + cond + ") || (" + expr + ")";
            }
            if (expr == null) continue;
            out.add(Map.entry(v, expr));
        }
        return out;
    }

    // --- @condition: a three-valued (Boolean, null = unknown) Java expression ----------------------
    // Generated code stays self-contained (JDK types only); there is no runtime expression interpreter.

    private enum CompareKind { NUMBER, DURATION, PLAIN }

    private static CompareKind compareKind(MetaField<?> f) {
        if (f == null) return CompareKind.PLAIN;
        if (isNumericCrossField(f)) return CompareKind.NUMBER;
        if (f instanceof com.metaobjects.field.DurationField) return CompareKind.DURATION;
        return CompareKind.PLAIN;
    }

    /** The field a value node compares as: itself, or a coalesce's first field. */
    private static MetaField<?> nodeField(Object node, MetaObject entity, List<MetaField> components) {
        if (!(node instanceof Map<?, ?> n)) return null;
        if (n.get("field") instanceof String name) return crossField(entity, name, components);
        if ("coalesce".equals(n.get("fn")) && n.get("args") instanceof java.util.Collection<?> args) {
            for (Object a : args) {
                MetaField<?> f = nodeField(a, entity, components);
                if (f != null) return f;
            }
        }
        return null;
    }

    /** Every field a value node reads: the field itself, or each field among a coalesce's arguments. */
    private static List<MetaField<?>> nodeFields(Object node, MetaObject entity, List<MetaField> components) {
        List<MetaField<?>> out = new ArrayList<>();
        if (!(node instanceof Map<?, ?> n)) return out;
        if (n.get("field") instanceof String name) {
            MetaField<?> f = crossField(entity, name, components);
            if (f != null) out.add(f);
        } else if ("coalesce".equals(n.get("fn")) && n.get("args") instanceof java.util.Collection<?> args) {
            for (Object a : args) out.addAll(nodeFields(a, entity, components));
        }
        return out;
    }

    /** A comparison inside a condition follows the validator rule: every pair of fields it reads
     *  must be comparable, or the whole rule is left to the database. */
    private static boolean conditionComparable(Object left, Object right, String op,
            MetaObject entity, List<MetaField> components) {
        List<MetaField<?>> fields = nodeFields(left, entity, components);
        fields.addAll(nodeFields(right, entity, components));
        for (int i = 0; i < fields.size(); i++) {
            for (int j = i + 1; j < fields.size(); j++) {
                if (!crossComparable(fields.get(i), fields.get(j), op)) return false;
            }
        }
        return true;
    }

    /** A value node (field, literal, coalesce) as a Java expression compared as {@code kind}, or null. */
    private static String conditionValue(Object node, CompareKind kind, MetaObject entity,
            List<MetaField> components, java.util.function.Function<MetaField<?>, String> ref) {
        if (!(node instanceof Map<?, ?> n)) return null;
        if (n.get("field") instanceof String name) {
            MetaField<?> f = crossField(entity, name, components);
            if (f == null || f.isArrayType()) return null;
            String r = ref.apply(f);
            return switch (kind) {
                case NUMBER -> "(" + r + " == null ? null : new java.math.BigDecimal(String.valueOf(" + r + ")))";
                case DURATION -> r;
                case PLAIN -> "(" + r + " == null ? null : String.valueOf(" + r + "))";
            };
        }
        if (n.containsKey("value")) {
            Object value = n.get("value");
            if (value == null) return null;
            String text = String.valueOf(value);
            switch (kind) {
                case NUMBER:
                    return "new java.math.BigDecimal(\"" + escapeJavaString(text) + "\")";
                case DURATION:
                    try {
                        java.time.Duration d = com.metaobjects.field.DurationWire.parse(text);
                        return "java.time.Duration.ofSeconds(" + d.getSeconds() + "L, " + d.getNano() + "L)";
                    } catch (RuntimeException e) {
                        return null;
                    }
                default:
                    return "\"" + escapeJavaString(text) + "\"";
            }
        }
        if ("coalesce".equals(n.get("fn")) && n.get("args") instanceof java.util.Collection<?> args) {
            List<String> parts = new ArrayList<>();
            for (Object a : args) {
                String part = conditionValue(a, kind, entity, components, ref);
                if (part == null) return null;
                parts.add(part);
            }
            return "java.util.Arrays.<Object>asList(" + String.join(", ", parts)
                + ").stream().filter(java.util.Objects::nonNull).findFirst().orElse(null)";
        }
        return null;
    }

    /** A condition node as a Java {@code Boolean} expression (null = SQL unknown), or null when unresolvable. */
    private static String conditionExpr(Object node, MetaObject entity, List<MetaField> components,
            java.util.function.Function<MetaField<?>, String> ref) {
        if (!(node instanceof Map<?, ?> n)) return null;
        Object op = n.get("op");
        if (!(op instanceof String opName)) return null;
        String jop = switch (opName) {
            case "gt" -> ">"; case "gte" -> ">="; case "lt" -> "<"; case "lte" -> "<=";
            case "ne" -> "!="; case "eq" -> "=="; default -> null; };
        if (jop != null) {
            if (!conditionComparable(n.get("left"), n.get("right"), opName, entity, components)) return null;
            MetaField<?> typed = nodeField(n.get("left"), entity, components);
            if (typed == null) typed = nodeField(n.get("right"), entity, components);
            CompareKind kind = compareKind(typed);
            String l = conditionValue(n.get("left"), kind, entity, components, ref);
            String r = conditionValue(n.get("right"), kind, entity, components, ref);
            if (l == null || r == null) return null;
            return "((java.util.function.BiFunction<Comparable<Object>, Object, Boolean>) (l_, r_) -> "
                + "l_ == null || r_ == null ? null : Boolean.valueOf(l_.compareTo(r_) " + jop + " 0))"
                + ".apply((Comparable<Object>) (Object) " + l + ", " + r + ")";
        }
        if (opName.equals("isNull") || opName.equals("isNotNull")) {
            String a = conditionValue(n.get("arg"), CompareKind.PLAIN, entity, components, ref);
            if (a == null) return null;
            return "Boolean.valueOf(" + a + (opName.equals("isNull") ? " == null)" : " != null)");
        }
        if (opName.equals("not")) {
            String a = conditionExpr(n.get("arg"), entity, components, ref);
            if (a == null) return null;
            return "((java.util.function.Function<Boolean, Boolean>) v_ -> v_ == null ? null : Boolean.valueOf(!v_)).apply(" + a + ")";
        }
        if ((opName.equals("and") || opName.equals("or")) && n.get("args") instanceof java.util.Collection<?> args) {
            List<String> parts = new ArrayList<>();
            for (Object a : args) {
                String part = conditionExpr(a, entity, components, ref);
                if (part == null) return null;
                parts.add(part);
            }
            boolean and = opName.equals("and");
            String decisive = and ? "Boolean.FALSE" : "Boolean.TRUE";
            String other = and ? "Boolean.TRUE" : "Boolean.FALSE";
            return "((java.util.function.Function<java.util.List<Boolean>, Boolean>) v_ -> v_.contains(" + decisive
                + ") ? " + decisive + " : v_.contains(null) ? null : " + other
                + ").apply(java.util.Arrays.asList(" + String.join(", ", parts) + "))";
        }
        return null;
    }

    /** Escape a regex/string literal for safe embedding in generated Java source. */
    public static String escapeJavaString(String s) {
        return com.metaobjects.generator.util.JavaIdentifiers.escapeStringLiteral(s);
    }

    /**
     * True iff this generator emits a repository interface for {@code entity} — the same
     * shared {@link RestSurfaceGate#emitsRestSurface} decision the controller and the
     * filter allowlist make, because the controller delegates to this interface by name.
     *
     * <p>A READ-ONLY view-kind {@code object.projection} (F22) emits a repository too, but
     * a read-only one: list / count / findById and nothing that writes. See
     * {@code SpringRepositoryGenerator.emitReadOnly}.</p>
     */
    public static boolean repositoryAppliesTo(MetaObject entity) {
        return RestSurfaceGate.emitsRestSurface(entity);
    }

    /** Repository finder name for an M:N relationship: {@code tags} → {@code findTags}. */
    public static String m2mFinderName(String relationName) {
        if (relationName.isEmpty()) return "find";
        return "find" + Character.toUpperCase(relationName.charAt(0)) + relationName.substring(1);
    }

    /**
     * FR-017 x FR-018: the subtype-scoped M:N finder name, e.g. {@code ("tags", "Bridge")} →
     * {@code findTagsForBridge}. Distinct from {@link #m2mFinderName} because a TPH interface
     * may need BOTH the whole-table finder (base-declared relationship) AND a per-subtype one
     * for the exact same relation name (an inherited relationship resolved by more than one
     * subtype) — same naming shape as the existing {@code list<Suffix>}/{@code get<Suffix>}
     * per-subtype CRUD methods.
     */
    public static String m2mFinderNameForSubtype(String relationName, String discriminatorValue) {
        return m2mFinderName(relationName) + "For" + SpringNaming.capitalize(discriminatorValue);
    }

    /**
     * FW-8 follow-up (target-side TPH gate): the extra finder parameter clause for {@code nav} —
     * {@code ", String targetSubtype"} when {@code nav}'s target is a concrete TPH subtype,
     * empty otherwise. Threading this same {@code targetDiscriminatorValue() != null} test at
     * every finder declaration AND its matching controller call site (see
     * {@link SpringControllerGenerator}) is what keeps a widened finder's interface signature
     * and call site in agreement — a real disagreement here is a javac compile error, not a
     * silently-wrong runtime result, because each (relation name, source scope) pair is its own
     * distinct Java method (never a single shared seam multiple mounts must agree on the arity
     * of, unlike the Python port's one Protocol method per relation name).
     */
    public static String targetSubtypeParam(SpringM2mSupport.M2mNav nav) {
        return nav.targetDiscriminatorValue() != null ? ", String targetSubtype" : "";
    }

    /**
     * The matching CALL-SITE argument clause for {@link #targetSubtypeParam} — the quoted
     * discriminator literal when {@code nav}'s target is TPH, empty otherwise. Used by
     * {@link SpringControllerGenerator} at every M:N call site (unscoped base finder AND every
     * subtype-scoped {@code find<Rel>For<Disc>} finder) so each call site's argument count
     * always matches its own finder's declared parameter count.
     */
    public static String targetSubtypeCallArg(SpringM2mSupport.M2mNav nav) {
        return nav.targetDiscriminatorValue() != null
            ? ", \"" + nav.targetDiscriminatorValue() + "\""
            : "";
    }

    /** The element type string of a decimal component (see {@link #decimalJsonAnnotations}). */
    private static final String DECIMAL_TYPE = "java.math.BigDecimal";
    private static final String DECIMAL_LIST_TYPE = "java.util.List<java.math.BigDecimal>";

    /** True iff a record component of Java type {@code type} carries the decimal wire binding. */
    public static boolean isDecimalComponent(String type) {
        return DECIMAL_TYPE.equals(type) || DECIMAL_LIST_TYPE.equals(type);
    }

    /**
     * ADR-0019 Amendment 1 (W1/W2): the Jackson annotations binding a decimal record component to
     * the canonical serializer and the strict deserializer shipped in {@code runtimePackage}.
     * A {@code List<BigDecimal>} binds its elements ({@code contentUsing}). Empty for any other
     * type. The annotations ride on the component itself, so a host's {@code ObjectMapper}
     * options cannot change the bytes.
     */
    public static String decimalJsonAnnotations(String type, String runtimePackage, WireFormat wire) {
        if (!isDecimalComponent(type)) return "";
        String key = DECIMAL_LIST_TYPE.equals(type) ? "contentUsing" : "using";
        // ADR-0019 Amendment 2: the OUTPUT half is emitted only when the project asks for the
        // canonical string; under native the host ObjectMapper writes a BigDecimal as a number.
        // The INPUT half (strict deserializer, W2/W3) rides in every mode.
        String out = wire.decimalsAsString()
            ? "@JsonSerialize(" + key + " = CanonicalDecimalSerializer.class) " : "";
        return out + "@JsonDeserialize(" + key + " = CanonicalDecimalDeserializer.class)";
    }

    /**
     * {@link #decimalJsonAnnotations(String, String, WireFormat)} plus, for a field that declares
     * {@code @precision}, the {@code @DeclaredDecimal} the strict deserializer reads to refuse a
     * value the column cannot hold (W3).
     */
    public static String decimalJsonAnnotations(String type, String runtimePackage, MetaField<?> field,
            WireFormat wire) {
        String json = decimalJsonAnnotations(type, runtimePackage, wire);
        if (json.isEmpty()) return json;
        int[] bound = declaredDecimalBound(field);
        return bound == null ? json
            : "@DeclaredDecimal(precision = " + bound[0] + ", scale = " + bound[1] + ") " + json;
    }

    /**
     * The {@code {precision, scale}} a decimal field declares, or {@code null} when it declares no
     * {@code @precision}. An absent {@code @scale} beside a {@code @precision} is scale 0, as in SQL.
     */
    public static int[] declaredDecimalBound(MetaField<?> field) {
        // ADR-0039: effective properties - the resolving one-arg reads.
        if (field == null || !field.hasMetaAttr(MetaField.ATTR_PRECISION)) return null;
        int precision = Integer.parseInt(field.getMetaAttr(MetaField.ATTR_PRECISION).getValueAsString());
        int scale = field.hasMetaAttr(MetaField.ATTR_SCALE)
            ? Integer.parseInt(field.getMetaAttr(MetaField.ATTR_SCALE).getValueAsString()) : 0;
        return new int[] { precision, scale };
    }

    /**
     * The imports (qualified names) {@link #decimalJsonAnnotations} needs: the two Jackson annotations and the two
     * runtime classes they name (imported, so the ejected runtime package is what the output
     * names).
     */
    public static List<String> decimalAnnotationImports(String runtimePackage, WireFormat wire) {
        List<String> out = new ArrayList<>();
        out.add("com.fasterxml.jackson.databind.annotation.JsonDeserialize");
        if (wire.decimalsAsString()) {
            out.add("com.fasterxml.jackson.databind.annotation.JsonSerialize");
            out.add(runtimePackage + ".CanonicalDecimalSerializer");
        }
        out.add(runtimePackage + ".CanonicalDecimalDeserializer");
        out.add(runtimePackage + ".DeclaredDecimal");
        return out;
    }

    /**
     * One record component declaration, as a DTO or value-object record writes it: the validation
     * annotations, the decimal and duration wire bindings, the {@code @JsonProperty} pin of an
     * escaped name, then {@code type component}.
     */
    public static String recordComponentDeclaration(String annotations, String type, String component,
                                                    MetaField<?> field, String runtimePackage, WireFormat wire) {
        List<String> parts = new ArrayList<>();
        if (!annotations.isEmpty()) parts.add(annotations);
        String decimalJson = decimalJsonAnnotations(type, runtimePackage, field, wire);
        if (!decimalJson.isEmpty()) parts.add(decimalJson);
        String durationJson = durationJsonAnnotations(type, wire);
        if (!durationJson.isEmpty()) parts.add(durationJson);
        String jsonName = SpringNaming.jsonPropertyAnnotation(field);
        if (!jsonName.isEmpty()) parts.add(jsonName);
        parts.add(type + " " + component);
        return String.join(" ", parts);
    }

    /** The element type string of a duration component (see {@link #durationJsonAnnotations}). */
    private static final String DURATION_TYPE = "java.time.Duration";
    private static final String DURATION_LIST_TYPE = "java.util.List<java.time.Duration>";

    /** True iff a record component of Java type {@code type} carries the duration wire binding. */
    public static boolean isDurationComponent(String type) {
        return DURATION_TYPE.equals(type) || DURATION_LIST_TYPE.equals(type);
    }

    /**
     * {@code field.duration}: the Jackson annotations binding a {@code java.time.Duration} record
     * component to the canonical ISO-8601 serializer and the strict deserializer shipped in the
     * runtime package. Both halves ride in every wire mode: a host ObjectMapper's JavaTimeModule
     * writes a Duration as decimal seconds (or {@code Duration.toString()}, which differs from the
     * canonical form for negatives), and {@code Duration.parse} accepts more than the accepted form.
     * A {@code List<Duration>} binds its elements ({@code contentUsing}). Empty for any other type,
     * and under {@code wire.durations: native} (the default), where the host ObjectMapper's own
     * {@code java.time} handling writes and reads the duration with no override.
     */
    public static String durationJsonAnnotations(String type, WireFormat wire) {
        if (!wire.durationsIso() || !isDurationComponent(type)) return "";
        String key = DURATION_LIST_TYPE.equals(type) ? "contentUsing" : "using";
        return "@JsonSerialize(" + key + " = CanonicalDurationSerializer.class) "
            + "@JsonDeserialize(" + key + " = CanonicalDurationDeserializer.class)";
    }

    /**
     * The imports (qualified names) {@link #durationJsonAnnotations} needs beyond {@code JsonDeserialize} (which the
     * caller imports once for every reason it is used): {@code JsonSerialize} unless
     * {@code serializeImported}, and the two runtime classes.
     */
    public static List<String> durationAnnotationImports(String runtimePackage, boolean serializeImported) {
        List<String> out = new ArrayList<>();
        if (!serializeImported) out.add("com.fasterxml.jackson.databind.annotation.JsonSerialize");
        out.add(runtimePackage + ".CanonicalDurationDeserializer");
        out.add(runtimePackage + ".CanonicalDurationSerializer");
        return out;
    }

    // =========================================================================
    // ADR-0026: model-driven validation for @provided object.value types
    // =========================================================================

    /** Email matcher for {@code @stringFormat: email} on a {@code @provided} value-object field. */
    public static final String EMAIL_REGEX = "^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$";

    /**
     * Own-only check for {@code @provided: true} on an {@code object.value} (ADR-0026, ADR-0039).
     * Mirrors {@code Fr019SharedEnum.isProvidedValueObject} without introducing a dependency on it
     * so {@code SpringGeneratorSupport} stays self-contained when ejected.
     */
    public static boolean isProvidedValueObject(MetaObject obj) {
        if (obj == null || !MetaObject.SUBTYPE_VALUE.equals(obj.getSubType())) return false;
        if (!obj.hasMetaAttr(MetaObject.ATTR_PROVIDED, false)) return false;
        Object raw = obj.getMetaAttr(MetaObject.ATTR_PROVIDED, false).getValue();
        if (raw instanceof Boolean b) return b;
        return Boolean.parseBoolean(String.valueOf(raw));
    }

    /**
     * Collect every distinct {@code @provided} value object directly referenced by {@code fields}
     * (single {@code field.object}, array {@code field.object}, or {@code field.map @objectRef}),
     * in encounter order, keyed by FQN. Returns an empty map when no field references a
     * {@code @provided} value object (keeping existing output byte-identical).
     */
    public static Map<String, MetaObject> providedValueObjectsIn(List<MetaField> fields) {
        Map<String, MetaObject> out = new java.util.LinkedHashMap<>();
        for (MetaField field : fields) {
            MetaObject vo = valueObjectRefOf(field);
            if (vo != null && isProvidedValueObject(vo)) {
                out.putIfAbsent(vo.getName(), vo);
            }
        }
        return out;
    }

    /**
     * Assign a unique, deterministic stem per {@code @provided} value object FQN in
     * {@code providedVos}: the short name when unique, else package-prefixed PascalCase.
     * Used to name the nested {@code @Provided<Stem>Check} annotation and validator class.
     */
    public static Map<String, String> providedVoCheckStems(Map<String, MetaObject> providedVos) {
        Map<String, Integer> shortCounts = new java.util.HashMap<>();
        for (MetaObject vo : providedVos.values()) {
            String shortName = SpringNaming.splitFqn(vo.getName())[1];
            shortCounts.merge(shortName, 1, Integer::sum);
        }
        Map<String, String> stems = new java.util.LinkedHashMap<>();
        for (MetaObject vo : providedVos.values()) {
            String[] split = SpringNaming.splitFqn(vo.getName());
            String stem;
            if (shortCounts.get(split[1]) == 1) {
                stem = SpringNaming.capitalize(split[1]);
            } else {
                StringBuilder sb = new StringBuilder();
                for (String seg : split[0].split("\\.")) {
                    if (!seg.isEmpty()) sb.append(SpringNaming.capitalize(seg));
                }
                stem = sb.append(SpringNaming.capitalize(split[1])).toString();
            }
            stems.put(vo.getName(), stem);
        }
        return stems;
    }

    /**
     * The Jakarta constraint annotation to place on {@code field} when its referenced value object
     * is {@code @provided} (e.g. {@code "@ProvidedMoneyCheck"}), or {@code ""} otherwise.
     */
    public static String providedVoCheckAnnotation(MetaField<?> field, Map<String, String> checkStems) {
        if (checkStems.isEmpty()) return "";
        MetaObject vo = valueObjectRefOf(field);
        if (vo == null) return "";
        String stem = checkStems.get(vo.getName());
        return stem == null ? "" : "@Provided" + stem + "Check";
    }

    /**
     * Write the nested Jakarta {@code @Constraint} annotations, {@code ConstraintValidator}
     * implementations, and reflection property reader enforcing every model-declared field rule
     * ({@code @required}, {@code @maxLength}, {@code validator.length}, {@code validator.numeric},
     * {@code validator.regex}, {@code validator.array}, {@code @stringFormat}, enum {@code @values},
     * and nested value objects) on each {@code @provided} value object in {@code providedVos}.
     *
     * <p>The hand-written external class needs ZERO Jakarta annotations and ZERO MetaObjects
     * imports — only public Java record accessors ({@code amount()}), JavaBean getters
     * ({@code getAmount()} / {@code isActive()}), or public fields ({@code amount}).</p>
     */
    public static void writeProvidedVoValidationMembers(
            CodeWriter w, Map<String, MetaObject> providedVos, Map<String, String> checkStems) {
        if (providedVos.isEmpty()) return;

        // Discover the full transitive closure of value objects (provided or nested inside a
        // provided VO) so nested VO validation delegates cleanly and handles cycles.
        Map<String, MetaObject> closure = new java.util.LinkedHashMap<>();
        for (MetaObject vo : providedVos.values()) {
            collectVoClosure(vo, closure);
        }
        Map<String, String> closureStems = providedVoCheckStems(closure);
        // Keep the top-level stems stable so annotation names match component annotations.
        closureStems.putAll(checkStems);

        for (MetaObject vo : providedVos.values()) {
            String stem = checkStems.get(vo.getName());
            String ann = "Provided" + stem + "Check";
            String validatorCls = "Provided" + stem + "Validator";
            w.blank();
            w.line("/** Model-declared validation constraint for @provided value object " + vo.getShortName() + ". */");
            w.line("@java.lang.annotation.Target({ java.lang.annotation.ElementType.FIELD, java.lang.annotation.ElementType.RECORD_COMPONENT })");
            w.line("@java.lang.annotation.Retention(java.lang.annotation.RetentionPolicy.RUNTIME)");
            w.line("@jakarta.validation.Constraint(validatedBy = " + validatorCls + ".class)");
            try (CodeWriter.Block a = w.block("public @interface " + ann + " {")) {
                w.line("String message() default \"invalid " + escapeJavaString(vo.getShortName()) + "\";");
                w.line("Class<?>[] groups() default {};");
                w.line("Class<? extends jakarta.validation.Payload>[] payload() default {};");
            }
            w.blank();
            try (CodeWriter.Block c = w.block(
                    "public static final class " + validatorCls
                        + " implements jakarta.validation.ConstraintValidator<" + ann + ", Object> {")) {
                w.line("@Override");
                try (CodeWriter.Block m = w.block(
                        "public boolean isValid(Object value, jakarta.validation.ConstraintValidatorContext ctx) {")) {
                    w.line("if (value == null) return true;");
                    try (CodeWriter.Block b = w.block("if (value instanceof java.util.Collection<?> __c) {")) {
                        w.line("boolean __ok = true;");
                        w.line("int __i = 0;");
                        try (CodeWriter.Block f = w.block("for (Object __el : __c) {")) {
                            w.line("if (__el != null && !__validateProvided" + stem + "(__el, ctx, java.util.List.of(Integer.valueOf(__i)))) __ok = false;");
                            w.line("__i++;");
                        }
                        w.line("return __ok;");
                    }
                    try (CodeWriter.Block b = w.block("if (value instanceof java.util.Map<?, ?> __m) {")) {
                        w.line("boolean __ok = true;");
                        try (CodeWriter.Block f = w.block("for (java.util.Map.Entry<?, ?> __en : __m.entrySet()) {")) {
                            w.line("if (__en.getValue() != null && !__validateProvided" + stem + "(__en.getValue(), ctx, java.util.List.of(new String[] { String.valueOf(__en.getKey()) }))) __ok = false;");
                        }
                        w.line("return __ok;");
                    }
                    w.line("return __validateProvided" + stem + "(value, ctx, java.util.List.of());");
                }
            }
        }

        for (MetaObject vo : closure.values()) {
            String stem = closureStems.get(vo.getName());
            w.blank();
            try (CodeWriter.Block m = w.block(
                    "private static boolean __validateProvided" + stem
                        + "(Object __v, jakarta.validation.ConstraintValidatorContext __ctx, java.util.List<Object> __prefix) {")) {
                w.line("boolean __ok = true;");
                writeProvidedVoFieldChecks(w, vo, closureStems, false);
                w.line("return __ok;");
            }
        }

        writeProvidedVoViolationHelper(w);
        writeProvidedPropReader(w);
    }

    /**
     * Write a direct {@code ValidationIssues}-populating validator method for a standalone
     * {@code @provided} value object (used by {@code SpringServiceRoutesGenerator} when an
     * operation's {@code @inputRef} is directly a {@code @provided} value object).
     */
    public static void writeProvidedVoDirectValidators(
            CodeWriter w, Map<String, MetaObject> providedVos, Map<String, String> checkStems) {
        if (providedVos.isEmpty()) return;
        Map<String, MetaObject> closure = new java.util.LinkedHashMap<>();
        for (MetaObject vo : providedVos.values()) collectVoClosure(vo, closure);
        Map<String, String> closureStems = providedVoCheckStems(closure);
        closureStems.putAll(checkStems);

        for (MetaObject vo : closure.values()) {
            String stem = closureStems.get(vo.getName());
            w.blank();
            try (CodeWriter.Block m = w.block(
                    "private static void __validateProvided" + stem
                        + "(Object __v, ValidationIssues __issues, java.util.List<Object> __prefix) {")) {
                w.line("if (__v == null) return;");
                writeProvidedVoFieldChecks(w, vo, closureStems, true);
            }
        }
        writeProvidedPropReader(w);
    }

    private static void collectVoClosure(MetaObject vo, Map<String, MetaObject> out) {
        if (vo == null || out.containsKey(vo.getName())) return;
        out.put(vo.getName(), vo);
        for (MetaField<?> field : vo.getMetaFields()) {
            MetaObject nested = nestedValueObjectOf(field);
            if (nested != null) collectVoClosure(nested, out);
        }
    }

    private static MetaObject nestedValueObjectOf(MetaField<?> field) {
        if (field instanceof ObjectField of && of.hasMetaAttr(ObjectField.ATTR_OBJECTREF)) {
            try {
                MetaObject ref = of.getObjectRef();
                if (ref != null && MetaObject.SUBTYPE_VALUE.equals(ref.getSubType())) return ref;
            } catch (RuntimeException ignored) { /* unresolved */ }
        }
        return SpringTypeMapper.mapValueObjectRefOf(field);
    }

    /**
     * Emit per-field validation statements for {@code vo}. When {@code directIssues} is false,
     * reports failures to a Jakarta {@code ConstraintValidatorContext __ctx} and sets {@code __ok = false};
     * when true, appends directly to {@code ValidationIssues __issues}.
     */
    private static void writeProvidedVoFieldChecks(
            CodeWriter w, MetaObject vo, Map<String, String> closureStems, boolean directIssues) {
        int idx = 0;
        for (MetaField<?> field : vo.getMetaFields()) {
            String fName = field.getName();
            String fLit = "\"" + escapeJavaString(fName) + "\"";
            String var = "__f" + (idx++);
            boolean isArray = field.isArrayType();
            boolean isString = field instanceof StringField;
            boolean required = isRequired(field);
            MetaObject nestedVo = nestedValueObjectOf(field);

            Integer lengthMin = null;
            Integer lengthMax = null;
            if (isString && !isArray) {
                LengthValidator lv = validator(field, LengthValidator.class);
                if (lv != null) {
                    lengthMin = attrInt(lv, LengthValidator.ATTR_MIN);
                    lengthMax = attrInt(lv, LengthValidator.ATTR_MAX);
                }
                Integer maxLen = attrInt(field, StringField.ATTR_MAX_LENGTH);
                if (maxLen != null) {
                    lengthMax = (lengthMax == null) ? maxLen : Math.min(lengthMax, maxLen);
                }
                if (required) {
                    if (lengthMin == null) lengthMin = 1;
                    else if (lengthMin == 0) lengthMin = null;
                }
            }
            RegexValidator rv = validator(field, RegexValidator.class);
            String regex = rv != null ? rv.resolvePattern() : null;

            NumericValidator nv = validator(field, NumericValidator.class);
            String numMin = (nv != null && nv.hasMetaAttr(NumericValidator.ATTR_MIN))
                ? nv.getMetaAttr(NumericValidator.ATTR_MIN).getValueAsString().trim() : null;
            String numMax = (nv != null && nv.hasMetaAttr(NumericValidator.ATTR_MAX))
                ? nv.getMetaAttr(NumericValidator.ATTR_MAX).getValueAsString().trim() : null;

            ArrayValidator av = validator(field, ArrayValidator.class);
            Integer arrMin = av != null ? attrInt(av, ArrayValidator.ATTR_MIN) : null;
            Integer arrMax = av != null ? attrInt(av, ArrayValidator.ATTR_MAX) : null;

            String stringFormat = (isString && !isArray && field.hasMetaAttr(StringField.ATTR_STRING_FORMAT))
                ? String.valueOf(field.getMetaAttr(StringField.ATTR_STRING_FORMAT).getValue()).trim() : null;

            List<String> enumValues = (field instanceof EnumField ef)
                ? SpringTypeMapper.effectiveEnumValues(ef) : List.of();

            boolean hasAnyRule = required || lengthMin != null || lengthMax != null
                || regex != null || numMin != null || numMax != null
                || arrMin != null || arrMax != null
                || StringField.STRING_FORMAT_EMAIL.equals(stringFormat)
                || StringField.STRING_FORMAT_HOSTNAME.equals(stringFormat)
                || !enumValues.isEmpty() || nestedVo != null;
            if (!hasAnyRule) continue;

            // Read the SAFE member name first (the one generated records use — `notify` ->
            // `notify_`), then the declared raw name so a class written under it still works.
            // A failure's path carries the JSON name.
            SpringNaming.FieldNames fn = SpringNaming.fieldNamesOf(field);
            String wireLit = fn.jsonLit();
            String escapedMember = fn.member();
            if (!escapedMember.equals(fName)) {
                w.line("Object " + var + " = __readProvidedProp(__v, \"" + escapeJavaString(escapedMember)
                    + "\", " + fLit + ");");
            } else {
                w.line("Object " + var + " = __readProvidedProp(__v, " + fLit + ");");
            }
            if (required) {
                try (CodeWriter.Block b = w.block("if (" + var + " == null) {")) {
                    emitProvidedFail(w, directIssues, "ValidationIssues.INVALID_TYPE", wireLit, "\"must not be null\"");
                }
            }
            try (CodeWriter.Block nonNull = w.block("if (" + var + " != null) {")) {
                if (lengthMin != null || lengthMax != null || regex != null
                        || StringField.STRING_FORMAT_EMAIL.equals(stringFormat)
                        || StringField.STRING_FORMAT_HOSTNAME.equals(stringFormat)) {
                    try (CodeWriter.Block cs = w.block("if (" + var + " instanceof CharSequence __s) {")) {
                        if (lengthMin != null) {
                            try (CodeWriter.Block b = w.block("if (__s.length() < " + lengthMin + ") {")) {
                                emitProvidedFail(w, directIssues, "ValidationIssues.TOO_SMALL", wireLit,
                                    "\"length must be at least " + lengthMin + "\"");
                            }
                        }
                        if (lengthMax != null) {
                            try (CodeWriter.Block b = w.block("if (__s.length() > " + lengthMax + ") {")) {
                                emitProvidedFail(w, directIssues, "ValidationIssues.TOO_BIG", wireLit,
                                    "\"length must be at most " + lengthMax + "\"");
                            }
                        }
                        if (regex != null) {
                            try (CodeWriter.Block b = w.block(
                                    "if (!java.util.regex.Pattern.compile(\"" + escapeJavaString(regex)
                                        + "\").matcher(__s).matches()) {")) {
                                emitProvidedFail(w, directIssues, "ValidationIssues.INVALID_FORMAT", wireLit,
                                    "\"must match pattern\"");
                            }
                        }
                        if (StringField.STRING_FORMAT_EMAIL.equals(stringFormat)) {
                            try (CodeWriter.Block b = w.block(
                                    "if (!java.util.regex.Pattern.compile(\"" + escapeJavaString(EMAIL_REGEX)
                                        + "\").matcher(__s).matches()) {")) {
                                emitProvidedFail(w, directIssues, "ValidationIssues.INVALID_FORMAT", wireLit,
                                    "\"must be a valid email\"");
                            }
                        } else if (StringField.STRING_FORMAT_HOSTNAME.equals(stringFormat)) {
                            try (CodeWriter.Block b = w.block(
                                    "if (!java.util.regex.Pattern.compile(\"" + escapeJavaString(HOSTNAME_REGEX)
                                        + "\").matcher(__s).matches()) {")) {
                                emitProvidedFail(w, directIssues, "ValidationIssues.INVALID_FORMAT", wireLit,
                                    "\"must be a valid hostname\"");
                            }
                        }
                    }
                }
                if (numMin != null || numMax != null) {
                    try (CodeWriter.Block nb = w.block("if (" + var + " instanceof Number __n) {")) {
                        w.line("java.math.BigDecimal __bd = new java.math.BigDecimal(__n.toString());");
                        if (numMin != null) {
                            try (CodeWriter.Block b = w.block(
                                    "if (__bd.compareTo(new java.math.BigDecimal(\"" + escapeJavaString(numMin) + "\")) < 0) {")) {
                                emitProvidedFail(w, directIssues, "ValidationIssues.TOO_SMALL", wireLit,
                                    "\"must be >= " + escapeJavaString(numMin) + "\"");
                            }
                        }
                        if (numMax != null) {
                            try (CodeWriter.Block b = w.block(
                                    "if (__bd.compareTo(new java.math.BigDecimal(\"" + escapeJavaString(numMax) + "\")) > 0) {")) {
                                emitProvidedFail(w, directIssues, "ValidationIssues.TOO_BIG", wireLit,
                                    "\"must be <= " + escapeJavaString(numMax) + "\"");
                            }
                        }
                    }
                }
                if (arrMin != null || arrMax != null) {
                    w.line("int __sz = (" + var + " instanceof java.util.Collection<?> __col) ? __col.size() : ("
                        + var + ".getClass().isArray() ? java.lang.reflect.Array.getLength(" + var + ") : -1);");
                    if (arrMin != null) {
                        try (CodeWriter.Block b = w.block("if (__sz >= 0 && __sz < " + arrMin + ") {")) {
                            emitProvidedFail(w, directIssues, "ValidationIssues.TOO_SMALL", wireLit,
                                "\"size must be at least " + arrMin + "\"");
                        }
                    }
                    if (arrMax != null) {
                        try (CodeWriter.Block b = w.block("if (__sz >= 0 && __sz > " + arrMax + ") {")) {
                            emitProvidedFail(w, directIssues, "ValidationIssues.TOO_BIG", wireLit,
                                "\"size must be at most " + arrMax + "\"");
                        }
                    }
                }
                if (!enumValues.isEmpty()) {
                    List<String> lits = new ArrayList<>(enumValues.size());
                    for (String ev : enumValues) lits.add("\"" + escapeJavaString(ev) + "\"");
                    String setExpr = "java.util.Set.of(" + String.join(", ", lits) + ")";
                    String msgLit = "\"must be one of " + escapeJavaString(String.join(", ", enumValues)) + "\"";
                    if (isArray) {
                        try (CodeWriter.Block cb = w.block("if (" + var + " instanceof java.util.Collection<?> __ec) {")) {
                            w.line("java.util.Set<String> __allowed = " + setExpr + ";");
                            try (CodeWriter.Block fe = w.block("for (Object __ev : __ec) {")) {
                                w.line("if (__ev == null) continue;");
                                w.line("String __es = (__ev instanceof Enum<?> __en) ? __en.name() : String.valueOf(__ev);");
                                try (CodeWriter.Block bad = w.block("if (!__allowed.contains(__es)) {")) {
                                    emitProvidedFail(w, directIssues, "ValidationIssues.INVALID_VALUE", wireLit, msgLit);
                                }
                            }
                        }
                    } else {
                        w.line("String __es = (" + var + " instanceof Enum<?> __en) ? __en.name() : String.valueOf(" + var + ");");
                        try (CodeWriter.Block bad = w.block("if (!" + setExpr + ".contains(__es)) {")) {
                            emitProvidedFail(w, directIssues, "ValidationIssues.INVALID_VALUE", wireLit, msgLit);
                        }
                    }
                }
                if (nestedVo != null) {
                    String nStem = closureStems.get(nestedVo.getName());
                    if (field instanceof com.metaobjects.field.MapField) {
                        try (CodeWriter.Block mb = w.block("if (" + var + " instanceof java.util.Map<?, ?> __nm) {")) {
                            try (CodeWriter.Block fe = w.block("for (java.util.Map.Entry<?, ?> __ne : __nm.entrySet()) {")) {
                                w.line("if (__ne.getValue() == null) continue;");
                                w.line("java.util.List<Object> __np = new java.util.ArrayList<>(__prefix);");
                                w.line("__np.add(" + wireLit + ");");
                                w.line("__np.add(new String[] { String.valueOf(__ne.getKey()) });");
                                if (directIssues) {
                                    w.line("__validateProvided" + nStem + "(__ne.getValue(), __issues, __np);");
                                } else {
                                    w.line("if (!__validateProvided" + nStem + "(__ne.getValue(), __ctx, __np)) __ok = false;");
                                }
                            }
                        }
                    } else if (isArray) {
                        try (CodeWriter.Block cb = w.block("if (" + var + " instanceof java.util.Collection<?> __nc) {")) {
                            w.line("int __ni = 0;");
                            try (CodeWriter.Block fe = w.block("for (Object __nel : __nc) {")) {
                                try (CodeWriter.Block nn = w.block("if (__nel != null) {")) {
                                    w.line("java.util.List<Object> __np = new java.util.ArrayList<>(__prefix);");
                                    w.line("__np.add(" + wireLit + ");");
                                    w.line("__np.add(Integer.valueOf(__ni));");
                                    if (directIssues) {
                                        w.line("__validateProvided" + nStem + "(__nel, __issues, __np);");
                                    } else {
                                        w.line("if (!__validateProvided" + nStem + "(__nel, __ctx, __np)) __ok = false;");
                                    }
                                }
                                w.line("__ni++;");
                            }
                        }
                    } else {
                        w.line("java.util.List<Object> __np = new java.util.ArrayList<>(__prefix);");
                        w.line("__np.add(" + wireLit + ");");
                        if (directIssues) {
                            w.line("__validateProvided" + nStem + "(" + var + ", __issues, __np);");
                        } else {
                            w.line("if (!__validateProvided" + nStem + "(" + var + ", __ctx, __np)) __ok = false;");
                        }
                    }
                }
            }
        }
    }

    private static void emitProvidedFail(CodeWriter w, boolean directIssues, String codeExpr, String fLit, String msgLit) {
        if (directIssues) {
            w.line("java.util.List<Object> __p = new java.util.ArrayList<>();");
            w.line("for (Object __seg : __prefix) __p.add((__seg instanceof String[] __k) ? __k[0] : __seg);");
            w.line("__p.add(" + fLit + ");");
            w.line("__issues.add(" + codeExpr + ", __p, " + msgLit + ");");
        } else {
            w.line("__addProvidedViolation(__ctx, __prefix, " + fLit + ", " + msgLit + ");");
            w.line("__ok = false;");
        }
    }

    private static void writeProvidedVoViolationHelper(CodeWriter w) {
        w.blank();
        w.text("""
            private static void __addProvidedViolation(jakarta.validation.ConstraintValidatorContext ctx, java.util.List<Object> prefix, String prop, String msg) {
                ctx.disableDefaultConstraintViolation();
                var __b = ctx.buildConstraintViolationWithTemplate(msg);
                java.util.function.Function<String, jakarta.validation.ConstraintValidatorContext.ConstraintViolationBuilder.NodeBuilderCustomizableContext> __add = __b::addPropertyNode;
                java.util.function.Supplier<jakarta.validation.ConstraintValidatorContext> __end = null;
                java.util.List<Object> __segs = new java.util.ArrayList<>(prefix);
                __segs.add(prop);
                Object __pendingIter = null;
                for (Object __seg : __segs) {
                    if (__seg instanceof Integer || __seg instanceof String[]) { __pendingIter = __seg; continue; }
                    var __node = __add.apply(String.valueOf(__seg));
                    if (__pendingIter == null) {
                        __add = __node::addPropertyNode;
                        __end = __node::addConstraintViolation;
                    } else {
                        var __at = __pendingIter instanceof Integer __i
                            ? __node.inIterable().atIndex(__i)
                            : __node.inIterable().atKey(((String[]) __pendingIter)[0]);
                        __add = __at::addPropertyNode;
                        __end = __at::addConstraintViolation;
                        __pendingIter = null;
                    }
                }
                __end.get();
            }
            """);
    }

    private static void writeProvidedPropReader(CodeWriter w) {
        w.blank();
        w.text("""
            private static Object __readProvidedProp(Object target, String... names) {
                Class<?> cls = target.getClass();
                for (String name : names) {
                    try {
                        if (!java.util.Set.of("clone", "finalize", "getClass", "hashCode", "notify", "notifyAll", "toString", "wait").contains(name)) {
                            java.lang.reflect.Method m = cls.getMethod(name);
                            if (m.getParameterCount() == 0) return m.invoke(target);
                        }
                    } catch (NoSuchMethodException ignored) {
                    } catch (ReflectiveOperationException e) {
                        throw new IllegalStateException("failed reading property '" + name + "' on " + cls.getName(), e);
                    }
                    String cap = Character.toUpperCase(name.charAt(0)) + name.substring(1);
                    for (String pfx : new String[] { "get", "is" }) {
                        try {
                            java.lang.reflect.Method m = cls.getMethod(pfx + cap);
                            if (m.getParameterCount() == 0 && m.getDeclaringClass() != Object.class) return m.invoke(target);
                        } catch (NoSuchMethodException ignored) {
                        } catch (ReflectiveOperationException e) {
                            throw new IllegalStateException("failed reading property '" + name + "' on " + cls.getName(), e);
                        }
                    }
                    try {
                        return cls.getField(name).get(target);
                    } catch (NoSuchFieldException ignored) {
                    } catch (IllegalAccessException e) {
                        throw new IllegalStateException("failed reading field '" + name + "' on " + cls.getName(), e);
                    }
                }
                String primary = names[0];
                String cap = Character.toUpperCase(primary.charAt(0)) + primary.substring(1);
                throw new IllegalStateException("provided value object " + cls.getName() + " has no public accessor '" + primary + "()', 'get" + cap + "()', 'is" + cap + "()', or public field '" + primary + "'");
            }
            """);
    }
}

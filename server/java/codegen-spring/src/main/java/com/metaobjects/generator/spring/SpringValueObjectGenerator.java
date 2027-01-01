package com.metaobjects.generator.spring;

// Eject note (ADR-0034, JVM eject design): these siblings stay in
// com.metaobjects.generator.spring when this generator is copied out via
// `mvn metaobjects:eject` and its own package is renamed — an explicit import, not
// same-package bare-name resolution, is what keeps the ejected copy compiling.
import com.metaobjects.generator.spring.SpringGeneratorSupport;
import com.metaobjects.generator.spring.SpringRedaction;
import com.metaobjects.generator.spring.SpringNaming;
import com.metaobjects.generator.spring.SpringJavaWriter;
import com.metaobjects.generator.spring.SpringEnumWriter;
import com.metaobjects.generator.spring.SpringRecordBuilder;
import com.metaobjects.generator.spring.SpringTypeMapper;

import com.metaobjects.config.WireFormat;
import com.metaobjects.field.EnumField;
import com.metaobjects.field.MetaField;
import com.metaobjects.generator.GeneratorException;
import com.metaobjects.generator.writer.CodeWriter;
import com.metaobjects.generator.GeneratorIOWriter;
import com.metaobjects.generator.direct.MultiFileDirectGeneratorBase;
import com.metaobjects.generator.util.GeneratorUtil;
import com.metaobjects.generator.util.RestSurfaceGate;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.object.MetaObject;

import java.io.IOException;
import java.io.OutputStream;
import java.io.PrintWriter;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.ArrayList;
import java.util.Collection;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import com.metaobjects.generator.spring.Fr019SharedEnum;
import com.metaobjects.generator.util.GeneratedFileWriter;

/**
 * Generator: one Java 21 {@code record} per value shape — every concrete {@code object.value},
 * and every concrete SOURCELESS {@code object.projection} (#210: pure shape, a legal template
 * payload target). It is THE Java type for that value object (ADR-0056), used everywhere:
 * <ul>
 *   <li>the entity tier — the component a {@code <Entity>Dto} / {@code <Entity>Patch} binds a
 *       value-object jsonb column to ({@link SpringDtoGenerator}), so a VO column POSTs and
 *       PATCHes with full nested validation (Program D);</li>
 *   <li>the template tier — a template's {@code @payloadRef} payload and a responding prompt's
 *       {@code @responseRef} reply ({@link SpringRenderHelperGenerator},
 *       {@link SpringOutputParserGenerator}), which declare no record of their own.</li>
 * </ul>
 *
 * <p>Its record carries jakarta bean-validation constraints on each member (reusing
 * {@link SpringGeneratorSupport#validationAnnotations(MetaField)}) plus {@code @Valid} on any nested
 * value-object member, so {@code validator.validate(bean)} cascades to depth &ge; 2 (spec section
 * 0). The record name is the value object's short name (e.g. {@code Marker}), emitted into the
 * value object's own Java package; {@link SpringTypeMapper} and the template tier reference it
 * fully-qualified.</p>
 *
 * <p>Emitting for every value shape, not only the ones an entity reaches, is what lets the template
 * tier drop its own copies: the old per-template {@code <Template>Payload} family was written into
 * each template's {@code prompts} package, and a value object shared across packages landed in only
 * one of them (#387).</p>
 *
 * <p>Args:</p>
 * <ul>
 *   <li>{@code outputDir} (required): output directory root.</li>
 *   <li>{@code emitToBuilder} (optional, default {@code false}): also write {@code toBuilder()} on
 *       each record that carries a {@code builder()}, to copy a record with some values changed.</li>
 * </ul>
 */
public class SpringValueObjectGenerator extends MultiFileDirectGeneratorBase<MetaObject> {

    /** Optional arg: the package the output imports the decimal wire classes from. */
    public static final String ARG_RUNTIME_PACKAGE = "runtimePackage";
    /** The default package of the shipped helper runtime ({@code CanonicalDecimal*}). */
    public static final String RUNTIME_PACKAGE = "com.metaobjects.generator.spring.runtime";

    /** Optional arg, default false: write {@code toBuilder()} beside each record's {@code builder()}. */
    public static final String ARG_EMIT_TO_BUILDER = "emitToBuilder";

    private String runtimePackage = RUNTIME_PACKAGE;
    private boolean emitToBuilder;

    /**
     * FR-019 / ADR-0026 per-port config for resolving {@code @provided} enum and {@code @provided}
     * {@code object.value} namespaces, parsed from the same {@code providedEnumNamespace} /
     * {@code providedEnumPackages} generator args {@link SpringDtoGenerator} reads — a value-object
     * field may equally reach a shared/{@code @provided} declaration, and the two generators must
     * resolve it to the SAME reference.
     */
    private Fr019SharedEnum.ProvidedEnumConfig fr019Config =
        new Fr019SharedEnum.ProvidedEnumConfig(null, java.util.Map.of());

    @Override
    protected Class<MetaObject> getFilterClass() {
        return MetaObject.class;
    }

    /** The project's wire setting for the current run (ADR-0019 Amendment 2). */
    private WireFormat wire = WireFormat.DEFAULT;

    /** Names of the classes bound from a write route's request body, for the current run. */
    private Set<String> requestBodies = Set.of();

    @Override
    public void execute(MetaDataLoader loader) {
        parseArgs();
        runtimePackage = getArg(ARG_RUNTIME_PACKAGE, RUNTIME_PACKAGE);
        emitToBuilder = Boolean.parseBoolean(getArg(ARG_EMIT_TO_BUILDER, "false"));
        wire = loader.getRoot().getWireFormat();
        Path outRoot = Paths.get(outDir.getAbsolutePath());
        fr019Config = Fr019SharedEnum.ProvidedEnumConfig.of(
            getArg("providedEnumNamespace"), getArg("providedEnumPackages"));
        List<MetaObject> shapes = valueShapes(loader);
        if (Boolean.parseBoolean(getArg(Fr019SharedEnum.ARG_EMIT_SHARED_ENUMS, "false"))) {
            Fr019SharedEnum.emitMaterialized(loader, outRoot);
        }
        requestBodies = RestSurfaceGate.requestBodyShapes(loader);
        for (MetaObject vo : shapes) {
            if (!isSelected(vo)) continue;
            emit(vo, outRoot);
        }
    }

    /**
     * Every value shape this generator emits a record for: each concrete {@code object.value},
     * and each concrete sourceless {@code object.projection}. Sorted by FQN, so emission is
     * deterministic whatever the load order.
     */
    static List<MetaObject> valueShapes(MetaDataLoader loader) {
        List<MetaObject> out = new ArrayList<>();
        for (MetaObject obj : GeneratorUtil.ownMetaObjects(loader)) {
            if (GeneratorUtil.isAbstract(obj)) continue;
            // #210 — value, or SOURCELESS projection (ADR-0039: a source anywhere in the
            // extends chain binds it to a backing store, and then its type is the entity
            // tier's DTO, not a value record). The same predicate the template tier's
            // @payloadRef resolution applies.
            if (SpringNaming.isLegalPayloadTarget(obj)) out.add(obj);
        }
        out.addAll(GeneratorUtil.reachedImportedValueObjects(loader));
        // ADR-0026: @provided value objects are supplied externally — emit NO record/file for them.
        // Own-only check (ADR-0039): a non-provided VO extending a @provided VO IS materialized.
        out.removeIf(Fr019SharedEnum::isProvidedValueObject);
        out.sort(java.util.Comparator.comparing(MetaObject::getName));
        return out;
    }

    private void emit(MetaObject vo, Path outRoot) {
        String[] split = SpringNaming.splitFqn(vo.getName());
        String pkg = split[0];
        String recordName = split[1];

        List<MetaField> fields = new ArrayList<>(vo.getMetaFields());
        java.util.Map<String, MetaObject> providedVos = SpringGeneratorSupport.providedValueObjectsIn(fields);
        java.util.Map<String, String> providedStems = SpringGeneratorSupport.providedVoCheckStems(providedVos);
        List<String> annotations = new ArrayList<>(fields.size());
        boolean usesValidation = false;
        boolean usesValid = false;
        for (MetaField field : fields) {
            String a = SpringGeneratorSupport.validationAnnotations(field);
            // valueObjectRefOf, not isValueObjectJsonbField: it spans BOTH shapes that carry a
            // value object (field.object @objectRef and field.map @objectRef). The entity DTO
            // cascades into a map of value objects; a VO nesting the same shape must too, or
            // the nested constraints go unenforced one level down.
            if (SpringGeneratorSupport.valueObjectRefOf(field) != null) {
                a = a.isEmpty() ? "@Valid" : "@Valid " + a;
                usesValid = true;
            }
            if (!a.isEmpty()) usesValidation = true;
            String providedCheck = SpringGeneratorSupport.providedVoCheckAnnotation(field, providedStems);
            if (!providedCheck.isEmpty()) {
                a = a.isEmpty() ? providedCheck : a + " " + providedCheck;
            }
            annotations.add(a);
        }

        SpringJavaWriter w = new SpringJavaWriter();
        if (!pkg.isEmpty()) w.packageName(pkg);
        // ADR-0019 Amendment 1: a decimal component binds the canonical serializer / strict
        // deserializer, so a value object nested in a DTO's jsonb column writes the W1 string too.
        boolean usesDecimal = fields.stream()
            .anyMatch(f -> SpringGeneratorSupport.isDecimalComponent(componentTypeFr019(f, vo)));
        if (usesDecimal) {
            for (String fqn : SpringGeneratorSupport.decimalAnnotationImports(runtimePackage, wire)) w.use(fqn);
        }
        // field.duration: a Duration component binds the canonical serializer / strict deserializer.
        boolean usesDuration = wire.durationsIso() && fields.stream()
            .anyMatch(f -> SpringGeneratorSupport.isDurationComponent(componentTypeFr019(f, vo)));
        if (usesDuration) {
            w.use("com.fasterxml.jackson.databind.annotation.JsonDeserialize");
            for (String fqn : SpringGeneratorSupport.durationAnnotationImports(
                    runtimePackage, usesDecimal && wire.decimalsAsString())) {
                w.use(fqn);
            }
        }
        if (usesValid) w.use("jakarta.validation.Valid");
        if (usesValidation) w.use("jakarta.validation.constraints.*");
        // ADR-0019 Amendment 2: the NON_NULL annotation is emitted only when the project asks
        // for omitted null members; native and emit leave Jackson's own null-with-key behaviour.
        boolean omitNulls = wire.omitNullMembers();
        if (omitNulls) w.use("com.fasterxml.jackson.annotation.JsonInclude");
        w.line("/** GENERATED — value object " + recordName + ". " + GeneratorUtil.EDIT_NOTE + " */");
        if (omitNulls) w.line("@JsonInclude(JsonInclude.Include.NON_NULL)");
        // A member the value object does not declare is DROPPED, never rejected, whatever
        // FAIL_ON_UNKNOWN_PROPERTIES the host's ObjectMapper carries: api.unknownFields judges a
        // request body's top level only, so a nested undeclared key binds like the DTO's own. Only a
        // value object nested in a write route's body is one; a payload or parser target is not.
        if (requestBodies.contains(vo.getName())) {
            w.line("@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown = true)");
        }
        SpringNaming.checkRecordComponentCollisions(vo.getName(), fields);
        w.line("public record " + recordName + "(");
        List<String[]> components = new ArrayList<>(fields.size());
        w.deeper(1, () -> {
            for (int i = 0; i < fields.size(); i++) {
                MetaField field = fields.get(i);
                String type = componentTypeFr019(field, vo);
                // A field named notify/wait/toString/… cannot BE a record component (JLS 8.10.3),
                // so it is escaped here and pinned back to its declared name on the wire.
                String component = SpringNaming.recordComponentName(field.getName());
                w.line(SpringGeneratorSupport.recordComponentDeclaration(
                    annotations.get(i), type, component, field, runtimePackage, wire)
                    + (i < fields.size() - 1 ? "," : ""));
                components.add(new String[] { type, component });
            }
        });
        // A value object is constructed by its caller, so it carries the Java builder (#365).
        Set<String> credentials = SpringGeneratorSupport.credentialComponents(vo);
        if (!hasEnumDecls(vo, fields) && !SpringRecordBuilder.applies(recordName, components)
                && !SpringRedaction.hides(components, credentials) && providedVos.isEmpty()) {
            w.line(") {}");
        } else {
            try (CodeWriter.Block body = w.block(") {")) {
                writeEnumDecls(w, vo, fields);
                SpringRedaction.writeToString(w, recordName, components, credentials);
                SpringRecordBuilder.writeMembers(w, recordName, components, emitToBuilder);
                SpringGeneratorSupport.writeProvidedVoValidationMembers(w, providedVos, providedStems);
            }
        }

        try {
            Path outFile = outRoot.resolve(pkg.replace('.', '/')).resolve(recordName + ".java");
            GeneratedFileWriter.write(outFile, w.toString(), vo);
        } catch (IOException e) {
            throw new GeneratorException(
                "failed writing value object " + recordName + ".java for " + vo.getName() + ": " + e, e);
        }
    }

    /**
     * FR-019-aware component type for a value-object field. A {@code field.enum} resolving to a
     * package-level shared enum is typed by the materialized standalone type (a bare {@code E}
     * in the same package, else its FQN) or — when {@code @provided} — the configured external
     * {@code <ns>.E}; an enum array wraps it in {@code List<…>}. Every other field (including
     * inline enums) delegates verbatim to {@link SpringGeneratorSupport#componentType}, so the inline
     * default stays byte-identical. Mirrors {@link SpringDtoGenerator}'s own
     * {@code componentTypeFr019} — the two generators resolve a shared field to the SAME
     * reference because both call {@link Fr019SharedEnum#sharedEnumForField}.
     */
    private String componentTypeFr019(MetaField<?> field, MetaObject owner) {
        String fr019 = Fr019SharedEnum.fr019ComponentTypeOrNull(field, owner, fr019Config);
        if (fr019 != null) return fr019;
        return SpringGeneratorSupport.componentType(field, owner);
    }

    /**
     * Write the nested {@code public enum <Name> { <members> }} declarations for the value object's INLINE
     * enum members, deduped by enum-type name — mirrors {@link SpringDtoGenerator}'s record body.
     * A field resolving to a package-level shared enum (materialized standalone or
     * {@code @provided} externally) is referenced, never nested — skipped here, the same guard
     * {@code SpringDtoGenerator.writeEnumDecls} applies. A VO with no own enum members writes
     * nothing (the common case).
     */
    protected static void writeEnumDecls(CodeWriter w, MetaObject owner, List<MetaField> fields) {
        Set<String> seen = new LinkedHashSet<>();
        for (MetaField<?> field : fields) {
            if (!(field instanceof EnumField ef)) continue;
            if (Fr019SharedEnum.sharedEnumForField(field) != null) continue;
            List<String> values = SpringTypeMapper.effectiveEnumValues(ef);
            if (values.isEmpty()) continue;
            String typeName = SpringTypeMapper.enumTypeName(owner, ef);
            if (!seen.add(typeName)) continue;
            SpringEnumWriter.write(
                w, typeName, values, SpringTypeMapper.intValueMap(ef), SpringTypeMapper.stringValueMap(ef));
        }
    }

    /** Whether {@link #writeEnumDecls} writes anything for {@code fields}. */
    protected static boolean hasEnumDecls(MetaObject owner, List<MetaField> fields) {
        for (MetaField<?> field : fields) {
            if (field instanceof EnumField ef && Fr019SharedEnum.sharedEnumForField(field) == null
                    && !SpringTypeMapper.effectiveEnumValues(ef).isEmpty()) {
                return true;
            }
        }
        return false;
    }

    // === MultiFileDirectGeneratorBase abstract-method stubs ====================
    // Whole files are written in execute(); the parent's print-writer pipeline is unused.
    @Override
    protected void writeSingleFile(MetaObject md, GeneratorIOWriter<?> writer) { /* unused */ }

    @Override
    @SuppressWarnings({ "unchecked", "rawtypes" })
    protected <T extends GeneratorIOWriter> T getSingleWriter(
            MetaDataLoader loader, MetaObject md, PrintWriter pw) {
        return null;
    }

    @Override
    @SuppressWarnings({ "unchecked", "rawtypes" })
    protected <T extends GeneratorIOWriter> T getFinalWriter(
            MetaDataLoader loader, OutputStream out) {
        return null;
    }

    @Override
    protected void writeFinalFile(Collection<MetaObject> metadata, GeneratorIOWriter<?> writer) { /* none */ }

    @Override
    protected String getSingleOutputFilePath(MetaObject md) {
        return SpringNaming.splitFqn(md.getName())[0].replace('.', '/');
    }

    @Override
    protected String getSingleOutputFilename(MetaObject md) {
        return SpringNaming.splitFqn(md.getName())[1] + ".java";
    }
}

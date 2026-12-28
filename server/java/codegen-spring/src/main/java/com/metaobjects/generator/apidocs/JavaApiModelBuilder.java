package com.metaobjects.generator.apidocs;

// Eject note (ADR-0034 Amendment 8): `mvn metaobjects:eject` copies this file with the rest of the
// api reference. The siblings below stay in their packages as engine, so each is imported by name.
import com.metaobjects.MetaData;
import com.metaobjects.attr.MetaAttribute;
import com.metaobjects.field.CredentialFields;
import com.metaobjects.field.FieldInput;
import com.metaobjects.field.InputMode;
import com.metaobjects.field.MetaField;
import com.metaobjects.generator.apidocs.GeneratorApplicability;
import com.metaobjects.generator.spring.Fr019SharedEnum;
import com.metaobjects.generator.spring.SpringJavaWriter;
import com.metaobjects.generator.spring.FindInbound;
import com.metaobjects.generator.spring.SpringM2mSupport;
import com.metaobjects.generator.spring.SpringNaming;
import com.metaobjects.generator.spring.SpringGeneratorSupport;
import com.metaobjects.io.util.IOUtil;
import com.metaobjects.generator.util.GeneratorUtil;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.generator.util.RestSurfaceGate;
import com.metaobjects.object.AppendOnly;
import com.metaobjects.object.MetaObject;
import com.metaobjects.screens.GroupViewEntry;
import com.metaobjects.screens.MetaGroup;
import com.metaobjects.screens.MetaGroups;
import com.metaobjects.template.MetaTemplate;
import com.metaobjects.template.OutputTemplate;
import com.metaobjects.template.TemplateConstants;
import com.metaobjects.validator.MetaValidator;

import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;

/**
 * Builds a {@link JavaApiModel} — the per-project enumeration of the generated
 * Java SDK surface — from a loaded {@link MetaDataLoader}.
 *
 * <p>This is the <i>accurate-by-construction</i> half of the api-docs pipeline:
 * every documented symbol name comes from the {@link SpringNaming} /
 * {@link SpringM2mSupport} name seam (never re-concatenated here), and every
 * inclusion decision comes from the corresponding generator's
 * {@code appliesTo(...)} predicate (never re-implemented here). The result is
 * that what this builder documents == what the generators emit, by sharing the
 * single source of truth rather than mirroring it.</p>
 *
 * <h2>Per-category enumeration</h2>
 * <ul>
 *   <li><b>Objects</b> (iterated via {@link MetaDataLoader#getMetaObjects()}):
 *       each object yields a {@link ApiSymbolKind#MODEL} symbol. Entities
 *       ({@code object.entity}) additionally yield DTO / VALIDATION / DATA_ACCESS /
 *       REST / FILTER / TRACE symbols gated by the matching {@code appliesTo}. A
 *       projection ({@code object.projection}) is a read-only model and yields a
 *       read DTO only (no VALIDATION / DATA_ACCESS / REST / FILTER — those
 *       generators gate on a writable table entity and skip a projection). A value
 *       object ({@code object.value}) yields MODEL only. A SERVED report
 *       ({@code object.report} over a view, FR-044) is documented from its read model
 *       ({@code RestSurfaceGate.restShapeOf}): the row DTO, the read-only repository
 *       seam, the one {@code GET} list route and the filter allowlist, and no MODEL.
 *       A report that is not served yields no unit.</li>
 *   <li><b>Templates</b> (iterated via the resolving
 *       {@code loader.getRoot().getChildren(MetaTemplate.class, true)}): each template yields PAYLOAD / RENDER /
 *       PROMPT / OUTPUT_PARSER symbols gated by the matching {@code appliesTo}.</li>
 * </ul>
 *
 * <h2>Field shapes</h2>
 * <ul>
 *   <li>DTO and VALIDATION symbols carry the entity's per-field shape via
 *       {@link JavaFieldShapes#dtoFields(MetaObject)}; PAYLOAD symbols carry the
 *       response/payload value object's own record shape via
 *       {@link JavaFieldShapes#payloadFieldsOf(com.metaobjects.object.MetaObject, MetaDataLoader)},
 *       the record {@link #payloadValueObject} resolves to. Both derive types/optionality
 *       from the real generators (drift-proof).</li>
 *   <li>A VALIDATION symbol is emitted alongside each DTO (the Jakarta
 *       constraints live on the DTO record), carrying the same required/optional
 *       field shape.</li>
 * </ul>
 *
 * <h2>Deferred</h2>
 * <ul>
 *   <li>EXTRACTOR is emitted per concrete flavored OBJECT by
 *       {@code JavaObjectCodeGenerator} only when run with a concrete
 *       {@code flavor} arg (pojoAware / valueObject); that is a generator-config
 *       choice not present in the loaded metadata, and there is no
 *       {@code appliesTo} predicate for it. To stay drift-proof (document only
 *       what the loaded model determines), no EXTRACTOR symbol is emitted here.</li>
 *   <li>{@code example} (symbol- and unit-level) and {@code throwsNote} are null
 *       — filled in later phases. {@code returns} is populated where a single
 *       return surface is meaningful (DATA_ACCESS, RENDER); null otherwise.</li>
 * </ul>
 */
public final class JavaApiModelBuilder {

    private final GeneratorApplicability applies;
    private final Fr019SharedEnum.ProvidedEnumConfig fr019Config;

    /** A builder that documents what the packaged generators emit for. */
    public JavaApiModelBuilder() {
        this(GeneratorApplicability.packaged());
    }

    /** @param applies what each documented generator emits for; see {@link GeneratorApplicability}. */
    public JavaApiModelBuilder(GeneratorApplicability applies) {
        this(applies, new Fr019SharedEnum.ProvidedEnumConfig(null, java.util.Map.of()));
    }

    /** @param fr019Config namespaces for {@code @provided} enums and {@code @provided} value objects. */
    public JavaApiModelBuilder(GeneratorApplicability applies, Fr019SharedEnum.ProvidedEnumConfig fr019Config) {
        this.applies = applies;
        this.fr019Config = fr019Config == null
            ? new Fr019SharedEnum.ProvidedEnumConfig(null, java.util.Map.of()) : fr019Config;
    }

    /** Build the SDK-surface model for {@code project} from the loaded {@code loader}. */
    public JavaApiModel build(MetaDataLoader loader, String project) {
        List<ApiUnit> units = new ArrayList<>();

        // Objects: one unit per object.entity / object.value (entity vs value drives
        // which symbol categories appliesTo lets through).
        for (MetaObject obj : loader.getMetaObjects()) {
            // FR-044 Plan 3: a SERVED report (its read source is a view) is documented from
            // its read model, the same object the generators emit from, so documented ==
            // generated. A report that is not served generates nothing and gets no unit.
            MetaObject shape = RestSurfaceGate.restShapeOf(obj);
            if (shape == null) continue;
            ApiUnit unit = buildObjectUnit(shape, loader);
            if (unit != null) {
                units.add(unit);
            }
        }

        // Templates: one unit per template.* node under the model root.
        // ADR-0039: root-scan discipline — resolving children accessor.
        for (MetaTemplate tmpl : loader.getRoot().getChildren(MetaTemplate.class, true)) {
            units.add(buildTemplateUnit(tmpl, loader));
        }

        return new JavaApiModel(project, units);
    }

    // ----- objects -----------------------------------------------------------

    private ApiUnit buildObjectUnit(MetaObject obj, MetaDataLoader loader) {
        String[] split = SpringNaming.splitFqn(obj.getName());
        String javaPkg = SpringNaming.toJavaPackage(split[0]);
        String shortName = split[1];
        boolean entity = MetaObject.SUBTYPE_ENTITY.equals(obj.getSubType());
        boolean projection = MetaObject.SUBTYPE_PROJECTION.equals(obj.getSubType());
        boolean report = GeneratorUtil.isReport(obj); // a served report's read model (see build)
        String unitKind = entity ? "entity" : projection ? "projection" : report ? "report" : "value";

        List<ApiSymbol> symbols = new ArrayList<>();

        // MODEL — documented only for concrete objects. Abstract objects cannot be
        // instantiated, so we do not document a MODEL symbol for them (documented is a
        // subset of generated). A concrete value object / projection → MODEL only (plus
        // a read DTO for a projection, below).
        // A report has NO model symbol: the Java model tier generates no class for one
        // (GeneratorUtil.getFilteredMetaData drops reports); its row is the DTO below.
        if (!IOUtil.isAbstract(obj) && !report && !Fr019SharedEnum.isProvidedValueObject(obj)) {
            symbols.add(symbol(
                shortName, ApiSymbolKind.MODEL, fqn(javaPkg, shortName),
                "class " + shortName,
                entity ? "the in-memory model object"
                    : projection ? "the in-memory read model (read-only projection)"
                    : "the in-memory value object"));
        }

        // DTO — the wire shape. Emitted for any concrete object.entity OR concrete
        // object.projection (a projection is a read-only wire model). The inclusion
        // decision is delegated to the generator's appliesTo so documented == generated.
        if (applies.dto().test(obj)) {
            String dto = SpringNaming.dtoName(shortName);
            List<FieldShape> dtoFields = JavaFieldShapes.dtoFields(obj, fr019Config);
            symbols.add(symbolWithFields(
                dto, ApiSymbolKind.DTO, fqn(javaPkg, dto),
                "record " + dto,
                projection ? "the read-only wire / serialization shape"
                    : report ? "the read-only row of the report's view, one component per derived field"
                    : "the wire / serialization shape",
                dtoFields));

            // VALIDATION — the validated create/update payload shape. Documented only
            // for an entity: a projection is read-only and is never a create/update
            // body, so no write-validation surface is documented for it. The Jakarta
            // constraints live on the SAME DTO record's components, so the validation
            // symbol names the DTO record and carries the same required/optional shape.
            if (entity) {
                symbols.add(symbolWithFields(
                    dto, ApiSymbolKind.VALIDATION, fqn(javaPkg, dto),
                    "record " + dto,
                    "Bean-validation (Jakarta) constraints on the create/update payload",
                    dtoFields));
            }
        }

        // DATA_ACCESS / REST / FILTER / TRACE — the write + queryable surfaces. Each
        // generator's appliesTo gates on a writable table entity and returns false for a
        // projection (and for a value object), so a projection is documented as read DTO
        // only, never a repository / controller / filter / trace surface.

        // DATA_ACCESS — one repository interface symbol; signature lists the
        // CRUD methods plus one find<Rel> per resolved M:N.
        if (SpringGeneratorSupport.repositoryAppliesTo(obj)) {
            String repo = SpringNaming.repositoryName(shortName);
            String dto = SpringNaming.dtoName(shortName);
            symbols.add(symbol(
                repo, ApiSymbolKind.DATA_ACCESS, fqn(javaPkg, repo),
                repositorySignature(repo, dto, obj, loader),
                "data access — consumer implements this interface",
                "Optional<" + dto + "> / List<" + dto + "> / boolean"));
        }

        // REST — one symbol per verb+path the controller registers.
        if (applies.routes().test(obj)) {
            addRestSymbols(symbols, obj, javaPkg, shortName, loader);
        }

        // FILTER — the per-entity sort/filter allowlist.
        if (applies.filterAllowlist().test(obj)) {
            String filter = SpringNaming.filterAllowlistName(shortName);
            symbols.add(symbol(
                filter, ApiSymbolKind.FILTER, fqn(javaPkg, filter),
                "final class " + filter,
                "the sortable-field + filter-operator allowlist"));
        }

        // TRACE — the LLM-trace persistence helper (only when a prompt with
        // @responseRef is present, per the generator's appliesTo).
        if (applies.traceHelper().test(obj)) {
            String trace = SpringNaming.traceHelperName(shortName);
            symbols.add(symbol(
                trace, ApiSymbolKind.TRACE, fqn(javaPkg, trace),
                "final class " + trace,
                "persists an LLM call trace as a typed object"));
        }

        // An object that yields no symbols (e.g. an abstract object: no MODEL, and
        // every entity generator's appliesTo also skips abstracts) produces no unit
        // at all — never an empty unit.
        if (symbols.isEmpty()) {
            return null;
        }
        return new ApiUnit(shortName, javaPkg, unitKind, symbols, null, viewGroupLines(obj));
    }

    private static List<String> viewGroupLines(MetaObject obj) {
        List<MetaGroup> groups = MetaGroups.groups(obj);
        if (groups.isEmpty()) return List.of();
        List<String> out = new ArrayList<>();
        for (MetaGroup g : groups) {
            String groupName = g.getShortName();
            List<GroupViewEntry> entries = MetaGroups.groupViews(obj, groupName);
            List<String> quotedViews = new ArrayList<>();
            for (GroupViewEntry e : entries) quotedViews.add("`" + e.text() + "`");
            String viewsPart = quotedViews.isEmpty() ? "none" : String.join(", ", quotedViews);
            List<String> parts = new ArrayList<>();
            parts.add("`" + groupName + "`");
            parts.add("views: " + viewsPart);

            if (MetaGroup.NAME_CREATE.equals(groupName) || MetaGroup.NAME_UPDATE.equals(groupName)) {
                InputMode mode = MetaGroup.NAME_CREATE.equals(groupName) ? InputMode.CREATE : InputMode.UPDATE;
                String discriminator = obj.hasMetaAttr("discriminator", true)
                    ? obj.getMetaAttr("discriminator", true).getValueAsString()
                    : null;
                boolean refused = mode == InputMode.UPDATE && AppendOnly.isAppendOnly(obj);
                List<String> accepted = new ArrayList<>();
                Set<String> seen = new LinkedHashSet<>();
                for (GroupViewEntry e : entries) {
                    if (!(e.field() instanceof MetaField<?> mf)) continue;
                    String fn = mf.getShortName();
                    if (refused || seen.contains(fn)) continue;
                    if (mode == InputMode.UPDATE && discriminator != null && !discriminator.isEmpty() && discriminator.equals(fn)) continue;
                    boolean formExcluded = false;
                    if (mf.hasMetaAttr("formExclude", true)) {
                        MetaAttribute attr = mf.getMetaAttr("formExclude", true);
                        Object v = attr.getValue();
                        formExcluded = (v instanceof Boolean b && b) || "true".equalsIgnoreCase(attr.getValueAsString());
                    }
                    boolean writeDenied = formExcluded || CredentialFields.isCredential(mf);
                    if (FieldInput.takesInput(obj, mf, mode) && !writeDenied) {
                        seen.add(fn);
                        accepted.add("`" + fn + "`");
                    }
                }
                parts.add("accepts: " + (accepted.isEmpty() ? "none" : String.join(", ", accepted)));
            }

            List<String> validatorItems = new ArrayList<>();
            Set<String> seenViews = new LinkedHashSet<>();
            for (GroupViewEntry e : entries) {
                if (e.view() == null) continue;
                String vn = e.view().getShortName();
                String viewRef = e.field() != null && vn != null && !vn.isEmpty()
                    ? e.field().getShortName() + "." + vn
                    : e.text();
                if (seenViews.contains(viewRef)) continue;
                List<String> vList = new ArrayList<>();
                for (MetaData c : MetaGroups.effectiveChildrenInOrder(e.view())) {
                    if (!MetaValidator.TYPE_VALIDATOR.equals(c.getType())) continue;
                    String valName = c.getShortName();
                    String sub = c.getSubType();
                    vList.add(valName != null && !valName.isEmpty()
                        ? "`" + valName + "` `validator." + sub + "`"
                        : "`validator." + sub + "`");
                }
                if (vList.isEmpty()) continue;
                seenViews.add(viewRef);
                validatorItems.add("`" + viewRef + "` (" + String.join(", ", vList) + ")");
            }
            if (!validatorItems.isEmpty()) {
                parts.add("view validators: " + String.join(", ", validatorItems));
            }

            out.add(String.join(" · ", parts));
        }
        return out;
    }

    private void addRestSymbols(List<ApiSymbol> symbols, MetaObject obj,
                                String javaPkg, String shortName, MetaDataLoader loader) {
        String controllerFqn = fqn(javaPkg, SpringNaming.controllerName(shortName));
        String base = SpringNaming.controllerPath(obj);
        addRest(symbols, controllerFqn, "GET " + base, "list with pagination / sort / filters");

        // FR-044 — a served report is a list and nothing else (Table G): it has no identity,
        // so no item route, and the collection POST it refuses is not an operation a caller
        // can use.
        if (GeneratorUtil.isReport(obj)) return;

        // F22 — a read-only projection's controller serves the reads and REFUSES every write
        // verb with 405. Those refusals are not operations a caller can use, so, like every
        // other port, the page lists the reads only: GET list, and GET by id when the
        // projection declares an identity. Documenting the writable verb list would be the
        // precise drift this builder exists to prevent: the emitted controller has no create
        // path, and a keyless projection has no /{id} route to document at all.
        if (RestSurfaceGate.isReadOnly(obj)) {
            if (RestSurfaceGate.hasItemRoute(obj)) {
                addRest(symbols, controllerFqn, "GET " + base + "/{id}", "fetch one by id");
            }
            return;   // a projection declares no M:N relationships to traverse
        }

        boolean hasItem = !RestSurfaceGate.hasCompositeKey(obj);
        if (hasItem) addRest(symbols, controllerFqn, "GET " + base + "/{id}", "fetch one by id");
        addRest(symbols, controllerFqn, "POST " + base, "create");
        if (hasItem && !AppendOnly.isAppendOnly(obj, loader.getRoot())) {
            addRest(symbols, controllerFqn, "PATCH " + base + "/{id}", "update");
            // One handler serves both verbs (`method = { PATCH, PUT }` in the emitted controller).
            addRest(symbols, controllerFqn, "PUT " + base + "/{id}", "update (PUT alias)");
            addRest(symbols, controllerFqn, "DELETE " + base + "/{id}", "delete");
        }
        for (SpringM2mSupport.M2mNav nav : SpringM2mSupport.resolve(obj, loader)) {
            addRest(symbols, controllerFqn,
                "GET " + base + "/{id}/" + nav.relationName(),
                "M:N traversal — the related " + nav.targetShortName() + " rows");
        }
    }

    private void addRest(List<ApiSymbol> symbols, String controllerFqn, String verbPath, String usage) {
        symbols.add(symbol(verbPath, ApiSymbolKind.REST, controllerFqn, verbPath, usage));
    }

    /** Stable human signature listing the repository interface methods + M:N finders. */
    private String repositorySignature(String repo, String dto, MetaObject obj, MetaDataLoader loader) {
        SpringJavaWriter w = new SpringJavaWriter();
        try (var cls = w.block("interface " + repo + " {")) {
            w.line("List<" + dto + "> list(int limit, int offset, SortClause sort, List<FilterPredicate> filters);");
            w.line("long count(List<FilterPredicate> filters);");
            // F22 — the read-only seam a projection actually gets: findById only when it is
            // addressable, and nothing that writes. Listing create/update/delete here would
            // document four methods the emitted interface does not declare.
            if (RestSurfaceGate.isReadOnly(obj)) {
                if (RestSurfaceGate.hasItemRoute(obj)) {
                    w.line("Optional<" + dto + "> findById(Long id);");
                }
            } else {
                boolean hasItem = !RestSurfaceGate.hasCompositeKey(obj);
                if (hasItem) w.line("Optional<" + dto + "> findById(Long id);");
                w.line(dto + " create(" + dto + " dto);");
                if (hasItem && !AppendOnly.isAppendOnly(obj, loader.getRoot())) {
                    w.line("Optional<" + dto + "> update(Long id, " + dto + " dto);");
                    w.line("boolean delete(Long id);");
                }
                for (SpringM2mSupport.M2mNav nav : SpringM2mSupport.resolve(obj, loader)) {
                    w.line("List<" + nav.targetDtoType() + "> " + SpringGeneratorSupport.m2mFinderName(nav.relationName())
                        + "(Long sourceId" + SpringGeneratorSupport.targetSubtypeParam(nav) + ", int limit, int offset);");
                }
            }
        }
        // A signature is shown inline, so it carries no trailing line break.
        return w.toString().stripTrailing();
    }

    // ----- templates ---------------------------------------------------------

    private ApiUnit buildTemplateUnit(MetaTemplate tmpl, MetaDataLoader loader) {
        String[] split = SpringNaming.splitFqn(tmpl.getName());
        String javaPkg = SpringNaming.toJavaPackage(split[0]);
        String shortName = split[1];
        String promptsPkg = SpringNaming.promptsPackage(javaPkg);

        List<ApiSymbol> symbols = new ArrayList<>();

        // ADR-0056 — the payload is the @payloadRef value object's OWN record, emitted by the
        // value-object generator in the value object's package, never a template-named copy.
        MetaObject payloadVo = payloadValueObject(tmpl, loader);
        if (payloadVo != null) {
            String payload = SpringNaming.splitFqn(payloadVo.getName())[1];
            symbols.add(symbolWithFields(
                payload, ApiSymbolKind.PAYLOAD, Fr019SharedEnum.valueObjectTypeReference(payloadVo, fr019Config),
                "record " + payload,
                "the typed payload value object the template renders",
                JavaFieldShapes.payloadFieldsOf(payloadVo, loader, fr019Config)));
        }
        if (applies.renderHelper().test(tmpl, loader)) {
            String render = SpringNaming.renderHelperName(shortName);
            // The render helper's return type keys off @kind: email → EmailDocument,
            // document (the default) → String. Read the own attr the same way the
            // render-helper generator does (default document) to stay drift-proof.
            String renderReturns = isEmailKind(tmpl) ? "EmailDocument" : "String";
            symbols.add(symbol(
                render, ApiSymbolKind.RENDER, fqn(promptsPkg, render),
                "final class " + render,
                "renders the output template against a payload",
                renderReturns));
        }
        // ADR-0052: the inbound symbols belong to the RESPONDING PROMPT, never to an output.
        if (applies.outputPrompt().test(tmpl, loader)) {
            String prompt = SpringNaming.responseFormatName(shortName);
            symbols.add(symbol(
                prompt, ApiSymbolKind.PROMPT, fqn(promptsPkg, prompt),
                "final class " + prompt,
                "builds the response-format prompt fragment"));
        }
        if (applies.outputParser().test(tmpl, loader)) {
            String parser = SpringNaming.parserName(shortName);
            symbols.add(symbol(
                parser, ApiSymbolKind.OUTPUT_PARSER, fqn(promptsPkg, parser),
                "final class " + parser,
                "parses a model reply back into the typed response shape"));

            // The RESPONSE value object the parser above returns — the @responseRef object's own
            // record (ADR-0056), not the @payloadRef one documented higher up. When both refs
            // name the same value object it is documented once.
            FindInbound.InboundShape shape = FindInbound.responseShape(loader, tmpl);
            if (shape != null && (payloadVo == null || !shape.vo().getName().equals(payloadVo.getName()))) {
                String response = SpringNaming.splitFqn(shape.vo().getName())[1];
                symbols.add(symbolWithFields(
                    response, ApiSymbolKind.PAYLOAD, Fr019SharedEnum.valueObjectTypeReference(shape.vo(), fr019Config),
                    "record " + response,
                    "the typed response value object a model reply is parsed into",
                    JavaFieldShapes.payloadFieldsOf(shape.vo(), loader, fr019Config)));
            }
        }

        return new ApiUnit(shortName, javaPkg, "template", symbols, null);
    }

    /** The template's resolvable {@code @payloadRef} value object, or {@code null}. */
    private static MetaObject payloadValueObject(MetaTemplate tmpl, MetaDataLoader loader) {
        return SpringNaming.payloadTarget(tmpl, TemplateConstants.ATTR_PAYLOAD_REF);
    }

    /**
     * True when the template's {@code @kind} is {@code email}. ADR-0039: template.*
     * attrs RESOLVE through extends (includeParentData=true, the default) — matching
     * the TS reference + C#; default {@code document}.
     */
    private static boolean isEmailKind(MetaTemplate tmpl) {
        if (tmpl instanceof OutputTemplate
                && tmpl.hasMetaAttr(TemplateConstants.ATTR_KIND)) {
            String v = tmpl.getMetaAttr(TemplateConstants.ATTR_KIND).getValueAsString();
            return TemplateConstants.KIND_EMAIL.equals(v);
        }
        return false;
    }

    // ----- helpers -----------------------------------------------------------

    private static ApiSymbol symbol(String name, ApiSymbolKind kind, String importFqn,
                                    String signature, String usage) {
        return symbol(name, kind, importFqn, signature, usage, null);
    }

    private static ApiSymbol symbol(String name, ApiSymbolKind kind, String importFqn,
                                    String signature, String usage, String returns) {
        return symbolWithFields(name, kind, importFqn, signature, usage, returns, List.of());
    }

    private static ApiSymbol symbolWithFields(String name, ApiSymbolKind kind, String importFqn,
                                              String signature, String usage, List<FieldShape> fields) {
        return symbolWithFields(name, kind, importFqn, signature, usage, null, fields);
    }

    private static ApiSymbol symbolWithFields(String name, ApiSymbolKind kind, String importFqn,
                                              String signature, String usage, String returns,
                                              List<FieldShape> fields) {
        return new ApiSymbol(
            name, kind, importFqn, signature,
            List.of(), usage, returns, null, null, fields);
    }

    private static String fqn(String javaPkg, String shortName) {
        return (javaPkg == null || javaPkg.isEmpty()) ? shortName : javaPkg + "." + shortName;
    }
}

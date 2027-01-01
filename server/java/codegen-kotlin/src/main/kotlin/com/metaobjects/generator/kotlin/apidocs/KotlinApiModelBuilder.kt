package com.metaobjects.generator.kotlin.apidocs

import com.metaobjects.field.CredentialFields
import com.metaobjects.field.EnumField
import com.metaobjects.field.FieldInput
import com.metaobjects.field.InputMode
import com.metaobjects.field.MetaField
import com.metaobjects.field.ObjectField
import com.metaobjects.generator.kotlin.Fr019SharedEnum
import com.metaobjects.generator.kotlin.KotlinGenUtil
import com.metaobjects.generator.kotlin.KotlinM2mSupport
import com.metaobjects.generator.kotlin.FindInbound
import com.metaobjects.generator.kotlin.KotlinNaming
import com.metaobjects.generator.kotlin.KotlinTphPlan
import com.metaobjects.generator.kotlin.KotlinTypeMapper
import com.metaobjects.generator.kotlin.PackageMapping
import com.metaobjects.loader.MetaDataLoader
import com.metaobjects.generator.util.RestSurfaceGate
import com.metaobjects.reporting.ReportReadModel
import com.metaobjects.`object`.AppendOnly
import com.metaobjects.`object`.MetaObject
import com.metaobjects.screens.MetaGroup
import com.metaobjects.screens.MetaGroups
import com.metaobjects.source.MetaSource
import com.metaobjects.template.MetaTemplate
import com.metaobjects.template.OutputTemplate
import com.metaobjects.template.TemplateConstants
import com.metaobjects.validator.MetaValidator

/**
 * Builds a [KotlinApiModel] — the per-project enumeration of the generated Kotlin SDK surface —
 * from a loaded [MetaDataLoader].
 *
 * This is the ACCURATE-BY-CONSTRUCTION half of the api-docs pipeline: every documented symbol name
 * comes from the [KotlinNaming] / [KotlinM2mSupport] / [PackageMapping] seams (never re-concatenated
 * here — the SAME seam the real `codegen-kotlin` generators delegate to), and every inclusion
 * decision REUSES the corresponding generator's own gate (subtype + abstract + `source.rdb @kind` +
 * TPH-subtype + `@payloadRef` resolution + json/xml format) rather than re-implementing it. The
 * result is that what this builder documents == what the generators emit, by SHARING the single
 * source of truth.
 *
 * **Per-category enumeration** (mirrors the Java `JavaApiModelBuilder` / C# / Python builders,
 * Kotlin/Exposed-flavored):
 * - **Objects** (`loader.metaObjects`): each concrete object → a [ApiSymbolKind.MODEL] symbol (the
 *   plain (Jackson-compatible) `data class` from `KotlinEntityGenerator`). A writable-table entity additionally
 *   yields DATA_ACCESS (the Exposed `Table` object) / VALIDATION (the jakarta constraints on the
 *   data class, the controller's `@Valid @RequestBody`) / REST (one per controller route + each M:N
 *   traversal) / FILTER (the `<Entity>FilterAllowlist` object). A read-only `object.projection` →
 *   MODEL + a single read-only DATA_ACCESS surface (the Exposed `Table` for a view kind, or the
 *   `<Name>Proc` callable for a storedProc kind); no write surfaces. A value object → MODEL only. An
 *   abstract object / a TPH subtype yields no instance artifacts. A SERVED report (`object.report`
 *   over a view, FR-044) is documented from its read model: MODEL (its row), DATA_ACCESS (the
 *   read-only Exposed `Table`), one REST symbol (`GET <path>`) and FILTER. A report that is not
 *   served yields no unit.
 * - **Templates** (both subtypes): each → PAYLOAD / RENDER, since every renderable template gets
 *   a render helper (ADR-0052); a RESPONDING `template.prompt` adds PROMPT / OUTPUT_PARSER /
 *   EXTRACTOR — each gated by the matching generator's applies-predicate.
 *
 * An object that yields no symbols (e.g. an abstract object) produces NO unit at all (never an
 * empty unit).
 *
 * **Deferred / intentional omissions:** the TRACE symbol (no LLM-trace `record<Entity>` helper ships
 * for Kotlin — it is a pure-codegen-persistence port, ADR-0024 deferral), so [ApiSymbolKind.TRACE]
 * is carried in the IR for cross-port parity but is never emitted here. The DTO symbol is omitted:
 * Kotlin's controller request/response body IS the entity `data class` (no separate `<Entity>Dto`
 * record), so the wire shape is documented via the MODEL + VALIDATION symbols (matching what the
 * generators actually emit).
 */
class KotlinApiModelBuilder(
    /** FR-019: where a `@provided` enum is referenced from — the same config every generator takes. */
    private val providedEnums: com.metaobjects.generator.kotlin.Fr019SharedEnum.ProvidedEnumConfig,
) {

    @Deprecated(
        "Pass Fr019SharedEnum.ProvidedEnumConfig.fromArgs(args), so a @provided enum is documented by its " +
            "configured class. Without it a @provided enum is named by the class in its declaration's own package.",
    )
    constructor() : this(com.metaobjects.generator.kotlin.Fr019SharedEnum.ProvidedEnumConfig.DECLARATION_PACKAGE)

    private companion object {
        /** Structured formats that additionally get an output-format prompt + a tolerant extractor. */
        val STRUCTURED_FORMATS = setOf(TemplateConstants.FORMAT_JSON, TemplateConstants.FORMAT_XML)
    }

    /** Build the SDK-surface model for [project] from the loaded [loader]. */
    fun build(loader: MetaDataLoader, project: String): KotlinApiModel {
        val units = mutableListOf<ApiUnit>()

        // Objects: one unit per object.entity / object.value / object.projection (the subtype +
        // each generator's gate drive which symbol categories are let through — a projection is a
        // read-only model, documented as MODEL + its read-only data-access surface only).
        for (declared in loader.metaObjects) {
            // FR-044 Plan 3: a SERVED report (its read source is a view) is documented from
            // its read model, the object its data class, table, allowlist and controller are
            // generated from. A report that is not served generates nothing and gets no unit.
            val obj = RestSurfaceGate.restShapeOf(declared) ?: continue
            if (obj.subType != MetaObject.SUBTYPE_ENTITY &&
                obj.subType != MetaObject.SUBTYPE_VALUE &&
                obj.subType != MetaObject.SUBTYPE_PROJECTION &&
                obj !is ReportReadModel
            ) {
                continue
            }
            val unit = buildObjectUnit(obj, loader)
            if (unit != null) units.add(unit)
        }

        // Templates: one unit per template.output under the model root.
        // ADR-0039: root-scan discipline — resolving children accessor.
        // ADR-0052: EVERY template subtype gets a unit, not just template.output. A
        // template.prompt carries a @payloadRef record and, when it declares @responseRef, the
        // whole inbound tier — all of it generated, so all of it documentable.
        for (child in loader.root.getChildren(MetaTemplate::class.java, true)) {
            units.add(buildTemplateUnit(child, loader))
        }

        return KotlinApiModel(project, units)
    }

    // ----- objects -----------------------------------------------------------

    private fun buildObjectUnit(obj: MetaObject, loader: MetaDataLoader): ApiUnit? {
        val (pkg, shortName) = PackageMapping.splitFqn(obj.name)
        val entity = obj.subType == MetaObject.SUBTYPE_ENTITY
        val projection = obj.subType == MetaObject.SUBTYPE_PROJECTION
        val report = obj is ReportReadModel   // a served report's read model (see build)
        val unitKind = when {
            entity -> "entity"
            projection -> "projection"
            report -> "report"
            else -> "value"
        }

        val symbols = mutableListOf<ApiSymbol>()

        // MODEL — documented only for concrete objects. An abstract object cannot be instantiated,
        // so we do not document a MODEL symbol for it (documented ⊆ generated). A concrete value
        // object / projection → MODEL only (plus a read-only data-access surface for a projection,
        // below). The data class is a plain (Jackson-compatible) model AND (for an entity) the
        // controller body — no kotlinx @Serializable.
        if (!KotlinGenUtil.isAbstractEntity(obj) && !Fr019SharedEnum.isProvidedValueObject(obj)) {
            symbols.add(
                ApiSymbol(
                    name = shortName,
                    kind = ApiSymbolKind.MODEL,
                    importLine = importLine(pkg, shortName),
                    signature = "data class $shortName",
                    usage = when {
                        entity -> "the entity model (plain Kotlin data class, Jackson-compatible; also the controller request/response body)"
                        projection -> "the read-model (plain Kotlin data class, Jackson-compatible; read-only projection of query results)"
                        report -> "the report row (plain Kotlin data class, Jackson-compatible; read-only, one property per derived field)"
                        else -> "the value-object model (plain Kotlin data class, Jackson-compatible)"
                    },
                )
            )
        }

        // A projection's data-access surface IS what codegen-kotlin emits for its source
        // @kind: a read-only Exposed Table object (view / materializedView) or a stored-proc
        // callable object (storedProc).
        // A served report's is the read-only Exposed Table object over its view (FR-044).
        if ((projection || report) && !KotlinGenUtil.isAbstractEntity(obj)) {
            projectionDataAccess(obj)?.let { symbols.add(it) }
        }

        // F22 — a VIEW-kind projection now gets a read-only controller + filter allowlist,
        // so it gets the REST and FILTER symbols too. Gated by the same RestSurfaceGate the
        // generators ask, which is what keeps documented == generated: hardcoding either
        // side is how the docs come to describe a POST the emitted controller does not have.
        // A proc-kind projection stays out — the gate declines it, and its callable is the
        // DATA_ACCESS symbol above.
        if (RestSurfaceGate.isReadOnly(obj)) {
            addRestSymbols(symbols, obj, pkg, shortName, loader)
            val filter = KotlinNaming.filterAllowlistName(shortName)
            symbols.add(
                ApiSymbol(
                    name = filter,
                    kind = ApiSymbolKind.FILTER,
                    importLine = importLine(pkg, filter),
                    signature = "object $filter",
                    usage = "the filterable-field (FIELDS) + per-field operator (OPS_BY_FIELD) allowlist",
                )
            )
        }

        if (entity && isWritableTableEntity(obj, loader)) {
            // VALIDATION — the jakarta.validation constraints carried on the entity data class
            // (the controller enforces them via @Valid @RequestBody). Names the data class.
            symbols.add(
                ApiSymbol(
                    name = shortName,
                    kind = ApiSymbolKind.VALIDATION,
                    importLine = importLine(pkg, shortName),
                    signature = "data class $shortName",
                    usage = "jakarta.validation constraints on the create/update body (enforced by @Valid)",
                    fields = modelFields(obj),
                )
            )

            // DATA_ACCESS — the Exposed Table object the controller reads/writes through.
            val (tablePkg, table) = KotlinNaming.writeTableObject(obj)
            symbols.add(
                ApiSymbol(
                    name = table,
                    kind = ApiSymbolKind.DATA_ACCESS,
                    importLine = importLine(tablePkg, table),
                    signature = "object $table : Table",
                    usage = "data access — the Exposed table object (typed columns; query via transaction { })",
                    returns = "Exposed Query / ResultRow",
                )
            )

            // REST — one symbol per controller route the generator registers.
            addRestSymbols(symbols, obj, pkg, shortName, loader)

            // FILTER — the per-entity sort/filter allowlist object.
            val filter = KotlinNaming.filterAllowlistName(shortName)
            symbols.add(
                ApiSymbol(
                    name = filter,
                    kind = ApiSymbolKind.FILTER,
                    importLine = importLine(pkg, filter),
                    signature = "object $filter",
                    usage = "the filterable-field (FIELDS) + per-field operator (OPS_BY_FIELD) allowlist",
                )
            )
        }

        // An object that yields no symbols (e.g. an abstract object) produces no unit at all.
        if (symbols.isEmpty()) return null
        return ApiUnit(shortName, pkg, unitKind, symbols, viewGroupLines(obj))
    }

    private fun viewGroupLines(obj: MetaObject): List<String> {
        val groups = MetaGroups.groups(obj)
        if (groups.isEmpty()) return emptyList()
        val out = mutableListOf<String>()
        for (g in groups) {
            val groupName = g.shortName
            val entries = MetaGroups.groupViews(obj, groupName)
            val viewsPart = if (entries.isEmpty()) "none" else entries.joinToString(", ") { "`${it.text}`" }
            val parts = mutableListOf("`$groupName`", "views: $viewsPart")

            if (groupName == MetaGroup.NAME_CREATE || groupName == MetaGroup.NAME_UPDATE) {
                val mode = if (groupName == MetaGroup.NAME_CREATE) InputMode.CREATE else InputMode.UPDATE
                val discriminator = if (obj.hasMetaAttr("discriminator", true)) {
                    obj.getMetaAttr("discriminator", true).valueAsString
                } else {
                    null
                }
                val refused = mode == InputMode.UPDATE && AppendOnly.isAppendOnly(obj)
                val accepted = mutableListOf<String>()
                val seen = LinkedHashSet<String>()
                for (e in entries) {
                    val mf = e.field as? MetaField<*> ?: continue
                    val fn = mf.shortName
                    if (refused || fn in seen) continue
                    if (mode == InputMode.UPDATE && !discriminator.isNullOrEmpty() && discriminator == fn) continue
                    val formExcluded = if (mf.hasMetaAttr("formExclude", true)) {
                        val attr = mf.getMetaAttr("formExclude", true)
                        (attr.value as? Boolean == true) || attr.valueAsString.equals("true", ignoreCase = true)
                    } else {
                        false
                    }
                    val writeDenied = formExcluded || CredentialFields.isCredential(mf)
                    if (FieldInput.takesInput(obj, mf, mode) && !writeDenied) {
                        seen.add(fn)
                        accepted.add("`$fn`")
                    }
                }
                parts.add("accepts: ${if (accepted.isEmpty()) "none" else accepted.joinToString(", ")}")
            }

            val validatorItems = mutableListOf<String>()
            val seenViews = LinkedHashSet<String>()
            for (e in entries) {
                val view = e.view ?: continue
                val vn = view.shortName
                val viewRef = if (e.field != null && !vn.isNullOrEmpty()) "${e.field.shortName}.$vn" else e.text
                if (viewRef in seenViews) continue
                val vList = MetaGroups.effectiveChildrenInOrder(view)
                    .filter { MetaValidator.TYPE_VALIDATOR == it.type }
                    .map { valNode ->
                        val valName = valNode.shortName
                        val sub = valNode.subType
                        if (!valName.isNullOrEmpty()) "`$valName` `validator.$sub`" else "`validator.$sub`"
                    }
                if (vList.isEmpty()) continue
                seenViews.add(viewRef)
                validatorItems.add("`$viewRef` (${vList.joinToString(", ")})")
            }
            if (validatorItems.isNotEmpty()) {
                parts.add("view validators: ${validatorItems.joinToString(", ")}")
            }

            out.add(parts.joinToString(" · "))
        }
        return out
    }

    /**
     * The shared gate for the controller + filter-allowlist generators: a non-abstract entity with
     * a `source.rdb @kind="table"` child that is NOT a TPH subtype (a TPH subtype is folded into its
     * base's single table — it emits no standalone controller/allowlist). Mirrors the gates in
     * [com.metaobjects.generator.kotlin.KotlinSpringControllerGenerator] /
     * [com.metaobjects.generator.kotlin.KotlinFilterAllowlistGenerator].
     */
    private fun isWritableTableEntity(obj: MetaObject, loader: MetaDataLoader): Boolean {
        if (obj.subType != MetaObject.SUBTYPE_ENTITY) return false
        if (KotlinGenUtil.isAbstractEntity(obj)) return false
        if (KotlinTphPlan.isTphSubtype(obj)) return false
        // An extended object inherits its table, which comes after its own read-only view.
        if (obj.isWriteThrough && obj.getSources(false).none { it.isWritable }) return true
        // ADR-0039: resolving source lookup (inherited source.rdb via extends).
        val src = KotlinGenUtil.firstRdbSource(obj) ?: return false
        return src.effectiveKind == MetaSource.KIND_TABLE
    }

    /**
     * The single DATA_ACCESS symbol codegen-kotlin emits for a read-only [projection][obj], keyed off
     * its `source.rdb @kind` exactly as the generators gate:
     * - view / materializedView (and table, defensively) → the read-only Exposed `Table` object
     *   ([KotlinExposedTableGenerator] emits it for an entity OR projection of a table/view kind);
     * - storedProc → the `<Name>Proc` callable object ([KotlinStoredProcGenerator]).
     *
     * Returns null for a tableFunction-kind source (no dedicated generator yet) or no `source.rdb`,
     * so the projection is documented as MODEL only — never a data-access surface that isn't emitted.
     */
    private fun projectionDataAccess(obj: MetaObject): ApiSymbol? {
        val (pkg, shortName) = PackageMapping.splitFqn(obj.name)
        // Role-scoped, resolving (ADR-0039) — the SAME selector both generators this documents
        // use ([KotlinExposedTableGenerator], [KotlinStoredProcGenerator]). NEVER firstRdbSource:
        // an object may declare two own sources with distinct names in either declaration order,
        // and the role-blind first-DECLARED pick disagrees with the generators on which node the
        // @kind below is read from. Because that @kind dispatches Table-doc vs Proc-doc, the
        // disagreement is not a wrong table NAME but a PHANTOM SYMBOL: on a projection declaring
        // a @role:replica view before its @role:primary storedProc, the docs named <Short>Table
        // while the only thing emitted anywhere was <Short>Proc.
        //
        // The sibling gate isWritableTableEntity above deliberately keeps firstRdbSource, because
        // it mirrors KotlinSpringControllerGenerator / KotlinFilterAllowlistGenerator, which still
        // select that way — and the accuracy contract is "documented == GENERATED". Its outcome is
        // in any case invariant under the role-blindness: it only asks `kind == table`, and a shape
        // where the first-declared and the primary source disagree on that answer is exactly the
        // write-through shape, which both generators already detect order-independently.
        val src = KotlinGenUtil.primaryRdbSource(obj) ?: return null
        return when (src.effectiveKind) {
            MetaSource.KIND_TABLE, MetaSource.KIND_VIEW, MetaSource.KIND_MATERIALIZED_VIEW -> {
                val table = KotlinNaming.tableObjectName(shortName)
                ApiSymbol(
                    name = table,
                    kind = ApiSymbolKind.DATA_ACCESS,
                    importLine = importLine(pkg, table),
                    signature = "object $table : Table",
                    usage = "data access — the read-only Exposed table object (typed columns; query via transaction { })",
                    returns = "Exposed Query / ResultRow",
                )
            }

            MetaSource.KIND_STORED_PROC -> {
                val proc = KotlinNaming.procObjectName(shortName)
                ApiSymbol(
                    name = proc,
                    kind = ApiSymbolKind.DATA_ACCESS,
                    importLine = importLine(pkg, proc),
                    signature = "object $proc",
                    usage = "data access — the stored-procedure callable (SELECT * FROM <proc>(...) via transaction { })",
                    returns = "List<$shortName>",
                )
            }

            else -> null
        }
    }

    private fun addRestSymbols(
        symbols: MutableList<ApiSymbol>,
        obj: MetaObject,
        pkg: String,
        shortName: String,
        loader: MetaDataLoader,
    ) {
        val controller = KotlinNaming.controllerName(shortName)
        val controllerImport = importLine(pkg, controller)
        val base = KotlinNaming.controllerPath(obj)
        fun rest(verbPath: String, usage: String) {
            symbols.add(
                ApiSymbol(
                    name = verbPath,
                    kind = ApiSymbolKind.REST,
                    importLine = controllerImport,
                    signature = verbPath,
                    usage = usage,
                )
            )
        }
        rest("GET $base", "list with pagination / sort / filters")
        // FR-044: a served report is a list and nothing else (Table G). It has no identity,
        // so no item route; its controller answers POST with 405, which is a refusal and not
        // an operation of the API.
        if (obj is ReportReadModel) return
        // F22 — a read-only projection serves the reads and REFUSES every write verb with
        // 405. Those refusals are not operations a caller can use, so, like every other port,
        // the page lists the reads only: GET list, and GET by id when the projection declares
        // an identity. Documenting the writable verb list would be the precise drift this
        // builder exists to prevent.
        if (RestSurfaceGate.isReadOnly(obj)) {
            if (RestSurfaceGate.hasItemRoute(obj)) rest("GET $base/{id}", "fetch one by id")
            return   // a projection declares no M:N relationships to traverse
        }
        val pkCount = obj.getIdentities(true).firstOrNull { it.isPrimary }?.let { KotlinGenUtil.keyFields(obj, it).size } ?: 0
        val hasItem = pkCount <= 1
        if (hasItem) rest("GET $base/{id}", "fetch one by id")
        rest("POST $base", "create")
        if (hasItem && !AppendOnly.isAppendOnly(obj, loader.root)) {
            rest("PATCH $base/{id}", "update")
            // One handler serves both verbs (`method = [PATCH, PUT]` in the emitted controller).
            rest("PUT $base/{id}", "update (PUT alias)")
            rest("DELETE $base/{id}", "delete")
        }
        // FR-018 M:N traversal — GET /<source-plural>/{id}/<relation>.
        for (nav in KotlinM2mSupport.resolve(obj, loader, providedEnums)) {
            rest(
                "GET $base/{id}/${nav.relationName}",
                "M:N traversal — the related ${nav.targetShortName} rows",
            )
        }
    }

    // ----- templates ---------------------------------------------------------

    private fun buildTemplateUnit(tmpl: MetaTemplate, loader: MetaDataLoader): ApiUnit {
        val (pkg, shortName) = PackageMapping.splitFqn(tmpl.name)
        val promptsPkg = KotlinNaming.promptsPackage(pkg)

        val symbols = mutableListOf<ApiSymbol>()
        val payloadVo = payloadValueObject(tmpl, loader)
        val format = (tmpl.format ?: "").lowercase()

        if (payloadVo != null) {
            // PAYLOAD — the @payloadRef value object's OWN data class (ADR-0056 / ADR-0026):
            // emitted by the entity generator in the value object's package, or external when @provided.
            val payloadClass = Fr019SharedEnum.valueObjectClassName(payloadVo, providedEnums)
            val payloadPkg = payloadClass.packageName
            val payload = payloadClass.simpleName
            symbols.add(
                ApiSymbol(
                    name = payload,
                    kind = ApiSymbolKind.PAYLOAD,
                    importLine = importLine(payloadPkg, payload),
                    signature = "data class $payload",
                    usage = "the typed payload value object the template renders",
                    fields = payloadFields(payloadVo),
                )
            )

            // RENDER — the typed render helper wrapping the JVM render engine. Emitted for
            // EVERY renderable template, prompts included: KotlinRenderHelperGenerator
            // collects both OutputTemplate and PromptTemplate, because both render an
            // outbound body (ADR-0052). Only an email output returns an EmailDocument; a
            // prompt carries no @kind and renders to String.
            //
            // This block used to be guarded by `tmpl is OutputTemplate`, mirroring the
            // generator's own filter at the time. When the generator widened, this did not
            // follow — so the reference under-documented a class codegen really emits. The
            // guard is gone rather than widened: there is no renderable template this
            // builder reaches that the generator skips.
            val render = KotlinNaming.renderHelperName(shortName)
            symbols.add(
                ApiSymbol(
                    name = render,
                    kind = ApiSymbolKind.RENDER,
                    importLine = importLine(promptsPkg, render),
                    signature = "object $render",
                    usage = "renders the template's outbound body against a typed payload",
                    returns = if (isEmailKind(tmpl)) "EmailDocument" else "String",
                )
            )

        }

        // ADR-0052 — the INBOUND symbols belong to a RESPONDING template.prompt, never to an
        // output, and the gate is @responseRef presence rather than a format value. Shares
        // FindInbound with the generators, so docs can never claim a symbol codegen suppressed.
        val inbound = FindInbound.responseShape(loader, tmpl)
        if (inbound != null) {
            // The RESPONSE value object the parser returns — the @responseRef object's own data
            // class (ADR-0056 / ADR-0026), not the @payloadRef one documented above. When the two
            // refs name the same value object it is documented once.
            val responseClass = Fr019SharedEnum.valueObjectClassName(inbound.vo, providedEnums)
            val responsePkg = responseClass.packageName
            val response = responseClass.simpleName
            if (inbound.vo.name != payloadVo?.name) {
                symbols.add(
                    ApiSymbol(
                        name = response,
                        kind = ApiSymbolKind.PAYLOAD,
                        importLine = importLine(responsePkg, response),
                        signature = "data class $response",
                        usage = "the typed response value object a model reply is parsed into",
                        fields = payloadFields(inbound.vo),
                    )
                )
            }

            // OUTPUT_PARSER — the typed parse<Name> / safeParse<Name> back into the response.
            val parser = KotlinNaming.parserName(shortName)
            symbols.add(
                ApiSymbol(
                    name = parser,
                    kind = ApiSymbolKind.OUTPUT_PARSER,
                    importLine = importLine(promptsPkg, parser),
                    signature = "object $parser",
                    usage = "parses a model reply back into the typed response shape",
                    returns = response,
                )
            )

            run {
                val prompt = KotlinNaming.responseFormatName(shortName)
                symbols.add(
                    ApiSymbol(
                        name = prompt,
                        kind = ApiSymbolKind.PROMPT,
                        importLine = importLine(promptsPkg, prompt),
                        signature = "object $prompt",
                        usage = "builds the response-format prompt fragment",
                        returns = "String",
                    )
                )
                val extractor = KotlinNaming.extractorName(shortName)
                symbols.add(
                    ApiSymbol(
                        name = extractor,
                        kind = ApiSymbolKind.EXTRACTOR,
                        importLine = importLine(promptsPkg, extractor),
                        signature = "object $extractor",
                        usage = "extracts the strict typed response from dirty model output",
                        returns = response,
                    )
                )
            }
        }

        return ApiUnit(shortName, pkg, "template", symbols)
    }

    // ----- field shapes -------------------------------------------------------

    /**
     * The entity's documented scalar/enum field shapes — one row per field the data class maps
     * (object-typed fields are owned-type navs, not a scalar documented shape). Types via
     * [KotlinTypeMapper.kotlinTypeName]; required = the SAME [KotlinGenUtil.isRequiredField]
     * boundary the entity generator's nullability uses.
     */
    private fun modelFields(entity: MetaObject): List<FieldShape> {
        val rows = mutableListOf<FieldShape>()
        for (f in entity.metaFields) {
            if (f is ObjectField) continue
            val type = kotlinTypeLabel(f, entity)
            rows.add(FieldShape(KotlinNaming.propertyName(f.name), type, optional = !KotlinGenUtil.isRequiredField(f), note = note(f)))
        }
        return rows
    }

    /**
     * A template's value object's documented field shapes — one row per field of the
     * `@payloadRef` / `@responseRef` value object. Optionality is the field's own `@required`.
     */
    private fun payloadFields(vo: MetaObject): List<FieldShape> {
        val rows = mutableListOf<FieldShape>()
        for (f in vo.metaFields) {
            if (f is ObjectField) continue
            val type = kotlinTypeLabel(f, vo, forPayload = true)
            rows.add(FieldShape(KotlinNaming.propertyName(f.name), type, optional = !KotlinGenUtil.isRequiredField(f), note = jsonNameNote(f)))
        }
        return rows
    }

    /** The JSON name of a field that has one of its own, then an enum's allowed values; null for neither. */
    private fun note(f: MetaField<*>): String? {
        val allowed = if (f is EnumField) enumValues(f).takeIf { it.isNotEmpty() }?.let { "allowed: " + it.joinToString(" | ") } else null
        return listOfNotNull(jsonNameNote(f), allowed).joinToString("; ").ifEmpty { null }
    }

    private fun jsonNameNote(f: MetaField<*>): String? =
        if (f.jsonName == f.name) null else "JSON name: `${f.jsonName}`"

    /**
     * The simple Kotlin type label for a documented field (enum → generated enum class name).
     *
     * [forPayload] selects the payload type path ([KotlinTypeMapper.payloadTypeName]); the entity
     * model field path uses [KotlinTypeMapper.kotlinTypeName]. As of the #98 uniform-parsed-value
     * cutover BOTH surfaces document a `field.string @dbColumnType=jsonb` open bag as the parsed
     * JSON value (`JsonElement`) — the payload data class and the entity data class (the reused
     * entity-CRUD DTO) now agree. Keeps the documented type == the generated type on both surfaces.
     */
    private fun kotlinTypeLabel(field: MetaField<*>, owner: MetaObject, forPayload: Boolean = false): String {
        KotlinTypeMapper.enumTypeName(field, owner, providedEnums)?.let { enumType ->
            val simple = enumType.simpleName
            return if (field.isArrayType) "List<$simple>" else simple
        }
        val tn = if (forPayload) KotlinTypeMapper.payloadTypeName(field) else KotlinTypeMapper.kotlinTypeName(field)
        val simple = (tn as? com.metaobjects.generator.kotlin.writer.KotlinClassName)?.simpleName ?: tn.toString()
        return if (field.isArrayType) "List<$simple>" else simple
    }

    /**
     * Read a `field.enum`'s `@values` (inheritance-aware), mirroring the private reader in
     * `KotlinEnumEmitter` (a field extending an abstract enum super carries its members on the
     * super). Used only to annotate the documented enum field with its allowed values.
     */
    private fun enumValues(field: EnumField): List<String> {
        if (!field.hasMetaAttr(EnumField.ATTR_VALUES)) return emptyList()
        val raw = runCatching { field.getMetaAttr(EnumField.ATTR_VALUES).value }.getOrNull()
        return when (raw) {
            is List<*> -> raw.mapNotNull { it?.toString() }
            else -> emptyList()
        }
    }

    // ----- helpers -----------------------------------------------------------

    /** The Kotlin import line a consumer writes to reach `pkg.name` (bare `name` when no package). */
    private fun importLine(pkg: String, name: String): String =
        if (pkg.isEmpty()) "import $name" else "import $pkg.$name"

    /** The `@payloadRef` value object a template resolves to (rejects entities), or null. */
    private fun payloadValueObject(tmpl: MetaTemplate, loader: MetaDataLoader): MetaObject? {
        return KotlinGenUtil.payloadTarget(tmpl, "payloadRef")
    }

    private fun isEmailKind(tmpl: MetaTemplate): Boolean {
        // ADR-0039: template.* attrs RESOLVE through extends (includeParentData=true,
        // the default) — matching the TS reference + C#.
        if (!tmpl.hasMetaAttr(TemplateConstants.ATTR_KIND)) return false
        val v = runCatching { tmpl.getMetaAttr(TemplateConstants.ATTR_KIND).valueAsString }.getOrNull()
        return TemplateConstants.KIND_EMAIL.equals(v, ignoreCase = true)
    }
}

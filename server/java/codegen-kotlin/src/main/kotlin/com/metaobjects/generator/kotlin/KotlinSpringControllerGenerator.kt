package com.metaobjects.generator.kotlin

// Eject note (ADR-0034, JVM eject design): these siblings stay in
// com.metaobjects.generator.kotlin when this generator is copied out via
// `mvn metaobjects:eject` and its own package is renamed — an explicit import, not
// same-package bare-name resolution, is what keeps the ejected copy compiling.
import com.metaobjects.config.ApiSettings
import com.metaobjects.config.WireFormat
import com.metaobjects.generator.kotlin.ExposedApi
import com.metaobjects.generator.kotlin.ExposedImports
import com.metaobjects.generator.kotlin.Fr019SharedEnum
import com.metaobjects.generator.kotlin.KotlinCrossFieldRules
import com.metaobjects.generator.kotlin.KotlinGenUtil
import com.metaobjects.generator.kotlin.KotlinM2mSupport
import com.metaobjects.generator.kotlin.KotlinNaming
import com.metaobjects.generator.kotlin.KotlinRedaction
import com.metaobjects.generator.kotlin.KotlinTphPlan
import com.metaobjects.generator.kotlin.KotlinTypeMapper
import com.metaobjects.generator.kotlin.PackageMapping
import com.metaobjects.generator.kotlin.writer.KotlinWriter

import com.metaobjects.field.BooleanField
import com.metaobjects.field.CurrencyField
import com.metaobjects.field.DateField
import com.metaobjects.field.DecimalField
import com.metaobjects.field.DurationField
import com.metaobjects.field.DoubleField
import com.metaobjects.field.EnumField
import com.metaobjects.field.FloatField
import com.metaobjects.field.IntegerField
import com.metaobjects.field.LongField
import com.metaobjects.field.MapField
import com.metaobjects.field.MetaField
import com.metaobjects.field.ObjectField
import com.metaobjects.field.StringField
import com.metaobjects.field.TimeField
import com.metaobjects.field.TimestampField
import com.metaobjects.field.UuidField
import com.metaobjects.generator.EmitsReportExport
import com.metaobjects.generator.Generator
import com.metaobjects.generator.GeneratorIOWriter
import com.metaobjects.generator.RunAware
import com.metaobjects.generator.direct.MultiFileDirectGeneratorBase
import com.metaobjects.identity.MetaIdentity
import com.metaobjects.loader.MetaDataLoader
import com.metaobjects.`object`.MetaObject
import com.metaobjects.query.FilterOps
import com.metaobjects.source.MetaSource
import com.metaobjects.source.RdbSource
import java.io.OutputStream
import java.io.PrintWriter
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.Paths
import org.slf4j.LoggerFactory
import com.metaobjects.generator.util.CrudPermissions
import com.metaobjects.generator.util.GeneratorUtil
import com.metaobjects.generator.util.OperationWalk
import com.metaobjects.generator.util.RestSurfaceGate
import com.metaobjects.generator.util.SentSecrets
import com.metaobjects.generator.util.TenancyRefusal
import com.metaobjects.generator.util.GeneratedFileWriter

/**
 * Generator: one Spring `@RestController` Kotlin file per `object.entity` that has a
 * `source.rdb` child with `@kind="table"` (writable; the default). View and
 * materializedView kinds are skipped (read-only — would need a separate read-only
 * controller); storedProc kind is skipped (already covered by
 * [KotlinStoredProcGenerator]); tableFunction is skipped with a warning.
 *
 * <p>Conforms to the cross-port REST API contract
 * (see {@code docs/features/api-contract.md}):
 * <ul>
 *   <li>Routes: {@code /api/<entity-name snake_cased, then pluralized>} (e.g.
 *       {@code /api/authors}, {@code /api/post_categories} — the one cross-port
 *       collection-URL rule, via [KotlinNaming.controllerPath]).</li>
 *   <li>5 CRUD verbs: GET list, GET by id, POST create, PATCH+PUT update, DELETE.</li>
 *   <li>{@code ?withCount=1} switches list response to {@code { rows, total }}.</li>
 *   <li>{@code ?sort=field:asc|desc} parsed via a static per-entity allowlist (HTTP 400
 *       on unknown field).</li>
 *   <li>{@code ?limit=N&offset=N} pagination with defaults (limit=50, offset=0).</li>
 *   <li>HTTP 404 envelope: {@code { "error": "not_found" }}.</li>
 *   <li>HTTP 400 envelope: {@code { "error": "invalid_<thing>" }}.</li>
 * </ul>
 *
 * <p>FR-009 filter operators ({@code eq / ne / gt / gte / lt / lte / in /
 * like / isNull}) ship via the {@code <Entity>FilterAllowlist} constant
 * emitted by {@link KotlinFilterAllowlistGenerator}. The controller emits an
 * inline {@code parse<Entity>Filter} + {@code <Entity>WhereOp} helper pair —
 * the former parses the bracketed-qs grammar against the allowlist, the
 * latter translates each predicate into an Exposed {@code Op<Boolean>}
 * bound against the generated {@code <Entity>Table}. Multiple predicates
 * AND together; error envelopes are the cross-port
 * {@code invalid_filter_field / invalid_filter_op / invalid_filter_value}.
 *
 * <p>The generated controller delegates to the {@code <Entity>Table} Exposed object
 * emitted by {@link KotlinExposedTableGenerator}, wrapped in {@code transaction { }}
 * blocks. The consumer's Spring {@code @Configuration} (from
 * {@link KotlinSpringConfigGenerator}) wires {@code Database.connect()}; the controller
 * does not own a {@code DataSource} itself.
 *
 * <p>The file is written through [KotlinWriter] (ADR-0063): the generator states each line and
 * opens and closes each block, and the writer owns the indentation, the blank lines and the
 * import section.
 *
 * <p>Args:
 * <ul>
 *   <li>{@code outputDir} (required): output directory root.</li>
 * </ul>
 */
open class KotlinSpringControllerGenerator : MultiFileDirectGeneratorBase<MetaObject>(), RunAware {

    /**
     * Exposed output-API version (issue #390) — `0` (default) emits Exposed 0.x
     * (`org.jetbrains.exposed.sql.*`, byte-identical to every release before this arg
     * existed); `1` emits Exposed 1.x (`org.jetbrains.exposed.v1.*`). From the
     * `exposedApi` generator arg (`<args><exposedApi>1</exposedApi></args>` in the pom).
     */
    protected fun exposedApi(): ExposedApi = ExposedApi.parse(getArg(ExposedApi.ARG_EXPOSED_API))

    /**
     * The row cap of a served report's list route, from the `reportMaxRows` generator arg
     * (default [DEFAULT_REPORT_MAX_ROWS], the same in every port). With no `limit` a report
     * answers every row up to the cap; one more row, or a `limit` above the cap, is
     * `400 {"error": "report_too_large", "maxRows": N}`. Reports only.
     */
    protected fun reportMaxRows(): Int = getArg(ARG_REPORT_MAX_ROWS)?.toInt() ?: DEFAULT_REPORT_MAX_ROWS

    private var exportWired = false

    /** The project's `api` block for the current run (set in [execute]). */
    private var apiSettings: ApiSettings = ApiSettings.DEFAULT

    private val rejectUnknown: Boolean get() = apiSettings.rejectsUnknownFields()

    private val guardRequired: Boolean get() = apiSettings.isGuardRequired

    private fun policyStemOf(entity: MetaObject): String =
        OperationWalk.serviceStem(CrudPermissions.effectivePackage(entity))

    /** Write the per-package `Actors.kt` interface, byte-identical to `service-routes`. */
    protected open fun writeActorsFile(pkg: String, outRoot: Path) {
        val outFile = outRoot.resolve(pkg.replace('.', '/')).resolve("Actors.kt")
        GeneratedFileWriter.write(outFile, KotlinNaming.renderActors(pkg))
    }

    private fun appendAuthDoc(w: KotlinWriter, routeBase: String, readOnly: Boolean, policyStem: String) {
        if (guardRequired) {
            w.commentLine(" * Auth: every route asks `${policyStem}Policy` for its derived permission")
            w.commentLine(" * (`<package>.<Entity>.<verb>`) using the actor resolved by `Actors`, answering")
            w.commentLine(" * 401 `unauthenticated` when no actor is present and 403 `forbidden` when the policy")
            w.commentLine(" * refuses. Register both as Spring beans (the context fails to start without them).")
            w.commentLine(" * A row-ownership rule (\"only the owner may read this row\") is not enforced here —")
            if (readOnly) {
                w.commentLine(" * declare an owner-scoped `operation.query` with `@permission` (served by")
                w.commentLine(" * `service` and `service-routes`) whose body filters by `ctx.actor`.")
            } else {
                w.commentLine(" * declare an owner-scoped `operation.query` or `operation.command` with")
                w.commentLine(" * `@permission` (served by `service` and `service-routes`) whose body filters by `ctx.actor`.")
            }
            w.commentLine(" * Component scan mounts this controller even if nothing wires it. Exclude the entity in")
            w.commentLine(" * this generator's pom `<filters>` (e.g. `<filter>!pkg::Entity</filter>`), regenerate,")
            w.commentLine(" * and delete this file if it is still on disk.")
            return
        }
        // No `/**` glob in the example: Kotlin NESTS block comments, so a `/*` inside this
        // KDoc would open a comment that never closes and the file would not compile.
        if (readOnly) {
            w.commentLine(" * Auth: these read endpoints are unauthenticated. In your Spring Security config, require")
        } else {
            w.commentLine(" * Auth: these endpoints are unauthenticated. In your Spring Security config, require")
        }
        w.commentLine(" * authentication for `$routeBase` and every path under it (`requestMatchers` + `authenticated()`).")
        w.commentLine(" * A row-ownership rule (\"only the owner may read this row\") can't be expressed in path")
        if (readOnly) {
            w.commentLine(" * config — declare an owner-scoped `operation.query` with `@permission` (served by")
            w.commentLine(" * `service` and `service-routes`) whose body filters by `ctx.actor`.")
        } else {
            w.commentLine(" * config — declare an owner-scoped `operation.query` or `operation.command` with")
            w.commentLine(" * `@permission` (served by `service` and `service-routes`) whose body filters by `ctx.actor`.")
        }
        w.commentLine(" * Component scan mounts this controller even if nothing wires it. Exclude the entity in")
        w.commentLine(" * this generator's pom `<filters>` (e.g. `<filter>!pkg::Entity</filter>`), regenerate,")
        w.commentLine(" * and delete this file if it is still on disk.")
    }

    /** [valueFree]: a write to a table that holds a credential, see [KotlinRedaction.writeValueFree]. */
    private fun openTransactionHandler(w: KotlinWriter, signature: String, permission: String?, valueFree: Boolean = false) {
        if (permission == null) {
            w.open("$signature = transaction {")
        } else {
            w.open("$signature {")
            w.line("requirePermission(${KotlinWriter.str(permission)}, request)")
            w.open("return transaction {")
        }
        if (valueFree) w.open("valueFree {")
    }

    private fun closeTransactionHandler(w: KotlinWriter, permission: String?, valueFree: Boolean = false) {
        if (valueFree) w.close("}")
        w.close("}")
        if (permission != null) w.close("}")
    }

    /**
     * Opens a handler that checks its request BEFORE it takes a database connection: the permission,
     * then the checks the caller writes (each a plain `return`), then [openTransactionBody]. A refused
     * request opens no transaction. Close it with [closeCheckedHandler].
     */
    private fun openCheckedHandler(w: KotlinWriter, signature: String, permission: String?) {
        w.open("$signature {")
        if (permission != null) w.line("requirePermission(${KotlinWriter.str(permission)}, request)")
    }

    /** [openCheckedHandler] for a handler whose parameter list is already open. */
    private fun reopenCheckedHandler(w: KotlinWriter, returnType: String, permission: String?) {
        w.reopen("): $returnType {")
        if (permission != null) w.line("requirePermission(${KotlinWriter.str(permission)}, request)")
    }

    private fun openTransactionBody(w: KotlinWriter, valueFree: Boolean = false) {
        w.open("return transaction {")
        if (valueFree) w.open("valueFree {")
    }

    private fun closeCheckedHandler(w: KotlinWriter, valueFree: Boolean = false) {
        if (valueFree) w.close("}")
        w.close("}")
        w.close("}")
    }

    /** The `sort` parameter, parsed before the transaction opens; [badRequest] is the refusal expression. */
    private fun appendSortCheck(w: KotlinWriter, shortName: String, badRequest: String) {
        w.line("val parsedSort = if (sort == null) null else parse${shortName}Sort(sort)")
        w.indented { w.line("?: return $badRequest") }
    }

    /** ORDER BY the sort [appendSortCheck] parsed, inside the transaction. */
    private fun appendOrderBy(w: KotlinWriter, table: String, shortName: String, sortFields: List<String>) {
        w.open("if (parsedSort != null) {")
        w.line("val (field, dir) = parsedSort")
        writeOrderBy(w, table, shortName, sortFields, exposedApi())
        w.close("}")
    }

    /**
     * Insert a row and bind it, as the database stored it, to `saved`. [columns] writes the
     * `it[<table>.<column>] = …` lines.
     *
     * PostgreSQL answers the stored row from the INSERT itself (`RETURNING`), so the create is one
     * statement. Exposed's `resultedValues` is not used for this: it holds the values the caller SENT
     * (an unrounded decimal, a nanosecond timestamp), not the ones the column kept. Another store
     * reads the row back by key, and so does a write-through entity, whose row is read from its view
     * ([readObj]) and carries derived fields the table does not have.
     */
    private fun appendInsertReturningSaved(w: KotlinWriter, table: String, readObj: String, pkFieldName: String, columns: () -> Unit) {
        val readBack = "$readObj.selectAll().where { $readObj.$pkFieldName eq newId }.single()"
        if (readObj != table) {
            w.open("val newId = $table.insert {")
            columns()
            w.close("}[$table.$pkFieldName]")
            w.line("val saved = $readBack")
            return
        }
        w.open("val values: $table.(InsertStatement<Number>) -> Unit = {")
        columns()
        w.close("}")
        w.line("// PostgreSQL answers the stored row from the INSERT itself; another store reads it back.")
        w.open("val saved = if (currentDialect is PostgreSQLDialect) {")
        w.line("$table.insertReturning(body = values).single()")
        w.reopen("} else {")
        w.line("val newId = $table.insert(values)[$table.$pkFieldName]")
        w.line(readBack)
        w.close("}")
    }

    /** The imports [appendInsertReturningSaved] needs beyond `insert` and `selectAll`. */
    private fun useInsertReturning(w: KotlinWriter) {
        val api = exposedApi()
        w.use(ExposedImports.jdbc(api, "insertReturning"))
        w.use(ExposedImports.statements(api, "InsertStatement"))
        w.use(ExposedImports.vendors(api, "PostgreSQLDialect"))
        w.use(ExposedImports.vendors(api, "currentDialect"))
    }

    private fun appendGuardHelpers(w: KotlinWriter) {
        w.blank()
        w.text(
            """
            private fun requirePermission(permission: String, request: HttpServletRequest) {
                val actor = actors.actorOf(request)
                if (!policy.allows(PermissionRequest(permission, actor, null, null))) {
                    throw if (actor == null) ServiceRefusal.unauthenticated() else ServiceRefusal.forbidden()
                }
            }

            @ExceptionHandler(ServiceRefusal::class)
            fun onRefusal(e: ServiceRefusal): ResponseEntity<Any> = ResponseEntity.status(e.status).body(e.body)
            """
        )
    }

    /** `private val <Short>KnownFields`: every declared field name, as named on the wire (only under `reject`). */
    private fun appendKnownFields(w: KotlinWriter, shortName: String, names: Collection<String>) {
        if (!rejectUnknown) return
        w.line("/** GENERATED — every field ${shortName} declares, as named on the wire: a body key outside it is refused. */")
        w.line("private val ${shortName}KnownFields: Set<String> = setOf(${names.distinct().joinToString(", ") { "\"$it\"" }})").blank()
    }

    /** The unknown-key check of a write handler (after the non-object-body answer), only under `reject`. */
    private fun appendUnknownGuard(w: KotlinWriter, shortName: String) {
        if (!rejectUnknown) return
        w.line("val unknownKeys = MetaUnknownBodyKeys.refusal(body, ${shortName}KnownFields)")
        w.line("if (unknownKeys != null) return ResponseEntity.badRequest().body(unknownKeys as Any)")
    }

    /**
     * The refusal of a `limit` above the ceiling (`api.pagination.maxLimit`, else
     * [ApiSettings.DEFAULT_MAX_PAGE_LIMIT] = 1000), at the head of a list handler, and
     * of a negative one (the malformed-bound envelope, as the TypeScript routes answer), so a
     * `LIMIT -1` never reaches a store that reads it as no limit (SQLite) and steps around the cap.
     */
    private fun limitTooLargeBodyExpr(maxLimit: Long): String =
        "mapOf(\"error\" to \"limit_too_large\", \"maxLimit\" to ${maxLimit}L, \"message\" to \"At most $maxLimit rows per response; read in pages with ?limit= and ?offset=, or raise api.pagination.maxLimit.\") as Any"

    private fun appendLimitGuard(w: KotlinWriter) {
        val maxLimit = apiSettings.pagination()?.maxLimit() ?: ApiSettings.DEFAULT_MAX_PAGE_LIMIT
        w.line("if (limit != null && limit < 0) return ResponseEntity.badRequest().body(mapOf(\"error\" to \"pagination.invalid_value\", \"param\" to \"limit\", \"value\" to limit.toString(), \"expected\" to \"a non-negative integer (0 or more)\") as Any)")
        w.line("if (limit != null && limit > ${maxLimit}L) return ResponseEntity.badRequest().body(${limitTooLargeBodyExpr(maxLimit)})")
    }

    /** Parse `limit` and `offset` for an M:N traversal before opening a transaction. */
    private fun appendM2mBounds(w: KotlinWriter, maxLimit: Long) {
        w.line("var requestedLimit: Int? = null")
        w.open("if (limit != null) {")
        w.line("val n = limit.toLongOrNull()?.takeIf { it >= 0 }")
        w.indented { w.line("?: return ResponseEntity.badRequest().body(mapOf(\"error\" to \"pagination.invalid_value\", \"param\" to \"limit\", \"value\" to limit, \"expected\" to \"a non-negative integer (0 or more)\") as Any)") }
        w.line("if (n > ${maxLimit}L) return ResponseEntity.badRequest().body(${limitTooLargeBodyExpr(maxLimit)})")
        w.line("requestedLimit = n.coerceAtMost(Int.MAX_VALUE.toLong()).toInt()")
        w.close("}")
        w.line("val effectiveOffset: Long = if (offset == null) 0L else offset.toLongOrNull()?.takeIf { it >= 0 }")
        w.indented { w.line("?: return ResponseEntity.badRequest().body(mapOf(\"error\" to \"pagination.invalid_value\", \"param\" to \"offset\", \"value\" to offset, \"expected\" to \"a non-negative integer (0 or more)\") as Any)") }
    }

    /** The page size a list handler uses when `limit` is omitted. */
    private fun defaultLimit(): String =
        (apiSettings.pagination()?.defaultLimit() ?: ApiSettings.DEFAULT_PAGE_LIMIT)
            .coerceAtMost(Int.MAX_VALUE.toLong()).toString()

    override fun setRun(run: Collection<Generator>) {
        exportWired = EmitsReportExport.includedIn(run)
    }

    /**
     * Whether a `report-export` generator ([EmitsReportExport]) is in this run, as [setRun]
     * reports it. A served report's list route then also answers `?format=csv|json|xml` (the
     * "Report export" section of `docs/features/api-contract.md`); the handler reads its cap from
     * the generated `<Report>Export.MAX_ROWS`, so the cap is set once, on `report-export`
     * (`maxRows`). Without one the generated routes are byte-identical to a project without the
     * feature. The two caps never both apply to one request: with `?format` the export cap
     * governs and `report_too_large` never answers; without it [ARG_REPORT_MAX_ROWS] is
     * untouched.
     */
    protected fun reportExport(): Boolean = exportWired

    /**
     * FR-019: where a `@provided` enum is referenced from, read from the same two generator args
     * every generator that types an enum takes ([Fr019SharedEnum.ProvidedEnumConfig.fromArgs]).
     */
    private val providedEnums: Fr019SharedEnum.ProvidedEnumConfig
        get() = Fr019SharedEnum.ProvidedEnumConfig.fromArgs(args)

    override fun getFilterClass(): Class<MetaObject> = MetaObject::class.java

    override fun execute(loader: MetaDataLoader) {
        TenancyRefusal.refuseDataAccess(this, loader)
        parseArgs()
        apiSettings = loader.root.apiSettings
        val outRoot = Paths.get(outDir.absolutePath)
        // ADR-0019 Amendment 1: every controller reads a decimal filter operand, a decimal PATCH value
        // and an unreadable body through its package's generated MetaDecimalWire (no MetaObjects import).
        val decimalWirePackages = linkedSetOf<String>()
        val durationWirePackages = linkedSetOf<String>()
        durationsIso = WireFormat.of(loader.root).durationsIso()

        for (declared in loader.metaObjects) {
            if (!isSelected(declared)) continue
            // FR-044: a served report is emitted from its read model, the same object the
            // filter-allowlist, entity and table generators emit from, so the four files name
            // the same fields. Any other report maps to null and gets no controller.
            val entity = RestSurfaceGate.restShapeOf(declared) ?: continue
            // Abstract entities are inheritance scaffolding — never emit a CRUD controller.
            if (KotlinGenUtil.isAbstractEntity(entity)) continue
            // FR-017 TPH: a subtype is folded into its base's single table + base controller (it
            // also carries no own source.rdb, so the guard below would skip it too).
            if (KotlinTphPlan.isTphSubtype(entity)) continue
            // ADR-0039: resolving source lookup (inherited source.rdb via extends).
            val sourceRdb = KotlinGenUtil.firstRdbSource(entity) ?: continue
            val kind = sourceRdb.effectiveKind
            // THE shared gate (codegen-base RestSurfaceGate), the same CALL
            // KotlinFilterAllowlistGenerator makes — the generated controller references
            // <Short>FilterAllowlist by name, so two predicates that merely agree today are
            // a compile failure waiting for one of them to move. It admits a writable table
            // entity, a write-through entity (detected order-independently, NEVER
            // firstRdbSource — the pre-#214 gate used that and skipped a view-source-first
            // one), and since F22 a view-kind object.projection.
            if (!RestSurfaceGate.emitsRestSurface(entity)) {
                when (kind) {
                    // A read-only kind reaching here is a projection the gate declined (a
                    // proc-kind one) or an ENTITY over a view — ADR-0028 forbids the latter,
                    // but the message stays accurate either way.
                    MetaSource.KIND_VIEW, MetaSource.KIND_MATERIALIZED_VIEW -> {
                        LOG.debug(
                            "skipping controller for {} — source.rdb @kind='{}' is read-only and this is not a projection",
                            entity.name, kind
                        )
                    }
                    MetaSource.KIND_STORED_PROC -> {
                        LOG.debug(
                            "skipping controller for {} — source.rdb @kind='storedProc' is handled by KotlinStoredProcGenerator",
                            entity.name
                        )
                    }
                    else -> {
                        LOG.warn(
                            "skipping controller for {} — source.rdb @kind='{}' has no controller generator yet",
                            entity.name, kind
                        )
                    }
                }
                continue
            }
            // F22 — a view-only projection gets a READ-ONLY controller: reads served, every
            // write verb answering the cross-port 405 envelope.
            decimalWirePackages.add(PackageMapping.splitFqn(entity.name).first)
            // field.duration: a filter operand / PATCH value reads through the package's MetaDurationWire.
            if ((entity.metaFields + KotlinTphPlan.collectSubtypeFields(entity, loader)).any { it is DurationField }) {
                durationWirePackages.add(PackageMapping.splitFqn(entity.name).first)
            }
            if (RestSurfaceGate.isReadOnly(entity)) {
                emitReadOnly(entity, outRoot, loader)
                continue
            }
            // FR-017 TPH: a discriminator base emits ONE controller mounting the polymorphic
            // collection routes plus a full per-subtype CRUD set scoped by the discriminator.
            val tph = KotlinTphPlan.planFor(entity, loader)
            if (tph != null) emitTph(entity, tph, outRoot, loader) else emit(entity, outRoot, loader)
        }
        val wire = WireFormat.of(loader.root)
        for (pkg in decimalWirePackages) KotlinDecimalWireEmitter.write(pkg, outRoot, wire)
        // The validation envelope every controller collects its issues into, beside MetaDecimalWire.
        for (pkg in decimalWirePackages) KotlinValidationIssuesEmitter.write(pkg, outRoot)
        if (rejectUnknown) for (pkg in decimalWirePackages) KotlinUnknownBodyKeysEmitter.write(pkg, outRoot)
        for (pkg in durationWirePackages) KotlinDurationWireEmitter.write(pkg, outRoot)
        if (guardRequired) for (pkg in decimalWirePackages) writeActorsFile(pkg, outRoot)
    }

    /** #484: the call that turns a ResultRow into the response value — redacted when [creds] is non-empty. */
    private fun wireRow(shortName: String, creds: Collection<String>, arg: String): String =
        if (creds.isEmpty()) "rowTo$shortName($arg)" else "redact$shortName(objectMapper, rowTo$shortName($arg))"

    /**
     * #484: a credential is never returned. The shared data class keeps its declared types, so the key is
     * dropped from the serialized tree at the HTTP boundary (absent, not null), through the same mapper
     * (and so the same wire annotations) the response would use. [strips] says whether this file needs the
     * shared `stripCredentials` helper at all (its own [creds], or an M:N target's).
     */
    private fun appendRedactor(w: KotlinWriter, shortName: String, creds: Collection<String>, strips: Boolean) {
        if (strips) KotlinRedaction.writeStripCredentials(w)
        if (creds.isEmpty()) return
        w.line("/** GENERATED — the ${shortName} response value with its credential field(s) removed. */")
        w.line("private fun redact${shortName}(mapper: ObjectMapper, row: ${shortName}): Any =")
        w.indented { w.line("stripCredentials(mapper, row, ${creds.joinToString(", ") { "\"$it\"" }})") }.blank()
    }

    /**
     * Refuse a controller whose rows would carry a `@secret` member inside an object. A TPH base's union
     * row and an M:N target's row carry no object and no map (their queries read scalar columns only), so
     * neither asks.
     */
    private fun refuseSentSecrets(entity: MetaObject, hidden: Collection<String>) =
        SentSecrets.refuse("\"${entity.shortName}\"", listOf(entity), hidden) { it !is ObjectField || isJsonbObjectColumn(it) }

    private fun credentialNames(fields: Collection<MetaField<*>>): List<String> =
        fields.filter { KotlinGenUtil.isCredentialField(it) }.map { it.name }.distinct()

    protected open fun emit(entity: MetaObject, outRoot: Path, loader: MetaDataLoader) {
        val api = exposedApi()
        val (pkg, shortName) = PackageMapping.splitFqn(entity.name)
        val (tablePkg, tableObjectName) = KotlinNaming.writeTableObject(entity)
        // #214 FR-024 §7: writes (create / update / delete) target the write `<Short>Table` (the
        // base's, for an extended object); reads
        // (rowTo, list, get, the filter + sort surface, and the create/update re-reads) route to the
        // `<Short>View` for a write-through entity so the derived fields come back. For a vanilla
        // entity readObj == tableObjectName, so the emitted controller is byte-identical.
        val writeThrough = entity.isWriteThrough
        val readObj = if (writeThrough) KotlinNaming.viewObjectName(shortName) else tableObjectName
        val routeBase = KotlinNaming.controllerPath(entity)

        // Primary key: single-field PKs only for v1. Composite PKs are uncommon for HTTP
        // CRUD (you'd need a URL grammar for composite ids — out of scope; the C# port
        // degrades to collection-GET-only there). The by-id route signatures bind the PK
        // FIELD's OWN Kotlin type (uuid → UUID, long → Long, int → Int, string → String)
        // — a hard-coded Long against a uuid-PK entity's Exposed Column<UUID> does not
        // compile. Fallback when no single-field PK resolves: "id" : Long (the
        // historical default).
        // ADR-0039: identities are inheritable — an entity may inherit its primary
        // identity from a BaseEntity via extends. RESOLVE via getIdentities(true);
        // entity.children (own-only) would miss it.
        val primary = entity.getIdentities(true)
            .filterIsInstance<MetaIdentity>()
            .firstOrNull { it.isPrimary }
        val pkFieldName = primary?.let { KotlinGenUtil.keyFields(entity, it).firstOrNull() } ?: DEFAULT_PK_FIELD
        val pkParamType = primaryKeyParamType(entity, pkFieldName)

        val createGroup = KotlinGenUtil.resolveWriteGroup(entity, com.metaobjects.screens.MetaGroup.NAME_CREATE)
        KotlinGenUtil.checkCreateGroupRequiredFields(entity, createGroup)
        val updateGroup = KotlinGenUtil.resolveWriteGroup(entity, com.metaobjects.screens.MetaGroup.NAME_UPDATE)

        // FR-035: the PATCH-settable columns = scalar + value-object fields minus the PK. Program D:
        // a field.object value-object jsonb column IS settable — bound via Jackson treeToValue into
        // the generated VO record / List<VO> and validated (spec §0). A dict-of-VO MapField is
        // settable the same way (Map<String, VO>, each value validated). Still EXCLUDED: a
        // scalar-valued MapField and the `field.string @dbColumnType=jsonb` open bag (its
        // in-process type is a kotlinx JsonElement the raw-JsonNode patch path can't bind — a
        // create-only column, see KNOWN_GAPS).
        // When this is EMPTY (a PK + only map/open-bag columns) the controller emits no ObjectMapper
        // ctor param / TypeReference import (they'd be unused → allWarningsAsErrors).
        val basePatchSettableFields = KotlinGenUtil.columnFields(entity).filter {
            // A dict-of-VO map (field.map @objectRef) IS settable, like a jsonb value-object column;
            // a scalar-valued map stays out (unchanged).
            (it !is MapField || isVoMapColumn(it)) && it.name != pkFieldName &&
                !KotlinTypeMapper.isJsonbOpenBag(it) &&
                // Program D: only a jsonb value-object column is settable. A flattened object
                // field (@storage:flattened) is materialised by the Exposed table as per-subfield
                // columns — there is no single `Table.<field>` to bind — so it stays excluded.
                (it !is ObjectField || isJsonbObjectColumn(it)) &&
                // #214: a DERIVED (origin.*) field on a write-through entity has no column on the
                // write table — it is computed by the read view — so it is never a write/patch target.
                !(writeThrough && KotlinGenUtil.isDerivedField(it)) &&
                // #203/ADR-0045: an @autoSet column is server-owned — the generated controller
                // stamps it (the API surface owns the write semantic); a caller cannot set it via PATCH.
                !KotlinGenUtil.isAutoSetField(it) &&
                // FR-037 R1: both non-readWrite @mutability modes leave the PATCH settable set —
                // `readOnly` is never written at all, `writeOnce` is frozen after create. A value
                // presented for one is STRIPPED (it is simply not in the settable set), not 400'd:
                // that is the uniform behaviour of every excluded key on this path, and the
                // generated edit form submits every registered field.
                !KotlinGenUtil.isReadOnlyMutability(it) &&
                !KotlinGenUtil.isWriteOnceMutability(it) &&
                // #484: @formExclude / credential fields are stripped like the above, never 400'd.
                !KotlinGenUtil.isApiWriteDenied(it)
        }
        val updateAllowed = updateGroup.allowedFields
        val createAllowed = createGroup.allowedFields
        val patchSettableFields = if (updateAllowed != null) {
            basePatchSettableFields.filter { it.name in updateAllowed }
        } else {
            basePatchSettableFields
        }
        val createCatchFields = if (createAllowed != null) {
            KotlinGenUtil.columnFields(entity).filter {
                (it !is MapField || isVoMapColumn(it)) &&
                    (it.name != pkFieldName || KotlinGenUtil.isAssignedPrimaryKeyField(it)) &&
                    !KotlinTypeMapper.isJsonbOpenBag(it) &&
                    (it !is ObjectField || isJsonbObjectColumn(it)) &&
                    !(writeThrough && KotlinGenUtil.isDerivedField(it)) &&
                    !KotlinGenUtil.isAutoSetField(it) &&
                    !KotlinGenUtil.isReadOnlyMutability(it) &&
                    !KotlinGenUtil.isApiWriteDenied(it) &&
                    it.name in createAllowed
            }
        } else {
            basePatchSettableFields
        }
        val hasPatchFields = patchSettableFields.isNotEmpty()
        val rawCreateBind = hasPatchFields || createGroup.explicit
        // #484: credential fields are removed from every response at the HTTP boundary.
        val creds = credentialNames(entity.metaFields)
        refuseSentSecrets(entity, creds)
        val m2mNavsForMapper = KotlinM2mSupport.resolve(entity, loader, providedEnums)
        val strips = creds.isNotEmpty() || m2mNavsForMapper.any { it.targetCredentialFields.isNotEmpty() }
        val needsMapper = hasPatchFields || createGroup.explicit || rejectUnknown || strips

        // #203/ADR-0045: @autoSet columns are stamped by the generated controller, not bound from
        // the caller. insert stamps BOTH onCreate+onUpdate (a fresh row's updatedAt == createdAt —
        // captured from ONE now() per temporal type so they are exactly equal); a patch re-stamps
        // onUpdate on EVERY write (even an empty body) and never rewrites onCreate. An @autoSet
        // field is a real write-table column (never derived), so only the PK / write-through-derived
        // guards apply.
        val insertAutoSetFields = KotlinGenUtil.columnFields(entity).filter {
            KotlinGenUtil.isAutoSetField(it) && it.name != pkFieldName &&
                !(writeThrough && KotlinGenUtil.isDerivedField(it))
        }
        val onUpdateAutoSetFields = insertAutoSetFields.filter {
            KotlinGenUtil.autoSetPolicy(it) == KotlinGenUtil.AUTO_SET_ON_UPDATE
        }
        // One captured now()-val per distinct temporal type, so all same-type @autoSet columns in a
        // single insert receive the identical value (createdAt == updatedAt exactly).
        val insertNowVal = LinkedHashMap<String, String>() // nowExpr → local val name
        insertAutoSetFields.forEach { f ->
            insertNowVal.getOrPut(KotlinTypeMapper.nowExpr(f)) { "autoSetNow${insertNowVal.size}" }
        }

        // Sort allowlist: every scalar field is sortable. Skip ObjectField (no SQL column
        // surface on the Exposed Table; @storage controls a separate column shape) and the
        // `field.string @dbColumnType=jsonb` open bag — a JSONB value is not a scalar sort
        // target (its in-process type is a kotlinx JsonElement, not a comparable scalar).
        // A credential (view.password) is never sortable: the order would leak the hidden value.
        val sortFields = KotlinGenUtil.columnFields(entity)
            .filterNot { isNonScalarSurface(it) || KotlinGenUtil.isCredentialField(it) }
            .map { it.name }

        // Per-field dispatch map (filter dispatch); only used inside the generated
        // file. Each entry carries the field name, its subtype (drives the dispatch arm
        // shape + value-coercion path) and the Exposed column's element Kotlin type
        // (drives the eq/ne/in value cast — Exposed's typed `Column<T>.eq` rejects a bare
        // `Any?`, so each predicate value is cast to the column's element type).
        // The `field.string @dbColumnType=jsonb` open bag is excluded: it is not @filterable
        // (so the FilterAllowlist omits it) AND its column element type is a kotlinx
        // JsonElement — emitting a filter-dispatch arm (`p.value as JsonElement`) would
        // reference an un-imported type and produce a controller that does not compile.
        val scalarFields: List<ScalarFieldSpec> = KotlinGenUtil.columnFields(entity)
            .filterNot { isNonScalarSurface(it) }
            .map { ScalarFieldSpec(it.name, it.subType, columnElementType(it), intBackedEnumType(it, entity)) }

        val allowlistName = "${shortName}FilterAllowlist"
        // FR-018: M:N navs declared on this entity (derived junction FK fields via the
        // cross-port SSOT). Drives the GET /{id}/<relationName> traversal sub-resources.
        val m2mNavs = KotlinM2mSupport.resolve(entity, loader, providedEnums)
        val w = KotlinWriter().packageName(pkg)
        w.use(ExposedImports.core(api, "Op"))
        w.use(ExposedImports.core(api, "SortOrder"))
        w.use(ExposedImports.core(api, "ResultRow"))
        // issue #390 (review fix): under 1.x, SqlExpressionBuilder is gone — every operator
        // the filter-pipeline's WhereOp (and delete's bare `eq`) got for free through
        // `with(SqlExpressionBuilder) { ... }` is now a plain top-level import, scoped to
        // exactly what this entity's scalarFields will make emitFilterPipeline emit — see
        // v1FilterOperatorImports.
        if (api == ExposedApi.V1) {
            for (op in v1FilterOperatorImports(scalarFields)) w.use(ExposedImports.core(api, op))
        } else {
            w.use("org.jetbrains.exposed.sql.SqlExpressionBuilder")
        }
        w.use(ExposedImports.core(api, "and"))
        w.use(ExposedImports.jdbc(api, "deleteWhere"))
        w.use(ExposedImports.jdbc(api, "insert"))
        if (!writeThrough) useInsertReturning(w)
        w.use(ExposedImports.jdbc(api, "selectAll"))
        w.use(ExposedImports.jdbc(api, "update"))
        w.use(ExposedImports.transactions(api, "transaction"))
        w.use("com.fasterxml.jackson.databind.JsonNode")
        // ObjectMapper + TypeReference are used ONLY by the per-field patch bind, which is
        // emitted only when there ARE settable fields — omit them otherwise (unused import /
        // ctor param would fail the module's allWarningsAsErrors compile).
        if (hasPatchFields || (createGroup.explicit && createCatchFields.isNotEmpty())) w.use("com.fasterxml.jackson.core.type.TypeReference")
        if (needsMapper) w.use("com.fasterxml.jackson.databind.ObjectMapper")
        // FR-036: the controller enforces the entity's field constraints over HTTP through a
        // jakarta Validator (POST body + present PATCH values) — always injected in this
        // writable-table path (a read-only projection controller never reaches emit()).
        w.use("jakarta.validation.Validator")
        w.use("org.springframework.http.HttpStatus")
        w.use("org.springframework.http.ResponseEntity")
        w.use("org.springframework.web.bind.annotation.DeleteMapping")
        w.use("org.springframework.web.bind.annotation.ExceptionHandler")
        w.use("org.springframework.web.bind.annotation.GetMapping")
        w.use("org.springframework.web.bind.annotation.PathVariable")
        w.use("org.springframework.web.bind.annotation.PostMapping")
        w.use("org.springframework.web.bind.annotation.RequestBody")
        w.use("org.springframework.web.bind.annotation.RequestMapping")
        w.use("org.springframework.web.bind.annotation.RequestMethod")
        w.use("org.springframework.web.bind.annotation.RequestParam")
        w.use("org.springframework.web.bind.annotation.RestController")
        w.use("jakarta.servlet.http.HttpServletRequest")
        w.use("java.io.ByteArrayOutputStream")
        w.use("java.nio.charset.StandardCharsets")
        w.use("java.sql.Timestamp")
        // ADR-0036 Wave 2: a default field.timestamp column maps to java.time.Instant
        // (the WHERE-arm casts `p.value as Instant`); import it only when such a column
        // is present so entities without one stay byte-identical.
        if (scalarFields.any { it.elementType == "Instant" }) {
            w.use("java.time.Instant")
        }
        // A uuid PK / uuid scalar column surfaces java.util.UUID in the by-id route
        // signatures and the filter-dispatch casts; import it only when present so
        // uuid-free entities stay byte-identical.
        if (pkParamType == "UUID" || scalarFields.any { it.elementType == "UUID" }) {
            w.use("java.util.UUID")
        }
        // Pre-existing gap found while adding issue #390's controller-tier compile pass
        // (review fix #2): a filterable field.decimal's WHERE-arm casts `p.value as
        // BigDecimal` (see emitPerFieldDispatchArm) with no import anywhere in this file —
        // "Unresolved reference: BigDecimal" on BOTH exposedApi values (this generator never
        // excludes DecimalField from scalarFields the way emitTph's filterSpecs does; no
        // existing test compiled this entity+controller combination to catch it). Fixed for
        // both: nothing depends on broken, never-compiled output, so there is no
        // byte-identical contract to preserve here. Same conditional-import shape as
        // Instant/UUID above.
        if (scalarFields.any { it.elementType == "BigDecimal" }) {
            w.use("java.math.BigDecimal")
        }
        // Same pre-existing gap, same fix, for a filterable field.uri / field.inet (a
        // @lenient one degrades to String — see KotlinTypeMapper.lenientNetField — and
        // needs neither import, which is exactly why this checks elementType, not subType).
        if (scalarFields.any { it.elementType == "URI" }) {
            w.use("java.net.URI")
        }
        if (scalarFields.any { it.elementType == "InetAddress" }) {
            w.use("java.net.InetAddress")
        }
        if (scalarFields.any { it.elementType == "Duration" }) {
            w.use("java.time.Duration")
        }
        // FR-009 (#179): a filterable enum column is compared as its stored string via
        // `col.castTo<String>(TextColumnType())`; import both only when such a column exists
        // so entities without a filterable enum stay byte-identical.
        if (scalarFields.any { needsStringCastDispatch(it.subType, it.elementType, it.intBackedEnumType) }) {
            w.use(ExposedImports.core(api, "TextColumnType"))
            w.use(ExposedImports.core(api, "castTo"))
        }
        w.use("java.time.LocalDate")
        w.use("java.time.LocalDateTime")
        w.use("java.time.LocalTime")
        w.use("java.time.format.DateTimeFormatter")
        if (tablePkg != pkg) w.use(if (tablePkg.isEmpty()) tableObjectName else "$tablePkg.$tableObjectName")
        for (line in KotlinM2mSupport.importLines(m2mNavs, pkg, junction = false, dataClass = true)) {
            w.use("$line")
        }
        w.blank()
        appendSortSurface(w, shortName, entity, sortFields)
        appendKnownFields(w, shortName, entity.metaFields.map { it.name })

        // FR-009 filter pipeline. Three stages:
        //   1. data class ${shortName}FilterPredicate — parsed + validated one
        //      filter[<f>][<op>]=<v> entry (value already coerced to a Kotlin type).
        //   2. parse${shortName}Filter — walks the raw query string (decoded per
        //      component, tolerating a malformed escape), matching the grammar against
        //      ${allowlistName}.FIELDS + .OPS_BY_FIELD. Returns either predicates or
        //      one of the cross-port error envelope keys.
        //   3. ${shortName}WhereOp — converts the predicate list into an Exposed
        //      Op<Boolean> bound against ${tableObjectName}'s columns. Multiple
        //      predicates AND together. Per-field arms know each column's Kotlin
        //      type at compile time (no reflection / runtime cast surprises).
        // #214: the filter + sort surface reads through the READ object (the view for a
        // write-through entity), so its per-field Exposed dispatch binds against `readObj`.
        emitFilterPipeline(w, shortName, readObj, allowlistName, scalarFields)

        appendRowToMapper(w, shortName, entity, readObj)
        appendRedactor(w, shortName, creds, strips)

        val policyStem = policyStemOf(entity)
        val listPerm = if (guardRequired) CrudPermissions.permission(entity, CrudPermissions.VERB_LIST) else null
        val getPerm = if (guardRequired) CrudPermissions.permission(entity, CrudPermissions.VERB_GET) else null
        val createPerm = if (guardRequired) CrudPermissions.permission(entity, CrudPermissions.VERB_CREATE) else null
        val updatePerm = if (guardRequired) CrudPermissions.permission(entity, CrudPermissions.VERB_UPDATE) else null
        val deletePerm = if (guardRequired) CrudPermissions.permission(entity, CrudPermissions.VERB_DELETE) else null
        val reqParam = if (guardRequired) ", request: HttpServletRequest" else ""

        w.line("/**")
        w.commentLine(" * GENERATED — REST controller for ${shortName} entity. Implements the cross-port API contract.")
        w.commentLine(" *")
        appendAuthDoc(w, routeBase, false, policyStem)
        w.commentLine(" */")
        w.line("@RestController")
        w.line("@RequestMapping(\"$routeBase\")")
        // FR-036: `validator` is always injected (POST + present-PATCH-value enforcement).
        // FR-035 present-key PATCH: the update handler binds the RAW JsonNode (not a
        // @Valid data class, which cannot see absent-vs-null) and per-field-binds present
        // values via the Spring-configured ObjectMapper — injected only when there ARE
        // settable fields (a PK + only object/jsonb columns needs no mapper).
        val ctorParams = buildList {
            if (needsMapper) add("private val objectMapper: ObjectMapper")
            add("private val validator: Validator")
            if (guardRequired) {
                add("private val policy: ${policyStem}Policy<A>")
                add("private val actors: Actors<A>")
            }
        }
        val typeParam = if (guardRequired) "<A>" else ""
        w.open("class ${shortName}Controller$typeParam(${ctorParams.joinToString(", ")}) {").blank()

        appendListHandler(w, shortName, readObj, sortFields, creds, listPerm)

        appendGetHandler(w, shortName, readObj, pkFieldName, pkParamType, creds, getPerm)

        // POST — create. FR-036: validate the bound body through the jakarta Validator and
        // 400 with the cross-port envelope on any violation BEFORE the insert. (@Valid's
        // default 400 body is NOT the cross-port {error:"validation"} shape and does not fire
        // under MockMvc standaloneSetup — so the check is explicit here.)
        w.line("@PostMapping")
        val patchKtType = { field: MetaField<*> ->
            val elem: String = if (field is ObjectField) {
                voElementTypeFqn(field, loader)
            } else if (field is MapField) {
                "kotlin.collections.Map<kotlin.String, ${voMapValueTypeFqn(field, loader)}>"
            } else {
                (KotlinTypeMapper.enumTypeName(field, entity, providedEnums) ?: KotlinTypeMapper.kotlinTypeName(field)).toString()
            }
            if (field.isArrayType) "kotlin.collections.List<$elem>" else elem
        }
        if (rawCreateBind) {
            // Bind the raw body so a body Jackson cannot bind as a whole (a required value missing) still
            // gets EVERY issue listed: on a failed bind each present field is bound and validated on its own,
            // and the failure itself is added at the field it names.
            openCheckedHandler(w, "fun create(@RequestBody body: JsonNode$reqParam): ResponseEntity<Any>", createPerm)
            w.line("val issues = MetaValidationIssues.Collector()")
            w.line("if (!body.isObject) return ResponseEntity.badRequest().body(issues.add(\"invalid_type\", emptyList(), \"request body must be a JSON object\").body() as Any)")
            appendUnknownGuard(w, shortName)
            val bindNodeVar = if (createGroup.explicit) {
                val retained = createGroup.allowedFields!!.joinToString(", ") { "\"${KotlinGenUtil.kotlinStringLiteral(it)}\"" }
                w.line("val createBody = (body.deepCopy() as com.fasterxml.jackson.databind.node.ObjectNode).apply { retain(listOf($retained)) }")
                "createBody"
            } else {
                "body"
            }
            w.open("val dto: ${shortName} = try {")
            w.line("objectMapper.treeToValue($bindNodeVar, ${shortName}::class.java)")
            w.reopen("} catch (e: Exception) {")
            // A required value with no default that is absent or null cannot bind: list EACH one here, since
            // Jackson names only the first it meets.
            for (field in createCatchFields) {
                val viewReq = KotlinGenUtil.hasRequiredValidator(createGroup.viewValidatorsByField[field.name])
                if ((KotlinGenUtil.isRequiredField(field) || viewReq) && !field.hasMetaAttr(MetaField.ATTR_DEFAULT) &&
                    !KotlinGenUtil.isServerOwnedOnCreate(field, entity) && !KotlinGenUtil.isNullableShapeProperty(field) &&
                    !KotlinGenUtil.isDerivedField(field)
                ) {
                    w.line("if (!$bindNodeVar.has(\"${field.name}\") || $bindNodeVar.get(\"${field.name}\").isNull) issues.add(\"invalid_type\", listOf(\"${field.name}\"), \"field '${field.name}' is required\")")
                }
            }
            for (field in createCatchFields) {
                val fn = field.name
                val cap = capitalizeFirst(fn)
                val kt = patchKtType(field)
                w.open("if ($bindNodeVar.has(\"$fn\") && !$bindNodeVar.get(\"$fn\").isNull) {")
                w.line("val v$cap: $kt? = issues.bind<$kt>(\"$fn\") { ${patchBindExpr(field, fn, kt, bindNodeVar)} }")
                w.line("if (v$cap != null) issues.addAt(validator.validateValue(${shortName}::class.java, \"$fn\", v$cap), \"$fn\")")
                appendViewValidatorsForField(w, field, createGroup.viewValidatorsByField[fn], "v$cap", isUpdate = false, isNullableValue = true)
                appendDecimalRangeCheck(w, field, "v$cap")
                w.close("}")
            }
            w.line("issues.addFailure(e)")
            w.line("return ResponseEntity.badRequest().body(issues.body() as Any)")
            w.close("}")
            if (createGroup.explicit) {
                val allowedSet = createGroup.allowedFields!!.joinToString(", ") { "\"${KotlinGenUtil.kotlinStringLiteral(it)}\"" }
                w.line("issues.addViolations(validator.validate(dto).filter { MetaValidationIssues.pathOf(it.propertyPath).firstOrNull()?.toString() in setOf($allowedSet) })")
            } else {
                w.line("issues.addViolations(validator.validate(dto))")
            }
        } else if (rejectUnknown) {
            // The raw body is read first so an undeclared key is refused whatever the host's ObjectMapper does.
            openCheckedHandler(w, "fun create(@RequestBody body: JsonNode$reqParam): ResponseEntity<Any>", createPerm)
            w.line("if (!body.isObject) return ResponseEntity.badRequest().body(MetaValidationIssues.Collector().add(\"invalid_type\", emptyList(), \"request body must be a JSON object\").body() as Any)")
            appendUnknownGuard(w, shortName)
            w.open("val dto: ${shortName} = try {")
            w.line("objectMapper.treeToValue(body, ${shortName}::class.java)")
            w.reopen("} catch (e: Exception) {")
            w.line("return ResponseEntity.badRequest().body(MetaDecimalWire.unreadableBody(e) as Any)")
            w.close("}")
            w.line("val issues = MetaValidationIssues.Collector().addViolations(validator.validate(dto))")
        } else {
            openCheckedHandler(w, "fun create(@RequestBody dto: ${shortName}$reqParam): ResponseEntity<Any>", createPerm)
            w.line("val issues = MetaValidationIssues.Collector().addViolations(validator.validate(dto))")
        }
        appendCreateViewValidation(w, entity, entity.metaFields, createGroup, isTph = false)
        for (field in entity.metaFields) {
            if (createAllowed != null && field.name !in createAllowed) continue
            appendDecimalRangeCheck(w, field, "dto.${field.name}")
        }
        // Every issue is listed (never just the first): collected above, answered once.
        w.line("if (!issues.isEmpty()) return ResponseEntity.badRequest().body(issues.body() as Any)")
        openTransactionBody(w, valueFree = creds.isNotEmpty())
        // #203/ADR-0045: capture one now() per temporal type so createdAt == updatedAt exactly.
        for ((expr, valName) in insertNowVal) w.line("val $valName = $expr")
        appendInsertReturningSaved(w, tableObjectName, readObj, pkFieldName) {
            // A `@generation: uuid` key is minted HERE, not left to the column's database default:
            // Exposed hands back `[Table.id]` only for a value it inserted or an autoIncrement
            // column, so a DB-defaulted uuid key read back as "id is not in record set" on every
            // driver that will not return it. Minting app-side is what the TS runtime does too.
            if (uuidGeneratedPk(entity, pkFieldName)) w.line("it[${tableObjectName}.${pkFieldName}] = java.util.UUID.randomUUID()")
            for (field in KotlinGenUtil.columnFields(entity)) {
                // Program D: a field.object value-object jsonb column IS written on create — the
                // DTO property is the typed VO (record / List<VO>) and the Exposed Column<VO> codec
                // encodes it to jsonb. A dict-of-VO MapField is written the same way (Map<String, VO>); a
                // scalar-valued MapField stays skipped, and so does a flattened object field (no
                // single `Table.<field>`).
                if ((field is MapField && !isVoMapColumn(field)) || (field is ObjectField && !isJsonbObjectColumn(field))) continue
                // The PK column: an ASSIGNED key (no @generation, or `assigned`) is the caller's, so it
                // is written from the body (the DTO property is non-null: create-required). An
                // increment/uuid key is the store's (or minted above) and is skipped.
                if (field.name == pkFieldName) {
                    if (KotlinGenUtil.isAssignedPrimaryKeyField(field)) {
                        w.line("it[${tableObjectName}.${field.name}] = dto.${field.name}")
                    }
                    continue
                }
                // #214: a DERIVED (origin.*) field on a write-through entity has no column on the
                // write table (computed by the view), so it is never written on create.
                if (writeThrough && KotlinGenUtil.isDerivedField(field)) continue
                // #203/ADR-0045: insert stamps onCreate+onUpdate @autoSet columns from the captured
                // now() (the caller's value is ignored — never bound from the dto).
                if (KotlinGenUtil.isAutoSetField(field)) {
                    w.line("it[${tableObjectName}.${field.name}] = ${insertNowVal[KotlinTypeMapper.nowExpr(field)]}")
                    continue
                }
                // #484: a @formExclude / credential column is never bound from the request body.
                if (KotlinGenUtil.isApiWriteDenied(field)) continue
                // A readOnly or derived column is server-owned (the 1.2.x security fix). A client value
                // is DROPPED (never 400'd) and the column keeps its default, the same rule as the
                // PATCH settable set.
                if (KotlinGenUtil.isReadOnlyMutability(field) || KotlinGenUtil.isDerivedField(field)) continue
                // ADR-0075: an explicit create group drops fields outside the group unless they carry a
                // plain model default (in which case dto.<field> holds that default).
                if (createAllowed != null && field.name !in createAllowed &&
                    com.metaobjects.database.DatabaseDefault.plainDefault(field) == null) continue
                // NOTE: a `field.string @dbColumnType=jsonb` open bag IS written here (create
                // binds it from the @Valid DTO's kotlinx JsonElement property, gated by the
                // jsonb-open-bag-roundtrip corpus). PATCH cannot (the raw-JsonNode path can't bind
                // a JsonElement without surfacing the un-imported type the #179 guard forbids), so
                // an open bag is a create-only column on the generated CRUD — see KNOWN_GAPS.
                w.line(KotlinGenUtil.insertColumnLine("it", tableObjectName, field))
            }
        }
        w.line("ResponseEntity.status(HttpStatus.CREATED).body(${wireRow(shortName, creds, "saved")} as Any)")
        closeCheckedHandler(w, valueFree = creds.isNotEmpty())
        w.blank()

        // PATCH + PUT — single handler (per API contract; same body shape both verbs).
        // Both verbs MUST be expressed on one @RequestMapping with method=[PATCH, PUT].
        // Stacking @PatchMapping + @PutMapping on the same method does NOT register both
        // in Spring MVC — only one composed @RequestMapping per method is honored, so the
        // other verb 405s. (Surfaced by the SP-F generated-controller HTTP lane.)
        // FR-035 present-key tristate: bind the RAW JsonNode so absent-vs-null is visible.
        // A non-object body, or an explicit null on a @required field, is a 400; an explicit
        // null on a nullable field CLEARS it; an omitted field is untouched; a present value
        // binds through the configured ObjectMapper (same codecs as create). An empty
        // effective patch is a no-op read-back (avoids Exposed's empty-SET error).
        // Settable columns are `patchSettableFields` (computed up top): scalar + value-object
        // fields minus the PK, EXCLUDING map/jsonb-open-bag (an open bag is a create-only CRUD
        // column — PATCH can't bind a kotlinx JsonElement; see KNOWN_GAPS). Program D: a present
        // field.object VO binds via Jackson treeToValue and is validated in FULL (spec §0).
        // When empty, no update{} block is emitted (an empty Exposed SET throws) — a no-op read-back.
        w.line("@RequestMapping(value = [\"/{id}\"], method = [RequestMethod.PATCH, RequestMethod.PUT])")
        openCheckedHandler(w, "fun update(@PathVariable id: $pkParamType, @RequestBody body: JsonNode$reqParam): ResponseEntity<Any>", updatePerm)
        appendPatchHead(w, patchSettableFields, shortName, updateGroup)
        val mustStampOnUpdate = onUpdateAutoSetFields.isNotEmpty()
        if (hasPatchFields) {
            // A present value that cannot bind to its column's Kotlin type (e.g. a JSON object
            // for a String column) throws from treeToValue — map that to 400, not a 500. Catch
            // the specific Jackson JsonMappingException so no unrelated exception is swallowed.
            // FR-036: bind each PRESENT value into a typed local, then validate present NON-NULL
            // values against the entity's field constraints (validator.validateValue) — a bind
            // failure OR a constraint violation → 400 BEFORE the transaction opens. present-null on a
            // @required field was already 400'd above; present-null on a nullable field clears it
            // (no bind, no validation).
            for (field in patchSettableFields) {
                // The DATA-CLASS element type: a field.enum's materialized enum class; a
                // field.object's referenced value-object record (Program D — bound via Jackson
                // treeToValue into the VO / List<VO>); else the scalar Kotlin type — so the bound
                // value matches the Exposed Column<E>. A VO type is emitted fully-qualified so the
                // controller needs no extra import (mirrors the Exposed column codec).
                val elem: String = if (field is ObjectField) {
                    voElementTypeFqn(field, loader)
                } else if (field is MapField) {
                    "kotlin.collections.Map<kotlin.String, ${voMapValueTypeFqn(field, loader)}>"
                } else {
                    (KotlinTypeMapper.enumTypeName(field, entity, providedEnums) ?: KotlinTypeMapper.kotlinTypeName(field)).toString()
                }
                val ktType = if (field.isArrayType) "kotlin.collections.List<$elem>" else elem
                val fn = field.name
                val cap = capitalizeFirst(fn)
                appendPatchFieldBinding(w, field, ktType, patchBindExpr(field, fn, ktType), "${shortName}::class.java")
                appendViewValidatorsForField(w, field, updateGroup.viewValidatorsByField[fn], "v$cap", isUpdate = true, isNullableValue = true)
                // Program D (spec §0): jakarta validateValue does NOT cascade @Valid into a nested
                // value-object's constraints, so a present VO is validated EXPLICITLY —
                // validator.validate(voElement) per element (single VO whole; array VO per element),
                // 400 on any violation. (A present-null / cleared value is already handled above.)
                if (field is MapField) {
                    // Each map VALUE is a value object validated on its own (the keys are arbitrary text).
                    w.line("if (v$cap != null) for ((k, el) in v$cap) issues.addViolations(validator.validate(el), \"$fn\", k)")
                }
                if (field is ObjectField) {
                    if (field.isArrayType) {
                        w.line("if (v$cap != null) v$cap.forEachIndexed { i, el -> issues.addViolations(validator.validate(el), \"$fn\", i) }")
                    } else {
                        w.line("if (v$cap != null) issues.addViolations(validator.validate(v$cap), \"$fn\")")
                    }
                }
            }
            // Every issue found above is answered at once, before anything is written.
            w.line("if (!issues.isEmpty()) return ResponseEntity.badRequest().body(issues.body() as Any)")
        }
        openTransactionBody(w, valueFree = creds.isNotEmpty())
        if (hasPatchFields) {
            val settableNamesList = patchSettableFields.joinToString(", ") { "\"${it.name}\"" }
            // #203/ADR-0045: with onUpdate @autoSet columns the update must run on EVERY patch
            // (to bump them) — no "any present" guard; otherwise the guard keeps the update out
            // when the caller sent no settable field (Exposed rejects an empty SET).
            if (!mustStampOnUpdate) w.open("if (listOf($settableNamesList).any { body.has(it) }) {")
            // Apply the already-bound + validated values. Columns are qualified (`Table.col`)
            // so a field named like the `body`/`id` params can't shadow them.
            w.open("${tableObjectName}.update({ ${tableObjectName}.${pkFieldName} eq id }) {")
            // #203/ADR-0045: bump every onUpdate @autoSet column first (server-owned); onCreate
            // columns are never touched on update (createdAt is immutable).
            for (field in onUpdateAutoSetFields) {
                w.line("it[${tableObjectName}.${field.name}] = ${KotlinTypeMapper.nowExpr(field)}")
            }
            for (field in patchSettableFields) {
                val fn = field.name
                val cap = capitalizeFirst(fn)
                val col = "$tableObjectName.$fn"
                if (KotlinGenUtil.isRequiredField(field)) {
                    w.line("if (has$cap) it[$col] = v$cap!!")
                } else {
                    w.line("if (has$cap) { if (null$cap) it[$col] = null else it[$col] = v$cap }")
                }
            }
            w.close("}")
            // Close the "any present" guard only when it was opened (see mustStampOnUpdate above).
            if (!mustStampOnUpdate) w.close("}")
        } else if (mustStampOnUpdate) {
            // No caller-settable columns, but onUpdate @autoSet must still bump on every patch.
            w.open("${tableObjectName}.update({ ${tableObjectName}.${pkFieldName} eq id }) {")
            for (field in onUpdateAutoSetFields) {
                w.line("it[${tableObjectName}.${field.name}] = ${KotlinTypeMapper.nowExpr(field)}")
            }
            w.close("}")
        }
        // #214: read the (possibly-updated) row back through the READ object so the response
        // carries the derived fields; the write above targeted the write table.
        w.line("val row = ${readObj}.selectAll().where { ${readObj}.${pkFieldName} eq id }.singleOrNull()")
        w.line("if (row == null) ResponseEntity.status(HttpStatus.NOT_FOUND).body(mapOf(\"error\" to \"not_found\") as Any)")
        w.line("else ResponseEntity.ok(${wireRow(shortName, creds, "row")} as Any)")
        closeCheckedHandler(w, valueFree = creds.isNotEmpty())
        w.blank()

        // DELETE — Exposed's `deleteWhere` is an extension fn on Table; the import
        // above pulls it in. 204 No Content on success, 404 envelope on miss.
        // The `eq` op must be resolved through SqlExpressionBuilder: deleteWhere's
        // lambda receiver does NOT bring the comparison ops into scope on its own
        // (unlike `selectAll().where { }`), so a bare `Table.id eq id` is an
        // "Unresolved reference: eq" compile error. (Surfaced by the SP-F
        // generated-controller HTTP lane; mirrors the hand-rolled reference server.)
        w.line("@DeleteMapping(\"/{id}\")")
        openTransactionHandler(w, "fun delete(@PathVariable id: $pkParamType$reqParam): ResponseEntity<Any>", deletePerm, valueFree = creds.isNotEmpty())
        if (api == ExposedApi.V1) {
            // issue #390: `eq` is a plain top-level import under 1.x — deleteWhere's lambda
            // takes the table as an ordinary (unused) parameter, not an implicit receiver, so
            // the `with(SqlExpressionBuilder)` wrapper 0.x needed is both unavailable and
            // unnecessary (bare top-level `eq` resolves regardless of lambda receiver).
            w.line("val deleted = ${tableObjectName}.deleteWhere { ${tableObjectName}.${pkFieldName} eq id }")
        } else {
            w.line("val deleted = ${tableObjectName}.deleteWhere { with(SqlExpressionBuilder) { ${tableObjectName}.${pkFieldName} eq id } }")
        }
        w.line("if (deleted == 0) ResponseEntity.status(HttpStatus.NOT_FOUND).body(mapOf(\"error\" to \"not_found\") as Any)")
        w.line("else ResponseEntity.noContent().build<Any>()")
        closeTransactionHandler(w, deletePerm, valueFree = creds.isNotEmpty())

        // FR-018 M:N traversal — GET /{id}/<relationName> exposes each
        // @cardinality:"many" + @through relationship as a sub-resource of the source,
        // returning the related target rows. The source URL segment is the entity name
        // pluralized (handled by @RequestMapping above; getShortName() drives the
        // segment, NOT the physical @table); the relation segment is the relationship
        // name. Related-row order is not contractual. The traversal delegates to the
        // <Source>Table.<relationName>Query(id) Exposed join helper emitted by
        // KotlinRelationsGenerator (hetero / directed self-join / symmetric union-on-read,
        // junction FK fields derived via the cross-port M2MFields SSOT).
        for (nav in m2mNavs) {
            emitM2mEndpoint(w, pkg, shortName, nav, pkParamType)
        }

        appendConstraintHandler(w, shortName.takeIf { creds.isNotEmpty() })
        if (guardRequired) appendGuardHelpers(w)
        w.close("}")
        val source = w.toString()

        val outFile = outRoot.resolve(pkg.replace('.', '/')).resolve("${shortName}Controller.kt")
        GeneratedFileWriter.write(outFile, source)
    }

    /**
     * FR-017 TPH: emit the discriminator-base controller — ONE self-contained `@RestController`
     * at `/api/<base-plural>` mounting the polymorphic collection (`GET /`, `GET /{id}`) plus, per
     * subtype `<seg>` (the `@discriminatorValue` lowercased), a full CRUD set scoped by the
     * discriminator: `GET /<seg>` (subtype list), `GET /<seg>/{id}` (404 cross-subtype),
     * `POST /<seg>` (discriminator injected from the URL — never the body),
     * `PATCH|PUT /<seg>/{id}` (partial patch; discriminator immutable; 404 cross-subtype),
     * `DELETE /<seg>/{id}` (404 cross-subtype).
     *
     * Every endpoint trades the base `<Base>` data class — for a TPH base that class is the UNION
     * of subtype columns (folded nullable by [KotlinEntityGenerator]), so a polymorphic row surfaces
     * its subtype values and a per-subtype POST/PATCH body binds its own columns. The controller
     * embeds Exposed against the union `<Base>Table` ([KotlinExposedTableGenerator]); the
     * discriminator is the generated enum, so `type` is scoped/injected as `<Enum>.<Value>`.
     */
    protected open fun emitTph(base: MetaObject, plan: KotlinTphPlan.Plan, outRoot: Path, loader: MetaDataLoader) {
        val api = exposedApi()
        val (pkg, shortName) = PackageMapping.splitFqn(base.name)
        val table = shortName + "Table"
        val routeBase = KotlinNaming.controllerPath(base)
        // The single TPH table is keyed by the BASE's primary identity — every polymorphic
        // + per-subtype by-id route binds the PK field's OWN Kotlin type (uuid → UUID, …),
        // matching the Exposed Column<T> it is compared against (a hard-coded Long does
        // not compile against a uuid PK). Same fallback policy as the vanilla emit.
        val pkFieldName = base.getIdentities(true)
            .filterIsInstance<MetaIdentity>()
            .firstOrNull { it.isPrimary }?.fields?.firstOrNull() ?: DEFAULT_PK_FIELD
        val pkParamType = primaryKeyParamType(base, pkFieldName)
        val discField = base.metaFields.first { it.name == plan.discriminatorField }
        val discEnum = KotlinTypeMapper.enumTypeName(discField, base, providedEnums)?.simpleName
            ?: error("TPH base ${base.name}: discriminator field '${plan.discriminatorField}' is not an enum")
        // The controller scopes/injects the discriminator as `<Enum>.<Value>` (an enum constant), so
        // every @discriminatorValue MUST be a valid Kotlin identifier — fail loud at generation with a
        // clear message rather than emit code that won't compile (the Java lane uses string literals
        // and has no such constraint).
        for (st in plan.subtypes) {
            require(st.value.matches(Regex("[A-Za-z_][A-Za-z0-9_]*"))) {
                "FR-017 TPH base ${base.name}: @discriminatorValue '${st.value}' on ${st.entity.name} is not a valid " +
                    "Kotlin enum-constant identifier; the generated $discEnum.${st.value} reference would not compile."
            }
        }

        // Union scalar fields (base own + subtype-only), in the data class / table order.
        val scalarFields = (KotlinGenUtil.columnFields(base).filterNot { it is ObjectField || it is MapField } +
            KotlinTphPlan.collectSubtypeFields(base, plan).filterNot { it is ObjectField || it is MapField })
        val hierarchyCredentials = KotlinTphPlan.hierarchyCredentialNames(base, loader)
        val sortFields = KotlinGenUtil.columnFields(base)
            .filterNot { isNonScalarSurface(it) || it.name in hierarchyCredentials }
            .map { it.name }
        val baseFieldNames = base.metaFields.map { it.name }.toSet()
        val allowlistName = "${shortName}FilterAllowlist"
        // Union filter-dispatch specs (base + subtype columns) for the FR-009 pipeline — EXCLUDING the
        // discriminator (route-addressable; enum column) and the `field.string @dbColumnType=jsonb` open bag (a JSONB value is
        // not a scalar filter target; its element type is an un-imported kotlinx JsonElement). Mirrors
        // the allowlist's exclusions, so the dispatch never references a cast the generic pipeline
        // can't coerce. (scalarFields itself is left intact — rowTo<Base> reuses it to map every column.)
        // The discriminator stays IN: the base allowlist admits it (FR-017), so it needs a
        // coercion + WHERE arm like any filterable enum column.
        val filterSpecs = scalarFields
            .filter { !KotlinTypeMapper.isJsonbOpenBag(it) }
            .map { ScalarFieldSpec(it.name, it.subType, columnElementType(it), intBackedEnumType(it, base)) }
        // #203/ADR-0045: @autoSet columns on the union table are stamped by the controller, never bound
        // from the per-subtype create body. Same computation as the vanilla emit() (lines ~195-207); the
        // columns live on the BASE (shared by every subtype row in the single table) — a TPH subtype
        // never declares its own @autoSet column.
        val insertAutoSetFields = KotlinGenUtil.columnFields(base).filter {
            KotlinGenUtil.isAutoSetField(it) && it.name != pkFieldName
        }
        val onUpdateAutoSetFields = insertAutoSetFields.filter {
            KotlinGenUtil.autoSetPolicy(it) == KotlinGenUtil.AUTO_SET_ON_UPDATE
        }
        val autoSetNames = insertAutoSetFields.map { it.name }.toSet()
        // One captured now()-val per distinct temporal type, so all same-type @autoSet columns in a
        // single per-subtype insert receive the identical value (createdAt == updatedAt exactly).
        val insertNowVal = LinkedHashMap<String, String>() // nowExpr -> local val name
        insertAutoSetFields.forEach { f ->
            insertNowVal.getOrPut(KotlinTypeMapper.nowExpr(f)) { "autoSetNow${insertNowVal.size}" }
        }

        // #484: a mark on ANY declaration of a union column (base or any subtype) counts.
        val markFields = scalarFields + KotlinTphPlan.everySubtypeField(plan)
        val writeDenied = KotlinTphPlan.hierarchyWriteDeniedNames(base, loader)
        // Non-discriminator, non-PK, non-@autoSet columns the create handler writes from the body.
        val writableFields = scalarFields.map { it.name }
            .filter { it != plan.discriminatorField && it != pkFieldName && it !in autoSetNames }
            // #484: @formExclude / credential columns are never bound from the request body.
            .filter { it !in writeDenied }

        // FR-035/FR-036 Program B: the per-subtype settable columns = the subtype's EFFECTIVE scalar
        // fields (base + own, resolved via extends) minus the PK and the discriminator, EXCLUDING
        // object/map/jsonb-open-bag (an open bag is a create-only column, see KNOWN_GAPS). Delegated to
        // [KotlinTphPlan.subtypeSettableFields] — the SSOT the entity generator's <Sub>Validation shape
        // is built from, so the create/PATCH validated set never drifts from the annotated class. This
        // is per-subtype so a Permit patch never touches a Bridge-only column.
        val subtypeCreateGroups = plan.subtypes.associate { st ->
            val g = KotlinGenUtil.resolveWriteGroup(st.entity, com.metaobjects.screens.MetaGroup.NAME_CREATE)
            KotlinGenUtil.checkCreateGroupRequiredFields(st.entity, g, plan.discriminatorField)
            st.value to g
        }
        val subtypeUpdateGroups = plan.subtypes.associate { st ->
            st.value to KotlinGenUtil.resolveWriteGroup(st.entity, com.metaobjects.screens.MetaGroup.NAME_UPDATE)
        }
        fun subtypePatchFields(st: KotlinTphPlan.Subtype): List<MetaField<*>> {
            val baseFields = KotlinTphPlan.subtypeSettableFields(st.entity)
            val allowed = subtypeUpdateGroups.getValue(st.value).allowedFields
            return if (allowed != null) baseFields.filter { it.name in allowed } else baseFields
        }
        val anyExplicitCreateGroup = subtypeCreateGroups.values.any { it.explicit }

        // FW-8 x FR-017: M:N traversal inside a TPH hierarchy. A relationship declared on the
        // BASE is legitimate for every row of the shared table — mounted once, unscoped, exactly
        // like a vanilla entity's (see emitM2mEndpoint). Every relationship a SUBTYPE resolves —
        // its own, or inherited from the base — is ALSO mounted under that subtype's segment,
        // scoped by a Stage-0 discriminator check (see emitTphSubtypeM2mEndpoint): a subtype
        // resource carries the same sub-resources as any other, and the junction FK addresses
        // the shared base table, so without that check a sibling's id would traverse it too.
        val baseM2mNavs = KotlinM2mSupport.resolve(base, loader, providedEnums)
        fun subtypeM2mNavs(st: KotlinTphPlan.Subtype) = KotlinM2mSupport.resolve(st.entity, loader, providedEnums)
        // FW-8 follow-up: the TPH-group-wide query-helper NAME for every distinct nav shape
        // (base's own + every subtype's own) — the SAME decision KotlinRelationsGenerator makes
        // for AuthRelations.kt (KotlinM2mSupport.tphQueryFnNames), keyed by structural M2mNav
        // equality so a nav resolved here and the identical nav resolved there agree on the
        // helper to call. A subtype that SHADOWS a relation name with a genuinely different nav
        // (own children shadow super on (type, name), ADR-0039) gets its OWN disambiguated entry.
        val m2mHelperNames = KotlinM2mSupport.tphQueryFnNames(base, plan, loader, providedEnums)
        // When NO subtype has a settable column (a PK + discriminator + only object/jsonb columns) the
        // controller emits no ObjectMapper/Validator ctor param or TypeReference import (they would be
        // unused → allWarningsAsErrors). A real TPH base always contributes ≥1 base scalar, so this is
        // true in practice; the guard keeps the pathological hierarchy byte-clean.
        val anyPatchFields = plan.subtypes.any { subtypePatchFields(it).isNotEmpty() }
        // #484: credential columns (base or subtype-only) are removed from every response; the controller
        // then needs the ObjectMapper even when no subtype has a settable column.
        val creds = credentialNames(markFields)
        val strips = creds.isNotEmpty() ||
            (listOf(baseM2mNavs) + plan.subtypes.map { subtypeM2mNavs(it) }).any { navs -> navs.any { it.targetCredentialFields.isNotEmpty() } }
        val needsMapper = anyPatchFields || anyExplicitCreateGroup || rejectUnknown || strips

        val w = KotlinWriter().packageName(pkg)
        w.use(ExposedImports.core(api, "Op"))
        w.use(ExposedImports.core(api, "ResultRow"))
        w.use(ExposedImports.core(api, "SortOrder"))
        // issue #390 (review fix): see emit()'s identical comment above — same scoping,
        // against this TPH base's filterSpecs (the union of its own + every subtype's
        // scalar columns) rather than a single entity's scalarFields.
        if (api == ExposedApi.V1) {
            for (op in v1FilterOperatorImports(filterSpecs)) w.use(ExposedImports.core(api, op))
        } else {
            w.use("org.jetbrains.exposed.sql.SqlExpressionBuilder")
        }
        w.use(ExposedImports.core(api, "and"))
        w.use(ExposedImports.jdbc(api, "deleteWhere"))
        w.use(ExposedImports.jdbc(api, "insert"))
        if (plan.subtypes.isNotEmpty()) useInsertReturning(w)
        w.use(ExposedImports.jdbc(api, "selectAll"))
        w.use(ExposedImports.jdbc(api, "update"))
        w.use(ExposedImports.transactions(api, "transaction"))
        // FR-035 present-key PATCH: the per-subtype update handler binds the RAW JsonNode (not the
        // union data class, which cannot see absent-vs-null) so the tristate (omitted / present-null
        // / present-value) is visible.
        w.use("com.fasterxml.jackson.databind.JsonNode")
        // FR-036: each present PATCH value binds via the Spring-configured ObjectMapper and is
        // validated through a jakarta Validator — imported only when at least one subtype has a
        // settable column (an unused import/ctor param would fail the module's allWarningsAsErrors
        // compile).
        if (anyPatchFields) {
            w.use("com.fasterxml.jackson.core.type.TypeReference")
            w.use("com.fasterxml.jackson.databind.ObjectMapper")
            w.use("jakarta.validation.Validator")
        } else if (needsMapper) {
            w.use("com.fasterxml.jackson.databind.ObjectMapper")
        }
        w.use("org.springframework.http.HttpStatus")
        w.use("org.springframework.http.ResponseEntity")
        w.use("org.springframework.web.bind.annotation.DeleteMapping")
        w.use("org.springframework.web.bind.annotation.ExceptionHandler")
        w.use("org.springframework.web.bind.annotation.GetMapping")
        w.use("org.springframework.web.bind.annotation.PathVariable")
        w.use("org.springframework.web.bind.annotation.PostMapping")
        w.use("org.springframework.web.bind.annotation.RequestBody")
        w.use("org.springframework.web.bind.annotation.RequestMapping")
        w.use("org.springframework.web.bind.annotation.RequestMethod")
        w.use("org.springframework.web.bind.annotation.RequestParam")
        w.use("org.springframework.web.bind.annotation.RestController")
        // FR-009 filter pipeline support (mirrors the vanilla controller's import set).
        w.use("jakarta.servlet.http.HttpServletRequest")
        w.use("java.io.ByteArrayOutputStream")
        w.use("java.nio.charset.StandardCharsets")
        w.use("java.sql.Timestamp")
        // ADR-0036 Wave 2: import java.time.Instant only when a default field.timestamp
        // column (→ Instant) is in the filter surface — keeps Instant-free entities
        // byte-identical.
        if (filterSpecs.any { it.elementType == "Instant" }) {
            w.use("java.time.Instant")
        }
        // A uuid PK / uuid union column surfaces java.util.UUID in the by-id route
        // signatures and the filter-dispatch casts — same conditional import as the
        // vanilla controller, so uuid-free hierarchies stay byte-identical.
        if (pkParamType == "UUID" || filterSpecs.any { it.elementType == "UUID" }) {
            w.use("java.util.UUID")
        }
        // See emit()'s identical BigDecimal/URI/InetAddress comments above: a filterable decimal
        // column casts `p.value as BigDecimal`, so the import is needed here too.
        if (filterSpecs.any { it.elementType == "BigDecimal" }) {
            w.use("java.math.BigDecimal")
        }
        if (filterSpecs.any { it.elementType == "URI" }) {
            w.use("java.net.URI")
        }
        if (filterSpecs.any { it.elementType == "InetAddress" }) {
            w.use("java.net.InetAddress")
        }
        if (filterSpecs.any { it.elementType == "Duration" }) {
            w.use("java.time.Duration")
        }
        // FR-009 (#179): a filterable enum in the union — the discriminator included — is
        // compared as its stored string via `col.castTo<String>(TextColumnType())`; same
        // conditional imports as the vanilla controller.
        if (filterSpecs.any { needsStringCastDispatch(it.subType, it.elementType, it.intBackedEnumType) }) {
            w.use(ExposedImports.core(api, "TextColumnType"))
            w.use(ExposedImports.core(api, "castTo"))
        }
        w.use("java.time.LocalDate")
        w.use("java.time.LocalDateTime")
        w.use("java.time.LocalTime")
        w.use("java.time.format.DateTimeFormatter")
        val tphNavs = baseM2mNavs + plan.subtypes.flatMap { subtypeM2mNavs(it) }
        for (line in KotlinM2mSupport.importLines(tphNavs, pkg, junction = false, dataClass = true)) {
            w.use("$line")
        }
        w.blank()

        // sort allowlist (base scalar columns — the polymorphic sort surface)
        w.line("/** GENERATED — sort allowlist for $shortName (cross-port API contract). */")
        w.open("private val ${shortName}SortAllowlist = setOf(")
        for (f in sortFields) w.line("\"$f\",")
        w.close(")").blank()
        // The polymorphic sort surface is the BASE's own columns, so the declared
        // orders are read off the base too — same owner the allowlist came from.
        appendSortDefaultOrders(w, shortName, base, sortFields)
        // A key declared by the base or by ANY subtype is known on every route: a sibling subtype's column is
        // dropped on another subtype's route, never refused.
        appendKnownFields(w, shortName, base.metaFields.map { it.name } + plan.subtypes.flatMap { st -> st.entity.metaFields.map { it.name } })
        w.open("private fun parse${shortName}Sort(raw: String): Pair<String, SortOrder>? {")
        w.line("val parts = raw.split(\":\", limit = 2)")
        w.line("val field = parts.getOrNull(0) ?: return null")
        w.line("if (field !in ${shortName}SortAllowlist) return null")
        // The `when` subject continues on the next line; the arms sit at that line's depth.
        w.open("val dir = when (parts.getOrNull(1)?.lowercase()")
        w.line("?: ${shortName}SortDefaultOrder[field] ?: \"asc\") {")
        w.line("\"asc\" -> SortOrder.ASC_NULLS_LAST")
        w.line("\"desc\" -> SortOrder.DESC_NULLS_FIRST")
        w.line("else -> return null")
        w.close("}")
        w.line("return field to dir")
        w.close("}").blank()

        // FR-009 filter pipeline over the UNION columns (parse + per-field Exposed Op dispatch),
        // shared by the polymorphic + per-subtype list handlers — matches the Python/TS TPH lanes.
        emitFilterPipeline(w, shortName, table, allowlistName, filterSpecs)

        // rowTo<Base>: union ResultRow → data class
        w.line("/** GENERATED — map an Exposed ResultRow to the union $shortName data class. */")
        w.open("private fun rowTo${shortName}(row: ResultRow): $shortName = $shortName(")
        for (field in scalarFields) w.line("${field.name} = row[$table.${field.name}],")
        w.close(")").blank()
        appendRedactor(w, shortName, creds, strips)

        val policyStem = policyStemOf(base)
        val baseListPerm = if (guardRequired) CrudPermissions.permission(base, CrudPermissions.VERB_LIST) else null
        val baseGetPerm = if (guardRequired) CrudPermissions.permission(base, CrudPermissions.VERB_GET) else null
        val reqParam = if (guardRequired) ", request: HttpServletRequest" else ""

        w.line("/**")
        w.commentLine(" * GENERATED — TPH discriminator-base controller for $shortName (polymorphic + per-subtype CRUD).")
        w.commentLine(" *")
        appendAuthDoc(w, routeBase, false, policyStem)
        w.commentLine(" */")
        w.line("@RestController")
        w.line("@RequestMapping(\"$routeBase\")")
        // FR-036: the per-subtype PATCH tristate binds present values through the Spring-configured
        // ObjectMapper and validates them via the jakarta Validator — both injected only when a
        // subtype has a settable column (else a no-arg controller, keeping unused params out).
        val ctorParams = buildList {
            if (anyPatchFields) {
                add("private val objectMapper: ObjectMapper")
                add("private val validator: Validator")
            } else if (needsMapper) {
                add("private val objectMapper: ObjectMapper")
            }
            if (guardRequired) {
                add("private val policy: ${policyStem}Policy<A>")
                add("private val actors: Actors<A>")
            }
        }
        val typeParam = if (guardRequired) "<A>" else ""
        if (ctorParams.isNotEmpty()) {
            w.open("class ${shortName}Controller$typeParam(${ctorParams.joinToString(", ")}) {").blank()
        } else {
            w.open("class ${shortName}Controller {").blank()
        }

        // polymorphic list
        w.line("@GetMapping")
        w.open("fun list(")
        w.line("@RequestParam(required = false) limit: Int?,")
        w.line("@RequestParam(required = false) offset: Int?,")
        w.line("@RequestParam(required = false) sort: String?,")
        w.line("@RequestParam(required = false, name = \"withCount\") withCount: Int?,")
        w.line("request: HttpServletRequest,")
        reopenCheckedHandler(w, "ResponseEntity<Any>", baseListPerm)
        appendLimitGuard(w)
        w.line("val filterResult = parse${shortName}Filter(request.queryString)")
        w.line("if (filterResult.error != null) return ResponseEntity.badRequest().body(mapOf(\"error\" to filterResult.error, \"field\" to filterResult.field) as Any)")
        appendSortCheck(w, shortName, "ResponseEntity.badRequest().body(mapOf(\"error\" to \"invalid_sort\", \"field\" to sort.substringBefore(':')) as Any)")
        openTransactionBody(w)
        w.line("val whereOp = ${shortName}WhereOp(filterResult.predicates)")
        w.line("var q = if (whereOp != null) $table.selectAll().where { whereOp } else $table.selectAll()")
        appendOrderBy(w, table, shortName, sortFields)
        w.line("val total: Long = if (withCount == 1) q.count() else -1L")
        // issue #390: Exposed 1.x's Query.limit(count) dropped the 0.x 2-arg
        // limit(count, offset) overload — offset is now its OWN chained call.
        if (api == ExposedApi.V1) {
            w.line("val rows = q.limit(limit ?: ${defaultLimit()}).offset((offset ?: 0).toLong()).map { ${wireRow(shortName, creds, "it")} }")
        } else {
            w.line("val rows = q.limit(limit ?: ${defaultLimit()}, (offset ?: 0).toLong()).map { ${wireRow(shortName, creds, "it")} }")
        }
        w.line("if (withCount == 1) ResponseEntity.ok(mapOf(\"rows\" to rows, \"total\" to total) as Any)")
        w.line("else ResponseEntity.ok(rows as Any)")
        closeCheckedHandler(w)
        w.blank()

        // polymorphic get
        w.line("@GetMapping(\"/{id}\")")
        openTransactionHandler(w, "fun get(@PathVariable id: $pkParamType$reqParam): ResponseEntity<Any>", baseGetPerm)
        w.line("val row = $table.selectAll().where { $table.$pkFieldName eq id }.singleOrNull()")
        w.indented { w.line("?: return@transaction ResponseEntity.status(HttpStatus.NOT_FOUND).body(mapOf(\"error\" to \"not_found\") as Any)") }
        w.line("ResponseEntity.ok(${wireRow(shortName, creds, "row")} as Any)")
        closeTransactionHandler(w, baseGetPerm)
        w.blank()

        // Base-declared M:N — unscoped, same shape emitM2mEndpoint gives a vanilla entity.
        for (nav in baseM2mNavs) {
            emitM2mEndpoint(w, pkg, shortName, nav, pkParamType, m2mHelperNames.getValue(nav))
        }

        for (st in plan.subtypes) {
            val seg = st.routeSegment
            val disc = "$discEnum.${st.value}"   // e.g. AuthType.Bridge
            val sfx = capitalizeFirst(st.value)   // method-name suffix, e.g. Bridge
            val stListPerm = if (guardRequired) CrudPermissions.permission(st.entity, CrudPermissions.VERB_LIST) else null
            val stGetPerm = if (guardRequired) CrudPermissions.permission(st.entity, CrudPermissions.VERB_GET) else null
            val stCreatePerm = if (guardRequired) CrudPermissions.permission(st.entity, CrudPermissions.VERB_CREATE) else null
            val stUpdatePerm = if (guardRequired) CrudPermissions.permission(st.entity, CrudPermissions.VERB_UPDATE) else null
            val stDeletePerm = if (guardRequired) CrudPermissions.permission(st.entity, CrudPermissions.VERB_DELETE) else null
            // FR-036: the annotated <Sub>Validation shape (emitted by KotlinEntityGenerator) that
            // the per-subtype POST + PATCH validate present values against — the bound union base
            // data class is annotation-free. Referenced FQN-qualified when the subtype lives in a
            // different package (this hand-rolled builder owns no import machinery, like emitM2m*),
            // else bare.
            val (stPkg, stShort) = PackageMapping.splitFqn(st.entity.name)
            val validationRef = KotlinNaming.tphSubtypeValidationName(stShort).let { cls ->
                if (stPkg == pkg || stPkg.isEmpty()) cls else "$stPkg.$cls"
            }
            // The subtype's settable columns (SSOT shared with the <Sub>Validation shape) — the
            // create body + present PATCH values are both validated against exactly this set.
            val stCreateGroup = subtypeCreateGroups.getValue(st.value)
            val stUpdateGroup = subtypeUpdateGroups.getValue(st.value)
            val stCreate = KotlinTphPlan.subtypeSettableFields(st.entity).let { fields ->
                val allowed = stCreateGroup.allowedFields
                if (allowed != null) fields.filter { it.name in allowed } else fields
            }
            val stPatch = subtypePatchFields(st)

            w.line("// --- subtype ${st.value} (segment /$seg) ---")

            // per-subtype list (discriminator scope AND'd with the FR-009 filter)
            w.line("@GetMapping(\"/$seg\")")
            w.open("fun list$sfx(")
            w.line("@RequestParam(required = false) limit: Int?,")
            w.line("@RequestParam(required = false) offset: Int?,")
            w.line("@RequestParam(required = false) sort: String?,")
            w.line("request: HttpServletRequest,")
            reopenCheckedHandler(w, "ResponseEntity<Any>", stListPerm)
            appendLimitGuard(w)
            w.line("val filterResult = parse${shortName}Filter(request.queryString)")
            w.line("if (filterResult.error != null) return ResponseEntity.badRequest().body(mapOf(\"error\" to filterResult.error, \"field\" to filterResult.field) as Any)")
            appendSortCheck(w, shortName, "ResponseEntity.badRequest().body(mapOf(\"error\" to \"invalid_sort\", \"field\" to sort.substringBefore(':')) as Any)")
            openTransactionBody(w)
            w.line("val whereOp = ${shortName}WhereOp(filterResult.predicates)")
            w.open("var q = $table.selectAll().where {")
            w.line("val d = $table.${plan.discriminatorField} eq $disc")
            w.line("if (whereOp != null) d and whereOp else d")
            w.close("}")
            appendOrderBy(w, table, shortName, sortFields)
            // issue #390: Exposed 1.x's Query.limit(count) dropped the 0.x 2-arg
        // limit(count, offset) overload — offset is now its OWN chained call.
        if (api == ExposedApi.V1) {
            w.line("val rows = q.limit(limit ?: ${defaultLimit()}).offset((offset ?: 0).toLong()).map { ${wireRow(shortName, creds, "it")} }")
        } else {
            w.line("val rows = q.limit(limit ?: ${defaultLimit()}, (offset ?: 0).toLong()).map { ${wireRow(shortName, creds, "it")} }")
        }
            w.line("ResponseEntity.ok(rows as Any)")
            closeCheckedHandler(w)
            w.blank()

            // per-subtype get
            w.line("@GetMapping(\"/$seg/{id}\")")
            openTransactionHandler(w, "fun get$sfx(@PathVariable id: $pkParamType$reqParam): ResponseEntity<Any>", stGetPerm)
            w.line("val row = $table.selectAll().where { ($table.$pkFieldName eq id) and ($table.${plan.discriminatorField} eq $disc) }.singleOrNull()")
            w.indented { w.line("?: return@transaction ResponseEntity.status(HttpStatus.NOT_FOUND).body(mapOf(\"error\" to \"not_found\") as Any)") }
            w.line("ResponseEntity.ok(${wireRow(shortName, creds, "row")} as Any)")
            closeTransactionHandler(w, stGetPerm)
            w.blank()

            // per-subtype create (discriminator injected from URL). FR-036: validate each body
            // value against the subtype's ANNOTATED <Sub>Validation constraints BEFORE persisting,
            // 400ing with the cross-port {"error":"validation"} envelope on any violation (an
            // over-@maxLength or missing-@required column is a 400, not a silent 201). The bound
            // body stays the union base data class (the shape the insert consumes), but the union is
            // annotation-free — so validation runs PER FIELD against <Sub>Validation, the SAME
            // annotated shape + field set the per-subtype PATCH validates. validateValue applies
            // @NotNull to a null value, so an absent @required column 400s too — mirroring the
            // vanilla create's whole-bean validate, scoped to this subtype.
            // The subtype's cross-field rules live on its own data class as class-level @AssertTrue
            // properties, which the per-property validateValue below never reaches. They are
            // evaluated here against the bound union body, the discriminator read as this route's
            // pinned value.
            val crossFieldRules = KotlinCrossFieldRules.rules(st.entity) {
                if (it.name == plan.discriminatorField) disc else "dto.${it.name}"
            }
            if (crossFieldRules.isNotEmpty()) w.line("@Suppress(\"UNCHECKED_CAST\")")
            w.line("@PostMapping(\"/$seg\")")
            if (rejectUnknown || stCreateGroup.explicit) {
                // The raw body is read first so an undeclared key is refused whatever the host's ObjectMapper does.
                openCheckedHandler(w, "fun create$sfx(@RequestBody body: JsonNode$reqParam): ResponseEntity<Any>", stCreatePerm)
                w.line("if (!body.isObject) return ResponseEntity.badRequest().body(MetaValidationIssues.Collector().add(\"invalid_type\", emptyList(), \"request body must be a JSON object\").body() as Any)")
                appendUnknownGuard(w, shortName)
                val bindNodeVar = if (stCreateGroup.explicit) {
                    val retained = stCreateGroup.allowedFields!!.joinToString(", ") { "\"${KotlinGenUtil.kotlinStringLiteral(it)}\"" }
                    w.line("val createBody = (body.deepCopy() as com.fasterxml.jackson.databind.node.ObjectNode).apply { retain(listOf($retained)) }")
                    "createBody"
                } else {
                    "body"
                }
                w.open("val dto: $shortName = try {")
                w.line("objectMapper.treeToValue($bindNodeVar, ${shortName}::class.java)")
                w.reopen("} catch (e: Exception) {")
                w.line("return ResponseEntity.badRequest().body(MetaDecimalWire.unreadableBody(e) as Any)")
                w.close("}")
            } else {
                openCheckedHandler(w, "fun create$sfx(@RequestBody dto: $shortName$reqParam): ResponseEntity<Any>", stCreatePerm)
            }
            w.line("val issues = MetaValidationIssues.Collector()")
            for (field in stCreate) {
                w.line("issues.addAt(validator.validateValue($validationRef::class.java, \"${field.name}\", dto.${field.name}), \"${field.name}\")")
                appendDecimalRangeCheck(w, field, "dto.${field.name}")
            }
            appendCreateViewValidation(w, st.entity, st.entity.metaFields, stCreateGroup, isTph = true)
            for ((_, rule) in crossFieldRules) {
                w.line("if (!($rule)) issues.add(\"custom\", emptyList(), \"a cross-field rule failed\")")
            }
            // An ASSIGNED key is the caller's, and the union DTO's key property is nullable (the
            // vanilla create's is not), so a body that omits it is a 400 here, the same
            // `invalid_type` a missing @required column gets, never a 500 from the insert below.
            val assignedPk = base.metaFields.any { it.name == pkFieldName && KotlinGenUtil.isAssignedPrimaryKeyField(it) }
            if (assignedPk) {
                w.line("if (dto.$pkFieldName == null) issues.add(\"invalid_type\", listOf(\"$pkFieldName\"), \"must not be null\")")
            }
            w.line("if (!issues.isEmpty()) return ResponseEntity.badRequest().body(issues.body() as Any)")
            openTransactionBody(w, valueFree = creds.isNotEmpty())
            // #203/ADR-0045: capture one now() per temporal type so createdAt == updatedAt exactly.
            for ((expr, valName) in insertNowVal) w.line("val $valName = $expr")
            appendInsertReturningSaved(w, table, table, pkFieldName) {
                w.line("it[$table.${plan.discriminatorField}] = $disc")
                // `@generation: uuid` key minted app-side — see the vanilla create.
                if (uuidGeneratedPk(base, pkFieldName)) w.line("it[$table.$pkFieldName] = java.util.UUID.randomUUID()")
                // An ASSIGNED key is the caller's: write it from the body (the union DTO field is nullable).
                if (assignedPk) w.line("it[$table.$pkFieldName] = dto.$pkFieldName!!")
                // Only what THIS route's subtype may set on create: its effective (base + own)
                // columns, never a readOnly or derived one and never a sibling subtype's column.
                val stCreateAllowed = stCreateGroup.allowedFields
                val createNames = st.entity.metaFields
                    .filter { !KotlinGenUtil.isReadOnlyMutability(it) && !KotlinGenUtil.isDerivedField(it) }
                    .filter { stCreateAllowed == null || it.name in stCreateAllowed || com.metaobjects.database.DatabaseDefault.plainDefault(it) != null }
                    .map { it.name }.toSet()
                for (f in writableFields.filter { it in createNames }) {
                    // A column is non-null in the union table iff it is a BASE @required field
                    // (subtype-only columns are folded NULLABLE). For a non-null column the union
                    // DTO field is still nullable, so force non-null on create (create bodies for
                    // that subtype always supply it); nullable columns bind the nullable value as-is.
                    val colNonNull = baseFieldNames.contains(f) && KotlinGenUtil.isRequiredField(scalarFields.first { it.name == f })
                    // The database fills an absent one: naming the column would store NULL instead.
                    if (st.entity.metaFields.any { it.name == f && KotlinGenUtil.isDatabaseFilled(it) }) {
                        w.line("dto.$f?.let { value -> it[$table.$f] = value }")
                    } else if (colNonNull) w.line("it[$table.$f] = dto.$f!!")
                    else w.line("it[$table.$f] = dto.$f")
                }
                // #203/ADR-0045: insert stamps onCreate+onUpdate @autoSet columns from the captured
                // now() (the caller's dto value is ignored — never bound).
                for (f in insertAutoSetFields) {
                    w.line("it[$table.${f.name}] = ${insertNowVal[KotlinTypeMapper.nowExpr(f)]}")
                }
            }
            w.line("ResponseEntity.status(HttpStatus.CREATED).body(${wireRow(shortName, creds, "saved")} as Any)")
            closeCheckedHandler(w, valueFree = creds.isNotEmpty())
            w.blank()

            // per-subtype update — FR-035/FR-036 present-key PATCH tristate (mirrors the vanilla
            // update handler), scoped to THIS subtype's own effective columns; discriminator immutable;
            // 404 cross-subtype via the discriminator-scoped read-back. Bind the RAW JsonNode so
            // absent-vs-null is visible: a non-object body, or an explicit null on a @required column
            // (base or subtype), is a 400; an explicit null on a nullable column CLEARS it; an omitted
            // column is untouched; a present value binds through the ObjectMapper (same codecs as
            // create) and its present non-null value is validated via the jakarta Validator against the
            // subtype's ANNOTATED <Sub>Validation shape (the folded union base data class is
            // annotation-free — so an over-@maxLength present value is a 400, matching the vanilla
            // path + the per-subtype create). Binding + validation run before the transaction
            // opens. An empty effective patch skips the update{} (Exposed rejects an empty SET) — a
            // no-op read-back.
            w.line("@RequestMapping(value = [\"/$seg/{id}\"], method = [RequestMethod.PATCH, RequestMethod.PUT])")
            openCheckedHandler(w, "fun update$sfx(@PathVariable id: $pkParamType, @RequestBody body: JsonNode$reqParam): ResponseEntity<Any>", stUpdatePerm)
            appendPatchHead(w, stPatch, shortName, stUpdateGroup)
            // #203/ADR-0045: mirrors the vanilla update handler's mustStampOnUpdate control flow —
            // an onUpdate @autoSet column must bump on EVERY patch, so the "any present" guard is
            // dropped when one exists (else the guard would keep a no-settable-field patch from
            // bumping it); with no caller-settable columns at all, a standalone update{} still bumps.
            val mustStampOnUpdate = onUpdateAutoSetFields.isNotEmpty()
            if (stPatch.isNotEmpty()) {
                for (field in stPatch) {
                    // The union column's element type — a field.enum's materialized enum class resolved
                    // with the BASE as owner (exactly as the union data class + table type the folded
                    // column), NOT the wire String — so the bound value matches Exposed's Column<E?>.
                    val elem = KotlinTypeMapper.enumTypeName(field, base, providedEnums) ?: KotlinTypeMapper.kotlinTypeName(field)
                    val ktType = if (field.isArrayType) "kotlin.collections.List<$elem>" else "$elem"
                    val fn = field.name
                    val cap = capitalizeFirst(fn)
                    appendPatchFieldBinding(w, field, ktType, patchBindExpr(field, fn, ktType), "$validationRef::class.java")
                    appendViewValidatorsForField(w, field, stUpdateGroup.viewValidatorsByField[fn], "v$cap", isUpdate = true, isNullableValue = true)
                }
                w.line("if (!issues.isEmpty()) return ResponseEntity.badRequest().body(issues.body() as Any)")
            }
            openTransactionBody(w, valueFree = creds.isNotEmpty())
            if (stPatch.isNotEmpty()) {
                val settableNamesList = stPatch.joinToString(", ") { "\"${it.name}\"" }
                if (!mustStampOnUpdate) w.open("if (listOf($settableNamesList).any { body.has(it) }) {")
                // Apply the already-bound + validated values, scoped to (pk eq id) and (disc eq value).
                // Columns are qualified ($table.col) so a field named like the body/id params can't shadow.
                w.open("$table.update({ ($table.$pkFieldName eq id) and ($table.${plan.discriminatorField} eq $disc) }) {")
                // #203/ADR-0045: bump every onUpdate @autoSet column first (server-owned); onCreate
                // columns are never touched on update (createdAt is immutable).
                for (field in onUpdateAutoSetFields) {
                    w.line("it[$table.${field.name}] = ${KotlinTypeMapper.nowExpr(field)}")
                }
                for (field in stPatch) {
                    val fn = field.name
                    val cap = capitalizeFirst(fn)
                    val col = "$table.$fn"
                    if (KotlinGenUtil.isRequiredField(field)) {
                        w.line("if (has$cap) it[$col] = v$cap!!")
                    } else {
                        w.line("if (has$cap) { if (null$cap) it[$col] = null else it[$col] = v$cap }")
                    }
                }
                w.close("}")
                // Close the "any present" guard only when it was opened (see mustStampOnUpdate above).
                if (!mustStampOnUpdate) w.close("}")
            } else if (mustStampOnUpdate) {
                // No caller-settable columns for this subtype, but onUpdate @autoSet must still bump.
                w.open("$table.update({ ($table.$pkFieldName eq id) and ($table.${plan.discriminatorField} eq $disc) }) {")
                for (field in onUpdateAutoSetFields) {
                    w.line("it[$table.${field.name}] = ${KotlinTypeMapper.nowExpr(field)}")
                }
                w.close("}")
            }
            w.line("val row = $table.selectAll().where { ($table.$pkFieldName eq id) and ($table.${plan.discriminatorField} eq $disc) }.singleOrNull()")
            w.line("if (row == null) ResponseEntity.status(HttpStatus.NOT_FOUND).body(mapOf(\"error\" to \"not_found\") as Any)")
            w.line("else ResponseEntity.ok(${wireRow(shortName, creds, "row")} as Any)")
            closeCheckedHandler(w, valueFree = creds.isNotEmpty())
            w.blank()

            // per-subtype delete (404 cross-subtype)
            w.line("@DeleteMapping(\"/$seg/{id}\")")
            openTransactionHandler(w, "fun delete$sfx(@PathVariable id: $pkParamType$reqParam): ResponseEntity<Any>", stDeletePerm, valueFree = creds.isNotEmpty())
            if (api == ExposedApi.V1) {
                // issue #390 — see the vanilla controller's delete() for why V1 drops the
                // `with(SqlExpressionBuilder)` wrapper (bare top-level eq/and resolve here).
                w.line("val deleted = $table.deleteWhere { ($table.$pkFieldName eq id) and ($table.${plan.discriminatorField} eq $disc) }")
            } else {
                w.line("val deleted = $table.deleteWhere { with(SqlExpressionBuilder) { ($table.$pkFieldName eq id) and ($table.${plan.discriminatorField} eq $disc) } }")
            }
            w.line("if (deleted == 0) ResponseEntity.status(HttpStatus.NOT_FOUND).body(mapOf(\"error\" to \"not_found\") as Any)")
            w.line("else ResponseEntity.noContent().build<Any>()")
            closeTransactionHandler(w, stDeletePerm, valueFree = creds.isNotEmpty())
            w.blank()

            // M:N traversal scoped to THIS subtype — every relationship it resolves,
            // inherited ones (e.g. a base-declared relationship) included.
            for (nav in subtypeM2mNavs(st)) {
                emitTphSubtypeM2mEndpoint(
                    w, pkg, table, pkFieldName, plan.discriminatorField, disc, seg, sfx, nav, pkParamType,
                    m2mHelperNames.getValue(nav),
                )
            }
        }
        appendConstraintHandler(w, shortName.takeIf { creds.isNotEmpty() })
        if (guardRequired) appendGuardHelpers(w)
        w.close("}")
        val src = w.toString()

        val outFile = outRoot.resolve(pkg.replace('.', '/')).resolve("${shortName}Controller.kt")
        outFile.parent?.let { Files.createDirectories(it) }
        GeneratedFileWriter.write(outFile, src)
    }


    /**
     * Emits the constraint-violation handler every generated controller carries.
     *
     * An `@ExceptionHandler` rather than a try/catch per write verb, and that is a
     * correctness choice, not a brevity one: an Exposed `transaction { }` that throws must be
     * allowed to ROLL BACK. Catching inside the lambda and returning a value would have Exposed
     * commit a transaction whose statement already failed, which Postgres rejects outright
     * ("current transaction is aborted"). Letting the exception leave the transaction block and
     * handling it here rolls back first, then answers.
     *
     * It also covers every write verb at once — vanilla and per-subtype, and any added later —
     * where a per-handler wrapper is six edits that a seventh handler silently misses.
     *
     * The classification is the same algorithm as runtime-ts's `constraint-errors.ts`, C#'s
     * and Java's `ConstraintErrors`: codes first, constraint-name vocabulary as fallback, 409
     * for referential/uniqueness conflicts with existing state and 400 for a value the request
     * got wrong. It is emitted INLINE rather than imported, because a generated Kotlin
     * controller carries no compile-time MetaObjects dependency — the same reason this port
     * emits its filter parser inline instead of calling a shared runtime one.
     *
     * An unrecognised throwable is RETHROWN, so the operator keeps the full diagnostic and the
     * caller gets a plain 500 carrying none of it. [redactAs] is the entity's name when its table
     * holds a credential: a database error then carries no driver text (see [KotlinRedaction.writeValueFree]).
     */
    private fun appendConstraintHandler(w: KotlinWriter, redactAs: String?) {
        w.blank()
        // ADR-0019 Amendment 1 (W2): a create body Jackson cannot read (a decimal that is not in the
        // JSON-number grammar, a wrong-typed value, malformed JSON) is a 400 in the validation
        // envelope naming the field, the same envelope the Java port answers.
        w.line("/** A request body that cannot be read is a client error naming the field, not a 500. */")
        w.line("@ExceptionHandler(org.springframework.http.converter.HttpMessageNotReadableException::class)")
        w.line("fun handleUnreadableBody(e: org.springframework.http.converter.HttpMessageNotReadableException): ResponseEntity<Any> =")
        w.indented { w.line("ResponseEntity.badRequest().body(MetaDecimalWire.unreadableBody(e) as Any)") }.blank()
        w.doc(
            "A database constraint violation is a CLIENT error, not a 500: the",
            "identity.reference / identity.secondary that declare these constraints are the",
            "same metadata this controller already validates against. Anything else is",
            "rethrown, so the operator keeps the diagnostic and the caller gets none of it.",
        )
        // java.sql.SQLException TOO, not RuntimeException alone: Exposed raises a violation as
        // ExposedSQLException, which extends the CHECKED java.sql.SQLException, so a handler for
        // RuntimeException never matched and Spring answered every conflict with a 500.
        w.line("@ExceptionHandler(RuntimeException::class, java.sql.SQLException::class)")
        w.open("fun handleConstraintViolation(e: Exception): ResponseEntity<Any> {")
        // Depth-bounded and self-reference-guarded: a wrapper whose cause is itself is legal.
        // SQLState is read via the JDK's own java.sql.SQLException (FQN inline — the #179 guard
        // forbids surfacing an un-imported type), so no driver is referenced.
        w.line("val text = generateSequence<Throwable>(e) { if (it.cause === it) null else it.cause }")
        w.indented {
            w.line(".take(8)")
            w.line(".flatMap { t -> sequenceOf((t as? java.sql.SQLException)?.sqlState, t.message) }")
            w.line(".filterNotNull()")
            w.line(".joinToString(\" \")")
            w.line(".uppercase()")
        }
        w.open("val kind = when {")
        w.line("\"23503\" in text || \"FOREIGN KEY\" in text || \"SQLITE_CONSTRAINT_FOREIGNKEY\" in text -> \"foreign_key\"")
        w.line("\"23505\" in text || \"UNIQUE CONSTRAINT\" in text || \"SQLITE_CONSTRAINT_UNIQUE\" in text -> \"unique\"")
        w.line("\"23514\" in text || \"CHECK CONSTRAINT\" in text || \"SQLITE_CONSTRAINT_CHECK\" in text -> \"check\"")
        w.line("\"23502\" in text || \"NOT NULL\" in text || \"SQLITE_CONSTRAINT_NOTNULL\" in text -> \"not_null\"")
        w.line(if (redactAs == null) "else -> throw e" else "else -> throw valueFreeError(e)")
        w.close("}")
        w.line("val status = if (kind == \"foreign_key\" || kind == \"unique\") HttpStatus.CONFLICT else HttpStatus.BAD_REQUEST")
        w.line("return ResponseEntity.status(status).body(mapOf(\"error\" to \"constraint_violation\", \"constraint\" to kind) as Any)")
        w.close("}").blank()
        if (redactAs != null) KotlinRedaction.writeValueFree(w, redactAs)
    }

    /**
     * W3 (ADR-0019 Amendment 1): the Kotlin expression that is true when [value] (a nullable
     * BigDecimal expression) fits the column the field declares: no more fraction digits than
     * `@scale`, no more integer digits than `@precision - @scale`. Trailing zeros do not count and nothing
     * is rounded to fit. The generated `MetaDecimalWire.fits` holds the check; the deserializer knows only
     * the engine-wide limits, so the controller enforces the declared ones.
     */
    private fun decimalFitsExpr(field: DecimalField, value: String): String {
        val precision = KotlinTypeMapper.decimalPrecision(field)
        val scale = KotlinTypeMapper.decimalScale(field)
        return "MetaDecimalWire.fits($value, $precision, $scale)"
    }

    /**
     * `if (!fits) return 400` for a decimal [field] whose bound value is the expression [value]; for
     * a decimal declared `isArray`, when any element does not fit.
     */
    private fun appendDecimalRangeCheck(w: KotlinWriter, field: MetaField<*>, value: String) {
        if (field !is DecimalField) return
        // No @precision: the column is unbounded NUMERIC, so there is no declared range to check
        // (Java, C#, TypeScript and Python check only a declared precision).
        if (KotlinTypeMapper.isUnboundedDecimal(field)) return
        val outOfRange = if (field.isArrayType) {
            "$value?.any { !${decimalFitsExpr(field, "it")} } == true"
        } else {
            "!${decimalFitsExpr(field, value)}"
        }
        w.line("if ($outOfRange) issues.add(\"too_big\", listOf(\"${field.name}\"), \"decimal does not fit the declared precision and scale\")")
    }

    /**
     * True for a field that has no scalar column to compare or order by: a value object, a map, the
     * `field.string @dbColumnType=jsonb` open bag, and any array (a list column has no comparison
     * operator and no order). Such a field is in neither the filter dispatch nor the sort
     * allowlist, whatever the entity field it is derived from says.
     */
    private fun isNonScalarSurface(field: MetaField<*>): Boolean =
        field is ObjectField || field is MapField || field.isArrayType || KotlinTypeMapper.isJsonbOpenBag(field)

    /**
     * The expression binding a PRESENT PATCH value of [field] to [ktType]. A `field.decimal` binds
     * through the same canonical reader as a create body (ADR-0019 Amendment 1, W2/W3), each
     * element of one declared `isArray`: a string in the JSON-number grammar or a JSON number,
     * anything else (or a value past the exact range) answers `400 {"error":"validation","field":...}`.
     * Everything else binds through the configured ObjectMapper.
     */
    /** `wire.durations: iso` for the current run; native leaves a PATCH duration to the ObjectMapper. */
    private var durationsIso = false

    private fun patchBindExpr(field: MetaField<*>, fn: String, ktType: String, nodeVar: String = "body"): String =
        if (field is DurationField && durationsIso) {
            // field.duration: the accepted ISO-8601 form only, never the ObjectMapper's Duration.parse.
            if (field.isArrayType) {
                "$nodeVar.get(\"$fn\").also { require(it.isArray) }.map { MetaDurationWire.fromNode(it) }"
            } else {
                "MetaDurationWire.fromNode($nodeVar.get(\"$fn\"))"
            }
        } else if (field is DecimalField) {
            if (field.isArrayType) {
                "$nodeVar.get(\"$fn\").also { require(it.isArray) }.map { MetaDecimalWire.fromNode(it) }"
            } else {
                "MetaDecimalWire.fromNode($nodeVar.get(\"$fn\"))"
            }
        } else {
            "objectMapper.treeToValue($nodeVar.get(\"$fn\"), object : TypeReference<$ktType>() {})"
        }

    /**
     * The head of a PATCH handler: the issue collector, a non-object body (an issue with an empty path), and an
     * explicit null on a @required field (an issue at that field). Every issue is collected and answered together.
     */
    private fun appendPatchHead(
        w: KotlinWriter,
        fields: List<MetaField<*>>,
        shortName: String,
        updateGroup: KotlinGenUtil.WriteGroupResolution? = null,
    ) {
        w.line("val issues = MetaValidationIssues.Collector()")
        w.line("if (!body.isObject) return ResponseEntity.badRequest().body(issues.add(\"invalid_type\", emptyList(), \"request body must be a JSON object\").body() as Any)")
        appendUnknownGuard(w, shortName)
        for (field in fields) {
            val viewReq = updateGroup != null && KotlinGenUtil.hasRequiredValidator(updateGroup.viewValidatorsByField[field.name])
            if (KotlinGenUtil.isRequiredField(field) || viewReq) {
                w.line("if (body.has(\"${field.name}\") && body.get(\"${field.name}\").isNull) issues.add(\"invalid_type\", listOf(\"${field.name}\"), \"field '${field.name}' cannot be null\")")
            }
        }
    }

    /**
     * ADR-0075: inline view-validator checks on create for every field whose resolved `create` view
     * carries validators. Emits nothing when no view validator is present (zero diff).
     */
    private fun appendCreateViewValidation(
        w: KotlinWriter,
        entity: MetaObject,
        fields: Collection<MetaField<*>>,
        createGroup: KotlinGenUtil.WriteGroupResolution,
        isTph: Boolean,
    ) {
        if (!createGroup.hasViewValidators()) return
        val allowed = createGroup.allowedFields
        for (field in fields) {
            if (allowed != null && field.name !in allowed) continue
            val vals = createGroup.viewValidatorsByField[field.name] ?: continue
            val nullable = isTph || KotlinGenUtil.isServerOwnedOnCreate(field, entity) ||
                KotlinGenUtil.isNullableShapeProperty(field)
            appendViewValidatorsForField(w, field, vals, "dto.${field.name}", isUpdate = false, isNullableValue = nullable)
        }
    }

    /**
     * Emit inline Kotlin checks for the validators attached to the active view of [field].
     * Emits nothing when [validators] is null or empty.
     */
    private fun appendViewValidatorsForField(
        w: KotlinWriter,
        field: MetaField<*>,
        validators: List<com.metaobjects.validator.MetaValidator>?,
        valueExpr: String,
        isUpdate: Boolean,
        isNullableValue: Boolean,
    ) {
        if (validators.isNullOrEmpty()) return
        val fn = field.name
        val fnEsc = KotlinGenUtil.kotlinStringLiteral(fn)
        if (!isUpdate && isNullableValue && KotlinGenUtil.hasRequiredValidator(validators)) {
            w.line("if ($valueExpr == null) issues.add(\"invalid_type\", listOf(\"$fnEsc\"), \"field '$fnEsc' is required\")")
        }
        val nonRequired = validators.filterNot { it is com.metaobjects.validator.RequiredValidator }
        if (nonRequired.isEmpty()) return
        val callOp = if (isNullableValue) "?.let" else ".let"
        w.open("$valueExpr$callOp { __vv ->")
        for (v in nonRequired) {
            when (v) {
                is com.metaobjects.validator.LengthValidator -> {
                    val min = if (v.hasMetaAttr("min", true)) v.getMetaAttr("min", true).valueAsString.toIntOrNull() else null
                    val max = if (v.hasMetaAttr("max", true)) v.getMetaAttr("max", true).valueAsString.toIntOrNull() else null
                    if (field.isArrayType) {
                        if (min != null) w.line("if (__vv.size < $min) issues.add(\"too_small\", listOf(\"$fnEsc\"), \"field '$fnEsc' must have at least $min items\")")
                        if (max != null) w.line("if (__vv.size > $max) issues.add(\"too_big\", listOf(\"$fnEsc\"), \"field '$fnEsc' must have at most $max items\")")
                    } else if (field is StringField) {
                        if (min != null) w.line("if (__vv.length < $min) issues.add(\"too_small\", listOf(\"$fnEsc\"), \"field '$fnEsc' must be at least $min characters\")")
                        if (max != null) w.line("if (__vv.length > $max) issues.add(\"too_big\", listOf(\"$fnEsc\"), \"field '$fnEsc' must be at most $max characters\")")
                    }
                }
                is com.metaobjects.validator.RegexValidator -> {
                    val pattern = if (v.hasMetaAttr("pattern", true)) v.getMetaAttr("pattern", true).valueAsString else null
                    if (!pattern.isNullOrEmpty() && field is StringField && !field.isArrayType) {
                        val patEsc = KotlinGenUtil.kotlinStringLiteral(pattern)
                        w.line("if (!Regex(\"$patEsc\").matches(__vv)) issues.add(\"invalid_format\", listOf(\"$fnEsc\"), \"field '$fnEsc' does not match required pattern\")")
                    }
                }
                is com.metaobjects.validator.NumericValidator -> {
                    val min = if (v.hasMetaAttr("min", true)) v.getMetaAttr("min", true).valueAsString.toDoubleOrNull() else null
                    val max = if (v.hasMetaAttr("max", true)) v.getMetaAttr("max", true).valueAsString.toDoubleOrNull() else null
                    if (!field.isArrayType && (field is IntegerField || field is LongField || field is DoubleField || field is FloatField || field is DecimalField || field is CurrencyField)) {
                        if (min != null) w.line("if (__vv.toDouble() < $min) issues.add(\"too_small\", listOf(\"$fnEsc\"), \"field '$fnEsc' must be at least $min\")")
                        if (max != null) w.line("if (__vv.toDouble() > $max) issues.add(\"too_big\", listOf(\"$fnEsc\"), \"field '$fnEsc' must be at most $max\")")
                    }
                }
                is com.metaobjects.validator.ArrayValidator -> {
                    val min = if (v.hasMetaAttr("min", true)) v.getMetaAttr("min", true).valueAsString.toIntOrNull() else null
                    val max = if (v.hasMetaAttr("max", true)) v.getMetaAttr("max", true).valueAsString.toIntOrNull() else null
                    if (field.isArrayType) {
                        if (min != null) w.line("if (__vv.size < $min) issues.add(\"too_small\", listOf(\"$fnEsc\"), \"field '$fnEsc' must have at least $min items\")")
                        if (max != null) w.line("if (__vv.size > $max) issues.add(\"too_big\", listOf(\"$fnEsc\"), \"field '$fnEsc' must have at most $max items\")")
                    }
                }
            }
        }
        w.close("}")
    }

    /**
     * Bind one PRESENT PATCH value into the typed local `v<Cap>` (a bind failure becomes an issue and leaves it null)
     * and validate it against [validationClass] when non-null, then check a decimal against its declared range.
     * `has<Cap>` and `null<Cap>` are the presence flags the update block reads.
     */
    private fun appendPatchFieldBinding(w: KotlinWriter, field: MetaField<*>, ktType: String, bindExpr: String, validationClass: String) {
        val fn = field.name
        val cap = capitalizeFirst(fn)
        w.line("val has$cap = body.has(\"$fn\")")
        w.line("val null$cap = has$cap && body.get(\"$fn\").isNull")
        w.line("val v$cap: $ktType? = if (has$cap && !null$cap) issues.bind<$ktType>(\"$fn\") { $bindExpr } else null")
        w.line("if (v$cap != null) issues.addAt(validator.validateValue($validationClass, \"$fn\", v$cap), \"$fn\")")
        appendDecimalRangeCheck(w, field, "v$cap")
    }

    /** Capitalize the first char (method-name suffix from a discriminator value). */
    private fun capitalizeFirst(s: String): String =
        if (s.isEmpty()) s else s[0].uppercaseChar() + s.substring(1)

    /**
     * The FR-009 filter-operator band a field of [subType] (or, when non-null,
     * [intBackedEnumType]'s int-backed enum band) may legally be filtered with — the
     * SAME single source of truth ([com.metaobjects.query.FilterOps]) the generated
     * `<Entity>FilterAllowlist` draws from ([KotlinFilterAllowlistGenerator]), so this controller
     * can never emit an operator the allowlist itself would refuse to admit. One source of truth,
     * not a second hand-rolled isStringLike/isBoolean gate — which happened to agree with
     * `FilterOps` for every subtype EXCEPT `uuid`/`uri`/`inet` (none string-like, none boolean, so
     * the old gate fell through to "emit ordering ops"): `field.inet`'s Kotlin type
     * (`java.net.InetAddress`) is not `Comparable`, so `greater`/`greaterEq`/`less`/`lessEq` never
     * compiled for it — a bug this derivation makes structurally impossible, because
     * `FilterOps.opsForSubType("inet")` has no ordering ops to begin with (identity-comparison-only
     * band, same as `uuid`). `field.uuid`/`field.uri` happened to compile their (allowlist-
     * unreachable) ordering arms only because `UUID`/`URI` ARE `Comparable` — this derivation now
     * omits those unreachable arms too, which is strictly a subset of what compiled before.
     */
    private fun fieldFilterBand(subType: String?, intBackedEnumType: String?): Set<String> =
        if (intBackedEnumType != null) FilterOps.OPS_ENUM_INT_BACKED else FilterOps.opsForSubType(subType)

    /**
     * True iff a field's WHERE-op dispatch needs the `castTo<String>(TextColumnType())` import —
     * either it is a string-backed [EnumField] (its `col` is cast for EVERY op — FR-009 #179) or
     * its [fieldFilterBand] admits `like` while its OWN Kotlin element type is not already
     * `String` (a non-lenient `field.uri`: a free-text/string filter band over a native
     * `Column<URI>` — see [emitPerFieldDispatchArm]'s `like` arm, the only op that needs the
     * cast for such a field). Shared by every import-gate call site so the gate and the arm it
     * guards can never drift apart.
     */
    private fun needsStringCastDispatch(subType: String?, elementType: String, intBackedEnumType: String?): Boolean {
        if (subType == EnumField.SUBTYPE_ENUM) return true
        return FilterOps.FILTER_OP_LIKE in fieldFilterBand(subType, intBackedEnumType) && elementType != "String"
    }

    /**
     * The exact top-level Exposed operator import names (issue #390 — review fix)
     * [emitFilterPipeline]'s `<Entity>WhereOp` will emit for [fields] under `exposedApi=1`,
     * derived from [fieldFilterBand] — the SAME SSOT [emitPerFieldDispatchArm] gates its emitted
     * arms on, so the import set and the arms it is importing FOR can never drift apart. `eq`/
     * `isNull`/`isNotNull` are unconditional (every arm — scalar or int-backed-enum — emits all
     * three); `ne`→`neq` and `in`→`inList` import whenever the field's band admits them; the four
     * ordering ops import together (bands never offer a subset); `like` imports whenever the
     * band admits it. Returns empty for an empty [fields] (no per-field arm, hence no operator, is
     * ever emitted — the WhereOp function still compiles on `and` alone).
     */
    private fun v1FilterOperatorImports(fields: List<ScalarFieldSpec>): List<String> {
        if (fields.isEmpty()) return emptyList()
        val ops = sortedSetOf("eq", "isNull", "isNotNull")
        for (f in fields) {
            val band = fieldFilterBand(f.subType, f.intBackedEnumType)
            if (FilterOps.FILTER_OP_NE in band) ops += "neq"
            if (FilterOps.FILTER_OP_IN in band) ops += "inList"
            if (FilterOps.FILTER_OP_GT in band) {
                ops += "greater"; ops += "greaterEq"; ops += "less"; ops += "lessEq"
            }
            if (FilterOps.FILTER_OP_LIKE in band) ops += "like"
        }
        return ops.toList()
    }

    /**
     * Emit the three-piece FR-009 filter pipeline (data class + parse function +
     * Exposed dispatch function) into [out]. The dispatcher uses
     * {@code SqlExpressionBuilder.{eq,less,greater,inList,like}} extension functions
     * — these resolve against the generated {@code <Entity>Table}'s typed
     * {@code Column<T>} members so each per-field arm is type-safe at compile time.
     *
     * <p>[scalarFields] is the {@code (name, subType)} pair list filtered to scalar
     * columns (no [ObjectField]). The subtype drives:
     * <ul>
     *   <li>which value-coercion path runs in {@code parse<Entity>Filter}
     *       (string passthrough vs {@code Long.parseLong} vs {@code Timestamp.valueOf}
     *       vs {@code Boolean} parse, etc.);</li>
     *   <li>the dispatch arm shape in {@code <Entity>WhereOp} (a {@code Long} field
     *       handles {@code gt/gte/lt/lte} via Exposed's overload-on-T comparison
     *       extensions; a {@code String} field only handles {@code like}).</li>
     * </ul>
     */
    protected open fun emitFilterPipeline(
        w: KotlinWriter,
        shortName: String,
        tableObjectName: String,
        allowlistName: String,
        scalarFields: List<ScalarFieldSpec>,
    ) {
        val api = exposedApi()
        // Cross-port cap on `in`-list size — a larger list is rejected with the
        // `filter.in_too_large` envelope, matching the TS runtime-ts parser's
        // DEFAULT_MAX_IN_LIST. Emitted as a file-private const so parse<Entity>Filter
        // can reference it unqualified.
        w.line("/** GENERATED — cross-port cap on `in`-list size (matches TS DEFAULT_MAX_IN_LIST). */")
        w.line("private const val MAX_IN_LIST = 100").blank()

        w.line("/** GENERATED — single parsed + validated FR-009 filter predicate. */")
        w.line("private data class ${shortName}FilterPredicate(val field: String, val op: String, val value: Any?)").blank()

        w.line("/** GENERATED — parse outcome: predicates, or a cross-port error envelope key + the field it rejected. */")
        // `field` is non-null exactly when `error` is — every cross-port filter
        // envelope names the field it rejected, so the controller can put it
        // straight into the 400 body.
        w.line("private data class ${shortName}FilterResult(val predicates: List<${shortName}FilterPredicate>, val error: String?, val field: String? = null)").blank()

        // Parser — walks the RAW query string (not Spring's decoded parameter map) and
        // matches each filter[<f>][<op>]=<v> key against the per-entity FIELDS +
        // OPS_BY_FIELD allowlist. coerce<X>Value() lookups own the per-subtype value
        // coercion. Raw, because Tomcat DROPS a parameter whose value holds a malformed
        // escape ("Character decoding failed ... has been ignored") — so a browser's
        // `?filter[name][like]=A%` reached the map without its filter and the list came
        // back unfiltered with a 200. Same input as the Java port's FilterParser.parse.
        w.doc(
            "GENERATED — decode one query component, keeping a malformed escape as written:",
            "{@code %XX} is a byte (runs decode as UTF-8), {@code +} is a space, and a {@code %}",
            "not followed by two hex digits stays a literal {@code %} — what the TypeScript, C#",
            "and Python servers do, where {@code URLDecoder} would throw.",
        )
        w.open("private fun decodeQueryComponent(raw: String): String {")
        w.line("if ('%' !in raw && '+' !in raw) return raw")
        w.line("val out = StringBuilder(raw.length)")
        w.line("val bytes = ByteArrayOutputStream()")
        w.line("var i = 0")
        w.open("while (i < raw.length) {")
        w.line("val c = raw[i]")
        w.open("if (c == '%' && i + 2 < raw.length && raw[i + 1].isHexDigitAscii() && raw[i + 2].isHexDigitAscii()) {")
        w.line("bytes.write(raw.substring(i + 1, i + 3).toInt(16))")
        w.line("i += 3")
        w.line("continue")
        w.close("}")
        w.line("if (bytes.size() > 0) { out.append(bytes.toString(StandardCharsets.UTF_8)); bytes.reset() }")
        w.line("out.append(if (c == '+') ' ' else c)")
        w.line("i++")
        w.close("}")
        w.line("if (bytes.size() > 0) out.append(bytes.toString(StandardCharsets.UTF_8))")
        w.line("return out.toString()")
        w.close("}").blank()
        w.line("private fun Char.isHexDigitAscii(): Boolean = this in '0'..'9' || this in 'a'..'f' || this in 'A'..'F'").blank()
        w.doc(
            "GENERATED — parse the bracketed-qs FR-009 filter grammar from the raw query",
            "string. Returns either a list of validated predicates or one of",
            "the cross-port error envelope keys ({@code invalid_filter_field /",
            "invalid_filter_op / invalid_filter_value / filter.in_too_large}) plus the",
            "field each one is about.",
        )
        w.open("private fun parse${shortName}Filter(rawQuery: String?): ${shortName}FilterResult {")
        w.line("val out = mutableListOf<${shortName}FilterPredicate>()")
        w.open("for (pair in rawQuery.orEmpty().split('&')) {")
        w.line("if (pair.isEmpty()) continue")
        w.line("val eq = pair.indexOf('=')")
        w.line("val rawKey = decodeQueryComponent(if (eq < 0) pair else pair.substring(0, eq))")
        w.line("val value = decodeQueryComponent(if (eq < 0) \"\" else pair.substring(eq + 1))")
        w.line("if (!rawKey.startsWith(\"filter[\")) continue")
        w.line("val firstClose = rawKey.indexOf(']', 7)")
        w.line("if (firstClose < 0) continue")
        w.line("val field = rawKey.substring(7, firstClose)")
        w.line("val rest = firstClose + 1")
        w.open("val op: String = when {")
        w.line("rest >= rawKey.length -> \"eq\"")
        w.open("rawKey[rest] == '[' -> {")
        w.line("val secondClose = rawKey.indexOf(']', rest + 1)")
        w.line("if (secondClose < 0) continue")
        w.line("rawKey.substring(rest + 1, secondClose)")
        w.close("}")
        w.line("else -> continue")
        w.close("}")
        w.line("if (field !in ${allowlistName}.FIELDS) return ${shortName}FilterResult(emptyList(), \"invalid_filter_field\", field)")
        w.line("val ops = ${allowlistName}.OPS_BY_FIELD[field]")
        w.line("if (ops == null || op !in ops) return ${shortName}FilterResult(emptyList(), \"invalid_filter_op\", field)")
        w.line("val coerced = coerce${shortName}Value(field, op, value)")
        w.indented { w.line("?: return ${shortName}FilterResult(emptyList(), \"invalid_filter_value\", field)") }
        w.line("val coercedValue = coerced.value")
        w.open("if (op == \"in\" && coercedValue is List<*> && coercedValue.size > MAX_IN_LIST) {")
        w.line("return ${shortName}FilterResult(emptyList(), \"filter.in_too_large\", field)")
        w.close("}")
        w.line("out.add(${shortName}FilterPredicate(field, op, coercedValue))")
        w.close("}")
        w.line("return ${shortName}FilterResult(out, null)")
        w.close("}").blank()

        // Boxed result so we can distinguish "coercion failed" (null return) from
        // "valid null value" (Box(null)).
        w.line("/** Box result: null = invalid; Box(value) = coerced. Distinguishes failure from a legitimate null. */")
        w.line("private data class ${shortName}CoercedValue(val value: Any?)").blank()

        // Value coercion — split by field then by op. `isNull` is universal (true/false).
        // `in` returns a List<T>. Scalar ops return the bare Kotlin type for that field.
        w.open("private fun coerce${shortName}Value(field: String, op: String, raw: String): ${shortName}CoercedValue? {")
        w.open("if (op == \"isNull\") return when (raw) {")
        w.line("\"true\" -> ${shortName}CoercedValue(true)")
        w.line("\"false\" -> ${shortName}CoercedValue(false)")
        w.line("else -> null")
        w.close("}")
        w.open("return when (field) {")
        for ((fname, subType) in scalarFields) {
            val arm = "\"$fname\" -> "
            when (subType) {
                StringField.SUBTYPE_STRING, EnumField.SUBTYPE_ENUM ->
                    w.line(arm, "if (op == \"in\") ${shortName}CoercedValue(raw.split(\",\").map { it.trim() }) else ${shortName}CoercedValue(raw)")
                IntegerField.SUBTYPE_INT ->
                    w.line(arm, "coerce${shortName}Int(op, raw)")
                LongField.SUBTYPE_LONG, CurrencyField.SUBTYPE_CURRENCY ->
                    w.line(arm, "coerce${shortName}Long(op, raw)")
                DoubleField.SUBTYPE_DOUBLE ->
                    w.line(arm, "coerce${shortName}Double(op, raw)")
                // The dispatch arm casts the coerced value to the COLUMN's Kotlin type
                // (`p.value as Float`, `p.value as BigDecimal`), so the coercer must produce
                // exactly that type. Both used to ride on the Double coercer, and a boxed
                // Double is neither: every filter on a float or decimal column threw
                // ClassCastException out of the handler, a 500 on a request the allowlist
                // had admitted.
                FloatField.SUBTYPE_FLOAT ->
                    w.line(arm, "coerce${shortName}Float(op, raw)")
                DecimalField.SUBTYPE_DECIMAL ->
                    w.line(arm, "coerce${shortName}Decimal(op, raw)")
                BooleanField.SUBTYPE_BOOLEAN ->
                    w.line(arm, "coerce${shortName}Boolean(op, raw)")
                DateField.SUBTYPE_DATE ->
                    w.line(arm, "coerce${shortName}Date(op, raw)")
                TimestampField.SUBTYPE_TIMESTAMP ->
                    w.line(arm, "coerce${shortName}Timestamp(op, raw)")
                TimeField.SUBTYPE_TIME ->
                    w.line(arm, "coerce${shortName}Time(op, raw)")
                // uuid columns are Column<UUID> — the dispatch arm casts `p.value as UUID`,
                // so the coerced value MUST be a java.util.UUID (allowlist band:
                // eq/ne/in/isNull). A string passthrough would ClassCastException at runtime.
                UuidField.SUBTYPE_UUID ->
                    w.line(arm, "coerce${shortName}Uuid(op, raw)")
                // field.duration columns are Column<Duration>: the operand is read by the accepted
                // ISO-8601 rule (MetaDurationWire), a malformed one is `invalid_filter_value`.
                DurationField.SUBTYPE_DURATION ->
                    w.line(arm, "coerce${shortName}Duration(op, raw)")
                else ->
                    // Unrecognized subtype — fall through to a string pass-through. This branch
                    // is unreachable for fields that are actually @filterable (those subtypes
                    // would have been rejected by the allowlist's op gating already) but covers
                    // the dispatch's `when` exhaustiveness.
                    w.line(arm, "if (op == \"in\") ${shortName}CoercedValue(raw.split(\",\").map { it.trim() }) else ${shortName}CoercedValue(raw)")
            }
        }
        w.line("else -> null")
        w.close("}")
        w.close("}").blank()

        // Per-type coercion helpers. Each tolerates the `in` operator (returns List<T>)
        // and the scalar comparison ops (returns the bare type). Parse failure
        // → null → bubbled up as `invalid_filter_value`.
        emitTypedCoercer(w, shortName, "Long", "java.lang.Long.parseLong")
        emitTypedCoercer(w, shortName, "Int", "java.lang.Integer.parseInt")
        emitTypedCoercer(w, shortName, "Double", "java.lang.Double.parseDouble")
        // Emitted only when such a column exists, so a model without one keeps its bytes.
        if (scalarFields.any { it.subType == FloatField.SUBTYPE_FLOAT }) {
            emitTypedCoercer(w, shortName, "Float", "java.lang.Float.parseFloat")
        }
        if (scalarFields.any { it.subType == DecimalField.SUBTYPE_DECIMAL }) {
            // W2: the operand is parsed by the shared canonical grammar and compared exactly (never
            // through a double); a malformed or out-of-range one is null, so `invalid_filter_value`.
            emitTypedCoercer(w, shortName, "Decimal", "MetaDecimalWire.parseFilterOperand")
        }
        emitTypedCoercer(w, shortName, "Date", "LocalDate.parse")
        emitTypedCoercer(w, shortName, "Time", "LocalTime.parse")
        // uuid coercer — emitted only when a uuid column exists (its `UUID.fromString`
        // needs the conditional java.util.UUID import) so uuid-free entities stay
        // byte-identical to pre-uuid output.
        if (scalarFields.any { it.subType == UuidField.SUBTYPE_UUID }) {
            emitTypedCoercer(w, shortName, "Uuid", "UUID.fromString")
        }
        if (scalarFields.any { it.subType == DurationField.SUBTYPE_DURATION }) {
            emitTypedCoercer(w, shortName, "Duration", "MetaDurationWire.parse")
        }
        // Timestamp coercer. ADR-0036 Wave 2: a default `field.timestamp` column is an
        // absolute `java.time.Instant` (its WHERE-arm casts `p.value as Instant`), so the
        // coerced value MUST be an Instant — coercing into LocalDateTime would ClassCastException
        // at the dispatch cast. The cross-port wire form is offset-less wall-clock
        // ('yyyy-MM-dd'T'HH:mm:ss', no zone); an offset-less value is interpreted as UTC
        // (append `Z`) before Instant.parse. The `@localTime:true` opt-out column is a naive
        // `LocalDateTime` and uses the zone-less formatter directly.
        // No timestamp field present → the coercer is dead scaffolding; keep its historical
        // LocalDateTime shape so Instant-free entities stay byte-identical (and don't
        // reference the un-imported Instant).
        val timestampElementType = scalarFields
            .firstOrNull { it.subType == TimestampField.SUBTYPE_TIMESTAMP }
            ?.elementType
            ?: "LocalDateTime"
        w.line("private val ${shortName}TimestampFmt: DateTimeFormatter = DateTimeFormatter.ofPattern(\"yyyy-MM-dd'T'HH:mm:ss\")").blank()
        w.open("private fun coerce${shortName}Timestamp(op: String, raw: String): ${shortName}CoercedValue? {")
        if (timestampElementType == "Instant") {
            w.open("val parse: (String) -> Instant? = { s ->")
            w.line("val withZone = if (s.endsWith(\"Z\") || s.contains(\"+\")) s else s + \"Z\"")
            w.line("runCatching { Instant.parse(withZone) }.getOrNull()")
            w.close("}")
        } else {
            w.line("val parse: (String) -> LocalDateTime? = { s -> runCatching { LocalDateTime.parse(s, ${shortName}TimestampFmt) }.getOrNull() }")
        }
        w.open("if (op == \"in\") {")
        w.line("val parts = raw.split(\",\").map { it.trim() }")
        w.line("val list = parts.map { parse(it) ?: return null }")
        w.line("return ${shortName}CoercedValue(list)")
        w.close("}")
        w.line("return ${shortName}CoercedValue(parse(raw) ?: return null)")
        w.close("}").blank()
        // Boolean has its own non-throwing parse (when/else) — can't ride on
        // runCatching, which would convert a malformed input to a thrown
        // IllegalArgumentException then swallow it.
        w.open("private fun coerce${shortName}Boolean(op: String, raw: String): ${shortName}CoercedValue? {")
        w.line("val parse: (String) -> Boolean? = { s -> when (s) { \"true\" -> true; \"false\" -> false; else -> null } }")
        w.open("if (op == \"in\") {")
        w.line("val parts = raw.split(\",\").map { it.trim() }")
        w.line("val list = parts.map { parse(it) ?: return null }")
        w.line("return ${shortName}CoercedValue(list)")
        w.close("}")
        w.line("return ${shortName}CoercedValue(parse(raw) ?: return null)")
        w.close("}").blank()

        // Exposed `Op<Boolean>` dispatch. Per-field arm is inlined directly in
        // <Entity>WhereOp under a single `with(SqlExpressionBuilder)` block. This
        // keeps the column reference's compile-time Column<T> type and gives each
        // arm access to the typed eq/less/greater/inList/like extension functions
        // without needing context receivers (which would require an experimental
        // compiler flag).
        w.doc(
            "GENERATED — fold a list of validated predicates into an Exposed",
            "{@code Op<Boolean>}, AND-combining each predicate's column-op-value triple",
            "against ${tableObjectName}. Returns null when [predicates] is empty so the",
            "caller can elide the WHERE clause entirely.",
        )
        w.line("@Suppress(\"UNCHECKED_CAST\")")
        w.open("private fun ${shortName}WhereOp(predicates: List<${shortName}FilterPredicate>): Op<Boolean>? {")
        w.line("if (predicates.isEmpty()) return null")
        // issue #390: under 1.x the column operators emitPerFieldDispatchArm emits below
        // (eq/less/greater/inList/like/castTo) are plain top-level imports, not
        // SqlExpressionBuilder-scoped members — this function needs no `with(...)` receiver
        // at all. The per-field loop body is IDENTICAL text either way (indentation is
        // cosmetic in Kotlin); only the opening/closing frame differs.
        if (api == ExposedApi.V1) {
            w.line("var combined: Op<Boolean>? = null")
        } else {
            w.open("return with(SqlExpressionBuilder) {")
            w.line("var combined: Op<Boolean>? = null")
        }
        w.open("for (p in predicates) {")
        w.open("val op: Op<Boolean> = when (p.field) {")
        for ((fname, subType, elementType, intBackedEnumType) in scalarFields) {
            emitPerFieldDispatchArm(
                w,
                tableObjectName = tableObjectName,
                fieldName = fname,
                elementType = elementType,
                subType = subType,
                isEnum = (subType == EnumField.SUBTYPE_ENUM),
                intBackedEnumType = intBackedEnumType,
            )
        }
        w.line("else -> continue")
        w.close("}")
        w.line("combined = combined?.and(op) ?: op")
        w.close("}")
        if (api == ExposedApi.V1) {
            w.line("return combined")
        } else {
            w.line("combined")
            w.close("}")
        }
        w.close("}").blank()
    }

    /**
     * Emit one per-field arm of the {@code <Entity>WhereOp}'s {@code when (p.field)}.
     * Each arm opens a nested {@code when (p.op)} on the 9 FR-009 ops, gated by
     * [fieldFilterBand] — the SAME [com.metaobjects.query.FilterOps] single source of truth the
     * generated {@code <Entity>FilterAllowlist} draws from, so this dispatch can never emit an
     * operator the allowlist itself would refuse to admit (e.g. an ordering comparison on a
     * non-{@code Comparable} Kotlin type — {@code field.inet}'s {@code java.net.InetAddress}).
     */
    protected open fun emitPerFieldDispatchArm(
        w: KotlinWriter,
        tableObjectName: String,
        fieldName: String,
        elementType: String,
        subType: String?,
        isEnum: Boolean,
        intBackedEnumType: String? = null,
    ) {
        // The column PROPERTY, not the field name: the table generator declares a field named
        // after a member of Exposed's Table under a `Column` suffix (`source` is
        // `sourceColumn`), and `Table.source` is that member, not the column. Identity for
        // every other name, so existing output is unchanged.
        val column = "${tableObjectName}.${KotlinNaming.safeColumnProperty(fieldName, exposedApi())}"
        // An INT-BACKED enum (@intValueMap) stores the member's declared INTEGER, so the CAST(col AS
        // text) comparison below — right for a string-backed enum — compared '30' to 'DELIVERED':
        // eq/in matched nothing and ne matched everything, all with a 200. Compare through the
        // enum-typed column instead, whose codec writes the declared integer. A symbol that names no
        // member matches no row (ne: every non-null row), as the string comparison did. The
        // int-backed band has no `like` (the allowlist omits it), so no arm is emitted for it.
        if (intBackedEnumType != null) {
            val member = "$intBackedEnumType.entries.firstOrNull { it.name == (p.value as String) }"
            val col = column
            w.open("\"$fieldName\" -> when (p.op) {")
            w.line("\"eq\" -> $member?.let { $col eq it } ?: Op.FALSE")
            w.line("\"ne\" -> $member?.let { $col neq it } ?: $col.isNotNull()")
            w.line("\"in\" -> $col inList (p.value as List<String>).mapNotNull { s -> $intBackedEnumType.entries.firstOrNull { it.name == s } }")
            w.line("\"isNull\" -> if (p.value as Boolean) $col.isNull() else $col.isNotNull()")
            w.line("else -> throw IllegalStateException(\"unsupported op for $fieldName: \" + p.op)")
            w.close("}")
            return
        }
        // Exposed's typed `Column<T>.eq(t: T)` / `.neq` / `.inList(Iterable<T>)` reject a
        // bare `Any?` — cast each predicate value to the column's element Kotlin type so
        // the comparison resolves. (Surfaced by the SP-F generated-controller HTTP lane:
        // `(p.value as Any?)` was an `Unresolved reference: eq` compile error.) The
        // coercer already produced a value of exactly this type; the cast is total.
        //
        // FR-009 enum columns (#179): an Exposed enum column is typed `Column<Enum>`, so a
        // String-valued predicate would not resolve `eq`/`like`. Filter it by its STORED STRING
        // via `CAST(col AS text)` (`.castTo<String>(TextColumnType())`) — matching every other
        // port's string-band enum-filter semantics — so eq/ne/in/like all compare Strings.
        // (`isNull` still checks the raw column's nullability.)
        val band = fieldFilterBand(subType, null)
        val col = if (isEnum) "$column.castTo<String>(TextColumnType())"
                  else column
        w.open("\"$fieldName\" -> when (p.op) {")
        w.line("\"eq\" -> $col eq (p.value as $elementType)")
        if (FilterOps.FILTER_OP_NE in band) {
            w.line("\"ne\" -> $col neq (p.value as $elementType)")
        }
        if (FilterOps.FILTER_OP_GT in band) {
            w.line("\"gt\" -> $col greater (p.value as $elementType)")
            w.line("\"gte\" -> $col greaterEq (p.value as $elementType)")
            w.line("\"lt\" -> $col less (p.value as $elementType)")
            w.line("\"lte\" -> $col lessEq (p.value as $elementType)")
        }
        if (FilterOps.FILTER_OP_IN in band) {
            w.line("\"in\" -> $col inList (p.value as List<$elementType>)")
        }
        if (FilterOps.FILTER_OP_LIKE in band) {
            // Exposed's `like` extension requires a String-typed expression. An isEnum field's
            // `col` is already the castTo<String> form above (its eq/ne/in/like ALL compare
            // strings). A `field.uri` is the other `like`-banded subtype FilterOps admits (its
            // band is free-text/string — ADR-0037 Wave 3) whose native Exposed column is
            // `Column<URI>`, not `Column<String>` — so ITS `like` arm alone needs the SAME cast,
            // scoped to just this op (its eq/ne/in arms stay against the native URI column,
            // matching the coercer's and the native-uuid/field.uuid arm's existing per-op
            // native-type precedent).
            val likeCol = if (isEnum || elementType == "String") col
                          else "$column.castTo<String>(TextColumnType())"
            w.line("\"like\" -> $likeCol like (p.value as String)")
        }
        w.line("\"isNull\" -> if (p.value as Boolean) $column.isNull() else $column.isNotNull()")
        w.line("else -> throw IllegalStateException(\"unsupported op for $fieldName: \" + p.op)")
        w.close("}")
    }

    /**
     * Emit a generic-shaped value coercer (handles both scalar ops and `in`) named
     * {@code coerce<Entity><TypeSuffix>(op, raw)} that uses [parseFn] to parse a
     * single string into the target type. Parse failure → null → propagates as
     * {@code invalid_filter_value}.
     */
    protected open fun emitTypedCoercer(
        w: KotlinWriter,
        shortName: String,
        typeSuffix: String,
        parseFn: String,
    ) {
        w.open("private fun coerce${shortName}${typeSuffix}(op: String, raw: String): ${shortName}CoercedValue? {")
        w.line("val parse: (String) -> Any? = { s -> runCatching { $parseFn(s) }.getOrNull() }")
        w.open("if (op == \"in\") {")
        w.line("val parts = raw.split(\",\").map { it.trim() }")
        w.line("val list = parts.map { parse(it) ?: return null }")
        w.line("return ${shortName}CoercedValue(list)")
        w.close("}")
        w.line("return ${shortName}CoercedValue(parse(raw) ?: return null)")
        w.close("}").blank()
    }

    /**
     * Emit one M:N traversal sub-resource: {@code GET /{id}/<relationName>} returning
     * the related target rows as the target's data class. Delegates the junction
     * traversal to the {@code <Source>Table.<queryFnName>(id)} Exposed join helper
     * (emitted by [KotlinRelationsGenerator] under that exact name — [queryFnName] defaults to
     * [KotlinM2mSupport.defaultQueryFnName], `<relationName>Query`, the only name a non-TPH
     * caller or a TPH base's own mount ever needs); maps each returned {@link ResultRow} to the
     * target data class inline (the target's per-controller {@code rowTo<Target>} mapper
     * is file-private, so the mapping is inlined here against the target's scalar fields).
     *
     * The target data class is referenced unqualified when it shares the source's package
     * (the common case), else fully package-qualified so the generated file compiles across
     * packages.
     */
    protected open fun emitM2mEndpoint(
        w: KotlinWriter,
        sourcePkg: String,
        sourceShort: String,
        nav: KotlinM2mSupport.M2mNav,
        pkParamType: String,
        queryFnName: String = KotlinM2mSupport.defaultQueryFnName(nav.relationName),
    ) {
        val sourceTable = nav.sourceObj ?: (sourceShort + "Table")
        // FW-3: the data class rows are mapped into is the STORAGE object's type (`nav.targetType`
        // — e.g. `Auth`, the union type, when the declared target is a TPH subtype), never
        // `nav.targetShortName` (the DECLARED target's name, e.g. `BridgeAuth`) — a TPH subtype
        // has no data class of its own to reference.
        val targetType = if (nav.targetPackage == sourcePkg || nav.targetPackage.isEmpty()) {
            nav.targetType
        } else {
            nav.targetPackage + "." + nav.targetType
        }
        val symMarker = if (nav.symmetric) " (symmetric — union on read)" else ""
        val perm = if (guardRequired) nav.targetListPermission else null
        val reqParam = if (perm != null) ", request: HttpServletRequest" else ""
        val maxLimit = apiSettings.pagination()?.maxLimit() ?: ApiSettings.DEFAULT_MAX_PAGE_LIMIT
        w.blank()
        w.line("/** M:N traversal: the ${nav.targetShortName} rows related to this $sourceShort through ${nav.junctionShortName}$symMarker. */")
        w.line("@GetMapping(\"/{id}/${nav.relationName}\")")
        openCheckedHandler(w, "fun ${nav.relationName}(@PathVariable id: $pkParamType, @RequestParam(required = false) limit: String?, @RequestParam(required = false) offset: String?$reqParam): ResponseEntity<Any>", perm)
        appendM2mBounds(w, maxLimit)
        openTransactionBody(w)
        w.line("if (requestedLimit == 0) return@transaction ResponseEntity.ok(emptyList<Any>() as Any)")
        appendM2mRows(w, nav, targetType, "$sourceTable.$queryFnName(id)", maxLimit)
        closeCheckedHandler(w)
    }

    /**
     * The shared body of an M:N traversal: order stably by target PK ascending, limit to the requested
     * page (or `maxLimit + 1` when unbounded, refusing above `maxLimit`), map each joined row to the
     * target data class and, when the target declares credentials (#484), drop those keys.
     */
    private fun appendM2mRows(w: KotlinWriter, nav: KotlinM2mSupport.M2mNav, targetType: String, query: String, maxLimit: Long) {
        val api = exposedApi()
        val creds = nav.targetCredentialFields
        val capPlusOne = (maxLimit + 1L).coerceAtMost(Int.MAX_VALUE.toLong()).toInt()
        w.line("val fetchLimit = requestedLimit ?: $capPlusOne")
        val ordered = "$query.orderBy(${nav.targetTableObj}.${nav.targetPkField} to SortOrder.ASC)"
        val paged = if (api == ExposedApi.V1) {
            "$ordered.limit(fetchLimit).offset(effectiveOffset)"
        } else {
            "$ordered.limit(fetchLimit, effectiveOffset)"
        }
        w.open("val rows${if (creds.isNotEmpty()) ": List<Any>" else ""} = $paged.map { row ->")
        if (creds.isNotEmpty()) w.open("stripCredentials(").line("objectMapper,")
        w.open("$targetType(")
        for (fname in nav.targetScalarFields) {
            w.line("$fname = row[${nav.targetTableObj}.$fname],")
        }
        w.close(")${if (creds.isNotEmpty()) "," else ""}")
        if (creds.isNotEmpty()) {
            w.line("${creds.joinToString(", ") { "\"$it\"" }},").close(")")
        }
        w.close("}")
        w.line("if (requestedLimit == null && rows.size > ${maxLimit}L) return@transaction ResponseEntity.badRequest().body(${limitTooLargeBodyExpr(maxLimit)})")
        w.line("ResponseEntity.ok(rows as Any)")
    }

    /**
     * FW-8 x FR-017 — emit one M:N traversal sub-resource SCOPED to a TPH subtype:
     * `GET /<seg>/{id}/<relationName>`. Stage 0 reads the source row's OWN discriminator column
     * and returns an EMPTY list (HTTP 200 — not 404, not the query below) when [id] does not name
     * a row of [discExpr]'s subtype, THEN delegates to [queryFnName] — the `<Base>Table.<fn>(id)`
     * Exposed helper [KotlinRelationsGenerator] emitted for [nav]'s exact shape. In the common
     * case that is the SAME helper every other mount of this relation NAME calls (the base's own
     * mount, or a sibling subtype's, when [nav] is inherited unchanged); when the calling subtype
     * instead SHADOWS the name with a genuinely different nav (own children shadow super on
     * `(type, name)`, ADR-0039), [queryFnName] names ITS OWN disambiguated helper — see
     * [KotlinM2mSupport.tphQueryFnNames]. Either way, the junction FK addresses the shared base
     * table and cannot itself tell the subtypes apart, so without the Stage-0 gate a sibling's id
     * would traverse it just as well and the `/<seg>` segment would be decorative.
     */
    protected open fun emitTphSubtypeM2mEndpoint(
        w: KotlinWriter,
        sourcePkg: String,
        table: String,
        pkFieldName: String,
        discField: String,
        discExpr: String,
        seg: String,
        sfx: String,
        nav: KotlinM2mSupport.M2mNav,
        pkParamType: String,
        queryFnName: String = KotlinM2mSupport.defaultQueryFnName(nav.relationName),
    ) {
        val targetType = if (nav.targetPackage == sourcePkg || nav.targetPackage.isEmpty()) {
            nav.targetType
        } else {
            nav.targetPackage + "." + nav.targetType
        }
        val symMarker = if (nav.symmetric) " (symmetric — union on read)" else ""
        val perm = if (guardRequired) nav.targetListPermission else null
        val reqParam = if (perm != null) ", request: HttpServletRequest" else ""
        val maxLimit = apiSettings.pagination()?.maxLimit() ?: ApiSettings.DEFAULT_MAX_PAGE_LIMIT
        w.blank()
        w.line("/** M:N traversal scoped to $discExpr: the ${nav.targetShortName} rows related to this $discExpr through ${nav.junctionShortName}$symMarker. Verifies id names a $discExpr row, returning [] (not the sibling's rows) when it does not. */")
        w.line("@GetMapping(\"/$seg/{id}/${nav.relationName}\")")
        openCheckedHandler(w, "fun ${nav.relationName}$sfx(@PathVariable id: $pkParamType, @RequestParam(required = false) limit: String?, @RequestParam(required = false) offset: String?$reqParam): ResponseEntity<Any>", perm)
        appendM2mBounds(w, maxLimit)
        openTransactionBody(w)
        w.open("if ($table.selectAll().where { ($table.$pkFieldName eq id) and ($table.$discField eq $discExpr) }.singleOrNull() == null) {")
        w.line("return@transaction ResponseEntity.ok(emptyList<Any>() as Any)")
        w.close("}")
        w.line("if (requestedLimit == 0) return@transaction ResponseEntity.ok(emptyList<Any>() as Any)")
        appendM2mRows(w, nav, targetType, "$table.$queryFnName(id)", maxLimit)
        closeCheckedHandler(w)
    }

    /**
     * A scalar (non-[ObjectField]) field's filter-dispatch metadata. [subType] drives the
     * arm shape + value-coercion path; [elementType] is the Exposed column's element Kotlin
     * type name, used to cast each predicate value in the `Column<T>.eq/neq/inList` calls
     * (Exposed's typed comparison ops reject a bare `Any?`).
     */
    /**
     * [intBackedEnumType] is the fully-qualified Kotlin enum class of an INT-BACKED `field.enum`
     * (`@intValueMap`) — null for every other field, including a string-backed enum.
     */
    protected data class ScalarFieldSpec(
        val name: String,
        val subType: String?,
        val elementType: String,
        val intBackedEnumType: String? = null,
    )

    /** The enum class an int-backed [field] maps to, or null — see [ScalarFieldSpec]. */
    private fun intBackedEnumType(field: com.metaobjects.field.MetaField<*>, owner: MetaObject): String? =
        if (KotlinGenUtil.isIntBackedEnum(field)) KotlinTypeMapper.enumTypeName(field, owner, providedEnums)?.canonicalName else null

    /**
     * The element Kotlin type the generated `<Entity>Table`'s column for [field] holds —
     * the cast target for the eq/ne/in predicate value. For scalar fields this is the same
     * simple type name the DTO property uses ([KotlinTypeMapper.kotlinTypeName]); for an
     * [EnumField] it is `String`, since the column is filtered by its stored string
     * (a CAST-to-text — see [emitPerFieldDispatchArm]).
     */
    /**
     * The Kotlin simple-name type of [entity]'s by-id route parameter — the PK FIELD's
     * own type via [KotlinTypeMapper.kotlinTypeName] (uuid → `UUID`, long → `Long`,
     * int → `Int`, string → `String`), so `@PathVariable id` matches the Exposed
     * `Column<T>` it is compared against. Falls back to `Long` (the historical default)
     * when the field can't be resolved or mapped — the same lossy-tolerant policy as
     * [KotlinRelationsGenerator.primaryKeyKotlinType].
     */
    protected fun primaryKeyParamType(entity: MetaObject, pkFieldName: String): String {
        // ADR-0039: resolving field lookup (the PK field may be inherited via extends).
        val pkField = entity.metaFields.firstOrNull { it.name == pkFieldName } ?: return "Long"
        return runCatching { KotlinTypeMapper.kotlinTypeName(pkField) }
            .map { tn -> (tn as? com.metaobjects.generator.kotlin.writer.KotlinClassName)?.simpleName ?: tn.toString() }
            .getOrDefault("Long")
    }

    private fun columnElementType(field: com.metaobjects.field.MetaField<*>): String {
        // FR-009 (#179): an enum column is filtered by its stored string (compared against a
        // `CAST(col AS text)` in the WHERE arm — see emitPerFieldDispatchArm), so the predicate
        // VALUE type is String. The coercer already produces String / List<String> for enums.
        if (field is EnumField) return "String"
        return KotlinTypeMapper.kotlinTypeName(field).let { tn ->
            (tn as? com.metaobjects.generator.kotlin.writer.KotlinClassName)?.simpleName ?: tn.toString()
        }
    }

    /** Read the `@objectRef` attr off a value-object [field] (resolving); null when absent. */
    private fun readObjectRef(field: MetaField<*>): String? {
        if (!field.hasMetaAttr(ObjectField.ATTR_OBJECTREF, true)) return null
        return runCatching { field.getMetaAttr(ObjectField.ATTR_OBJECTREF, true).valueAsString }.getOrNull()
    }

    /**
     * True iff [field] is a `field.object` stored as a single jsonb column (`@storage` != flattened,
     * the default). The Exposed table emits one `Table.<field>` column only for these — a flattened
     * object field is materialised as per-subfield columns, so the controller must NOT reference
     * `Table.<field>` for it (it is skipped, defaulting to null in the data class). Mirrors
     * [KotlinExposedTableGenerator]'s `readStorage != STORAGE_FLATTENED` column check.
     */
    private fun isJsonbObjectColumn(field: ObjectField): Boolean {
        if (!field.hasMetaAttr(ObjectField.ATTR_STORAGE, true)) return true   // default = single jsonb column
        val storage = runCatching { field.getMetaAttr(ObjectField.ATTR_STORAGE, true).valueAsString }.getOrNull()
        return !STORAGE_FLATTENED.equals(storage?.trim(), ignoreCase = true)
    }

    /** True for a `field.map` whose values are a value object (`@objectRef`), stored as one jsonb column. */
    private fun isVoMapColumn(field: MetaField<*>): Boolean =
        field is MapField && readObjectRef(field) != null

    /** The fully-qualified Kotlin type of the value object a dict-of-VO map's values reference. */
    private fun voMapValueTypeFqn(field: MapField, loader: MetaDataLoader): String {
        val target = readObjectRef(field)?.let { KotlinGenUtil.lookupCanonicalObject(loader, it) }
        return target?.let { PackageMapping.toKotlin(it.name) } ?: "kotlin.Any"
    }

    /**
     * The fully-qualified Kotlin type of the value object a [field] `field.object` references
     * (e.g. `acme.store.Marker`) — the Jackson bind target for the PATCH TypeReference. Emitted
     * fully-qualified so the generated controller needs no extra import (mirrors the Exposed
     * column codec in [KotlinExposedTableGenerator]). Falls back to a Jackson `JsonNode` when the
     * `@objectRef` cannot resolve (defensive — the loader gates the attr's presence).
     */
    private fun voElementTypeFqn(field: ObjectField, loader: MetaDataLoader): String {
        val target = readObjectRef(field)?.let { KotlinGenUtil.lookupCanonicalObject(loader, it) }
        return target?.let { PackageMapping.toKotlin(it.name) }
            ?: "com.fasterxml.jackson.databind.JsonNode"
    }


    /**
     * F22 — emit the READ-ONLY controller for a view-only `object.projection`: GET list +
     * GET by id, with `POST` on the collection and `PATCH` / `PUT` / `DELETE` on the item
     * each answering `405 {"error": "method_not_allowed"}`.
     *
     * 405 and not 404: the resource plainly exists — the same path answers GET — and a 404
     * would tell a caller the collection is absent when it is merely not writable. The verbs
     * are mounted EXPLICITLY. They cannot be left to Spring, and they cannot be routed
     * through this port's `@ExceptionHandler`: Spring signals an unmatched verb with
     * `HttpRequestMethodNotSupportedException`, which extends `ServletException` and so is
     * never caught by the `@ExceptionHandler(RuntimeException::class)` the writable
     * controller carries. What Spring answers unaided is a 405 with an EMPTY body — a fifth
     * body shape on a wire the other four ports spell one way.
     *
     * A SEPARATE assembly rather than `if (writable)` branches through [emit]. That method
     * carries the FR-035 present-key patch bind, `@autoSet` stamping, the FR-037 frozen-field
     * strip, DTO validation and constraint classification — none of which a projection can
     * ever run. What the two genuinely share (the sort surface, the filter pipeline, rowTo,
     * list, get) they share by calling the same emitters.
     *
     * The item verbs follow the item GET: a projection's identity is OPTIONAL (ADR-0028),
     * and a keyless one mounts no `/{id}` read, so it refuses only the collection verb
     * rather than advertising an address it never serves.
     */
    protected open fun emitReadOnly(entity: MetaObject, outRoot: Path, loader: MetaDataLoader) {
        val api = exposedApi()
        val (pkg, shortName) = PackageMapping.splitFqn(entity.name)
        val readObj = KotlinNaming.tableObjectName(shortName)
        val routeBase = KotlinNaming.controllerPath(entity)

        // ADR-0039: resolving — a projection's identity.primary typically EXTENDS the base
        // entity's, and an own-only read would silently drop GET /{id} from the controller.
        val primary = entity.getIdentities(true)
            .filterIsInstance<MetaIdentity>()
            .firstOrNull { it.isPrimary }
        val hasItem = RestSurfaceGate.hasItemRoute(entity)
        val pkFieldName = primary?.let { KotlinGenUtil.keyFields(entity, it).firstOrNull() } ?: DEFAULT_PK_FIELD
        val pkParamType = primaryKeyParamType(entity, pkFieldName)

        // #484: a report's credential column is not sortable (the order would leak the hidden value).
        val sortFields = entity.metaFields
            .filterNot { isNonScalarSurface(it) || KotlinGenUtil.isCredentialField(it) }
            .map { it.name }
            .filterNot { GeneratorUtil.isReport(entity) && it in KotlinGenUtil.reportCredentialNames(entity) }
        // FR-044: a report's int-backed enum column is typed by the enum of the entity it
        // reads (the class its table and data class use), so its filter arm compares through
        // that class. Empty for a projection, whose arms are unchanged.
        val reportEnums = KotlinGenUtil.reportEnumClasses(entity, loader, providedEnums)
        val scalarFields: List<ScalarFieldSpec> = entity.metaFields
            .filterNot { isNonScalarSurface(it) }
            .map {
                ScalarFieldSpec(
                    it.name, it.subType, columnElementType(it),
                    if (KotlinGenUtil.isIntBackedEnum(it)) reportEnums[it.name]?.canonicalName else null,
                )
            }
        val allowlistName = "${shortName}FilterAllowlist"
        // "report" or "projection", for generated prose only.
        val noun = KotlinNaming.readOnlyNoun(entity)

        // #484: a read-only row is redacted the same way. A report's credential columns are the ones derived
        // from a credential source field (the derived field itself carries no `view.password`).
        val creds = if (GeneratorUtil.isReport(entity)) KotlinGenUtil.reportCredentialNames(entity) else credentialNames(entity.metaFields)
        if (!GeneratorUtil.isReport(entity)) refuseSentSecrets(entity, creds)
        val w = KotlinWriter().packageName(pkg)
        // The same import set the writable controller emits, MINUS everything only a
        // write path reaches (insert / update / deleteWhere, the Jackson patch bind, the
        // Validator, DeleteMapping / RequestBody, and the constraint @ExceptionHandler).
        // Kept in the same order so a reader diffing the two files sees only the absences.
        w.use(ExposedImports.core(api, "Op"))
        w.use(ExposedImports.core(api, "SortOrder"))
        w.use(ExposedImports.core(api, "ResultRow"))
        // issue #390 (review fix): see emit()'s identical comment above.
        if (api == ExposedApi.V1) {
            for (op in v1FilterOperatorImports(scalarFields)) w.use(ExposedImports.core(api, op))
        } else {
            w.use("org.jetbrains.exposed.sql.SqlExpressionBuilder")
        }
        w.use(ExposedImports.core(api, "and"))
        w.use(ExposedImports.jdbc(api, "selectAll"))
        w.use(ExposedImports.transactions(api, "transaction"))
        if (creds.isNotEmpty()) w.use("com.fasterxml.jackson.databind.ObjectMapper")
        w.use("org.springframework.http.HttpStatus")
        w.use("org.springframework.http.ResponseEntity")
        if (guardRequired) w.use("org.springframework.web.bind.annotation.ExceptionHandler")
        w.use("org.springframework.web.bind.annotation.GetMapping")
        if (hasItem) {
            w.use("org.springframework.web.bind.annotation.PathVariable")
        }
        w.use("org.springframework.web.bind.annotation.PostMapping")
        w.use("org.springframework.web.bind.annotation.RequestMapping")
        if (hasItem) {
            w.use("org.springframework.web.bind.annotation.RequestMethod")
        }
        w.use("org.springframework.web.bind.annotation.RequestParam")
        w.use("org.springframework.web.bind.annotation.RestController")
        w.use("jakarta.servlet.http.HttpServletRequest")
        w.use("java.io.ByteArrayOutputStream")
        w.use("java.nio.charset.StandardCharsets")
        w.use("java.sql.Timestamp")
        if (scalarFields.any { it.elementType == "Instant" }) {
            w.use("java.time.Instant")
        }
        if (pkParamType == "UUID" || scalarFields.any { it.elementType == "UUID" }) {
            w.use("java.util.UUID")
        }
        // Pre-existing gap — see emit()'s identical comment above.
        if (scalarFields.any { it.elementType == "BigDecimal" }) {
            w.use("java.math.BigDecimal")
        }
        if (scalarFields.any { it.elementType == "URI" }) {
            w.use("java.net.URI")
        }
        if (scalarFields.any { it.elementType == "InetAddress" }) {
            w.use("java.net.InetAddress")
        }
        if (scalarFields.any { it.elementType == "Duration" }) {
            w.use("java.time.Duration")
        }
        if (scalarFields.any { needsStringCastDispatch(it.subType, it.elementType, it.intBackedEnumType) }) {
            w.use(ExposedImports.core(api, "TextColumnType"))
            w.use(ExposedImports.core(api, "castTo"))
        }
        w.use("java.time.LocalDate")
        w.use("java.time.LocalDateTime")
        w.use("java.time.LocalTime")
        w.use("java.time.format.DateTimeFormatter")
        w.blank()

        appendSortSurface(w, shortName, entity, sortFields)
        emitFilterPipeline(w, shortName, readObj, allowlistName, scalarFields)
        appendRowToMapper(w, shortName, entity, readObj)
        appendRedactor(w, shortName, creds, creds.isNotEmpty())

        val policyStem = policyStemOf(entity)
        val listPerm = if (guardRequired) CrudPermissions.permission(entity, CrudPermissions.VERB_LIST) else null
        val getPerm = if (guardRequired) CrudPermissions.permission(entity, CrudPermissions.VERB_GET) else null

        w.line("/**")
        w.commentLine(" * GENERATED — READ-ONLY REST controller for the ${shortName} $noun.")
        w.commentLine(" *")
        appendAuthDoc(w, routeBase, true, policyStem)
        w.commentLine(" */")
        w.line("@RestController")
        w.line("@RequestMapping(\"$routeBase\")")
        // No constructor at all when open and no credentials: nothing here binds a request body,
        // so injecting an ObjectMapper or a Validator would make a consumer wire unused beans.
        val ctorParams = buildList {
            if (creds.isNotEmpty()) add("private val objectMapper: ObjectMapper")
            if (guardRequired) {
                add("private val policy: ${policyStem}Policy<A>")
                add("private val actors: Actors<A>")
            }
        }
        val typeParam = if (guardRequired) "<A>" else ""
        if (ctorParams.isNotEmpty()) w.open("class ${shortName}Controller$typeParam(${ctorParams.joinToString(", ")}) {").blank()
        else w.open("class ${shortName}Controller {").blank()

        if (GeneratorUtil.isReport(entity)) {
            appendReportListHandler(w, shortName, readObj, sortFields, reportMaxRows(), reportExport(), creds, listPerm)
        } else {
            appendListHandler(w, shortName, readObj, sortFields, creds, listPerm)
        }
        if (hasItem) {
            appendGetHandler(w, shortName, readObj, pkFieldName, pkParamType, creds, getPerm)
        }

        w.line("@PostMapping")
        w.line("fun create(): ResponseEntity<Any> = methodNotAllowed()").blank()
        if (hasItem) {
            // One mapping for all three item verbs: the bodies are identical. Stacking
            // @PatchMapping + @PutMapping on one method does NOT register both in Spring
            // MVC (see emit()), so the method= list is the form that works. The path
            // variable is deliberately unbound — the row is never read.
            w.line("@RequestMapping(value = [\"/{id}\"], method = [RequestMethod.PATCH, RequestMethod.PUT, RequestMethod.DELETE])")
            w.line("fun rejectItemWrite(): ResponseEntity<Any> = methodNotAllowed()").blank()
        }
        // `message` is free prose and deliberately outside the asserted contract, so this
        // port spells it once rather than threading the verb through every handler.
        w.line("private fun methodNotAllowed(): ResponseEntity<Any> =")
        w.indented {
            w.open("ResponseEntity.status(HttpStatus.METHOD_NOT_ALLOWED).body(")
            w.open("mapOf(")
            w.line("\"error\" to \"method_not_allowed\",")
            w.line("\"message\" to \"writes are not supported on a $noun (read-only).\",")
            w.close(") as Any")
            w.close(")")
        }
        if (guardRequired) appendGuardHelpers(w)
        w.close("}")
        val source = w.toString()

        val outFile = outRoot.resolve(pkg.replace('.', '/'))
            .resolve(KotlinNaming.controllerName(shortName) + ".kt")
        GeneratedFileWriter.write(outFile, source)
    }

    // -----------------------------------------------------------------------
    // Emitters shared by the WRITABLE controller (emit) and the READ-ONLY one
    // (emitReadOnly). Extracted verbatim from emit(), split at exactly the points that
    // keep its output byte-identical — the snapshot fixtures under
    // src/test/resources/snapshots/ are the proof of that.
    //
    // A read-only projection serves the same list + get + sort + rowTo surface a table
    // entity does, and the F22 change must not be able to reword one of them and not the
    // other. emitTph() keeps its own copies: a TPH base's list and get are
    // DISCRIMINATOR-scoped, so they are not the same emitter wearing a flag.
    // -----------------------------------------------------------------------

    /** The file-level sort allowlist + declared-default map + `parse<Entity>Sort` helper. */
    private fun appendSortSurface(
        w: KotlinWriter, shortName: String, entity: MetaObject, sortFields: List<String>
    ) {
        // Sort allowlist — static set; unknown fields → 400. Emitted at file level so it
        // remains accessible to the handler functions without polluting the controller's
        // surface.
        w.line("/** GENERATED — sort allowlist for ${shortName} (cross-port API contract). */")
        w.open("private val ${shortName}SortAllowlist = setOf(")
        for (field in sortFields) {
            w.line("\"$field\",")
        }
        w.close(")").blank()
        appendSortDefaultOrders(w, shortName, entity, sortFields)

        // parseSort: returns (field, asc|desc) or null for malformed/disallowed input.
        // Returning null lets the handler emit the 400 envelope itself rather than
        // throwing — cleaner separation. Inlined per-entity so the allowlist closes
        // over the right set without a runtime parameter.
        w.open("private fun parse${shortName}Sort(raw: String): Pair<String, SortOrder>? {")
        w.line("val parts = raw.split(\":\", limit = 2)")
        w.line("val field = parts.getOrNull(0) ?: return null")
        w.line("if (field !in ${shortName}SortAllowlist) return null")
        // `?sort=field` with no `:order` takes the field's DECLARED @sortableDefaultOrder.
        // The "asc" fallback stays at the READ, one place per port.
        w.line("val dirRaw = parts.getOrNull(1)?.lowercase()")
        w.indented { w.line("?: ${shortName}SortDefaultOrder[field] ?: \"asc\"") }
        w.open("val dir = when (dirRaw) {")
        w.line("\"asc\" -> SortOrder.ASC_NULLS_LAST")
        w.line("\"desc\" -> SortOrder.DESC_NULLS_FIRST")
        w.line("else -> return null")
        w.close("}")
        w.line("return field to dir")
        w.close("}").blank()
    }

    /** `rowTo<Entity>` — an Exposed ResultRow mapped to the generated data class. */
    private fun appendRowToMapper(
        w: KotlinWriter, shortName: String, entity: MetaObject, readObj: String
    ) {
        // rowTo<Entity>: ResultRow → data class. Program D: a field.object value-object jsonb
        // column IS read here — the Exposed Column<VO> codec (the shared Jackson metaJsonbMapper)
        // already decodes the jsonb text to the VO record / List<VO>, so `row[Table.col]` yields
        // the typed value the data-class property expects. A dict-of-VO MapField is read the same
        // way (Map<String, VO>); a scalar-valued MapField stays skipped. The `field.string @dbColumnType=jsonb` open bag is a StringField, so it is
        // read here too (its column decodes to a kotlinx JsonElement).
        // #214: reads route to `readObj` (the view for a write-through entity), which carries the
        // DERIVED columns — so a derived scalar field (a StringField / etc.) maps here too.
        w.line("/** GENERATED — map an Exposed ResultRow to the ${shortName} data class. */")
        w.open("private fun rowTo${shortName}(row: ResultRow): ${shortName} = ${shortName}(")
        for (field in KotlinGenUtil.columnFields(entity)) {
            // A scalar-valued MapField (staged out) and a flattened object field (materialised as
            // per-subfield columns, no single `Table.<field>`) are skipped — the data class defaults them.
            if ((field is MapField && !isVoMapColumn(field)) || (field is ObjectField && !isJsonbObjectColumn(field))) continue
            // The column PROPERTY, which the table generator renames when the field name is a
            // member of Exposed's Table (`source` is declared `sourceColumn`). Identity otherwise.
            w.line("${field.name} = row[${readObj}.${KotlinNaming.safeColumnProperty(field.name, exposedApi())}],")
        }
        w.close(")").blank()
    }

    /** GET (list) — pagination + sort + withCount + the FR-009 filter operators. */
    private fun appendListHandler(
        w: KotlinWriter, shortName: String, readObj: String, sortFields: List<String>,
        creds: Collection<String> = emptyList(),
        permission: String? = null,
    ) {
        val api = exposedApi()
        // List handler — pagination + sort + withCount + FR-009 filter operators.
        //
        // The filter reads `request.queryString` raw rather than Spring's parameter map:
        // Tomcat drops a parameter holding a malformed escape, which silently unfiltered
        // the list (see parse<Entity>Filter).
        w.line("@GetMapping")
        w.open("fun list(")
        w.line("@RequestParam(required = false) limit: Int?,")
        w.line("@RequestParam(required = false) offset: Int?,")
        w.line("@RequestParam(required = false) sort: String?,")
        w.line("@RequestParam(required = false, name = \"withCount\") withCount: Int?,")
        w.line("request: HttpServletRequest,")
        reopenCheckedHandler(w, "ResponseEntity<Any>", permission)
        appendLimitGuard(w)
        w.line("// FR-009 filter operators — short-circuit 400 on invalid field/op/value.")
        w.line("val filterResult = parse${shortName}Filter(request.queryString)")
        w.open("if (filterResult.error != null) {")
        w.line("return ResponseEntity.badRequest().body(mapOf(\"error\" to filterResult.error, \"field\" to filterResult.field) as Any)")
        w.close("}")
        appendSortCheck(w, shortName, "ResponseEntity.badRequest().body(mapOf(\"error\" to \"invalid_sort\", \"field\" to sort.substringBefore(':')) as Any)")
        openTransactionBody(w)
        w.line("val whereOp = ${shortName}WhereOp(filterResult.predicates)")
        w.line("var q = if (whereOp != null) ${readObj}.selectAll().where { whereOp } else ${readObj}.selectAll()")
        appendOrderBy(w, readObj, shortName, sortFields)
        w.line("val total: Long = if (withCount == 1) q.count() else -1L")
        w.line("val effectiveLimit = limit ?: ${defaultLimit()}")
        w.line("val effectiveOffset = (offset ?: 0).toLong()")
        // issue #390: see the vanilla/TPH controllers' identical comment above.
        if (api == ExposedApi.V1) {
            w.line("val rows = q.limit(effectiveLimit).offset(effectiveOffset).map { ${wireRow(shortName, creds, "it")} }")
        } else {
            w.line("val rows = q.limit(effectiveLimit, effectiveOffset).map { ${wireRow(shortName, creds, "it")} }")
        }
        w.line("if (withCount == 1) ResponseEntity.ok(mapOf(\"rows\" to rows, \"total\" to total) as Any)")
        w.line("else ResponseEntity.ok(rows as Any)")
        closeCheckedHandler(w)
        w.blank()
    }

    /**
     * GET (list) of a report: every row up to the cap, refused above it. No page default and no
     * truncation; a request that would answer more than [maxRows] rows is
     * `400 {"error": "report_too_large", "maxRows": N}` before any body is written (when no `limit`
     * is sent the query reads one row past the cap). A bound that is not usable (limit below 1,
     * negative offset, not an integer) is `pagination.invalid_value`, the envelope the TypeScript
     * mounts use. The bounds arrive as text so this handler, not Spring, decides what a bad one answers.
     */
    private fun appendReportListHandler(
        w: KotlinWriter, shortName: String, readObj: String, sortFields: List<String>, maxRows: Int,
        export: Boolean, creds: Collection<String> = emptyList(),
        permission: String? = null,
    ) {
        val api = exposedApi()
        // With the export branch wired, no answer of the list route consults Accept (the selector
        // is ?format): every body carries an explicit application/json, which Spring honours
        // instead of negotiating against the request's Accept header. Without it the handler
        // is byte-identical to a project that never wired the feature.
        val bad = if (export) "jsonBadRequest(" else "ResponseEntity.badRequest().body("
        val okBody = if (export) "jsonOk(" else "ResponseEntity.ok("
        w.line("@GetMapping")
        w.open("fun list(")
        w.line("@RequestParam(required = false) limit: String?,")
        w.line("@RequestParam(required = false) offset: String?,")
        w.line("@RequestParam(required = false) sort: String?,")
        if (export) {
            // Text, not Int: an export request spells the flag "true" as well as "1", and this
            // handler, not Spring's conversion, decides what each answers.
            w.line("@RequestParam(required = false, name = \"withCount\") withCount: String?,")
            w.line("@RequestParam(required = false, name = \"format\") format: String?,")
        } else {
            w.line("@RequestParam(required = false, name = \"withCount\") withCount: Int?,")
        }
        w.line("request: HttpServletRequest,")
        if (export) {
            if (permission == null) {
                w.close("): ResponseEntity<Any> =")
                w.indented { w.line("if (format != null) export(format, limit, offset, sort, withCount, request)") }
                w.indented { w.line("else listRows(limit, offset, sort, withCount, request)") }.blank()
            } else {
                w.reopen("): ResponseEntity<Any> {")
                w.line("requirePermission(${KotlinWriter.str(permission)}, request)")
                w.line("return if (format != null) export(format, limit, offset, sort, withCount, request)")
                w.indented { w.line("else listRows(limit, offset, sort, withCount, request)") }
                w.close("}").blank()
            }
            w.open("private fun listRows(")
            w.line("limit: String?, offset: String?, sort: String?, withCount: String?, request: HttpServletRequest,")
            w.reopen("): ResponseEntity<Any> {")
        } else {
            reopenCheckedHandler(w, "ResponseEntity<Any>", permission)
        }
        val withCountOne = if (export) "withCount == \"1\"" else "withCount == 1"
        w.line("val maxRows = $maxRows")
        w.line("val tooLarge = ${bad}mapOf(\"error\" to \"report_too_large\", \"maxRows\" to maxRows) as Any)")
        w.line("var requestedLimit: Int? = null")
        w.open("if (limit != null) {")
        w.line("val n = limit.toLongOrNull()?.takeIf { it >= 1 }")
        w.indented { w.line("?: return ${bad}mapOf(\"error\" to \"pagination.invalid_value\", \"param\" to \"limit\", \"value\" to limit, \"expected\" to \"an integer from 1 to \$maxRows\") as Any)") }
        w.line("if (n > maxRows) return tooLarge")
        w.line("requestedLimit = n.toInt()")
        w.close("}")
        w.line("val effectiveOffset: Long = if (offset == null) 0L else offset.toLongOrNull()?.takeIf { it >= 0 }")
        w.indented { w.line("?: return ${bad}mapOf(\"error\" to \"pagination.invalid_value\", \"param\" to \"offset\", \"value\" to offset, \"expected\" to \"a non-negative integer (0 or more)\") as Any)") }
        w.line("val filterResult = parse${shortName}Filter(request.queryString)")
        w.open("if (filterResult.error != null) {")
        w.line("return ${bad}mapOf(\"error\" to filterResult.error, \"field\" to filterResult.field) as Any)")
        w.close("}")
        appendSortCheck(w, shortName, "${bad}mapOf(\"error\" to \"invalid_sort\", \"field\" to sort.substringBefore(':')) as Any)")
        openTransactionBody(w)
        w.line("val whereOp = ${shortName}WhereOp(filterResult.predicates)")
        w.line("var q = if (whereOp != null) ${readObj}.selectAll().where { whereOp } else ${readObj}.selectAll()")
        appendOrderBy(w, readObj, shortName, sortFields)
        w.line("val total: Long = if ($withCountOne) q.count() else -1L")
        w.line("val effectiveLimit = requestedLimit ?: (maxRows + 1)")
        if (api == ExposedApi.V1) {
            w.line("val rows = q.limit(effectiveLimit).offset(effectiveOffset).map { ${wireRow(shortName, creds, "it")} }")
        } else {
            w.line("val rows = q.limit(effectiveLimit, effectiveOffset).map { ${wireRow(shortName, creds, "it")} }")
        }
        w.line("if (requestedLimit == null && rows.size > maxRows) return@transaction tooLarge")
        w.line("if ($withCountOne) ${okBody}mapOf(\"rows\" to rows, \"total\" to total) as Any)")
        w.line("else ${okBody}rows as Any)")
        closeCheckedHandler(w)
        w.blank()
        if (export) appendReportExportHandler(w, shortName, readObj, sortFields, creds)
    }

    /**
     * `GET ?format=csv|json|xml` of a report, the `report-export` branch of the list route. The
     * same sort and filter parsing, allowlists and 400 envelopes as the list; the differences are
     * the cap and the body. An absent `limit` reads every row up to `<Report>Export.MAX_ROWS` (one
     * more row is read to tell the cap from more than the cap, and the answer is
     * `export_too_large` before a byte is written); an explicit `limit` above the cap is the same
     * refusal, and one within it pages. With a format the export cap governs and
     * `report_too_large` never answers. `withCount` is refused with CSV and XML; a JSON export with
     * `withCount=1` is the list route's `{ rows, total }` envelope. `Accept` is never read.
     */
    private fun appendReportExportHandler(
        w: KotlinWriter, shortName: String, readObj: String, sortFields: List<String>,
        creds: Collection<String> = emptyList(),
    ) {
        val api = exposedApi()
        val x = "${shortName}Export"
        w.open("private fun export(")
        w.line("format: String, limit: String?, offset: String?, sort: String?, withCount: String?, request: HttpServletRequest,")
        w.reopen("): ResponseEntity<Any> {")
        w.line("val maxRows = $x.MAX_ROWS")
        w.line("if (!$x.isFormat(format)) return jsonBadRequest($x.invalidFormat())")
        w.line("if (format != \"json\" && $x.isTruthy(withCount)) return jsonBadRequest($x.withCountRefused())")
        w.line("var requestedLimit: Int? = null")
        w.open("if (limit != null) {")
        w.line("val n = limit.toLongOrNull()?.takeIf { it >= 1 }")
        w.indented { w.line("?: return jsonBadRequest(mapOf(\"error\" to \"pagination.invalid_value\", \"param\" to \"limit\", \"value\" to limit, \"expected\" to \"an integer from 1 to \$maxRows\"))") }
        w.line("if (n > maxRows) return jsonBadRequest($x.tooLarge())")
        w.line("requestedLimit = n.toInt()")
        w.close("}")
        w.line("val effectiveOffset: Long = if (offset == null) 0L else offset.toLongOrNull()?.takeIf { it >= 0 }")
        w.indented { w.line("?: return jsonBadRequest(mapOf(\"error\" to \"pagination.invalid_value\", \"param\" to \"offset\", \"value\" to offset, \"expected\" to \"a non-negative integer (0 or more)\"))") }
        w.line("val filterResult = parse${shortName}Filter(request.queryString)")
        w.open("if (filterResult.error != null) {")
        w.line("return jsonBadRequest(mapOf(\"error\" to filterResult.error, \"field\" to filterResult.field))")
        w.close("}")
        appendSortCheck(w, shortName, "jsonBadRequest(mapOf(\"error\" to \"invalid_sort\", \"field\" to sort.substringBefore(':')))")
        openTransactionBody(w)
        w.line("val whereOp = ${shortName}WhereOp(filterResult.predicates)")
        w.line("var q = if (whereOp != null) ${readObj}.selectAll().where { whereOp } else ${readObj}.selectAll()")
        appendOrderBy(w, readObj, shortName, sortFields)
        w.line("val total: Long = if (withCount == \"1\") q.count() else -1L")
        w.line("val effectiveLimit = requestedLimit ?: (maxRows + 1)")
        if (api == ExposedApi.V1) {
            w.line("val rows = q.limit(effectiveLimit).offset(effectiveOffset).map { rowTo${shortName}(it) }")
        } else {
            w.line("val rows = q.limit(effectiveLimit, effectiveOffset).map { rowTo${shortName}(it) }")
        }
        w.line("if (requestedLimit == null && rows.size > maxRows) return@transaction jsonBadRequest($x.tooLarge())")
        // #484: csv and xml name no credential column (the export's own FIELDS); the json body drops the key.
        val jsonRows = if (creds.isEmpty()) "rows" else "rows.map { redact$shortName(objectMapper, it) }"
        w.line("val ok = ResponseEntity.ok()")
        w.indented {
            w.line(".header(\"Content-Disposition\", $x.contentDisposition(format))")
            w.line(".header(\"Content-Type\", $x.contentType(format))")
        }
        w.open("when (format) {")
        w.line("\"csv\" -> ok.body($x.csv(rows) as Any)")
        w.line("\"xml\" -> ok.body($x.xml(rows) as Any)")
        w.line("else -> if (withCount == \"1\") ok.body(mapOf(\"rows\" to $jsonRows, \"total\" to total) as Any) else ok.body($jsonRows as Any)")
        w.close("}")
        closeCheckedHandler(w)
        w.blank()
        w.line("private fun jsonBadRequest(body: Any): ResponseEntity<Any> =")
        w.indented { w.line("ResponseEntity.badRequest().contentType(org.springframework.http.MediaType.APPLICATION_JSON).body(body)") }.blank()
        w.line("private fun jsonOk(body: Any): ResponseEntity<Any> =")
        w.indented { w.line("ResponseEntity.ok().contentType(org.springframework.http.MediaType.APPLICATION_JSON).body(body)") }.blank()
    }

    /** GET /{id} — single row by primary key, 404 envelope on a miss. */
    private fun appendGetHandler(
        w: KotlinWriter, shortName: String, readObj: String, pkFieldName: String, pkParamType: String,
        creds: Collection<String> = emptyList(),
        permission: String? = null,
    ) {
        // GET /{id}
        val reqParam = if (permission != null) ", request: HttpServletRequest" else ""
        w.line("@GetMapping(\"/{id}\")")
        openTransactionHandler(w, "fun get(@PathVariable id: $pkParamType$reqParam): ResponseEntity<Any>", permission)
        w.line("val row = ${readObj}.selectAll().where { ${readObj}.${pkFieldName} eq id }.singleOrNull()")
        w.indented { w.line("?: return@transaction ResponseEntity.status(HttpStatus.NOT_FOUND).body(mapOf(\"error\" to \"not_found\") as Any)") }
        w.line("ResponseEntity.ok(${wireRow(shortName, creds, "row")} as Any)")
        closeTransactionHandler(w, permission)
        w.blank()
    }

    /** A single-field `identity.primary @generation: uuid` key — the one the create handler mints. */
    private fun uuidGeneratedPk(entity: MetaObject, pkFieldName: String): Boolean {
        val pk = entity.primaryIdentity ?: return false
        return pk.isUuid && pk.fields.singleOrNull() == pkFieldName
    }

    private companion object {
        /** Generator arg: the row cap of a served report's list route. */
        const val ARG_REPORT_MAX_ROWS = "reportMaxRows"

        /** The most rows a report list answers when no [ARG_REPORT_MAX_ROWS] is given. */
        const val DEFAULT_REPORT_MAX_ROWS = 10_000

        /** Default primary-key field name when the entity declares no identity.primary. */
        const val DEFAULT_PK_FIELD = "id"

        /** `@storage:flattened` on a field.object — the one storage mode the controller excludes
         *  (materialised as per-subfield columns, not a single jsonb `Table.<field>`). Cross-language
         *  @storage vocabulary; mirrors KotlinExposedTableGenerator's constant. */
        const val STORAGE_FLATTENED = "flattened"

        @JvmStatic
        val LOG = LoggerFactory.getLogger(KotlinSpringControllerGenerator::class.java)
    }

    // === MultiFileDirectGeneratorBase abstract-method stubs ====================
    override fun writeSingleFile(md: MetaObject, writer: GeneratorIOWriter<*>?) { /* unused */ }
    override fun <T : GeneratorIOWriter<*>?> getSingleWriter(
        loader: MetaDataLoader?, md: MetaObject?, pw: PrintWriter?
    ): T? = null
    override fun <T : GeneratorIOWriter<*>?> getFinalWriter(
        loader: MetaDataLoader?, out: OutputStream?
    ): T? = null
    override fun writeFinalFile(metadata: MutableCollection<MetaObject>?, writer: GeneratorIOWriter<*>?) { /* none */ }
    override fun getSingleOutputFilePath(md: MetaObject): String =
        PackageMapping.splitFqn(md.name).first.replace('.', '/')
    override fun getSingleOutputFilename(md: MetaObject): String =
        KotlinNaming.controllerName(PackageMapping.splitFqn(md.name).second) + ".kt"
}

/**
 * Emit the per-entity `<Entity>SortDefaultOrder` map the generated `parse<Entity>Sort` reads
 * for a `?sort=field` carrying no `:order`.
 *
 * Carries DECLARED orders only — a field with no `@sortableDefaultOrder` is absent and the
 * generated read supplies `"asc"`. That split matches the other four ports: one place per
 * port spells the fallback, so no port can drift by baking a different default into its map.
 *
 * ADR-0039: resolving accessor — `@sortableDefaultOrder` may be inherited via `extends`.
 */
private fun appendSortDefaultOrders(
    w: KotlinWriter,
    shortName: String,
    owner: MetaObject,
    sortFields: List<String>,
) {
    val declared = sortFields.mapNotNull { name ->
        val f = owner.metaFields.firstOrNull { it.name == name } ?: return@mapNotNull null
        if (!f.hasMetaAttr(MetaField.ATTR_SORTABLE_DEFAULT_ORDER)) return@mapNotNull null
        val v = f.getMetaAttr(MetaField.ATTR_SORTABLE_DEFAULT_ORDER).valueAsString
        if (v == "asc" || v == "desc") name to v else null
    }
    w.line("/** GENERATED — declared @sortableDefaultOrder per field for $shortName. */")
    // The type is STATED, not inferred. `mapOf()` with zero pairs leaves K and V with
    // nothing to resolve and Kotlin refuses to compile — and the common case is zero
    // pairs, because most models declare no @sortableDefaultOrder at all. A text-golden
    // snapshot cannot see this: it pins the emitted characters, and `mapOf(\n)` is a
    // perfectly ordinary-looking string. Only compiling the output catches it, which is
    // what the integration lane is for.
    w.open("private val ${shortName}SortDefaultOrder: Map<String, String> = mapOf(")
    for ((name, v) in declared) w.line("\"$name\" to \"$v\",")
    w.close(")").blank()
}

/**
 * Writes the `q = q.orderBy(...)` statement whose `when` resolves a sort FIELD NAME to its Exposed column.
 *
 * Deliberately NOT `$table.columns.first { it.name == field }`. Exposed's `Column.name` is
 * the PHYSICAL SQL identifier — `created_at` under the default snake_case strategy — while
 * the query string carries the METADATA field name, `createdAt`. Comparing the two threw
 * `NoSuchElementException: Collection contains no element matching the predicate` out of the
 * request handler, i.e. an HTTP 500 on `?sort=<field>` for every multi-word sortable field.
 * The api-contract corpus never caught it because its only sort scenario sorted on `name`,
 * a single word where both spellings coincide.
 *
 * The dispatch pairs each name with `$table.<prop>` using the SAME
 * [KotlinNaming.safeColumnProperty] the table generator uses to emit that property, so the
 * two cannot drift, and `@column` overrides need no special case — the reference is the
 * property itself, never a name string.
 *
 * The `else` arm is unreachable by construction: the sort allowlist `parse${shortName}Sort`
 * gates against is built from this same `sortFields` list. It throws rather than returning
 * `null` so a future divergence between the two surfaces a generator bug instead of
 * answering a valid request with a 400.
 */
private fun writeOrderBy(w: KotlinWriter, tableVar: String, shortName: String, sortFields: List<String>, api: ExposedApi) {
    if (sortFields.isEmpty()) {
        w.line("q = q.orderBy(error(\"$shortName has no sortable fields\") to dir)")
        return
    }
    w.block("q = q.orderBy(when (field) {", "} to dir)") {
        for (name in sortFields) w.line("\"$name\" -> $tableVar.${KotlinNaming.safeColumnProperty(name, api)}")
        w.line("else -> error(\"$shortName: sort field has no column (generator drift): \" + field)")
    }
}

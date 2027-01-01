package com.metaobjects.generator.kotlin

// Eject note (ADR-0034, JVM eject design): these siblings stay in
// com.metaobjects.generator.kotlin when this generator is copied out via
// `mvn metaobjects:eject` and its own package is renamed — an explicit import, not
// same-package bare-name resolution, is what keeps the ejected copy compiling.
import com.metaobjects.generator.kotlin.ExposedApi
import com.metaobjects.generator.util.GeneratorUtil
import com.metaobjects.generator.kotlin.ExposedImports
import com.metaobjects.generator.kotlin.Fr019SharedEnum
import com.metaobjects.generator.kotlin.KotlinGenUtil
import com.metaobjects.generator.kotlin.KotlinNaming
import com.metaobjects.generator.kotlin.KotlinRedaction
import com.metaobjects.generator.kotlin.KotlinTphPlan
import com.metaobjects.generator.kotlin.KotlinTypeMapper
import com.metaobjects.generator.kotlin.PackageMapping
import com.metaobjects.generator.kotlin.writer.KotlinClassName
import com.metaobjects.generator.kotlin.writer.KotlinWriter
import com.metaobjects.generator.writer.CodeWriter

import com.metaobjects.config.TimersSettings
import com.metaobjects.field.MapField
import com.metaobjects.field.MetaField
import com.metaobjects.field.ObjectField
import com.metaobjects.generator.GeneratorIOWriter
import com.metaobjects.generator.direct.MultiFileDirectGeneratorBase
import com.metaobjects.identity.MetaIdentity
import com.metaobjects.identity.SecondaryIdentity
import com.metaobjects.index.LookupIndex
import com.metaobjects.loader.MetaDataLoader
import com.metaobjects.`object`.AppendOnly
import com.metaobjects.`object`.MetaObject
import com.metaobjects.source.MetaSource
import java.io.OutputStream
import java.io.PrintWriter
import java.nio.file.Path
import java.nio.file.Paths
import org.slf4j.LoggerFactory
import com.metaobjects.generator.util.SentSecrets
import com.metaobjects.generator.util.TenancyRefusal
import com.metaobjects.generator.util.GeneratedFileWriter

/**
 * FR-035 Phase 2 — one `open class <Entity>RepositoryBase` per concrete writable entity: the
 * persistence seam #197 says Kotlin adopters have to hand-write. It carries the row-mapper plus a
 * CRUD + patch surface with Exposed bodies, so an adopter extends it (or wires it directly) instead
 * of re-implementing the column mapping by hand — which is exactly where dropped-column drift comes
 * from. Java already ships `SpringRepositoryGenerator` (an interface); this is its Kotlin peer, with
 * bodies.
 *
 * The class is deliberately NOT annotated `@Repository` (§8.2 of the FR-035 design): a consumer
 * subclass would then create an ambiguous second bean. It is a plain `open` persistence base;
 * controller delegation + `@ConditionalOnMissingBean` wiring is Phase 3 (the controller keeps its
 * own inline bodies for now).
 *
 * ## v1 method surface (mirrors Java's `SpringRepositoryGenerator`, with bodies)
 *  - `rowTo<Entity>(row): <Entity>` — ResultRow → data class (the mapper #197 says adopters lose).
 *  - `findById(id): <Entity>?`
 *  - `insert(dto): <Entity>` — branches on `identity.primary @generation`:
 *      * `increment` → skip the PK, capture the DB-assigned key, return the populated entity;
 *      * `uuid`      → CLIENT-generate `UUID.randomUUID()` and return it (deterministic + engine-
 *                     portable; the repo does not depend on the driver returning a server-DEFAULT
 *                     uuid via getGeneratedKeys, which no engine in this repo is proven to do);
 *      * `assigned`/absent → write the caller's PK.
 *    This also fixes in passing the "generator never reads @generation" gap noted in #197's
 *    re-verification — the controller unconditionally skips the PK; the repository branches.
 *  - `update(id, dto): <Entity>?` — full-row present-non-null merge (required written
 *    unconditionally; OPTIONAL fields null-guarded, matching the controller's PATCH fix — a guard on
 *    a non-null required prop would be an always-true `-Werror` warning).
 *  - `patch(id) { it[Table.col] = v }: <Entity>?` — the Exposed statement-lambda: touches only the
 *    named columns, and a renamed/dropped column is a COMPILE error, not a silently skipped write.
 *  - `delete(id): Boolean`
 *
 * ## Optional methods (each a generator arg, default `false`; off = the output is unchanged)
 *  - `emitFindAll` — `findAll(): List<Entity>`, every row, with no limit.
 *  - `emitIndexFinders` — one `findBy<Field>[And<Field>…]` per declared `identity.secondary`,
 *    `identity.reference` and `index.lookup`. A secondary identity is unique, so its finder answers
 *    `Entity?`; a partial one (`@where`) and every other key answer `List<Entity>`. An `@expr`
 *    index names no field, so it gets no finder.
 *  - `emitColumnWriter` — a public `writeColumns(stmt, dto)`, the counterpart of `rowTo<Entity>`,
 *    for a caller's own insert, batch insert or upsert. `insert` writes through it.
 *  - `emitTransactionHook` — a `protected open fun <T> inTransaction(block)` that every method runs
 *    in, so a subclass can set up each transaction in one place.
 *
 * ## Deferred to a Phase-2 follow-up (each SKIPPED with a log below):
 *   - `list`/`count` with the FR-009 filter + sort pipeline;
 *   - FR-018 M:N finders and ADR-0038 reverse finders;
 *   - the TPH polymorphic + per-subtype-scoped repository variant;
 *   - a read-only repository for `@kind: view` / `materializedView`;
 *   - composite (multi-field) primary keys.
 */
open class KotlinRepositoryGenerator : MultiFileDirectGeneratorBase<MetaObject>() {

    /**
     * Exposed output-API version (issue #390) — `0` (default) emits Exposed 0.x
     * (`org.jetbrains.exposed.sql.*`, byte-identical to every release before this arg
     * existed); `1` emits Exposed 1.x (`org.jetbrains.exposed.v1.*`). From the
     * `exposedApi` generator arg (`<args><exposedApi>1</exposedApi></args>` in the pom).
     */
    protected fun exposedApi(): ExposedApi = ExposedApi.parse(getArg(ExposedApi.ARG_EXPOSED_API))

    /**
     * Where a `@provided` enum's class lives (`providedEnumNamespace` / `providedEnumPackages`),
     * for a finder whose key is an enum — the same args every generator that types an enum takes.
     */
    private val providedEnums: Fr019SharedEnum.ProvidedEnumConfig
        get() = Fr019SharedEnum.ProvidedEnumConfig.fromArgs(args)

    private fun flag(arg: String): Boolean = (getArg(arg, "false") ?: "false").toBoolean()

    override fun getFilterClass(): Class<MetaObject> = MetaObject::class.java

    override fun execute(loader: MetaDataLoader) {
        TenancyRefusal.refuseDataAccess(this, loader)
        parseArgs()
        val outRoot = Paths.get(outDir.absolutePath)
        val timersOn = TimersSettings.of(loader.root).generate()

        for (entity in GeneratorUtil.ownMetaObjects(loader)) {
            if (!isSelected(entity)) continue
            if (entity.subType != MetaObject.SUBTYPE_ENTITY) continue
            if (KotlinGenUtil.isAbstractEntity(entity)) continue
            // TODO(FR-035 Phase 2): a TPH subtype folds into its base's table — the base's
            // repository would own the polymorphic + per-subtype-scoped surface (not built yet).
            if (KotlinTphPlan.isTphSubtype(entity)) continue
            // #214 FR-024 §7: a write-through entity read-view is writable (a table source), so it
            // GETS a repository — writes target the `<Short>Table`, reads (mapper / findById /
            // re-reads) route to the `<Short>View`. Detected order-independently (NEVER
            // firstRdbSource). A plain view/materializedView projection stays a Phase-2 read-only
            // follow-up (skipped below).
            val writeThrough = entity.isWriteThrough
            if (!writeThrough) {
                // ADR-0039: resolving source lookup (inherited source.rdb via extends).
                val sourceRdb = KotlinGenUtil.firstRdbSource(entity) ?: continue
                val kind = sourceRdb.effectiveKind
                if (kind != MetaSource.KIND_TABLE) {
                    // TODO(FR-035 Phase 2): view / materializedView → a read-only repository (mapper +
                    // finders only); storedProc/tableFunction are callables (no repository).
                    LOG.debug(
                        "skipping repository for {} — source.rdb @kind='{}' is not a writable table",
                        entity.name, kind
                    )
                    continue
                }
            }
            // TODO(FR-035 Phase 2): a TPH discriminator base needs the polymorphic + per-subtype
            // repository variant (mirroring the controller's emitTph). Not built yet.
            if (KotlinTphPlan.planFor(entity, loader) != null) {
                LOG.debug("skipping repository for {} — TPH base variant is a Phase-2 follow-up", entity.name)
                continue
            }

            val primary = entity.getIdentities(true)
                .filterIsInstance<MetaIdentity>()
                .firstOrNull { it.isPrimary }
            // TODO(FR-035 Phase 2): composite PKs need a by-id grammar (same v1 limit as the
            // controller). Skip until then rather than emit a wrong single-column by-id surface.
            if (primary != null && primary.fields.size > 1) {
                LOG.debug("skipping repository for {} — composite primary key (Phase-2 follow-up)", entity.name)
                continue
            }

            emit(entity, outRoot, primary, writeThrough, AppendOnly.isAppendOnly(entity, loader.root), timersOn)
        }
    }

    private fun emit(
        entity: MetaObject, outRoot: Path, primary: MetaIdentity?, writeThrough: Boolean, appendOnly: Boolean,
        timersOn: Boolean = false,
    ) {
        val api = exposedApi()
        val (pkg, shortName) = PackageMapping.splitFqn(entity.name)
        // #214: writes target the `<Short>Table` (the base's, for an extended object); reads (rowTo / findById / the post-insert +
        // post-update re-reads) route to the `<Short>View`. For a vanilla entity both are the
        // table object, so the emitted repository is byte-identical.
        val (tablePkg, writeObj) = KotlinNaming.writeTableObject(entity)
        val readObj = if (writeThrough) KotlinNaming.viewObjectName(shortName) else writeObj
        val repoName = KotlinNaming.repositoryBaseName(shortName)
        val pkFieldName = primary?.let { KotlinGenUtil.keyFields(entity, it).firstOrNull() } ?: DEFAULT_PK_FIELD
        val pkCol = KotlinNaming.safeColumnProperty(pkFieldName, api)
        fun colProp(name: String): String = KotlinNaming.safeColumnProperty(name, api)
        val pkParamType = primaryKeyParamType(entity, pkFieldName)

        // Scalar columns only — ObjectField / MapField carry a jsonb/flattened shape the mapper
        // does not handle in v1 (the controller's rowTo makes the same exclusion).
        // #214 read/write split: the READ set (rowTo, mapping the view row) carries ALL scalars
        // incl. derived; the WRITE set (insert / update / patch / @autoSet) EXCLUDES derived
        // fields — they have no column on the write table (computed by the view). Vanilla entity =
        // no derived fields, so the two sets are equal → byte-identical output.
        val readScalarFields = KotlinGenUtil.columnFields(entity).filter { it !is ObjectField && it !is MapField }
        val scalarFields = readScalarFields.filterNot { KotlinGenUtil.isDerivedField(it) }
        val hasUuidColumn = readScalarFields.any { columnElementType(it) == "UUID" }
        val uuidPk = primary?.isUuid == true
        val incrementPk = primary?.isIncrement == true

        // Issue #203: `@autoSet` timestamp columns are OWNED by the CRUD layer — the caller does
        // not supply them. onCreate columns are stamped once at insert (never rewritten); onUpdate
        // columns are stamped at every write (insert / update / patch). They are excluded from the
        // regular column loops and written by the shared `applyAutoSetColumns` helper instead.
        val autoSetFields = scalarFields.filter {
            it.name != pkFieldName && KotlinGenUtil.isAutoSetField(it)
        }
        val onCreateFields = autoSetFields.filter {
            KotlinGenUtil.autoSetPolicy(it) == KotlinGenUtil.AUTO_SET_ON_CREATE
        }
        val onUpdateFields = autoSetFields.filter {
            KotlinGenUtil.autoSetPolicy(it) == KotlinGenUtil.AUTO_SET_ON_UPDATE
        }
        val autoSetNames = autoSetFields.map { it.name }.toSet()
        val hasAutoSet = autoSetFields.isNotEmpty()
        val hasOnUpdate = onUpdateFields.isNotEmpty()

        val columnWriter = flag(ARG_EMIT_COLUMN_WRITER)
        val transactionHook = flag(ARG_EMIT_TRANSACTION_HOOK)
        val txn = if (transactionHook) "inTransaction" else "transaction"
        fun txnCall(op: String): String = if (timersOn) "timedTxn(${KotlinWriter.str(op)})" else txn
        val finders = if (flag(ARG_EMIT_INDEX_FINDERS)) indexFinders(entity, readScalarFields, pkFieldName) else emptyList()

        val w = KotlinWriter().packageName(pkg)
        if (tablePkg != pkg) w.use(if (tablePkg.isEmpty()) writeObj else "$tablePkg.$writeObj")

        // The caller-supplied columns: every writable one but the key and the @autoSet ones.
        fun callerColumns(stmt: String) {
            for (field in scalarFields) {
                if (field.name == pkFieldName) continue
                if (field.name in autoSetNames) continue
                w.line(KotlinGenUtil.insertColumnLine(stmt, writeObj, field, api))
            }
        }

        // A database error's text can quote the stored row, so a write to a table that holds a secret, and
        // a finder keyed on a credential, run inside `valueFree` (see [KotlinRedaction.writeValueFree]).
        val holdsSecret = SentSecrets.storedIn(entity)
        fun statements(redact: Boolean, body: () -> Unit) = if (redact) w.block("valueFree {") { body() } else body()

        // Emit the non-PK, non-autoSet ("regular") columns of an insert into the current block,
        // then (when present) the shared autoSet stamping. `preserve` == insertPreserving: write
        // the autoSet columns verbatim from the dto rather than stamping now().
        fun insertColumns(preserve: Boolean) {
            if (columnWriter) w.line("writeColumns(it, dto)") else callerColumns("it")
            if (hasAutoSet) {
                w.line("applyAutoSetColumns(it", if (preserve) ", dto, stampAutoSet = false" else "", ")")
            }
        }

        // The whole insert transaction body, branching on `identity.primary @generation`. Shared by
        // `insert` (preserve=false → stamp) and `insertPreserving` (preserve=true → verbatim) so the
        // PK/read-back logic has one definition.
        fun insertBody(preserve: Boolean) {
            // Writes target the write table; the by-PK read-back routes to the read object
            // (the view for a write-through entity) so the returned entity carries derived fields.
            // #214 cross-port notes: (D4) the re-read keys on the SINGLE primary key
            // ($pkFieldName) — a write-through entity with a composite PK is out of scope here
            // (this repository already skips composite-PK entities), matching the other ports'
            // single-PK re-read. (D1) the re-read uses `.single()` — it assumes the replica view
            // surfaces the just-written row, TRUE for a plain `@kind:view` (a live query over the
            // table). A `@kind:materializedView` (unrefreshed) or a filtered replica that does not
            // surface the row throws here; that is an unsupported write-through replica shape (the
            // data-oriented ports degrade to the table row instead) — a documented limitation.
            val readBack = "$readObj.selectAll().where { $readObj.$pkCol eq %s }.single().let(::rowTo$shortName)"
            if (uuidPk) w.line("val newId = UUID.randomUUID()")
            val knownKey = when {
                incrementPk -> null
                uuidPk -> "newId"
                else -> "dto.${KotlinNaming.propertyIdent(pkFieldName)}"
            }
            fun columns() {
                if (knownKey != null) w.line("it[$writeObj.$pkCol] = $knownKey")
                insertColumns(preserve)
            }
            if (writeThrough) {
                if (knownKey == null) w.block("val newId = $writeObj.insert {", "}[$writeObj.$pkCol]") { columns() }
                else w.block("$writeObj.insert {") { columns() }
                w.line(readBack.format(knownKey ?: "newId"))
                return
            }
            // PostgreSQL and SQLite — and MariaDB under Exposed 1.x — answer the stored row from
            // the INSERT itself, so an insert is one statement. Exposed's `resultedValues` is not
            // used: it holds the values the caller SENT, not the ones the column kept.
            w.block("val values: $writeObj.(InsertStatement<Number>) -> Unit = {") { columns() }
            w.line(ExposedImports.returningDialectComment(api))
            w.open("if (${ExposedImports.returningDialectCheck(api)}) {")
            w.line("$writeObj.insertReturning(body = values).single().let(::rowTo$shortName)")
            w.reopen("} else {")
            if (knownKey == null) w.line("val newId = $writeObj.insert(values)[$writeObj.$pkCol]")
            else w.line("$writeObj.insert(values)")
            w.line(readBack.format(knownKey ?: "newId"))
            w.close("}")
        }

        w.use(ExposedImports.core(api, "ResultRow"))
        // issue #390: under 1.x, SqlExpressionBuilder is gone from the operators'
        // perspective — eq/and/... are top-level imports and deleteWhere's lambda no
        // longer provides SqlExpressionBuilder as an implicit receiver (see [delete]).
        if (api == ExposedApi.V1) w.use(ExposedImports.core(api, "eq"))
        else if (!appendOnly) w.use(ExposedImports.core(api, "SqlExpressionBuilder"))
        if (!appendOnly) w.use(ExposedImports.jdbc(api, "deleteWhere"))
        w.use(ExposedImports.jdbc(api, "insert"))
        if (!writeThrough) {
            for (imp in ExposedImports.returningImports(api)) w.use(imp)
        }
        w.use(ExposedImports.jdbc(api, "selectAll"))
        // The @autoSet stamping helper writes through the common insert/update supertype.
        if (hasAutoSet || columnWriter) w.use(ExposedImports.statements(api, "UpdateBuilder"))
        if (finders.any { it.keys.size > 1 }) w.use(ExposedImports.core(api, "and"))
        if (!appendOnly) {
            w.use(ExposedImports.statements(api, "UpdateStatement"))
            w.use(ExposedImports.jdbc(api, "update"))
        }
        w.use(ExposedImports.transactions(api, "transaction"))
        if (timersOn) w.use("com.metaobjects.timers.CallTimers")
        // java.util.UUID surfaces when the PK is a client-generated uuid, or any column is uuid.
        if (uuidPk || hasUuidColumn) w.use("java.util.UUID")

        w.doc(
            "GENERATED — persistence repository base for $shortName. ${GeneratorUtil.EDIT_NOTE}",
            "",
            "`open` so a consumer can subclass and override; NOT `@Repository` (a subclass",
            "would create an ambiguous bean — wiring is the consumer's, per FR-035 §8.2).",
        )
        w.block("open class $repoName {") {
            // --- row-mapper (verbatim shape from the controller's rowTo) ---
            // Reads the READ object's row (the view for a write-through entity) and maps ALL scalar
            // fields incl. derived — the derived columns live only on the view.
            w.doc("Map an Exposed ResultRow to the $shortName data class.")
            w.block("open fun rowTo$shortName(row: ResultRow): $shortName = $shortName(", ")") {
                for (field in readScalarFields) {
                    w.line("${KotlinNaming.propertyIdent(field.name)} = row[$readObj.${colProp(field.name)}],")
                }
            }
            w.blank()

            if (columnWriter) {
                w.doc(
                    "Write the columns a caller supplies: the counterpart of [rowTo$shortName], for an insert,",
                    "batch insert or upsert of your own. The primary key" +
                        (if (hasAutoSet) " and the `@autoSet` columns are" else " is") + " not written here.",
                )
                w.block("open fun writeColumns(stmt: UpdateBuilder<*>, dto: $shortName) {") { callerColumns("stmt") }
                w.blank()
            }

            if (transactionHook) {
                w.doc(
                    "Every method runs its statements in here. Override it to set up each transaction in one",
                    "place (a session variable, a named database), and call `super.inTransaction`.",
                )
                w.line("protected open fun <T> inTransaction(block: () -> T): T = transaction { block() }")
                w.blank()
            }

            if (timersOn) {
                w.line("private fun <T> timedTxn(op: String, block: () -> T): T =")
                w.indented { w.line("CallTimers.timedLayer(${KotlinWriter.str(entity.name)}, op) { $txn { block() } }") }
                w.blank()
            }

            // --- findById ---
            w.doc("The $shortName with this primary key, or null.")
            w.block("open fun findById(id: $pkParamType): $shortName? = ${txnCall("findById")} {") {
                w.line("$readObj.selectAll().where { $readObj.$pkCol eq id }.singleOrNull()?.let(::rowTo$shortName)")
            }
            w.blank()

            if (flag(ARG_EMIT_FIND_ALL)) {
                w.doc("Every $shortName. There is no limit: use it for a table you know is small.")
                w.block("open fun findAll(): List<$shortName> = ${txnCall("findAll")} {") {
                    w.line("$readObj.selectAll().map(::rowTo$shortName)")
                }
                w.blank()
            }

            for (finder in finders) {
                val keys = finder.keys.joinToString(", ") { it.name }
                w.doc(if (finder.unique) "The $shortName with this $keys, or null." else "Every $shortName with this $keys.")
                val params = CodeWriter.list("(", finder.keys.map { "${KotlinNaming.propertyIdent(it.name)}: ${finderParamType(w, entity, it)}" }, ")")
                val result = if (finder.unique) "$shortName?" else "List<$shortName>"
                val where = finder.keys.joinToString(" and ") {
                    val eq = "$readObj.${colProp(it.name)} eq ${KotlinNaming.propertyIdent(it.name)}"
                    if (finder.keys.size > 1) "($eq)" else eq
                }
                w.block(listOf("open fun ${finder.name}", params, ": $result = ${txnCall(finder.name)} {")) {
                    statements(finder.keys.any { KotlinGenUtil.isCredentialField(it) }) {
                        w.line("$readObj.selectAll().where { $where }", if (finder.unique) ".singleOrNull()?.let" else ".map", "(::rowTo$shortName)")
                    }
                }
                w.blank()
            }

            // --- @autoSet stamping (issue #203) ---
            if (hasAutoSet) {
                w.text(
                    """
                    /**
                     * Write the `@autoSet` timestamp columns of $shortName into an insert/update builder
                     * (the CRUD layer owns them — the caller does not supply them). ONE column-list
                     * definition shared by insert / insertPreserving / update / patch:
                     *  - `stampAutoSet` — stamp `now()` (base CRUD) vs. write the [dto] value verbatim
                     *    (insertPreserving, for import/restore/replication that keep original timestamps);
                     *  - `includeOnCreate` — write the write-once onCreate columns (insert) or skip them
                     *    (update/patch never rewrite created_at — the latent lost-update bug otherwise).
                     * [dto] is only read on the verbatim path, so the stamping callers pass null.
                     * `now()` is keyed off each COLUMN's temporal type, so it generalizes beyond Instant.
                     */
                    """
                )
                val params = CodeWriter.list(
                    "(",
                    listOf(
                        "stmt: UpdateBuilder<*>", "dto: $shortName? = null",
                        "stampAutoSet: Boolean = true", "includeOnCreate: Boolean = true",
                    ),
                    ")",
                )
                w.block(listOf("protected open fun applyAutoSetColumns", params, " {")) {
                    if (onCreateFields.isNotEmpty()) {
                        w.block("if (includeOnCreate) {") {
                            for (field in onCreateFields) {
                                w.line("stmt[$writeObj.${colProp(field.name)}] = if (stampAutoSet) ${nowExpr(field)} else ${autoSetFromDto(field)}")
                            }
                        }
                    }
                    for (field in onUpdateFields) {
                        w.line("stmt[$writeObj.${colProp(field.name)}] = if (stampAutoSet) ${nowExpr(field)} else ${autoSetFromDto(field)}")
                    }
                }
                w.blank()
            }

            // --- insert (branches on @generation) ---
            // @autoSet columns are stamped now() by applyAutoSetColumns — a fresh row's onUpdate
            // column equals its onCreate column, and the dto's value for them is ignored (#203).
            w.doc("Insert a $shortName and return it with the persisted primary key.")
            w.block("open fun insert(dto: $shortName): $shortName = ${txnCall("insert")} {") { statements(holdsSecret) { insertBody(preserve = false) } }
            w.blank()

            // --- insertPreserving (escape hatch; only when the entity declares @autoSet fields) ---
            if (hasAutoSet) {
                w.doc(
                    "Insert a $shortName writing its `@autoSet` timestamp columns VERBATIM from the dto",
                    "instead of stamping `now()` — the import / restore / replication escape hatch that",
                    "must keep the original timestamps. Primary-key handling matches [insert].",
                )
                w.block("open fun insertPreserving(dto: $shortName): $shortName = ${txnCall("insertPreserving")} {") { statements(holdsSecret) { insertBody(preserve = true) } }
                w.blank()
            }

            if (!appendOnly) {
                // --- update (full-row, present-non-null) ---
                // @autoSet onUpdate columns are stamped now(); onCreate columns are SKIPPED entirely —
                // a full-row update never rewrites created_at from the dto's (possibly stale) value (#203).
                w.doc("Overwrite every column of the row (present-non-null merge). Null if no such row.")
                w.block("open fun update(id: $pkParamType, dto: $shortName): $shortName? = ${txnCall("update")} {") {
                    statements(holdsSecret) {
                        w.block("val n = $writeObj.update({ $writeObj.$pkCol eq id }) {") {
                            for (field in scalarFields) {
                                if (field.name == pkFieldName) continue
                                // @autoSet columns are owned by applyAutoSetColumns (onUpdate stamped, onCreate
                                // skipped) — never in the caller-value merge loop.
                                if (field.name in autoSetNames) continue
                                val col = "$writeObj.${colProp(field.name)}"
                                val prop = KotlinNaming.propertyIdent(field.name)
                                // Required fields are non-null in the DTO → write unconditionally (a null-guard would
                                // be an always-true `-Werror` warning). Optional fields are nullable → guard, so an
                                // absent value does not clobber the stored one. Matches the controller PATCH fix.
                                if (KotlinGenUtil.isRequiredField(field) && KotlinGenUtil.declaresDbDefault(field)) {
                                    w.line("dto.$prop?.let { value -> it[$col] = value }")
                                } else if (KotlinGenUtil.isRequiredField(field)) {
                                    w.line("it[$col] = dto.$prop")
                                } else {
                                    w.line("if (dto.$prop != null) it[$col] = dto.$prop")
                                }
                            }
                            if (hasOnUpdate) w.line("applyAutoSetColumns(it, includeOnCreate = false)")
                        }
                        w.line("if (n == 0) null else $readObj.selectAll().where { $readObj.$pkCol eq id }.single().let(::rowTo$shortName)")
                    }
                }
                w.blank()

                // --- patch (Exposed statement-lambda) ---
                val patchDoc = mutableListOf(
                    "Partial update — the block sets only the columns it names, e.g.",
                    "`repo.patch(id) { it[$writeObj.<col>] = value }`. A renamed or dropped column is a",
                    "COMPILE error, not a silently skipped write. Null if no such row.",
                )
                if (hasOnUpdate) {
                    patchDoc += "`@autoSet` onUpdate columns are stamped BEFORE the block runs, so a partial"
                    patchDoc += "update still bumps them even if the block does not name them (#203)."
                }
                w.doc(*patchDoc.toTypedArray())
                w.block("open fun patch(id: $pkParamType, block: $writeObj.(UpdateStatement) -> Unit): $shortName? = ${txnCall("patch")} {") {
                    statements(holdsSecret) {
                        if (hasOnUpdate) {
                            // Stamp onUpdate first, then let the caller's block win on any column it names.
                            w.block("val n = $writeObj.update({ $writeObj.$pkCol eq id }) {") {
                                w.line("applyAutoSetColumns(it, includeOnCreate = false)")
                                w.line("this.block(it)")
                            }
                        } else {
                            w.line("val n = $writeObj.update({ $writeObj.$pkCol eq id }, body = block)")
                        }
                        w.line("if (n == 0) null else $readObj.selectAll().where { $readObj.$pkCol eq id }.single().let(::rowTo$shortName)")
                    }
                }
                w.blank()

                // --- delete ---
                w.doc("Delete by primary key; true if a row was removed.")
                w.block("open fun delete(id: $pkParamType): Boolean = ${txnCall("delete")} {") {
                    statements(holdsSecret) {
                        if (api == ExposedApi.V1) {
                            // issue #390: under 1.x `eq` is a plain top-level import — deleteWhere's lambda
                            // no longer provides an implicit SqlExpressionBuilder receiver, so the `with(...)`
                            // wrapper 0.x needed is both unnecessary and unavailable (SqlExpressionBuilder
                            // is not imported in this file under V1 — see the import block above).
                            w.line("$writeObj.deleteWhere { $writeObj.$pkCol eq id } > 0")
                        } else {
                            // `eq` must resolve through SqlExpressionBuilder inside deleteWhere's receiver (same
                            // gotcha the controller documents — a bare `Table.pk eq id` is "Unresolved reference: eq").
                            w.line("$writeObj.deleteWhere { with(SqlExpressionBuilder) { $writeObj.$pkCol eq id } } > 0")
                        }
                    }
                }
            }
            if (holdsSecret) {
                w.blank()
                KotlinRedaction.writeValueFree(w, shortName)
            }
        }

        val outFile = outRoot.resolve(pkg.replace('.', '/')).resolve("$repoName.kt")
        GeneratedFileWriter.write(outFile, w.toString())
    }

    /**
     * The Kotlin simple-name type of [entity]'s PK route parameter — the PK FIELD's own type via
     * [KotlinTypeMapper.kotlinTypeName] (uuid → `UUID`, long → `Long`, …), so a by-id parameter
     * matches the Exposed `Column<T>` it is compared against. Falls back to `Long` (historical
     * default) when the field can't be resolved. Mirrors the controller's helper of the same name.
     */
    private fun primaryKeyParamType(entity: MetaObject, pkFieldName: String): String {
        val pkField = entity.metaFields.firstOrNull { it.name == pkFieldName } ?: return "Long"
        return runCatching { KotlinTypeMapper.kotlinTypeName(pkField) }
            .map { tn -> (tn as? com.metaobjects.generator.kotlin.writer.KotlinClassName)?.simpleName ?: tn.toString() }
            .getOrDefault("Long")
    }

    private fun columnElementType(field: com.metaobjects.field.MetaField<*>): String =
        KotlinTypeMapper.kotlinTypeName(field).let { tn ->
            (tn as? com.metaobjects.generator.kotlin.writer.KotlinClassName)?.simpleName ?: tn.toString()
        }

    /**
     * The `now()` expression for [field]'s temporal COLUMN type (issue #203) — keyed off the
     * column, not any parameter, so it generalizes across every temporal subtype: `field.timestamp`
     * (default) → `java.time.Instant.now()`, `@localTime` → `java.time.LocalDateTime.now()`,
     * `field.date` → `java.time.LocalDate.now()`, `field.time` → `java.time.LocalTime.now()`. Each of
     * those `java.time` types exposes a static `now()`. Fully-qualified so no import bookkeeping is
     * needed (the four types would otherwise collide on simple names across generated repositories).
     */
    private fun nowExpr(field: com.metaobjects.field.MetaField<*>): String {
        val tn = KotlinTypeMapper.kotlinTypeName(field)
        val fqn = (tn as? com.metaobjects.generator.kotlin.writer.KotlinClassName)?.canonicalName ?: tn.toString()
        return "$fqn.now()"
    }

    /**
     * The verbatim read of an `@autoSet` column. The data class makes every such property nullable
     * (a caller need not supply it), so one whose column is NOT NULL is checked here.
     */
    private fun autoSetFromDto(field: MetaField<*>): String {
        val prop = KotlinNaming.propertyIdent(field.name)
        return if (KotlinGenUtil.isRequiredField(field)) "requireNotNull(dto!!.$prop) { \"${field.name} is required\" }"
        else "dto!!.$prop"
    }

    private class IndexFinder(val name: String, val keys: List<MetaField<*>>, val unique: Boolean)

    /**
     * One finder per distinct key the model declares, in declaration order: the secondary identities,
     * then the references, then the lookup indexes. A key declared twice keeps the first, so a unique
     * key stays a single-row finder. Nothing is inferred from a leading part of a longer key.
     */
    private fun indexFinders(entity: MetaObject, columns: List<MetaField<*>>, pkFieldName: String): List<IndexFinder> {
        val byName = columns.filter { isFinderKey(it) }.associateBy { it.name }
        // ADR-0039: resolving reads — a key declared on an abstract base is this entity's too.
        val identities = entity.getIdentities(true).filterIsInstance<MetaIdentity>()
        val declared =
            identities.filter { it.isSecondary }.map { id ->
                Triple(id.name, KotlinGenUtil.keyFields(entity, id), !id.hasMetaAttr(SecondaryIdentity.ATTR_WHERE))
            } +
            identities.filter { it.isReference }.map { Triple(it.name, KotlinGenUtil.keyFields(entity, it), false) } +
            entity.getChildren(LookupIndex::class.java, true).map { Triple(it.name, it.fields, false) }
        val out = LinkedHashMap<String, IndexFinder>()
        for ((declaredName, names, unique) in declared) {
            // An `@expr` index has no fields; the primary key already has findById.
            if (names.isEmpty() || names == listOf(pkFieldName)) continue
            val keys = names.mapNotNull { byName[it] }
            val finderName = "findBy" + names.joinToString("And") { KotlinNaming.capitalizeFirst(it) }
            if (keys.size != names.size || finderName == "findById") {
                LOG.debug("no finder for {} of {} — {} is not one comparable column each", declaredName, entity.name, names)
                continue
            }
            out.putIfAbsent(finderName, IndexFinder(finderName, keys, unique))
        }
        return out.values.toList()
    }

    /** An array or an open JSON bag has a column, but not one that `=` finds a row by. */
    private fun isFinderKey(field: MetaField<*>): Boolean =
        !field.isArrayType && !KotlinTypeMapper.isJsonbOpenBag(field)

    /** The key's own type, as the generated table types its column; imported when it needs to be. */
    private fun finderParamType(w: KotlinWriter, entity: MetaObject, field: MetaField<*>): String {
        val type = KotlinTypeMapper.enumTypeName(field, entity, providedEnums) ?: KotlinTypeMapper.kotlinTypeName(field)
        return if (type is KotlinClassName) w.use(type.canonicalName) else type.toString()
    }

    private companion object {
        /** Generator arg, default false: `findAll()`. */
        const val ARG_EMIT_FIND_ALL = "emitFindAll"

        /** Generator arg, default false: a finder per declared key and lookup index. */
        const val ARG_EMIT_INDEX_FINDERS = "emitIndexFinders"

        /** Generator arg, default false: the public `writeColumns(stmt, dto)`. */
        const val ARG_EMIT_COLUMN_WRITER = "emitColumnWriter"

        /** Generator arg, default false: every method runs in an overridable `inTransaction`. */
        const val ARG_EMIT_TRANSACTION_HOOK = "emitTransactionHook"

        const val DEFAULT_PK_FIELD = "id"

        @JvmStatic
        val LOG = LoggerFactory.getLogger(KotlinRepositoryGenerator::class.java)
    }

    // === MultiFileDirectGeneratorBase abstract-method stubs (unused — emit() writes directly) ===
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
        KotlinNaming.repositoryBaseName(PackageMapping.splitFqn(md.name).second) + ".kt"
}

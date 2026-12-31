package com.metaobjects.generator.kotlin

// Eject note (ADR-0034, JVM eject design): these siblings stay in
// com.metaobjects.generator.kotlin when this generator is copied out via
// `mvn metaobjects:eject` and its own package is renamed — an explicit import, not
// same-package bare-name resolution, is what keeps the ejected copy compiling.
import com.metaobjects.generator.kotlin.ExposedApi
import com.metaobjects.generator.util.GeneratorUtil
import com.metaobjects.generator.kotlin.ExposedImports
import com.metaobjects.generator.kotlin.KotlinGenUtil
import com.metaobjects.generator.kotlin.KotlinNaming
import com.metaobjects.generator.kotlin.KotlinTypeMapper
import com.metaobjects.generator.kotlin.PackageMapping
import com.metaobjects.generator.kotlin.writer.KotlinWriter
import com.metaobjects.generator.writer.CodeWriter

import com.metaobjects.field.BooleanField
import com.metaobjects.field.CurrencyField
import com.metaobjects.field.DateField
import com.metaobjects.field.DoubleField
import com.metaobjects.field.EnumField
import com.metaobjects.field.IntegerField
import com.metaobjects.field.LongField
import com.metaobjects.field.MetaField
import com.metaobjects.field.StringField
import com.metaobjects.field.TimestampField
import com.metaobjects.field.UuidField
import com.metaobjects.generator.GeneratorException
import com.metaobjects.generator.GeneratorIOWriter
import com.metaobjects.generator.direct.MultiFileDirectGeneratorBase
import com.metaobjects.loader.MetaDataLoader
import com.metaobjects.`object`.MetaObject
import com.metaobjects.source.MetaSource
import com.metaobjects.source.RdbSource
import org.slf4j.LoggerFactory
import java.io.OutputStream
import java.io.PrintWriter
import java.nio.file.Files
import java.nio.file.Paths
import com.metaobjects.generator.util.TenancyRefusal
import com.metaobjects.generator.util.GeneratedFileWriter

/**
 * Generator: one Kotlin `object` per `object.entity` that has a `source.rdb` child with
 * `@kind="storedProc"`. The entity's fields describe BOTH the procedure's typed call
 * parameters AND its result-row shape:
 *
 * <ul>
 *   <li>Fields with `@param` (truthy boolean OR direction string `"in"` / `"out"` /
 *       `"inout"`) become typed parameters of the generated `call(...)` function,
 *       preserving authoring order.</li>
 *   <li>Fields WITHOUT `@param` become result-row columns mapped back to the
 *       companion entity data class via `rs.getX(<column>)` calls, where `<column>` is
 *       the field's PHYSICAL column — its `@column`, else its name through the project's
 *       column-naming strategy — exactly what every other generator in this port binds
 *       for the same field.</li>
 * </ul>
 *
 * <p>Emission shapes (chosen automatically per entity):
 * <ol>
 *   <li><b>Stub only</b> — entity has zero {@code field.*} children: emit only
 *       `PROC_NAME` plus the documented hand-write pattern (backward-compat with the
 *       Phase L stub generator).</li>
 *   <li><b>No-arg call</b> — entity has result-row fields but zero `@param` fields:
 *       emit `fun call(): List<Entity>` invoking `SELECT * FROM ${PROC_NAME}()`.</li>
 *   <li><b>Typed-param call</b> — entity has one or more `@param` fields: emit
 *       `fun call(p1: T1, p2: T2, ...): List<Entity>` invoking
 *       `SELECT * FROM ${PROC_NAME}(?, ?, ...)` with a typed Exposed
 *       parameter-binding list.</li>
 * </ol>
 *
 * <p>The procedure's physical name comes from ONE resolver — [RdbSource.getPhysicalName],
 * the FR-016 four-step rule (`@proc` for `@kind: storedProc` → legacy `@table` → the
 * source's structural `name` via snake_case → `pluralize(snake_case(entity))`) — the same
 * resolver `<Entity>Names.NAME` is built from. This generator used to carry a resolver of
 * its own that read a `@procName` attribute no provider registers (ADR-0018 lists that
 * spelling as rejected; a strict load refuses it as `ERR_UNKNOWN_ATTR`), skipped the
 * structural-name step, and fell back to the lowercased short name where the canonical
 * rule pluralizes — so the wrapper and the names artifact could name two different
 * procedures for one object. A name resolved twice is a name that can disagree with
 * itself; there is one now.
 *
 * <p>Args:
 * <ul>
 *   <li>{@code outputDir} (required): output directory root.</li>
 *   <li>{@code useNames} (optional, derived by the Maven mojo — see
 *       [com.metaobjects.generator.EmitsPhysicalNameConstants]): when the names artifact is
 *       in the run, `PROC_NAME` is initialised from `<Entity>Names.NAME` and each result
 *       column is read through `<Entity>Names.<MEMBER>_COLUMN`, so neither physical name
 *       is spelled a second time.</li>
 * </ul>
 *
 * <p>{@code columnNaming} is REMOVED (ADR-0058, 1.1.0) — the column a result row is read by
 * resolves from the loaded root now ([com.metaobjects.database.PhysicalNaming.of]), the SAME
 * rule [KotlinExposedTableGenerator] and [KotlinNamesGenerator] resolve.</p>
 */
open class KotlinStoredProcGenerator : MultiFileDirectGeneratorBase<MetaObject>() {

    /**
     * See [KotlinExposedTableGenerator.useNames] — same arg, same default, same reason for
     * the default: a PRESENCE guard for a direct programmatic call, never a divergence
     * guard. In a Maven run the mojo derives it from the suite.
     */
    protected fun useNames(): Boolean =
        (getArg(KotlinGenUtil.ARG_USE_NAMES, "false") ?: "false").toBoolean()

    /** See [KotlinExposedTableGenerator.exposedApi] — same arg, same default (issue #390). */
    protected fun exposedApi(): ExposedApi = ExposedApi.parse(getArg(ExposedApi.ARG_EXPOSED_API))

    override fun getFilterClass(): Class<MetaObject> = MetaObject::class.java

    override fun execute(loader: MetaDataLoader) {
        TenancyRefusal.refuseDataAccess(this, loader)
        parseArgs()
        // ADR-0058 — the pom generator arg is REMOVED; refuse by name.
        if (hasArg(KotlinGenUtil.ARG_COLUMN_NAMING)) {
            throw GeneratorException(com.metaobjects.database.ColumnNaming.removedConfigurationMessage(
                "the columnNaming generator arg in pom.xml", getArg(KotlinGenUtil.ARG_COLUMN_NAMING)))
        }
        val outRoot = Paths.get(outDir.absolutePath)

        for (entity in GeneratorUtil.ownMetaObjects(loader)) {
            if (!isSelected(entity)) continue
            // FR-024: a stored-proc binding is gated on the SOURCE @kind, not the object
            // subtype — a proc-backed object.projection (the post-B4b spelling) emits a
            // callable just like the legacy proc-backed entity did.
            if (entity.subType != MetaObject.SUBTYPE_ENTITY &&
                entity.subType != MetaObject.SUBTYPE_PROJECTION) continue
            // Abstract entities are inheritance scaffolding — never emit a stored-proc binding.
            if (KotlinGenUtil.isAbstractEntity(entity)) continue
            // R27 (Task 6): the role-scoped PRIMARY source, resolving through `extends`
            // (ADR-0039) — NOT firstRdbSource's role-blind first-DECLARED pick. This is
            // the SAME selector KotlinGenUtil.resolveObjectNames uses to build
            // <Entity>Names.NAME, so the name this wrapper binds and the constant it
            // references (when useNames) resolve from one source node.
            val sourceRdb = KotlinGenUtil.primaryRdbSource(entity) ?: continue
            if (sourceRdb.effectiveKind != MetaSource.KIND_STORED_PROC) continue
            emit(entity, sourceRdb, outRoot, loader)
        }
    }

    protected open fun emit(
        entity: MetaObject,
        sourceRdb: RdbSource,
        outRoot: java.nio.file.Path,
        // FR-015 — needed to resolve @parameterRef to its value object. Threaded in rather
        // than held as state, matching KotlinExposedTableGenerator's per-entity emit, which
        // takes the loader for the same reason.
        loader: MetaDataLoader,
    ) {
        val api = exposedApi()
        val (pkg, shortName) = PackageMapping.splitFqn(entity.name)
        val objectName = KotlinNaming.procObjectName(shortName)
        // FR-016: the ONE physical-name resolver (see the class doc). Empty only for a
        // synthetic source with no parent and no name — not a shape the loader produces —
        // and a wrapper around a procedure with no name is not worth emitting.
        val procName = sourceRdb.physicalName?.takeIf { it.isNotEmpty() }
            ?: throw GeneratorException(
                "${entity.name}: its storedProc source.rdb resolves no physical name; " +
                    "declare @proc on the source")

        // Task 6 — the procedure name is spelled ONCE per run: when the names generator is
        // in the run, PROC_NAME is initialised FROM the artifact's constant (a const val may
        // be initialised from another const val — the compiler folds it), and the KDoc names
        // the constant rather than restating the literal. The literal arm is the documented
        // fallback for a run without the names generator.
        //
        // The member is SOURCE_PRIMARY_PROC, not NAME. `<Entity>Names.NAME` now holds the
        // object's own metamodel name, and the physical name sits under the alias for the
        // source's @kind — which is the restructure's whole point here: one member used to
        // hold a table, a view AND a procedure depending on which object you had.
        val namesObject = if (useNames()) KotlinNaming.namesObjectName(shortName) else null
        // Built from the source node's own metamodel type + role and the metamodel's own
        // kind→alias map, never a literal "SOURCE_PRIMARY_PROC": the same two transforms
        // KotlinNamesGenerator declares the member with, so the reference and the
        // declaration cannot name two different members.
        val sourcePrefix =
            "${KotlinNaming.namesMember(sourceRdb.type)}_${KotlinNaming.namesMember(sourceRdb.role)}_"
        val procAlias = MetaSource.PHYSICAL_NAME_ATTR_BY_KIND[sourceRdb.effectiveKind]
            ?: throw GeneratorException(
                "${entity.name}: source.rdb @kind='${sourceRdb.effectiveKind}' carries no " +
                    "physical-name alias, so no constant names its procedure")
        // @schema qualifies the procedure exactly as it qualifies a table. A callable's
        // schema was dropped here for the same reason it was dropped from the table binding:
        // nothing read it. The name reaches the SQL, so an unqualified proc resolves through
        // the connection's search_path rather than through the model.
        val procSchema = sourceRdb.schema?.takeIf { it.isNotEmpty() }
        val procNameMember = namesObject?.let {
            "$it.$sourcePrefix${KotlinNaming.namesMember(procAlias)}"
        }
        val procNameExpr = when {
            procNameMember != null && procSchema != null ->
                "$namesObject.${sourcePrefix}SCHEMA + \".\" + $procNameMember"
            procNameMember != null -> procNameMember
            procSchema != null -> "\"$procSchema.$procName\""
            else -> "\"$procName\""
        }
        val procNameDoc = if (procNameMember != null)
            "the stored procedure named by `$procNameMember`"
        else "stored procedure `$procName`"

        // FR-015: the call-site arguments are the @parameterRef value object's fields, in
        // declaration order, and the entity's own fields are ALL result columns. This is the
        // REGISTERED cross-port contract — the same one TypeScript's callable-file and C#'s
        // CallableGenerator implement.
        //
        // It replaces a partition of the entity's own fields by an `@param` attribute that
        // this port invented and no provider registers. Under the sealed registry (ADR-0023)
        // no metadata carrying `@param` can load at all, so that predicate answered false for
        // every field of every loadable model and every wrapper this generator emitted was
        // silently zero-argument — while an adopter following the documented contract and
        // declaring @parameterRef got their arguments ignored. It survived because the tests
        // that would have caught it loaded LAX, which is fixed separately.
        val parameterRef = sourceRdb.takeIf { it.hasMetaAttr(RdbSource.ATTR_PARAMETER_REF) }
            ?.let { runCatching { it.getMetaAttr(RdbSource.ATTR_PARAMETER_REF).valueAsString }.getOrNull() }
            ?.takeIf { it.isNotEmpty() }
        val argsObject = com.metaobjects.loader.References.refTarget(sourceRdb, RdbSource.ATTR_PARAMETER_REF)
        if (parameterRef != null && argsObject == null) {
            LOG.warn(
                "KotlinStoredProcGenerator: callable \"{}\" @parameterRef \"{}\" did not " +
                    "resolve — emitting a zero-argument wrapper", entity.name, parameterRef,
            )
        }
        val params = argsObject?.metaFields?.toList() ?: emptyList()
        val resultFields = entity.metaFields.toList()

        // Backward-compat path: no fields at all → emit the documented stub.
        val source = if (resultFields.isEmpty() && params.isEmpty()) {
            renderStub(pkg, shortName, objectName, procNameExpr, procNameDoc, api)
        } else {
            renderCallObject(pkg, shortName, objectName, procNameExpr, procNameDoc, params, resultFields, api)
        }

        val outFile = outRoot.resolve(pkg.replace('.', '/')).resolve("$objectName.kt")
        GeneratedFileWriter.write(outFile, source)
    }

    /**
     * Render the Phase-L documented stub (entity carries metadata only — no fields):
     * just `PROC_NAME` plus a KDoc example showing the hand-write wrapper shape.
     *
     * [procNameExpr] is the Kotlin EXPRESSION `PROC_NAME` is initialised from — a quoted
     * literal, or `<Entity>Names.NAME` — and [procNameDoc] the phrase the KDoc uses for
     * it, so the doc names the constant when the code does.
     */
    protected open fun renderStub(
        pkg: String,
        shortName: String,
        objectName: String,
        procNameExpr: String,
        procNameDoc: String,
        exposedApi: ExposedApi = ExposedApi.V0,
    ): String {
        val w = KotlinWriter().packageName(pkg)
        // issue #390: `Transaction` is abstract under 1.x — the JDBC implementation (and the
        // receiver `transaction { }` actually hands the hand-write example below) is
        // `JdbcTransaction`. This import (and the KDoc's receiver type) is the only thing that
        // changes; the stub is otherwise a worked EXAMPLE in a comment, never compiled.
        val transactionReceiver = if (exposedApi == ExposedApi.V1) "JdbcTransaction" else "Transaction"
        w.use(ExposedImports.jdbc(exposedApi, transactionReceiver))
        // The KDoc carries a worked example; its indentation is the example's own.
        w.text(
            """
            /**
             * GENERATED — stub for $procNameDoc.
             *
             * The $shortName entity carries no field declarations, so the call signature
             * and row-mapping body are consumer-specific. Fill in the wrapper with your
             * procedure's parameter set:
             *
             * fun $transactionReceiver.call$shortName(/* params */): List<$shortName> {
             *     val results = mutableListOf<$shortName>()
             *     exec("SELECT * FROM ${'$'}{$objectName.PROC_NAME}(?)") { rs ->
             *         while (rs.next()) results.add($shortName(/* map fields */))
             *     }
             *     return results
             * }
             */
            """
        )
        w.block("object $objectName {") {
            w.line("const val PROC_NAME = $procNameExpr")
        }
        return w.toString()
    }

    /**
     * Render the upgraded `<Entity>Proc` object with a real `call(...)` function:
     * typed parameters (from `@param` fields, in authoring order) and a result-row
     * loop that maps each `ResultSet` column back into the companion entity data class.
     * See [renderStub] for [procNameExpr] / [procNameDoc].
     */
    protected open fun renderCallObject(
        pkg: String,
        shortName: String,
        objectName: String,
        procNameExpr: String,
        procNameDoc: String,
        params: List<MetaField<*>>,
        resultFields: List<MetaField<*>>,
        exposedApi: ExposedApi = ExposedApi.V0,
    ): String {
        val w = KotlinWriter().packageName(pkg)
        // issue #390: `Transaction` is unused in the emitted body below (only the top-level
        // `transaction { }` function is called) — kept as-is for V0 byte-identity; under V1 it
        // becomes `JdbcTransaction`, the concrete type `transaction { }` actually hands the
        // block (`Transaction` itself is abstract in 1.x).
        val transactionType = if (exposedApi == ExposedApi.V1) "JdbcTransaction" else "Transaction"
        w.use(ExposedImports.jdbc(exposedApi, transactionType))
        w.use(ExposedImports.transactions(exposedApi, "transaction"))

        w.doc("GENERATED — wrapper for $procNameDoc.")
        w.block("object $objectName {") {
            w.line("const val PROC_NAME = $procNameExpr")
            w.blank()
            w.doc("Call the procedure and map result rows into [$shortName].")
            val paramSig = params.joinToString(", ") { f -> "${KotlinNaming.propertyIdent(f.name)}: ${kotlinParamTypeFqn(f)}" }
            w.block("fun call($paramSig): List<$shortName> = transaction {") {
                w.line("val results = mutableListOf<$shortName>()")
                // SQL + placeholder list — empty parens when no params.
                val placeholders = params.joinToString(", ") { "?" }
                val sql = "\"SELECT * FROM \${PROC_NAME}($placeholders)\""
                // No-arg path: omit the bindings list entirely; Exposed's `exec(stmt, body)` is fine.
                val exec: Any = if (params.isEmpty()) "exec($sql)"
                else CodeWriter.list(
                    "exec($sql, listOf(",
                    params.map { p -> "${exposedColumnTypeCtor(p, exposedApi)} to ${KotlinNaming.propertyIdent(p.name)}" },
                    "))",
                )
                w.block(listOf(exec, " { rs ->")) {
                    w.block("while (rs.next()) {") {
                        if (resultFields.isEmpty()) {
                            // Edge case: every field is a @param. Emit a no-arg ctor invocation;
                            // if the data class requires arguments this will fail to compile and the
                            // author can adjust their metadata. Per spec, we still produce a typed call.
                            w.line("results.add($shortName())")
                        } else {
                            w.line(
                                CodeWriter.list(
                                    "results.add($shortName(",
                                    resultFields.map { rf -> "${KotlinNaming.propertyIdent(rf.name)} = ${rsGetterCall(rf, columnExpr(shortName, rf))}" },
                                    "))",
                                ),
                            )
                        }
                    }
                }
                w.line("results")
            }
        }
        return w.toString()
    }

    /**
     * The column-name EXPRESSION a result-row getter reads by: `<Entity>Names.<MEMBER>_COLUMN`
     * when the names artifact is in the run, else the quoted PHYSICAL column literal —
     * [KotlinGenUtil.resolveColumnName] through the same strategy arg the names artifact is
     * built with, so the two arms name the same column.
     *
     * The same rule as [KotlinExposedTableGenerator.ownColumnExpr]: a result field IS a field
     * of this entity (the proc-backed projection), so its constant lives on this entity's own
     * artifact; the reference and the value it stands for derive from one shared transform
     * ([KotlinNaming.namesMember]).
     */
    private fun columnExpr(shortName: String, field: MetaField<*>): String =
        if (useNames())
            "${KotlinNaming.namesObjectName(shortName)}.${KotlinNaming.namesMember(field.name)}_COLUMN"
        else "\"${KotlinGenUtil.resolveColumnName(field)}\""

    /**
     * Fully qualified Kotlin parameter type for a call-parameter field. Uses the
     * same semantic mapping as [KotlinTypeMapper.kotlinTypeName] but emitted as a
     * source-level type reference (no KotlinPoet imports). Date / Instant / UUID
     * are rendered as fully qualified names so the generated source compiles
     * without additional imports.
     */
    private fun kotlinParamTypeFqn(field: MetaField<*>): String = when (field) {
        is StringField    -> "String"
        is IntegerField   -> "Int"
        is LongField      -> "Long"
        is DoubleField    -> "Double"
        is BooleanField   -> "Boolean"
        is DateField      -> "java.time.LocalDate"
        is TimestampField -> "java.time.Instant"
        is CurrencyField  -> "Long"
        is EnumField      -> "String"
        is UuidField      -> "java.util.UUID"
        else -> throw IllegalArgumentException(
            "unsupported Kotlin param type mapping for ${field::class.simpleName} '${field.name}'"
        )
    }

    /**
     * Exposed `ColumnType` constructor expression for a call-parameter field.
     * Emitted fully qualified so generated source compiles without imports.
     * Mirrors the [KotlinTypeMapper.exposedColumnSpec] vocabulary at the
     * column-type-class level (one rung above the column-builder factory).
     */
    private fun exposedColumnTypeCtor(field: MetaField<*>, exposedApi: ExposedApi): String = when (field) {
        is StringField    -> "${ExposedImports.core(exposedApi, "VarCharColumnType")}(255)"
        is IntegerField   -> "${ExposedImports.core(exposedApi, "IntegerColumnType")}()"
        is LongField      -> "${ExposedImports.core(exposedApi, "LongColumnType")}()"
        is DoubleField    -> "${ExposedImports.core(exposedApi, "DoubleColumnType")}()"
        is BooleanField   -> "${ExposedImports.core(exposedApi, "BooleanColumnType")}()"
        is DateField      -> "${ExposedImports.javatime(exposedApi, "JavaLocalDateColumnType")}()"
        is TimestampField -> "${ExposedImports.javatime(exposedApi, "JavaInstantColumnType")}()"
        is CurrencyField  -> "${ExposedImports.core(exposedApi, "LongColumnType")}()"
        is EnumField      -> KotlinTypeMapper.enumVarcharLength(field)
            ?.let { "${ExposedImports.core(exposedApi, "VarCharColumnType")}($it)" }
            ?: "${ExposedImports.core(exposedApi, "TextColumnType")}()"
        // issue #390: java.util.UUID columns MUST use the core.java UUIDColumnType under 1.x —
        // bare core.UUIDColumnType (if it even existed there) would be the kotlin.uuid.Uuid
        // binding the 0.x name no longer provides; see KotlinTypeMapper's [UuidField] branches.
        is UuidField      ->
            if (exposedApi == ExposedApi.V1) "${ExposedImports.javaUuid("UUIDColumnType")}()"
            else "${ExposedImports.core(exposedApi, "UUIDColumnType")}()"
        else -> throw IllegalArgumentException(
            "unsupported Exposed ColumnType for param ${field::class.simpleName} '${field.name}'"
        )
    }

    /**
     * `ResultSet` getter expression for a result-row field. [colExpr] is the column-name
     * EXPRESSION the getter reads by — see [columnExpr] — the field's PHYSICAL column, so
     * the wrapper asks the result set for the column the procedure actually returns.
     *
     * This used to pass the field's LOGICAL name and document "AS-alias handling" as the
     * consumer's job when the two diverged: a wrapper that asked for `totalCents` on a
     * procedure returning `total_cents` failed at runtime, while the names artifact carried
     * the real column and nothing read it.
     */
    private fun rsGetterCall(field: MetaField<*>, colExpr: String): String = when (field) {
        is StringField    -> "rs.getString($colExpr)"
        is IntegerField   -> "rs.getInt($colExpr)"
        is LongField      -> "rs.getLong($colExpr)"
        is DoubleField    -> "rs.getDouble($colExpr)"
        is BooleanField   -> "rs.getBoolean($colExpr)"
        is DateField      -> "rs.getDate($colExpr).toLocalDate()"
        is TimestampField -> "rs.getTimestamp($colExpr).toInstant()"
        is CurrencyField  -> "rs.getLong($colExpr)"
        is EnumField      -> "rs.getString($colExpr)"
        is UuidField      -> "rs.getObject($colExpr, java.util.UUID::class.java)"
        else -> throw IllegalArgumentException(
            "unsupported ResultSet getter for ${field::class.simpleName} '${field.name}'"
        )
    }

    private companion object {
        val LOG = LoggerFactory.getLogger(KotlinStoredProcGenerator::class.java)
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
        PackageMapping.splitFqn(md.name).second + "Proc.kt"
}

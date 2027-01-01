package com.metaobjects.generator.kotlin

// Eject note (ADR-0034, JVM eject design): these siblings stay in
// com.metaobjects.generator.kotlin when this generator is copied out via
// `mvn metaobjects:eject` and its own package is renamed — an explicit import, not
// same-package bare-name resolution, is what keeps the ejected copy compiling.
import com.metaobjects.generator.kotlin.KotlinGenUtil
import com.metaobjects.generator.kotlin.KotlinNaming
import com.metaobjects.generator.kotlin.KotlinTphPlan
import com.metaobjects.generator.kotlin.PackageMapping
import com.metaobjects.generator.kotlin.writer.KotlinWriter
import com.metaobjects.generator.kotlin.writer.KotlinClassName
import com.metaobjects.generator.kotlin.KotlinListQueryEmitter
import com.metaobjects.generator.kotlin.KotlinTypeMapper

import com.metaobjects.field.BooleanField
import com.metaobjects.field.CurrencyField
import com.metaobjects.field.DateField
import com.metaobjects.field.DecimalField
import com.metaobjects.field.DoubleField
import com.metaobjects.field.DurationField
import com.metaobjects.field.EnumField
import com.metaobjects.field.FloatField
import com.metaobjects.field.IntegerField
import com.metaobjects.field.LongField
import com.metaobjects.field.TimeField
import com.metaobjects.field.TimestampField
import com.metaobjects.field.UuidField

import com.metaobjects.field.MetaField
import com.metaobjects.field.MapField
import com.metaobjects.field.ObjectField
import com.metaobjects.generator.GeneratorIOWriter
import com.metaobjects.generator.direct.MultiFileDirectGeneratorBase
import com.metaobjects.loader.MetaDataLoader
import com.metaobjects.`object`.MetaObject
import com.metaobjects.source.MetaSource
import com.metaobjects.source.RdbSource
import java.io.OutputStream
import java.io.PrintWriter
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.Paths
import com.metaobjects.generator.util.RestSurfaceGate
import com.metaobjects.generator.util.GeneratedFileWriter

/**
 * Generator: one `<Entity>FilterAllowlist.kt` per writable `object.entity`
 * (`source.rdb @kind="table"`) that emits a Kotlin `object` containing the
 * per-entity FR-009 filter allowlist (the set of filterable field names plus
 * the operator vocabulary permitted per field, gated by field subtype).
 *
 * <p>Authoring contract: only fields with `@filterable: true` appear in the
 * allowlist. If no field is marked filterable the file is still emitted (with
 * empty constants) so the generated controller can unconditionally delegate
 * to it without conditional codegen branching.</p>
 *
 * <p>Operators-per-subtype mapping (FR-009 §5, identical across ports):
 * <ul>
 *   <li>`string` / `enum` → `eq, ne, in, like, isNull`</li>
 *   <li>`uuid` → `eq, ne, in, isNull` (no `like` — not a substring type, no ordering)</li>
 *   <li>`int / long / float / double / decimal / currency / date / timestamp / time`
 *       → `eq, ne, gt, gte, lt, lte, in, isNull`</li>
 *   <li>`boolean` → `eq, isNull`</li>
 * </ul>
 *
 * <p>{@link ObjectField} children are skipped — they have no SQL column
 * surface that filters can target.</p>
 *
 * <p>Mirrors the Java sibling `SpringFilterAllowlistGenerator` so the
 * authoring contract + emitted shape stay aligned across the JVM ports.</p>
 *
 * <p>Args:
 * <ul>
 *   <li>`outputDir` (required): output directory root.</li>
 * </ul>
 */
open class KotlinFilterAllowlistGenerator : MultiFileDirectGeneratorBase<MetaObject>() {

    override fun getFilterClass(): Class<MetaObject> = MetaObject::class.java

    override fun execute(loader: MetaDataLoader) {
        parseArgs()
        val outRoot = Paths.get(outDir.absolutePath)
        val emitted = mutableListOf<MetaObject>()
        val textSortCasePackages = mutableSetOf<String>()
        val modelNamePackages = mutableSetOf<String>()
        for (declared in loader.metaObjects) {
            if (!isSelected(declared)) continue
            // FR-044: a served report filters on its DERIVED fields, so its allowlist is built
            // from its read model (which marks every banded derived field @filterable). Any
            // other report maps to null and gets no allowlist; a non-report is itself.
            val entity = RestSurfaceGate.restShapeOf(declared) ?: continue
            // FR-017 TPH: a discriminator subtype folds into its base — the base's allowlist
            // (unioned across subtype columns via isTphBase) is the only one the polymorphic
            // controller uses; a per-subtype allowlist is dead. Mirror the controller/table skip.
            if (KotlinTphPlan.isTphSubtype(entity)) continue
            if (!RestSurfaceGate.emitsRestSurface(entity) && !RestSurfaceGate.isSourcelessEntity(entity)) continue
            emitted.add(entity)
            if (RestSurfaceGate.declaredEntityTextSortCases(entity).isNotEmpty()) {
                textSortCasePackages.add(PackageMapping.splitFqn(entity.name).first)
            }
            if (RestSurfaceGate.renames(entity) || RestSurfaceGate.hierarchyRenames(entity, loader)) {
                modelNamePackages.add(PackageMapping.splitFqn(entity.name).first)
            }
        }
        val writtenPackages = mutableSetOf<String>()
        for (entity in emitted) {
            val pkg = PackageMapping.splitFqn(entity.name).first
            emit(entity, outRoot, loader, pkg in textSortCasePackages, pkg in modelNamePackages)
            writtenPackages.add(pkg)
        }
    }

    protected open fun emit(entity: MetaObject, outRoot: Path, loader: MetaDataLoader) {
        emit(
            entity, outRoot, loader, RestSurfaceGate.declaredEntityTextSortCases(entity).isNotEmpty(),
            RestSurfaceGate.renames(entity) || RestSurfaceGate.hierarchyRenames(entity, loader),
        )
    }

    /**
     * @param packageHasModelNames a model of this package has a field with another name in the JSON
     *        (`@jsonName`), so the package's parser changes each query word to the model name.
     */
    protected open fun emit(
        entity: MetaObject, outRoot: Path, loader: MetaDataLoader, packageHasTextSortCase: Boolean, packageHasModelNames: Boolean,
    ) {
        val (pkg, shortName) = PackageMapping.splitFqn(entity.name)
        val className = KotlinNaming.filterAllowlistName(shortName)

        // FR-017 TPH: a discriminator base's allowlist unions its subtype-only filterable columns
        // and keeps the discriminator, so `GET /<base>?filter[<disc>][in]=A,B` narrows the
        // polymorphic list (FR-017 "Filter allowlists"; TS, C# and Python admit it too). Decimal
        // columns are admitted like any other: their wire form is one rule in every port (ADR-0019
        // Amendment 1), so the old exclusion no longer has a reason.
        //
        // The per-subtype routes admit the same @filterable fields, so `/<base>/<seg>` also accepts the
        // discriminator (AND'd with the route's own, a no-op or an empty list) and another
        // subtype's columns (an empty list). FR-017 gives each subtype its own allowlist that
        // rejects both; only TypeScript emits that. Answers stay truthful either way, so it is
        // left to an adopter who wants the 400 to own this generator: subclass it and name the
        // subclass in the Maven plugin's `<generator><classname>`. The unmarked request keys are
        // each route's own, so a subtype route that differs from the base gets its own RULES.
        val tphBase = KotlinTphPlan.isTphBase(entity, loader)
        // ADR-0039: resolving field lists (a field may be inherited via extends).
        // A subtype may give a field its own JSON name: the base list then knows every word that means
        // one field in the whole hierarchy, and refuses the others with the route to ask instead.
        val ownWords = tphBase && RestSurfaceGate.hierarchyRenames(entity, loader)
        val unclear = if (ownWords) RestSurfaceGate.unclearWords(entity, loader) else emptyMap()
        val fields: List<MetaField<*>> =
            if (ownWords) (entity.metaFields + KotlinTphPlan.everySubtypeField(entity, loader))
                .distinctBy { it.name to KotlinNaming.fieldNamesOf(it).json }
                .filterNot { KotlinNaming.fieldNamesOf(it).json in unclear }
            else if (tphBase) entity.metaFields + KotlinTphPlan.collectSubtypeFields(entity, loader)
            else entity.metaFields.toList()
        val credentials: Set<String> = when {
            tphBase -> KotlinTphPlan.hierarchyCredentialNames(entity, loader)
            else -> fields.filter { KotlinGenUtil.isCredentialField(it) }.map { it.name }.toSet() +
                if (com.metaobjects.generator.util.GeneratorUtil.isReport(entity)) KotlinGenUtil.reportCredentialNames(entity) else emptyList()
        }
        fun sentNames(of: List<MetaField<*>>): List<String> =
            of.filterNot { it.name in credentials }.map { KotlinNaming.fieldNamesOf(it).json }.distinct()
        fun routeOps(route: MetaObject): Map<String, Set<String>> {
            val requestKeys = RestSurfaceGate.requestKeyFieldNames(route, loader)
            return if (tphBase) computeFilterableOps(fields, credentials, requestKeys)
            else computeFilterableOps(route, requestKeys)
        }
        val opsByField = routeOps(entity)
        val routeOpsBySuffix = linkedMapOf<String, Map<String, Set<String>>>()
        val subtypeWords = linkedMapOf<String, RouteWords>()
        if (tphBase) {
            KotlinTphPlan.planFor(entity, loader)?.subtypes?.forEach { st ->
                val suffix = RestSurfaceGate.routeRulesSuffix(entity, st.entity, st.value, loader)
                if (ownWords) {
                    val own = st.entity.metaFields.toList()
                    subtypeWords[suffix] = RouteWords(
                        computeFilterableOps(own, credentials, RestSurfaceGate.requestKeyFieldNames(st.entity, loader)),
                        own, KotlinGenUtil.sortableFields(st.entity, credentials), sentNames(own),
                    )
                } else if (suffix.isNotEmpty()) routeOpsBySuffix[suffix] = routeOps(st.entity)
            }
        }

        val entityTextCases = RestSurfaceGate.declaredEntityTextSortCases(entity)
        val outFile = outRoot.resolve(pkg.replace('.', '/')).resolve("$className.kt")
        GeneratedFileWriter.write(
            outFile,
            render(
                pkg, shortName, className, opsByField, fields,
                KotlinGenUtil.sortableFields(entity, credentials).filterNot { KotlinNaming.fieldNamesOf(it).json in unclear },
                sentNames(fields),
                entityTextCases,
                routeOpsBySuffix,
                subtypeWords,
                unclear.mapValues { (word, values) ->
                    RestSurfaceGate.unclearWordMessage(word, KotlinNaming.controllerPath(entity), values)
                },
            ),
        )
        KotlinListQueryEmitter.write(pkg, outRoot, packageHasTextSortCase, packageHasModelNames)
    }

    /** What one subtype route accepts, in the subtype's own JSON names. */
    protected class RouteWords(
        val opsByField: Map<String, Set<String>>,
        val fields: List<MetaField<*>>,
        val sortFields: List<MetaField<*>>,
        val fieldNames: List<String>,
    )

    /**
     * The allowlist file: the package line, its KDoc and the `object` holding the constants the
     * list-query parser takes. Every collection keeps field declaration order, which is the order
     * an `allowed` list in a refusal reports.
     */
    protected open fun render(
        pkg: String,
        shortName: String,
        className: String,
        opsByField: Map<String, Set<String>>,
        fields: List<MetaField<*>>,
        sortFields: List<MetaField<*>>,
        fieldNames: List<String>,
        entityTextCases: List<String> = emptyList(),
        routeOpsBySuffix: Map<String, Map<String, Set<String>>> = emptyMap(),
        subtypeWords: Map<String, RouteWords> = emptyMap(),
        elsewhere: Map<String, String> = emptyMap(),
    ): String {
        val w = KotlinWriter().packageName(pkg)
        w.doc(
            "GENERATED — per-entity FR-009 filter and sort allowlist for $shortName.",
            "FIELDS lists the filterable field names; OPS_BY_FIELD constrains the",
            "operator vocabulary for each field by its subtype. RULES, SORT and",
            "FIELD_NAMES are what ListQueryParser reads.",
        )
        w.block("object $className {") {
            // The empty cases use `emptySet()` / `emptyMap()` so each property has an inferable type even
            // when no fields are filterable.
            w.line("val FIELDS: Set<String> = ", set(opsByField.keys))
            w.blank()
            w.line(
                "val OPS_BY_FIELD: Map<String, Set<String>> = ",
                map(opsByField.map { (field, ops) -> listOf(KotlinWriter.str(field), " to ", set(ops)) }),
            )
            w.blank()
            for ((suffix, ops) in mapOf("" to opsByField) + routeOpsBySuffix) {
                rules(w, suffix, ops, fields)
                w.blank()
            }
            sort(w, "", sortFields, entityTextCases)
            w.blank()
            w.line("val FIELD_NAMES: Set<String> = ", set(fieldNames))
            for ((suffix, words) in subtypeWords) {
                w.blank()
                rules(w, suffix, words.opsByField, words.fields)
                w.blank()
                sort(w, suffix, words.sortFields, entityTextCases)
                w.blank()
                w.line("val FIELD_NAMES$suffix: Set<String> = ", set(words.fieldNames))
            }
            if (elsewhere.isNotEmpty()) {
                w.blank()
                w.line("/** Words the base list refuses, because each subtype means another field by them. */")
                w.line(
                    "val ELSEWHERE: Map<String, String> = ",
                    map(elsewhere.map { (word, message) -> listOf(KotlinWriter.str(word), " to ", KotlinWriter.str(message)) }),
                )
            }
        }
        return w.toString()
    }

    private fun rules(w: KotlinWriter, suffix: String, ops: Map<String, Set<String>>, fields: List<MetaField<*>>) {
        w.line(
            "val RULES$suffix: Map<String, ListFilterRule> = ",
            map(ops.map { (name, fieldOps) ->
                listOf(KotlinWriter.str(name), " to ", rule(fields.first { KotlinNaming.fieldNamesOf(it).json == name }, fieldOps))
            }),
        )
    }

    private fun sort(w: KotlinWriter, suffix: String, fields: List<MetaField<*>>, entityTextCases: List<String>) {
        w.line(
            "val SORT$suffix: Map<String, ListSortRule> = ",
            map(fields.map { f ->
                listOf(KotlinNaming.fieldNamesOf(f).jsonLit, " to ", KotlinGenUtil.sortRuleExpr(f, entityTextCases))
            }),
        )
    }

    private fun set(names: Collection<String>): Any =
        if (names.isEmpty()) "emptySet()" else KotlinWriter.call("setOf", *names.map { KotlinWriter.str(it) }.toTypedArray())

    private fun map(entries: List<Any>): Any =
        if (entries.isEmpty()) "emptyMap()" else KotlinWriter.call("mapOf", *entries.toTypedArray())

    /** The `ListFilterRule(...)` of one filterable [field]. */
    private fun rule(field: MetaField<*>, ops: Set<String>): String {
        val subType = field.subType
        val kind = when (subType) {
            BooleanField.SUBTYPE_BOOLEAN -> "BOOLEAN"
            IntegerField.SUBTYPE_INT, LongField.SUBTYPE_LONG, DoubleField.SUBTYPE_DOUBLE, FloatField.SUBTYPE_FLOAT,
            DecimalField.SUBTYPE_DECIMAL, CurrencyField.SUBTYPE_CURRENCY -> "NUMBER"
            DateField.SUBTYPE_DATE, TimeField.SUBTYPE_TIME, TimestampField.SUBTYPE_TIMESTAMP -> "DATETIME"
            else -> "STRING"
        }
        val args = mutableListOf("ListValueKind.$kind", "listOf(${ops.joinToString(", ") { "\"$it\"" }})")
        // Value checks hold for a scalar field only: an array field's operand is not one element.
        if (!field.isArrayType) {
            when (subType) {
                IntegerField.SUBTYPE_INT -> args += listOf("integer = true", "int32 = true")
                LongField.SUBTYPE_LONG, CurrencyField.SUBTYPE_CURRENCY -> args += "integer = true"
                DateField.SUBTYPE_DATE, TimeField.SUBTYPE_TIME, UuidField.SUBTYPE_UUID,
                DecimalField.SUBTYPE_DECIMAL, DurationField.SUBTYPE_DURATION -> args += "format = \"$subType\""
                TimestampField.SUBTYPE_TIMESTAMP -> {
                    args += "format = \"$subType\""
                    if ((KotlinTypeMapper.kotlinTypeName(field) as? KotlinClassName)?.simpleName == "Instant") args += "instant = true"
                }
                EnumField.SUBTYPE_ENUM -> {
                    // ADR-0039: resolving — @values may be inherited from an abstract enum base.
                    val members = if (field.hasMetaAttr(EnumField.ATTR_VALUES, true)) {
                        field.getMetaAttr(EnumField.ATTR_VALUES, true).value as? List<*>
                    } else null
                    if (!members.isNullOrEmpty()) args += "enumValues = listOf(${members.joinToString(", ") { KotlinWriter.str(it.toString()).toString() }})"
                }
            }
        }
        if (KotlinNaming.fieldNamesOf(field).json != field.name) args += "modelName = ${KotlinWriter.str(field.name)}"
        return "ListFilterRule(${args.joinToString(", ")})"
    }

    internal companion object {
        /** Metadata attribute marking a field as filterable in the generated allowlist. */
        const val ATTR_FILTERABLE: String = "filterable"

        /**
         * Build the `(fieldName → opSet)` map for `entity`. Only fields with
         * `@filterable: true` are included; subtypes outside the FR-009 vocabulary
         * collapse to the empty op-set (defensive — the allowlist becomes an effective
         * "field is unknown" gate).
         */
        fun computeFilterableOps(entity: MetaObject): Map<String, Set<String>> =
            computeFilterableOps(entity, emptySet())

        fun computeFilterableOps(entity: MetaObject, requestKeys: Set<String>): Map<String, Set<String>> {
            val credentials = entity.metaFields.filter { KotlinGenUtil.isCredentialField(it) }.map { it.name }.toSet() +
                if (com.metaobjects.generator.util.GeneratorUtil.isReport(entity)) KotlinGenUtil.reportCredentialNames(entity) else emptyList()
            return computeFilterableOps(entity.metaFields, credentials, requestKeys)
        }

        /**
         * [computeFilterableOps] over an explicit field list — used for a TPH base, whose allowlist
         * is the UNION of the base's own + every subtype-only filterable column (so the polymorphic
         * + per-subtype lists can filter on subtype columns, matching the Java/Python/TS lanes).
         */
        fun computeFilterableOps(fields: Iterable<MetaField<*>>): Map<String, Set<String>> =
            computeFilterableOps(fields, fields.filter { KotlinGenUtil.isCredentialField(it) }.map { it.name }.toSet(), emptySet())

        /**
         * [computeFilterableOps] with the credential names given: a TPH base passes the names any
         * declaration in its hierarchy marks, since a shared column is declared once per subtype and the
         * union keeps only the first declaration. Such a column is a credential whichever declaration
         * comes first.
         */
        fun computeFilterableOps(
            fields: Iterable<MetaField<*>>,
            credentials: Set<String>,
            requestKeys: Set<String> = emptySet(),
        ): Map<String, Set<String>> {
            val out = linkedMapOf<String, Set<String>>()
            for (field in fields) {
                // field.object / field.map are jsonb columns with no scalar SQL column —
                // excluded from the filter allowlist (no filter dispatch).
                if (field is ObjectField || field is MapField) continue
                // A credential (view.password / @secret) is never filterable, whatever @filterable says:
                // a filter on it is an oracle for the secret. Left off the allowlist, a request for it
                // is refused as any unknown field is.
                if (field.name in credentials) continue
                val declared = isFilterable(field)
                val requestKey = !declared && !field.isArrayType && field.name in requestKeys
                if (!declared && !requestKey) continue
                val ops = if (requestKey) RestSurfaceGate.requestKeyOps(opsForField(field)) else opsForField(field)
                if (ops.isEmpty()) continue
                out.putIfAbsent(KotlinNaming.fieldNamesOf(field).json, ops) // dedup base/subtype column names
            }
            return out
        }

        /** True iff `field` carries `@filterable: true` as a metadata attribute. */
        private fun isFilterable(field: MetaField<*>): Boolean = flag(field, ATTR_FILTERABLE) == true

        /** A boolean attribute, resolving (ADR-0039); null when it is not declared. */
        private fun flag(field: MetaField<*>, attr: String): Boolean? {
            if (!field.hasMetaAttr(attr, true)) return null
            return when (val raw = runCatching { field.getMetaAttr(attr, true).value }.getOrNull()) {
                is Boolean -> raw
                is String -> raw.equals("true", ignoreCase = true)
                else -> false
            }
        }

        // Single source of truth — com.metaobjects.query.FilterOps (the same band
        // the loader's validation path + the Java codegen-spring generator read).
        // Returns a canonical-ordered set so the emitted source is stable; an
        // unbanded subtype → empty set, which computeFilterableOps drops.
        //
        // Field-level, not subtype-level: an int-backed field.enum (@intValueMap,
        // design D5) stores as an INTEGER column, so `like` — a substring match —
        // is not in its band. Pinned cross-port by
        // fixtures/conformance/filter-ops-matrix (fEnum vs fEnumInt).
        private fun opsForField(field: MetaField<*>): Set<String> =
            com.metaobjects.query.FilterOps.opsForField(field)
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
        KotlinNaming.filterAllowlistName(PackageMapping.splitFqn(md.name).second) + ".kt"
}

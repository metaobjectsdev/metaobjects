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
            // THE shared gate (codegen-base RestSurfaceGate) — the same predicate
            // KotlinSpringControllerGenerator asks. It must be the same CALL and not merely the
            // same rule: the generated controller references this <Short>FilterAllowlist by
            // name, so a gate widened there and not here emits a controller with an unresolved
            // reference, and codegen still exits 0. It covers the writable arm (table kind, or
            // a write-through entity detected order-independently — NEVER firstRdbSource, which
            // would skip a view-source-first one) AND, since F22, the read-only arm: a view-kind
            // object.projection has a list route, so it filters.
            //
            // The one addition: a sourceless entity (identity, no source — a record in a store
            // MetaObjects does not manage) gets no controller, but does get an allowlist for the
            // list endpoint its adopter writes. Nothing generated references it.
            if (!RestSurfaceGate.emitsRestSurface(entity) && !RestSurfaceGate.isSourcelessEntity(entity)) continue
            emit(entity, outRoot, loader)
        }
    }

    protected open fun emit(entity: MetaObject, outRoot: Path, loader: MetaDataLoader) {
        val (pkg, shortName) = PackageMapping.splitFqn(entity.name)
        val className = KotlinNaming.filterAllowlistName(shortName)

        // FR-017 TPH: a discriminator base's allowlist unions its subtype-only filterable columns
        // and keeps the discriminator, so `GET /<base>?filter[<disc>][in]=A,B` narrows the
        // polymorphic list (FR-017 "Filter allowlists"; TS, C# and Python admit it too). Decimal
        // columns are admitted like any other: their wire form is one rule in every port (ADR-0019
        // Amendment 1), so the old exclusion no longer has a reason.
        //
        // The per-subtype routes share this one allowlist, so `/<base>/<seg>` also accepts the
        // discriminator (AND'd with the route's own, a no-op or an empty list) and another
        // subtype's columns (an empty list). FR-017 gives each subtype its own allowlist that
        // rejects both; only TypeScript emits that. Answers stay truthful either way, so it is
        // left to an adopter who wants the 400 to own this generator: subclass it and name the
        // subclass in the Maven plugin's `<generator><classname>`.
        val tphBase = KotlinTphPlan.isTphBase(entity, loader)
        // ADR-0039: resolving field lists (a field may be inherited via extends).
        val fields: List<MetaField<*>> =
            if (tphBase) entity.metaFields + KotlinTphPlan.collectSubtypeFields(entity, loader)
            else entity.metaFields.toList()
        val credentials: Set<String> = when {
            tphBase -> KotlinTphPlan.hierarchyCredentialNames(entity, loader)
            else -> fields.filter { KotlinGenUtil.isCredentialField(it) }.map { it.name }.toSet() +
                if (com.metaobjects.generator.util.GeneratorUtil.isReport(entity)) KotlinGenUtil.reportCredentialNames(entity) else emptyList()
        }
        val opsByField = if (tphBase) computeFilterableOps(fields, credentials) else computeFilterableOps(entity)

        val outFile = outRoot.resolve(pkg.replace('.', '/')).resolve("$className.kt")
        GeneratedFileWriter.write(
            outFile,
            render(
                pkg, shortName, className, opsByField, fields,
                sortableFields(entity, credentials),
                fields.map { it.name }.distinct().filterNot { it in credentials },
            ),
        )
        KotlinListQueryEmitter.write(pkg, outRoot)
    }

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
            w.line(
                "val RULES: Map<String, ListFilterRule> = ",
                map(opsByField.map { (name, ops) ->
                    listOf(KotlinWriter.str(name), " to ", rule(fields.first { it.name == name }, ops))
                }),
            )
            w.blank()
            w.line(
                "val SORT: Map<String, ListSortRule> = ",
                map(sortFields.map { f ->
                    val order = defaultOrder(f)
                    listOf(KotlinWriter.str(f.name), " to ", if (order == null) "ListSortRule()" else "ListSortRule(\"$order\")")
                }),
            )
            w.blank()
            w.line("val FIELD_NAMES: Set<String> = ", set(fieldNames))
        }
        return w.toString()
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
        return "ListFilterRule(${args.joinToString(", ")})"
    }

    private fun defaultOrder(field: MetaField<*>): String? {
        if (!field.hasMetaAttr(MetaField.ATTR_SORTABLE_DEFAULT_ORDER, true)) return null
        return field.getMetaAttr(MetaField.ATTR_SORTABLE_DEFAULT_ORDER, true).valueAsString.takeIf { it == "asc" || it == "desc" }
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
        fun computeFilterableOps(entity: MetaObject): Map<String, Set<String>> {
            val ops = computeFilterableOps(entity.metaFields)
            if (!com.metaobjects.generator.util.GeneratorUtil.isReport(entity)) return ops
            // #484: a report's credential column is hidden from the response, so it must not be filterable
            // either: a filter would let a caller recover the hidden value a prefix at a time.
            val credentials = KotlinGenUtil.reportCredentialNames(entity).toSet()
            return ops.filterKeys { it !in credentials }
        }

        /**
         * [computeFilterableOps] over an explicit field list — used for a TPH base, whose allowlist
         * is the UNION of the base's own + every subtype-only filterable column (so the polymorphic
         * + per-subtype lists can filter on subtype columns, matching the Java/Python/TS lanes).
         */
        fun computeFilterableOps(fields: Iterable<MetaField<*>>): Map<String, Set<String>> =
            computeFilterableOps(fields, fields.filter { KotlinGenUtil.isCredentialField(it) }.map { it.name }.toSet())

        /**
         * [computeFilterableOps] with the credential names given: a TPH base passes the names any
         * declaration in its hierarchy marks, since a shared column is declared once per subtype and the
         * union keeps only the first declaration. Such a column is a credential whichever declaration
         * comes first.
         */
        fun computeFilterableOps(fields: Iterable<MetaField<*>>, credentials: Set<String>): Map<String, Set<String>> {
            val out = linkedMapOf<String, Set<String>>()
            for (field in fields) {
                // field.object / field.map are jsonb columns with no scalar SQL column —
                // excluded from the filter allowlist (no filter dispatch).
                if (field is ObjectField || field is MapField) continue
                if (!isFilterable(field)) continue
                // A credential (view.password) is never filterable, whatever @filterable says: a filter on it
                // is an oracle for the secret. Left off the allowlist, a request for it is refused as any
                // unknown field is.
                if (field.name in credentials) continue
                val ops = opsForField(field)
                if (ops.isEmpty()) continue
                out.putIfAbsent(field.name, ops) // dedup base/subtype column names
            }
            return out
        }

        /**
         * The sortable fields of [entity], in declaration order: `@sortable: true`, or no `@sortable`
         * and `@filterable: true`. Never a credential, an array, or a field with no scalar column.
         * The controller's ORDER BY arms and the generated `SORT` rules both come from here.
         */
        fun sortableFields(entity: MetaObject, credentials: Collection<String>): List<MetaField<*>> =
            KotlinGenUtil.columnFields(entity).filter { f ->
                f !is ObjectField && f !is MapField && !f.isArrayType && !KotlinTypeMapper.isJsonbOpenBag(f) &&
                    f.name !in credentials && (flag(f, MetaField.ATTR_SORTABLE) ?: isFilterable(f))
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

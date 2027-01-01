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

import com.metaobjects.field.DecimalField
import com.metaobjects.field.EnumField
import com.metaobjects.field.InetField
import com.metaobjects.field.DurationField
import com.metaobjects.field.MapField
import com.metaobjects.field.MetaField
import com.metaobjects.field.ObjectField
import com.metaobjects.field.StringField
import com.metaobjects.field.UriField
import com.metaobjects.layout.DataGridLayout
import com.metaobjects.config.WireFormat
import com.metaobjects.generator.EmitsReportExport
import com.metaobjects.generator.GeneratorException
import com.metaobjects.generator.GeneratorIOWriter
import com.metaobjects.generator.direct.MultiFileDirectGeneratorBase
import com.metaobjects.generator.util.GeneratedFileWriter
import com.metaobjects.generator.util.GeneratorUtil
import com.metaobjects.generator.util.TenancyRefusal
import com.metaobjects.generator.util.RestSurfaceGate
import com.metaobjects.loader.MetaDataLoader
import com.metaobjects.reporting.ReportReadModel
import com.metaobjects.`object`.MetaObject
import java.io.OutputStream
import java.io.PrintWriter
import java.nio.file.Path
import java.nio.file.Paths

/**
 * Generator `report-export`: the export modules behind a served report's
 * `?format=csv|json|xml` (the "Report export" section of `docs/features/api-contract.md`).
 * Standalone: a catalog generator, never implied by a library, and a project that does not wire
 * it gets no export module and no `format` branch in any route.
 *
 * Emits, for a project:
 *  - ONE shared `ReportExportWriter` (in `writerPackage`): CSV quoting, CRLF, the
 *    `EXPORT_CSV_BOM` constant, the formula-injection guard (string-valued cells only), XML
 *    escaping and the root/row writing over the JDK's StAX writer (no third-party XML
 *    dependency), and the request-side rules (which formats are wired, the three 400 envelopes,
 *    the headers). The Kotlin controllers import nothing from MetaObjects, so those rules are
 *    generated here rather than shipped in a runtime package.
 *  - per served report `<R>`, one `<R>Export` beside its controller: the column list in
 *    derived-field order, the wire-form conversion of each cell, the cap (`MAX_ROWS`) and
 *    `csv(rows)` / `xml(rows)` calling the shared writer.
 *
 * Being in the run is what turns the `format` branch on: the `routes` generator sees this
 * generator through [EmitsReportExport] and its handler reads `<R>Export.MAX_ROWS`, so the cap
 * is set once, here. A decimal cell is written as the project's `wire.decimals` setting spells
 * it, the same as the list route and the JSON export.
 *
 * Args:
 *  - `outputDir` (required): output directory root.
 *  - `maxRows` (default 100000): the most rows one export answers; one more is
 *    `400 export_too_large`, nothing is truncated.
 *  - `xmlNulls` (`empty` | `nil`; default `empty`): a null field is an empty element
 *    (`<f/>`, what Jackson's XML mapper writes for a null and so the JVM standard), or an empty
 *    element with `xsi:nil="true"` and `xmlns:xsi` declared on the root.
 *  - `csvBom` (default false): write a UTF-8 byte order mark first, emitted as the constant
 *    `EXPORT_CSV_BOM`.
 *  - `writerPackage` (default: the package prefix the served reports share, else `export`):
 *    where the shared writer is written.
 *
 * Registered as the cross-port stable name `report-export`
 * (`fixtures/generator-registry-conformance/registry.json`).
 */
open class KotlinReportExportGenerator : MultiFileDirectGeneratorBase<MetaObject>(), EmitsReportExport {

    override fun getFilterClass(): Class<MetaObject> = MetaObject::class.java

    override fun execute(loader: MetaDataLoader) {
        TenancyRefusal.refuseDataAccess(this, loader)
        parseArgs()
        val maxRows = (getArg(ARG_MAX_ROWS)?.toInt()) ?: DEFAULT_MAX_ROWS
        if (maxRows < 1) throw GeneratorException("$ARG_MAX_ROWS must be at least 1, got $maxRows")
        val xmlNulls = getArg(ARG_XML_NULLS) ?: XML_NULLS_EMPTY
        if (xmlNulls != XML_NULLS_EMPTY && xmlNulls != XML_NULLS_NIL) {
            throw GeneratorException("$ARG_XML_NULLS must be \"$XML_NULLS_EMPTY\" or \"$XML_NULLS_NIL\", got \"$xmlNulls\"")
        }
        val csvBom = getArg(ARG_CSV_BOM)?.toBoolean() ?: false
        val outRoot = Paths.get(outDir.absolutePath)

        // The writer is shared by every served report, entity, and projection, so it is built from all of them:
        // <filters> narrow that set, the run's entity selection only the per-object files.
        val served = loader.metaObjects.filter { exportsList(it) }.mapNotNull { RestSurfaceGate.restShapeOf(it) }
        if (served.isEmpty()) return

        val writerPackage = getArg(ARG_WRITER_PACKAGE) ?: sharedPackage(served)
        val decimalsAsString = WireFormat.of(loader.root).decimalsAsString()
        // field.duration: the writer carries a duration cell factory only for a model whose served
        // object has a scalar duration column (the same filter the per-object cells use).
        val duration = served.any { entity ->
            exportedFields(entity, loader).any { cellFactory(it) == "duration" }
        }
        write(outRoot, writerPackage, WRITER_NAME, writerSource(writerPackage, xmlNulls, csvBom, decimalsAsString, duration))
        for (entity in served) {
            if (!inEntitySelection(entity)) continue
            val (pkg, shortName) = PackageMapping.splitFqn(entity.name)
            val src = if (GeneratorUtil.isReport(entity)) {
                exportSource(entity, pkg, shortName, writerPackage, maxRows)
            } else {
                entityExportSource(entity, loader, pkg, shortName, writerPackage, maxRows)
            }
            write(outRoot, pkg, "${shortName}Export", src)
        }
    }

    /**
     * The served reports, and the entities and projections whose list route exists, that this
     * generator's `<filters>` pass. A subtype's list is served under its discriminator base.
     */
    override fun exportsList(target: MetaObject): Boolean {
        val declared = (target as? ReportReadModel)?.report() ?: target
        if (!passesFilters(declared)) return false
        // A served report is emitted from its read model; any other report has no shape.
        val entity = RestSurfaceGate.restShapeOf(declared) ?: return false
        if (KotlinGenUtil.isAbstractEntity(entity)) return false
        val served = if (KotlinTphPlan.isTphSubtype(entity)) KotlinTphPlan.discriminatorBaseOf(entity)!! else entity
        return RestSurfaceGate.emitsRestSurface(served)
    }

    private fun exportedFields(entity: MetaObject, loader: MetaDataLoader): List<MetaField<*>> {
        if (GeneratorUtil.isReport(entity)) {
            val credentials = KotlinGenUtil.reportCredentialNames(entity).toSet()
            return entity.metaFields.filter { it.name !in credentials }
        }
        // A shared column is declared once per subtype: a credential mark on any declaration hides it.
        val hidden = KotlinTphPlan.hierarchyCredentialNames(KotlinTphPlan.discriminatorBaseOf(entity) ?: entity, loader)
        return listExportColumns(entity).filterNot { it.name in hidden }
    }

    /** The package prefix every served report shares, or `export` when they share none. */
    private fun sharedPackage(served: List<MetaObject>): String {
        var prefix: List<String>? = null
        for (entity in served) {
            val pkg = PackageMapping.splitFqn(entity.name).first
            val parts = if (pkg.isEmpty()) emptyList() else pkg.split('.')
            prefix = if (prefix == null) parts else prefix.zip(parts).takeWhile { (a, b) -> a == b }.map { it.first }
        }
        return if (prefix.isNullOrEmpty()) "export" else prefix.joinToString(".")
    }

    private fun write(outRoot: Path, pkg: String, className: String, source: String) {
        GeneratedFileWriter.write(outRoot.resolve(pkg.replace('.', '/')).resolve("$className.kt"), source)
    }

    // -----------------------------------------------------------------------
    // <R>Export
    // -----------------------------------------------------------------------

    private fun exportSource(
        entity: MetaObject, pkg: String, shortName: String, writerPackage: String, maxRows: Int,
    ): String {
        val className = "${shortName}Export"
        // #484: a credential column is never exported.
        val credentials = KotlinGenUtil.reportCredentialNames(entity).toSet()
        val fields = entity.metaFields.filter { it.name !in credentials }
        val segment = KotlinNaming.controllerPath(entity).substringAfterLast('/')
        val x = WRITER_NAME
        val w = KotlinWriter().packageName(pkg)
        w.use("$writerPackage.$x")
        w.doc(
            "GENERATED — the export of the $shortName report: its columns in derived-field order,",
            "each cell's wire form, and the CSV and XML bodies. The route reads [MAX_ROWS] and",
            "the request-side answers below; the shared [$x] writes the bytes.",
        )
        w.block("object $className {") {
            w.doc("The most rows one export answers; one more is 400 export_too_large.")
            w.line("const val MAX_ROWS: Int = $maxRows")
            w.blank()
            w.doc("The XML root element: the report's name.")
            w.line("const val ROOT: String = ", KotlinWriter.str(shortName))
            w.blank()
            w.doc("The route's last path segment, the stem of the download's file name.")
            w.line("const val SEGMENT: String = ", KotlinWriter.str(segment))
            w.blank()
            w.doc("The derived fields, in order: the CSV header row and the XML element names.")
            w.line("val FIELDS: List<String> = ", KotlinWriter.call("listOf", *fields.map { KotlinNaming.fieldNamesOf(it).jsonLit }.toTypedArray()))
            w.blank()
            val hasRenamed = fields.any { KotlinNaming.fieldNamesOf(it).json != it.name }
            if (hasRenamed) {
                w.doc("The XML element names (model names, independent of @jsonName).")
                w.line("val XML_FIELDS: List<String> = ", KotlinWriter.call("listOf", *fields.map { KotlinWriter.str(it.name) }.toTypedArray()))
                w.blank()
            }
            w.doc(
                "One row's cells in wire form: currency as integer minor units, a date as YYYY-MM-DD,",
                "a decimal as the wire setting writes it, a boolean as true/false, null as null.",
            )
            w.line(
                "fun cells(row: $shortName): List<$x.Cell> = ",
                KotlinWriter.call("listOf", *fields.map { f -> "$x.${cellFactory(f)}(row.${KotlinNaming.propertyIdent(f.name)})" }.toTypedArray()),
            )
            w.blank()
            w.doc("The rows as RFC 4180 CSV bytes (UTF-8).")
            w.line("fun csv(rows: List<$shortName>): ByteArray = $x.csv(FIELDS, rows.map { cells(it) })")
            w.blank()
            w.doc("The rows as XML bytes (UTF-8, no declaration).")
            w.line("fun xml(rows: List<$shortName>): ByteArray = $x.xml(ROOT, ${if (hasRenamed) "XML_FIELDS" else "FIELDS"}, rows.map { cells(it) })")
            w.blank()
            w.doc("Whether [format] names a wired format. Case-sensitive; null and empty are not.")
            w.line("fun isFormat(format: String?): Boolean = $x.isFormat(format)")
            w.blank()
            w.doc("`withCount` as an export request spells a truthy flag: 1 or true.")
            w.line("fun isTruthy(flag: String?): Boolean = $x.isTruthy(flag)")
            w.blank()
            w.doc("The 400 body for a format this route does not wire.")
            w.line("fun invalidFormat(): Map<String, Any> = $x.invalidFormat()")
            w.blank()
            w.doc("The 400 body for withCount on a CSV or XML export.")
            w.line("fun withCountRefused(): Map<String, Any> = $x.withCountRefused()")
            w.blank()
            w.doc("The 400 body for withMore, withNext or after on a CSV or XML export.")
            w.line("fun withPagingRefused(param: String): Map<String, Any> = $x.withPagingRefused(param)")
            w.blank()
            w.doc("The 400 body for an export of more than [MAX_ROWS] rows.")
            w.line("fun tooLarge(): Map<String, Any> = $x.tooLarge(MAX_ROWS)")
            w.blank()
            w.doc("The Content-Disposition of a successful export in [format].")
            w.line("fun contentDisposition(format: String): String = $x.contentDisposition(SEGMENT, format)")
            w.blank()
            w.doc("The Content-Type of a successful export in [format].")
            w.line("fun contentType(format: String): String = $x.contentType(format)")
        }
        return w.toString()
    }

    private fun entityExportSource(
        entity: MetaObject, loader: MetaDataLoader, pkg: String, shortName: String, writerPackage: String, maxRows: Int,
    ): String {
        val className = "${shortName}Export"
        val fields = exportedFields(entity, loader)
        // A TPH subtype's rows are the base's data class, served under the base's route.
        val base = if (KotlinTphPlan.isTphSubtype(entity)) KotlinTphPlan.discriminatorBaseOf(entity) else null
        val (rowPkg, rowType) = PackageMapping.splitFqn((base ?: entity).name)
        val segment = base?.let { KotlinTphPlan.planFor(it, loader) }?.subtypes?.firstOrNull { it.entity === entity }?.routeSegment
            ?: KotlinNaming.controllerPath(entity).substringAfterLast('/')
        val x = WRITER_NAME
        val w = KotlinWriter().packageName(pkg)
        w.use("$writerPackage.$x")
        if (rowPkg != pkg && rowPkg.isNotEmpty()) w.use("$rowPkg.$rowType")
        w.doc(
            "GENERATED — the CSV list export of $shortName: its columns from layout.dataGrid @columns",
            "when present (else all non-credential fields), each cell's wire form, and the CSV body.",
        )
        w.block("object $className {") {
            w.doc("The most rows one export answers; one more is 400 export_too_large.")
            w.line("const val MAX_ROWS: Int = $maxRows")
            w.blank()
            w.doc("The route's last path segment, the stem of the download's file name.")
            w.line("const val SEGMENT: String = ", KotlinWriter.str(segment))
            w.blank()
            w.doc("The exported columns, in order: the CSV header row.")
            w.line("val FIELDS: List<String> = ", KotlinWriter.call("listOf", *fields.map { KotlinNaming.fieldNamesOf(it).jsonLit }.toTypedArray()))
            w.blank()
            w.doc("One row's cells in wire form.")
            w.line(
                "fun cells(row: $rowType): List<$x.Cell> = ",
                KotlinWriter.call("listOf", *fields.map { f -> "$x.${cellFactory(f)}(row.${KotlinNaming.propertyIdent(f.name)})" }.toTypedArray()),
            )
            w.blank()
            w.doc("The rows as RFC 4180 CSV bytes (UTF-8).")
            w.line("fun csv(rows: List<$rowType>): ByteArray = $x.csv(FIELDS, rows.map { cells(it) })")
            w.blank()
            w.doc("Whether [format] names a wired entity list export format.")
            w.line("fun isFormat(format: String?): Boolean = $x.isEntityFormat(format)")
            w.blank()
            w.doc("`withCount` as an export request spells a truthy flag: 1 or true.")
            w.line("fun isTruthy(flag: String?): Boolean = $x.isTruthy(flag)")
            w.blank()
            w.doc("The 400 body for a format this route does not wire.")
            w.line("fun invalidFormat(): Map<String, Any> = $x.invalidEntityFormat()")
            w.blank()
            w.doc("The 400 body for withCount on a CSV export.")
            w.line("fun withCountRefused(): Map<String, Any> = $x.withCountRefused()")
            w.blank()
            w.doc("The 400 body for withMore, withNext or after on a CSV export.")
            w.line("fun withPagingRefused(param: String): Map<String, Any> = $x.withPagingRefused(param)")
            w.blank()
            w.doc("The 400 body for an export of more than [MAX_ROWS] rows.")
            w.line("fun tooLarge(): Map<String, Any> = $x.tooLarge(MAX_ROWS)")
            w.blank()
            w.doc("The Content-Disposition of a successful export in [format].")
            w.line("fun contentDisposition(format: String): String = $x.contentDisposition(SEGMENT, format)")
            w.blank()
            w.doc("The Content-Type of a successful export in [format].")
            w.line("fun contentType(format: String): String = $x.contentType(format)")
        }
        return w.toString()
    }

    /** Which `ReportExportWriter` factory turns this field's value into a cell. */
    private fun cellFactory(f: MetaField<*>): String {
        if (f.isArrayType || f is MapField || f is ObjectField) return "json"
        return when {
            f is StringField || f is EnumField || f is UriField || f is InetField -> "text"
            f is DecimalField -> "decimal"
            f is DurationField -> "duration"
            else -> "raw"
        }
    }

    // -----------------------------------------------------------------------
    // The shared writer
    // -----------------------------------------------------------------------

    /**
     * The shared writer; [duration] adds the `duration(Duration?)` cell factory, and is set only when
     * a served report has a scalar `field.duration` column, so a model without one gets the writer it
     * always got, byte for byte. The snippets hold no other Kotlin templates: the emitted code
     * concatenates with `+`.
     */
    private fun writerSource(pkg: String, xmlNulls: String, csvBom: Boolean, decimalsAsString: Boolean, duration: Boolean = false): String {
        val xmlNil = xmlNulls == XML_NULLS_NIL
        val w = KotlinWriter().packageName(pkg)
        w.use("com.fasterxml.jackson.databind.ObjectMapper")
        w.use("com.fasterxml.jackson.databind.SerializationFeature")
        w.use("java.io.ByteArrayOutputStream")
        w.use("java.math.BigDecimal")
        w.use("java.time.LocalDateTime")
        w.use("java.time.LocalTime")
        w.use("java.time.format.DateTimeFormatter")
        w.use("javax.xml.stream.XMLOutputFactory")
        w.text(
            """
            /**
             * GENERATED — the one writer every report export shares: CSV quoting, CRLF, the byte order
             * mark constant, the formula-injection guard, XML over the JDK's StAX writer, and the
             * request-side answers (which formats are wired, the 400 envelopes, the headers).
             *
             * The guard applies to string-valued cells only (a string, an enum symbol, a uri): a value
             * starting with =, +, -, @, TAB or CR gets a leading ', then the cell is quoted if it holds a
             * quote, comma, CR or LF. A number, a decimal, a date or a boolean is never guarded, so a
             * negative number stays a number.
             */
            object ReportExportWriter {

                /** Write a UTF-8 byte order mark before the CSV (Excel on Windows wants one). */
                const val EXPORT_CSV_BOM: Boolean = $csvBom

                /** Write a null field as an empty element with xsi:nil="true" (true) or as an empty element (false). */
                const val EXPORT_XML_NIL: Boolean = $xmlNil

                /** The project's wire.decimals: the canonical string (true, "string") or as Jackson writes a
                 *  BigDecimal number (false, "native"), so a decimal cell matches the list route. */
                const val DECIMALS_AS_STRING: Boolean = $decimalsAsString

                private const val XSI_NS = "http://www.w3.org/2001/XMLSchema-instance"

                const val CSV = "csv"
                const val JSON = "json"
                const val XML = "xml"

                /** The wired formats, in the order the invalid_format envelope lists them. */
                val FORMATS: List<String> = listOf(CSV, JSON, XML)

                /** The wired formats for an entity or projection list export. */
                val ENTITY_FORMATS: List<String> = listOf(CSV, JSON)

                private val JSON_MAPPER: ObjectMapper = ObjectMapper()
                    .findAndRegisterModules()
                    .disable(SerializationFeature.WRITE_DATES_AS_TIMESTAMPS)

                // -----------------------------------------------------------------------
                // The request side
                // -----------------------------------------------------------------------

                /** Whether [format] names a wired format. Case-sensitive; null and empty are not. */
                fun isFormat(format: String?): Boolean = format != null && format in FORMATS

                /** Whether [format] names a wired entity list export format. */
                fun isEntityFormat(format: String?): Boolean = format != null && format in ENTITY_FORMATS

                /** withCount as an export request spells a truthy flag: 1 or true. */
                fun isTruthy(flag: String?): Boolean = flag == "1" || flag.equals("true", ignoreCase = true)

                /** The 400 body for a format this route does not wire. */
                fun invalidFormat(): Map<String, Any> = linkedMapOf("error" to "invalid_format", "expected" to FORMATS)

                /** The 400 body for a format an entity or projection list route does not wire. */
                fun invalidEntityFormat(): Map<String, Any> = linkedMapOf("error" to "invalid_format", "expected" to ENTITY_FORMATS)

                /** The 400 body for withCount on a CSV or XML export: only JSON carries the { rows, total } envelope. */
                fun withCountRefused(): Map<String, Any> = linkedMapOf(
                    "error" to "export_with_count",
                    "message" to "withCount is not supported with format=csv or format=xml: only JSON carries the { rows, total } envelope.",
                )

                /** The 400 body for withMore, withNext or after on a CSV or XML export. */
                fun withPagingRefused(param: String): Map<String, Any> = linkedMapOf(
                    "error" to "export_with_paging",
                    "param" to param,
                )

                /** The 400 body for an export of more than [maxRows] rows. */
                fun tooLarge(maxRows: Int): Map<String, Any> = linkedMapOf("error" to "export_too_large", "maxRows" to maxRows)

                /** attachment; filename="<segment>.<format>". */
                fun contentDisposition(segment: String, format: String): String =
                    "attachment; filename=\"" + segment + "." + format + "\""

                /** The Content-Type of a successful export. */
                fun contentType(format: String): String = when (format) {
                    CSV -> "text/csv; charset=utf-8"
                    XML -> "application/xml"
                    JSON -> "application/json"
                    else -> throw IllegalArgumentException("not an export format: " + format)
                }

                // -----------------------------------------------------------------------
                // Cells
                // -----------------------------------------------------------------------

                /** One cell in wire form: its text, or null for a null; [guarded] marks a string-valued cell. */
                class Cell(val text: String?, val guarded: Boolean)

                private val NULL = Cell(null, false)

                /** A string-valued cell (string, enum symbol, uri): subject to the formula-injection guard. */
                fun text(value: Any?): Cell = if (value == null) NULL else Cell(value.toString(), true)

                /** A cell that is never guarded (number, date, time, timestamp, uuid, boolean, currency).
                 *  A time and a zone-less timestamp keep their seconds, as Jackson's JSR-310 serializers write them. */
                fun raw(value: Any?): Cell = when (value) {
                    null -> NULL
                    is LocalTime -> Cell(value.format(DateTimeFormatter.ISO_LOCAL_TIME), false)
                    is LocalDateTime -> Cell(value.format(DateTimeFormatter.ISO_LOCAL_DATE_TIME), false)
                    else -> Cell(value.toString(), false)
                }
            """
        )
        w.blank()
        if (duration) {
            // A member of the object, one level in.
            w.indented {
                w.text(
                    """
                        /** A field.duration in its canonical ISO-8601 wire form ([-]PT[nH][nM][n[.f]S], to the
                         *  nanosecond), as the list route writes it; Duration.toString() differs for a negative span. */
                        fun duration(value: java.time.Duration?): Cell {
                            if (value == null) return NULL
                            val mag = if (value.isNegative) value.negated() else value
                            val total = mag.seconds
                            val nanos = mag.nano.toLong()
                            if (total == 0L && nanos == 0L) return Cell("PT0S", false)
                            val b = StringBuilder(if (value.isNegative) "-PT" else "PT")
                            if (total / 3600 > 0) b.append(total / 3600).append('H')
                            if (total % 3600 / 60 > 0) b.append(total % 3600 / 60).append('M')
                            if (total % 60 > 0 || nanos > 0) {
                                b.append(total % 60)
                                if (nanos > 0) b.append('.').append(nanos.toString().padStart(9, '0').trimEnd('0'))
                                b.append('S')
                            }
                            return Cell(b.toString(), false)
                        }
                    """
                )
            }
            w.blank()
        }
        w.text(
            """
                /** A decimal as the wire setting writes it: under "string" canonical plain notation (no
                 *  exponent, no trailing fraction zeros, zero as 0), under "native" as Jackson writes it. */
                fun decimal(value: BigDecimal?): Cell {
                    if (value == null) return NULL
                    if (!DECIMALS_AS_STRING) return Cell(value.toString(), false)
                    return Cell(if (value.signum() == 0) "0" else value.stripTrailingZeros().toPlainString(), false)
                }

                /** An array or a map, as compact JSON text. */
                fun json(value: Any?): Cell = if (value == null) NULL else Cell(JSON_MAPPER.writeValueAsString(value), false)

                // -----------------------------------------------------------------------
                // CSV
                // -----------------------------------------------------------------------

                /** RFC 4180 CSV: a header row, then one record per row, CRLF after every record. */
                fun csv(names: List<String>, rows: List<List<Cell>>): ByteArray {
                    val out = StringBuilder()
                    if (EXPORT_CSV_BOM) out.append('﻿')
                    out.append(names.joinToString(",") { quote(it) }).append("\r\n")
                    for (row in rows) out.append(row.joinToString(",") { csvCell(it) }).append("\r\n")
                    return out.toString().toByteArray(Charsets.UTF_8)
                }

                /** One cell: null is empty, a guarded string is prefixed with an apostrophe when it starts
                 *  like a formula, then the text is quoted when it needs to be. */
                internal fun csvCell(cell: Cell): String {
                    var value = cell.text ?: return ""
                    if (cell.guarded && value.isNotEmpty()) {
                        val first = value[0]
                        if (first == '=' || first == '+' || first == '-' || first == '@' || first == '\t' || first == '\r') {
                            value = "'" + value
                        }
                    }
                    return quote(value)
                }

                private fun quote(value: String): String =
                    if (value.any { it == '"' || it == ',' || it == '\r' || it == '\n' }) {
                        "\"" + value.replace("\"", "\"\"") + "\""
                    } else {
                        value
                    }

                // -----------------------------------------------------------------------
                // XML
                // -----------------------------------------------------------------------

                /** <root><row><field>value</field>...</row>...</root>: UTF-8, no declaration, no indentation. */
                fun xml(root: String, names: List<String>, rows: List<List<Cell>>): ByteArray {
                    val bytes = ByteArrayOutputStream()
                    val w = XMLOutputFactory.newFactory().createXMLStreamWriter(bytes, "UTF-8")
                    w.writeStartElement(root)
                    if (EXPORT_XML_NIL) w.writeNamespace("xsi", XSI_NS)
                    for (row in rows) {
                        w.writeStartElement("row")
                        for (i in names.indices) {
                            val value = row[i].text
                            if (value == null) {
                                w.writeEmptyElement(names[i])
                                if (EXPORT_XML_NIL) w.writeAttribute("xsi", XSI_NS, "nil", "true")
                            } else {
                                w.writeStartElement(names[i])
                                w.writeCharacters(xmlText(value))
                                w.writeEndElement()
                            }
                        }
                        w.writeEndElement()
                    }
                    w.writeEndElement()
                    w.close()
                    return bytes.toByteArray()
                }

                /** A character XML 1.0 cannot hold becomes U+FFFD; the writer escapes & < >. */
                private fun xmlText(value: String): String {
                    if (value.all { xmlOk(it) }) return value
                    return value.map { if (xmlOk(it)) it else '�' }.joinToString("")
                }

                private fun xmlOk(c: Char): Boolean =
                    c == '\t' || c == '\n' || c == '\r' || (c in ' '..'퟿') || (c in ''..'�') || c.isSurrogate()
            }
            """
        )
        return w.toString()
    }

    companion object {
        const val ARG_MAX_ROWS = "maxRows"
        const val ARG_XML_NULLS = "xmlNulls"
        const val ARG_CSV_BOM = "csvBom"
        const val ARG_WRITER_PACKAGE = "writerPackage"

        /** The most rows one export answers when no [ARG_MAX_ROWS] is given. */
        const val DEFAULT_MAX_ROWS = 100_000

        const val XML_NULLS_EMPTY = "empty"
        const val XML_NULLS_NIL = "nil"

        /** The simple name of the shared writer. */
        const val WRITER_NAME = "ReportExportWriter"

        /**
         * Columns exported for an entity or projection's `?format=csv` list:
         * `layout.dataGrid @columns` when present and non-empty, else every declared field.
         * Credentials (`@secret` or `view.password`) are always excluded.
         * Kept in one function so a later PR can add the object's `list` view group here.
         */
        @JvmStatic
        fun listExportColumns(entity: MetaObject): List<MetaField<*>> {
            val all = ancestorFirstFields(entity)
            val credentials = all
                .filter { KotlinGenUtil.isCredentialField(it) }
                .map { it.name }
                .toSet()
            val byName = all.associateBy { it.name }
            for (grid in entity.getChildren(DataGridLayout::class.java, true)) {
                if (!grid.hasMetaAttr(DataGridLayout.ATTR_COLUMNS)) continue
                val raw = grid.getMetaAttr(DataGridLayout.ATTR_COLUMNS).value
                val colNames: List<String> = when (raw) {
                    is List<*> -> raw.mapNotNull { it?.toString() }
                    is Array<*> -> raw.mapNotNull { it?.toString() }
                    else -> emptyList()
                }
                if (colNames.isNotEmpty()) {
                    val chosen = mutableListOf<MetaField<*>>()
                    val seen = HashSet<String>()
                    for (name in colNames) {
                        val f = byName[name]
                        if (f != null && f.name !in credentials && seen.add(f.name)) chosen.add(f)
                    }
                    if (chosen.isNotEmpty()) return chosen
                }
            }
            return all.filter { it.name !in credentials }
        }

        private fun ancestorFirstFields(entity: MetaObject): List<MetaField<*>> {
            val chain = mutableListOf<MetaObject>()
            var cur: MetaObject? = entity
            while (cur != null) {
                chain.add(cur)
                cur = cur.superObject
            }
            chain.reverse()
            val ordered = LinkedHashMap<String, MetaField<*>>()
            for (node in chain) {
                for (f in node.getChildren(MetaField::class.java, false)) {
                    ordered[f.name] = f
                }
            }
            return ordered.values.toList()
        }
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
        PackageMapping.splitFqn(md.name).second + "Export.kt"
}

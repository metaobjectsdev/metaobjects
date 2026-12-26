package com.metaobjects.integration.kotlin.api.projection.generated

import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.databind.SerializationFeature
import com.fasterxml.jackson.datatype.jsr310.JavaTimeModule
import com.fasterxml.jackson.module.kotlin.registerKotlinModule
import com.metaobjects.integration.kotlin.api.TomcatHost
import com.metaobjects.generator.RunAware
import com.metaobjects.generator.kotlin.KotlinEntityGenerator
import com.metaobjects.generator.kotlin.KotlinExposedTableGenerator
import com.metaobjects.generator.kotlin.KotlinFilterAllowlistGenerator
import com.metaobjects.generator.kotlin.KotlinNamesGenerator
import com.metaobjects.generator.kotlin.KotlinReportExportGenerator
import com.metaobjects.generator.kotlin.KotlinSpringControllerGenerator
import com.metaobjects.loader.uri.URIHelper
import com.metaobjects.metadata.ktx.loadUris
import com.tschuchort.compiletesting.KotlinCompilation
import com.tschuchort.compiletesting.SourceFile
import org.jetbrains.exposed.sql.Database
import org.jetbrains.exposed.sql.SchemaUtils
import org.jetbrains.exposed.sql.Table
import org.jetbrains.exposed.sql.transactions.transaction
import java.net.URI
import java.nio.file.Files
import java.nio.file.Path
import java.util.concurrent.atomic.AtomicInteger
import kotlin.io.path.isRegularFile
import kotlin.io.path.readText

/**
 * F22 — host the GENERATED Kotlin Spring controllers (`InvoiceSummaryController`,
 * `InvoiceLedgerController`, `InvoiceRegisterController`, `InvoiceStubController`) for the view-only projection corpus over
 * real HTTP (one embedded Tomcat) and drive the `projection/` scenarios against them. Mirrors [com.metaobjects.integration.kotlin.api.writethrough.generated.GeneratedWriteThroughControllerHarness].
 *
 * Mechanism:
 *  1. Load `fixtures/api-contract-conformance/projection/meta.json`.
 *  2. Run the codegen-kotlin generators. The emitted read-only `InvoiceSummaryController`
 *     (list + get + a 405 on every write verb) is hosted UNMODIFIED — a failing scenario is
 *     a generator bug, never something fixed by hand-editing emitted code.
 *  3. Compile every emitted `.kt` via kotlin-compile-testing. This is also the only thing
 *     that proves the emitted read-only controller COMPILES: the codegen-compile gate
 *     excludes the framework-bound route tier in every port by design.
 *  4. Per scenario: fresh in-memory H2 (PostgreSQL mode), `SchemaUtils.create(InvoiceTable)`,
 *     then HAND-EXEC `CREATE VIEW` for each projection (Exposed cannot create a view — each
 *     generated `<Projection>Table` is a SELECT-only binding), then seed `invoices`.
 *  5. Serve the controllers from an embedded Tomcat over a real socket ([TomcatHost]).
 *
 * Each view's column list and aliases are spelled from the generated `<Projection>Table`'s own
 * columns, so a view cannot disagree with the Exposed binding that reads it. `InvoiceLedger` is
 * keyed on `number`, which the view aliases from `id`: it has NO `id` column. `InvoiceStub`
 * declares no identity and carries an `id` column all the same.
 */
@OptIn(org.jetbrains.kotlin.compiler.plugin.ExperimentalCompilerApi::class)
class GeneratedProjectionControllerHarness(
    corpusRoot: Path,
    genDir: Path,
    private val invoices: List<Map<String, Any?>>,
) : AutoCloseable {

    private val mapper: ObjectMapper = ObjectMapper()
        .registerKotlinModule()
        .registerModule(JavaTimeModule())
        .disable(SerializationFeature.WRITE_DATES_AS_TIMESTAMPS)

    private val controllerClasses: List<Class<*>>
    private val invoiceTable: Table
    /** Generated `<Projection>Table` object per projection name. */
    private val viewTables: Map<String, Table>
    private val dbSeq = AtomicInteger(0)
    private var host: TomcatHost? = null
    /** ADR-0058 — the project's naming.columns rule, read from this corpus's config. */
    private val columnsRule: String

    init {
        val metaJson = corpusRoot.resolve("projection/meta.json")
        val uri: URI = URIHelper.toURI("model:file:" + metaJson.toAbsolutePath().toString().replace('\\', '/'))
        val loader = loadUris("api-contract-projection-generated", listOf(uri))
        // ADR-0058 — this corpus's committed .metaobjects/config.json (at corpusRoot,
        // fixtures/api-contract-conformance/) declares naming.columns: literal; every field
        // here declares no @column, so the generated columns and the runtime's reads of them
        // depend on this. Read with the SAME NeutralConfig reader every port uses.
        loader.root.physicalNaming =
            com.metaobjects.config.SourceResolver.resolvePhysicalNaming(corpusRoot)
        // ADR-0019 Amendment 2: the same file pins wire (decimals: string, nullMembers: omit), so the
        // generated serializers write the portable form. Discovered by walking up from the meta file, so a
        // sub-corpus directory (jsonb/, m2m/, ...) reads the config at the api-contract corpus root.
        loader.root.wireFormat = com.metaobjects.config.SourceResolver
            .discoverWireFormat(listOf(java.nio.file.Path.of(corpusRoot.toString(), "meta.json").toUri()))
            .orElse(com.metaobjects.config.WireFormat.DEFAULT)
        columnsRule = loader.root.physicalNaming.columns()

        val srcDir = genDir.resolve("src")
        Files.createDirectories(srcDir)
        val generators = listOf(
            KotlinEntityGenerator(),
            KotlinNamesGenerator(),
            KotlinExposedTableGenerator(),
            KotlinFilterAllowlistGenerator(),
            KotlinReportExportGenerator(),
            KotlinSpringControllerGenerator(),
        )
        for (g in generators) {
            if (g is RunAware) g.setRun(generators)
            g.setArgs(mapOf("outputDir" to srcDir.toString(), "useNames" to "true", "maxRows" to "60"))
            g.execute(loader)
        }

        // Every projection's controller must have been emitted at all — otherwise this fails
        // downstream as a ClassNotFoundException with no hint that the emit gate, and not
        // the harness, was the cause.
        for (name in PROJECTIONS) {
            val emittedController = srcDir.resolve("acme/sales/${name}Controller.kt")
            check(Files.exists(emittedController)) {
                "no controller was generated for the $name projection at $emittedController " +
                    "— the F22 emit gate did not admit it"
            }
        }

        val sources = Files.walk(srcDir).use { stream ->
            stream.filter { it.isRegularFile() && it.toString().endsWith(".kt") }
                .map { path -> SourceFile.kotlin(srcDir.relativize(path).toString().replace('/', '_'), path.readText()) }
                .toList()
        }
        check(sources.isNotEmpty()) { "no generated .kt sources under $srcDir" }

        val result = KotlinCompilation().apply {
            this.sources = sources
            inheritClassPath = true
            messageOutputStream = System.out
        }.compile()
        check(result.exitCode == KotlinCompilation.ExitCode.OK) {
            "generated Kotlin failed to compile:\n${result.messages}"
        }

        this.controllerClasses = PROJECTIONS.map { result.classLoader.loadClass("$ENTITY_PKG.${it}Controller") }
        this.invoiceTable = result.classLoader.loadClass(INVOICE_TABLE_FQCN)
            .getDeclaredField("INSTANCE").get(null) as Table
        this.viewTables = PROJECTIONS.associateWith {
            result.classLoader.loadClass("$ENTITY_PKG.${it}Table").getDeclaredField("INSTANCE").get(null) as Table
        }
    }

    /** Rebuild a fresh in-memory H2 + view + seed + controller + Tomcat. */
    fun reset() {
        val dbName = "projection_invoice_${dbSeq.incrementAndGet()}"
        val db = Database.connect("jdbc:h2:mem:$dbName;DB_CLOSE_DELAY=-1;MODE=PostgreSQL", driver = "org.h2.Driver")
        transaction(db) {
            SchemaUtils.create(invoiceTable)
            for ((name, view) in VIEWS) {
                val table = viewTables.getValue(name)
                // view column (the generated Exposed column's physical name) <- `invoices` column
                val select = view.columns.joinToString(", ") { (viewCol, baseCol) ->
                    val target = table.columns.first {
                        it.name == com.metaobjects.database.ColumnNaming.apply(viewCol, columnsRule)
                    }
                    "${identity(column(baseCol))} AS ${identity(target)}"
                }
                exec("CREATE VIEW ${view.name} AS SELECT $select FROM ${identity(invoiceTable)}")
            }
            val cols = SEED_FIELDS.map { field -> column(field) }
            val colList = cols.joinToString(", ") { identity(it) }
            for (row in invoices) {
                val values = SEED_FIELDS.joinToString(", ") { field -> literal(row[field]) }
                exec("INSERT INTO ${identity(invoiceTable)} ($colList) VALUES ($values)")
            }
        }

        val controllers = controllerClasses.map { it.getDeclaredConstructor().newInstance() }
        host?.close()
        host = TomcatHost.start(mapper, *controllers.toTypedArray())
    }

    /**
     * The generated Exposed column for a metadata field name. Looked up by the PHYSICAL name
     * the generator chose — this corpus's naming.columns rule (ADR-0058), read from the SAME
     * loaded root the generators resolved it from — so the seed follows whatever the
     * generator emitted rather than a spelling hardcoded here that could drift from it.
     */
    private fun column(field: String) =
        invoiceTable.columns.firstOrNull { it.name == com.metaobjects.database.ColumnNaming.apply(field, columnsRule) }
            ?: error(
                "no column for metadata field '$field' on ${invoiceTable.tableName}; " +
                    "columns=${invoiceTable.columns.map { it.name }}",
            )

    fun exchange(method: String, path: String, jsonBody: Any?): Response {
        val server = host ?: error("reset() must be called before exchange(...)")
        val res = server.exchange(method, path, jsonBody?.let { mapper.writeValueAsString(it) })
        return Response(res.status, res.body, res.headers)
    }

    fun parseBody(body: String?): Any? = TomcatHost.parseBody(mapper, body)

    override fun close() {
        host?.close() // H2 in-mem is reclaimed at JVM exit (DB_CLOSE_DELAY=-1).
    }

    data class Response(val status: Int, val body: String, val headers: Map<String, String> = emptyMap())

    private companion object {
        const val ENTITY_PKG = "acme.sales"
        const val INVOICE_TABLE_FQCN = "$ENTITY_PKG.InvoiceTable"

        /** The corpus's view-only projections, each mounted and served. */
        val PROJECTIONS = listOf("InvoiceSummary", "InvoiceLedger", "InvoiceRegister", "InvoiceStub")

        /** The seed row keys, in `invoices` column order. */
        val SEED_FIELDS = listOf("id", "reference", "status", "amountCents", "discount", "weight")

        class ViewSpec(val name: String, val columns: List<Pair<String, String>>)

        /** Each projection's view: (projection field -> `invoices` field) pairs. */
        val VIEWS = mapOf(
            "InvoiceSummary" to ViewSpec("v_invoice_summary", listOf(
                "id" to "id", "reference" to "reference", "status" to "status", "amountCents" to "amountCents")),
            // Keyed on `number`; the view has NO `id` column.
            "InvoiceLedger" to ViewSpec("v_invoice_ledger", listOf(
                "number" to "id", "reference" to "reference", "discount" to "discount", "weight" to "weight")),
            // Keyed on `regNo`, the identity omitting `@fields` (derived); the view has NO `id` column.
            "InvoiceRegister" to ViewSpec("v_invoice_register", listOf("regNo" to "id", "reference" to "reference")),
            // No declared identity; the view carries an `id` column all the same.
            "InvoiceStub" to ViewSpec("v_invoice_stub", listOf("id" to "id", "reference" to "reference")),
        )

        fun literal(v: Any?): String = when (v) {
            null -> "NULL"
            is Number -> v.toString()
            is Boolean -> v.toString()
            else -> "'" + v.toString().replace("'", "''") + "'"
        }
    }
}

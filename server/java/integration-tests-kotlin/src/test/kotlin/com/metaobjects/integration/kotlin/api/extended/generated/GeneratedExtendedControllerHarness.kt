package com.metaobjects.integration.kotlin.api.extended.generated

import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.databind.SerializationFeature
import com.fasterxml.jackson.datatype.jsr310.JavaTimeModule
import com.fasterxml.jackson.module.kotlin.registerKotlinModule
import com.metaobjects.integration.kotlin.api.TomcatHost
import com.metaobjects.generator.kotlin.KotlinEntityGenerator
import com.metaobjects.generator.kotlin.KotlinExposedTableGenerator
import com.metaobjects.generator.kotlin.KotlinFilterAllowlistGenerator
import com.metaobjects.generator.kotlin.KotlinNamesGenerator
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
 * Host the GENERATED Kotlin Spring `OrderController` and `OrderListingController` for the `extended`
 * corpus over real HTTP. `OrderListing` extends `Order` and adds only the read-only view
 * `v_order_listing` and a `customerName` read from `Customer`, so both controllers write the one
 * generated `OrderTable`, and `OrderListingController` reads the generated `OrderListingView`.
 *
 * Same mechanism as
 * [com.metaobjects.integration.kotlin.api.writethrough.generated.GeneratedWriteThroughControllerHarness]:
 * generate, compile, a fresh in-memory H2 (PostgreSQL mode) per scenario with a hand-created view
 * (Exposed cannot create one), and an embedded Tomcat ([TomcatHost]).
 */
@OptIn(org.jetbrains.kotlin.compiler.plugin.ExperimentalCompilerApi::class)
class GeneratedExtendedControllerHarness(
    corpusRoot: Path,
    genDir: Path,
    private val customers: List<Map<String, Any?>>,
    private val orders: List<Map<String, Any?>>,
) : AutoCloseable {

    private val mapper: ObjectMapper = ObjectMapper()
        .registerKotlinModule()
        .registerModule(JavaTimeModule())
        .disable(SerializationFeature.WRITE_DATES_AS_TIMESTAMPS)

    private val controllerClasses: List<Class<*>>
    private val customerTable: Table
    private val orderTable: Table
    private val dbSeq = AtomicInteger(0)
    private var host: TomcatHost? = null
    private val customerIdColumn: String
    private val customerNameColumn: String

    init {
        val metaJson = corpusRoot.resolve("extended/meta.json")
        val uri: URI = URIHelper.toURI("model:file:" + metaJson.toAbsolutePath().toString().replace('\\', '/'))
        val loader = loadUris("api-contract-extended-generated", listOf(uri))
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

        // The physical name `Order.customerId` resolves to, under the SAME rule the
        // generators below resolve it through — the hand-exec'd view/seed SQL in reset()
        // below must reference this, not a literal "customer_id" that only matched the
        // OLD per-port default.
        val listing = loader.metaObjects.first { it.shortName == "OrderListing" }
        customerIdColumn = com.metaobjects.database.ColumnNaming.resolve(listing.getMetaField("customerId"))
        customerNameColumn = com.metaobjects.database.ColumnNaming.resolve(listing.getMetaField("customerName"))

        val srcDir = genDir.resolve("src")
        Files.createDirectories(srcDir)
        for (g in listOf(
            KotlinEntityGenerator(),
            KotlinNamesGenerator(),
            KotlinExposedTableGenerator(),
            KotlinFilterAllowlistGenerator(),
            KotlinSpringControllerGenerator(),
        )) {
            g.setArgs(mapOf("outputDir" to srcDir.toString(), "useNames" to "true"))
            g.execute(loader)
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

        this.controllerClasses = CONTROLLER_FQCNS.map { result.classLoader.loadClass(it) }
        this.customerTable = result.classLoader.loadClass(CUSTOMER_TABLE_FQCN).getDeclaredField("INSTANCE").get(null) as Table
        this.orderTable = result.classLoader.loadClass(ORDER_TABLE_FQCN).getDeclaredField("INSTANCE").get(null) as Table
    }

    /** Rebuild a fresh in-memory H2 + view + seed + controller + Tomcat. */
    fun reset() {
        val dbName = "ext_order_${dbSeq.incrementAndGet()}"
        val db = Database.connect("jdbc:h2:mem:$dbName;DB_CLOSE_DELAY=-1;MODE=PostgreSQL", driver = "org.h2.Driver")
        transaction(db) {
            SchemaUtils.create(customerTable, orderTable) // customers first (Order FK → Customer)
            // Every mixed-case column here is QUOTED (and "name", which Exposed quotes too): Exposed quotes a mixed-case/non-all-lowercase
            // identifier in its own DDL to preserve case (e.g. a literal "customerId", under this
            // corpus's naming.columns: literal rule), and H2 (PostgreSQL mode, no DATABASE_TO_LOWER)
            // folds an unquoted reference to uppercase — which would not match that stored column.
            // `id` and `note` are safe unquoted in every naming.columns rule this corpus exercises.
            exec(
                "CREATE VIEW v_order_listing AS " +
                    "SELECT o.id AS id, o.\"$customerIdColumn\" AS \"$customerIdColumn\", o.note AS note, " +
                    "c.\"name\" AS \"$customerNameColumn\" " +
                    "FROM orders o JOIN customers c ON o.\"$customerIdColumn\" = c.id",
            )
            for (c in customers) {
                exec("INSERT INTO customers (id, \"name\") VALUES (${asLong(c["id"])}, ${sqlStr(c["name"])})")
            }
            for (o in orders) {
                exec(
                    "INSERT INTO orders (id, \"$customerIdColumn\", note) " +
                        "VALUES (${asLong(o["id"])}, ${asLong(o["customerId"])}, ${sqlStr(o["note"])})",
                )
            }
            // The seed states its ids, which does not move the column's own counter past them.
            exec("ALTER TABLE orders ALTER COLUMN id RESTART WITH ${orders.maxOf { asLong(it["id"]) } + 1}")
        }

        val validator = jakarta.validation.Validation.buildDefaultValidatorFactory().validator
        val controllers = controllerClasses.map {
            it.getDeclaredConstructor(ObjectMapper::class.java, jakarta.validation.Validator::class.java)
                .newInstance(mapper, validator)
        }
        host?.close()
        host = TomcatHost.start(mapper, *controllers.toTypedArray())
    }

    fun exchange(method: String, path: String, jsonBody: Any?): Response {
        val server = host ?: error("reset() must be called before exchange(...)")
        val res = server.exchange(method, path, jsonBody?.let { mapper.writeValueAsString(it) })
        return Response(res.status, res.body)
    }

    fun parseBody(body: String?): Any? = TomcatHost.parseBody(mapper, body)

    override fun close() {
        host?.close() // H2 in-mem is reclaimed at JVM exit (DB_CLOSE_DELAY=-1).
    }

    data class Response(val status: Int, val body: String)

    private companion object {
        const val ENTITY_PKG = "acme.orders"
        val CONTROLLER_FQCNS = listOf("$ENTITY_PKG.OrderController", "$ENTITY_PKG.OrderListingController")
        const val ORDER_TABLE_FQCN = "$ENTITY_PKG.OrderTable"
        const val CUSTOMER_TABLE_FQCN = "$ENTITY_PKG.CustomerTable"

        fun asLong(v: Any?): Long = (v as Number).toLong()
        fun sqlStr(v: Any?): String = "'" + (v as String).replace("'", "''") + "'"
    }
}

package com.metaobjects.integration.kotlin.api.keytypes.generated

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
import org.jetbrains.exposed.sql.Column
import org.jetbrains.exposed.sql.Database
import org.jetbrains.exposed.sql.SchemaUtils
import org.jetbrains.exposed.sql.Table
import org.jetbrains.exposed.sql.insert
import org.jetbrains.exposed.sql.transactions.transaction
import java.net.URI
import java.nio.file.Files
import java.nio.file.Path
import java.util.UUID
import java.util.concurrent.atomic.AtomicInteger
import kotlin.io.path.isRegularFile
import kotlin.io.path.readText

/**
 * Host the GENERATED Kotlin Spring controllers of the key-types corpus (a uuid-, a string- and an
 * int-keyed entity) over real HTTP (embedded Tomcat, in-memory H2). Same generate, compile, serve
 * mechanism as the enum-default harness; the three tables are seeded through Exposed's own columns.
 */
@OptIn(org.jetbrains.kotlin.compiler.plugin.ExperimentalCompilerApi::class)
class GeneratedKeyTypesControllerHarness(
    corpusRoot: Path,
    genDir: Path,
    private val seed: Map<String, List<Map<String, Any?>>>,
) : AutoCloseable {

    private val mapper: ObjectMapper = ObjectMapper()
        .registerKotlinModule()
        .registerModule(JavaTimeModule())
        .disable(SerializationFeature.WRITE_DATES_AS_TIMESTAMPS)

    private val controllerClasses: List<Class<*>>
    private val tables: Map<String, Table>
    private val dbSeq = AtomicInteger(0)
    private var host: TomcatHost? = null
    private var db: Database? = null

    init {
        val metaJson = corpusRoot.resolve("key-types/meta.json")
        val uri: URI = URIHelper.toURI("model:file:" + metaJson.toAbsolutePath().toString().replace('\\', '/'))
        val loader = loadUris("api-contract-key-types-generated", listOf(uri))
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

        val srcDir = genDir.resolve("src")
        Files.createDirectories(srcDir)
        for (g in listOf(
            KotlinEntityGenerator(),
            KotlinNamesGenerator(),
            KotlinExposedTableGenerator(),
            KotlinFilterAllowlistGenerator(),
            KotlinSpringControllerGenerator(),
        )) {
            // Task 6 — free compile-level proof that <Entity>Names const val references
            // actually resolve; useNames is ignored by every other generator. This is
            // also the write-through lane — the ONE existing corpus fixture that
            // exercises Names substitution against emitWriteThrough's TWO Exposed
            // objects (OrderTable + OrderView) sharing one entity's column names.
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

        this.controllerClasses = ENTITIES.map { result.classLoader.loadClass("$ENTITY_PKG.${it}Controller") }
        this.tables = ENTITIES.associate { entity ->
            val table = result.classLoader.loadClass("$ENTITY_PKG.${entity}Table").getDeclaredField("INSTANCE").get(null) as Table
            seedKey(entity) to table
        }
    }

    /** Rebuild a fresh in-memory H2 + seed + controller + Tomcat. */
    fun reset() {
        val dbName = "key_types_${dbSeq.incrementAndGet()}"
        val db = Database.connect("jdbc:h2:mem:$dbName;DB_CLOSE_DELAY=-1;MODE=PostgreSQL", driver = "org.h2.Driver")
        this.db = db
        transaction(db) {
            SchemaUtils.create(*tables.values.toTypedArray())
            for ((tableName, table) in tables) {
                for (row in seed.getValue(tableName)) {
                    table.insert { stmt ->
                        for ((name, raw) in row) {
                            @Suppress("UNCHECKED_CAST")
                            val col = table.columns.single { it.name == name } as Column<Any?>
                            // A uuid column is seeded from its text form, as the wire carries it.
                            stmt[col] = if (raw is String && col.columnType.sqlType().contains("UUID", ignoreCase = true)) {
                                UUID.fromString(raw)
                            } else {
                                raw
                            }
                        }
                    }
                }
            }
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
        const val ENTITY_PKG = "acme.keys"
        val ENTITIES = listOf("Device", "Country", "Level")

        /** The seed.json key (the table name) of an entity. */
        fun seedKey(entity: String): String = when (entity) {
            "Device" -> "devices"
            "Country" -> "countries"
            else -> "levels"
        }
    }
}

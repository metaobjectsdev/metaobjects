package com.metaobjects.integration.kotlin.api.appendonly.generated

import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.databind.SerializationFeature
import com.fasterxml.jackson.datatype.jsr310.JavaTimeModule
import com.fasterxml.jackson.module.kotlin.registerKotlinModule
import com.metaobjects.generator.kotlin.KotlinEntityGenerator
import com.metaobjects.generator.kotlin.KotlinExposedTableGenerator
import com.metaobjects.generator.kotlin.KotlinFilterAllowlistGenerator
import com.metaobjects.generator.kotlin.KotlinNamesGenerator
import com.metaobjects.generator.kotlin.KotlinSpringControllerGenerator
import com.metaobjects.integration.kotlin.api.TomcatHost
import com.metaobjects.loader.uri.URIHelper
import com.metaobjects.metadata.ktx.loadUris
import com.tschuchort.compiletesting.KotlinCompilation
import com.tschuchort.compiletesting.SourceFile
import jakarta.validation.Validation
import jakarta.validation.Validator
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

/** ADR-0074: host generated Kotlin Spring controllers for `fixtures/api-contract-conformance/append-only/`. */
@OptIn(org.jetbrains.kotlin.compiler.plugin.ExperimentalCompilerApi::class)
class GeneratedAppendOnlyControllerHarness(
    corpusRoot: Path,
    genDir: Path,
    private val seed: Map<String, List<Map<String, Any?>>>,
) : AutoCloseable {

    private val mapper: ObjectMapper = ObjectMapper()
        .registerKotlinModule()
        .registerModule(JavaTimeModule())
        .disable(SerializationFeature.WRITE_DATES_AS_TIMESTAMPS)

    private val validator: Validator = Validation.buildDefaultValidatorFactory().validator
    private val controllerClasses: List<Class<*>>
    private val tables: Map<String, Table>
    private val dbSeq = AtomicInteger(0)
    private var host: TomcatHost? = null

    init {
        val metaJson = corpusRoot.resolve("append-only/meta.json")
        val uri: URI = URIHelper.toURI("model:file:" + metaJson.toAbsolutePath().toString().replace('\\', '/'))
        val loader = loadUris("api-contract-append-only-generated", listOf(uri))
        loader.root.physicalNaming = com.metaobjects.config.SourceResolver.resolvePhysicalNaming(corpusRoot)
        loader.root.wireFormat = com.metaobjects.config.SourceResolver
            .discoverWireFormat(listOf(corpusRoot.resolve("meta.json").toUri()))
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
            g.setArgs(mapOf("outputDir" to srcDir.toString(), "useNames" to "true"))
            g.execute(loader)
        }

        val sources = Files.walk(srcDir).use { stream ->
            stream.filter { it.isRegularFile() && it.toString().endsWith(".kt") }
                .map { path -> SourceFile.kotlin(srcDir.relativize(path).toString().replace('/', '_'), path.readText()) }
                .toList()
        }
        val result = KotlinCompilation().apply {
            this.sources = sources
            inheritClassPath = true
            messageOutputStream = System.out
        }.compile()
        check(result.exitCode == KotlinCompilation.ExitCode.OK) {
            "generated Kotlin failed to compile:\n${result.messages}"
        }

        this.controllerClasses = ENTITIES.map { result.classLoader.loadClass("$PKG.${it}Controller") }
        this.tables = ENTITIES.associateWith {
            result.classLoader.loadClass("$PKG.${it}Table").getDeclaredField("INSTANCE").get(null) as Table
        }
    }

    fun reset() {
        val dbName = "append_only_${dbSeq.incrementAndGet()}"
        val db = Database.connect("jdbc:h2:mem:$dbName;DB_CLOSE_DELAY=-1;MODE=PostgreSQL", driver = "org.h2.Driver")
        transaction(db) {
            SchemaUtils.create(*tables.values.toTypedArray())
            seedTable("audit_entries", listOf("id", "actor", "message"))
            seedTable("inherited_entries", listOf("id", "origin", "detail"))
            seedTable("notes", listOf("id", "body"))
        }
        val controllers = controllerClasses.map {
            it.getDeclaredConstructor(ObjectMapper::class.java, Validator::class.java).newInstance(mapper, validator)
        }
        host?.close()
        host = TomcatHost.start(mapper, *controllers.toTypedArray())
    }

    private fun org.jetbrains.exposed.sql.Transaction.seedTable(tableName: String, cols: List<String>) {
        val rows = seed[tableName].orEmpty()
        var maxId = 0L
        for (row in rows) {
            val id = (row["id"] as? Number)?.toLong() ?: 0L
            if (id > maxId) maxId = id
            val vals = cols.joinToString(", ") { c -> literal(row[c]) }
            exec("INSERT INTO $tableName (${cols.joinToString(", ")}) VALUES ($vals)")
        }
        if (maxId > 0L) {
            exec("ALTER TABLE $tableName ALTER COLUMN id RESTART WITH ${maxId + 1}")
        }
    }

    fun exchange(method: String, path: String, jsonBody: Any?): Response {
        val server = host ?: error("reset() must be called before exchange(...)")
        val res = server.exchange(method, path, jsonBody?.let { mapper.writeValueAsString(it) })
        return Response(res.status, res.body)
    }

    fun parseBody(body: String?): Any? = TomcatHost.parseBody(mapper, body)

    override fun close() {
        host?.close()
    }

    data class Response(val status: Int, val body: String)

    private companion object {
        const val PKG = "acme.audit"
        val ENTITIES = listOf("AuditEntry", "InheritedEntry", "Note")

        fun literal(v: Any?): String = when (v) {
            null -> "NULL"
            is Number -> v.toString()
            is Boolean -> v.toString()
            else -> "'" + v.toString().replace("'", "''") + "'"
        }
    }
}

package com.metaobjects.integration.kotlin.api.groups.generated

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
 * Host the GENERATED Kotlin Spring controllers for the `groups` sub-corpus over real HTTP.
 */
@OptIn(org.jetbrains.kotlin.compiler.plugin.ExperimentalCompilerApi::class)
class GeneratedGroupsControllerHarness(
    corpusRoot: Path,
    genDir: Path,
    private val seeds: Map<String, List<Map<String, Any?>>>,
) : AutoCloseable {

    private val mapper: ObjectMapper = ObjectMapper()
        .registerKotlinModule()
        .registerModule(JavaTimeModule())
        .disable(SerializationFeature.WRITE_DATES_AS_TIMESTAMPS)

    private val controllerClasses: List<Class<*>>
    private val categoryTable: Table
    private val contactTable: Table
    private val articleTable: Table
    private val plainNoteTable: Table
    private val dbSeq = AtomicInteger(0)
    private var host: TomcatHost? = null

    private val internalCodeCol: String
    private val categoryIdCol: String
    private val internalFlagCol: String
    private val internalNoteCol: String
    private val categoryNameCol: String

    init {
        val metaJson = corpusRoot.resolve("groups/meta.json")
        val uri: URI = URIHelper.toURI("model:file:" + metaJson.toAbsolutePath().toString().replace('\\', '/'))
        val loader = loadUris("api-contract-groups-generated", listOf(uri))
        loader.root.physicalNaming =
            com.metaobjects.config.SourceResolver.resolvePhysicalNaming(corpusRoot)
        loader.root.wireFormat = com.metaobjects.config.SourceResolver
            .discoverWireFormat(listOf(corpusRoot.resolve("meta.json").toUri()))
            .orElse(com.metaobjects.config.WireFormat.DEFAULT)
        loader.root.apiSettings = com.metaobjects.config.SourceResolver
            .discoverApiSettings(listOf(corpusRoot.resolve("meta.json").toUri()))
            .orElse(com.metaobjects.config.ApiSettings.DEFAULT)

        val contact = loader.metaObjects.first { it.shortName == "Contact" }
        val listing = loader.metaObjects.first { it.shortName == "ArticleListing" }
        internalCodeCol = com.metaobjects.database.ColumnNaming.resolve(contact.getMetaField("internalCode"))
        categoryIdCol = com.metaobjects.database.ColumnNaming.resolve(listing.getMetaField("categoryId"))
        internalFlagCol = com.metaobjects.database.ColumnNaming.resolve(listing.getMetaField("internalFlag"))
        internalNoteCol = com.metaobjects.database.ColumnNaming.resolve(listing.getMetaField("internalNote"))
        categoryNameCol = com.metaobjects.database.ColumnNaming.resolve(listing.getMetaField("categoryName"))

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
        this.categoryTable = result.classLoader.loadClass("$ENTITY_PKG.CategoryTable").getDeclaredField("INSTANCE").get(null) as Table
        this.contactTable = result.classLoader.loadClass("$ENTITY_PKG.ContactTable").getDeclaredField("INSTANCE").get(null) as Table
        this.articleTable = result.classLoader.loadClass("$ENTITY_PKG.ArticleTable").getDeclaredField("INSTANCE").get(null) as Table
        this.plainNoteTable = result.classLoader.loadClass("$ENTITY_PKG.PlainNoteTable").getDeclaredField("INSTANCE").get(null) as Table
    }

    fun reset() {
        val dbName = "groups_api_${dbSeq.incrementAndGet()}"
        val db = Database.connect("jdbc:h2:mem:$dbName;DB_CLOSE_DELAY=-1;MODE=PostgreSQL", driver = "org.h2.Driver")
        transaction(db) {
            SchemaUtils.create(categoryTable, contactTable, articleTable, plainNoteTable)
            exec(
                "CREATE VIEW v_article_listing AS " +
                    "SELECT a.id AS id, a.\"$categoryIdCol\" AS \"$categoryIdCol\", a.title AS title, a.tag AS tag, " +
                    "a.\"$internalFlagCol\" AS \"$internalFlagCol\", a.\"$internalNoteCol\" AS \"$internalNoteCol\", " +
                    "c.\"name\" AS \"$categoryNameCol\" " +
                    "FROM articles a JOIN categories c ON a.\"$categoryIdCol\" = c.id",
            )
            val categories = seeds.getValue("categories")
            for (c in categories) {
                exec("INSERT INTO categories (id, \"name\") VALUES (${asLong(c["id"])}, ${sqlVal(c["name"])})")
            }
            exec("ALTER TABLE categories ALTER COLUMN id RESTART WITH ${categories.maxOf { asLong(it["id"]) } + 1}")

            val contacts = seeds.getValue("contacts")
            for (c in contacts) {
                exec(
                    "INSERT INTO contacts (id, \"name\", email, note, \"$internalCodeCol\") " +
                        "VALUES (${asLong(c["id"])}, ${sqlVal(c["name"])}, ${sqlVal(c["email"])}, ${sqlVal(c["note"])}, ${sqlVal(c["internalCode"])})",
                )
            }
            exec("ALTER TABLE contacts ALTER COLUMN id RESTART WITH ${contacts.maxOf { asLong(it["id"]) } + 1}")

            val articles = seeds.getValue("articles")
            for (a in articles) {
                exec(
                    "INSERT INTO articles (id, \"$categoryIdCol\", title, tag, \"$internalFlagCol\", \"$internalNoteCol\") " +
                        "VALUES (${asLong(a["id"])}, ${asLong(a["categoryId"])}, ${sqlVal(a["title"])}, ${sqlVal(a["tag"])}, ${sqlVal(a["internalFlag"])}, ${sqlVal(a["internalNote"])})",
                )
            }
            exec("ALTER TABLE articles ALTER COLUMN id RESTART WITH ${articles.maxOf { asLong(it["id"]) } + 1}")

            val plainNotes = seeds.getValue("plain_notes")
            for (n in plainNotes) {
                exec(
                    "INSERT INTO plain_notes (id, title, body) " +
                        "VALUES (${asLong(n["id"])}, ${sqlVal(n["title"])}, ${sqlVal(n["body"])})",
                )
            }
            exec("ALTER TABLE plain_notes ALTER COLUMN id RESTART WITH ${plainNotes.maxOf { asLong(it["id"]) } + 1}")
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
        host?.close()
    }

    data class Response(val status: Int, val body: String)

    private companion object {
        const val ENTITY_PKG = "acme.groups"
        val CONTROLLER_FQCNS = listOf(
            "$ENTITY_PKG.CategoryController",
            "$ENTITY_PKG.ContactController",
            "$ENTITY_PKG.ArticleController",
            "$ENTITY_PKG.ArticleListingController",
            "$ENTITY_PKG.PlainNoteController",
        )

        fun asLong(v: Any?): Long = (v as Number).toLong()
        fun sqlVal(v: Any?): String = if (v == null) "NULL" else "'" + v.toString().replace("'", "''") + "'"
    }
}

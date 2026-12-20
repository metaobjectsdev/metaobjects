package com.metaobjects.integration.kotlin.api.guarded.generated

import com.fasterxml.jackson.databind.DeserializationFeature
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.databind.SerializationFeature
import com.fasterxml.jackson.datatype.jsr310.JavaTimeModule
import com.fasterxml.jackson.module.kotlin.registerKotlinModule
import com.metaobjects.config.ApiSettings
import com.metaobjects.config.SourceResolver
import com.metaobjects.config.WireFormat
import com.metaobjects.generator.kotlin.KotlinEntityGenerator
import com.metaobjects.generator.kotlin.KotlinExposedTableGenerator
import com.metaobjects.generator.kotlin.KotlinFilterAllowlistGenerator
import com.metaobjects.generator.kotlin.KotlinNamesGenerator
import com.metaobjects.generator.kotlin.KotlinRelationsGenerator
import com.metaobjects.generator.kotlin.KotlinServiceGenerator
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
import java.lang.reflect.Method
import java.nio.file.Files
import java.nio.file.Path
import java.util.UUID
import java.util.concurrent.atomic.AtomicInteger
import kotlin.io.path.isRegularFile
import kotlin.io.path.readText

/**
 * Hosts the GENERATED guarded Kotlin controllers of `fixtures/api-contract-conformance/guarded/`
 * over real HTTP (embedded Tomcat) and Exposed on in-memory H2 (PostgreSQL mode):
 * `ItemController`, `ItemSummaryController`, `CategoryTotalsController`, and `AssetController`,
 * paired with `CatalogPolicy` from [KotlinServiceGenerator] and `Actors` from
 * [KotlinSpringControllerGenerator].
 */
@OptIn(org.jetbrains.kotlin.compiler.plugin.ExperimentalCompilerApi::class)
class GeneratedGuardedControllerHarness(
    corpusRoot: Path,
    genDir: Path,
    private val seed: Map<String, Any?>,
) : AutoCloseable {

    private val mapper: ObjectMapper = ObjectMapper()
        .registerKotlinModule()
        .disable(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES)
        .registerModule(JavaTimeModule())
        .disable(SerializationFeature.WRITE_DATES_AS_TIMESTAMPS)

    private val validator: Validator = Validation.buildDefaultValidatorFactory().validator
    private val classLoader: ClassLoader
    private val controllersFactory: Method
    private val seedDb: Method
    private val verifySpringDi: Method
    private val itemTable: Table
    private val tagTable: Table
    private val itemTagTable: Table
    private val assetTable: Table
    private val dbSeq = AtomicInteger(0)
    private val dbPrefix = "guarded_catalog_" + UUID.randomUUID().toString().replace("-", "")
    private var host: TomcatHost? = null

    init {
        val metaJson = corpusRoot.resolve("meta.json")
        val uri = URIHelper.toURI("model:file:" + metaJson.toAbsolutePath().toString().replace('\\', '/'))
        val loader = loadUris("api-contract-guarded-generated", listOf(uri))
        loader.root.physicalNaming = SourceResolver.resolvePhysicalNaming(corpusRoot)
        loader.root.wireFormat = SourceResolver.discoverWireFormat(listOf(corpusRoot.toUri())).orElse(WireFormat.DEFAULT)
        loader.root.apiSettings = SourceResolver.discoverApiSettings(listOf(corpusRoot.toUri())).orElse(ApiSettings.DEFAULT)
        check(loader.root.apiSettings.isGuardRequired) { "expected api.guard=required in $corpusRoot" }

        val srcDir = genDir.resolve("src")
        Files.createDirectories(srcDir)
        for (g in listOf(
            KotlinEntityGenerator(),
            KotlinNamesGenerator(),
            KotlinExposedTableGenerator(),
            KotlinRelationsGenerator(),
            KotlinFilterAllowlistGenerator(),
            KotlinServiceGenerator(),
            KotlinSpringControllerGenerator(),
        )) {
            g.setArgs(mapOf("outputDir" to srcDir.toString()))
            g.execute(loader)
        }

        val pkgDir = srcDir.resolve(PKG.replace('.', '/'))
        for (f in listOf(
            "Actors.kt", "MetaOperations.kt", "CatalogPolicy.kt",
            "ItemController.kt", "ItemSummaryController.kt",
            "CategoryTotalsController.kt", "AssetController.kt",
        )) {
            check(Files.exists(pkgDir.resolve(f))) { "not generated: ${pkgDir.resolve(f)}" }
        }
        Files.writeString(pkgDir.resolve("HandCatalog.kt"), HAND_CATALOG)

        val sources = Files.walk(srcDir).use { stream ->
            stream.filter { it.isRegularFile() && it.toString().endsWith(".kt") }
                .map { SourceFile.kotlin(srcDir.relativize(it).toString().replace('/', '_'), it.readText()) }
                .toList()
        }
        val result = KotlinCompilation().apply {
            this.sources = sources
            inheritClassPath = true
            messageOutputStream = System.out
        }.compile()
        check(result.exitCode == KotlinCompilation.ExitCode.OK) {
            "generated guarded Kotlin failed to compile:\n${result.messages}"
        }

        classLoader = result.classLoader
        val hand = classLoader.loadClass("$PKG.HandCatalog")
        controllersFactory = hand.getMethod("controllers", ObjectMapper::class.java, Validator::class.java)
        seedDb = hand.getMethod("seed", Map::class.java)
        verifySpringDi = hand.getMethod("verifySpringContextRequiresPolicyAndActors", ObjectMapper::class.java, Validator::class.java)
        itemTable = classLoader.loadClass("$PKG.ItemTable").getDeclaredField("INSTANCE").get(null) as Table
        tagTable = classLoader.loadClass("$PKG.TagTable").getDeclaredField("INSTANCE").get(null) as Table
        itemTagTable = classLoader.loadClass("$PKG.ItemTagTable").getDeclaredField("INSTANCE").get(null) as Table
        assetTable = classLoader.loadClass("$PKG.AssetTable").getDeclaredField("INSTANCE").get(null) as Table
    }

    /** Prove Spring fails to start a guarded controller without Policy or Actors, and starts with both. */
    fun verifySpringContextStartup() {
        verifySpringDi.invoke(null, mapper, validator)
    }

    fun reset() {
        val dbName = "${dbPrefix}_${dbSeq.incrementAndGet()}"
        val db = Database.connect("jdbc:h2:mem:$dbName;DB_CLOSE_DELAY=-1;MODE=PostgreSQL", driver = "org.h2.Driver")
        transaction(db) {
            SchemaUtils.create(itemTable, tagTable, itemTagTable, assetTable)
        }
        seedDb.invoke(null, seed)

        @Suppress("UNCHECKED_CAST")
        val controllers = controllersFactory.invoke(null, mapper, validator) as Array<Any>
        host?.close()
        host = TomcatHost.start(mapper, *controllers)
    }

    fun exchange(method: String, path: String, jsonBody: Any?, headers: Map<String, String>): TomcatHost.Response {
        val server = host ?: error("reset() must be called before exchange(...)")
        return server.exchange(method, path, jsonBody?.let { mapper.writeValueAsString(it) }, headers)
    }

    fun parseBody(body: String?): Any? = TomcatHost.parseBody(mapper, body)

    override fun close() {
        host?.close()
    }

    private companion object {
        const val PKG = "acme.catalog"

        val HAND_CATALOG = """
            package acme.catalog

            import com.fasterxml.jackson.databind.ObjectMapper
            import jakarta.validation.Validator
            import org.jetbrains.exposed.sql.insert
            import org.jetbrains.exposed.sql.transactions.transaction
            import org.springframework.beans.factory.UnsatisfiedDependencyException
            import org.springframework.context.annotation.AnnotationConfigApplicationContext

            object HandCatalog {
                data class Actor(val name: String, val grants: Set<String>)

                fun actors(): Actors<Actor?> = Actors { request ->
                    val name = request.getHeader("x-actor")
                    if (name.isNullOrEmpty()) null
                    else {
                        val grants = request.getHeader("x-grants")
                        Actor(name, if (grants.isNullOrEmpty()) emptySet() else grants.split(",").toSet())
                    }
                }

                fun policy(): CatalogPolicy<Actor?> = CatalogPolicy { request ->
                    request.actor != null && request.permission in request.actor.grants
                }

                @JvmStatic
                fun controllers(mapper: ObjectMapper, validator: Validator): Array<Any> {
                    val p = policy()
                    val a = actors()
                    return arrayOf(
                        ItemController(mapper, validator, p, a),
                        ItemSummaryController(p, a),
                        CategoryTotalsController(p, a),
                        AssetController(mapper, validator, p, a),
                    )
                }

                @JvmStatic
                @Suppress("UNCHECKED_CAST")
                fun seed(seed: Map<String, Any?>) {
                    transaction {
                        exec(
                            "CREATE VIEW ${'$'}{identity(ItemSummaryTable)} AS " +
                                "SELECT ${'$'}{identity(ItemTable.id)} AS ${'$'}{identity(ItemSummaryTable.id)}, " +
                                "${'$'}{identity(ItemTable.name)} AS ${'$'}{identity(ItemSummaryTable.name)}, " +
                                "${'$'}{identity(ItemTable.priceCents)} AS ${'$'}{identity(ItemSummaryTable.priceCents)} " +
                                "FROM ${'$'}{identity(ItemTable)}"
                        )
                        exec(
                            "CREATE VIEW ${'$'}{identity(CategoryTotalsTable)} AS " +
                                "SELECT ${'$'}{identity(ItemTable.category)} AS ${'$'}{identity(CategoryTotalsTable.category)}, " +
                                "COUNT(${'$'}{identity(ItemTable.id)}) AS ${'$'}{identity(CategoryTotalsTable.items)}, " +
                                "SUM(${'$'}{identity(ItemTable.priceCents)}) AS ${'$'}{identity(CategoryTotalsTable.totalPriceCents)} " +
                                "FROM ${'$'}{identity(ItemTable)} GROUP BY ${'$'}{identity(ItemTable.category)}"
                        )
                        val items = seed["items"] as? List<Map<String, Any?>> ?: emptyList()
                        for (r in items) {
                            ItemTable.insert {
                                it[id] = (r["id"] as Number).toLong()
                                it[name] = r["name"] as String
                                it[category] = r["category"] as String
                                it[priceCents] = (r["priceCents"] as Number).toLong()
                            }
                        }
                        val tags = seed["tags"] as? List<Map<String, Any?>> ?: emptyList()
                        for (r in tags) {
                            TagTable.insert {
                                it[id] = (r["id"] as Number).toLong()
                                it[name] = r["name"] as String
                            }
                        }
                        val links = seed["item_tags"] as? List<Map<String, Any?>> ?: emptyList()
                        for (r in links) {
                            ItemTagTable.insert {
                                it[itemId] = (r["itemId"] as Number).toLong()
                                it[tagId] = (r["tagId"] as Number).toLong()
                            }
                        }
                        val assets = seed["assets"] as? List<Map<String, Any?>> ?: emptyList()
                        for (r in assets) {
                            AssetTable.insert {
                                it[id] = (r["id"] as Number).toLong()
                                it[kind] = AssetKind.valueOf(r["kind"] as String)
                                it[title] = r["title"] as String
                                it[pages] = (r["pages"] as? Number)?.toInt()
                                it[durationSec] = (r["durationSec"] as? Number)?.toInt()
                            }
                        }
                        // Advance auto-increment sequences past the seeded ids (1..3 / 1..2).
                        exec("ALTER TABLE ${'$'}{identity(ItemTable)} ALTER COLUMN ${'$'}{identity(ItemTable.id)} RESTART WITH 100")
                        exec("ALTER TABLE ${'$'}{identity(TagTable)} ALTER COLUMN ${'$'}{identity(TagTable.id)} RESTART WITH 100")
                        exec("ALTER TABLE ${'$'}{identity(AssetTable)} ALTER COLUMN ${'$'}{identity(AssetTable.id)} RESTART WITH 100")
                    }
                }

                @JvmStatic
                fun verifySpringContextRequiresPolicyAndActors(mapper: ObjectMapper, validator: Validator) {
                    AnnotationConfigApplicationContext().use { ctx ->
                        ctx.classLoader = HandCatalog::class.java.classLoader
                        ctx.registerBean(ObjectMapper::class.java, java.util.function.Supplier { mapper })
                        ctx.registerBean(Validator::class.java, java.util.function.Supplier { validator })
                        ctx.register(ItemController::class.java)
                        try {
                            ctx.refresh()
                            throw AssertionError("Spring context started without CatalogPolicy and Actors beans")
                        } catch (_: UnsatisfiedDependencyException) {
                            // expected
                        }
                    }
                    AnnotationConfigApplicationContext().use { ctx ->
                        ctx.classLoader = HandCatalog::class.java.classLoader
                        ctx.registerBean(ObjectMapper::class.java, java.util.function.Supplier { mapper })
                        ctx.registerBean(Validator::class.java, java.util.function.Supplier { validator })
                        ctx.registerBean(CatalogPolicy::class.java, java.util.function.Supplier { policy() })
                        ctx.register(ItemController::class.java)
                        try {
                            ctx.refresh()
                            throw AssertionError("Spring context started without Actors bean")
                        } catch (_: UnsatisfiedDependencyException) {
                            // expected
                        }
                    }
                    AnnotationConfigApplicationContext().use { ctx ->
                        ctx.classLoader = HandCatalog::class.java.classLoader
                        ctx.registerBean(ObjectMapper::class.java, java.util.function.Supplier { mapper })
                        ctx.registerBean(Validator::class.java, java.util.function.Supplier { validator })
                        ctx.registerBean(CatalogPolicy::class.java, java.util.function.Supplier { policy() })
                        ctx.registerBean(Actors::class.java, java.util.function.Supplier { actors() })
                        ctx.register(ItemController::class.java)
                        ctx.refresh()
                        checkNotNull(ctx.getBean(ItemController::class.java))
                    }
                }
            }
        """.trimIndent() + "\n"
    }
}

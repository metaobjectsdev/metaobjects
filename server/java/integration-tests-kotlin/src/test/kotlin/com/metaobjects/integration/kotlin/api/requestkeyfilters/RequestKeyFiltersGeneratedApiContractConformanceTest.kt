package com.metaobjects.integration.kotlin.api.requestkeyfilters

import com.fasterxml.jackson.databind.DeserializationFeature
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.module.kotlin.registerKotlinModule
import com.metaobjects.generator.kotlin.KotlinEntityGenerator
import com.metaobjects.generator.kotlin.KotlinExposedTableGenerator
import com.metaobjects.generator.kotlin.KotlinFilterAllowlistGenerator
import com.metaobjects.generator.kotlin.KotlinNamesGenerator
import com.metaobjects.generator.kotlin.KotlinSpringControllerGenerator
import com.metaobjects.integration.kotlin.api.ApiContractAssertions
import com.metaobjects.integration.kotlin.api.ApiContractScenarioLoader
import com.metaobjects.integration.kotlin.api.ApiContractScenarios.ApiScenario
import com.metaobjects.integration.kotlin.api.TomcatHost
import com.metaobjects.loader.uri.URIHelper
import com.metaobjects.metadata.ktx.loadUris
import com.tschuchort.compiletesting.KotlinCompilation
import com.tschuchort.compiletesting.SourceFile
import jakarta.validation.Validation
import jakarta.validation.Validator
import org.jetbrains.exposed.sql.Column
import org.jetbrains.exposed.sql.Database
import org.jetbrains.exposed.sql.SchemaUtils
import org.jetbrains.exposed.sql.Table
import org.jetbrains.exposed.sql.insert
import org.jetbrains.exposed.sql.transactions.transaction
import org.junit.jupiter.api.AfterAll
import org.junit.jupiter.api.BeforeAll
import org.junit.jupiter.api.DisplayName
import org.junit.jupiter.api.assertDoesNotThrow
import org.junit.jupiter.params.ParameterizedTest
import org.junit.jupiter.params.provider.Arguments
import org.junit.jupiter.params.provider.MethodSource
import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.nio.file.Path
import java.util.concurrent.atomic.AtomicInteger
import java.util.stream.Stream
import kotlin.io.path.isRegularFile
import kotlin.io.path.readText
import com.metaobjects.testsupport.Proof

/**
 * Generated-controller API contract lane for `request-key-filters/`:
 * unmarked single-field primary keys and to-many back-references accept `eq` and `in` only,
 * while other operators, ordinary unmarked references and credentials are refused.
 */
@OptIn(org.jetbrains.kotlin.compiler.plugin.ExperimentalCompilerApi::class)
@DisplayName("API contract (request-key-filters) — GENERATED Kotlin Spring controllers over embedded Tomcat")
internal class RequestKeyFiltersGeneratedApiContractConformanceTest {

    @ParameterizedTest(name = "{0}")
    @MethodSource("scenarios")
    fun scenario(name: String, scenario: ApiScenario) {
        assertDoesNotThrow {
            resetAndSeed()
            for (req in scenario.requests) {
                val res = host!!.exchange(req.method, req.path, req.body?.let { MAPPER.writeValueAsString(it) })
                val parsed = TomcatHost.parseBody(MAPPER, res.body)
                ApiContractAssertions.assertResponse(scenario.name, req, res.status, parsed)
            }
            Proof.proveFile(Path.of(scenario.sourcePath))
        }
    }

    companion object {
        private const val PKG = "acme.keys"
        private val MAPPER: ObjectMapper = ObjectMapper()
            .registerKotlinModule()
            .disable(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES)
            .enable(DeserializationFeature.USE_BIG_DECIMAL_FOR_FLOATS)
        private val VALIDATOR: Validator = Validation.buildDefaultValidatorFactory().validator
        private val DB_SEQ = AtomicInteger(0)

        private lateinit var seed: Map<String, List<Map<String, Any?>>>
        private lateinit var controllers: List<Class<*>>
        private lateinit var tables: Map<String, Table>
        private var host: TomcatHost? = null

        @BeforeAll
        @JvmStatic
        @Suppress("UNCHECKED_CAST")
        fun setUp() {
            val corpus = ApiContractScenarioLoader.findCorpusRoot().resolve("request-key-filters")
            seed = MAPPER.readValue(
                Files.readString(corpus.resolve("seed.json"), StandardCharsets.UTF_8),
                Map::class.java,
            ) as Map<String, List<Map<String, Any?>>>

            val metaJson = corpus.resolve("meta.json")
            val uri = URIHelper.toURI("model:file:" + metaJson.toAbsolutePath().toString().replace('\\', '/'))
            val loader = loadUris("api-contract-request-key-filters", listOf(uri))
            loader.root.physicalNaming = com.metaobjects.config.SourceResolver.resolvePhysicalNaming(corpus)
            loader.root.wireFormat = com.metaobjects.config.SourceResolver
                .discoverWireFormat(listOf(metaJson.toUri()))
                .orElse(com.metaobjects.config.WireFormat.DEFAULT)

            val srcDir = Files.createTempDirectory("mo-kotlin-request-key-filters-")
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
                    .map { path ->
                        SourceFile.kotlin(srcDir.relativize(path).toString().replace('/', '_'), path.readText())
                    }
                    .toList()
            }
            val result = KotlinCompilation().apply {
                this.sources = sources
                inheritClassPath = true
                messageOutputStream = System.out
            }.compile()
            check(result.exitCode == KotlinCompilation.ExitCode.OK) {
                "generated Kotlin request-key-filters failed to compile:\n${result.messages}"
            }

            val cl = result.classLoader
            val entities = listOf("Program", "Instructor", "Vault", "Lesson", "Customer", "Auth")
            controllers = entities.map { cl.loadClass("$PKG.${it}Controller") }
            tables = entities.associateWith {
                cl.loadClass("$PKG.${it}Table").getDeclaredField("INSTANCE").get(null) as Table
            }
        }

        private fun resetAndSeed() {
            val dbName = "mo_rkf_${DB_SEQ.incrementAndGet()}"
            val db = Database.connect(
                "jdbc:h2:mem:$dbName;DB_CLOSE_DELAY=-1;MODE=PostgreSQL",
                driver = "org.h2.Driver",
            )
            transaction(db) {
                SchemaUtils.create(
                    tables.getValue("Program"),
                    tables.getValue("Instructor"),
                    tables.getValue("Vault"),
                    tables.getValue("Lesson"),
                    tables.getValue("Customer"),
                    tables.getValue("Auth"),
                )
                seedTable(tables.getValue("Program"), seed.getValue("programs"))
                seedTable(tables.getValue("Instructor"), seed.getValue("instructors"))
                seedTable(tables.getValue("Vault"), seed.getValue("vaults"))
                seedTable(tables.getValue("Lesson"), seed.getValue("lessons"))
                seedTable(tables.getValue("Customer"), seed.getValue("customers"))
                seedTable(tables.getValue("Auth"), seed.getValue("auths"))
            }
            val instances = controllers.map { cls ->
                cls.getDeclaredConstructor(ObjectMapper::class.java, Validator::class.java)
                    .newInstance(MAPPER, VALIDATOR)
            }.toTypedArray()
            host?.close()
            host = TomcatHost.start(MAPPER, *instances)
        }

        private fun seedTable(table: Table, rows: List<Map<String, Any?>>) {
            val colsByNorm = table.columns.associateBy { it.name.lowercase().replace("_", "") }
            for (row in rows) {
                table.insert { stmt ->
                    for ((k, v) in row) {
                        if (k == "id") continue
                        @Suppress("UNCHECKED_CAST")
                        val col = (colsByNorm[k.lowercase().replace("_", "")]
                            ?: error("table ${table.tableName} has no column for $k")) as Column<Any?>
                        stmt[col] = when (v) {
                            is Number -> v.toLong()
                            is String -> col.columnType.valueFromDB(v)
                            else -> v
                        }
                    }
                }
            }
        }

        @AfterAll
        @JvmStatic
        fun tearDown() {
            host?.close()
        }

        @JvmStatic
        fun scenarios(): Stream<Arguments> {
            val dir = ApiContractScenarioLoader.findCorpusRoot().resolve("request-key-filters").resolve("scenarios")
            return ApiContractScenarioLoader.loadScenarios(dir).stream().map { Arguments.of(it.name, it) }
        }
    }
}

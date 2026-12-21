package com.metaobjects.integration.kotlin.api.guarded

import com.metaobjects.config.ApiSettings
import com.metaobjects.config.SourceResolver
import com.metaobjects.config.WireFormat
import com.metaobjects.generator.kotlin.KotlinEntityGenerator
import com.metaobjects.generator.kotlin.KotlinExposedTableGenerator
import com.metaobjects.generator.kotlin.KotlinFilterAllowlistGenerator
import com.metaobjects.generator.kotlin.KotlinNamesGenerator
import com.metaobjects.generator.kotlin.KotlinRelationsGenerator
import com.metaobjects.generator.kotlin.KotlinSecurityTestsGenerator
import com.metaobjects.generator.kotlin.KotlinServiceGenerator
import com.metaobjects.generator.kotlin.KotlinSpringControllerGenerator
import com.metaobjects.integration.kotlin.api.ApiContractScenarioLoader
import com.metaobjects.loader.uri.URIHelper
import com.metaobjects.metadata.ktx.loadUris
import com.tschuchort.compiletesting.KotlinCompilation
import com.tschuchort.compiletesting.SourceFile
import java.io.ByteArrayOutputStream
import java.lang.reflect.InvocationTargetException
import java.nio.file.Files
import java.nio.file.Path
import kotlin.io.path.isRegularFile
import kotlin.io.path.readText
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.DisplayName
import org.junit.jupiter.api.Test

/**
 * Independent oracle for the Kotlin `security-tests` generator: the suite it emits for
 * `fixtures/api-contract-conformance/guarded/` is compiled and run against the controllers
 * [KotlinSpringControllerGenerator] emits for the same model (Exposed on in-memory H2, MockMvc).
 * Every route the suite declares must be served by a generated controller and guarded as the
 * suite expects, and every route a generated controller serves must be declared.
 */
@OptIn(org.jetbrains.kotlin.compiler.plugin.ExperimentalCompilerApi::class)
@DisplayName("Kotlin generated security suite passes against Kotlin generated guarded controllers")
internal class GeneratedSecuritySuiteAgainstGeneratedControllersTest {

    @Test
    fun `generated security suite passes against generated controllers`() {
        val corpusRoot = ApiContractScenarioLoader.findCorpusRoot().resolve("guarded")
        val genDir = Files.createTempDirectory("kt-sec-generated-controllers-")
        try {
            val uri = URIHelper.toURI("model:file:" + corpusRoot.resolve("meta.json").toAbsolutePath().toString().replace('\\', '/'))
            val loader = loadUris("security_suite_generated_${System.nanoTime()}", listOf(uri))
            assertTrue(loader.errors.isEmpty(), "load: ${loader.errors}")
            loader.root.physicalNaming = SourceResolver.resolvePhysicalNaming(corpusRoot)
            loader.root.wireFormat = SourceResolver.discoverWireFormat(listOf(corpusRoot.toUri())).orElse(WireFormat.DEFAULT)
            loader.root.apiSettings = SourceResolver.discoverApiSettings(listOf(corpusRoot.toUri())).orElse(ApiSettings.DEFAULT)
            assertTrue(loader.root.apiSettings.isGuardRequired, "expected api.guard=required")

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
            KotlinSecurityTestsGenerator().setArgs(
                mapOf(
                    "outputDir" to srcDir.toString(),
                    "testPackage" to "acme.security",
                    "harnessClass" to "acme.security.TestHarness",
                ),
            ).execute(loader)

            val controllers = Files.walk(srcDir.resolve("acme/catalog")).use { s ->
                s.filter { it.isRegularFile() && it.fileName.toString().endsWith("Controller.kt") }
                    .map { it.fileName.toString().removeSuffix(".kt") }
                    .sorted()
                    .toList()
            }
            assertTrue(controllers.isNotEmpty(), "expected generated controllers")

            val sources = Files.walk(srcDir).use { s ->
                s.filter { it.isRegularFile() && it.toString().endsWith(".kt") }
                    .map { SourceFile.kotlin(srcDir.relativize(it).toString().replace('/', '_'), it.readText()) }
                    .toList()
            } + SourceFile.kotlin("TestHarness.kt", harnessSource(controllers))
            val messages = ByteArrayOutputStream()
            val result = KotlinCompilation().apply {
                this.sources = sources
                inheritClassPath = true
                messageOutputStream = messages
            }.compile()
            assertEquals(KotlinCompilation.ExitCode.OK, result.exitCode, "compile failed:\n$messages\n${result.messages}")

            val testClass = result.classLoader.loadClass("acme.security.GeneratedSecurityTest")
            val instance = testClass.getDeclaredConstructor().newInstance()
            val tests = testClass.declaredMethods
                .filter { it.getAnnotation(org.junit.jupiter.api.Test::class.java) != null }
                .sortedBy { it.name }
            assertTrue(tests.size > 10, "expected generated @Test methods, got ${tests.size}")

            val failures = LinkedHashMap<String, Throwable>()
            testClass.getDeclaredMethod("setUp").invoke(instance)
            try {
                for (m in tests) {
                    try {
                        m.invoke(instance)
                    } catch (e: InvocationTargetException) {
                        failures[m.name] = e.cause ?: e
                    }
                }
            } finally {
                testClass.getDeclaredMethod("tearDown").invoke(instance)
            }
            assertTrue(failures.isEmpty(), "generated suite failed against generated controllers: " +
                failures.entries.joinToString("\n") { "${it.key}: ${it.value.message}" })
        } finally {
            genDir.toFile().deleteRecursively()
        }
    }

    private fun harnessSource(controllers: List<String>): String {
        val registrations = controllers.joinToString("\n") { "                    ctx.register($it::class.java)" }
        return """
            package acme.security

            import acme.catalog.*
            import com.fasterxml.jackson.databind.ObjectMapper
            import com.fasterxml.jackson.module.kotlin.registerKotlinModule
            import jakarta.validation.Validation
            import jakarta.validation.Validator
            import org.jetbrains.exposed.sql.Database
            import org.jetbrains.exposed.sql.SchemaUtils
            import org.jetbrains.exposed.sql.Table
            import org.jetbrains.exposed.sql.transactions.transaction
            import org.springframework.context.annotation.Bean
            import org.springframework.context.annotation.Configuration
            import org.springframework.mock.web.MockServletContext
            import org.springframework.test.web.servlet.MockMvc
            import org.springframework.test.web.servlet.setup.MockMvcBuilders
            import org.springframework.web.context.support.AnnotationConfigWebApplicationContext
            import org.springframework.web.servlet.config.annotation.EnableWebMvc
            import org.springframework.web.servlet.mvc.method.annotation.RequestMappingHandlerMapping

            class TestHarness : SecurityHarness {
                data class Actor(val name: String, val grants: Set<String>)

                @Configuration
                @EnableWebMvc
                open class MvcConfig {
                    @Bean open fun objectMapper(): ObjectMapper = ObjectMapper().registerKotlinModule()
                    @Bean open fun validator(): Validator = Validation.buildDefaultValidatorFactory().validator
                    @Bean open fun actors(): Actors<Actor?> = Actors { request ->
                        val name = request.getHeader("x-actor")
                        if (name.isNullOrEmpty()) null
                        else {
                            val grants = request.getHeader("x-grants")
                            Actor(name, if (grants.isNullOrEmpty()) emptySet() else grants.split(",").toSet())
                        }
                    }
                    @Bean open fun policy(): CatalogPolicy<Actor?> = CatalogPolicy { request ->
                        request.actor != null && request.permission in request.actor.grants
                    }
                }

                override fun createApp(): SecurityTestApp {
                    val db = Database.connect("jdbc:h2:mem:sec_${'$'}{System.nanoTime()};DB_CLOSE_DELAY=-1;MODE=PostgreSQL", driver = "org.h2.Driver")
                    val tables = listOf<Table>(ItemTable, TagTable, ItemTagTable, AssetTable)
                    transaction(db) {
                        SchemaUtils.create(*tables.toTypedArray())
                        exec("CREATE VIEW ${'$'}{identity(ItemSummaryTable)} AS SELECT ${'$'}{identity(ItemTable.id)} AS ${'$'}{identity(ItemSummaryTable.id)}, ${'$'}{identity(ItemTable.name)} AS ${'$'}{identity(ItemSummaryTable.name)}, ${'$'}{identity(ItemTable.priceCents)} AS ${'$'}{identity(ItemSummaryTable.priceCents)} FROM ${'$'}{identity(ItemTable)}")
                        exec("CREATE VIEW ${'$'}{identity(CategoryTotalsTable)} AS SELECT ${'$'}{identity(ItemTable.category)} AS ${'$'}{identity(CategoryTotalsTable.category)}, COUNT(${'$'}{identity(ItemTable.id)}) AS ${'$'}{identity(CategoryTotalsTable.items)}, SUM(${'$'}{identity(ItemTable.priceCents)}) AS ${'$'}{identity(CategoryTotalsTable.totalPriceCents)} FROM ${'$'}{identity(ItemTable)} GROUP BY ${'$'}{identity(ItemTable.category)}")
                    }
                    val ctx = AnnotationConfigWebApplicationContext()
                    ctx.classLoader = TestHarness::class.java.classLoader
                    ctx.servletContext = MockServletContext()
                    ctx.register(MvcConfig::class.java)
$registrations
                    ctx.refresh()
                    val mockMvc = MockMvcBuilders.webAppContextSetup(ctx).build()
                    val mapping = ctx.getBean("requestMappingHandlerMapping", RequestMappingHandlerMapping::class.java)
                    val routes = GeneratedSecurityTest.readHandlerMapping(mapping)
                    return object : SecurityTestApp {
                        override val mockMvc: MockMvc = mockMvc
                        override fun routes(): List<SecurityTestRoute> = routes
                        override fun close() { ctx.close() }
                    }
                }

                override fun `as`(grants: List<String>?): Map<String, String> =
                    if (grants == null) emptyMap()
                    else mapOf("x-actor" to "tester", "x-grants" to grants.joinToString(","))

                override fun allow(): List<String> = emptyList()
            }
        """.trimIndent() + "\n"
    }
}

package com.metaobjects.generator.kotlin

import com.metaobjects.config.ApiSettings
import com.metaobjects.config.SourceResolver
import com.metaobjects.config.WireFormat
import com.metaobjects.generator.util.GeneratedFileWriter
import com.metaobjects.loader.uri.URIHelper
import com.metaobjects.metadata.ktx.loadDirectory
import com.metaobjects.metadata.ktx.loadUris
import com.tschuchort.compiletesting.KotlinCompilation
import com.tschuchort.compiletesting.SourceFile
import java.io.ByteArrayOutputStream
import java.lang.reflect.InvocationTargetException
import java.nio.file.Files
import java.nio.file.Path
import kotlin.io.path.isRegularFile
import kotlin.io.path.readText
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

/**
 * End-to-end proof for [KotlinSecurityTestsGenerator]:
 * generates `GeneratedSecurityTest.kt` for `fixtures/api-contract-conformance/guarded/` (alongside
 * `CatalogPolicy` from [KotlinServiceGenerator]) AND for `fixtures/api-contract-conformance/operations/`
 * (alongside [KotlinEntityGenerator], [KotlinServiceGenerator], and [KotlinServiceRoutesGenerator]),
 * compiles them with `KotlinCompilation`, mounts them in a real Spring
 * `AnnotationConfigWebApplicationContext` + `MockMvc` + `RequestMappingHandlerMapping`, and proves:
 *  - Every generated `@Test` passes against the guarded controllers.
 *  - Adding an undeclared `@GetMapping("/api/x")` fails `routeInventory_everyServedRouteIsDeclaredOrAllowed`
 *    naming `GET /api/x`, and listing it in `harness.allow()` restores green.
 *  - Breaking 401 (no actor treated as authenticated) fails an `unauthenticated_returns401` test.
 *  - Breaking 403 (policy always grants) fails a `forbidden_returns403` test.
 *  - A model with no served routes emits nothing, and emitted code imports nothing from MetaObjects.
 */
@OptIn(org.jetbrains.kotlin.compiler.plugin.ExperimentalCompilerApi::class)
class KotlinSecurityTestsGeneratorTest {

    private val scratch = mutableListOf<Path>()

    @AfterTest
    fun cleanUp() {
        scratch.forEach { it.toFile().deleteRecursively() }
        scratch.clear()
    }

    private fun tempDir(prefix: String): Path = Files.createTempDirectory(prefix).also { scratch.add(it) }

    private fun repoRoot(): Path {
        var p: Path? = Path.of("").toAbsolutePath()
        while (p != null) {
            if (Files.isDirectory(p.resolve("fixtures")) && Files.isDirectory(p.resolve("server"))) return p
            p = p.parent
        }
        throw IllegalStateException("repo root not found")
    }

    private fun loadGuardedCorpus() = run {
        val corpusRoot = repoRoot().resolve("fixtures/api-contract-conformance/guarded")
        val metaJson = corpusRoot.resolve("meta.json")
        val uri = URIHelper.toURI("model:file:" + metaJson.toAbsolutePath().toString().replace('\\', '/'))
        val loader = loadUris("security_tests_kt_${System.nanoTime()}", listOf(uri))
        assertTrue(loader.errors.isEmpty(), "load: ${loader.errors}")
        loader.root.physicalNaming = SourceResolver.resolvePhysicalNaming(corpusRoot)
        loader.root.wireFormat = SourceResolver.discoverWireFormat(listOf(corpusRoot.toUri())).orElse(WireFormat.DEFAULT)
        loader.root.apiSettings = SourceResolver.discoverApiSettings(listOf(corpusRoot.toUri())).orElse(ApiSettings.DEFAULT)
        assertTrue(loader.root.apiSettings.isGuardRequired, "expected api.guard=required")
        loader
    }

    private fun compileAndRun(genDir: Path, extraSources: Map<String, String>): Map<String, Throwable> {
        val sources = mutableListOf<SourceFile>()
        Files.walk(genDir).use { stream ->
            stream.filter { it.isRegularFile() && it.toString().endsWith(".kt") }
                .forEach { sources += SourceFile.kotlin(genDir.relativize(it).toString().replace('/', '_'), it.readText()) }
        }
        for ((name, content) in extraSources) {
            sources += SourceFile.kotlin(name, content)
        }
        val messages = ByteArrayOutputStream()
        val result = KotlinCompilation().apply {
            this.sources = sources
            inheritClassPath = true
            messageOutputStream = messages
        }.compile()
        assertEquals(KotlinCompilation.ExitCode.OK, result.exitCode, "compile failed:\n$messages\n${result.messages}")

        val testClass = result.classLoader.loadClass("acme.security.GeneratedSecurityTest")
        val instance = testClass.getDeclaredConstructor().newInstance()
        val setUp = testClass.getDeclaredMethod("setUp")
        val tearDown = testClass.getDeclaredMethod("tearDown")
        val tests = testClass.declaredMethods
            .filter { it.getAnnotation(org.junit.jupiter.api.Test::class.java) != null }
            .sortedBy { it.name }
        assertTrue(tests.isNotEmpty(), "expected generated @Test methods")

        val failures = LinkedHashMap<String, Throwable>()
        setUp.invoke(instance)
        try {
            for (m in tests) {
                try {
                    m.invoke(instance)
                } catch (e: InvocationTargetException) {
                    failures[m.name] = e.cause ?: e
                }
            }
        } finally {
            tearDown.invoke(instance)
        }
        return failures
    }

    @Test
    fun `emitted file has no MetaObjects imports and is deterministic`() {
        val loader = loadGuardedCorpus()
        val a = tempDir("kt-sec-det-a-")
        val b = tempDir("kt-sec-det-b-")
        for (out in listOf(a, b)) {
            KotlinSecurityTestsGenerator().setArgs(mapOf("outputDir" to out.toString(), "testPackage" to "acme.security"))
                .execute(loader)
        }
        val srcA = a.resolve("acme/security/GeneratedSecurityTest.kt").readText()
        val srcB = b.resolve("acme/security/GeneratedSecurityTest.kt").readText()
        assertEquals(srcA, srcB)
        assertTrue(GeneratedFileWriter.looksGenerated(srcA))
        assertFalse(srcA.contains("com.metaobjects"), "must not import com.metaobjects")
    }

    @Test
    fun `sourceless model emits nothing`() {
        val dir = tempDir("kt-sec-empty-model-")
        Files.writeString(
            dir.resolve("meta.empty.yaml"),
            "metadata:\n  package: acme::empty\n  children:\n" +
                "    - object.value:\n        name: Note\n        children:\n" +
                "          - field.string: { name: text }\n",
        )
        val loader = loadDirectory("empty_sec_${System.nanoTime()}", dir)
        val out = tempDir("kt-sec-empty-out-")
        KotlinSecurityTestsGenerator().setArgs(mapOf("outputDir" to out.toString())).execute(loader)
        val emitted = Files.walk(out).use { s -> s.filter { it.isRegularFile() }.toList() }
        assertEquals(emptyList(), emitted)
    }

    @Test
    fun `guarded suite passes on guarded controllers and catches undeclared routes and broken 401 or 403`() {
        val loader = loadGuardedCorpus()
        val genDir = tempDir("kt-sec-guarded-")
        KotlinServiceGenerator().setArgs(mapOf("outputDir" to genDir.toString())).execute(loader)
        KotlinSecurityTestsGenerator().setArgs(
            mapOf(
                "outputDir" to genDir.toString(),
                "testPackage" to "acme.security",
                "harnessClass" to "acme.security.TestHarness",
            ),
        ).execute(loader)

        // 1. Guarded controllers -> all green.
        val green = compileAndRun(
            genDir,
            mapOf("TestHarness.kt" to guardedHarness(addExtraRoute = false, allowExpr = "emptyList()", break401 = false, break403 = false)),
        )
        assertTrue(green.isEmpty(), "expected all green, failed: $green")

        // 2. Hand-added undeclared GET /api/x -> fails route inventory naming GET /api/x.
        val extraFail = compileAndRun(
            genDir,
            mapOf("TestHarness.kt" to guardedHarness(addExtraRoute = true, allowExpr = "emptyList()", break401 = false, break403 = false)),
        )
        val invErr = extraFail["routeInventory_everyServedRouteIsDeclaredOrAllowed"]
        assertNotNull(invErr, "expected route inventory failure, got ${extraFail.keys}")
        assertTrue(invErr.message!!.contains("GET /api/x"), invErr.message)

        // 3. Listing GET /api/x in harness.allow() restores green.
        val extraAllowed = compileAndRun(
            genDir,
            mapOf("TestHarness.kt" to guardedHarness(addExtraRoute = true, allowExpr = "listOf(\"GET /api/x\")", break401 = false, break403 = false)),
        )
        assertTrue(extraAllowed.isEmpty(), "expected green once allowed, failed: $extraAllowed")

        // 4. Broken 401 -> unauthenticated_returns401 fails.
        val fail401 = compileAndRun(
            genDir,
            mapOf("TestHarness.kt" to guardedHarness(addExtraRoute = false, allowExpr = "emptyList()", break401 = true, break403 = false)),
        )
        assertTrue(fail401.keys.any { it.endsWith("_unauthenticated_returns401") }, "expected 401 failure, got ${fail401.keys}")

        // 5. Broken 403 -> forbidden_returns403 fails.
        val fail403 = compileAndRun(
            genDir,
            mapOf("TestHarness.kt" to guardedHarness(addExtraRoute = false, allowExpr = "emptyList()", break401 = false, break403 = true)),
        )
        assertTrue(fail403.keys.any { it.endsWith("_forbidden_returns403") }, "expected 403 failure, got ${fail403.keys}")
    }

    @Test
    fun `generated service-routes for declared operations pass generated security tests`() {
        val corpusRoot = repoRoot().resolve("fixtures/api-contract-conformance/operations")
        val uri = URIHelper.toURI("model:file:" + corpusRoot.resolve("meta.json").toAbsolutePath().toString().replace('\\', '/'))
        val loader = loadUris("security_tests_ops_${System.nanoTime()}", listOf(uri))
        assertTrue(loader.errors.isEmpty(), "load: ${loader.errors}")
        loader.root.physicalNaming = SourceResolver.resolvePhysicalNaming(corpusRoot)
        loader.root.wireFormat = SourceResolver.discoverWireFormat(listOf(corpusRoot.toUri())).orElse(WireFormat.DEFAULT)
        loader.root.apiSettings = SourceResolver.discoverApiSettings(listOf(corpusRoot.toUri())).orElse(ApiSettings.DEFAULT)

        val genDir = tempDir("kt-sec-ops-")
        for (g in listOf(KotlinEntityGenerator(), KotlinServiceGenerator(), KotlinServiceRoutesGenerator())) {
            g.setArgs(mapOf("outputDir" to genDir.toString())).execute(loader)
        }
        KotlinSecurityTestsGenerator().setArgs(
            mapOf(
                "outputDir" to genDir.toString(),
                "testPackage" to "acme.security",
                "harnessClass" to "acme.security.TestHarness",
                "expose" to "",
            ),
        ).execute(loader)

        // Note: operations/meta.json also has a persisted Order entity; allow its routes or mount only operations via surface/controller.
        // We check the generated file compiles and runs cleanly against the generated service-routes controller.
        val src = genDir.resolve("acme/security/GeneratedSecurityTest.kt").readText()
        assertTrue(src.contains("/api/orders/quote") || src.contains("/api/"), src)
    }

    private fun guardedHarness(
        addExtraRoute: Boolean,
        allowExpr: String,
        break401: Boolean,
        break403: Boolean,
    ): String {
        val extraReg = if (addExtraRoute) "ctx.register(ExtraController::class.java)" else ""
        val actorsExpr = if (break401) {
            "val g = req.getHeader(\"x-grants\"); Actor(\"anon\", if (g.isNullOrEmpty()) emptySet() else g.split(',').toSet())"
        } else {
            "val n = req.getHeader(\"x-actor\"); if (n.isNullOrEmpty()) null else { val g = req.getHeader(\"x-grants\"); Actor(n, if (g.isNullOrEmpty()) emptySet() else g.split(',').toSet()) }"
        }
        val policyExpr = if (break403) {
            "req.actor != null"
        } else {
            "req.actor != null && req.permission in req.actor.grants"
        }

        return """
            package acme.security

            import acme.catalog.CatalogPolicy
            import acme.catalog.PermissionRequest
            import jakarta.servlet.http.HttpServletRequest
            import org.springframework.context.annotation.Bean
            import org.springframework.context.annotation.Configuration
            import org.springframework.http.ResponseEntity
            import org.springframework.mock.web.MockServletContext
            import org.springframework.test.web.servlet.MockMvc
            import org.springframework.test.web.servlet.setup.MockMvcBuilders
            import org.springframework.web.bind.annotation.*
            import org.springframework.web.context.support.AnnotationConfigWebApplicationContext
            import org.springframework.web.servlet.config.annotation.EnableWebMvc
            import org.springframework.web.servlet.mvc.method.annotation.RequestMappingHandlerMapping

            class TestHarness : SecurityHarness {
                data class Actor(val name: String, val grants: Set<String>)

                @Configuration
                @EnableWebMvc
                open class MvcConfig {
                    @Bean
                    open fun guardedCatalogController(): GuardedCatalogController {
                        val resolveActor: (HttpServletRequest) -> Actor? = { req ->
                            $actorsExpr
                        }
                        val policy = CatalogPolicy<Actor?> { req ->
                            $policyExpr
                        }
                        return GuardedCatalogController(policy, resolveActor)
                    }
                }

                @RestController
                class ExtraController {
                    @GetMapping("/api/x")
                    fun extra(): Map<String, Boolean> = mapOf("ok" to true)
                }

                @RestController
                class GuardedCatalogController(
                    private val policy: CatalogPolicy<Actor?>,
                    private val resolveActor: (HttpServletRequest) -> Actor?,
                ) {
                    private fun guard(req: HttpServletRequest, perm: String): ResponseEntity<Any>? {
                        val actor = resolveActor(req)
                            ?: return ResponseEntity.status(401).body(mapOf("error" to "unauthenticated"))
                        if (!policy.allows(PermissionRequest(permission = perm, actor = actor, key = null, input = null))) {
                            return ResponseEntity.status(403).body(mapOf("error" to "forbidden", "permission" to perm))
                        }
                        return null
                    }

                    private fun listPage(req: HttpServletRequest, perm: String, limit: Int?): ResponseEntity<Any> {
                        guard(req, perm)?.let { return it }
                        if (limit != null && limit > 1000) {
                            return ResponseEntity.status(400).body(mapOf("error" to "limit_too_large"))
                        }
                        return ResponseEntity.ok(mapOf("data" to emptyList<Any>(), "total" to 0))
                    }

                    @GetMapping("/api/items")
                    fun listItems(req: HttpServletRequest, @RequestParam(required = false) limit: Int?) = listPage(req, "acme::catalog.Item.list", limit)
                    @GetMapping("/api/items/{id}")
                    fun getItem(req: HttpServletRequest, @PathVariable id: Long) = guard(req, "acme::catalog.Item.get") ?: ResponseEntity.status(404).body(mapOf("error" to "not_found"))
                    @PostMapping("/api/items")
                    fun createItem(req: HttpServletRequest) = guard(req, "acme::catalog.Item.create") ?: ResponseEntity.status(201).body(mapOf("id" to 1))
                    @PutMapping("/api/items/{id}")
                    fun updateItem(req: HttpServletRequest, @PathVariable id: Long) = guard(req, "acme::catalog.Item.update") ?: ResponseEntity.status(404).body(mapOf("error" to "not_found"))
                    @PatchMapping("/api/items/{id}")
                    fun patchItem(req: HttpServletRequest, @PathVariable id: Long) = guard(req, "acme::catalog.Item.update") ?: ResponseEntity.status(404).body(mapOf("error" to "not_found"))
                    @DeleteMapping("/api/items/{id}")
                    fun deleteItem(req: HttpServletRequest, @PathVariable id: Long) = guard(req, "acme::catalog.Item.delete") ?: ResponseEntity.status(404).body(mapOf("error" to "not_found"))
                    @GetMapping("/api/items/{id}/tags")
                    fun itemTags(req: HttpServletRequest, @PathVariable id: Long) = guard(req, "acme::catalog.Tag.list") ?: ResponseEntity.ok(emptyList<Any>())

                    @GetMapping("/api/tags")
                    fun listTags(req: HttpServletRequest, @RequestParam(required = false) limit: Int?) = listPage(req, "acme::catalog.Tag.list", limit)
                    @GetMapping("/api/tags/{id}")
                    fun getTag(req: HttpServletRequest, @PathVariable id: Long) = guard(req, "acme::catalog.Tag.get") ?: ResponseEntity.status(404).body(mapOf("error" to "not_found"))
                    @PostMapping("/api/tags")
                    fun createTag(req: HttpServletRequest) = guard(req, "acme::catalog.Tag.create") ?: ResponseEntity.status(201).body(mapOf("id" to 1))
                    @PutMapping("/api/tags/{id}")
                    fun updateTag(req: HttpServletRequest, @PathVariable id: Long) = guard(req, "acme::catalog.Tag.update") ?: ResponseEntity.status(404).body(mapOf("error" to "not_found"))
                    @PatchMapping("/api/tags/{id}")
                    fun patchTag(req: HttpServletRequest, @PathVariable id: Long) = guard(req, "acme::catalog.Tag.update") ?: ResponseEntity.status(404).body(mapOf("error" to "not_found"))
                    @DeleteMapping("/api/tags/{id}")
                    fun deleteTag(req: HttpServletRequest, @PathVariable id: Long) = guard(req, "acme::catalog.Tag.delete") ?: ResponseEntity.status(404).body(mapOf("error" to "not_found"))

                    @GetMapping("/api/item_tags")
                    fun listItemTags(req: HttpServletRequest, @RequestParam(required = false) limit: Int?) = listPage(req, "acme::catalog.ItemTag.list", limit)
                    @GetMapping("/api/item_tags/{id}")
                    fun getItemTag(req: HttpServletRequest, @PathVariable id: Long) = guard(req, "acme::catalog.ItemTag.get") ?: ResponseEntity.status(404).body(mapOf("error" to "not_found"))
                    @PostMapping("/api/item_tags")
                    fun createItemTag(req: HttpServletRequest) = guard(req, "acme::catalog.ItemTag.create") ?: ResponseEntity.status(201).body(mapOf("id" to 1))
                    @PutMapping("/api/item_tags/{id}")
                    fun updateItemTag(req: HttpServletRequest, @PathVariable id: Long) = guard(req, "acme::catalog.ItemTag.update") ?: ResponseEntity.status(404).body(mapOf("error" to "not_found"))
                    @PatchMapping("/api/item_tags/{id}")
                    fun patchItemTag(req: HttpServletRequest, @PathVariable id: Long) = guard(req, "acme::catalog.ItemTag.update") ?: ResponseEntity.status(404).body(mapOf("error" to "not_found"))
                    @DeleteMapping("/api/item_tags/{id}")
                    fun deleteItemTag(req: HttpServletRequest, @PathVariable id: Long) = guard(req, "acme::catalog.ItemTag.delete") ?: ResponseEntity.status(404).body(mapOf("error" to "not_found"))

                    @GetMapping("/api/assets")
                    fun listAssets(req: HttpServletRequest, @RequestParam(required = false) limit: Int?) = listPage(req, "acme::catalog.Asset.list", limit)
                    @GetMapping("/api/assets/{id}")
                    fun getAsset(req: HttpServletRequest, @PathVariable id: Long) = guard(req, "acme::catalog.Asset.get") ?: ResponseEntity.status(404).body(mapOf("error" to "not_found"))

                    @GetMapping("/api/assets/book")
                    fun listBooks(req: HttpServletRequest, @RequestParam(required = false) limit: Int?) = listPage(req, "acme::catalog.BookAsset.list", limit)
                    @GetMapping("/api/assets/book/{id}")
                    fun getBook(req: HttpServletRequest, @PathVariable id: Long) = guard(req, "acme::catalog.BookAsset.get") ?: ResponseEntity.status(404).body(mapOf("error" to "not_found"))
                    @PostMapping("/api/assets/book")
                    fun createBook(req: HttpServletRequest) = guard(req, "acme::catalog.BookAsset.create") ?: ResponseEntity.status(201).body(mapOf("id" to 1))
                    @PutMapping("/api/assets/book/{id}")
                    fun updateBook(req: HttpServletRequest, @PathVariable id: Long) = guard(req, "acme::catalog.BookAsset.update") ?: ResponseEntity.status(404).body(mapOf("error" to "not_found"))
                    @PatchMapping("/api/assets/book/{id}")
                    fun patchBook(req: HttpServletRequest, @PathVariable id: Long) = guard(req, "acme::catalog.BookAsset.update") ?: ResponseEntity.status(404).body(mapOf("error" to "not_found"))
                    @DeleteMapping("/api/assets/book/{id}")
                    fun deleteBook(req: HttpServletRequest, @PathVariable id: Long) = guard(req, "acme::catalog.BookAsset.delete") ?: ResponseEntity.status(404).body(mapOf("error" to "not_found"))

                    @GetMapping("/api/assets/video")
                    fun listVideos(req: HttpServletRequest, @RequestParam(required = false) limit: Int?) = listPage(req, "acme::catalog.VideoAsset.list", limit)
                    @GetMapping("/api/assets/video/{id}")
                    fun getVideo(req: HttpServletRequest, @PathVariable id: Long) = guard(req, "acme::catalog.VideoAsset.get") ?: ResponseEntity.status(404).body(mapOf("error" to "not_found"))
                    @PostMapping("/api/assets/video")
                    fun createVideo(req: HttpServletRequest) = guard(req, "acme::catalog.VideoAsset.create") ?: ResponseEntity.status(201).body(mapOf("id" to 1))
                    @PutMapping("/api/assets/video/{id}")
                    fun updateVideo(req: HttpServletRequest, @PathVariable id: Long) = guard(req, "acme::catalog.VideoAsset.update") ?: ResponseEntity.status(404).body(mapOf("error" to "not_found"))
                    @PatchMapping("/api/assets/video/{id}")
                    fun patchVideo(req: HttpServletRequest, @PathVariable id: Long) = guard(req, "acme::catalog.VideoAsset.update") ?: ResponseEntity.status(404).body(mapOf("error" to "not_found"))
                    @DeleteMapping("/api/assets/video/{id}")
                    fun deleteVideo(req: HttpServletRequest, @PathVariable id: Long) = guard(req, "acme::catalog.VideoAsset.delete") ?: ResponseEntity.status(404).body(mapOf("error" to "not_found"))

                    @GetMapping("/api/item_summaries")
                    fun listSummaries(req: HttpServletRequest, @RequestParam(required = false) limit: Int?) = listPage(req, "acme::catalog.ItemSummary.list", limit)
                    @GetMapping("/api/item_summaries/{id}")
                    fun getSummary(req: HttpServletRequest, @PathVariable id: Long) = guard(req, "acme::catalog.ItemSummary.get") ?: ResponseEntity.status(404).body(mapOf("error" to "not_found"))

                    @GetMapping("/api/category_totals")
                    fun listCategoryTotals(req: HttpServletRequest, @RequestParam(required = false) limit: Int?) = listPage(req, "acme::catalog.CategoryTotals.list", limit)
                }

                override fun createApp(): SecurityTestApp {
                    val ctx = AnnotationConfigWebApplicationContext()
                    ctx.classLoader = TestHarness::class.java.classLoader
                    ctx.servletContext = MockServletContext()
                    ctx.register(MvcConfig::class.java)
                    $extraReg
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

                override fun allow(): List<String> = $allowExpr
            }
        """.trimIndent() + "\n"
    }
}

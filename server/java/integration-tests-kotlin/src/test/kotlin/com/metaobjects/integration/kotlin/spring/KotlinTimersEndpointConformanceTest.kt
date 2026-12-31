package com.metaobjects.integration.kotlin.spring

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.databind.SerializationFeature
import com.fasterxml.jackson.datatype.jsr310.JavaTimeModule
import com.fasterxml.jackson.module.kotlin.registerKotlinModule
import com.metaobjects.config.ApiSettings
import com.metaobjects.config.TimersSettings
import com.metaobjects.generator.RunAware
import com.metaobjects.generator.kotlin.KotlinEntityGenerator
import com.metaobjects.generator.kotlin.KotlinExposedTableGenerator
import com.metaobjects.generator.kotlin.KotlinFilterAllowlistGenerator
import com.metaobjects.generator.kotlin.KotlinNamesGenerator
import com.metaobjects.generator.kotlin.KotlinRelationsGenerator
import com.metaobjects.generator.kotlin.KotlinReportExportGenerator
import com.metaobjects.generator.kotlin.KotlinRepositoryGenerator
import com.metaobjects.generator.kotlin.KotlinServiceGenerator
import com.metaobjects.generator.kotlin.KotlinServiceRoutesGenerator
import com.metaobjects.generator.kotlin.KotlinSpringControllerGenerator
import com.metaobjects.generator.util.GeneratedFileWriter
import com.metaobjects.loader.uri.URIHelper
import com.metaobjects.metadata.ktx.loadUris
import com.metaobjects.spring.TimersRoute
import com.metaobjects.timers.CallTimers
import com.metaobjects.timers.TimerRegistry
import com.metaobjects.timers.TimersEndpoint
import com.tschuchort.compiletesting.KotlinCompilation
import com.tschuchort.compiletesting.SourceFile
import jakarta.servlet.http.HttpServletRequest
import jakarta.validation.Validation
import org.jetbrains.exposed.sql.Database
import org.jetbrains.exposed.sql.SchemaUtils
import org.jetbrains.exposed.sql.Table
import org.jetbrains.exposed.sql.transactions.transaction
import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Configuration
import org.springframework.http.MediaType
import org.springframework.http.converter.json.MappingJackson2HttpMessageConverter
import org.springframework.mock.web.MockServletContext
import org.springframework.test.web.servlet.MockMvc
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post
import org.springframework.test.web.servlet.setup.MockMvcBuilders
import org.springframework.web.context.support.AnnotationConfigWebApplicationContext
import org.springframework.web.servlet.config.annotation.EnableWebMvc
import org.springframework.web.servlet.function.RouterFunction
import org.springframework.web.servlet.function.ServerResponse
import java.lang.reflect.InvocationTargetException
import java.lang.reflect.Proxy
import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.Paths
import java.time.Instant
import kotlin.io.path.isRegularFile
import kotlin.io.path.readText
import kotlin.math.abs
import kotlin.math.max
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import com.metaobjects.testsupport.Proof

/**
 * End-to-end Kotlin Spring proof for call timers and `GET /timers`:
 * 1. A Kotlin Spring Web MVC application mounts `TimersRoute.route(...)` (`metaobjects-core-spring`)
 *    and answers every shared case in `fixtures/timers-endpoint-conformance/cases.json` byte-identically
 *    to TypeScript, including unknown-address 404 parity and non-resetting reads.
 * 2. Generated Kotlin controllers (open + guarded) and repositories compiled with Kotlin 2.0 (`kctfork`)
 *    run against in-memory H2 + Exposed + Spring `MockMvc`, time calls once across layers, treat 4xx
 *    refusals as calls (not failures), count failures with exact exception passthrough, and report rows
 *    through `GET /api/timers`.
 * 3. The full shared fitness corpus compiles cleanly under `timers.generate: true`.
 */
@OptIn(org.jetbrains.kotlin.compiler.plugin.ExperimentalCompilerApi::class)
class KotlinTimersEndpointConformanceTest {

    @Configuration
    @EnableWebMvc
    open class KotlinTimersWebConfig {
        @Bean
        open fun timersRoute(): RouterFunction<ServerResponse> = currentRoute

        companion object {
            lateinit var currentRoute: RouterFunction<ServerResponse>
        }
    }

    private fun buildMvc(route: RouterFunction<ServerResponse>): MockMvc {
        KotlinTimersWebConfig.currentRoute = route
        val ctx = AnnotationConfigWebApplicationContext()
        ctx.servletContext = MockServletContext()
        ctx.register(KotlinTimersWebConfig::class.java)
        ctx.refresh()
        return MockMvcBuilders.webAppContextSetup(ctx).build()
    }

    private fun findFixturesRoot(): Path {
        var cur: Path? = Paths.get("").toAbsolutePath()
        while (cur != null) {
            val candidate = cur.resolve("fixtures")
            if (Files.isDirectory(candidate)) return candidate
            cur = cur.parent
        }
        error("Could not locate fixtures/")
    }

    private fun findRow(name: String, kind: String): TimerRegistry.SnapshotRow? =
        CallTimers.snapshot().firstOrNull { it.name == name && it.kind == kind }

    private fun jacksonMapper(): ObjectMapper = ObjectMapper()
        .registerKotlinModule()
        .registerModule(JavaTimeModule())
        .disable(SerializationFeature.WRITE_DATES_AS_TIMESTAMPS)

    @Test
    fun `Kotlin Spring app mounts TimersRoute and answers all shared conformance cases`() {
        val mapper = jacksonMapper()
        val fixturePath = findFixturesRoot().resolve("timers-endpoint-conformance/cases.json")
        val fixture = mapper.readTree(Files.readString(fixturePath, StandardCharsets.UTF_8))

        val startedAt = Instant.parse(fixture["startedAt"].asText()).toEpochMilli()
        val nowMs = Instant.parse(fixture["now"].asText()).toEpochMilli()
        val copyId = fixture["copyId"].asText()
        val keyEnv = fixture["keyEnv"].asText()
        val key = fixture["key"].asText()

        val reg = TimerRegistry(TimerRegistry.MAX_TIMER_NAMES) { startedAt }
        for (r in fixture["recorded"]) {
            reg.recordAt(
                r["name"].asText(),
                r["kind"].asText(),
                r["durationMs"].asDouble(),
                r["failed"].asBoolean(),
                Instant.parse(r["at"].asText()).toEpochMilli(),
            )
        }
        val known = fixture["known"].map { k ->
            TimersEndpoint.KnownTimer(k["name"].asText(), k["kind"].asText())
        }
        val opts = TimersEndpoint.Options(reg, known, copyId) { nowMs }
        val env: (String) -> String? = { k -> if (k == keyEnv) key else null }

        val mvc = buildMvc(TimersRoute.route(keyEnv, "", env, opts))
        val unsetMvc = buildMvc(TimersRoute.route(keyEnv, "", { null }, opts))
        val emptyMvc = buildMvc(TimersRoute.route(keyEnv, "", { "" }, opts))

        val unknown = mvc.perform(get("/does-not-exist")).andReturn()
        assertEquals(404, unknown.response.status)

        val emptyRes = emptyMvc.perform(get("/timers").header("Authorization", "Bearer $key")).andReturn()
        assertEquals(unknown.response.status, emptyRes.response.status)
        assertEquals(unknown.response.contentType, emptyRes.response.contentType)
        assertEquals(
            unknown.response.getContentAsString(StandardCharsets.UTF_8),
            emptyRes.response.getContentAsString(StandardCharsets.UTF_8),
        )

        var caseCount = 0
        for (c in fixture["cases"]) {
            caseCount++
            val name = c["name"].asText()
            val query = c["query"].asText()
            val unset = c.has("unsetKey") && c["unsetKey"].asBoolean()
            val expect = c["expect"]

            val uri = if (query.isEmpty()) "/timers" else "/timers?$query"
            val req = get(uri)
            if (!c["authorization"].isNull) req.header("Authorization", c["authorization"].asText())
            if (!c["accept"].isNull) req.header("Accept", c["accept"].asText())

            val res = (if (unset) unsetMvc else mvc).perform(req).andReturn()
            val expectedStatus = expect["status"].asInt()
            assertEquals(expectedStatus, res.response.status, "$name status")

            if (expectedStatus == 404) {
                assertEquals(unknown.response.contentType, res.response.contentType, "$name 404 contentType parity")
                assertEquals(
                    unknown.response.getContentAsString(StandardCharsets.UTF_8),
                    res.response.getContentAsString(StandardCharsets.UTF_8),
                    "$name 404 body parity",
                )
                Proof.proveCase("timers-endpoint-conformance/cases#$name")
                continue
            }

            assertEquals("no-store", res.response.getHeader("Cache-Control"), "$name cache-control")
            val body = res.response.getContentAsString(StandardCharsets.UTF_8)

            if (expect.has("contentType")) {
                val expectedCt = expect["contentType"].asText().replace(" ", "").lowercase()
                val actualCt = res.response.contentType.toString().replace(" ", "").lowercase()
                assertEquals(expectedCt, actualCt, "$name contentType")
            }
            if (expect.has("text")) {
                assertEquals(expect["text"].asText(), body, "$name text")
            }
            fun assertJsonRows(expectedRows: JsonNode, actualRows: JsonNode) {
                assertEquals(expectedRows.size(), actualRows.size(), "$name json length")
                for (i in 0 until expectedRows.size()) {
                    val e = expectedRows[i]
                    val a = actualRows[i]
                    assertEquals(e["name"].asText(), a["name"].asText(), "$name[$i].name")
                    assertEquals(e["kind"].asText(), a["kind"].asText(), "$name[$i].kind")
                    assertEquals(e["calls"].asLong(), a["calls"].asLong(), "$name[$i].calls")
                    assertEquals(e["failed"].asLong(), a["failed"].asLong(), "$name[$i].failed")
                    assertEquals(e["totalMs"].asDouble(), a["totalMs"].asDouble(), 1e-6, "$name[$i].totalMs")
                    assertEquals(e["maxMs"].asDouble(), a["maxMs"].asDouble(), 1e-6, "$name[$i].maxMs")
                    val e50 = e["p50Ms"].asDouble()
                    val e95 = e["p95Ms"].asDouble()
                    assertTrue(abs(a["p50Ms"].asDouble() - e50) / max(1.0, e50) < 0.09, "$name[$i].p50Ms")
                    assertTrue(abs(a["p95Ms"].asDouble() - e95) / max(1.0, e95) < 0.09, "$name[$i].p95Ms")
                }
            }
            if (expect.has("json")) {
                assertJsonRows(expect["json"], mapper.readTree(body))
            }
            if (expect.has("envelope")) {
                val expectedEnv = expect["envelope"]
                val actualEnv = mapper.readTree(body)
                assertEquals(setOf("startedAt", "copyId", "rows"), actualEnv.fieldNames().asSequence().toSet(), "$name keys")
                assertEquals(expectedEnv["startedAt"].asText(), actualEnv["startedAt"].asText(), "$name.startedAt")
                assertEquals(expectedEnv["copyId"].asText(), actualEnv["copyId"].asText(), "$name.copyId")
                assertJsonRows(expectedEnv["rows"], actualEnv["rows"])
            }
            if (expect.has("error")) {
                assertEquals(expect["error"], mapper.readTree(body), "$name error")
            }
            Proof.proveCase("timers-endpoint-conformance/cases#$name")
        }
        assertEquals(35, caseCount, "expected all 35 shared conformance cases to run")

        // Non-resetting read check: a second identical request returns identical counters
        val first = mvc.perform(get("/timers").header("Authorization", "Bearer $key")).andReturn()
            .response.getContentAsString(StandardCharsets.UTF_8)
        val second = mvc.perform(get("/timers").header("Authorization", "Bearer $key")).andReturn()
            .response.getContentAsString(StandardCharsets.UTF_8)
        assertEquals(first, second, "reading /timers must never reset counters")
    }

    @Test
    fun `generated Kotlin controller and repository run on H2, time once, skip 4xx refusals, and expose timings`() {
        val suffix = "krt" + (System.nanoTime() and 0xFFFFFL)
        val shipFqn = "acme::$suffix::Shipment"
        val model = """
            { "metadata.root": { "package": "acme::$suffix", "children": [
              { "object.entity": { "name": "Shipment", "children": [
                { "source.rdb": { "@table": "shipments_$suffix" } },
                { "field.long": { "name": "id" } },
                { "field.string": { "name": "code", "@required": true, "@filterable": true } },
                { "identity.primary": { "name": "pk", "@fields": "id", "@generation": "increment" } },
                { "index.lookup": { "name": "byCode", "@fields": ["code"] } }
              ]}}
            ]}}
        """.trimIndent()

        val tempDir = Files.createTempDirectory("kt-timers-rt-")
        try {
            val metaFile = tempDir.resolve("meta.ship.json")
            Files.writeString(metaFile, model, StandardCharsets.UTF_8)
            val uri = URIHelper.toURI("model:file:" + metaFile.toAbsolutePath().toString().replace('\\', '/'))
            val loader = loadUris("kt-rt-$suffix", listOf(uri))
            loader.root.timersSettings = TimersSettings(true)
            loader.root.apiSettings = ApiSettings(null, null, ApiSettings.Guard.REQUIRED, false)

            val srcDir = tempDir.resolve("src")
            val baseArgs = mapOf("outputDir" to srcDir.toString())
            val repoArgs = baseArgs + mapOf("emitFindAll" to "true", "emitIndexFinders" to "true")
            GeneratedFileWriter.beginRun().use {
                KotlinEntityGenerator().apply { setArgs(baseArgs) }.execute(loader)
                KotlinExposedTableGenerator().apply { setArgs(baseArgs) }.execute(loader)
                KotlinFilterAllowlistGenerator().apply { setArgs(baseArgs) }.execute(loader)
                KotlinRepositoryGenerator().apply { setArgs(repoArgs) }.execute(loader)
                KotlinServiceGenerator().apply { setArgs(baseArgs) }.execute(loader)
                KotlinSpringControllerGenerator().apply { setArgs(baseArgs) }.execute(loader)
            }

            val sources = Files.walk(srcDir).use { s ->
                s.filter { it.isRegularFile() && it.toString().endsWith(".kt") }
                    .map { p -> SourceFile.kotlin(srcDir.relativize(p).toString().replace('/', '_'), p.readText()) }
                    .toList()
            }
            val compiled = KotlinCompilation().apply {
                this.sources = sources
                inheritClassPath = true
                messageOutputStream = System.out
            }.compile()
            assertEquals(KotlinCompilation.ExitCode.OK, compiled.exitCode, compiled.messages)

            val cl = compiled.classLoader
            val pkg = "acme.$suffix"
            val stem = suffix.replaceFirstChar { it.uppercaseChar() }
            val tableObj = cl.loadClass("$pkg.ShipmentTable").getDeclaredField("INSTANCE").get(null) as Table
            val entityClass = cl.loadClass("$pkg.Shipment")
            val repoClass = cl.loadClass("$pkg.ShipmentRepositoryBase")
            val ctrlClass = cl.loadClass("$pkg.ShipmentController")
            val policyIface = cl.loadClass("$pkg.${stem}Policy")
            val actorsIface = cl.loadClass("$pkg.Actors")

            val db = Database.connect("jdbc:h2:mem:kt_timers_$suffix;DB_CLOSE_DELAY=-1;MODE=PostgreSQL", driver = "org.h2.Driver")
            transaction(db) { SchemaUtils.create(tableObj) }

            // 1. Repository direct calls are timed
            val repo = repoClass.getDeclaredConstructor().newInstance()
            val insertFn = repoClass.getMethod("insert", entityClass)
            val findByIdFn = repoClass.getMethod("findById", Long::class.javaPrimitiveType)
            val findAllFn = repoClass.getMethod("findAll")
            val findByCodeFn = repoClass.getMethod("findByCode", String::class.java)
            val deleteFn = repoClass.getMethod("delete", Long::class.javaPrimitiveType)
            val newDto = entityClass.getConstructor(Long::class.javaObjectType, String::class.java).newInstance(null, "SHP-1")

            val inserted = insertFn.invoke(repo, newDto)
            val insertedId = entityClass.getMethod("getId").invoke(inserted) as Long
            assertNotNull(findByIdFn.invoke(repo, insertedId))
            assertEquals(1, (findAllFn.invoke(repo) as List<*>).size)
            assertEquals(1, (findByCodeFn.invoke(repo, "SHP-1") as List<*>).size)
            assertEquals(true, deleteFn.invoke(repo, insertedId))

            assertEquals(1L, findRow(shipFqn, "insert")?.calls)
            assertEquals(0L, findRow(shipFqn, "insert")?.failed)
            assertEquals(1L, findRow(shipFqn, "findById")?.calls)
            assertEquals(1L, findRow(shipFqn, "findAll")?.calls)
            assertEquals(1L, findRow(shipFqn, "findByCode")?.calls)
            assertEquals(1L, findRow(shipFqn, "delete")?.calls)

            // Repository nested inside an outer CallTimers.timed call is NOT double-timed
            val outerTag = "acme::$suffix::OuterCall"
            CallTimers.timed(outerTag, "wrap") { findAllFn.invoke(repo) }
            assertEquals(1L, findRow(outerTag, "wrap")?.calls)
            assertEquals(1L, findRow(shipFqn, "findAll")?.calls, "inner repo call must not double-time")

            // 2. Generated guarded controller via MockMvc: 201/200/404/401/403 all count as calls, 0 failures
            val policy = Proxy.newProxyInstance(cl, arrayOf(policyIface)) { _, method, mArgs ->
                if (method.name == "allows") {
                    val reqObj = mArgs[0]
                    val actor = reqObj.javaClass.getMethod("getActor").invoke(reqObj)
                    actor == "admin"
                } else {
                    false
                }
            }
            val actors = Proxy.newProxyInstance(cl, arrayOf(actorsIface)) { _, method, mArgs ->
                if (method.name == "actorOf") {
                    (mArgs[0] as HttpServletRequest).getHeader("X-Actor")
                } else {
                    null
                }
            }

            val mapper = jacksonMapper()
            val validator = Validation.buildDefaultValidatorFactory().validator
            val controller = ctrlClass
                .getDeclaredConstructor(ObjectMapper::class.java, jakarta.validation.Validator::class.java, policyIface, actorsIface)
                .newInstance(mapper, validator, policy, actors)
            val mvc = MockMvcBuilders.standaloneSetup(controller)
                .setMessageConverters(MappingJackson2HttpMessageConverter(mapper))
                .build()

            // Unauthenticated (401 ServiceRefusal) -> call, NOT failure
            assertEquals(401, mvc.perform(get("/api/shipments")).andReturn().response.status)
            // Forbidden (403 ServiceRefusal) -> call, NOT failure
            assertEquals(403, mvc.perform(get("/api/shipments").header("X-Actor", "guest")).andReturn().response.status)
            // Authorized create, list, get (200 + 404), patch, delete
            val createdRes = mvc.perform(
                post("/api/shipments")
                    .header("X-Actor", "admin")
                    .contentType(MediaType.APPLICATION_JSON)
                    .content("""{"code":"SHP-2"}"""),
            ).andReturn()
            assertEquals(201, createdRes.response.status)
            val createdId = mapper.readTree(createdRes.response.contentAsString)["id"].asLong()

            assertEquals(200, mvc.perform(get("/api/shipments").header("X-Actor", "admin")).andReturn().response.status)
            assertEquals(200, mvc.perform(get("/api/shipments/$createdId").header("X-Actor", "admin")).andReturn().response.status)
            assertEquals(404, mvc.perform(get("/api/shipments/999999").header("X-Actor", "admin")).andReturn().response.status)
            assertEquals(
                200,
                mvc.perform(
                    patch("/api/shipments/$createdId")
                        .header("X-Actor", "admin")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""{"code":"SHP-2B"}"""),
                ).andReturn().response.status,
            )
            assertEquals(204, mvc.perform(delete("/api/shipments/$createdId").header("X-Actor", "admin")).andReturn().response.status)

            val listRow = findRow(shipFqn, "list")
            assertNotNull(listRow)
            assertEquals(3L, listRow.calls)
            assertEquals(0L, listRow.failed, "401 and 403 ServiceRefusal must not count as failures")
            assertEquals(2L, findRow(shipFqn, "get")?.calls)
            assertEquals(0L, findRow(shipFqn, "get")?.failed)
            assertEquals(1L, findRow(shipFqn, "create")?.calls)
            assertEquals(1L, findRow(shipFqn, "update")?.calls)
            assertEquals(2L, findRow(shipFqn, "delete")?.calls) // 1 repo + 1 controller

            // Dropping the table forces an unexpected DB failure -> repository records failed = 1 and rethrows
            transaction(db) { exec("DROP TABLE shipments_$suffix") }
            assertFailsWith<InvocationTargetException> { findAllFn.invoke(repo) }
            val findAllAfter = findRow(shipFqn, "findAll")
            assertNotNull(findAllAfter)
            assertEquals(2L, findAllAfter.calls)
            assertEquals(1L, findAllAfter.failed)

            // 3. TimersRoute exposes the live Kotlin timings over GET /api/timers
            val apiTimersMvc = buildMvc(TimersRoute.route("KT_TIMERS_KEY", "/api", { "secret-kt" }, TimersEndpoint.Options.defaults()))
            val timersRes = apiTimersMvc.perform(
                get("/api/timers")
                    .header("Authorization", "Bearer secret-kt")
                    .header("Accept", "application/json"),
            ).andReturn()
            assertEquals(200, timersRes.response.status)
            val rows: JsonNode = mapper.readTree(timersRes.response.getContentAsString(StandardCharsets.UTF_8))
            assertTrue(rows.any { it["name"].asText() == shipFqn && it["kind"].asText() == "list" && it["calls"].asLong() == 3L })
            assertTrue(rows.any { it["name"].asText() == shipFqn && it["kind"].asText() == "findAll" && it["failed"].asLong() == 1L })
        } finally {
            tempDir.toFile().deleteRecursively()
        }
    }

    @Test
    fun `full fitness corpus compiles cleanly under timers generate true`() {
        val fitnessJson = findFixturesRoot().resolve("persistence-conformance/canonical/meta.fitness.json")
        val uri = URIHelper.toURI("model:file:" + fitnessJson.toAbsolutePath().toString().replace('\\', '/'))
        val loader = loadUris("fitness-timers", listOf(uri))
        loader.root.timersSettings = TimersSettings(true)

        val outDir = Files.createTempDirectory("kt-timers-fitness-")
        try {
            val args = mapOf("outputDir" to outDir.toString())
            val gens = listOf(
                KotlinEntityGenerator().apply { setArgs(args) },
                KotlinNamesGenerator().apply { setArgs(args) },
                KotlinExposedTableGenerator().apply { setArgs(args) },
                KotlinRelationsGenerator().apply { setArgs(args) },
                KotlinFilterAllowlistGenerator().apply { setArgs(args) },
                KotlinRepositoryGenerator().apply { setArgs(args) },
                KotlinReportExportGenerator().apply { setArgs(args) },
                KotlinSpringControllerGenerator().apply { setArgs(args) },
            )
            for (g in gens) {
                if (g is RunAware) g.setRun(gens)
            }
            GeneratedFileWriter.beginRun().use {
                for (g in gens) g.execute(loader)
            }
            val sources = Files.walk(outDir).use { s ->
                s.filter { it.isRegularFile() && it.toString().endsWith(".kt") }
                    .map { p -> SourceFile.kotlin(outDir.relativize(p).toString().replace('/', '_'), p.readText()) }
                    .toList()
            }
            assertTrue(sources.isNotEmpty())
            val compiled = KotlinCompilation().apply {
                this.sources = sources
                inheritClassPath = true
                messageOutputStream = System.out
            }.compile()
            assertEquals(KotlinCompilation.ExitCode.OK, compiled.exitCode, compiled.messages)
        } finally {
            outDir.toFile().deleteRecursively()
        }
    }

    @Test
    fun `real H2 duplicate counts as call not failure and other DB error counts as failure with guard off and secret redacted`() {
        val suffix = "kcv" + (System.nanoTime() and 0xFFFFFL)
        val itemFqn = "acme::$suffix::Item"
        val accountFqn = "acme::$suffix::Account"
        val model = """
            { "metadata.root": { "package": "acme::$suffix", "children": [
              { "object.entity": { "name": "Item", "children": [
                { "source.rdb": { "@table": "items_$suffix" } },
                { "field.long": { "name": "id" } },
                { "field.string": { "name": "code", "@required": true, "@maxLength": 40 } },
                { "identity.primary": { "name": "pk", "@fields": "id", "@generation": "increment" } },
                { "identity.secondary": { "name": "itemByCode", "@fields": ["code"] } }
              ]}},
              { "object.entity": { "name": "Account", "children": [
                { "source.rdb": { "@table": "accounts_$suffix" } },
                { "field.long": { "name": "id" } },
                { "field.string": { "name": "code", "@required": true, "@maxLength": 40 } },
                { "field.string": { "name": "pinHash", "@maxLength": 100, "children": [
                  { "view.password": {} }
                ]}},
                { "identity.primary": { "name": "pk", "@fields": "id", "@generation": "increment" } },
                { "identity.secondary": { "name": "accountByCode", "@fields": ["code"] } }
              ]}}
            ]}}
        """.trimIndent()

        val tempDir = Files.createTempDirectory("kt-timers-h2cv-")
        try {
            val metaFile = tempDir.resolve("meta.h2cv.json")
            Files.writeString(metaFile, model, StandardCharsets.UTF_8)
            val uri = URIHelper.toURI("model:file:" + metaFile.toAbsolutePath().toString().replace('\\', '/'))
            val loader = loadUris("kt-h2cv-$suffix", listOf(uri))
            loader.root.timersSettings = TimersSettings(true)
            // Guard deliberately OFF (default open ApiSettings)

            val srcDir = tempDir.resolve("src")
            val args = mapOf("outputDir" to srcDir.toString())
            GeneratedFileWriter.beginRun().use {
                KotlinEntityGenerator().apply { setArgs(args) }.execute(loader)
                KotlinExposedTableGenerator().apply { setArgs(args) }.execute(loader)
                KotlinFilterAllowlistGenerator().apply { setArgs(args) }.execute(loader)
                KotlinSpringControllerGenerator().apply { setArgs(args) }.execute(loader)
            }

            val sources = Files.walk(srcDir).use { s ->
                s.filter { it.isRegularFile() && it.toString().endsWith(".kt") }
                    .map { p -> SourceFile.kotlin(srcDir.relativize(p).toString().replace('/', '_'), p.readText()) }
                    .toList()
            }
            val compiled = KotlinCompilation().apply {
                this.sources = sources
                inheritClassPath = true
                messageOutputStream = System.out
            }.compile()
            assertEquals(KotlinCompilation.ExitCode.OK, compiled.exitCode, compiled.messages)

            val cl = compiled.classLoader
            val pkg = "acme.$suffix"
            val itemTable = cl.loadClass("$pkg.ItemTable").getDeclaredField("INSTANCE").get(null) as Table
            val accountTable = cl.loadClass("$pkg.AccountTable").getDeclaredField("INSTANCE").get(null) as Table
            val db = Database.connect("jdbc:h2:mem:kt_timers_cv_$suffix;DB_CLOSE_DELAY=-1;MODE=PostgreSQL", driver = "org.h2.Driver")
            transaction(db) { SchemaUtils.create(itemTable, accountTable) }

            val mapper = jacksonMapper()
            val validator = Validation.buildDefaultValidatorFactory().validator
            val itemCtrl = cl.loadClass("$pkg.ItemController")
                .getDeclaredConstructor(ObjectMapper::class.java, jakarta.validation.Validator::class.java)
                .newInstance(mapper, validator)
            val accountCtrl = cl.loadClass("$pkg.AccountController")
                .getDeclaredConstructor(ObjectMapper::class.java, jakarta.validation.Validator::class.java)
                .newInstance(mapper, validator)

            val mvc = MockMvcBuilders.standaloneSetup(itemCtrl, accountCtrl)
                .setMessageConverters(MappingJackson2HttpMessageConverter(mapper))
                .build()

            // 1. Guard OFF, no secret: normal create (201), duplicate (409 -> call, NOT failure), dropped table (DB error -> failure)
            assertEquals(
                201,
                mvc.perform(post("/api/items").contentType(MediaType.APPLICATION_JSON).content("""{"code":"DUP-1"}"""))
                    .andReturn().response.status,
            )
            val dupItemRes = mvc.perform(
                post("/api/items").contentType(MediaType.APPLICATION_JSON).content("""{"code":"DUP-1"}"""),
            ).andReturn()
            assertEquals(409, dupItemRes.response.status)
            assertEquals("constraint_violation", mapper.readTree(dupItemRes.response.contentAsString)["error"].asText())
            assertEquals("unique", mapper.readTree(dupItemRes.response.contentAsString)["constraint"].asText())

            var itemCreate = findRow(itemFqn, "create")
            assertNotNull(itemCreate)
            assertEquals(2L, itemCreate.calls)
            assertEquals(0L, itemCreate.failed, "real H2 duplicate must count as call, not failure")

            transaction(db) { exec("DROP TABLE items_$suffix") }
            assertFailsWith<Exception> {
                mvc.perform(post("/api/items").contentType(MediaType.APPLICATION_JSON).content("""{"code":"AFTER-DROP"}"""))
            }
            itemCreate = findRow(itemFqn, "create")
            assertNotNull(itemCreate)
            assertEquals(3L, itemCreate.calls)
            assertEquals(1L, itemCreate.failed, "non-constraint DB error must count as failure")

            // 2. Guard OFF, secret field redacted via valueFree: normal create (201, secret stripped), duplicate (409 -> call, NOT failure), dropped table (failure, secret redacted)
            val okAcctRes = mvc.perform(
                post("/api/accounts").contentType(MediaType.APPLICATION_JSON).content("""{"code":"ACC-1"}"""),
            ).andReturn()
            assertEquals(201, okAcctRes.response.status)
            assertTrue(!mapper.readTree(okAcctRes.response.contentAsString).has("pinHash"))

            val dupAcctRes = mvc.perform(
                post("/api/accounts").contentType(MediaType.APPLICATION_JSON).content("""{"code":"ACC-1"}"""),
            ).andReturn()
            assertEquals(409, dupAcctRes.response.status)
            assertEquals("constraint_violation", mapper.readTree(dupAcctRes.response.contentAsString)["error"].asText())
            assertEquals("unique", mapper.readTree(dupAcctRes.response.contentAsString)["constraint"].asText())

            var acctCreate = findRow(accountFqn, "create")
            assertNotNull(acctCreate)
            assertEquals(2L, acctCreate.calls)
            assertEquals(0L, acctCreate.failed, "real H2 duplicate under valueFree redaction must count as call, not failure")

            transaction(db) { exec("DROP TABLE accounts_$suffix") }
            val dropErr = assertFailsWith<Exception> {
                mvc.perform(post("/api/accounts").contentType(MediaType.APPLICATION_JSON).content("""{"code":"ACC-2"}"""))
            }
            assertTrue(
                generateSequence<Throwable>(dropErr) { it.cause }.any { it.javaClass.simpleName == "ValueFreeSqlException" },
                "expected redacted ValueFreeSqlException in cause chain",
            )
            acctCreate = findRow(accountFqn, "create")
            assertNotNull(acctCreate)
            assertEquals(3L, acctCreate.calls)
            assertEquals(1L, acctCreate.failed, "non-constraint DB error under valueFree redaction must count as failure")
        } finally {
            tempDir.toFile().deleteRecursively()
        }
    }
}

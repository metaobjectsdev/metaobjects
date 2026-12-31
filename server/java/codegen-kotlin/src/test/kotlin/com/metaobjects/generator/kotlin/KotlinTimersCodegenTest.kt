package com.metaobjects.generator.kotlin

import com.metaobjects.config.ApiSettings
import com.metaobjects.config.TimersSettings
import com.metaobjects.generator.util.GeneratedFileWriter
import com.metaobjects.loader.MetaDataLoader
import com.metaobjects.loader.uri.URIHelper
import com.metaobjects.metadata.ktx.loadUris
import com.metaobjects.testsupport.Proof
import com.metaobjects.timers.CallTimers
import com.metaobjects.timers.TimerRegistry
import com.tschuchort.compiletesting.KotlinCompilation
import com.tschuchort.compiletesting.SourceFile
import java.lang.reflect.InvocationTargetException
import java.lang.reflect.Proxy
import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.Paths
import java.util.TreeMap
import kotlin.io.path.isRegularFile
import kotlin.io.path.readText
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertSame
import kotlin.test.assertTrue

/**
 * Opt-in Kotlin call timers (`"timers": { "generate": true }`):
 * - Byte-identical proof: absent and `generate: false` produce identical bytes with zero timer references.
 * - `generate: true` wires controllers, services, and repositories with model names (never user data),
 *   passes Kotlin syntax validation, compiles, times calls once across layers, treats refusals under 500
 *   as calls (not failures), and passes exceptions through unchanged.
 * - Hand-written Kotlin calls `CallTimers.timed(...)` directly with idiomatic trailing-lambda syntax.
 */
@OptIn(org.jetbrains.kotlin.compiler.plugin.ExperimentalCompilerApi::class)
class KotlinTimersCodegenTest {

    private companion object {
        val MODEL = """
            { "metadata.root": { "package": "acme::ship", "children": [
              { "object.entity": { "name": "Shipment", "children": [
                { "source.rdb": { "@table": "shipments" } },
                { "field.long": { "name": "id" } },
                { "field.string": { "name": "code", "@required": true, "@filterable": true } },
                { "identity.primary": { "name": "pk", "@fields": "id", "@generation": "increment" } },
                { "index.lookup": { "name": "byCode", "@fields": ["code"] } }
              ]}},
              { "object.projection": { "name": "ShipmentView", "children": [
                { "source.rdb": { "@kind": "view", "@view": "shipment_view" } },
                { "field.long": { "name": "id", "extends": "Shipment.id" } },
                { "identity.primary": { "name": "pk", "extends": "Shipment.pk" } },
                { "field.string": { "name": "code", "children": [
                  { "origin.passthrough": { "@from": "Shipment.code" } }
                ]}}
              ]}},
              { "object.value": { "name": "Quote", "children": [
                { "field.double": { "name": "amount" } }
              ]}},
              { "api.operational": { "name": "Rates", "children": [
                { "operation.query": { "name": "rateLookup", "@outputRef": "Quote", "@public": true } }
              ]}}
            ]}}
        """.trimIndent()
    }

    private fun findFixturesRoot(): Path {
        var cur: Path? = Paths.get("").toAbsolutePath()
        while (cur != null) {
            val candidate = cur.resolve("fixtures")
            if (Files.isDirectory(candidate)) return candidate
            cur = cur.parent
        }
        throw IllegalStateException("Could not locate fixtures/")
    }

    private fun loadJson(json: String, name: String, setting: TimersSettings?, guardRequired: Boolean = false): MetaDataLoader {
        val dir = Files.createTempDirectory("kt-timers-model-")
        val file = dir.resolve("meta.$name.json")
        Files.writeString(file, json, StandardCharsets.UTF_8)
        val uri = URIHelper.toURI("model:file:" + file.toAbsolutePath().toString().replace('\\', '/'))
        val loader = loadUris(name, listOf(uri))
        if (setting != null) loader.root.timersSettings = setting
        if (guardRequired) loader.root.apiSettings = ApiSettings(null, null, ApiSettings.Guard.REQUIRED, false)
        return loader
    }

    private fun emitAll(loader: MetaDataLoader, outDir: Path, withReportExport: Boolean = false): Map<String, String> {
        val baseArgs = mapOf("outputDir" to outDir.toString())
        val repoArgs = baseArgs + mapOf(
            "emitFindAll" to "true",
            "emitIndexFinders" to "true",
            "emitTransactionHook" to "true",
        )
        val gens = mutableListOf(
            KotlinEntityGenerator().apply { setArgs(baseArgs) },
            KotlinExposedTableGenerator().apply { setArgs(baseArgs) },
            KotlinFilterAllowlistGenerator().apply { setArgs(baseArgs) },
            KotlinRelationsGenerator().apply { setArgs(baseArgs) },
            KotlinRepositoryGenerator().apply { setArgs(repoArgs) },
            KotlinSpringControllerGenerator().apply { setArgs(baseArgs) },
            KotlinServiceGenerator().apply { setArgs(baseArgs) },
            KotlinServiceRoutesGenerator().apply { setArgs(baseArgs) },
        )
        if (withReportExport) {
            gens += KotlinReportExportGenerator().apply { setArgs(baseArgs) }
        }
        for (g in gens) {
            if (g is com.metaobjects.generator.RunAware) g.setRun(gens)
        }
        GeneratedFileWriter.beginRun().use {
            for (g in gens) g.execute(loader)
        }
        val out = TreeMap<String, String>()
        Files.walk(outDir).use { stream ->
            for (p in stream.filter { it.isRegularFile() }.toList()) {
                out[outDir.relativize(p).toString().replace('\\', '/')] = p.readText()
            }
        }
        return out
    }

    private fun findRow(name: String, kind: String): TimerRegistry.SnapshotRow? =
        CallTimers.snapshot().firstOrNull { it.name == name && it.kind == kind }

    @Test
    fun `absent and false emit byte-identical Kotlin with no timer references`() {
        val fixtures = findFixturesRoot()
        val fitnessJson = fixtures.resolve("persistence-conformance/canonical/meta.fitness.json").readText()
        val opsJson = fixtures.resolve("api-contract-conformance/operations/meta.json").readText()

        for ((label, json) in listOf("model" to MODEL, "fitness" to fitnessJson, "operations" to opsJson)) {
            val dirAbsent = Files.createTempDirectory("kt-timers-absent-")
            val dirOff = Files.createTempDirectory("kt-timers-off-")
            try {
                val absent = emitAll(loadJson(json, "$label-absent", null), dirAbsent)
                val off = emitAll(loadJson(json, "$label-off", TimersSettings(false)), dirOff)
                assertEquals(absent.keys, off.keys, "$label: same file set")
                for ((rel, content) in absent) {
                    assertEquals(content, off[rel], "$label:$rel must be byte-identical")
                    assertFalse(content.contains("CallTimers"), "$label:$rel must not mention CallTimers")
                    assertFalse(content.contains("openLayer"), "$label:$rel must not mention openLayer")
                    assertFalse(content.contains("timedLayer"), "$label:$rel must not mention timedLayer")
                    assertFalse(content.contains("timedTxn"), "$label:$rel must not mention timedTxn")
                    assertFalse(content.contains("isConstraintError"), "$label:$rel must not mention isConstraintError")
                }
            } finally {
                dirAbsent.toFile().deleteRecursively()
                dirOff.toFile().deleteRecursively()
            }
        }
    }

    @Test
    fun `generate true wires controllers services and repositories with model names and valid Kotlin syntax`() {
        val fixtures = findFixturesRoot()
        val fitnessJson = fixtures.resolve("persistence-conformance/canonical/meta.fitness.json").readText()
        val syntax = KotlinSyntaxCheck()

        val openDir = Files.createTempDirectory("kt-timers-on-open-")
        val guardedDir = Files.createTempDirectory("kt-timers-on-guarded-")
        val fitnessDir = Files.createTempDirectory("kt-timers-on-fitness-")
        try {
            val openFiles = emitAll(loadJson(MODEL, "open-on", TimersSettings(true)), openDir)
            val ctrl = openFiles.getValue("acme/ship/ShipmentController.kt")
            for (op in listOf("list", "get", "create", "update", "delete")) {
                assertTrue(ctrl.contains("CallTimers.openLayer(\"acme::ship::Shipment\", \"$op\")"), "missing $op in:\n$ctrl")
            }
            assertTrue(ctrl.contains("if (!(isConstraintError(__e))) __t.fail()"), ctrl)
            assertTrue(ctrl.contains("private fun isConstraintError(e: Throwable): Boolean"), ctrl)
            val viewCtrl = openFiles.getValue("acme/ship/ShipmentViewController.kt")
            assertTrue(viewCtrl.contains("CallTimers.openLayer(\"acme::ship::ShipmentView\", \"list\")"), viewCtrl)
            assertTrue(viewCtrl.contains("CallTimers.openLayer(\"acme::ship::ShipmentView\", \"get\")"), viewCtrl)
            assertFalse(viewCtrl.contains("isConstraintError"), viewCtrl)

            val repo = openFiles.getValue("acme/ship/ShipmentRepositoryBase.kt")
            assertTrue(repo.contains("CallTimers.timedLayer(\"acme::ship::Shipment\", op) { inTransaction { block() } }"), repo)
            for (op in listOf("findById", "findAll", "findByCode", "insert", "update", "patch", "delete")) {
                assertTrue(repo.contains("timedTxn(\"$op\")"), "missing repo op $op in:\n$repo")
            }

            val svc = openFiles.getValue("acme/ship/ShipService.kt")
            assertTrue(svc.contains("CallTimers.openLayer(\"acme::ship::Rates\", \"rateLookup\")"), svc)
            assertTrue(svc.contains("__e is ServiceRefusal && __e.status < 500"), svc)

            val guardedFiles = emitAll(loadJson(MODEL, "guarded-on", TimersSettings(true), guardRequired = true), guardedDir)
            val guardedCtrl = guardedFiles.getValue("acme/ship/ShipmentController.kt")
            assertTrue(guardedCtrl.contains("(__e is ServiceRefusal && __e.status < 500) || isConstraintError(__e)"), guardedCtrl)

            val fitnessFiles = emitAll(loadJson(fitnessJson, "fitness-on", TimersSettings(true)), fitnessDir, withReportExport = true)
            assertTrue(fitnessFiles.values.any { it.contains("CallTimers.openLayer(") })
            assertTrue(fitnessFiles.values.any { it.contains("CallTimers.timedLayer(") })

            // Composite-PK entity (Friendship: [personAId, personBId]): /{id} routes omitted,
            // so only list and create carry timers (no timer stands around any omitted route).
            val compositeCtrl = fitnessFiles.getValue("fitness/FriendshipController.kt")
            assertTrue(compositeCtrl.contains("CallTimers.openLayer(\"fitness::Friendship\", \"list\")"), compositeCtrl)
            assertTrue(compositeCtrl.contains("CallTimers.openLayer(\"fitness::Friendship\", \"create\")"), compositeCtrl)
            for (omitted in listOf("get", "update", "delete")) {
                assertFalse(
                    compositeCtrl.contains("CallTimers.openLayer(\"fitness::Friendship\", \"$omitted\")"),
                    "omitted composite-key route $omitted must not carry a timer:\n$compositeCtrl",
                )
            }

            for (files in listOf(openFiles, guardedFiles, fitnessFiles)) {
                for ((rel, content) in files) {
                    if (rel.endsWith(".kt")) {
                        val err = syntax.firstError(rel, content).orElse(null)
                        assertNull(err, "syntax error in $rel: $err")
                        val opens = Regex("CallTimers\\.openLayer\\(").findAll(content).count()
                        val closes = Regex("__t\\.close\\(\\)").findAll(content).count()
                        assertEquals(opens, closes, "unbalanced openTimed/closeTimed in $rel")
                    }
                }
            }
        } finally {
            openDir.toFile().deleteRecursively()
            guardedDir.toFile().deleteRecursively()
            fitnessDir.toFile().deleteRecursively()
        }
        Proof.proveCase("own/timers-data-access")
    }

    @Test
    fun `generated Kotlin service compiles, times once across layers, skips 4xx refusals, and counts 5xx and throws`() {
        val suffix = "kt" + (System.nanoTime() and 0xFFFFFL)
        val uniqueModel = MODEL.replace("acme::ship", "acme::$suffix")
        val ratesFqn = "acme::$suffix::Rates"
        val innerDbTag = "acme::$suffix::InnerRepo"

        val out = Files.createTempDirectory("kt-timers-svc-")
        try {
            val loader = loadJson(uniqueModel, "svc-on", TimersSettings(true))
            val args = mapOf("outputDir" to out.toString())
            GeneratedFileWriter.beginRun().use {
                KotlinEntityGenerator().apply { setArgs(args) }.execute(loader)
                KotlinServiceGenerator().apply { setArgs(args) }.execute(loader)
            }
            val sources = Files.walk(out).use { s ->
                s.filter { it.isRegularFile() && it.toString().endsWith(".kt") }
                    .map { p -> SourceFile.kotlin(out.relativize(p).toString().replace('/', '_'), p.readText()) }
                    .toList()
            }
            val compiled = KotlinCompilation().apply {
                this.sources = sources
                inheritClassPath = true
                messageOutputStream = System.out
            }.compile()
            assertEquals(KotlinCompilation.ExitCode.OK, compiled.exitCode, compiled.messages)

            val cl = compiled.classLoader
            val ktPkg = "acme.$suffix"
            val stem = suffix.replaceFirstChar { it.uppercaseChar() }
            val bodiesIface = cl.loadClass("$ktPkg.${stem}Bodies")
            val svcClass = cl.loadClass("$ktPkg.${stem}Service")
            val quoteClass = cl.loadClass("$ktPkg.Quote")
            val refusalClass = cl.loadClass("$ktPkg.ServiceRefusal")
            val ctxClass = cl.loadClass("$ktPkg.BodyContext")
            val getActor = ctxClass.getMethod("getActor")

            val quote = quoteClass.getConstructor(Double::class.javaObjectType).newInstance(12.5)
            val refusal404 = refusalClass.getConstructor(Int::class.javaPrimitiveType, Map::class.java)
                .newInstance(404, mapOf("error" to "not_found")) as Throwable
            val refusal503 = refusalClass.getConstructor(Int::class.javaPrimitiveType, Map::class.java)
                .newInstance(503, mapOf("error" to "unavailable")) as Throwable
            val boom = IllegalStateException("upstream down")

            val bodies = Proxy.newProxyInstance(cl, arrayOf(bodiesIface)) { _, method, mArgs ->
                if (method.name == "rateLookup") {
                    when (getActor.invoke(mArgs[0])) {
                        "ok" -> CallTimers.timedLayer(innerDbTag, "findById") { quote }
                        "refuse404" -> throw refusal404
                        "refuse503" -> throw refusal503
                        "boom" -> throw boom
                        else -> quote
                    }
                } else {
                    null
                }
            }

            val svc = svcClass.getConstructor(bodiesIface).newInstance(bodies)
            val rateLookup = svcClass.getMethod("rateLookup", Any::class.java)

            assertEquals(quote, rateLookup.invoke(svc, "ok"))
            // Inner layer must NOT record a second timer row
            assertNull(findRow(innerDbTag, "findById"))

            val ex404 = assertFailsWith<InvocationTargetException> { rateLookup.invoke(svc, "refuse404") }
            assertSame(refusal404, ex404.cause)

            val ex503 = assertFailsWith<InvocationTargetException> { rateLookup.invoke(svc, "refuse503") }
            assertSame(refusal503, ex503.cause)

            val exBoom = assertFailsWith<InvocationTargetException> { rateLookup.invoke(svc, "boom") }
            assertSame(boom, exBoom.cause)

            val row = findRow(ratesFqn, "rateLookup")
            assertNotNull(row)
            assertEquals(4L, row.calls)
            assertEquals(2L, row.failed) // 503 + boom counted; ok + 404 not failed
        } finally {
            out.toFile().deleteRecursively()
        }
    }

    @Test
    fun `hand-written Kotlin CallTimers timed works cleanly and suppresses inner layers`() {
        val tag = "acme::manual::Step_${System.nanoTime()}"
        val innerTag = "acme::manual::Inner_${System.nanoTime()}"

        val value: Int = CallTimers.timed(tag, "price") {
            CallTimers.timedLayer(innerTag, "db") { 42 }
        }
        assertEquals(42, value)
        assertNull(findRow(innerTag, "db"))

        val nullable: String? = CallTimers.timed(tag, "lookup") { null }
        assertNull(nullable)

        CallTimers.timed(tag, "notify") { }

        val err = IllegalArgumentException("bad quote")
        val caught = assertFailsWith<IllegalArgumentException> {
            CallTimers.timed(tag, "price") { throw err }
        }
        assertSame(err, caught)

        val priceRow = findRow(tag, "price")
        assertNotNull(priceRow)
        assertEquals(2L, priceRow.calls)
        assertEquals(1L, priceRow.failed)
        assertEquals(1L, findRow(tag, "lookup")?.calls)
        assertEquals(1L, findRow(tag, "notify")?.calls)
    }
}

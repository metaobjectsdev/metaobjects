package com.metaobjects.generator.kotlin

import com.metaobjects.config.WireFormat
import com.metaobjects.generator.Generator
import com.metaobjects.generator.RunAware
import com.metaobjects.loader.MetaDataLoader
import com.metaobjects.metadata.ktx.loadDirectory
import com.tschuchort.compiletesting.KotlinCompilation
import com.tschuchort.compiletesting.SourceFile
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
import kotlin.test.assertNotEquals
import kotlin.test.assertTrue

/**
 * The `report-export` generator (the "Report export" section of `docs/features/api-contract.md`):
 * what it writes, what its shared writer does (compiled and run here), and that the routes
 * generator mounts the `?format` branch only when a `report-export` is in its run. The
 * generated controller is compiled and driven over HTTP by the report lane in
 * `integration-tests-kotlin`.
 */
@OptIn(org.jetbrains.kotlin.compiler.plugin.ExperimentalCompilerApi::class)
class KotlinReportExportGeneratorTest {

    private fun fixtureDir(relative: String): Path {
        var cur: Path? = Paths.get("").toAbsolutePath()
        while (cur != null) {
            val candidate = cur.resolve(relative)
            if (Files.isDirectory(candidate)) return candidate
            cur = cur.parent
        }
        throw IllegalStateException("Could not locate $relative")
    }

    private fun model(): MetaDataLoader = loadDirectory("report-export-with", fixtureDir("fixtures/codegen-noop/reporting/with"))

    private fun emit(
        generators: List<Generator>,
        args: Map<String, String> = emptyMap(),
        wire: WireFormat = WireFormat.DEFAULT,
        run: List<Generator> = generators,
    ): Map<String, String> {
        val outDir = Files.createTempDirectory("report-export-")
        try {
            val loader = model()
            loader.root.wireFormat = wire
            for (gen in generators) {
                if (gen is RunAware) gen.setRun(run)
                gen.setArgs(mapOf("outputDir" to outDir.toString()) + args)
                gen.execute(loader)
            }
            val files = TreeMap<String, String>()
            Files.walk(outDir).use { s ->
                s.filter { it.isRegularFile() }.forEach { files[outDir.relativize(it).toString()] = it.readText() }
            }
            return files
        } finally {
            outDir.toFile().deleteRecursively()
        }
    }

    @Test
    fun `it writes one export module per served object and one shared writer`() {
        val files = emit(listOf(KotlinReportExportGenerator()))
        assertTrue("acme/shop/StoreTotalsExport.kt" in files.keys, files.keys.toString())
        assertTrue("acme/shop/ReportExportWriter.kt" in files.keys, files.keys.toString())
        assertTrue(files.keys.any { it.endsWith("Export.kt") && it != "acme/shop/StoreTotalsExport.kt" }, files.keys.toString())
    }

    @Test
    fun `listExportColumns uses layout dataGrid columns and excludes credentials`() {
        val meta = """{
          "metadata.root": { "package": "acme::shop", "children": [
            { "object.entity": { "name": "Account", "children": [
                { "source.rdb": { "@table": "accounts" } },
                { "field.long": { "name": "id" } },
                { "field.string": { "name": "email" } },
                { "field.string": { "name": "passwordHash", "@secret": true } },
                { "field.string": { "name": "apiToken", "children": [{ "view.password": { "name": "pw" } }] } },
                { "field.string": { "name": "status" } },
                { "identity.primary": { "name": "pk", "@fields": ["id"] } },
                { "layout.dataGrid": { "name": "grid", "@columns": ["email", "passwordHash", "apiToken", "status"] } }
            ] } },
            { "object.entity": { "name": "Plain", "children": [
                { "source.rdb": { "@table": "plains" } },
                { "field.long": { "name": "id" } },
                { "field.string": { "name": "secretCode", "@secret": true } },
                { "field.string": { "name": "title" } },
                { "identity.primary": { "name": "pk", "@fields": ["id"] } }
            ] } }
          ] }
        }""".trimIndent()
        val loader = com.metaobjects.metadata.ktx.loadString("list-export-cols", meta)
        val account = loader.metaObjects.first { it.shortName == "Account" }
        val plain = loader.metaObjects.first { it.shortName == "Plain" }
        assertEquals(listOf("email", "status"), KotlinReportExportGenerator.listExportColumns(account).map { it.name })
        assertEquals(listOf("id", "title"), KotlinReportExportGenerator.listExportColumns(plain).map { it.name })
    }

    @Test
    fun `the options reach the writer constants`() {
        val set = writer(mapOf("xmlNulls" to "nil", "csvBom" to "true"))
        assertEquals(true, set.getField("EXPORT_CSV_BOM").get(null))
        assertEquals(true, set.getField("EXPORT_XML_NIL").get(null))
        val defaults = writer(emptyMap())
        assertEquals(false, defaults.getField("EXPORT_CSV_BOM").get(null))
        assertEquals(false, defaults.getField("EXPORT_XML_NIL").get(null))
    }

    @Test
    fun `a bad option is refused`() {
        assertFailsWith<Exception> { emit(listOf(KotlinReportExportGenerator()), mapOf("xmlNulls" to "null")) }
        assertFailsWith<Exception> { emit(listOf(KotlinReportExportGenerator()), mapOf("maxRows" to "0")) }
    }

    @Test
    fun `the routes generator mounts the format branch only when a report-export is in its run`() {
        fun routes() = listOf(KotlinEntityGenerator(), KotlinExposedTableGenerator(), KotlinFilterAllowlistGenerator(), KotlinSpringControllerGenerator())
        val bare = emit(routes(), run = emptyList())
        val without = emit(routes())
        val with = routes().let { gens -> emit(gens, run = gens + KotlinReportExportGenerator()) }
        // A run with no report-export generator is byte-identical to one never told about its run.
        assertEquals(bare, without)
        val report = "acme/shop/StoreTotalsController.kt"
        assertNotEquals(without.getValue(report), with.getValue(report))
        // Non-controller files are byte-identical; served controllers gain the ?format branch.
        for ((path, text) in without) {
            if (!path.endsWith("Controller.kt")) assertEquals(text, with[path], path)
        }
    }

    @Test
    fun `a list outside the export generator's filters compiles and refuses csv`() {
        val meta = """{
          "metadata.root": { "package": "acme::shop", "children": [
            { "object.entity": { "name": "Alpha", "children": [
                { "source.rdb": { "@table": "alphas" } },
                { "field.long": { "name": "id" } },
                { "identity.primary": { "name": "pk", "@fields": ["id"] } }
            ] } },
            { "object.entity": { "name": "Beta", "children": [
                { "source.rdb": { "@table": "betas" } },
                { "field.long": { "name": "id" } },
                { "identity.primary": { "name": "pk", "@fields": ["id"] } }
            ] } },
            { "object.entity": { "name": "Animal", "@discriminator": "kind", "children": [
                { "source.rdb": { "@table": "animals" } },
                { "field.long": { "name": "id" } },
                { "field.enum": { "name": "kind", "@values": ["Dog", "Cat"] } },
                { "identity.primary": { "name": "pk", "@fields": ["id"], "@generation": "increment" } }
            ] } },
            { "object.entity": { "name": "Dog", "extends": "Animal", "@discriminatorValue": "Dog", "children": [
                { "field.int": { "name": "barks" } }
            ] } }
          ] }
        }""".trimIndent()
        val export = KotlinReportExportGenerator()
        export.setFilters(listOf("acme::shop::Alpha", "acme::shop::Dog"))
        val generators = listOf(
            KotlinEntityGenerator(), KotlinExposedTableGenerator(), KotlinFilterAllowlistGenerator(), export,
            KotlinSpringControllerGenerator(),
        )
        val outDir = Files.createTempDirectory("report-export-filtered-")
        try {
            val loader = com.metaobjects.metadata.ktx.loadString("list-export-filtered", meta)
            for (gen in generators) {
                if (gen is RunAware) gen.setRun(generators)
                gen.setArgs(mapOf("outputDir" to outDir.toString()))
                gen.execute(loader)
            }
            val paths = Files.walk(outDir).use { s -> s.filter { it.isRegularFile() }.toList() }
            val result = KotlinCompilation().apply {
                sources = paths.map { SourceFile.kotlin(outDir.relativize(it).toString().replace('/', '_'), it.readText()) }
                inheritClassPath = true
                messageOutputStream = System.out
            }.compile()
            assertEquals(KotlinCompilation.ExitCode.OK, result.exitCode, result.messages)

            val controller = result.classLoader.loadClass("acme.shop.BetaController")
            val ctor = controller.declaredConstructors.minByOrNull { it.parameterCount }!!
            val instance = ctor.newInstance(
                com.fasterxml.jackson.databind.ObjectMapper(),
                jakarta.validation.Validation.buildDefaultValidatorFactory().validator,
            )
            val response = controller.declaredMethods.single { it.name == "list" }.invoke(
                instance, null, "csv", org.springframework.mock.web.MockHttpServletRequest("GET", "/betas"),
            ) as org.springframework.http.ResponseEntity<*>
            assertEquals(400, response.statusCode.value())
            assertEquals(mapOf("error" to "invalid_format", "expected" to listOf("json")), response.body)
        } finally {
            outDir.toFile().deleteRecursively()
        }
    }

    /** The shared writer, generated and compiled, with the entity row classes it never touches. */
    /** A served report over an entity with a `field.duration` dimension. */
    private val durationModel = """{
      "metadata.root": { "package": "acme::shop", "children": [
        { "object.entity": { "name": "Call", "children": [
            { "source.rdb": { "@table": "calls" } },
            { "field.long": { "name": "id" } },
            { "field.duration": { "name": "holdFor" } },
            { "identity.primary": { "name": "id", "@fields": ["id"] } },
            { "dimension.attribute": { "name": "holdFor", "@of": "Call.holdFor" } },
            { "measure.aggregate": { "name": "calls", "@agg": "count", "@of": "Call.id" } }
        ] } },
        { "object.report": { "name": "CallsByHold", "@from": "Call", "@dimensions": ["holdFor"], "@measures": ["calls"],
          "children": [ { "source.rdb": { "@kind": "view", "@table": "v_calls_by_hold" } } ] } }
      ] }
    }""".trimIndent()

    private fun emitDuration(): Map<String, String> {
        val outDir = Files.createTempDirectory("report-export-duration-")
        try {
            val gen = KotlinReportExportGenerator()
            gen.setArgs(mapOf("outputDir" to outDir.toString()))
            gen.execute(com.metaobjects.metadata.ktx.loadString("report-export-duration", durationModel))
            val files = TreeMap<String, String>()
            Files.walk(outDir).use { st ->
                st.filter { it.isRegularFile() }.forEach { files[outDir.relativize(it).toString()] = it.readText() }
            }
            return files
        } finally {
            outDir.toFile().deleteRecursively()
        }
    }

    @Test
    fun `the duration cell is in the writer only when a served report has a duration column`() {
        // No duration in the model: the writer is the one it always was, with no duration text at all.
        val plain = emit(listOf(KotlinReportExportGenerator())).getValue("acme/shop/ReportExportWriter.kt")
        assertFalse("uration" in plain, plain)
        // A duration column: the export calls the duration cell, and the writer differs from the
        // plain one by exactly that factory.
        val files = emitDuration()
        val export = files.getValue("acme/shop/CallsByHoldExport.kt")
        assertTrue("ReportExportWriter.duration(row.holdFor)" in export, export)
        val withDuration = files.getValue("acme/shop/ReportExportWriter.kt")
        assertTrue("fun duration(value: java.time.Duration?): Cell" in withDuration, withDuration)
        val start = withDuration.indexOf("    /** A field.duration in its canonical")
        val end = withDuration.indexOf("    /** A decimal as the wire setting writes it")
        assertEquals(plain, withDuration.substring(0, start) + withDuration.substring(end))
        // And it compiles and writes the canonical form.
        val result = KotlinCompilation().apply {
            sources = listOf(SourceFile.kotlin("ReportExportWriter.kt", withDuration))
            inheritClassPath = true
            messageOutputStream = java.io.OutputStream.nullOutputStream()
        }.compile()
        assertEquals(KotlinCompilation.ExitCode.OK, result.exitCode, result.messages)
        val w = W(result.classLoader.loadClass("acme.shop.ReportExportWriter"))
        val cell = w.call("duration", java.time.Duration.ofSeconds(-90, -500_000_000))!!
        assertEquals("-PT1M30.5S", cell.javaClass.getMethod("getText").invoke(cell))
    }

    private fun writer(args: Map<String, String>, wire: WireFormat = WireFormat.DEFAULT): Class<*> {
        val files = emit(listOf(KotlinReportExportGenerator()), args, wire)
        val result = KotlinCompilation().apply {
            sources = listOf(SourceFile.kotlin("ReportExportWriter.kt", files.getValue("acme/shop/ReportExportWriter.kt")))
            inheritClassPath = true
            messageOutputStream = java.io.OutputStream.nullOutputStream()
        }.compile()
        assertEquals(KotlinCompilation.ExitCode.OK, result.exitCode, result.messages)
        return result.classLoader.loadClass("acme.shop.ReportExportWriter")
    }

    private class W(val cls: Class<*>) {
        val inst: Any = cls.getField("INSTANCE").get(null)
        private fun m(name: String, vararg types: Class<*>) = cls.getMethod(name, *types)
        fun text(v: Any?): Any = m("text", Any::class.java).invoke(inst, v)!!
        fun raw(v: Any?): Any = m("raw", Any::class.java).invoke(inst, v)!!
        fun decimal(v: java.math.BigDecimal?): Any = m("decimal", java.math.BigDecimal::class.java).invoke(inst, v)!!
        fun csv(names: List<String>, rows: List<List<Any>>): String =
            String(m("csv", List::class.java, List::class.java).invoke(inst, names, rows) as ByteArray, Charsets.UTF_8)
        fun xml(root: String, names: List<String>, rows: List<List<Any>>): String =
            String(m("xml", String::class.java, List::class.java, List::class.java).invoke(inst, root, names, rows) as ByteArray, Charsets.UTF_8)
        fun call(name: String, vararg v: Any?): Any? = cls.methods.first { it.name == name && it.parameterCount == v.size }.invoke(inst, *v)
    }

    @Test
    fun `csv quotes, uses CRLF and guards string cells only`() {
        val w = W(writer(emptyMap()))
        val out = w.csv(
            listOf("a", "b"),
            listOf(
                listOf(w.text("=SUM(1)"), w.raw(-5)),
                listOf(w.text("+1"), w.raw(null)),
                listOf(w.text("\tx"), w.text("\rx")),
                listOf(w.text("say \"hi\""), w.text("a,b")),
                listOf(w.text("l1\nl2"), w.text("")),
                listOf(w.text("-2"), w.decimal(java.math.BigDecimal("1.500"))),
            ),
        )
        assertEquals(
            "a,b\r\n'=SUM(1),-5\r\n'+1,\r\n'\tx,\"'\rx\"\r\n\"say \"\"hi\"\"\",\"a,b\"\r\n\"l1\nl2\",\r\n'-2,1.500\r\n",
            out,
        )
    }

    @Test
    fun `a decimal cell is written as the wire setting writes the list route`() {
        val value = java.math.BigDecimal("12.50")
        // native: what Jackson writes for a BigDecimal, the list route's own bytes
        val jackson = com.fasterxml.jackson.databind.ObjectMapper().writeValueAsString(value)
        assertEquals("12.50", jackson)
        val native = W(writer(emptyMap()))
        assertEquals("a\r\n$jackson\r\n", native.csv(listOf("a"), listOf(listOf(native.decimal(value)))))
        // string: the canonical form (ADR-0019 Amendment 1)
        val pinned = W(writer(emptyMap(), WireFormat(WireFormat.Decimals.STRING, WireFormat.NullMembers.OMIT, WireFormat.Durations.ISO)))
        assertEquals(
            "a,b,c\r\n12.5,0,1000\r\n",
            pinned.csv(listOf("a", "b", "c"), listOf(listOf(
                pinned.decimal(value), pinned.decimal(java.math.BigDecimal("0.0")), pinned.decimal(java.math.BigDecimal("1E+3")),
            ))),
        )
    }

    @Test
    fun `temporal cells keep their seconds as the json wire does`() {
        val w = W(writer(emptyMap()))
        assertEquals(
            "d,t,ldt,frac\r\n2026-01-01,10:00:00,2026-01-01T10:00:00,10:00:00.12\r\n",
            w.csv(listOf("d", "t", "ldt", "frac"), listOf(listOf(
                w.raw(java.time.LocalDate.of(2026, 1, 1)),
                w.raw(java.time.LocalTime.of(10, 0)),
                w.raw(java.time.LocalDateTime.of(2026, 1, 1, 10, 0)),
                w.raw(java.time.LocalTime.of(10, 0, 0, 120_000_000)),
            ))),
        )
    }

    @Test
    fun `the BOM constant puts one byte order mark first`() {
        assertEquals("﻿a\r\n", W(writer(mapOf("csvBom" to "true"))).csv(listOf("a"), emptyList()))
        assertEquals("a\r\n", W(writer(emptyMap())).csv(listOf("a"), emptyList()))
    }

    @Test
    fun `xml escapes text and writes a null as empty or as xsi nil`() {
        val empty = W(writer(emptyMap()))
        assertEquals(
            "<R><row><a>&lt;&amp;&gt;</a><b/></row></R>",
            empty.xml("R", listOf("a", "b"), listOf(listOf(empty.text("<&>"), empty.raw(null)))),
        )
        val nil = W(writer(mapOf("xmlNulls" to "nil")))
        assertEquals(
            "<R xmlns:xsi=\"http://www.w3.org/2001/XMLSchema-instance\"><row><a>x</a><b xsi:nil=\"true\"/></row></R>",
            nil.xml("R", listOf("a", "b"), listOf(listOf(nil.text("x"), nil.raw(null)))),
        )
    }

    @Test
    fun `the request side lists the wired formats and builds the headers`() {
        val w = W(writer(emptyMap()))
        assertEquals(true, w.call("isFormat", "csv"))
        assertEquals(false, w.call("isFormat", "CSV"))
        assertEquals(false, w.call("isFormat", ""))
        assertEquals(false, w.call("isFormat", "xlsx"))
        assertEquals(mapOf("error" to "invalid_format", "expected" to listOf("csv", "json", "xml")), w.call("invalidFormat"))
        assertEquals(mapOf("error" to "export_too_large", "maxRows" to 7), w.call("tooLarge", 7))
        assertEquals("export_with_count", (w.call("withCountRefused") as Map<*, *>)["error"])
        assertEquals(true, w.call("isTruthy", "true"))
        assertEquals(true, w.call("isTruthy", "1"))
        assertEquals(false, w.call("isTruthy", "0"))
        assertEquals("attachment; filename=\"x.csv\"", w.call("contentDisposition", "x", "csv"))
        assertEquals("text/csv; charset=utf-8", w.call("contentType", "csv"))
        assertEquals("application/xml", w.call("contentType", "xml"))
        assertEquals("application/json", w.call("contentType", "json"))
    }
}

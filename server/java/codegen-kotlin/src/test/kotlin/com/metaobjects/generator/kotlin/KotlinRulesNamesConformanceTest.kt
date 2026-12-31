package com.metaobjects.generator.kotlin

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.metaobjects.generator.GeneratorException
import com.metaobjects.generator.util.RuleNamesWalk
import com.metaobjects.loader.MetaDataLoader
import com.tschuchort.compiletesting.KotlinCompilation
import com.tschuchort.compiletesting.SourceFile
import java.lang.reflect.Modifier
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.Paths
import java.util.TreeMap
import kotlin.io.path.name
import kotlin.io.path.readText
import kotlin.io.path.writeText
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import com.metaobjects.testsupport.Proof

/**
 * Kotlin lane of `fixtures/rules-names-conformance`: the generated names of operations,
 * permissions, errors, lifecycles, jobs and resources, and a renamed node breaks the code that
 * used its constant.
 */
@OptIn(org.jetbrains.kotlin.compiler.plugin.ExperimentalCompilerApi::class)
class KotlinRulesNamesConformanceTest {

    private val corpus: Path = generateSequence(Paths.get("").toAbsolutePath()) { it.parent }
        .map { it.resolve("fixtures/rules-names-conformance") }.first { Files.isDirectory(it) }

    /** Files of both generators by path, for the corpus model after [edit]. */
    private fun generate(edit: (String) -> String = { it }): Map<String, String> {
        val dir = Files.createTempDirectory("kt-rules-names-")
        try {
            val uris = Files.list(corpus.resolve("model")).use { s -> s.sorted().toList() }
                .map { p -> dir.resolve(p.name).also { it.writeText(edit(p.readText())) }.toUri() }
            val loader = MetaDataLoader.fromUris("rules-names", uris)
            val out = dir.resolve("out")
            for (gen in listOf(KotlinNamesGenerator(), KotlinRulesNamesGenerator())) {
                gen.setArgs(mapOf("outputDir" to out.toString()))
                gen.execute(loader)
            }
            return Files.walk(out).use { s ->
                s.filter { Files.isRegularFile(it) }.toList()
                    .associate { out.relativize(it).toString() to it.readText() }.toSortedMap()
            }
        } finally {
            dir.toFile().deleteRecursively()
        }
    }

    private fun compile(files: Map<String, String>): KotlinCompilation.Result = KotlinCompilation().apply {
        sources = files.map { (path, text) -> SourceFile.kotlin(path.replace('/', '_'), text) }
        inheritClassPath = true
        messageOutputStream = java.io.OutputStream.nullOutputStream()
    }.compile()

    private fun member(name: String) = KotlinNaming.namesMember(name)
    private fun type(name: String) = RuleNamesWalk.typeIdent(name)
    private fun JsonNode.text(key: String): String? = get(key).let { if (it.isNull) null else it.asText() }
    private fun JsonNode.at(): String = text("package")!!.replace("::", ".")
    private fun joined(array: JsonNode) = array.joinToString(",") { it.asText() }

    /** Every constant the fixture calls for, by the path code reads it at. */
    private fun expectedConstants(): Map<String, String?> {
        val expected = ObjectMapper().readTree(corpus.resolve("expected.json").toFile())
        val all = TreeMap<String, String?>()
        for (p in expected["packages"]) {
            all["${p.at()}.RulePermissions.ALL"] = joined(p["permissions"])
            all["${p.at()}.RuleErrorCodes.BUSINESS_ERRORS"] = joined(p["businessErrors"])
            for (c in expected["shellErrors"]) all["${p.at()}.RuleErrorCodes.${member(c.asText())}"] = c.asText()
        }
        for (l in expected["lifecycles"]) {
            val at = "${l.at()}.${l.text("entity")}Rules.${type(l.text("field")!!)}"
            all["$at.FIELD"] = l.text("field")
            all["$at.INITIAL"] = l.text("initial")
            all["$at.TERMINAL_STATES"] = joined(l["terminal"])
            for (s in l["states"]) all["$at.States.${member(s.asText())}"] = s.asText()
            for (t in l["transitions"]) {
                val name = t.text("name")!!
                all["$at.Transitions.${member(name)}"] = name
                t.text("permission")?.let { all["$at.Permissions.${member(name)}"] = it }
            }
        }
        for (api in expected["apis"]) {
            val cls = "${api.at()}.${api.text("name")}Operations"
            all["$cls.API_FULL_NAME"] = api.text("fullName")
            for (op in api["operations"]) {
                val at = "$cls.${type(op.text("name")!!)}"
                all["$at.NAME"] = op.text("name")
                op.text("permission")?.let { all["$at.PERMISSION"] = it }
                for (e in op["errors"]) all["$at.Errors.${member(e.asText())}"] = e.asText()
            }
        }
        for (system in expected["systems"]) {
            val at = "${system.at()}.${system.text("name")}"
            for (job in system["jobs"]) {
                val name = job.text("name")!!
                val nested = "${at}Jobs.${type(name)}"
                all["$nested.NAME"] = name
                all["$nested.SCHEDULE"] = job.text("schedule")
                all["$nested.TIME_ZONE"] = job.text("timeZone")
                all["${at}Jobs.${member(name)}_FULL_NAME"] = job.text("fullName")
            }
            for (r in system["resources"]) {
                val prefix = "${at}Resources.${member(r.text("name")!!)}"
                all["${prefix}_NAME"] = r.text("name")
                all["${prefix}_KIND"] = r.text("kind")
                all["${prefix}_FULL_NAME"] = r.text("fullName")
            }
        }
        return all
    }

    private fun valueOf(o: Any?): String? = when (o) {
        is Enum<*> -> o.javaClass.getMethod("getValue").invoke(o) as String
        is List<*> -> o.joinToString(",") { valueOf(it)!! }
        else -> o as String?
    }

    @Test
    fun `every name in the model has its constant and nothing else does`() {
        val compiled = compile(generate())
        assertEquals(KotlinCompilation.ExitCode.OK, compiled.exitCode, compiled.messages)
        val constants = TreeMap<String, String?>()
        val root = compiled.outputDirectory.toPath()
        val types = Files.walk(root).use { s -> s.toList() }.map { root.relativize(it).toString() }
            .filter { it.endsWith(".class") }.map { it.removeSuffix(".class").replace('/', '.') }
            .filter { !it.endsWith("Names") }
        for (name in types) {
            for (f in compiled.classLoader.loadClass(name).declaredFields) {
                if (f.isSynthetic || !Modifier.isStatic(f.modifiers) || f.name in setOf("INSTANCE", "\$ENTRIES")) continue
                f.isAccessible = true
                constants["${name.replace('$', '.')}.${f.name}"] = valueOf(f.get(null))
            }
        }
        assertEquals<Map<String, String?>>(expectedConstants(), constants)
        Proof.proveCase("rules-names-conformance/expected")
    }

    @Test
    fun `renaming an operation a job or a resource breaks code that used its constant`() {
        val consumer = "Consumer.kt" to """
            val used = listOf(
                acme.shipping.ShippingOperations.PriceCheck.NAME,
                acme.shipping.WarehouseJobs.NIGHTLY_EXPORT_FULL_NAME,
                acme.shipping.WarehouseResources.DROPS_FULL_NAME,
            )
        """.trimIndent()
        val before = compile(generate() + consumer)
        assertEquals(KotlinCompilation.ExitCode.OK, before.exitCode, before.messages)

        val renamed = generate {
            it.replace("\"priceCheck\"", "\"quotePrice\"").replace("\"drops\"", "\"uploads\"")
                .replace("\"nightlyExport\"", "\"eveningExport\"")
        }
        val alone = compile(renamed)
        assertEquals(KotlinCompilation.ExitCode.OK, alone.exitCode, alone.messages)
        val broken = compile(renamed + consumer)
        assertEquals(KotlinCompilation.ExitCode.COMPILATION_ERROR, broken.exitCode)
        for (old in listOf("PriceCheck", "NIGHTLY_EXPORT_FULL_NAME", "DROPS_FULL_NAME")) {
            assertTrue(old in broken.messages, broken.messages)
        }
    }

    @Test
    fun `a names file never takes the name of an object`() {
        for (taken in listOf("WarehouseResources", "ShippingOperations", "RuleErrorCodes")) {
            val files = generate { it.replace("\"PriceCheckInput\"", "\"$taken\"") }
            assertFalse("acme/shipping/$taken.kt" in files, files.keys.toString())
            assertTrue("acme/shipping/returns/$taken.kt" in files, files.keys.toString())
        }
    }

    @Test
    fun `an API called Meta leaves the service generator its file`() {
        val files = generate { it.replace("\"name\": \"Shipping\"", "\"name\": \"Meta\"") }
        assertTrue(files.keys.none { it.endsWith("/MetaOperations.kt") || it.endsWith("/ShippingOperations.kt") }, files.keys.toString())
    }

    @Test
    fun `two names that fold into one constant are refused naming both`() {
        val operations = assertFailsWith<GeneratorException> {
            generate { it.replace("\"openShipments\"", "\"price_check\"") }
        }.message!!
        assertTrue("\"priceCheck\"" in operations && "\"price_check\"" in operations, operations)
        val resources = assertFailsWith<GeneratorException> {
            generate { it.replace("\"labelJobs\"", "\"drops_full\"") }
        }.message!!
        assertTrue("'drops'" in resources && "'drops_full'" in resources, resources)
    }
}

package com.metaobjects.generator.kotlin

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.metaobjects.loader.MetaDataLoader
import com.tschuchort.compiletesting.KotlinCompilation
import com.tschuchort.compiletesting.SourceFile
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.Paths
import kotlin.io.path.name
import kotlin.io.path.readText
import kotlin.io.path.writeText
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import com.metaobjects.testsupport.Proof

/**
 * Kotlin lane of `fixtures/full-name-conformance`: every object's generated names object carries
 * the object's own full name, and a renamed object breaks the code that used it.
 */
@OptIn(org.jetbrains.kotlin.compiler.plugin.ExperimentalCompilerApi::class)
class KotlinFullNameConformanceTest {

    private val corpus: Path = generateSequence(Paths.get("").toAbsolutePath()) { it.parent }
        .map { it.resolve("fixtures/full-name-conformance") }.first { Files.isDirectory(it) }

    /** Generated files by path, for the corpus model after [edit]. */
    private fun generate(vararg entities: String, edit: (String) -> String = { it }): Map<String, String> {
        val dir = Files.createTempDirectory("kt-full-names-model-")
        try {
            val uris = Files.list(corpus.resolve("model")).use { s -> s.sorted().toList() }
                .map { p -> dir.resolve(p.name).also { it.writeText(edit(p.readText())) }.toUri() }
            return generate(MetaDataLoader.fromUris("full-names", uris), *entities)
        } finally {
            dir.toFile().deleteRecursively()
        }
    }

    private fun generate(loader: MetaDataLoader, vararg entities: String): Map<String, String> {
        val out = Files.createTempDirectory("kt-full-names-")
        try {
            KotlinNamesGenerator().apply {
                setEntities(entities.toList())
                setArgs(mapOf("outputDir" to out.toString()))
            }.execute(loader)
            return Files.walk(out).use { s ->
                s.filter { Files.isRegularFile(it) }.toList()
                    .associate { out.relativize(it).toString() to it.readText() }.toSortedMap()
            }
        } finally {
            out.toFile().deleteRecursively()
        }
    }

    private fun load(json: String) =
        MetaDataLoader.fromString("probe", json, com.metaobjects.loader.MetaDataSource.MetaDataFormat.JSON)

    private fun compile(files: Map<String, String>): KotlinCompilation.Result = KotlinCompilation().apply {
        sources = files.map { (path, text) -> SourceFile.kotlin(path.replace('/', '_'), text) }
        inheritClassPath = true
        messageOutputStream = java.io.OutputStream.nullOutputStream()
    }.compile()

    private fun constants(type: Class<*>): Map<String, String> =
        type.declaredFields.filter { it.type == String::class.java }.associate { it.name to it.get(null) as String }

    @Test
    fun `every object names itself`() {
        val expected: List<JsonNode> =
            ObjectMapper().readTree(corpus.resolve("expected.json").toFile()).get("objects").toList()
        val files = generate()
        // Exactly one file per listed object, so an object the corpus says has no file has none.
        assertEquals(
            expected.map { it.get("fullName").asText().replace("::", "/") + "Names.kt" }.toSortedSet(), files.keys.toSortedSet())
        val compiled = compile(files)
        assertEquals(KotlinCompilation.ExitCode.OK, compiled.exitCode, compiled.messages)
        for (o in expected) {
            val fullName = o.get("fullName").asText()
            val type = compiled.classLoader.loadClass(fullName.replace("::", ".") + "Names")
            val all = constants(type)
            assertEquals(o.get("name").asText(), all["NAME"])
            assertEquals(fullName, all["FULL_NAME"])
            assertEquals(o.get("subType").asText(), all["SUB_TYPE"])
            val fields = o.get("fields").map { KotlinNaming.namesMember(it.asText()) + "_FIELD" }.toSet()
            assertTrue(all.keys.containsAll(fields), "$fullName: ${all.keys}")
            when (o.get("form").asText()) {
                // Only what is true of an object with no table: no empty source, column or key.
                "names" -> {
                    assertEquals(fields + setOf("TYPE", "SUB_TYPE", "NAME", "FULL_NAME"), all.keys)
                    assertFalse(type.declaredFields.any { it.name == "COLUMNS_BY_FIELD" }, fullName)
                }
                "fragment" -> assertTrue(all.keys.none { it.startsWith("SOURCE_") }, fullName)
                else -> assertTrue(
                    all.any { (k, v) -> k.startsWith("SOURCE_PRIMARY_") && v == o.get("physical").asText() }, fullName)
            }
        }
        Proof.proveCase("full-name-conformance/expected")
    }

    @Test
    fun `renaming an object breaks code that used its constant`() {
        val consumer = "Consumer.kt" to
            "val used = listOf(acme.shipping.ShipmentNames.FULL_NAME, acme.shipping.AddressNames.FULL_NAME)\n"
        val before = compile(generate() + consumer)
        assertEquals(KotlinCompilation.ExitCode.OK, before.exitCode, before.messages)

        val renamed = generate {
            it.replace("\"Shipment\"", "\"Consignment\"").replace("\"Shipment.", "\"Consignment.")
                .replace("\"Address\"", "\"PostalAddress\"")
        }
        val alone = compile(renamed)
        assertEquals(KotlinCompilation.ExitCode.OK, alone.exitCode, alone.messages)
        val broken = compile(renamed + consumer)
        assertEquals(KotlinCompilation.ExitCode.COMPILATION_ERROR, broken.exitCode)
        assertTrue("ShipmentNames" in broken.messages && "AddressNames" in broken.messages, broken.messages)
    }

    @Test
    fun `an object itself called AddressNames keeps its name`() {
        // The value object's constants would be generated over the other object's own class.
        assertEquals(
            setOf("acme/shipping/returns/AddressNames.kt"),
            generate("Address") { it.replace("\"ReturnLabel\"", "\"AddressNames\"") }.keys)
    }

    @Test
    fun `what a file holds does not depend on the selection`() {
        // A concrete value object a stored object extends is that object's column fragment.
        val model = """{ "metadata.root": { "package": "acme::probe", "children": [
            { "object.value": { "name": "Audit", "children": [ { "field.string": { "name": "createdBy" } } ] } },
            { "object.entity": { "name": "Order", "extends": "Audit", "children": [
              { "source.rdb": { "@table": "orders" } },
              { "field.long": { "name": "id" } },
              { "identity.primary": { "name": "pk", "@fields": "id" } } ] } } ] } }"""
        val file = "acme/probe/AuditNames.kt"
        val whole = generate(load(model)).getValue(file)
        assertTrue("CREATED_BY_COLUMN: String = \"created_by\"" in whole, whole)
        assertEquals(whole, generate(load(model), "Audit")[file])
    }

    @Test
    fun `a value object whose field names collide is left out and the run goes on`() {
        val files = generate {
            it.replace("\"name\": \"street\"", "\"name\": \"street_line\"")
                .replace("\"name\": \"postCode\"", "\"name\": \"streetLine\"")
        }
        assertFalse("acme/shipping/AddressNames.kt" in files, files.keys.toString())
        assertTrue("acme/shipping/ShipmentNames.kt" in files, files.keys.toString())
    }
}

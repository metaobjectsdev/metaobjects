package com.metaobjects.generator.kotlin

import com.metaobjects.metadata.ktx.loadString
import org.junit.jupiter.api.Test
import java.nio.file.Files
import kotlin.io.path.readText
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/**
 * A string `@default` is the data class's ctor default unless it is one of the listed database
 * spellings (`fixtures/default-expression-conformance/`). Text that only looks like a call is a plain
 * value, a newline or quote is escaped into the Kotlin literal, and a `@dbDefault` is the database's.
 */
class KotlinStringDefaultLiteralTest {

    private val model = """
        { "metadata.root": { "package": "acme::setting", "children": [
          { "object.entity": { "name": "Setting", "children": [
            { "source.rdb": { "@table": "settings" } },
            { "field.long": { "name": "id" } },
            { "field.string": { "name": "label", "@default": "N/A (unknown)" } },
            { "field.string": { "name": "note", "@default": "line one\nline \"two\" ${'$'}x" } },
            { "field.string": { "name": "token", "@default": "gen_random_uuid()" } },
            { "field.string": { "name": "heading", "@default": "Untitled()" } },
            { "field.string": { "name": "reference", "@required": true, "@dbDefault": "upper('ref-1')" } },
            { "field.timestamp": { "name": "openedAt", "@required": true, "@default": "now()" } },
            { "field.timestamp": { "name": "seenAt", "@dbDefault": "CURRENT_TIMESTAMP(3)" } },
            { "identity.primary": { "@fields": "id", "@generation": "increment" } }
          ] } }
        ] } }
    """.trimIndent()

    @Test
    fun `a string default is a literal unless it is a database expression`() {
        val out = Files.createTempDirectory("kgen-str-default-")
        try {
            KotlinEntityGenerator().apply { setArgs(mapOf("outputDir" to out.toString())) }
                .execute(loadString("stringDefaults", model))
            val src = out.resolve("acme/setting/Setting.kt").readText()
            assertTrue("\"N/A (unknown)\"" in src, "label keeps its literal default; saw:\n$src")
            assertTrue("\"line one\\nline \\\"two\\\" \\\$x\"" in src, "note's default is escaped; saw:\n$src")
            assertFalse("gen_random_uuid" in src, "a database expression is not a ctor default; saw:\n$src")
        } finally {
            out.toFile().deleteRecursively()
        }
    }

    private fun generate(vararg generators: com.metaobjects.generator.direct.MultiFileDirectGeneratorBase<*>): Map<String, String> {
        val out = Files.createTempDirectory("kgen-db-default-")
        try {
            val loader = loadString("dbDefaults", model)
            for (g in generators) { g.setArgs(mapOf("outputDir" to out.toString())); g.execute(loader) }
            return out.toFile().walk().filter { it.isFile }.associate { it.name to it.readText() }
        } finally {
            out.toFile().deleteRecursively()
        }
    }

    @Test
    fun `a field the database fills may be left out of the data class`() {
        val src = generate(KotlinEntityGenerator()).getValue("Setting.kt")
        assertTrue("\"Untitled()\"" in src, "text that looks like a call is a plain value; saw:\n$src")
        assertTrue(Regex("val reference: String\\? = null").containsMatchIn(src), "@dbDefault is absent-able; saw:\n$src")
        // An old spelling keeps the type a model written before @dbDefault generated.
        assertTrue(Regex("val openedAt: \\w+,?\n").containsMatchIn(src), "openedAt keeps its type; saw:\n$src")
    }

    @Test
    fun `an absent value is not written over the database's default`() {
        val table = generate(KotlinExposedTableGenerator()).getValue("SettingTable.kt")
        fun column(name: String) = table.lines().single { it.trim().startsWith("val $name") }
        assertTrue(column("reference").endsWith(".databaseGenerated()"), table)
        assertTrue(column("seenAt").endsWith(".nullable().databaseGenerated()"), table)
        assertTrue(column("openedAt").endsWith(".databaseGenerated()"), table)
        assertFalse("databaseGenerated" in column("heading"), table)

        val controller = generate(KotlinSpringControllerGenerator()).getValue("SettingController.kt")
        assertTrue("dto.reference?.let { value -> it[SettingTable.reference] = value }" in controller, controller)
        assertTrue("dto.seenAt?.let { value -> it[SettingTable.seenAt] = value }" in controller, controller)
        assertTrue("it[SettingTable.heading] = dto.heading" in controller, controller)
    }
}

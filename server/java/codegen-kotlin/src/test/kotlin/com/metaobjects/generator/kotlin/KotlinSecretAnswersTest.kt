package com.metaobjects.generator.kotlin

import com.metaobjects.generator.Generator
import com.metaobjects.generator.GeneratorException
import com.metaobjects.metadata.ktx.loadString
import java.nio.file.Files
import java.nio.file.Path
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/**
 * An object inside an answer, and a value object an operation answers, is sent whole: a `@secret`
 * member there refuses the generator that would send it, and only that one. An entity's own
 * credential is left out of every answer and of the data class's text.
 */
class KotlinSecretAnswersTest {

    private val contact = """{ "object.value": { "name": "Contact", "children": [
        { "field.string": { "name": "city" } }, { "field.string": { "name": "pin", "@secret": true } } ] } }"""

    private fun entity(name: String, field: String) = """{ "object.entity": { "name": "$name", "children": [
        { "source.rdb": { "@table": "t_${name.lowercase()}" } }, { "field.long": { "name": "id" } }, $field,
        { "identity.primary": { "name": "pk", "@fields": ["id"], "@generation": "increment" } } ] } }"""

    private fun objectField(name: String, ref: String, extra: String = "") =
        """{ "field.object": { "name": "$name", "@objectRef": "$ref", "@storage": "jsonb"$extra } }"""

    private fun operation(name: String, output: String, many: Boolean, key: String = "") = """{ "api.operational": { "name": "Ops$name", "children": [
        { "operation.query": { "name": "$name", "@outputRef": "$output", "@many": $many, "@public": true, "children": [
            { "binding.rest": { "@method": "GET", "@path": "/$name$key" } } ] } } ] } }"""

    private fun <T> generated(objects: List<String>, vararg generators: Generator, read: (Path) -> T): T {
        val out = Files.createTempDirectory("ksecret-answers-")
        try {
            val loader = loadString("secret-answers",
                """{ "metadata.root": { "package": "acme::secrets", "children": [${objects.joinToString(",")}] } }""")
            for (g in generators) {
                g.setArgs(mapOf("outputDir" to out.toString()))
                g.execute(loader)
            }
            return read(out.resolve("acme/secrets"))
        } finally {
            out.toFile().deleteRecursively()
        }
    }

    private fun refuses(g: Generator, subject: String, owner: String, path: String, vararg objects: String) {
        val e = assertFailsWith<GeneratorException> { generated(objects.toList(), g) { } }
        assertEquals("$subject would send the @secret member \"pin\" of \"$owner\" ($path): an object inside an answer, " +
            "or a value object, is sent whole. Move the secret to the entity, as a field of its own, where the generated " +
            "routes leave it out.", e.message)
    }

    @Test
    fun `rows holding a secret member are refused at any depth`() {
        val g = KotlinSpringControllerGenerator()
        refuses(g, "\"Account\"", "Contact", "Account.contact.pin", contact, entity("Account", objectField("contact", "Contact")))
        refuses(g, "\"Account\"", "Contact", "Account.contacts.pin", contact,
            entity("Account", objectField("contacts", "Contact", ""","isArray": true""")))
        refuses(g, "\"Account\"", "Contact", "Account.contacts.pin", contact,
            entity("Account", """{ "field.map": { "name": "contacts", "@objectRef": "Contact" } }"""))
        val box = """{ "object.value": { "name": "Box", "children": [ ${objectField("contact", "Contact")} ] } }"""
        refuses(g, "\"Account\"", "Contact", "Account.box.contact.pin", contact, box, entity("Account", objectField("box", "Box")))
        val node = """{ "object.value": { "name": "Node", "children": [ { "field.object": { "name": "next", "@objectRef": "Node" } },
            { "field.string": { "name": "pin", "@secret": true } } ] } }"""
        refuses(g, "\"Account\"", "Node", "Account.node.pin", node, entity("Account", objectField("node", "Node")))
    }

    @Test
    fun `generating what sends nothing stays allowed and a stripped object is not refused`() {
        val text = generated(listOf(contact, entity("Account", objectField("contact", "Contact"))), KotlinEntityGenerator()) {
            Files.readString(it.resolve("Contact.kt"))
        }
        assertTrue("override fun toString(): String =\n        \"Contact(city=${'$'}{city})\"" in text, text)
        val controller = generated(
            listOf(contact, entity("Account", objectField("contact", "Contact", ""","@secret": true"""))),
            KotlinSpringControllerGenerator(),
        ) { Files.readString(it.resolve("AccountController.kt")) }
        assertTrue("stripCredentials(mapper, row, \"contact\")" in controller, controller)
    }

    @Test
    fun `an operation refuses a value object's secret and leaves an entity's out`() {
        refuses(KotlinServiceRoutesGenerator(), "operation \"getGrant\"", "Grant", "Grant.pin",
            contact.replace("Contact", "Grant"), operation("getGrant", "Grant", false))
        val account = entity("Account", """{ "field.string": { "name": "pinHash", "@secret": true } }""")
        generated(listOf(account, operation("current", "Account", false, "/{id}"), operation("recent", "Account", true)),
            KotlinEntityGenerator(), KotlinServiceRoutesGenerator()) { dir ->
            val routes = Files.readString(dir.resolve("SecretsServiceRoutes.kt"))
            assertTrue("return ResponseEntity.ok(stripCredentials(objectMapper, service.current(" in routes, routes)
            assertTrue(".map { stripCredentials(objectMapper, it, \"pinHash\") })" in routes, routes)
            assertTrue("private fun stripCredentials(" in routes, routes)
            val entity = Files.readString(dir.resolve("Account.kt"))
            assertFalse("pinHash=" in entity, entity)
        }
    }
}

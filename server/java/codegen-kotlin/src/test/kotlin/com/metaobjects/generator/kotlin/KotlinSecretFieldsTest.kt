package com.metaobjects.generator.kotlin

import com.metaobjects.metadata.ktx.loadString
import java.nio.file.Files
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/**
 * #484 — the generated HTTP boundary never returns a credential (`view.password`) and ignores a
 * `@formExclude` or credential field on writes. The wire and storage behaviour of both marks is gated
 * behaviourally by the api-contract `secret-fields/` corpus in the integration-tests-kotlin generated lane
 * (responses, and the stored rows after every write). These tests pin the generator's design: the entity
 * keeps its declared types and the controller redacts at the boundary.
 */
class KotlinSecretFieldsTest {

    private fun model(marked: Boolean, requiredCredential: Boolean = false) = """{
      "metadata.root": { "package": "acme::secrets", "children": [
        { "object.entity": { "name": "Account", "children": [
            { "source.rdb":   { "@table": "accounts" } },
            { "field.long":   { "name": "id" } },
            { "field.string": { "name": "name", "@required": true, "@maxLength": 100 } },
            { "field.string": { "name": "tokenHash", "@maxLength": 100${if (marked) """, "@formExclude": true""" else ""} } },
            { "field.string": { "name": "pinHash", "@maxLength": 100${if (requiredCredential) """, "@required": true""" else ""}${if (marked) """, "children": [ { "view.password": {} } ]""" else ""} } },
            { "identity.primary": { "@fields": "id", "@generation": "increment" } }
        ] } }
      ] }
    }""".trimIndent()

    private fun controllerAndEntity(marked: Boolean, requiredCredential: Boolean = false): Pair<String, String> {
        val out = Files.createTempDirectory("ksecret-")
        try {
            val loader = loadString("secret-fields-$marked-$requiredCredential", model(marked, requiredCredential))
            KotlinEntityGenerator().apply { setArgs(mapOf("outputDir" to out.toString())) }.execute(loader)
            KotlinSpringControllerGenerator().apply { setArgs(mapOf("outputDir" to out.toString())) }.execute(loader)
            val dir = out.resolve("acme/secrets")
            return Files.readString(dir.resolve("AccountController.kt")) to Files.readString(dir.resolve("Account.kt"))
        } finally {
            out.toFile().deleteRecursively()
        }
    }

    @Test
    fun `only the credential is redacted on read and the entity keeps its types`() {
        val (controller, entity) = controllerAndEntity(marked = true)
        assertTrue("stripCredentials(mapper, row, \"pinHash\")" in controller, controller)
        assertFalse("tokenHash\"" in controller.substringAfter("private fun redactAccount").substringBefore("\n\n"), controller)
        assertTrue("redactAccount(objectMapper, it)" in controller && "redactAccount(objectMapper, rowToAccount(row))" in controller, controller)
        assertTrue("tokenHash = row[AccountTable.tokenHash]," in controller, controller)
        assertTrue("pinHash = row[AccountTable.pinHash]," in controller, controller)
        assertFalse("JsonInclude" in entity, entity)
    }

    @Test
    fun `a required credential stays a non-null property with no JsonInclude`() {
        val (controller, entity) = controllerAndEntity(marked = true, requiredCredential = true)
        assertTrue(Regex("val pinHash: String[,\\s)]").containsMatchIn(entity), entity)
        assertFalse("val pinHash: String?" in entity, entity)
        assertFalse("JsonInclude" in entity, entity)
        assertTrue("stripCredentials(mapper, row, \"pinHash\")" in controller, controller)
    }

    /** A TPH base whose subtypes share `token` and `memo`: plain on AThing (first in subtype order), marked on BThing. */
    private val tphSharedColumn = """{
      "metadata.root": { "package": "acme::secrets", "children": [
        { "object.entity": { "name": "Thing", "@discriminator": "kind", "children": [
            { "source.rdb": { "@table": "things" } },
            { "field.long": { "name": "id" } },
            { "field.enum": { "name": "kind", "@values": ["A", "B"] } },
            { "identity.primary": { "@fields": "id", "@generation": "increment" } }
        ] } },
        { "object.entity": { "name": "AThing", "extends": "Thing", "@discriminatorValue": "A", "children": [
            { "field.string": { "name": "token", "@maxLength": 100 } },
            { "field.string": { "name": "memo", "@maxLength": 100 } }
        ] } },
        { "object.entity": { "name": "BThing", "extends": "Thing", "@discriminatorValue": "B", "children": [
            { "field.string": { "name": "token", "@maxLength": 100, "children": [ { "view.password": {} } ] } },
            { "field.string": { "name": "memo", "@maxLength": 100, "@formExclude": true } }
        ] } }
      ] }
    }""".trimIndent()

    @Test
    fun `a TPH column marked on a later subtype is hidden and never bound on create`() {
        val out = Files.createTempDirectory("ksecret-tph-")
        try {
            val loader = loadString("secret-fields-tph-shared", tphSharedColumn)
            KotlinSpringControllerGenerator().apply { setArgs(mapOf("outputDir" to out.toString())) }.execute(loader)
            val controller = Files.readString(out.resolve("acme/secrets/ThingController.kt"))
            assertTrue("stripCredentials(mapper, row, \"token\")" in controller, controller)
            assertFalse("it[token] = dto.token" in controller, controller)
            assertFalse("it[memo] = dto.memo" in controller, controller)
        } finally {
            out.toFile().deleteRecursively()
        }
    }

    @Test
    fun `a TPH column marked on a later subtype is never written by any subtype PATCH`() {
        val out = Files.createTempDirectory("ksecret-tph-patch-")
        try {
            val loader = loadString("secret-fields-tph-patch", tphSharedColumn)
            KotlinSpringControllerGenerator().apply { setArgs(mapOf("outputDir" to out.toString())) }.execute(loader)
            val controller = Files.readString(out.resolve("acme/secrets/ThingController.kt"))
            for (f in listOf("token", "memo")) {
                assertFalse("body.has(\"$f\")" in controller, controller)
                assertFalse("it[ThingTable.$f]" in controller, controller)
            }
        } finally {
            out.toFile().deleteRecursively()
        }
    }

    @Test
    fun `a model with neither mark generates the plain write and read paths`() {
        val (controller, entity) = controllerAndEntity(marked = false)
        for (f in listOf("tokenHash", "pinHash")) {
            assertTrue("it[AccountTable.$f] = dto.$f" in controller, controller)
            assertTrue("$f = row[AccountTable.$f]," in controller, controller)
        }
        assertTrue("listOf(\"name\", \"tokenHash\", \"pinHash\").any { body.has(it) }" in controller, controller)
        assertFalse("redactAccount" in controller, controller)
        assertFalse("JsonInclude" in entity, entity)
    }

    @Test
    fun `a credential marked filterable and sortable is on neither allowlist`() {
        val out = Files.createTempDirectory("ksecret-allow-")
        try {
            val source = model(marked = true)
                .replace("\"name\": \"name\"", "\"name\": \"name\", \"@filterable\": true, \"@sortable\": true")
                .replace("\"name\": \"pinHash\"", "\"name\": \"pinHash\", \"@filterable\": true, \"@sortable\": true")
            val loader = loadString("secret-fields-allowlist", source)
            KotlinSpringControllerGenerator().apply { setArgs(mapOf("outputDir" to out.toString())) }.execute(loader)
            KotlinFilterAllowlistGenerator().apply { setArgs(mapOf("outputDir" to out.toString())) }.execute(loader)
            val dir = out.resolve("acme/secrets")

            val filter = Files.readString(dir.resolve("AccountFilterAllowlist.kt"))
            assertTrue("\"name\"" in filter, filter)
            assertFalse("pinHash" in filter, filter)

            val controller = Files.readString(dir.resolve("AccountController.kt"))
            val sort = controller.substringAfter("AccountSortRules: Map<String, ListSortRule> = ").substringBefore("\n)\n")
            assertTrue("\"name\"" in sort, sort)
            assertFalse("pinHash" in sort, sort)
        } finally {
            out.toFile().deleteRecursively()
        }
    }

    private fun tphFilterableToken(aTokenChildren: String, bTokenChildren: String) = """{
      "metadata.root": { "package": "acme::secrets", "children": [
        { "object.entity": { "name": "Thing", "@discriminator": "kind", "children": [
            { "source.rdb": { "@table": "things" } },
            { "field.long": { "name": "id" } },
            { "field.enum": { "name": "kind", "@values": ["A", "B"] } },
            { "identity.primary": { "@fields": "id", "@generation": "increment" } }
        ] } },
        { "object.entity": { "name": "AThing", "extends": "Thing", "@discriminatorValue": "A", "children": [
            { "field.string": { "name": "token", "@maxLength": 100, "@filterable": true, "@sortable": true$aTokenChildren } },
            { "field.string": { "name": "label", "@maxLength": 100, "@filterable": true, "@sortable": true } }
        ] } },
        { "object.entity": { "name": "BThing", "extends": "Thing", "@discriminatorValue": "B", "children": [
            { "field.string": { "name": "token", "@maxLength": 100, "@filterable": true, "@sortable": true$bTokenChildren } }
        ] } }
      ] }
    }""".trimIndent()

    @Test
    fun `a column any sibling subtype hides is on no filter or sort allowlist in either declaration order`() {
        val credential = ", \"children\": [ { \"view.password\": {} } ]"
        for ((i, order) in listOf("" to credential, credential to "").withIndex()) {
            val out = Files.createTempDirectory("ksecret-tph-allow-")
            try {
                val loader = loadString("secret-fields-tph-allow-$i", tphFilterableToken(order.first, order.second))
                KotlinSpringControllerGenerator().apply { setArgs(mapOf("outputDir" to out.toString())) }.execute(loader)
                KotlinFilterAllowlistGenerator().apply { setArgs(mapOf("outputDir" to out.toString())) }.execute(loader)
                val dir = out.resolve("acme/secrets")

                val filter = Files.readString(dir.resolve("ThingFilterAllowlist.kt"))
                assertTrue("\"label\"" in filter, filter)
                assertFalse("token" in filter, filter)

                val controller = Files.readString(dir.resolve("ThingController.kt"))
                val sort = controller.substringAfter("ThingSortRules: Map<String, ListSortRule> = ").substringBefore("\n)\n")
                assertFalse("token" in sort, sort)
            } finally {
                out.toFile().deleteRecursively()
            }
        }
    }

    @Test
    fun `a field with secret true and no view password is hidden stripped and excluded from allowlists`() {
        val out = Files.createTempDirectory("ksecret-attr-")
        try {
            val source = """{
              "metadata.root": { "package": "acme::secrets", "children": [
                { "object.entity": { "name": "Account", "children": [
                    { "source.rdb":   { "@table": "accounts" } },
                    { "field.long":   { "name": "id" } },
                    { "field.string": { "name": "name", "@required": true, "@maxLength": 100, "@filterable": true, "@sortable": true } },
                    { "field.string": { "name": "apiKey", "@maxLength": 100, "@secret": true, "@filterable": true, "@sortable": true } },
                    { "identity.primary": { "@fields": "id", "@generation": "increment" } }
                ] } }
              ] }
            }""".trimIndent()
            val loader = loadString("secret-attr-only", source)
            KotlinEntityGenerator().apply { setArgs(mapOf("outputDir" to out.toString())) }.execute(loader)
            KotlinSpringControllerGenerator().apply { setArgs(mapOf("outputDir" to out.toString())) }.execute(loader)
            KotlinFilterAllowlistGenerator().apply { setArgs(mapOf("outputDir" to out.toString())) }.execute(loader)
            val dir = out.resolve("acme/secrets")

            val controller = Files.readString(dir.resolve("AccountController.kt"))
            assertTrue("stripCredentials(mapper, row, \"apiKey\")" in controller, controller)
            assertFalse("it[AccountTable.apiKey] = dto.apiKey" in controller, controller)
            assertFalse("body.has(\"apiKey\")" in controller, controller)
            val filter = Files.readString(dir.resolve("AccountFilterAllowlist.kt"))
            assertTrue("\"name\"" in filter, filter)
            assertFalse("apiKey" in filter, filter)
            val sort = controller.substringAfter("AccountSortRules: Map<String, ListSortRule> = ").substringBefore("\n)\n")
            assertTrue("\"name\"" in sort, sort)
            assertFalse("apiKey" in sort, sort)
        } finally {
            out.toFile().deleteRecursively()
        }
    }

    /** A driver's text can carry the row, and Exposed logs a failed attempt itself: every write is wrapped inside its transaction. */
    @Test
    fun `every write drops the driver's text when the table holds a credential`() {
        val wrapped = Regex("transaction \\{\\s+valueFree \\{")
        val (marked, _) = controllerAndEntity(marked = true)
        assertEquals(3, wrapped.findAll(marked).count(), marked)
        assertTrue("else -> throw valueFreeError(e)" in marked, marked)
        assertTrue("\"Account database call failed: \" + kinds" in marked, marked)

        val (plain, _) = controllerAndEntity(marked = false)
        assertTrue("else -> throw e\n" in plain, plain)
        assertFalse("valueFree" in plain, plain)

        val out = Files.createTempDirectory("ksecret-tph-rethrow-")
        try {
            val loader = loadString("secret-fields-tph-rethrow", tphSharedColumn)
            KotlinSpringControllerGenerator().apply { setArgs(mapOf("outputDir" to out.toString())) }.execute(loader)
            val tph = Files.readString(out.resolve("acme/secrets/ThingController.kt"))
            assertEquals(6, wrapped.findAll(tph).count(), tph)
            assertTrue("\"Thing database call failed: \" + kinds" in tph, tph)
        } finally {
            out.toFile().deleteRecursively()
        }
    }
}

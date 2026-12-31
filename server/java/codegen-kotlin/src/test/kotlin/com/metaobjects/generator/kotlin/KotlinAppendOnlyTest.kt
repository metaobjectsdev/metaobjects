package com.metaobjects.generator.kotlin

import com.metaobjects.loader.LoaderOptions
import com.metaobjects.loader.MetaDataLoader
import com.metaobjects.loader.InMemoryStringSource
import com.metaobjects.loader.MetaDataSource
import com.metaobjects.`object`.AppendOnly
import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.nio.file.Path
import kotlin.io.path.isRegularFile
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import com.metaobjects.testsupport.Proof

/** ADR-0074: `@appendOnly` in Kotlin codegen (noop fixture + TPH shared-table). */
class KotlinAppendOnlyTest {

    private val work: Path = Files.createTempDirectory("kotlin-append-only")

    @AfterTest
    fun cleanUp() {
        work.toFile().deleteRecursively()
    }

    private fun fixtureDir(): Path {
        var p: Path? = Path.of("").toAbsolutePath()
        while (p != null && !Files.isDirectory(p.resolve("fixtures/codegen-noop/append-only"))) {
            p = p.parent
        }
        return checkNotNull(p) { "could not locate fixtures/codegen-noop/append-only" }
            .resolve("fixtures/codegen-noop/append-only")
    }

    private fun generateAll(loader: MetaDataLoader, tag: String): Map<String, String> {
        val out = Files.createDirectories(work.resolve(tag))
        for (g in listOf(
            KotlinEntityGenerator(),
            KotlinExposedTableGenerator(),
            KotlinFilterAllowlistGenerator(),
            KotlinRepositoryGenerator(),
            KotlinSpringControllerGenerator(),
        )) {
            g.setArgs(mapOf("outputDir" to out.toString()))
            g.execute(loader)
        }
        return Files.walk(out).use { s ->
            s.filter { it.isRegularFile() }.toList().associate { p ->
                out.relativize(p).toString().replace('\\', '/') to Files.readString(p, StandardCharsets.UTF_8)
            }
        }
    }

    @Test
    fun `codegen noop fixture keeps Note byte identical and drops Entry update and delete`() {
        val dir = fixtureDir()
        val off = generateAll(MetaDataLoader.fromDirectory("without", dir.resolve("without")), "without")
        val on = generateAll(MetaDataLoader.fromDirectory("with", dir.resolve("with")), "with")

        for ((k, v) in off) {
            if ("Note" in k) assertEquals(v, on[k], k)
        }

        val repo = on.entries.first { it.key.endsWith("EntryRepositoryBase.kt") }.value
        assertTrue("fun insert(" in repo)
        assertFalse("fun update(" in repo)
        assertFalse("fun patch(" in repo)
        assertFalse("fun delete(" in repo)

        val ctrl = on.entries.first { it.key.endsWith("EntryController.kt") }.value
        assertTrue("@PostMapping" in ctrl)
        assertTrue("method_not_allowed" in ctrl)
        assertTrue("METHOD_NOT_ALLOWED" in ctrl)
        assertFalse("fun update(" in ctrl)
        assertFalse("fun delete(" in ctrl)
        Proof.proveCase("codegen-noop/append-only")
    }

    @Test
    fun `shared table tph drops update and delete for every subtype`() {
        val model = """
            { "metadata.root": { "package": "acme", "children": [
              { "object.entity": { "name": "BaseEvent", "@discriminator": "kind", "children": [
                { "source.rdb": { "@table": "events" } },
                { "field.long": { "name": "id" } },
                { "field.enum": { "name": "kind", "@required": true, "@values": ["LOGIN", "LOGOUT"] } },
                { "identity.primary": { "name": "pk", "@fields": "id", "@generation": "increment" } }
              ]}},
              { "object.entity": { "name": "Login", "extends": "BaseEvent", "@discriminatorValue": "LOGIN", "@appendOnly": true, "children": [
                { "field.string": { "name": "actor", "@required": true } }
              ]}},
              { "object.entity": { "name": "Logout", "extends": "BaseEvent", "@discriminatorValue": "LOGOUT", "children": [
                { "field.string": { "name": "reason" } }
              ]}}
            ]}}
        """.trimIndent()
        val loader = MetaDataLoader(LoaderOptions.create(false, false, true), MetaDataLoader.SUBTYPE_MANUAL, "kt-tph-ao")
        loader.init()
        loader.load(listOf(InMemoryStringSource(model, "meta.events.json", MetaDataSource.MetaDataFormat.JSON)))
        assertTrue(AppendOnly.isAppendOnly(loader.getMetaObjectByName("acme::BaseEvent")))
        assertTrue(AppendOnly.isAppendOnly(loader.getMetaObjectByName("acme::Login")))
        assertTrue(AppendOnly.isAppendOnly(loader.getMetaObjectByName("acme::Logout")))

        val files = generateAll(loader, "tph")
        val ctrl = files.getValue("acme/BaseEventController.kt")
        assertTrue("method_not_allowed" in ctrl)
        assertFalse("fun updateLogin(" in ctrl)
        assertFalse("fun deleteLogin(" in ctrl)
        assertFalse("fun updateLogout(" in ctrl)
        assertFalse("fun deleteLogout(" in ctrl)
    }

    @Test
    fun `an extension with only a replica view shares its base's table`() {
        val word = "\"@appendOnly\": true, "
        for (table in listOf("\"@table\": \"orders\", ", "")) for (onBase in listOf(true, false)) {
            val model = """
            { "metadata.root": { "package": "acme", "children": [
              { "object.entity": { "name": "Order", ${if (onBase) word else ""}"children": [
                { "source.rdb": { $table"name": "store" } },
                { "field.long": { "name": "id" } },
                { "field.string": { "name": "code", "@required": true } },
                { "identity.primary": { "name": "pk", "@fields": "id", "@generation": "increment" } }
              ]}},
              { "object.entity": { "name": "OrderListing", "extends": "Order", ${if (onBase) "" else word}"children": [
                { "source.rdb": { "name": "listing", "@role": "replica", "@kind": "view", "@view": "v_order_listing" } }
              ]}}
            ]}}
            """.trimIndent()
            val tag = "replica-$onBase-${table.isEmpty()}"
            val loader = MetaDataLoader(LoaderOptions.create(false, false, true), MetaDataLoader.SUBTYPE_MANUAL, tag)
            loader.init()
            loader.load(listOf(InMemoryStringSource(model, "meta.orders.json", MetaDataSource.MetaDataFormat.JSON)))
            assertTrue(AppendOnly.isAppendOnly(loader.getMetaObjectByName("acme::Order")))
            assertTrue(AppendOnly.isAppendOnly(loader.getMetaObjectByName("acme::OrderListing")))
            val ctrl = generateAll(loader, tag).getValue("acme/OrderController.kt")
            assertTrue("method_not_allowed" in ctrl)
            assertFalse("fun delete(" in ctrl)
        }
    }
}

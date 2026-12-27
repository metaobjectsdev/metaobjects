package com.metaobjects.integration.kotlin.api.generated

import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.module.kotlin.registerKotlinModule
import com.metaobjects.generator.kotlin.KotlinEntityGenerator
import com.metaobjects.generator.kotlin.KotlinExposedTableGenerator
import com.metaobjects.generator.kotlin.KotlinFilterAllowlistGenerator
import com.metaobjects.generator.kotlin.KotlinNaming
import com.metaobjects.generator.kotlin.KotlinRelationsGenerator
import com.metaobjects.generator.kotlin.KotlinRepositoryGenerator
import com.metaobjects.generator.kotlin.KotlinSpringControllerGenerator
import com.metaobjects.metadata.ktx.loadString
import com.tschuchort.compiletesting.KotlinCompilation
import com.tschuchort.compiletesting.SourceFile
import org.jetbrains.exposed.sql.Database
import org.jetbrains.exposed.sql.SchemaUtils
import org.jetbrains.exposed.sql.Table
import org.jetbrains.exposed.sql.transactions.transaction
import org.springframework.http.HttpMethod
import org.springframework.http.MediaType
import org.springframework.http.converter.json.MappingJackson2HttpMessageConverter
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.request
import org.springframework.test.web.servlet.setup.MockMvcBuilders
import java.net.URI
import java.nio.charset.StandardCharsets
import java.nio.file.Files
import kotlin.io.path.isRegularFile
import kotlin.io.path.readText
import kotlin.test.Test
import kotlin.test.assertEquals

/**
 * End-to-end compile-and-run proof that a Kotlin project whose entities declare fields named after
 * Exposed `Table` members (every name in [KotlinNaming.RESERVED_TABLE_MEMBERS], including `source`)
 * compiles across all Exposed-backed generators and serves CRUD + filtering + sorting over HTTP.
 */
@OptIn(org.jetbrains.kotlin.compiler.plugin.ExperimentalCompilerApi::class)
class ReservedTableMembersControllerRunTest {

    private val mapper: ObjectMapper = ObjectMapper().registerKotlinModule()

    private fun reservedFieldsModel(): String {
        val reservedFieldsJson = KotlinNaming.RESERVED_TABLE_MEMBERS.sorted().joinToString(",\n") { name ->
            val req = if (name == "source") """, "@required": true""" else ""
            """{ "field.string": { "name": "$name", "@maxLength": 64, "@filterable": true$req } }"""
        }
        return """{
          "metadata.root": { "package": "acme::catalog", "children": [
            { "object.entity": { "name": "CatalogEntry", "children": [
                { "source.rdb": { "@table": "catalog_entries" } },
                { "field.long": { "name": "id" } },
                $reservedFieldsJson,
                { "identity.primary": { "name": "pk", "@fields": ["id"], "@generation": "increment" } },
                { "identity.secondary": { "name": "by_source", "@fields": ["source"] } },
                { "relationship.association": { "name": "tags", "@cardinality": "many", "@objectRef": "acme::catalog::CatalogTag", "@through": "acme::catalog::EntryTag" } }
            ] } },
            { "object.entity": { "name": "CatalogTag", "children": [
                { "source.rdb": { "@table": "catalog_tags" } },
                { "field.long": { "name": "id" } },
                { "field.string": { "name": "source", "@required": true, "@filterable": true } },
                { "identity.primary": { "name": "pk", "@fields": ["id"], "@generation": "increment" } }
            ] } },
            { "object.entity": { "name": "EntryTag", "children": [
                { "source.rdb": { "@table": "entry_tags" } },
                { "field.long": { "name": "id" } },
                { "field.long": { "name": "source", "@required": true } },
                { "field.long": { "name": "columns", "@required": true } },
                { "identity.primary": { "name": "pk", "@fields": ["id"], "@generation": "increment" } },
                { "identity.reference": { "name": "entry_ref", "@fields": ["source"], "@references": "acme::catalog::CatalogEntry" } },
                { "identity.reference": { "name": "tag_ref", "@fields": ["columns"], "@references": "acme::catalog::CatalogTag" } }
            ] } },
            { "object.entity": { "name": "Event", "@discriminator": "kind", "children": [
                { "source.rdb": { "@table": "events" } },
                { "field.long": { "name": "id" } },
                { "field.enum": { "name": "kind", "@values": ["Click", "View"], "@required": true } },
                { "field.string": { "name": "source", "@required": true, "@filterable": true } },
                { "identity.primary": { "name": "pk", "@fields": ["id"], "@generation": "increment" } }
            ] } },
            { "object.entity": { "name": "ClickEvent", "extends": "acme::catalog::Event", "@discriminatorValue": "Click", "children": [
                { "field.string": { "name": "fields", "@filterable": true } }
            ] } },
            { "object.entity": { "name": "ViewEvent", "extends": "acme::catalog::Event", "@discriminatorValue": "View", "children": [
                { "field.string": { "name": "index", "@filterable": true } }
            ] } }
          ] }
        }""".trimIndent()
    }

    @Test
    fun `entity with every reserved Table member compiles and its controller filters and updates by source`() {
        val outDir = Files.createTempDirectory("reserved-members-run-")
        try {
            val loader = loadString("reserved-members-run", reservedFieldsModel())
            val repoGen = KotlinRepositoryGenerator().apply {
                setArgs(mapOf(
                    "outputDir" to outDir.toString(),
                    "emitFindAll" to "true",
                    "emitIndexFinders" to "true",
                    "emitColumnWriter" to "true",
                ))
            }
            for (g in listOf(
                KotlinEntityGenerator(),
                KotlinExposedTableGenerator(),
                KotlinFilterAllowlistGenerator(),
                KotlinRelationsGenerator(),
                KotlinSpringControllerGenerator(),
            )) {
                g.setArgs(mapOf("outputDir" to outDir.toString()))
                g.execute(loader)
            }
            repoGen.execute(loader)

            val sources = Files.walk(outDir).filter { it.isRegularFile() }
                .map { SourceFile.kotlin(outDir.relativize(it).toString().replace('/', '_'), it.readText()) }
                .toList()
            val result = KotlinCompilation().apply {
                this.sources = sources
                inheritClassPath = true
                messageOutputStream = System.out
            }.compile()
            assertEquals(
                KotlinCompilation.ExitCode.OK,
                result.exitCode,
                "generated Kotlin with reserved Table member names failed to compile:\n${result.messages}",
            )

            val cl = result.classLoader
            val controllerClass = cl.loadClass("acme.catalog.CatalogEntryController")
            val entryTable = cl.loadClass("acme.catalog.CatalogEntryTable").getDeclaredField("INSTANCE").get(null) as Table
            val tagTable = cl.loadClass("acme.catalog.CatalogTagTable").getDeclaredField("INSTANCE").get(null) as Table
            val entryTagTable = cl.loadClass("acme.catalog.EntryTagTable").getDeclaredField("INSTANCE").get(null) as Table

            val db = Database.connect(
                "jdbc:h2:mem:reserved_table_members;DB_CLOSE_DELAY=-1;MODE=PostgreSQL",
                driver = "org.h2.Driver",
            )
            transaction(db) { SchemaUtils.create(entryTable, tagTable, entryTagTable) }

            val controller = controllerClass
                .getDeclaredConstructor(ObjectMapper::class.java, jakarta.validation.Validator::class.java)
                .newInstance(mapper, jakarta.validation.Validation.buildDefaultValidatorFactory().validator)
            val converter = MappingJackson2HttpMessageConverter().apply { objectMapper = mapper }
            val mvc = MockMvcBuilders.standaloneSetup(controller).setMessageConverters(converter).build()

            fun send(method: String, path: String, body: Any? = null): Pair<Int, String> {
                val builder = request(HttpMethod.valueOf(method), URI.create(path))
                if (body != null) {
                    builder.contentType(MediaType.APPLICATION_JSON).content(mapper.writeValueAsString(body))
                }
                val res = mvc.perform(builder).andReturn().response
                return res.status to res.getContentAsString(StandardCharsets.UTF_8)
            }

            // Create rows populating `source` and other reserved Table member fields.
            val (s1, b1) = send("POST", "/api/catalog_entries", mapOf("source" to "api", "fields" to "f1", "index" to "i1"))
            assertEquals(201, s1, b1)
            val id1 = (mapper.readValue(b1, Map::class.java)["id"] as Number).toLong()

            val (s2, b2) = send("POST", "/api/catalog_entries", mapOf("source" to "import", "fields" to "f2", "index" to "i2"))
            assertEquals(201, s2, b2)

            val (s3, b3) = send("POST", "/api/catalog_entries", mapOf("source" to "manual", "fields" to "f3", "index" to "i3"))
            assertEquals(201, s3, b3)

            // Filter by `source` (eq, ne, in, like) and by another reserved member (`fields`).
            fun sourcesOf(path: String): List<String> {
                val (status, body) = send("GET", path)
                assertEquals(200, status, "GET $path -> $body")
                @Suppress("UNCHECKED_CAST")
                val rows = mapper.readValue(body, List::class.java) as List<Map<String, Any?>>
                return rows.map { it["source"] as String }
            }

            assertEquals(listOf("api"), sourcesOf("/api/catalog_entries?filter[source][eq]=api"))
            assertEquals(listOf("import", "manual"), sourcesOf("/api/catalog_entries?filter[source][ne]=api").sorted())
            assertEquals(listOf("api", "import"), sourcesOf("/api/catalog_entries?filter[source][in]=api,import").sorted())
            assertEquals(listOf("import"), sourcesOf("/api/catalog_entries?filter[source][like]=imp%25"))
            assertEquals(listOf("import"), sourcesOf("/api/catalog_entries?filter[fields][eq]=f2"))
            assertEquals(listOf("manual", "import", "api"), sourcesOf("/api/catalog_entries?sort=source:desc"))

            // PATCH updates `source` and reads it back.
            val (patchStatus, patchBody) = send("PATCH", "/api/catalog_entries/$id1", mapOf("source" to "webhook"))
            assertEquals(200, patchStatus, patchBody)
            assertEquals("webhook", mapper.readValue(patchBody, Map::class.java)["source"])
            assertEquals(listOf("webhook"), sourcesOf("/api/catalog_entries?filter[source][eq]=webhook"))

            // GET by id and DELETE.
            val (getStatus, getBody) = send("GET", "/api/catalog_entries/$id1")
            assertEquals(200, getStatus, getBody)
            assertEquals("webhook", mapper.readValue(getBody, Map::class.java)["source"])

            val (delStatus, delBody) = send("DELETE", "/api/catalog_entries/$id1")
            assertEquals(204, delStatus, delBody)
        } finally {
            outDir.toFile().deleteRecursively()
        }
    }
}

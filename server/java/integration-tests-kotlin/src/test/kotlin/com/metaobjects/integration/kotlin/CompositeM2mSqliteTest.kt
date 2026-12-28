package com.metaobjects.integration.kotlin

import com.fasterxml.jackson.databind.ObjectMapper
import com.metaobjects.generator.kotlin.Fr019SharedEnum
import com.metaobjects.generator.kotlin.KotlinEntityGenerator
import com.metaobjects.generator.kotlin.KotlinExposedTableGenerator
import com.metaobjects.generator.kotlin.KotlinFilterAllowlistGenerator
import com.metaobjects.generator.kotlin.KotlinM2mSupport
import com.metaobjects.generator.kotlin.KotlinRelationsGenerator
import com.metaobjects.generator.kotlin.KotlinSpringControllerGenerator
import com.metaobjects.loader.MetaDataLoader
import com.tschuchort.compiletesting.KotlinCompilation
import com.tschuchort.compiletesting.SourceFile
import org.jetbrains.exposed.sql.Database
import org.jetbrains.exposed.sql.Query
import org.jetbrains.exposed.sql.ResultRow
import org.jetbrains.exposed.sql.Table
import org.jetbrains.exposed.sql.transactions.transaction
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.nio.file.Files
import java.nio.file.Path
import java.sql.DriverManager
import kotlin.io.path.isRegularFile
import kotlin.io.path.readText

/**
 * Shared composite-key M:N fixture (`fixtures/persistence-conformance/composite-m2m/`)
 * driven through BOTH generated Kotlin Exposed relations (`KotlinRelationsGenerator`)
 * and the Kotlin test `M2MResolver` against a real SQLite database.
 */
@OptIn(org.jetbrains.kotlin.compiler.plugin.ExperimentalCompilerApi::class)
class CompositeM2mSqliteTest {

    private fun locateFixture(): Path {
        var cur: Path? = Path.of("").toAbsolutePath()
        while (cur != null) {
            val cand = cur.resolve("fixtures/persistence-conformance/composite-m2m")
            if (Files.isDirectory(cand)) return cand
            cur = cur.parent
        }
        error("Cannot locate fixtures/persistence-conformance/composite-m2m")
    }

    @Test
    fun `generated Exposed relations and resolver match only full composite keys on SQLite`() {
        val fixtureDir = locateFixture()
        val loader = MetaDataLoader.fromUris("composite-m2m-kt", listOf(fixtureDir.resolve("meta.json").toUri()))

        val dbFile = Files.createTempFile("mo-composite-m2m-kt-", ".db")
        val outDir = Files.createTempDirectory("mo-composite-m2m-gen-")
        try {
            val jdbcUrl = "jdbc:sqlite:${dbFile.toAbsolutePath()}"
            DriverManager.getConnection(jdbcUrl).use { conn ->
                conn.createStatement().use { st ->
                    for (sql in Files.readString(fixtureDir.resolve("schema.sql")).split(";")) {
                        if (sql.trim().isNotEmpty()) st.execute(sql.trim())
                    }
                    for (sql in Files.readString(fixtureDir.resolve("seed.sql")).split(";")) {
                        if (sql.trim().isNotEmpty()) st.execute(sql.trim())
                    }
                }
            }

            // 1. Run every case in expected.json through the composite-aware M2MResolver on SQLite.
            val expected = ObjectMapper().readTree(fixtureDir.resolve("expected.json").toFile())
            DriverManager.getConnection(jdbcUrl).use { conn ->
                for (c in expected["cases"]) {
                    val caseName = c["name"].asText()
                    val sourceMeta = loader.metaObjects.first { it.shortName == c["entity"].asText() }
                    val rel = sourceMeta.relationships.first { it.shortName == c["relation"].asText() }
                    val by = LinkedHashMap<String, Any?>()
                    c["by"].fields().forEachRemaining { (k, v) -> by[k] = v.asLong() }
                    val rows = M2MResolver.resolveComposite(conn, sourceMeta, by, rel, loader.root)
                    val got = rows.map { it["name"].toString() }.sorted()
                    val want = c["expectNames"].map { it.asText() }.sorted()
                    assertEquals(want, got, "resolver case $caseName")
                }
            }

            // 2. Generate, compile, and execute KotlinEntityGenerator + KotlinExposedTableGenerator
            //    + KotlinRelationsGenerator against the SAME SQLite DB!
            val args = mapOf("outputDir" to outDir.toAbsolutePath().toString())
            for (gen in listOf(KotlinEntityGenerator(), KotlinExposedTableGenerator(), KotlinRelationsGenerator())) {
                gen.setArgs(args)
                gen.execute(loader)
            }
            val sources = Files.walk(outDir).use { stream ->
                stream.filter { it.isRegularFile() && it.toString().endsWith(".kt") }
                    .map { SourceFile.kotlin(it.fileName.toString(), it.readText()) }
                    .toList()
            }
            val compilation = KotlinCompilation().apply {
                this.sources = sources
                inheritClassPath = true
                messageOutputStream = System.err
            }.compile()
            assertEquals(KotlinCompilation.ExitCode.OK, compilation.exitCode, "generated Kotlin must compile: ${compilation.messages}")

            val cl = compilation.classLoader
            val db = Database.connect(jdbcUrl, driver = "org.sqlite.JDBC")
            fun runGeneratedQuery(tableClass: String, relationsClass: String, fnName: String, targetTableClass: String, id: Long): List<String> {
                val tblObj = cl.loadClass(tableClass).getField("INSTANCE").get(null)
                val targetTbl = cl.loadClass(targetTableClass).getField("INSTANCE").get(null) as Table
                val nameCol = targetTbl.columns.first { it.name == "name" }
                val relCls = cl.loadClass(relationsClass)
                val method = relCls.getMethod(fnName, tblObj.javaClass, Long::class.javaPrimitiveType)
                return transaction(db) {
                    val q = method.invoke(null, tblObj, id) as Query
                    q.map { row: ResultRow -> row[nameCol].toString() }.sorted()
                }
            }

            // Drive single-PK single-id cases from expected.json through the GENERATED Exposed relations helpers!
            for (c in expected["cases"]) {
                val singleIdNode = c["singleId"] ?: continue
                val entity = c["entity"].asText()
                val sourceObj = loader.metaObjects.first { it.shortName == entity }
                val pkSize = sourceObj.getIdentities(true).firstOrNull { it.isPrimary }?.fields?.size ?: 0
                if (pkSize != 1) continue
                val relation = c["relation"].asText()
                val targetEntity = sourceObj.relationships.first { it.shortName == relation }.objectRef!!
                    .substringAfterLast("::")
                val got = runGeneratedQuery(
                    "acme.composite.${entity}Table",
                    "acme.composite.${entity}RelationsKt",
                    "${relation}Query",
                    "acme.composite.${targetEntity}Table",
                    singleIdNode.asLong(),
                )
                val want = c["expectNames"].map { it.asText() }.sorted()
                assertEquals(want, got, "generated Exposed relations case ${c["name"].asText()}")
            }

            // Ida is (id=1, tenantId=1); alliance (1, 2, 3, 1) shares id=1 under tenant 2 and must not match.
            val idaGot = runGeneratedQuery(
                "acme.composite.MemberTable",
                "acme.composite.MemberRelationsKt",
                "alliesQuery",
                "acme.composite.MemberTable",
                1L,
            )
            assertEquals(listOf("Jo"), idaGot, "Ida (1, 1) must not match tenant 2's alliance row (1, 2)")

            // Composite-PK sources (Person, Student) must not emit single-id relation helpers or M:N navs.
            assertTrue(Files.notExists(outDir.resolve("acme/composite/PersonRelations.kt")), "Person has composite PK and must get no single-id relations helper")
            assertTrue(Files.notExists(outDir.resolve("acme/composite/StudentRelations.kt")), "Student has composite PK and must get no single-id relations helper")
            val person = loader.metaObjects.first { it.shortName == "Person" }
            assertTrue(KotlinM2mSupport.resolve(person, loader, Fr019SharedEnum.ProvidedEnumConfig.DECLARATION_PACKAGE).isEmpty())

            // 3. Generate Spring controllers for the same fixture and verify composite-PK controllers
            //    omit /{id} item routes (and /{id}/<relation>) while keeping collection GET + POST,
            //    and single-PK controllers keep their item routes.
            for (gen in listOf(KotlinFilterAllowlistGenerator(), KotlinSpringControllerGenerator())) {
                gen.setArgs(args)
                gen.execute(loader)
            }
            val studentCtrl = Files.readString(outDir.resolve("acme/composite/StudentController.kt"))
            assertTrue(studentCtrl.contains("@GetMapping"), "StudentController keeps collection GET")
            assertTrue(studentCtrl.contains("@PostMapping"), "StudentController keeps POST create")
            assertTrue(!studentCtrl.contains("/{id}"), "StudentController must omit all /{id} item routes")
            assertTrue(!studentCtrl.contains("@DeleteMapping"), "StudentController must omit DELETE /{id}")
            val memberCtrl = Files.readString(outDir.resolve("acme/composite/MemberController.kt"))
            assertTrue(memberCtrl.contains("@GetMapping(\"/{id}\")"), "single-PK MemberController keeps GET /{id}")
            assertTrue(memberCtrl.contains("@DeleteMapping(\"/{id}\")"), "single-PK MemberController keeps DELETE /{id}")
            assertTrue(memberCtrl.contains("@GetMapping(\"/{id}/allies\")"), "single-PK MemberController keeps GET /{id}/allies")
        } finally {
            Files.deleteIfExists(dbFile)
            outDir.toFile().deleteRecursively()
        }
    }

    @Test
    fun `mismatched composite arity gets no relation in KotlinM2mSupport`() {
        val model = """
            {"metadata.root":{"package":"acme","children":[
              {"object.entity":{"name":"Owner","children":[
                {"source.rdb":{"@table":"owners"}},
                {"field.long":{"name":"id"}},
                {"identity.primary":{"name":"pk","@fields":["id"]}},
                {"relationship.association":{"name":"items","@cardinality":"many","@objectRef":"Item","@through":"OwnerItem"}}
              ]}},
              {"object.entity":{"name":"Item","children":[
                {"source.rdb":{"@table":"items"}},
                {"field.long":{"name":"id"}},
                {"identity.primary":{"name":"pk","@fields":["id"]}}
              ]}},
              {"object.entity":{"name":"OwnerItem","children":[
                {"source.rdb":{"@table":"owner_items"}},
                {"field.long":{"name":"ownerId"}},
                {"field.long":{"name":"tenantId"}},
                {"field.long":{"name":"itemId"}},
                {"identity.primary":{"name":"pk","@fields":["ownerId","tenantId","itemId"]}},
                {"identity.reference":{"name":"owner","@fields":["ownerId"],"@references":"Owner"}},
                {"identity.reference":{"name":"item","@fields":["tenantId","itemId"],"@references":"Item"}}
              ]}}
            ]}}
        """.trimIndent()
        val tmp = Files.createTempFile("mismatched-composite-kt-", ".json")
        try {
            Files.writeString(tmp, model)
            val l = MetaDataLoader.fromUris("mismatched-kt", listOf(tmp.toUri()))
            val owner = l.metaObjects.first { it.shortName == "Owner" }
            assertTrue(KotlinM2mSupport.resolve(owner, l, Fr019SharedEnum.ProvidedEnumConfig.DECLARATION_PACKAGE).isEmpty())
        } finally {
            Files.deleteIfExists(tmp)
        }
    }
}

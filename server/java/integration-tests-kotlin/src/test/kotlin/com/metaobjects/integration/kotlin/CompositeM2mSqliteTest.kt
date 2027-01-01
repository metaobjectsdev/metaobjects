package com.metaobjects.integration.kotlin

import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.module.kotlin.registerKotlinModule
import com.metaobjects.generator.kotlin.Fr019SharedEnum
import com.metaobjects.generator.kotlin.KotlinEntityGenerator
import com.metaobjects.generator.kotlin.KotlinExposedTableGenerator
import com.metaobjects.generator.kotlin.KotlinFilterAllowlistGenerator
import com.metaobjects.generator.kotlin.KotlinM2mSupport
import com.metaobjects.generator.kotlin.KotlinRelationsGenerator
import com.metaobjects.generator.kotlin.KotlinSpringControllerGenerator
import com.metaobjects.generator.kotlin.apidocs.ApiSymbolKind
import com.metaobjects.generator.kotlin.apidocs.KotlinApiModelBuilder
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
import org.springframework.http.HttpMethod
import org.springframework.http.MediaType
import org.springframework.http.converter.json.MappingJackson2HttpMessageConverter
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.request
import org.springframework.test.web.servlet.setup.MockMvcBuilders
import java.net.URI
import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.nio.file.Path
import java.sql.DriverManager
import kotlin.io.path.isRegularFile
import kotlin.io.path.readText
import com.metaobjects.testsupport.Proof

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

            // Composite-PK sources (Person, Student, 3-part Allocation) must not emit single-id relation helpers or M:N navs.
            assertTrue(Files.notExists(outDir.resolve("acme/composite/PersonRelations.kt")), "Person has composite PK and must get no single-id relations helper")
            assertTrue(Files.notExists(outDir.resolve("acme/composite/StudentRelations.kt")), "Student has composite PK and must get no single-id relations helper")
            assertTrue(Files.notExists(outDir.resolve("acme/composite/AllocationRelations.kt")), "Allocation has 3-part PK and must get no single-id relations helper")
            val person = loader.metaObjects.first { it.shortName == "Person" }
            assertTrue(KotlinM2mSupport.resolve(person, loader, Fr019SharedEnum.ProvidedEnumConfig.DECLARATION_PACKAGE).isEmpty())
            val allocation = loader.metaObjects.first { it.shortName == "Allocation" }
            assertTrue(KotlinM2mSupport.resolve(allocation, loader, Fr019SharedEnum.ProvidedEnumConfig.DECLARATION_PACKAGE).isEmpty())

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
            val allocCtrlSrc = Files.readString(outDir.resolve("acme/composite/AllocationController.kt"))
            assertTrue(allocCtrlSrc.contains("@GetMapping"), "AllocationController keeps collection GET")
            assertTrue(allocCtrlSrc.contains("@PostMapping"), "AllocationController keeps POST create")
            assertTrue(!allocCtrlSrc.contains("/{id}"), "AllocationController must omit all /{id} item routes")
            val memberCtrl = Files.readString(outDir.resolve("acme/composite/MemberController.kt"))
            assertTrue(memberCtrl.contains("@GetMapping(\"/{id}\")"), "single-PK MemberController keeps GET /{id}")
            assertTrue(memberCtrl.contains("@DeleteMapping(\"/{id}\")"), "single-PK MemberController keeps DELETE /{id}")
            assertTrue(memberCtrl.contains("@GetMapping(\"/{id}/allies\")"), "single-PK MemberController keeps GET /{id}/allies")

            // 3b. Compile and mount generated AllocationController on MockMvc against real SQLite:
            //     GET list + POST create work; one-id routes answer 404.
            val allSources = Files.walk(outDir).use { stream ->
                stream.filter { it.isRegularFile() && it.toString().endsWith(".kt") }
                    .map { SourceFile.kotlin(outDir.relativize(it).toString().replace('/', '_'), it.readText()) }
                    .toList()
            }
            val fullComp = KotlinCompilation().apply {
                this.sources = allSources
                inheritClassPath = true
                messageOutputStream = System.err
            }.compile()
            assertEquals(KotlinCompilation.ExitCode.OK, fullComp.exitCode, "all composite-m2m Kotlin must compile: ${fullComp.messages}")
            val mapper = ObjectMapper().registerKotlinModule()
            val validator = jakarta.validation.Validation.buildDefaultValidatorFactory().validator
            val allocCtrl = fullComp.classLoader.loadClass("acme.composite.AllocationController")
                .getDeclaredConstructor(ObjectMapper::class.java, jakarta.validation.Validator::class.java)
                .newInstance(mapper, validator)
            val mvc = MockMvcBuilders.standaloneSetup(allocCtrl)
                .setMessageConverters(MappingJackson2HttpMessageConverter().apply { objectMapper = mapper })
                .build()
            val listRes = mvc.perform(request(HttpMethod.GET, URI.create("/api/allocations"))).andReturn().response
            assertEquals(200, listRes.status, listRes.contentAsString)
            assertEquals(listOf("East", "North", "South"), mapper.readTree(listRes.contentAsString).map { it["name"].asText() }.sorted())
            val postRes = mvc.perform(
                request(HttpMethod.POST, URI.create("/api/allocations"))
                    .contentType(MediaType.APPLICATION_JSON)
                    .content("""{"tenantId":1,"regionId":10,"id":300,"name":"West"}""")
            ).andReturn().response
            assertEquals(201, postRes.status, postRes.contentAsString)
            for ((m, p) in listOf(
                HttpMethod.GET to "/api/allocations/1",
                HttpMethod.PATCH to "/api/allocations/1",
                HttpMethod.PUT to "/api/allocations/1",
                HttpMethod.DELETE to "/api/allocations/1",
                HttpMethod.GET to "/api/allocations/1/courses",
            )) {
                val r = mvc.perform(request(m, URI.create(p))).andReturn().response
                assertEquals(404, r.status, "$m $p expected 404")
            }

            // 4. API docs model agrees with controllers: composite-PK Student and 3-part Allocation omit /{id} routes,
            //    while single-PK Member keeps GET/PATCH/PUT/DELETE /{id} and /{id}/allies.
            val apiModel = KotlinApiModelBuilder(Fr019SharedEnum.ProvidedEnumConfig.DECLARATION_PACKAGE).build(loader, "composite-m2m")
            for (compName in listOf("Student", "Allocation")) {
                val compRest = apiModel.units.first { it.node == compName }.symbols
                    .filter { it.kind == ApiSymbolKind.REST }.map { it.name }
                assertTrue(compRest.any { it.startsWith("GET ") && !it.contains("{id}") }, "$compName API docs keep collection GET: $compRest")
                assertTrue(compRest.any { it.startsWith("POST ") }, "$compName API docs keep POST: $compRest")
                assertTrue(compRest.none { it.contains("{id}") }, "$compName API docs must omit all /{id} routes: $compRest")
            }
            val memberRest = apiModel.units.first { it.node == "Member" }.symbols
                .filter { it.kind == ApiSymbolKind.REST }.map { it.name }
            assertTrue(memberRest.any { it.endsWith("/{id}") && it.startsWith("GET ") }, "Member API docs keep GET /{id}: $memberRest")
            assertTrue(memberRest.any { it.endsWith("/{id}/allies") }, "Member API docs keep GET /{id}/allies: $memberRest")
        } finally {
            Files.deleteIfExists(dbFile)
            outDir.toFile().deleteRecursively()
        }
        Proof.proveCase("persistence-conformance/composite-m2m")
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

    @Test
    fun `composite-PK entity and TPH base with generation increment write both key columns on SQLite`() {
        val model = """
            {"metadata.root":{"package":"acme::genkey","children":[
              {"object.entity":{"name":"Ticket","children":[
                {"source.rdb":{"@table":"tickets"}},
                {"field.long":{"name":"id","@required":true}},
                {"field.long":{"name":"tenantId","@required":true}},
                {"field.string":{"name":"title","@required":true}},
                {"identity.primary":{"name":"pk","@fields":["id","tenantId"],"@generation":"increment"}}
              ]}},
              {"object.entity":{"name":"Doc","@discriminator":"kind","children":[
                {"source.rdb":{"@table":"docs"}},
                {"field.long":{"name":"id","@required":true}},
                {"field.long":{"name":"tenantId","@required":true}},
                {"field.enum":{"name":"kind","@values":["Memo","Spec"],"@required":true}},
                {"field.string":{"name":"title","@required":true}},
                {"identity.primary":{"name":"pk","@fields":["id","tenantId"],"@generation":"increment"}}
              ]}},
              {"object.entity":{"name":"Memo","extends":"Doc","@discriminatorValue":"Memo","children":[
                {"field.string":{"name":"note"}}
              ]}},
              {"object.entity":{"name":"Spec","extends":"Doc","@discriminatorValue":"Spec","children":[
                {"field.int":{"name":"rev"}}
              ]}}
            ]}}
        """.trimIndent()
        val tmp = Files.createTempFile("composite-genkey-kt-", ".json")
        val dbFile = Files.createTempFile("composite-genkey-kt-", ".db")
        val outDir = Files.createTempDirectory("composite-genkey-kt-out-")
        try {
            Files.writeString(tmp, model)
            val loader = MetaDataLoader.fromUris("composite-genkey-kt", listOf(tmp.toUri()))
            val args = mapOf("outputDir" to outDir.toAbsolutePath().toString())
            for (gen in listOf(
                KotlinEntityGenerator(),
                KotlinExposedTableGenerator(),
                KotlinFilterAllowlistGenerator(),
                KotlinSpringControllerGenerator(),
            )) {
                gen.setArgs(args)
                gen.execute(loader)
            }

            // 1. Compile all generated Kotlin (entities, Exposed tables, filter allowlists, Spring controllers).
            val sources = Files.walk(outDir).use { stream ->
                stream.filter { it.isRegularFile() && it.toString().endsWith(".kt") }
                    .map { SourceFile.kotlin(outDir.relativize(it).toString().replace('/', '_'), it.readText()) }
                    .toList()
            }
            val compilation = KotlinCompilation().apply {
                this.sources = sources
                inheritClassPath = true
                messageOutputStream = System.err
            }.compile()
            assertEquals(KotlinCompilation.ExitCode.OK, compilation.exitCode, "generated Kotlin must compile:\n${compilation.messages}")

            // 2. Run both plain (TicketController) and TPH (DocController) POST creates on real SQLite
            //    with two tenants sharing id=7 — proves both composite key columns are bound from body
            //    and read back by full key even when @generation: increment is declared.
            val jdbcUrl = "jdbc:sqlite:${dbFile.toAbsolutePath()}"
            DriverManager.getConnection(jdbcUrl).use { conn ->
                conn.createStatement().use { st ->
                    st.execute("CREATE TABLE tickets (id INTEGER NOT NULL, tenant_id INTEGER NOT NULL, title TEXT NOT NULL, PRIMARY KEY (id, tenant_id))")
                    st.execute("CREATE TABLE docs (id INTEGER NOT NULL, tenant_id INTEGER NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL, note TEXT, rev INTEGER, PRIMARY KEY (id, tenant_id))")
                }
            }
            Database.connect(jdbcUrl, driver = "org.sqlite.JDBC")

            val mapper = ObjectMapper().registerKotlinModule()
            val validator = jakarta.validation.Validation.buildDefaultValidatorFactory().validator
            val cl = compilation.classLoader
            val ticketCtrl = cl.loadClass("acme.genkey.TicketController")
                .getDeclaredConstructor(ObjectMapper::class.java, jakarta.validation.Validator::class.java)
                .newInstance(mapper, validator)
            val docCtrl = cl.loadClass("acme.genkey.DocController")
                .getDeclaredConstructor(ObjectMapper::class.java, jakarta.validation.Validator::class.java)
                .newInstance(mapper, validator)
            val converter = MappingJackson2HttpMessageConverter().apply { objectMapper = mapper }
            val mvc = MockMvcBuilders.standaloneSetup(ticketCtrl, docCtrl).setMessageConverters(converter).build()

            fun exchange(method: String, path: String, body: Any? = null): Pair<Int, String> {
                val b = request(HttpMethod.valueOf(method), URI.create(path))
                if (body != null) b.contentType(MediaType.APPLICATION_JSON).content(mapper.writeValueAsString(body))
                val res = mvc.perform(b).andReturn().response
                return res.status to res.getContentAsString(StandardCharsets.UTF_8)
            }

            // Plain composite-PK entity create with two tenants sharing id=7:
            val (s1, b1) = exchange("POST", "/api/tickets", mapOf("id" to 7, "tenantId" to 1, "title" to "T1-7"))
            assertEquals(201, s1, "plain POST tenant 1 failed: $b1")
            val j1 = mapper.readTree(b1)
            assertEquals(7L, j1["id"].asLong())
            assertEquals(1L, j1["tenantId"].asLong())
            assertEquals("T1-7", j1["title"].asText())

            val (s2, b2) = exchange("POST", "/api/tickets", mapOf("id" to 7, "tenantId" to 2, "title" to "T2-7"))
            assertEquals(201, s2, "plain POST tenant 2 failed: $b2")
            val j2 = mapper.readTree(b2)
            assertEquals(7L, j2["id"].asLong())
            assertEquals(2L, j2["tenantId"].asLong())
            assertEquals("T2-7", j2["title"].asText())

            // TPH composite-PK subtype create with two tenants sharing id=7:
            val (s3, b3) = exchange("POST", "/api/docs/memo", mapOf("id" to 7, "tenantId" to 1, "title" to "M1-7", "note" to "alpha"))
            assertEquals(201, s3, "TPH POST tenant 1 failed: $b3")
            val j3 = mapper.readTree(b3)
            assertEquals(7L, j3["id"].asLong())
            assertEquals(1L, j3["tenantId"].asLong())
            assertEquals("M1-7", j3["title"].asText())

            val (s4, b4) = exchange("POST", "/api/docs/memo", mapOf("id" to 7, "tenantId" to 2, "title" to "M2-7", "note" to "beta"))
            assertEquals(201, s4, "TPH POST tenant 2 failed: $b4")
            val j4 = mapper.readTree(b4)
            assertEquals(7L, j4["id"].asLong())
            assertEquals(2L, j4["tenantId"].asLong())
            assertEquals("M2-7", j4["title"].asText())

            // Both rows exist distinctly on SQLite, and single-id GET /{id} is not mounted:
            val (ls1, lb1) = exchange("GET", "/api/tickets")
            assertEquals(200, ls1, "GET /api/tickets failed: $lb1")
            val ticketRows = mapper.readTree(lb1).let { if (it.isArray) it else it["items"] }
            assertEquals(listOf(1L, 2L), ticketRows.map { it["tenantId"].asLong() }.sorted())
            val (ls2, lb2) = exchange("GET", "/api/docs")
            assertEquals(200, ls2, "GET /api/docs failed: $lb2")
            val docRows = mapper.readTree(lb2).let { if (it.isArray) it else it["items"] }
            assertEquals(listOf(1L, 2L), docRows.map { it["tenantId"].asLong() }.sorted())
            val (noItemStatus, _) = exchange("GET", "/api/tickets/7")
            assertEquals(404, noItemStatus, "composite-PK Ticket must not mount GET /{id}")

            // Both API docs units omit /{id} routes:
            val apiModel = KotlinApiModelBuilder(Fr019SharedEnum.ProvidedEnumConfig.DECLARATION_PACKAGE).build(loader, "genkey")
            for (unitName in listOf("Ticket", "Doc")) {
                val rest = apiModel.units.first { it.node == unitName }.symbols
                    .filter { it.kind == ApiSymbolKind.REST }.map { it.name }
                assertTrue(rest.none { it.contains("{id}") }, "$unitName API docs must omit /{id}: $rest")
            }
        } finally {
            Files.deleteIfExists(tmp)
            Files.deleteIfExists(dbFile)
            outDir.toFile().deleteRecursively()
        }
    }
}

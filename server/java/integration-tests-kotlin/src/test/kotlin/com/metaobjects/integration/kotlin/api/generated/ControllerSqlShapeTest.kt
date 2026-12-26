package com.metaobjects.integration.kotlin.api.generated

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.databind.SerializationFeature
import com.fasterxml.jackson.datatype.jsr310.JavaTimeModule
import com.fasterxml.jackson.module.kotlin.registerKotlinModule
import com.metaobjects.generator.kotlin.KotlinEntityGenerator
import com.metaobjects.generator.kotlin.KotlinExposedTableGenerator
import com.metaobjects.generator.kotlin.KotlinFilterAllowlistGenerator
import com.metaobjects.generator.kotlin.KotlinRelationsGenerator
import com.metaobjects.generator.kotlin.KotlinSpringControllerGenerator
import com.metaobjects.integration.kotlin.PostgresContainer
import com.metaobjects.metadata.ktx.loadString
import com.tschuchort.compiletesting.KotlinCompilation
import com.tschuchort.compiletesting.SourceFile
import org.jetbrains.exposed.sql.Database
import org.jetbrains.exposed.sql.DatabaseConfig
import org.jetbrains.exposed.sql.SqlLogger
import org.jetbrains.exposed.sql.Transaction
import org.jetbrains.exposed.sql.statements.StatementContext
import org.jetbrains.exposed.sql.statements.expandArgs
import org.jetbrains.exposed.sql.transactions.ThreadLocalTransactionManager
import org.jetbrains.exposed.sql.transactions.TransactionManager
import org.jetbrains.exposed.sql.transactions.transaction
import org.junit.jupiter.api.io.TempDir
import org.springframework.http.HttpMethod
import org.springframework.http.MediaType
import org.springframework.http.converter.json.MappingJackson2HttpMessageConverter
import org.springframework.test.web.servlet.MockMvc
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.request
import org.springframework.test.web.servlet.setup.MockMvcBuilders
import java.net.URI
import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.nio.file.Path
import java.sql.DriverManager
import kotlin.io.path.isRegularFile
import kotlin.io.path.readText
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/**
 * What the generated controller asks of real databases, statement by statement.
 *
 *  - On PostgreSQL and SQLite a create is ONE statement: the INSERT returns the stored row, so
 *    nothing reads it back. On a database whose Exposed dialect cannot return the row (H2 here),
 *    a create falls back to the INSERT plus by-PK SELECT (TWO statements). In every case the
 *    response body is the row as the database stored it, matching a later GET.
 *  - A many-to-many read selects the target's columns only, never the junction's.
 *  - A request that validation refuses opens no transaction.
 */
@OptIn(org.jetbrains.kotlin.compiler.plugin.ExperimentalCompilerApi::class)
class ControllerSqlShapeTest {

    private val mapper: ObjectMapper = ObjectMapper().registerKotlinModule()
        .registerModule(JavaTimeModule()).disable(SerializationFeature.WRITE_DATES_AS_TIMESTAMPS)

    private val fixture = """{
      "metadata.root": { "package": "acme::sqlshape", "children": [
        { "object.entity": { "name": "Product", "children": [
            { "source.rdb":      { "@table": "products" } },
            { "field.long":      { "name": "id" } },
            { "field.string":    { "name": "sku", "@required": true, "@maxLength": 20, "@filterable": true } },
            { "field.decimal":   { "name": "price", "@precision": 10, "@scale": 2 } },
            { "field.timestamp": { "name": "createdAt", "@column": "created_at", "@autoSet": "onCreate" } },
            { "relationship.association": { "name": "tags", "@cardinality": "many", "@objectRef": "Tag", "@through": "ProductTag" } },
            { "identity.primary": { "@fields": "id", "@generation": "increment" } },
            { "identity.secondary": { "name": "bySku", "@fields": "sku" } }
        ] } },
        { "object.entity": { "name": "Tag", "children": [
            { "source.rdb":   { "@table": "tags" } },
            { "field.long":   { "name": "id" } },
            { "field.string": { "name": "label", "@required": true, "@maxLength": 80 } },
            { "identity.primary": { "@fields": "id", "@generation": "increment" } }
        ] } },
        { "object.entity": { "name": "ProductTag", "children": [
            { "source.rdb": { "@table": "product_tags" } },
            { "field.long": { "name": "productId", "@column": "product_id", "@required": true } },
            { "field.long": { "name": "tagId", "@column": "tag_id", "@required": true } },
            { "identity.primary":   { "@fields": ["productId", "tagId"] } },
            { "identity.reference": { "name": "fkProduct", "@fields": "productId", "@references": "Product" } },
            { "identity.reference": { "name": "fkTag", "@fields": "tagId", "@references": "Tag" } }
        ] } }
      ] }
    }""".trimIndent()

    private class Recorder : SqlLogger {
        val statements = mutableListOf<String>()
        var transactions = 0

        override fun log(context: StatementContext, transaction: Transaction) {
            statements += context.expandArgs(transaction)
        }

        fun reset() {
            statements.clear()
            transactions = 0
        }
    }

    private class CountingManager(
        private val recorder: Recorder,
        private val inner: TransactionManager,
    ) : TransactionManager by inner {
        override fun newTransaction(isolation: Int, readOnly: Boolean, outerTransaction: Transaction?): Transaction {
            recorder.transactions++
            return inner.newTransaction(isolation, readOnly, outerTransaction)
        }
    }

    private fun compiledController(): Any {
        val outDir = Files.createTempDirectory("sql-shape-")
        try {
            val loader = loadString("sql-shape", fixture)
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
            val sources = Files.walk(outDir).filter { it.isRegularFile() }
                .map { SourceFile.kotlin(outDir.relativize(it).toString().replace('/', '_'), it.readText()) }
                .toList()
            val result = KotlinCompilation().apply {
                this.sources = sources
                inheritClassPath = true
                messageOutputStream = System.out
            }.compile()
            assertEquals(KotlinCompilation.ExitCode.OK, result.exitCode, result.messages)
            return result.classLoader.loadClass("acme.sqlshape.ProductController")
                .getDeclaredConstructor(ObjectMapper::class.java, jakarta.validation.Validator::class.java)
                .newInstance(mapper, jakarta.validation.Validation.buildDefaultValidatorFactory().validator)
        } finally {
            outDir.toFile().deleteRecursively()
        }
    }

    private fun MockMvc.send(method: String, path: String, body: Any? = null): Pair<Int, JsonNode> {
        val builder = request(HttpMethod.valueOf(method), URI.create(path))
        if (body != null) builder.contentType(MediaType.APPLICATION_JSON).content(mapper.writeValueAsString(body))
        val res = perform(builder).andReturn().response
        return res.status to mapper.readTree(res.getContentAsString(StandardCharsets.UTF_8))
    }

    private fun assertCrudAndValidationShape(
        controller: Any,
        db: Database,
        recorder: Recorder,
        expectedPostStatements: Int,
        ddl: List<String>,
    ) {
        transaction(db) {
            for (stmt in ddl) exec(stmt)
        }
        val mvc = MockMvcBuilders.standaloneSetup(controller)
            .setMessageConverters(MappingJackson2HttpMessageConverter().apply { objectMapper = mapper }).build()

        fun record(method: String, path: String, body: Any? = null): Triple<Int, JsonNode, List<String>> {
            recorder.reset()
            val (status, json) = mvc.send(method, path, body)
            println("SQL-SHAPE $method $path -> $status: ${recorder.statements.size} statement(s) ${recorder.statements}")
            return Triple(status, json, recorder.statements.toList())
        }

        // One create/read/update/delete cycle.
        val (postStatus, created, postSql) = record("POST", "/api/products", mapOf("sku" to "A-1", "price" to 1.5))
        assertEquals(201, postStatus, "$created")
        val id = created["id"].asLong()
        val (getStatus, stored, getSql) = record("GET", "/api/products/$id")
        assertEquals(200, getStatus)
        assertEquals(stored, created, "a create answers the row as the database stored it")

        transaction(db) { exec("INSERT INTO product_tags VALUES ($id, 1)") }
        val (tagStatus, tags, tagSql) = record("GET", "/api/products/$id/tags")
        assertEquals(200, tagStatus)
        assertEquals("red", tags.single()["label"].asText())

        val (patchStatus, patched, patchSql) = record("PATCH", "/api/products/$id", mapOf("price" to 2))
        assertEquals(200, patchStatus, "$patched")
        val (deleteStatus, _, deleteSql) = record("DELETE", "/api/products/$id")
        assertEquals(204, deleteStatus)

        assertEquals(expectedPostStatements, postSql.size, "create: $postSql")
        if (expectedPostStatements == 1) {
            assertTrue("RETURNING" in postSql.single().uppercase(), "expected INSERT ... RETURNING: $postSql")
        } else {
            assertTrue(postSql.any { it.trimStart().uppercase().startsWith("SELECT ") }, "expected fallback SELECT: $postSql")
        }
        assertEquals(1, getSql.size, "read: $getSql")
        assertEquals(2, patchSql.size, "update: $patchSql")
        assertEquals(1, deleteSql.size, "delete: $deleteSql")
        val selectList = tagSql.single().substringBefore(" FROM ")
        assertFalse("product_tags" in selectList, "the junction's columns are not read: $selectList")
        assertTrue("tags.id" in selectList.lowercase(), selectList)

        // The create keeps the constraint answer.
        assertEquals(201, record("POST", "/api/products", mapOf("sku" to "B-1")).first)
        val (dupStatus, dup, _) = record("POST", "/api/products", mapOf("sku" to "B-1"))
        assertEquals(409, dupStatus, "$dup")
        assertEquals("constraint_violation", dup["error"].asText())

        // Refused before the transaction opens.
        for ((method, path, body) in listOf(
            Triple("POST", "/api/products", mapOf("sku" to "x".repeat(21))),
            Triple("POST", "/api/products", mapOf("price" to 1)),
            Triple("PATCH", "/api/products/$id", mapOf("sku" to null)),
            Triple("PATCH", "/api/products/$id", mapOf("sku" to "x".repeat(21))),
            Triple("GET", "/api/products?limit=-1", null),
            Triple("GET", "/api/products?limit=1000000", null),
            Triple("GET", "/api/products?sort=nope:asc", null),
            Triple("GET", "/api/products?filter[nope]=1", null),
        )) {
            val (status, answer, sql) = record(method, path.replace("[", "%5B").replace("]", "%5D"), body)
            assertEquals(400, status, "$method $path -> $answer")
            assertEquals(emptyList(), sql, "$method $path")
            assertEquals(0, recorder.transactions, "$method $path opened a transaction")
        }
    }

    @Test
    fun `a create is one statement, M2M reads skip the junction, refused requests open no transaction`() {
        val controller = compiledController()
        PostgresContainer().use { pg ->
            val recorder = Recorder()
            val db = Database.connect(
                getNewConnection = { DriverManager.getConnection(pg.jdbcUrl, pg.username, pg.password) },
                databaseConfig = DatabaseConfig { sqlLogger = recorder },
                manager = { CountingManager(recorder, ThreadLocalTransactionManager(it)) },
            )
            try {
                assertCrudAndValidationShape(
                    controller = controller,
                    db = db,
                    recorder = recorder,
                    expectedPostStatements = 1,
                    ddl = listOf(
                        "CREATE TABLE products (id bigserial PRIMARY KEY, sku varchar(20) NOT NULL UNIQUE, " +
                            "price numeric(10,2), created_at timestamptz)",
                        "CREATE TABLE tags (id bigserial PRIMARY KEY, label varchar(80) NOT NULL)",
                        "CREATE TABLE product_tags (product_id bigint NOT NULL, tag_id bigint NOT NULL, PRIMARY KEY (product_id, tag_id))",
                        "INSERT INTO tags (label) VALUES ('red')",
                    ),
                )
            } finally {
                TransactionManager.closeAndUnregister(db)
            }
        }
    }

    @Test
    fun `SQLite create is one statement via RETURNING, M2M skips junction, refused requests open no transaction`(@TempDir dir: Path) {
        val controller = compiledController()
        val recorder = Recorder()
        val url = "jdbc:sqlite:${dir.resolve("sql-shape.db")}"
        val db = Database.connect(
            getNewConnection = { DriverManager.getConnection(url) },
            databaseConfig = DatabaseConfig { sqlLogger = recorder },
            manager = { CountingManager(recorder, ThreadLocalTransactionManager(it)) },
        )
        try {
            assertCrudAndValidationShape(
                controller = controller,
                db = db,
                recorder = recorder,
                expectedPostStatements = 1,
                ddl = listOf(
                    "CREATE TABLE products (id INTEGER PRIMARY KEY AUTOINCREMENT, sku VARCHAR(20) NOT NULL UNIQUE, " +
                        "price NUMERIC(10,2), created_at TEXT)",
                    "CREATE TABLE tags (id INTEGER PRIMARY KEY AUTOINCREMENT, label VARCHAR(80) NOT NULL)",
                    "CREATE TABLE product_tags (product_id INTEGER NOT NULL, tag_id INTEGER NOT NULL, PRIMARY KEY (product_id, tag_id))",
                    "INSERT INTO tags (label) VALUES ('red')",
                ),
            )
        } finally {
            TransactionManager.closeAndUnregister(db)
        }
    }

    @Test
    fun `H2 falls back to insert plus read-back because Exposed cannot return rows on H2`() {
        val controller = compiledController()
        val recorder = Recorder()
        val url = "jdbc:h2:mem:sql_shape_h2_${System.nanoTime()};DB_CLOSE_DELAY=-1;MODE=PostgreSQL"
        val db = Database.connect(
            getNewConnection = { DriverManager.getConnection(url) },
            databaseConfig = DatabaseConfig { sqlLogger = recorder },
            manager = { CountingManager(recorder, ThreadLocalTransactionManager(it)) },
        )
        try {
            // Prime Exposed's one-time H2 compatibility-mode probe (`INFORMATION_SCHEMA.SETTINGS`)
            // before measuring the controller's own SQL statements.
            transaction(db) { (db.dialect as org.jetbrains.exposed.sql.vendors.H2Dialect).h2Mode }
            assertCrudAndValidationShape(
                controller = controller,
                db = db,
                recorder = recorder,
                expectedPostStatements = 2,
                ddl = listOf(
                    "CREATE TABLE products (id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, sku VARCHAR(20) NOT NULL UNIQUE, " +
                        "price NUMERIC(10,2), created_at TIMESTAMP WITH TIME ZONE)",
                    "CREATE TABLE tags (id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, label VARCHAR(80) NOT NULL)",
                    "CREATE TABLE product_tags (product_id BIGINT NOT NULL, tag_id BIGINT NOT NULL, PRIMARY KEY (product_id, tag_id))",
                    "INSERT INTO tags (label) VALUES ('red')",
                ),
            )
        } finally {
            TransactionManager.closeAndUnregister(db)
        }
    }
}

package com.metaobjects.integration.kotlin.api.listquery

import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.module.kotlin.registerKotlinModule
import com.metaobjects.generator.kotlin.KotlinEntityGenerator
import com.metaobjects.generator.kotlin.KotlinExposedTableGenerator
import com.metaobjects.generator.kotlin.KotlinFilterAllowlistGenerator
import com.metaobjects.generator.kotlin.KotlinNamesGenerator
import com.metaobjects.generator.kotlin.KotlinSpringControllerGenerator
import com.metaobjects.integration.kotlin.PostgresContainer
import com.metaobjects.integration.kotlin.api.ApiContractAssertions
import com.metaobjects.integration.kotlin.api.ApiContractScenarioLoader
import com.metaobjects.integration.kotlin.api.TomcatHost
import org.jetbrains.exposed.sql.Database
import org.junit.jupiter.api.AfterAll
import org.junit.jupiter.api.BeforeAll
import org.junit.jupiter.api.DisplayName
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.nio.file.Files
import java.nio.file.Path
import java.sql.DriverManager
import kotlin.test.fail

/**
 * `fixtures/api-contract-conformance/text-sort-case/` against the GENERATED Kotlin Spring
 * controllers (`ItemController`, `LabelController`) + Exposed over embedded Tomcat, against:
 *  1. Real PostgreSQL with non-C collation (`COLLATE "en-x-icu"`).
 *  2. Real SQLite with default `BINARY` collation and with `COLLATE NOCASE` columns.
 */
@DisplayName("API contract text-sort-case — GENERATED Kotlin Spring controller (Postgres en-x-icu + SQLite)")
internal class TextSortCaseApiContractConformanceTest {

    @Test
    fun `postgres non-C collation`() {
        Database.connect(PG.jdbcUrl, user = PG.username, password = PG.password)
        seedPostgres()
        runAllScenarios("postgres(en-x-icu)")
    }

    @Test
    fun `sqlite BINARY and NOCASE collations`(@TempDir tmp: Path) {
        for ((label, clause) in listOf("BINARY" to "", "NOCASE" to "COLLATE NOCASE")) {
            val dbFile = tmp.resolve("items-${label.lowercase()}.sqlite")
            val url = "jdbc:sqlite:${dbFile.toAbsolutePath()}"
            val ddl = """
                DROP TABLE IF EXISTS "items";
                DROP TABLE IF EXISTS "labels";
                CREATE TABLE "items" (
                  "id" INTEGER PRIMARY KEY NOT NULL,
                  "name" TEXT $clause NOT NULL,
                  "aisle" TEXT $clause NOT NULL,
                  "rank" INTEGER NOT NULL,
                  "note" TEXT $clause NULL,
                  "memo" TEXT $clause NULL,
                  "grade" TEXT $clause NOT NULL,
                  "tier" INTEGER NOT NULL
                );
                CREATE TABLE "labels" (
                  "id" INTEGER PRIMARY KEY NOT NULL,
                  "name" TEXT $clause NOT NULL
                );
            """.trimIndent()
            DriverManager.getConnection(url).use { c ->
                c.createStatement().use { st ->
                    for (stmt in ddl.split(';')) if (stmt.isNotBlank()) st.execute(stmt)
                }
                insertSeed(c)
            }
            Database.connect(url, driver = "org.sqlite.JDBC")
            runAllScenarios("sqlite($label)")
        }
    }

    private fun runAllScenarios(label: String) {
        val scenarios = ApiContractScenarioLoader.loadScenarios(corpusDir().resolve("scenarios"))
        val failures = ArrayList<String>()
        for (scenario in scenarios) {
            val vars = HashMap<String, String>()
            try {
                for (req in scenario.requests) {
                    var path = req.path
                    for ((k, v) in vars) path = path.replace("{{$k}}", v)
                    val body = req.rawBody ?: req.body?.let { MAPPER.writeValueAsString(it) }
                    val res = HOST.exchange(req.method, path, body, req.headers)
                    val parsed = TomcatHost.parseBody(MAPPER, res.body)
                    ApiContractAssertions.assertResponse("$label / ${scenario.name}", req, res.status, parsed, res.body, res.headers)
                    if (req.capture.isNotEmpty() && parsed is Map<*, *>) {
                        for ((fieldName, varName) in req.capture) {
                            val v = parsed[fieldName]
                            if (v != null) vars[varName] = v.toString()
                        }
                    }
                }
            } catch (e: AssertionError) {
                failures.add("$label / ${scenario.name}: ${e.message}")
            }
        }
        if (failures.isNotEmpty()) {
            fail("${failures.size} of ${scenarios.size} scenarios failed on $label:\n${failures.joinToString("\n")}")
        }
    }

    companion object {
        private val MAPPER: ObjectMapper = ObjectMapper().registerKotlinModule()
        private val TIER_MAP = mapOf("low" to 1, "high" to 2)
        private lateinit var PG: PostgresContainer
        private lateinit var HOST: TomcatHost

        private val PG_DDL = """
            DROP TABLE IF EXISTS "items";
            DROP TABLE IF EXISTS "labels";
            CREATE TABLE "items" (
              "id" BIGINT GENERATED BY DEFAULT AS IDENTITY NOT NULL,
              "name" VARCHAR(100) COLLATE "en-x-icu" NOT NULL,
              "aisle" VARCHAR(40) COLLATE "en-x-icu" NOT NULL,
              "rank" INTEGER NOT NULL,
              "note" VARCHAR(100) COLLATE "en-x-icu" NULL,
              "memo" VARCHAR(100) COLLATE "en-x-icu" NULL,
              "grade" TEXT COLLATE "en-x-icu" NOT NULL,
              "tier" INTEGER NOT NULL,
              CONSTRAINT "items_pkey" PRIMARY KEY ("id")
            );
            CREATE TABLE "labels" (
              "id" BIGINT GENERATED BY DEFAULT AS IDENTITY NOT NULL,
              "name" VARCHAR(100) COLLATE "en-x-icu" NOT NULL,
              CONSTRAINT "labels_pkey" PRIMARY KEY ("id")
            );
        """.trimIndent()

        private fun root(): Path = ApiContractScenarioLoader.findCorpusRoot()
        private fun corpusDir(): Path = root().resolve("text-sort-case")

        private fun instantiate(classes: ClassLoader, name: String): Any {
            val controller = classes.loadClass(name)
            val ctor = controller.declaredConstructors.minByOrNull { it.parameterCount }!!
            return if (ctor.parameterCount == 0) ctor.newInstance()
            else ctor.newInstance(MAPPER, jakarta.validation.Validation.buildDefaultValidatorFactory().validator)
        }

        @BeforeAll
        @JvmStatic
        fun setUp() {
            val genDir = Files.createTempDirectory("kotlin-text-sort-case")
            val classes = try {
                generateAndCompile(
                    corpusDir().resolve("meta.json"), root(), genDir,
                    listOf(
                        KotlinEntityGenerator(), KotlinNamesGenerator(), KotlinExposedTableGenerator(),
                        KotlinFilterAllowlistGenerator(), KotlinSpringControllerGenerator(),
                    ),
                    mapOf("listSort" to "declared"),
                )
            } finally {
                genDir.toFile().deleteRecursively()
            }
            PG = PostgresContainer()
            HOST = TomcatHost.start(
                MAPPER,
                instantiate(classes, "acme.produce.ItemController"),
                instantiate(classes, "acme.produce.LabelController"),
            )
        }

        @AfterAll
        @JvmStatic
        fun tearDown() {
            if (::HOST.isInitialized) HOST.close()
            if (::PG.isInitialized) PG.close()
        }

        private fun seedPostgres() {
            DriverManager.getConnection(PG.jdbcUrl, PG.username, PG.password).use { c ->
                c.createStatement().use { st ->
                    for (stmt in PG_DDL.split(';')) if (stmt.isNotBlank()) st.execute(stmt)
                }
                insertSeed(c)
            }
        }

        @Suppress("UNCHECKED_CAST")
        private fun insertSeed(c: java.sql.Connection) {
            val seed = MAPPER.readValue(corpusDir().resolve("seed.json").toFile(), Map::class.java) as Map<String, Any?>
            c.prepareStatement(
                """INSERT INTO "items" ("id", "name", "aisle", "rank", "note", "grade", "tier") VALUES (?, ?, ?, ?, ?, ?, ?)""",
            ).use { st ->
                for (row in seed["items"] as List<Map<String, Any?>>) {
                    st.setObject(1, row["id"])
                    st.setObject(2, row["name"])
                    st.setObject(3, row["aisle"])
                    st.setObject(4, row["rank"])
                    st.setObject(5, row["note"])
                    st.setObject(6, row["grade"])
                    st.setObject(7, TIER_MAP[row["tier"].toString()])
                    st.addBatch()
                }
                st.executeBatch()
            }
            c.prepareStatement(
                """INSERT INTO "labels" ("id", "name") VALUES (?, ?)""",
            ).use { st ->
                for (row in seed["labels"] as List<Map<String, Any?>>) {
                    st.setObject(1, row["id"])
                    st.setObject(2, row["name"])
                    st.addBatch()
                }
                st.executeBatch()
            }
        }
    }
}

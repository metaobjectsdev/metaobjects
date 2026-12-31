package com.metaobjects.integration.kotlin.api.listquery

import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.module.kotlin.registerKotlinModule
import com.metaobjects.generator.kotlin.KotlinEntityGenerator
import com.metaobjects.generator.kotlin.KotlinExposedTableGenerator
import com.metaobjects.generator.kotlin.KotlinFilterAllowlistGenerator
import com.metaobjects.generator.kotlin.KotlinNamesGenerator
import com.metaobjects.generator.kotlin.KotlinSpringControllerGenerator
import com.metaobjects.integration.kotlin.MySqlContainer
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
import kotlin.test.assertEquals
import kotlin.test.fail
import com.metaobjects.testsupport.Proof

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
        PostgresContainer().use { pg ->
            DriverManager.getConnection(pg.jdbcUrl, pg.username, pg.password).use { c ->
                c.createStatement().use { st ->
                    for (stmt in PG_DDL.split(';')) if (stmt.isNotBlank()) st.execute(stmt)
                }
                insertSeed(c, mysql = false)
            }
            Database.connect(pg.jdbcUrl, user = pg.username, password = pg.password)
            runAllScenarios("postgres(en-x-icu)")
        }
    }

    @Test
    fun `mysql utf8mb4_0900_ai_ci collation`() {
        MySqlContainer().use { mysql ->
            DriverManager.getConnection(mysql.jdbcUrl, mysql.username, mysql.password).use { c ->
                c.createStatement().use { st ->
                    for (stmt in MYSQL_DDL.split(';')) if (stmt.isNotBlank()) st.execute(stmt)
                }
                insertSeed(c, mysql = true)
                c.createStatement().use { st ->
                    st.executeQuery("SELECT `name` FROM `items` ORDER BY `name` ASC, `id` ASC").use { rs ->
                        val bare = ArrayList<String>()
                        while (rs.next()) bare.add(rs.getString(1))
                        assertEquals(listOf("apple", "Apricot", "banana", "Banana"), bare)
                    }
                }
            }
            Database.connect(mysql.jdbcUrl, user = mysql.username, password = mysql.password)
            runAllScenarios("mysql(utf8mb4_0900_ai_ci)")
        }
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
                insertSeed(c, mysql = false)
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
                Proof.proveFile(Path.of(scenario.sourcePath))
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
        private lateinit var HOST: TomcatHost

        private val MYSQL_DDL = """
            DROP TABLE IF EXISTS `items`;
            DROP TABLE IF EXISTS `labels`;
            CREATE TABLE `items` (
              `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
              `name` VARCHAR(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci NOT NULL,
              `aisle` VARCHAR(40) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci NOT NULL,
              `rank` INT NOT NULL,
              `note` VARCHAR(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci NULL,
              `memo` VARCHAR(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci NULL,
              `grade` VARCHAR(10) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci NOT NULL,
              `tier` INT NOT NULL
            );
            CREATE TABLE `labels` (
              `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
              `name` VARCHAR(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci NOT NULL
            );
        """.trimIndent()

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
        }

        @Suppress("UNCHECKED_CAST")
        private fun insertSeed(c: java.sql.Connection, mysql: Boolean = false) {
            val seed = MAPPER.readValue(corpusDir().resolve("seed.json").toFile(), Map::class.java) as Map<String, Any?>
            val itemSql = if (mysql) {
                "INSERT INTO `items` (`id`, `name`, `aisle`, `rank`, `note`, `grade`, `tier`) VALUES (?, ?, ?, ?, ?, ?, ?)"
            } else {
                """INSERT INTO "items" ("id", "name", "aisle", "rank", "note", "grade", "tier") VALUES (?, ?, ?, ?, ?, ?, ?)"""
            }
            c.prepareStatement(itemSql).use { st ->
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
            val labelSql = if (mysql) {
                "INSERT INTO `labels` (`id`, `name`) VALUES (?, ?)"
            } else {
                """INSERT INTO "labels" ("id", "name") VALUES (?, ?)"""
            }
            c.prepareStatement(labelSql).use { st ->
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

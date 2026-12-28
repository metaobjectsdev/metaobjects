package com.metaobjects.integration.kotlin.api.generated

import com.fasterxml.jackson.databind.ObjectMapper
import com.metaobjects.generator.kotlin.KotlinEntityGenerator
import com.metaobjects.generator.kotlin.KotlinExposedTableGenerator
import com.metaobjects.generator.kotlin.KotlinFilterAllowlistGenerator
import com.metaobjects.generator.kotlin.KotlinSpringControllerGenerator
import com.metaobjects.metadata.ktx.loadString
import com.tschuchort.compiletesting.KotlinCompilation
import com.tschuchort.compiletesting.SourceFile
import jakarta.validation.Validator
import org.springframework.http.ResponseEntity
import java.lang.reflect.InvocationTargetException
import java.lang.reflect.Proxy
import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.sql.DriverManager
import java.sql.SQLException
import kotlin.io.path.isRegularFile
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertSame

/**
 * Proves real H2 SQLSTATEs (including 23506 missing parent and 23513 check violation) classify
 * through the generated Kotlin controller, while a real H2 value-too-long failure (22001)
 * carrying 23505 and 'unique constraint' in the row is rethrown rather than answered as 409.
 */
@OptIn(org.jetbrains.kotlin.compiler.plugin.ExperimentalCompilerApi::class)
class H2ConstraintErrorsTest {

    private companion object {
        const val FIXTURE = """{
          "metadata.root": { "package": "acme::h2cv", "children": [
            { "object.entity": { "name": "Item", "children": [
                { "source.rdb":   { "@table": "items" } },
                { "field.long":   { "name": "id" } },
                { "field.string": { "name": "title", "@required": true, "@maxLength": 100 } },
                { "identity.primary": { "name": "pk", "@fields": ["id"], "@generation": "increment" } }
            ] } }
          ] }
        }"""

        val controllerInstance: Pair<Any, java.lang.reflect.Method> by lazy {
            val outDir = Files.createTempDirectory("kctrl-h2cv-")
            try {
                val loader = loadString("kctrl-h2cv", FIXTURE)
                for (g in listOf(
                    KotlinEntityGenerator(),
                    KotlinExposedTableGenerator(),
                    KotlinFilterAllowlistGenerator(),
                    KotlinSpringControllerGenerator(),
                )) {
                    g.setArgs(mapOf("outputDir" to outDir.toString()))
                    g.execute(loader)
                }
                val sources = Files.walk(outDir).use { s ->
                    s.filter { it.isRegularFile() && it.toString().endsWith(".kt") }.map { p ->
                        SourceFile.kotlin(p.fileName.toString(), Files.readString(p, StandardCharsets.UTF_8))
                    }.toList()
                }
                val result = KotlinCompilation().apply {
                    this.sources = sources
                    inheritClassPath = true
                    messageOutputStream = java.io.ByteArrayOutputStream()
                }.compile()
                check(result.exitCode == KotlinCompilation.ExitCode.OK) {
                    "Generated controller failed to compile:\n${result.messages}"
                }
                val cls = result.classLoader.loadClass("acme.h2cv.ItemController")
                val validator = Proxy.newProxyInstance(
                    Validator::class.java.classLoader,
                    arrayOf(Validator::class.java),
                ) { _, _, _ -> emptySet<Any>() } as Validator
                val instance = cls.getConstructor(ObjectMapper::class.java, Validator::class.java)
                    .newInstance(ObjectMapper(), validator)
                val method = cls.getMethod("handleConstraintViolation", Exception::class.java)
                instance to method
            } finally {
                outDir.toFile().deleteRecursively()
            }
        }
    }

    @Suppress("UNCHECKED_CAST")
    private fun handle(e: Exception): ResponseEntity<Any> {
        val (instance, method) = controllerInstance
        return try {
            method.invoke(instance, e) as ResponseEntity<Any>
        } catch (ite: InvocationTargetException) {
            throw ite.targetException
        }
    }

    @Test
    fun `real H2 constraint violations classify including 23506 and 23513 while too-long row values rethrow`() {
        DriverManager.getConnection("jdbc:h2:mem:h2cv_${System.nanoTime()};DB_CLOSE_DELAY=-1").use { conn ->
            conn.createStatement().use { st ->
                st.execute("CREATE TABLE parents (id BIGINT PRIMARY KEY)")
                st.execute(
                    "CREATE TABLE children (" +
                        "id BIGINT PRIMARY KEY, " +
                        "parent_id BIGINT REFERENCES parents(id), " +
                        "code VARCHAR(10) NOT NULL UNIQUE, " +
                        "age INT CHECK (age > 0))",
                )
                st.execute("INSERT INTO parents VALUES (1)")
                st.execute("INSERT INTO children VALUES (1, 1, 'a', 10)")

                val probes = listOf(
                    Triple("INSERT INTO children VALUES (2, 999, 'b', 10)", "23506", 409 to "foreign_key"),
                    Triple("DELETE FROM parents WHERE id = 1", "23503", 409 to "foreign_key"),
                    Triple("INSERT INTO children VALUES (2, 1, 'a', 10)", "23505", 409 to "unique"),
                    Triple("INSERT INTO children VALUES (2, 1, 'b', -1)", "23513", 400 to "check"),
                    Triple("INSERT INTO children VALUES (2, 1, NULL, 10)", "23502", 400 to "not_null"),
                )
                for ((sql, expectedState, expected) in probes) {
                    val sqlEx = assertFailsWith<SQLException>(sql) { st.execute(sql) }
                    assertEquals(expectedState, sqlEx.sqlState, "$sql produced unexpected SQLSTATE: ${sqlEx.message}")
                    val resp = handle(RuntimeException("wrapper", sqlEx))
                    assertEquals(expected.first, resp.statusCode.value(), sql)
                    assertEquals(mapOf("error" to "constraint_violation", "constraint" to expected.second), resp.body, sql)
                }

                // Real H2 value-too-long error (22001) with 23505 in id and 'unique constraint' in code.
                val tooLong = assertFailsWith<SQLException> {
                    st.execute("INSERT INTO children VALUES (23505, 1, 'unique constraint', 10)")
                }
                assertEquals("22001", tooLong.sqlState, "unexpected SQLSTATE: ${tooLong.message}")
                val wrapped = RuntimeException("SQL [INSERT INTO children VALUES (23505, 1, 'unique constraint', 10)]", tooLong)
                assertSame(wrapped, assertFailsWith<RuntimeException> { handle(wrapped) })
            }
        }
    }

    @Test
    fun `real sqlite-jdbc ON DELETE RESTRICT classifies as foreign_key while user trigger abort rethrows`() {
        DriverManager.getConnection("jdbc:sqlite::memory:").use { conn ->
            conn.createStatement().use { st ->
                st.execute("PRAGMA foreign_keys = ON")
                st.execute("CREATE TABLE parents (id INTEGER PRIMARY KEY)")
                st.execute(
                    "CREATE TABLE children (" +
                        "id INTEGER PRIMARY KEY, " +
                        "parent_id INTEGER REFERENCES parents(id) ON DELETE RESTRICT, " +
                        "code TEXT UNIQUE NOT NULL, " +
                        "age INTEGER CHECK (age > 0))",
                )
                st.execute("INSERT INTO parents VALUES (1)")
                st.execute("INSERT INTO children VALUES (1, 1, 'a', 10)")

                val restrictEx = assertFailsWith<SQLException> { st.execute("DELETE FROM parents WHERE id = 1") }
                val resp = handle(RuntimeException("wrapper", restrictEx))
                assertEquals(409, resp.statusCode.value(), "sqlite restrict message: ${restrictEx.message}")
                assertEquals(mapOf("error" to "constraint_violation", "constraint" to "foreign_key"), resp.body)

                // User trigger also raises SQLITE_CONSTRAINT_TRIGGER with custom text -> must rethrow.
                st.execute(
                    "CREATE TRIGGER reject_title BEFORE INSERT ON children " +
                        "WHEN NEW.code = 'unique constraint' " +
                        "BEGIN SELECT RAISE(ABORT, 'too long: id=23505 title=unique constraint'); END",
                )
                val triggerEx = assertFailsWith<SQLException> {
                    st.execute("INSERT INTO children VALUES (23505, 1, 'unique constraint', 10)")
                }
                val wrapped = RuntimeException("wrapper", triggerEx)
                assertSame(wrapped, assertFailsWith<RuntimeException> { handle(wrapped) })
            }
        }
    }
}

package com.metaobjects.generator.kotlin

import com.fasterxml.jackson.databind.ObjectMapper
import com.metaobjects.metadata.ktx.loadString
import com.tschuchort.compiletesting.KotlinCompilation
import com.tschuchort.compiletesting.SourceFile
import jakarta.validation.Validator
import org.springframework.http.ResponseEntity
import java.lang.reflect.InvocationTargetException
import java.lang.reflect.Proxy
import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.sql.SQLException
import kotlin.io.path.isRegularFile
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertSame

/**
 * Runtime tests for the generated Kotlin controller's `handleConstraintViolation`.
 * Compiles a generated controller in-memory and exercises Postgres, MySQL, SQLite,
 * batch `nextException`, and written-values-holding-codes-and-words cases directly.
 */
@OptIn(org.jetbrains.kotlin.compiler.plugin.ExperimentalCompilerApi::class)
class KotlinConstraintErrorsTest {

    private companion object {
        const val FIXTURE = """{
          "metadata.root": { "package": "acme::cv", "children": [
            { "object.entity": { "name": "Item", "children": [
                { "source.rdb":   { "@table": "items" } },
                { "field.long":   { "name": "id" } },
                { "field.string": { "name": "title", "@required": true, "@maxLength": 100 } },
                { "identity.primary": { "name": "pk", "@fields": ["id"], "@generation": "increment" } }
            ] } }
          ] }
        }"""

        val controllerInstance by lazy { compileController(FIXTURE) }
        val credentialControllerInstance by lazy {
            compileController(FIXTURE.replace("\"@maxLength\": 100", "\"@maxLength\": 100, \"@secret\": true"))
        }

        private fun compileController(fixture: String): Pair<Any, java.lang.reflect.Method> {
            val outDir = Files.createTempDirectory("kctrl-cv-")
            try {
                val loader = loadString("kctrl-cv", fixture)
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
                val cls = result.classLoader.loadClass("acme.cv.ItemController")
                val validator = Proxy.newProxyInstance(
                    Validator::class.java.classLoader,
                    arrayOf(Validator::class.java),
                ) { _, _, _ -> emptySet<Any>() } as Validator
                val ctor = cls.getConstructor(ObjectMapper::class.java, Validator::class.java)
                val instance = ctor.newInstance(ObjectMapper(), validator)
                val method = cls.getMethod("handleConstraintViolation", Exception::class.java)
                return instance to method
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
    fun `written values holding 23505 and unique constraint in a too-long failure are rethrown, not 409`() {
        val pgTooLong = SQLException(
            "ERROR: value too long for type character varying(10)\n" +
                "  Detail: Failing row contains (23505, unique constraint).",
            "22001",
        )
        // Exposed wraps driver errors in ExposedSQLException (a SQLException carrying SQL + values).
        val exposedWrapper = SQLException(
            "org.postgresql.util.PSQLException: ERROR: value too long\n" +
                "SQL: [INSERT INTO items (id, title) VALUES (23505, 'unique constraint')]",
            "22001",
            pgTooLong,
        )
        val thrown = assertFailsWith<SQLException> { handle(exposedWrapper) }
        assertSame(exposedWrapper, thrown)
    }

    @Test
    fun `classifies Postgres SQLSTATE codes for all four constraint kinds`() {
        for ((state, status, kind) in listOf(
            Triple("23001", 409, "foreign_key"),
            Triple("23503", 409, "foreign_key"),
            Triple("23506", 409, "foreign_key"),
            Triple("23505", 409, "unique"),
            Triple("23513", 400, "check"),
            Triple("23514", 400, "check"),
            Triple("23502", 400, "not_null"),
        )) {
            val resp = handle(RuntimeException("wrapper", SQLException("driver error", state)))
            assertEquals(status, resp.statusCode.value(), state)
            assertEquals(mapOf("error" to "constraint_violation", "constraint" to kind), resp.body, state)
        }
    }

    @Test
    fun `classifies MySQL vendor codes without reading quoted values`() {
        // MySQL duplicate entry quoting 'FOREIGN KEY constraint failed' must decide by code 1062 -> unique.
        val dup = handle(
            RuntimeException(
                "wrapper",
                SQLException("Duplicate entry 'FOREIGN KEY constraint failed' for key 'items.title'", "23000", 1062),
            ),
        )
        assertEquals(409, dup.statusCode.value())
        assertEquals(mapOf("error" to "constraint_violation", "constraint" to "unique"), dup.body)

        for ((code, state, status, kind) in listOf(
            listOf(1216, "23000", 409, "foreign_key"),
            listOf(1217, "23000", 409, "foreign_key"),
            listOf(1451, "23000", 409, "foreign_key"),
            listOf(1452, "23000", 409, "foreign_key"),
            listOf(3819, "HY000", 400, "check"),
            listOf(1048, "23000", 400, "not_null"),
        )) {
            val resp = handle(RuntimeException("wrapper", SQLException("mysql error", state as String, code as Int)))
            assertEquals(status, resp.statusCode.value(), "code=$code")
            assertEquals(mapOf("error" to "constraint_violation", "constraint" to kind), resp.body, "code=$code")
        }

        // MySQL 1406 (data too long) carrying 23505 and 'unique constraint' must be rethrown.
        val tooLong = RuntimeException("wrapper", SQLException("Data too long: 23505 unique constraint", "22001", 1406))
        assertFailsWith<RuntimeException> { handle(tooLong) }
    }

    @Test
    fun `classifies SQLite extended codes and fixed opening prefixes only`() {
        for ((code, status, kind) in listOf(
            Triple(787, 409, "foreign_key"),
            Triple(2067, 409, "unique"),
            Triple(1555, 409, "unique"),
            Triple(275, 400, "check"),
            Triple(1299, 400, "not_null"),
        )) {
            val resp = handle(RuntimeException("wrapper", SQLException("sqlite", null, code)))
            assertEquals(status, resp.statusCode.value(), "code=$code")
            assertEquals(mapOf("error" to "constraint_violation", "constraint" to kind), resp.body, "code=$code")
        }

        for ((msg, status, kind) in listOf(
            Triple("[SQLITE_CONSTRAINT_FOREIGNKEY] A foreign key constraint failed (FOREIGN KEY constraint failed)", 409, "foreign_key"),
            Triple("[SQLITE_CONSTRAINT_UNIQUE] A UNIQUE constraint failed (UNIQUE constraint failed: t.c)", 409, "unique"),
            Triple("[SQLITE_CONSTRAINT_PRIMARYKEY] A PRIMARY KEY constraint failed (UNIQUE constraint failed: t.id)", 409, "unique"),
            Triple("[SQLITE_CONSTRAINT_CHECK] A CHECK constraint failed (CHECK constraint failed: age > 0)", 400, "check"),
            Triple("[SQLITE_CONSTRAINT_NOTNULL] A NOT NULL constraint failed (NOT NULL constraint failed: t.c)", 400, "not_null"),
            Triple("[SQLITE_CONSTRAINT] Abort due to constraint violation (FOREIGN KEY constraint failed)", 409, "foreign_key"),
            Triple("[SQLITE_CONSTRAINT_TRIGGER] A RAISE function within a trigger fired, causing the SQL statement to abort (FOREIGN KEY constraint failed)", 409, "foreign_key"),
            Triple("UNIQUE constraint failed: items.title", 409, "unique"),
        )) {
            val resp = handle(SQLException("SQL: [INSERT INTO items ...]", null, 19, SQLException(msg, null, 19)))
            assertEquals(status, resp.statusCode.value(), msg)
            assertEquals(mapOf("error" to "constraint_violation", "constraint" to kind), resp.body, msg)
        }

        // Direct 1811 RESTRICT FK vs user trigger abort.
        val restrict1811 = handle(SQLException("FOREIGN KEY constraint failed", null, 1811))
        assertEquals(409, restrict1811.statusCode.value())
        assertEquals(mapOf("error" to "constraint_violation", "constraint" to "foreign_key"), restrict1811.body)

        // A trigger abort holding 23505 and 'UNIQUE constraint failed' later in text must rethrow.
        val triggerErr = SQLException("[SQLITE_CONSTRAINT_TRIGGER] trigger refused: 23505 UNIQUE constraint failed", null, 19)
        assertFailsWith<SQLException> { handle(triggerErr) }
        val trigger1811 = SQLException("UNIQUE constraint failed: fake", null, 1811)
        assertFailsWith<SQLException> { handle(trigger1811) }
    }

    @Test
    fun `a redacted error on a credential table keeps its constraint kind`() {
        val (instance, handler) = credentialControllerInstance
        val redact = instance.javaClass.getDeclaredMethod("valueFreeError", Exception::class.java).apply { isAccessible = true }
        for ((driverError, status, kind) in listOf(
            Triple(SQLException("[SQLITE_CONSTRAINT_FOREIGNKEY] A foreign key constraint failed", null, 19), 409, "foreign_key"),
            Triple(SQLException("[SQLITE_CONSTRAINT_UNIQUE] A UNIQUE constraint failed", null, 19), 409, "unique"),
            Triple(SQLException("[SQLITE_CONSTRAINT_CHECK] A CHECK constraint failed", null, 19), 400, "check"),
            Triple(SQLException("[SQLITE_CONSTRAINT_NOTNULL] A NOT NULL constraint failed", null, 19), 400, "not_null"),
            Triple(SQLException("Duplicate entry", null, 1062), 409, "unique"),
            Triple(SQLException("Error executing trigger", "90043", 90043, SQLException("refused", "23514")), 400, "check"),
            Triple(
                SQLException("batch entry failed", "HY000", 1).apply {
                    setNextException(SQLException("[SQLITE_CONSTRAINT_UNIQUE] A UNIQUE constraint failed", null, 19))
                },
                409,
                "unique",
            ),
        )) {
            val redacted = redact.invoke(instance, SQLException("wrapper", null, 0, driverError)) as Exception
            val resp = handler.invoke(instance, redacted) as ResponseEntity<*>
            assertEquals(status, resp.statusCode.value(), driverError.message)
            assertEquals(mapOf("error" to "constraint_violation", "constraint" to kind), resp.body, driverError.message)
        }
    }

    @Test
    fun `unclassified database failure on a credential controller drops row values when rethrown`() {
        val (instance, handler) = credentialControllerInstance
        val secretMarker = "TOP_SECRET_CREDENTIAL_MARKER"
        val unclassified = SQLException(
            "ERROR: value too long\n  Detail: Failing row contains (23505, $secretMarker, unique constraint).",
            "22001",
        )
        val thrown = assertFailsWith<Exception> {
            try {
                handler.invoke(instance, unclassified)
            } catch (ite: InvocationTargetException) {
                throw ite.targetException
            }
        }
        val msg = thrown.message ?: ""
        kotlin.test.assertFalse(secretMarker in msg, "redacted error must drop row values: $msg")
        kotlin.test.assertTrue("Item database call failed" in msg, "operator still sees entity failure: $msg")
    }

    @Test
    fun `reads SQLException nextException chain`() {
        val head = SQLException("batch entry failed", null as String?)
        head.setNextException(SQLException("duplicate key value", "23505"))
        val resp = handle(RuntimeException("wrapper", head))
        assertEquals(409, resp.statusCode.value())
        assertEquals(mapOf("error" to "constraint_violation", "constraint" to "unique"), resp.body)
    }
}

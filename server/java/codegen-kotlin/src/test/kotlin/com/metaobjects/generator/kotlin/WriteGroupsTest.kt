package com.metaobjects.generator.kotlin

import com.metaobjects.generator.GeneratorException
import com.metaobjects.loader.uri.URIHelper
import com.metaobjects.metadata.ktx.loadUris
import org.junit.jupiter.api.Assertions.assertDoesNotThrow
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.DisplayName
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.nio.file.Files
import java.nio.file.Path

@DisplayName("ADR-0075 write groups — Kotlin codegen rules")
class WriteGroupsTest {

    @TempDir
    lateinit var tempDir: Path

    private fun loadJson(fileName: String, json: String) =
        Files.writeString(tempDir.resolve(fileName), json).let { file ->
            val uri = URIHelper.toURI("model:file:" + file.toAbsolutePath().toString().replace('\\', '/'))
            loadUris("kotlin-write-groups-test", listOf(uri))
        }

    @Test
    fun `refuses when create group omits required caller-supplied field`() {
        val loader = loadJson(
            "missing-req.json",
            """
            {
              "metadata.root": {
                "package": "acme::wg",
                "children": [
                  { "object.entity": {
                    "name": "Account",
                    "children": [
                      { "source.rdb":       { "@table": "accounts" } },
                      { "field.long":       { "name": "id" } },
                      { "field.string":     { "name": "name", "@required": true, "@maxLength": 80 } },
                      { "field.string":     { "name": "email", "@required": true, "@maxLength": 120 } },
                      { "identity.primary": { "name": "id", "@fields": "id", "@generation": "increment" } },
                      { "group.views":      { "name": "create", "@views": ["name"] } }
                    ]
                  }}
                ]
              }
            }
            """.trimIndent(),
        )
        val outDir = tempDir.resolve("out-missing")
        val gen = KotlinSpringControllerGenerator()
        gen.setArgs(mapOf("outputDir" to outDir.toString()))

        val ex = assertThrows(GeneratorException::class.java) { gen.execute(loader) }
        val msg = ex.message.orEmpty()
        assertTrue(msg.contains("Account"), "message should name entity: $msg")
        assertTrue(msg.contains("email"), "message should name field: $msg")
        assertTrue(msg.contains("create"), "message should name create group: $msg")
    }

    @Test
    fun `accepts when omitted required fields have default or dbDefault or autoSet`() {
        val loader = loadJson(
            "covered-req.json",
            """
            {
              "metadata.root": {
                "package": "acme::wg",
                "children": [
                  { "object.entity": {
                    "name": "Ticket",
                    "children": [
                      { "source.rdb":       { "@table": "tickets" } },
                      { "field.long":       { "name": "id" } },
                      { "field.string":     { "name": "title", "@required": true, "@maxLength": 80 } },
                      { "field.string":     { "name": "status", "@required": true, "@default": "open", "@maxLength": 20 } },
                      { "field.string":     { "name": "source", "@required": true, "@dbDefault": "'api'", "@maxLength": 20 } },
                      { "field.timestamp":  { "name": "createdAt", "@required": true, "@autoSet": "onCreate" } },
                      { "identity.primary": { "name": "id", "@fields": "id", "@generation": "increment" } },
                      { "group.views":      { "name": "create", "@views": ["title"] } }
                    ]
                  }}
                ]
              }
            }
            """.trimIndent(),
        )
        val outDir = tempDir.resolve("out-covered")
        val gen = KotlinSpringControllerGenerator()
        gen.setArgs(mapOf("outputDir" to outDir.toString()))
        assertDoesNotThrow { gen.execute(loader) }
    }
}

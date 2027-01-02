package com.metaobjects.metadata.ktx

import com.metaobjects.ErrorCode
import com.metaobjects.MetaDataException
import com.metaobjects.loader.LoaderOptions
import com.metaobjects.loader.MetaDataSource.MetaDataFormat
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Assertions.fail
import org.junit.jupiter.api.Test
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.Paths

class GroupViewChildNotAllowedKtxTest {
    private fun fixtureModelJson(): String {
        var dir: Path? = Paths.get("").toAbsolutePath()
        while (dir != null) {
            val candidate = dir.resolve("fixtures/conformance/error-group-view-child-not-allowed/input/model.json")
            if (Files.isRegularFile(candidate)) return Files.readString(candidate)
            dir = dir.parent
        }
        throw AssertionError("fixtures/conformance/error-group-view-child-not-allowed/input/model.json not found")
    }

    @Test
    fun `loadString refuses view directly under group views in both default and strict loads`() {
        val json = fixtureModelJson()
        for (strict in listOf(false, true)) {
            val opts = if (strict) LoaderOptions.create(false, false, true) else null
            try {
                loadString("group-view-child-ktx", json, MetaDataFormat.JSON, opts)
                fail<Unit>("Expected ERR_CHILD_NOT_ALLOWED (strict=$strict)")
            } catch (e: MetaDataException) {
                val root = (e.cause as? MetaDataException) ?: e
                assertEquals(ErrorCode.ERR_CHILD_NOT_ALLOWED, root.code.orElse(null))
                val msg = root.message ?: ""
                for (needle in listOf(
                    "view.text",
                    "summary",
                    "list",
                    "Order",
                    "declare the view under its field and name it in @views",
                )) {
                    assertTrue(msg.contains(needle), "expected '$needle' in '$msg' (strict=$strict)")
                }
            }
        }
    }

    @Test
    fun `view under field still loads in both default and strict loads`() {
        val valid = """
            {
              "metadata.root": {
                "package": "demo",
                "children": [
                  {
                    "object.entity": {
                      "name": "Order",
                      "children": [
                        { "field.long": { "name": "id" } },
                        { "identity.primary": { "name": "pk", "@fields": ["id"], "@generation": "increment" } },
                        { "field.string": { "name": "code", "children": [{ "view.text": { "name": "summary" } }] } },
                        { "group.views": { "name": "list", "@views": ["code.summary"] } }
                      ]
                    }
                  }
                ]
              }
            }
        """.trimIndent()
        for (strict in listOf(false, true)) {
            val opts = if (strict) LoaderOptions.create(false, false, true) else null
            val loader = loadString("group-view-valid-ktx", valid, MetaDataFormat.JSON, opts)
            assertTrue(loader.errors.isEmpty(), "expected no errors (strict=$strict)")
        }
    }
}

package com.metaobjects.metadata.ktx

import com.metaobjects.ErrorCode
import com.metaobjects.MetaDataException
import com.metaobjects.loader.MetaDataLoadingException
import com.metaobjects.loader.MetaDataSource
import java.nio.file.Files
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

class LoaderTest {

    private val tinyJson = """{ "metadata.root": { "package": "acme", "children": [] } }"""

    @Test fun `loadString returns a populated MetaDataLoader`() {
        val loader = loadString("test", tinyJson)
        assertNotNull(loader.root)
        assertEquals("test", loader.name)
    }

    @Test fun `loadString accepts YAML format`() {
        val yaml = "metadata.root:\n  package: acme\n  children: []\n"
        val loader = loadString("y", yaml, MetaDataSource.MetaDataFormat.YAML)
        assertNotNull(loader.root)
    }

    @Test fun `loadDirectory refuses YAML and JSON missing top-level metadata wrapper via Java loader`() {
        val yamlDir = Files.createTempDirectory("ktx-missing-root-yaml")
        val jsonDir = Files.createTempDirectory("ktx-missing-root-json")
        try {
            Files.writeString(
                yamlDir.resolve("meta.customer.yaml"),
                "object.entity:\n  name: Customer\n  children:\n    - field.long:\n        name: id\n",
            )
            Files.writeString(
                jsonDir.resolve("meta.customer.json"),
                """{"object.entity":{"name":"Customer","children":[{"field.long":{"name":"id"}}]}}""",
            )

            val yamlEx = assertFailsWith<MetaDataLoadingException> {
                loadDirectory("ktx-yaml", yamlDir)
            }
            val yamlCause = yamlEx.cause as MetaDataException
            assertEquals(ErrorCode.ERR_ROOT_NOT_METADATA, yamlCause.code.orElse(null))
            assertTrue(yamlCause.message!!.contains("meta.customer.yaml"))
            assertTrue(yamlCause.message!!.contains("object.entity"))
            assertTrue(yamlCause.message!!.contains("metadata:"))
            assertTrue(yamlCause.message!!.contains("children:"))

            val jsonEx = assertFailsWith<MetaDataLoadingException> {
                loadDirectory("ktx-json", jsonDir)
            }
            val jsonCause = jsonEx.cause as MetaDataException
            assertEquals(ErrorCode.ERR_ROOT_NOT_METADATA, jsonCause.code.orElse(null))
            assertTrue(jsonCause.message!!.contains("meta.customer.json"))
            assertTrue(jsonCause.message!!.contains("object.entity"))
            assertTrue(jsonCause.message!!.contains("metadata.root"))
            assertTrue(jsonCause.message!!.contains("children"))
        } finally {
            yamlDir.toFile().deleteRecursively()
            jsonDir.toFile().deleteRecursively()
        }
    }
}

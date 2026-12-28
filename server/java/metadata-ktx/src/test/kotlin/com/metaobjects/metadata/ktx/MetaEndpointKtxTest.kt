package com.metaobjects.metadata.ktx

import com.metaobjects.io.json.CanonicalJsonSerializer
import com.metaobjects.io.json.MetaEndpoint
import kotlin.test.Test
import kotlin.test.assertEquals

/**
 * Kotlin consumes the Java [MetaEndpoint] symbol directly — there is no separate Kotlin
 * implementation of the GET /_meta contract. These tests prove it is reachable, and behaves
 * correctly, from the Kotlin facade.
 */
class MetaEndpointKtxTest {

    private val tinyJson = """{ "metadata.root": { "package": "acme", "children": [] } }"""

    @Test fun `the route path is the cross-port contract value`() {
        assertEquals("/_meta", MetaEndpoint.META_ROUTE_PATH)
    }

    @Test fun `metaJson is callable from kotlin and matches the effective serialization`() {
        val loader = loadString("meta-endpoint-ktx-test", tinyJson)
        assertEquals(
            CanonicalJsonSerializer.canonicalSerializeEffective(loader.root),
            MetaEndpoint.metaJson(loader.root))
    }

    @Test fun `the docs view route is reachable from kotlin and tags its body`() {
        val loader = loadString("meta-docs-endpoint-ktx-test", tinyJson)
        val docs = MetaEndpoint.docs(loader.root)
        assertEquals("/_meta/docs", MetaEndpoint.META_DOCS_ROUTE_PATH)
        assertEquals(MetaEndpoint.metaDocsJson(loader.root), docs.body())
        assertEquals(MetaEndpoint.metaDocsEtag(docs.body()), docs.etag())
        kotlin.test.assertTrue(docs.matches(docs.etag()))
    }

    @Test fun `metaJson and metaDocsJson serve view groups and view validators from kotlin`() {
        var dir = java.nio.file.Path.of("").toAbsolutePath()
        while (!java.nio.file.Files.isDirectory(dir.resolve("fixtures"))) {
            dir = dir.parent ?: error("repo root not found")
        }
        val caseDir = dir.resolve("fixtures/explorer-conformance/groups")
        val content = java.nio.file.Files.readString(caseDir.resolve("project/metaobjects/meta.shop.json"))
        val loader = loadString("meta-endpoint-groups-ktx", content)
        val meta = MetaEndpoint.metaJson(loader.root)
        kotlin.test.assertTrue(meta.contains("\"group.views\""))
        kotlin.test.assertTrue(meta.contains("\"looksLikeEmail\""))
        val expectedDocs = java.nio.file.Files.readString(caseDir.resolve("expected.json"))
        assertEquals(expectedDocs, MetaEndpoint.metaDocsJson(loader.root))
    }

    @Test fun `metaJson serves screens groups views and places on screen-map-conformance from kotlin`() {
        var dir = java.nio.file.Path.of("").toAbsolutePath()
        while (!java.nio.file.Files.isDirectory(dir.resolve("fixtures"))) {
            dir = dir.parent ?: error("repo root not found")
        }
        val content = java.nio.file.Files.readString(dir.resolve("fixtures/screen-map-conformance/model.json"))
        val loader = loadString("meta-endpoint-screens-ktx", content)
        val meta = MetaEndpoint.metaJson(loader.root)
        assertEquals(CanonicalJsonSerializer.canonicalSerializeEffective(loader.root), meta)
        kotlin.test.assertTrue(meta.contains("\"group.views\""))
        kotlin.test.assertTrue(meta.contains("\"orderNumber.open\""))
        kotlin.test.assertTrue(meta.contains("\"place.page\""))
        kotlin.test.assertTrue(meta.contains("\"importUpload\""))
        kotlin.test.assertTrue(meta.contains("\"@opens\""))
    }
}

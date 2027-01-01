package com.metaobjects.metadata.ktx

import com.google.gson.JsonParser
import com.metaobjects.loader.InMemoryStringSource
import com.metaobjects.loader.LoaderOptions
import com.metaobjects.loader.MetaDataLoader
import com.metaobjects.loader.MetaDataSource
import com.metaobjects.screens.ScreenArrow
import com.metaobjects.screens.ScreenPlace
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test
import java.nio.file.Files
import java.nio.file.Path
import com.metaobjects.testsupport.Proof

class PlacesKtxTest {

    private fun findRepoRoot(): Path {
        var p: Path? = Path.of("").toAbsolutePath()
        while (p != null) {
            if (Files.isDirectory(p.resolve("fixtures/screen-map-conformance"))) return p
            p = p.parent
        }
        error("Could not locate repo root")
    }

    @Test
    fun `screenMap extension and top-level helper match shared cross-port fixture`() {
        val dir = findRepoRoot().resolve("fixtures/screen-map-conformance")
        val modelJson = Files.readString(dir.resolve("model.json"))
        val expectedObj = JsonParser.parseString(Files.readString(dir.resolve("expected.json"))).asJsonObject

        val expectedPlaces = expectedObj.getAsJsonArray("places").map { el ->
            val p = el.asJsonObject
            ScreenPlace(
                p.get("name").asString,
                p.get("kind").asString,
                p.get("title")?.takeIf { !it.isJsonNull }?.asString,
                p.get("parent")?.takeIf { !it.isJsonNull }?.asString,
                p.get("object")?.takeIf { !it.isJsonNull }?.asString,
                p.get("group")?.takeIf { !it.isJsonNull }?.asString,
            )
        }
        val expectedArrows = expectedObj.getAsJsonArray("arrows").map { el ->
            val a = el.asJsonObject
            ScreenArrow(
                a.get("from").asString,
                a.get("to").asString,
                a.get("kind").asString,
            )
        }

        val opts = LoaderOptions.create(false, false, true)
        val loader = MetaDataLoader(opts, MetaDataLoader.SUBTYPE_MANUAL, "places-ktx-test")
        loader.init()
        loader.load(listOf(InMemoryStringSource(modelJson, "model.json", MetaDataSource.MetaDataFormat.JSON)))
        assertEquals(emptyList<Any>(), loader.errors)

        val actual = screenMap(loader.root)
        assertEquals(expectedPlaces, actual.places())
        assertEquals(expectedArrows, actual.arrows())
        assertEquals(actual, loader.root.screenMap())
        Proof.proveCase("screen-map-conformance/expected")
    }
}

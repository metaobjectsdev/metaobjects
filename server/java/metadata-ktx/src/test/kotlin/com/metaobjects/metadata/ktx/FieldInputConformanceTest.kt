package com.metaobjects.metadata.ktx

import com.google.gson.JsonParser
import com.metaobjects.field.InputMode
import com.metaobjects.loader.FileSource
import com.metaobjects.loader.LoaderOptions
import com.metaobjects.loader.MetaDataLoader
import com.metaobjects.`object`.MetaObject
import kotlin.test.Test
import kotlin.test.assertEquals
import java.nio.file.Files
import java.nio.file.Path
import com.metaobjects.testsupport.Proof

/** Cross-port corpus: `fixtures/field-input-conformance/` through the Kotlin facade. */
class FieldInputConformanceTest {

    private val corpus: Path =
        Path.of("..", "..", "..", "fixtures", "field-input-conformance").toAbsolutePath().normalize()

    @Test
    fun `takesInput matches expected corpus`() {
        val expected = JsonParser.parseString(Files.readString(corpus.resolve("expected.json"))).asJsonObject
        val loader = MetaDataLoader(
            LoaderOptions.create(false, false, true),
            MetaDataLoader.SUBTYPE_MANUAL,
            "field_input_conformance_ktx",
        )
        loader.init()
        loader.load(listOf(FileSource(corpus.resolve("model.json"))))
        val root = loader.root

        for (e in expected.getAsJsonArray("cases")) {
            val row = e.asJsonObject
            val objName = row.get("object").asString
            val fieldName = row.get("field").asString
            val obj = root.getChildren(MetaObject::class.java).first { it.shortName == objName }
            val field = obj.getMetaField(fieldName)
            val label = "$objName.$fieldName"
            assertEquals(row.get("create").asBoolean, takesInput(field, InputMode.CREATE), "$label create")
            assertEquals(row.get("update").asBoolean, takesInput(field, InputMode.UPDATE), "$label update")
            assertEquals(row.get("create").asBoolean, field.takesInput(InputMode.CREATE, obj), "$label create (ext)")
            assertEquals(row.get("update").asBoolean, field.takesInput(InputMode.UPDATE, obj), "$label update (ext)")
        }
        Proof.proveCase("field-input-conformance/expected")
    }
}

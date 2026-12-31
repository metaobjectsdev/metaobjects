package com.metaobjects.metadata.ktx

import com.metaobjects.MetaData
import com.metaobjects.MetaDataException
import com.metaobjects.`object`.MetaObject
import com.metaobjects.field.StringField
import com.metaobjects.io.json.CanonicalJsonSerializer
import com.metaobjects.layout.MetaLayout
import com.metaobjects.loader.LoaderOptions
import com.metaobjects.registry.MetaDataRegistry
import com.metaobjects.registry.MetaDataTypeProvider
import com.metaobjects.requirement.FunctionalRequirement
import com.metaobjects.source.JsonSource
import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.nio.file.Path
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue
import com.metaobjects.testsupport.Proof

/**
 * A project's own vocabulary, written in Kotlin and passed to the metadata-ktx loader as
 * `providers = listOf(...)`. Runs the two shared `provider-custom-vocabulary-*` conformance
 * fixtures: loaded with the provider the input matches `expected.json`; loaded without it the
 * strict load refuses it with the expected codes, in order, at the expected JSON paths.
 */
class ProviderVocabularyTest {

    /** The project's own layout subtype. */
    class PickerLayout(name: String) : MetaLayout("picker", name)

    /** `layout.picker` + `field.string` gains `@searchable` / `@valueLabels`. */
    class ContactVocabulary : MetaDataTypeProvider {
        override fun getProviderId() = "example-custom-vocabulary"

        // The Java port's real provider ids; the cross-port alias "metaobjects-core-types" is
        // not a Java provider id.
        override fun getDependencies() = arrayOf("field-types", "layout-types")

        override fun registerTypes(registry: MetaDataRegistry) {
            registry.registerType(PickerLayout::class.java) { def ->
                def.type("layout").subType("picker").inheritsFrom("layout", "base")
                def.optionalAttributeWithConstraints("displayField").ofType("string").asSingle()
                def.optionalAttributeWithConstraints("optionNotes").ofType("properties").asSingle()
            }
            registry.extendType(StringField::class.java) { def ->
                def.optionalAttributeWithConstraints("searchable").ofType("boolean").asSingle()
                def.optionalAttributeWithConstraints("valueLabels").ofType("string").asArray()
            }
        }
    }

    /** A project's own root type; the registry builds it with (type, subType, name). */
    class ConstantNode(type: String, subType: String, name: String) : MetaData(type, subType, name)

    /** `constant.number`, and a checked link to it from a requirement, declared in code. */
    class ConstantVocabulary : MetaDataTypeProvider {
        override fun getProviderId() = "project-constants"

        override fun getDependencies() = arrayOf("core-types", "requirement-types")

        override fun registerTypes(registry: MetaDataRegistry) {
            registry.registerType(ConstantNode::class.java) { def ->
                def.type("constant").subType("number").description("A named number.")
                def.optionalAttributeWithConstraints("amount").ofType("string").asSingle()
            }
            registry.extendStructuralChild("metadata", "root", "constant", "*")
            registry.extendType(FunctionalRequirement::class.java) { def ->
                def.optionalAttributeWithConstraints("usesConstant").ofType("string")
                    .references("constant").asSingle()
            }
        }
    }

    private fun loadLinked(link: String) = loadString(
        "linked",
        """{ "metadata.root": { "package": "acme", "children": [
          { "constant.number": { "name": "MaxLength", "@amount": "200" } },
          { "object.value": { "name": "Note", "children": [ { "field.string": { "name": "text" } } ] } },
          { "requirement.functional": { "name": "NotesAreShort", "@level": 1, "@status": "planned",
            "@statement": "A note is short.", "@counterexample": "A note of 201 letters is saved.",
            "@usesConstant": "$link" } }
        ] } }""",
        opts = strict(), providers = listOf(ConstantVocabulary()),
    )

    /** The code of the refusal: a failed reference check fails the load with it as the cause. */
    private fun refusal(link: String): String =
        (assertFailsWith<MetaDataException> { loadLinked(link) }.cause as MetaDataException).codeName.get()

    @Test fun `a link declared in code accepts its target and refuses a missing or wrong-kind one`() {
        assertTrue(loadLinked("MaxLength").errors.isEmpty())
        assertEquals("ERR_REF_UNRESOLVED", refusal("MaxLenght"))
        assertEquals("ERR_REF_WRONG_KIND", refusal("Note"))
    }

    private fun fixtures(): Path {
        var p: Path? = Path.of(System.getProperty("user.dir")).toAbsolutePath()
        while (p != null && !Files.exists(p.resolve("fixtures/conformance"))) p = p.parent
        assertTrue(p != null, "could not locate fixtures/conformance from user.dir")
        return p!!.resolve("fixtures/conformance")
    }

    private fun read(p: Path) = String(Files.readAllBytes(p), StandardCharsets.UTF_8)

    private val strict = { LoaderOptions.create(false, false, true) }

    @Test fun `success fixture loads with providers and matches the canonical output`() {
        val dir = fixtures().resolve("provider-custom-vocabulary-success")
        val loader = loadString(
            "examples", read(dir.resolve("input/meta.contacts.json")),
            opts = strict(), providers = listOf(ContactVocabulary()),
        )
        assertTrue(loader.errors.isEmpty(), "unexpected errors: ${loader.errors}")
        assertEquals(
            read(dir.resolve("expected.json")).trim(),
            CanonicalJsonSerializer.canonicalSerialize(loader.root).trim(),
        )
        Proof.proveCase("conformance/provider-custom-vocabulary-success")
    }

    @Test fun `missing-provider fixture is refused with the expected codes in order`() {
        val dir = fixtures().resolve("provider-custom-vocabulary-missing-provider-fails")
        val loader = loadString("examples", read(dir.resolve("input/meta.contacts.json")), opts = strict())
        val got = loader.errors.map {
            it.code.get().name to (it.envelope.get() as JsonSource).jsonPath()
        }
        val base = "\$['metadata.root'].children[0]['object.value'].children"
        assertEquals(
            listOf(
                "ERR_UNKNOWN_SUBTYPE" to "$base[2]['layout.picker']",
                "ERR_UNKNOWN_ATTR" to "$base[0]['field.string']",
                "ERR_UNKNOWN_ATTR" to "$base[1]['field.string']",
            ),
            got,
        )
        Proof.proveCase("conformance/provider-custom-vocabulary-missing-provider-fails")
    }

    @Test fun `no providers leaves the default registry in place`() {
        val loader = loadString("x", """{ "metadata.root": { "package": "acme", "children": [] } }""")
        assertTrue(loader.typeRegistry.isSealed)
    }

    @Test fun `declared map settings refuse nested objects and free properties keep structured values`() {
        fun unwrap(ex: MetaDataException): MetaDataException =
            if (ex.code.isPresent) ex else (ex.cause as? MetaDataException) ?: ex

        val coreEx = unwrap(assertFailsWith<MetaDataException> {
            loadString(
                "coreMapObj",
                """{ "metadata.root": { "package": "acme", "children": [
                  { "object.value": { "name": "Ticket", "children": [
                    { "field.enum": { "name": "status", "@values": ["OPEN", "CLOSED"],
                      "@enumDoc": { "OPEN": { "summary": "Active" }, "CLOSED": "Done" } } }
                  ] } }
                ] } }""",
                opts = strict(),
            )
        })
        assertEquals("ERR_BAD_ATTR_VALUE", coreEx.code.get().name)
        assertTrue(coreEx.message!!.contains("cannot be an object"))

        val providerEx = unwrap(assertFailsWith<MetaDataException> {
            loadString(
                "providerMapObj",
                """{ "metadata.root": { "package": "examples", "children": [
                  { "object.value": { "name": "Contact", "children": [
                    { "field.string": { "name": "name" } },
                    { "layout.picker": { "name": "contactPicker", "@displayField": "name",
                      "@optionNotes": { "active": { "tone": "calm" } } } }
                  ] } }
                ] } }""",
                opts = strict(),
                providers = listOf(ContactVocabulary()),
            )
        })
        assertEquals("ERR_BAD_ATTR_VALUE", providerEx.code.get().name)
        assertTrue(providerEx.message!!.contains("cannot be an object"))

        val bagLoader = loadString(
            "freeBag",
            """{ "metadata.root": { "package": "acme", "children": [
              { "object.value": { "name": "Widget", "children": [
                { "attr.properties": { "name": "settings",
                  "value": { "tags": ["a", "b"], "nested": { "k": "v" }, "retries": 3 } } }
              ] } }
            ] } }""",
            opts = strict(),
        )
        assertTrue(bagLoader.errors.isEmpty())
        val settings = bagLoader.root.getChild("acme::Widget", MetaObject::class.java)
            .getMetaAttr("settings").value as Map<*, *>
        assertEquals(listOf("a", "b"), settings["tags"])
        assertEquals(mapOf("k" to "v"), settings["nested"])
        assertEquals(3L, settings["retries"])
    }
}

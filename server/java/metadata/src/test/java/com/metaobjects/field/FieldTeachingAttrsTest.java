package com.metaobjects.field;

import com.metaobjects.attr.PropertiesAttribute;
import com.metaobjects.registry.SharedRegistryTestBase;
import org.junit.BeforeClass;
import org.junit.Test;

import java.util.Properties;

import static org.junit.Assert.*;

/**
 * Tests for the FR-010 teaching attributes on {@code field.base} and {@code field.enum}.
 *
 * <p>Registered in this task (FR-010 Plan 3, Task 1):
 * <ul>
 *   <li>{@link MetaField#ATTR_EXAMPLE} — optional string on any field subtype</li>
 *   <li>{@link MetaField#ATTR_INSTRUCTION} — optional string on any field subtype</li>
 *   <li>{@link EnumField#ATTR_ENUM_DOC} — optional properties (per-member description map)
 *       on {@code field.enum}</li>
 * </ul>
 */
public class FieldTeachingAttrsTest extends SharedRegistryTestBase {

    @BeforeClass
    public static void registerFieldTypes() {
        // Ensure EnumField and PropertiesAttribute are registered (idempotent).
        try {
            new EnumField("_boot_enum");
            new PropertiesAttribute("_boot_props");
        } catch (Exception ignored) {
            // Already registered — acceptable.
        }
    }

    // -----------------------------------------------------------------------
    // Constants
    // -----------------------------------------------------------------------

    @Test
    public void attrExampleConstantHasExpectedValue() {
        assertEquals("ATTR_EXAMPLE constant must equal \"example\"",
            "example", MetaField.ATTR_EXAMPLE);
    }

    @Test
    public void attrInstructionConstantHasExpectedValue() {
        assertEquals("ATTR_INSTRUCTION constant must equal \"instruction\"",
            "instruction", MetaField.ATTR_INSTRUCTION);
    }

    @Test
    public void attrEnumDocConstantHasExpectedValue() {
        assertEquals("ATTR_ENUM_DOC constant must equal \"enumDoc\"",
            "enumDoc", EnumField.ATTR_ENUM_DOC);
    }

    // -----------------------------------------------------------------------
    // @example and @instruction on a concrete field (StringField)
    // -----------------------------------------------------------------------

    @Test
    public void exampleAttrAbsentByDefault() {
        com.metaobjects.field.StringField field = new com.metaobjects.field.StringField("email");
        assertFalse("@example must not be present on a freshly-constructed field",
            field.hasMetaAttr(MetaField.ATTR_EXAMPLE, false));
    }

    @Test
    public void instructionAttrAbsentByDefault() {
        com.metaobjects.field.StringField field = new com.metaobjects.field.StringField("email");
        assertFalse("@instruction must not be present on a freshly-constructed field",
            field.hasMetaAttr(MetaField.ATTR_INSTRUCTION, false));
    }

    // -----------------------------------------------------------------------
    // @enumDoc round-trip on EnumField — mirrors EnumFieldEnumAliasTest idiom
    // -----------------------------------------------------------------------

    /**
     * An {@link EnumField} that carries a {@link PropertiesAttribute} named
     * {@code enumDoc} must round-trip the map through
     * {@code getMetaAttr(EnumField.ATTR_ENUM_DOC).getValue()}.
     *
     * <p>Construction idiom mirrors {@code EnumFieldEnumAliasTest#enumAliasAttributeRoundTrips}.</p>
     */
    @Test
    public void enumDocAttributeRoundTrips() {
        // Build the field
        EnumField field = new EnumField("priority");

        // Attach @values (required for a well-formed EnumField)
        com.metaobjects.attr.StringAttribute valuesAttr =
            new com.metaobjects.attr.StringAttribute(EnumField.ATTR_VALUES);
        valuesAttr.setArray(true);
        valuesAttr.setValueAsString("LOW,MEDIUM,HIGH");
        field.addMetaAttr(valuesAttr);

        // Build the @enumDoc properties attribute
        Properties docs = new Properties();
        docs.setProperty("LOW",    "Lower-priority task; can wait.");
        docs.setProperty("MEDIUM", "Normal-priority task.");
        docs.setProperty("HIGH",   "Urgent; address immediately.");

        PropertiesAttribute docAttr = new PropertiesAttribute(EnumField.ATTR_ENUM_DOC);
        docAttr.setValueAsObject(docs);
        field.addMetaAttr(docAttr);

        // Retrieve and verify
        com.metaobjects.MetaData retrieved = field.getMetaAttr(EnumField.ATTR_ENUM_DOC);
        assertNotNull("@enumDoc attribute must be retrievable", retrieved);

        Object rawValue = ((com.metaobjects.attr.MetaAttribute<?>) retrieved).getValue();
        assertNotNull("@enumDoc value must not be null", rawValue);
        assertTrue("@enumDoc value must be a Map instance",
            rawValue instanceof java.util.Map<?, ?>);

        java.util.Map<?, ?> roundTripped = (java.util.Map<?, ?>) rawValue;
        assertEquals("LOW should have the expected description",
            "Lower-priority task; can wait.", roundTripped.get("LOW"));
        assertEquals("HIGH should have the expected description",
            "Urgent; address immediately.", roundTripped.get("HIGH"));
    }

    /**
     * An {@link EnumField} without {@code @enumDoc} must not fail attribute lookup —
     * the attribute is optional.
     */
    @Test
    public void enumFieldWithoutEnumDocHasNoDocAttr() {
        EnumField field = new EnumField("status");

        com.metaobjects.attr.StringAttribute valuesAttr =
            new com.metaobjects.attr.StringAttribute(EnumField.ATTR_VALUES);
        valuesAttr.setArray(true);
        valuesAttr.setValueAsString("ACTIVE,INACTIVE");
        field.addMetaAttr(valuesAttr);

        // @enumDoc is optional — hasMetaAttr(name, false) should return false
        assertFalse("EnumField without @enumDoc must not report it as present",
            field.hasMetaAttr(EnumField.ATTR_ENUM_DOC, false));
    }

    // -----------------------------------------------------------------------
    // List values refused in declared properties attrs; allowed in undeclared bags
    // -----------------------------------------------------------------------

    private static com.metaobjects.loader.MetaDataLoader newStrictLoader(String name) {
        com.metaobjects.loader.MetaDataLoader loader = new com.metaobjects.loader.MetaDataLoader(
            com.metaobjects.loader.LoaderOptions.create(false, false, true),
            com.metaobjects.loader.MetaDataLoader.SUBTYPE_MANUAL, name);
        loader.init();
        return loader;
    }

    @Test
    public void declaredPropertiesAttrRefusesListValuesInlineChildOverlayAndYaml() {
        // 1. Inline JSON @enumDoc with a list
        String inlineJson = "{ \"metadata.root\": { \"package\": \"acme::ai\", \"children\": ["
            + " { \"object.value\": { \"name\": \"AnswerPayload\", \"children\": ["
            + "   { \"field.enum\": { \"name\": \"confidence\", \"@values\": [\"HIGH\", \"LOW\"],"
            + "     \"@enumDoc\": { \"HIGH\": [\"Directly supported.\", \"Verified.\"], \"LOW\": \"A guess.\" } } }"
            + " ] } } ] } }";
        try {
            newStrictLoader("listInline").load(java.util.List.of(
                new com.metaobjects.loader.InMemoryStringSource(
                    inlineJson, "meta.ai.json", com.metaobjects.loader.MetaDataSource.MetaDataFormat.JSON)));
            fail("expected ERR_BAD_ATTR_VALUE for list in @enumDoc");
        } catch (com.metaobjects.MetaDataException ex) {
            assertEquals(com.metaobjects.ErrorCode.ERR_BAD_ATTR_VALUE, ex.getCode().orElse(null));
            assertTrue(ex.getMessage().contains("field.enum 'confidence'"));
            assertTrue(ex.getMessage().contains("@enumDoc"));
            assertTrue(ex.getMessage().contains("'HIGH'"));
            assertTrue(ex.getMessage().contains("single text, number or true/false"));
        }

        // 2. Explicit attr.properties child for declared @enumAlias with a list
        String childJson = "{ \"metadata.root\": { \"package\": \"acme::ai\", \"children\": ["
            + " { \"object.value\": { \"name\": \"AnswerPayload\", \"children\": ["
            + "   { \"field.enum\": { \"name\": \"confidence\", \"@values\": [\"HIGH\", \"LOW\"], \"children\": ["
            + "     { \"attr.properties\": { \"name\": \"enumAlias\", \"value\": { \"hi\": [\"HIGH\", \"VERY_HIGH\"] } } }"
            + "   ] } }"
            + " ] } } ] } }";
        try {
            newStrictLoader("listChild").load(java.util.List.of(
                new com.metaobjects.loader.InMemoryStringSource(
                    childJson, "meta.ai.json", com.metaobjects.loader.MetaDataSource.MetaDataFormat.JSON)));
            fail("expected ERR_BAD_ATTR_VALUE for list in attr.properties child enumAlias");
        } catch (com.metaobjects.MetaDataException ex) {
            assertEquals(com.metaobjects.ErrorCode.ERR_BAD_ATTR_VALUE, ex.getCode().orElse(null));
            assertTrue(ex.getMessage().contains("@enumAlias"));
            assertTrue(ex.getMessage().contains("'hi'"));
            assertTrue(ex.getMessage().contains("single text, number or true/false"));
        }

        // 3. @stringValueMap with a list
        String svmJson = "{ \"metadata.root\": { \"package\": \"acme::ai\", \"children\": ["
            + " { \"object.value\": { \"name\": \"AnswerPayload\", \"children\": ["
            + "   { \"field.enum\": { \"name\": \"confidence\", \"@values\": [\"HIGH\", \"LOW\"],"
            + "     \"@stringValueMap\": { \"HIGH\": [\"hi\"], \"LOW\": \"lo\" } } }"
            + " ] } } ] } }";
        try {
            newStrictLoader("listSvm").load(java.util.List.of(
                new com.metaobjects.loader.InMemoryStringSource(
                    svmJson, "meta.ai.json", com.metaobjects.loader.MetaDataSource.MetaDataFormat.JSON)));
            fail("expected ERR_BAD_ATTR_VALUE for list in @stringValueMap");
        } catch (com.metaobjects.MetaDataException ex) {
            assertEquals(com.metaobjects.ErrorCode.ERR_BAD_ATTR_VALUE, ex.getCode().orElse(null));
            assertTrue(ex.getMessage().contains("@stringValueMap"));
            assertTrue(ex.getMessage().contains("'HIGH'"));
        }

        // 4. Overlay file adding @enumDoc with a list
        String baseJson = "{ \"metadata.root\": { \"package\": \"acme::ai\", \"children\": ["
            + " { \"object.value\": { \"name\": \"AnswerPayload\", \"children\": ["
            + "   { \"field.enum\": { \"name\": \"confidence\", \"@values\": [\"HIGH\", \"LOW\"] } }"
            + " ] } } ] } }";
        String overlayJson = "{ \"metadata.root\": { \"package\": \"acme::ai\", \"children\": ["
            + " { \"object.value\": { \"name\": \"AnswerPayload\", \"overlay\": true, \"children\": ["
            + "   { \"field.enum\": { \"name\": \"confidence\", \"overlay\": true, \"@enumDoc\": { \"HIGH\": [\"a\", \"b\"] } } }"
            + " ] } } ] } }";
        com.metaobjects.loader.MetaDataLoader overlayLoader = newStrictLoader("listOverlay");
        overlayLoader.load(java.util.List.of(
            new com.metaobjects.loader.InMemoryStringSource(
                baseJson, "meta.base.json", com.metaobjects.loader.MetaDataSource.MetaDataFormat.JSON),
            new com.metaobjects.loader.InMemoryStringSource(
                overlayJson, "meta.overlay.json", com.metaobjects.loader.MetaDataSource.MetaDataFormat.JSON)));
        assertEquals(1, overlayLoader.getErrors().size());
        assertEquals(com.metaobjects.ErrorCode.ERR_BAD_ATTR_VALUE, overlayLoader.getErrors().get(0).getCode().orElse(null));
        assertTrue(overlayLoader.getErrors().get(0).getMessage().contains("'HIGH'"));

        // 5. YAML inline enumDoc with a list
        String yaml = String.join("\n",
            "metadata:",
            "  package: acme::ai",
            "  children:",
            "    - object.value:",
            "        name: AnswerPayload",
            "        children:",
            "          - field.enum:",
            "              name: confidence",
            "              values: [HIGH, LOW]",
            "              enumDoc:",
            "                HIGH: [a, b]",
            "                LOW: A guess.");
        try {
            newStrictLoader("listYaml").load(java.util.List.of(
                new com.metaobjects.loader.InMemoryStringSource(
                    yaml, "meta.ai.yaml", com.metaobjects.loader.MetaDataSource.MetaDataFormat.YAML)));
            fail("expected ERR_BAD_ATTR_VALUE for list in YAML enumDoc");
        } catch (com.metaobjects.MetaDataException ex) {
            assertEquals(com.metaobjects.ErrorCode.ERR_BAD_ATTR_VALUE, ex.getCode().orElse(null));
            assertTrue(ex.getMessage().contains("field.enum 'confidence'"));
            assertTrue(ex.getMessage().contains("@enumDoc"));
            assertTrue(ex.getMessage().contains("'HIGH'"));
        }

        // 6. Undeclared attr.properties bag stays free-form and loads without error
        String bagJson = "{ \"metadata.root\": { \"package\": \"acme::ai\", \"children\": ["
            + " { \"object.value\": { \"name\": \"Cli\", \"children\": ["
            + "   { \"attr.properties\": { \"name\": \"cli\", \"value\": { \"bin\": \"tool\", \"refused\": [\"add\", \"rm\"] } } }"
            + " ] } } ] } }";
        com.metaobjects.loader.MetaDataLoader bagLoader = newStrictLoader("freeFormBag");
        bagLoader.load(java.util.List.of(
            new com.metaobjects.loader.InMemoryStringSource(
                bagJson, "meta.cli.json", com.metaobjects.loader.MetaDataSource.MetaDataFormat.JSON)));
        assertTrue(bagLoader.getErrors().isEmpty());
    }

    @Test
    public void declaredPropertiesAttrRefusesObjectValuesInlineChildOverlayAndYaml() {
        // 1. Inline JSON @enumDoc with a nested object
        String inlineJson = "{ \"metadata.root\": { \"package\": \"acme::ai\", \"children\": ["
            + " { \"object.value\": { \"name\": \"AnswerPayload\", \"children\": ["
            + "   { \"field.enum\": { \"name\": \"confidence\", \"@values\": [\"HIGH\", \"LOW\"],"
            + "     \"@enumDoc\": { \"HIGH\": { \"short\": \"Direct\", \"detail\": \"Verified.\" }, \"LOW\": \"A guess.\" } } }"
            + " ] } } ] } }";
        try {
            newStrictLoader("objInline").load(java.util.List.of(
                new com.metaobjects.loader.InMemoryStringSource(
                    inlineJson, "meta.ai.json", com.metaobjects.loader.MetaDataSource.MetaDataFormat.JSON)));
            fail("expected ERR_BAD_ATTR_VALUE for nested object in @enumDoc");
        } catch (com.metaobjects.MetaDataException ex) {
            assertEquals(com.metaobjects.ErrorCode.ERR_BAD_ATTR_VALUE, ex.getCode().orElse(null));
            assertTrue(ex.getMessage().contains("field.enum 'confidence'"));
            assertTrue(ex.getMessage().contains("@enumDoc"));
            assertTrue(ex.getMessage().contains("'HIGH'"));
            assertTrue(ex.getMessage().contains("cannot be an object"));
            assertTrue(ex.getMessage().contains("single text, number or true/false"));
        }

        // 2. Explicit attr.properties child for declared @enumAlias with a nested object
        String childJson = "{ \"metadata.root\": { \"package\": \"acme::ai\", \"children\": ["
            + " { \"object.value\": { \"name\": \"AnswerPayload\", \"children\": ["
            + "   { \"field.enum\": { \"name\": \"confidence\", \"@values\": [\"HIGH\", \"LOW\"], \"children\": ["
            + "     { \"attr.properties\": { \"name\": \"enumAlias\", \"value\": { \"hi\": { \"target\": \"HIGH\" } } } }"
            + "   ] } }"
            + " ] } } ] } }";
        try {
            newStrictLoader("objChild").load(java.util.List.of(
                new com.metaobjects.loader.InMemoryStringSource(
                    childJson, "meta.ai.json", com.metaobjects.loader.MetaDataSource.MetaDataFormat.JSON)));
            fail("expected ERR_BAD_ATTR_VALUE for nested object in attr.properties child enumAlias");
        } catch (com.metaobjects.MetaDataException ex) {
            assertEquals(com.metaobjects.ErrorCode.ERR_BAD_ATTR_VALUE, ex.getCode().orElse(null));
            assertTrue(ex.getMessage().contains("@enumAlias"));
            assertTrue(ex.getMessage().contains("'hi'"));
            assertTrue(ex.getMessage().contains("cannot be an object"));
        }

        // 3. @stringValueMap with a nested object
        String svmJson = "{ \"metadata.root\": { \"package\": \"acme::ai\", \"children\": ["
            + " { \"object.value\": { \"name\": \"AnswerPayload\", \"children\": ["
            + "   { \"field.enum\": { \"name\": \"confidence\", \"@values\": [\"HIGH\", \"LOW\"],"
            + "     \"@stringValueMap\": { \"HIGH\": { \"db\": \"hi\" }, \"LOW\": \"lo\" } } }"
            + " ] } } ] } }";
        try {
            newStrictLoader("objSvm").load(java.util.List.of(
                new com.metaobjects.loader.InMemoryStringSource(
                    svmJson, "meta.ai.json", com.metaobjects.loader.MetaDataSource.MetaDataFormat.JSON)));
            fail("expected ERR_BAD_ATTR_VALUE for nested object in @stringValueMap");
        } catch (com.metaobjects.MetaDataException ex) {
            assertEquals(com.metaobjects.ErrorCode.ERR_BAD_ATTR_VALUE, ex.getCode().orElse(null));
            assertTrue(ex.getMessage().contains("@stringValueMap"));
            assertTrue(ex.getMessage().contains("'HIGH'"));
            assertTrue(ex.getMessage().contains("cannot be an object"));
        }

        // 4. Overlay file adding @enumDoc with a nested object
        String baseJson = "{ \"metadata.root\": { \"package\": \"acme::ai\", \"children\": ["
            + " { \"object.value\": { \"name\": \"AnswerPayload\", \"children\": ["
            + "   { \"field.enum\": { \"name\": \"confidence\", \"@values\": [\"HIGH\", \"LOW\"] } }"
            + " ] } } ] } }";
        String overlayJson = "{ \"metadata.root\": { \"package\": \"acme::ai\", \"children\": ["
            + " { \"object.value\": { \"name\": \"AnswerPayload\", \"overlay\": true, \"children\": ["
            + "   { \"field.enum\": { \"name\": \"confidence\", \"overlay\": true, \"@enumDoc\": { \"HIGH\": { \"summary\": \"Direct\" } } } }"
            + " ] } } ] } }";
        com.metaobjects.loader.MetaDataLoader overlayLoader = newStrictLoader("objOverlay");
        overlayLoader.load(java.util.List.of(
            new com.metaobjects.loader.InMemoryStringSource(
                baseJson, "meta.base.json", com.metaobjects.loader.MetaDataSource.MetaDataFormat.JSON),
            new com.metaobjects.loader.InMemoryStringSource(
                overlayJson, "meta.overlay.json", com.metaobjects.loader.MetaDataSource.MetaDataFormat.JSON)));
        assertEquals(1, overlayLoader.getErrors().size());
        assertEquals(com.metaobjects.ErrorCode.ERR_BAD_ATTR_VALUE, overlayLoader.getErrors().get(0).getCode().orElse(null));
        assertTrue(overlayLoader.getErrors().get(0).getMessage().contains("'HIGH'"));
        assertTrue(overlayLoader.getErrors().get(0).getMessage().contains("cannot be an object"));

        // 5. YAML inline enumDoc with a nested object
        String yaml = String.join("\n",
            "metadata:",
            "  package: acme::ai",
            "  children:",
            "    - object.value:",
            "        name: AnswerPayload",
            "        children:",
            "          - field.enum:",
            "              name: confidence",
            "              values: [HIGH, LOW]",
            "              enumDoc:",
            "                HIGH:",
            "                  summary: Direct",
            "                LOW: A guess.");
        try {
            newStrictLoader("objYaml").load(java.util.List.of(
                new com.metaobjects.loader.InMemoryStringSource(
                    yaml, "meta.ai.yaml", com.metaobjects.loader.MetaDataSource.MetaDataFormat.YAML)));
            fail("expected ERR_BAD_ATTR_VALUE for nested object in YAML enumDoc");
        } catch (com.metaobjects.MetaDataException ex) {
            assertEquals(com.metaobjects.ErrorCode.ERR_BAD_ATTR_VALUE, ex.getCode().orElse(null));
            assertTrue(ex.getMessage().contains("field.enum 'confidence'"));
            assertTrue(ex.getMessage().contains("@enumDoc"));
            assertTrue(ex.getMessage().contains("'HIGH'"));
            assertTrue(ex.getMessage().contains("cannot be an object"));
        }
    }

    @Test
    public void declaredPropertiesAttrRefusesNullValuesInlineChildOverlayAndYaml() {
        // 1. Inline JSON @enumDoc with null
        String inlineJson = "{ \"metadata.root\": { \"package\": \"acme::ai\", \"children\": ["
            + " { \"object.value\": { \"name\": \"AnswerPayload\", \"children\": ["
            + "   { \"field.enum\": { \"name\": \"confidence\", \"@values\": [\"HIGH\", \"LOW\"],"
            + "     \"@enumDoc\": { \"HIGH\": \"Direct.\", \"LOW\": null } } }"
            + " ] } } ] } }";
        try {
            newStrictLoader("nullInline").load(java.util.List.of(
                new com.metaobjects.loader.InMemoryStringSource(
                    inlineJson, "meta.ai.json", com.metaobjects.loader.MetaDataSource.MetaDataFormat.JSON)));
            fail("expected ERR_BAD_ATTR_VALUE for null in @enumDoc");
        } catch (com.metaobjects.MetaDataException ex) {
            assertEquals(com.metaobjects.ErrorCode.ERR_BAD_ATTR_VALUE, ex.getCode().orElse(null));
            assertTrue(ex.getMessage().contains("field.enum 'confidence'"));
            assertTrue(ex.getMessage().contains("@enumDoc"));
            assertTrue(ex.getMessage().contains("'LOW'"));
            assertTrue(ex.getMessage().contains("cannot be empty (null)"));
            assertTrue(ex.getMessage().contains("single text, number or true/false"));
        }

        // 2. Explicit attr.properties child for declared @enumAlias with null
        String childJson = "{ \"metadata.root\": { \"package\": \"acme::ai\", \"children\": ["
            + " { \"object.value\": { \"name\": \"AnswerPayload\", \"children\": ["
            + "   { \"field.enum\": { \"name\": \"confidence\", \"@values\": [\"HIGH\", \"LOW\"], \"children\": ["
            + "     { \"attr.properties\": { \"name\": \"enumAlias\", \"value\": { \"hi\": null } } }"
            + "   ] } }"
            + " ] } } ] } }";
        try {
            newStrictLoader("nullChild").load(java.util.List.of(
                new com.metaobjects.loader.InMemoryStringSource(
                    childJson, "meta.ai.json", com.metaobjects.loader.MetaDataSource.MetaDataFormat.JSON)));
            fail("expected ERR_BAD_ATTR_VALUE for null in attr.properties child enumAlias");
        } catch (com.metaobjects.MetaDataException ex) {
            assertEquals(com.metaobjects.ErrorCode.ERR_BAD_ATTR_VALUE, ex.getCode().orElse(null));
            assertTrue(ex.getMessage().contains("@enumAlias"));
            assertTrue(ex.getMessage().contains("'hi'"));
            assertTrue(ex.getMessage().contains("cannot be empty (null)"));
        }

        // 3. @stringValueMap with null
        String svmJson = "{ \"metadata.root\": { \"package\": \"acme::ai\", \"children\": ["
            + " { \"object.value\": { \"name\": \"AnswerPayload\", \"children\": ["
            + "   { \"field.enum\": { \"name\": \"confidence\", \"@values\": [\"HIGH\", \"LOW\"],"
            + "     \"@stringValueMap\": { \"HIGH\": \"hi\", \"LOW\": null } } }"
            + " ] } } ] } }";
        try {
            newStrictLoader("nullSvm").load(java.util.List.of(
                new com.metaobjects.loader.InMemoryStringSource(
                    svmJson, "meta.ai.json", com.metaobjects.loader.MetaDataSource.MetaDataFormat.JSON)));
            fail("expected ERR_BAD_ATTR_VALUE for null in @stringValueMap");
        } catch (com.metaobjects.MetaDataException ex) {
            assertEquals(com.metaobjects.ErrorCode.ERR_BAD_ATTR_VALUE, ex.getCode().orElse(null));
            assertTrue(ex.getMessage().contains("@stringValueMap"));
            assertTrue(ex.getMessage().contains("'LOW'"));
            assertTrue(ex.getMessage().contains("cannot be empty (null)"));
        }

        // 4. Overlay file adding @enumDoc with null
        String baseJson = "{ \"metadata.root\": { \"package\": \"acme::ai\", \"children\": ["
            + " { \"object.value\": { \"name\": \"AnswerPayload\", \"children\": ["
            + "   { \"field.enum\": { \"name\": \"confidence\", \"@values\": [\"HIGH\", \"LOW\"] } }"
            + " ] } } ] } }";
        String overlayJson = "{ \"metadata.root\": { \"package\": \"acme::ai\", \"children\": ["
            + " { \"object.value\": { \"name\": \"AnswerPayload\", \"overlay\": true, \"children\": ["
            + "   { \"field.enum\": { \"name\": \"confidence\", \"overlay\": true, \"@enumDoc\": { \"LOW\": null } } }"
            + " ] } } ] } }";
        com.metaobjects.loader.MetaDataLoader overlayLoader = newStrictLoader("nullOverlay");
        overlayLoader.load(java.util.List.of(
            new com.metaobjects.loader.InMemoryStringSource(
                baseJson, "meta.base.json", com.metaobjects.loader.MetaDataSource.MetaDataFormat.JSON),
            new com.metaobjects.loader.InMemoryStringSource(
                overlayJson, "meta.overlay.json", com.metaobjects.loader.MetaDataSource.MetaDataFormat.JSON)));
        assertEquals(1, overlayLoader.getErrors().size());
        assertEquals(com.metaobjects.ErrorCode.ERR_BAD_ATTR_VALUE, overlayLoader.getErrors().get(0).getCode().orElse(null));
        assertTrue(overlayLoader.getErrors().get(0).getMessage().contains("'LOW'"));
        assertTrue(overlayLoader.getErrors().get(0).getMessage().contains("cannot be empty (null)"));

        // 5. YAML inline enumDoc with null
        String yaml = String.join("\n",
            "metadata:",
            "  package: acme::ai",
            "  children:",
            "    - object.value:",
            "        name: AnswerPayload",
            "        children:",
            "          - field.enum:",
            "              name: confidence",
            "              values: [HIGH, LOW]",
            "              enumDoc:",
            "                HIGH: Direct.",
            "                LOW: null");
        try {
            newStrictLoader("nullYaml").load(java.util.List.of(
                new com.metaobjects.loader.InMemoryStringSource(
                    yaml, "meta.ai.yaml", com.metaobjects.loader.MetaDataSource.MetaDataFormat.YAML)));
            fail("expected ERR_BAD_ATTR_VALUE for null in YAML enumDoc");
        } catch (com.metaobjects.MetaDataException ex) {
            assertEquals(com.metaobjects.ErrorCode.ERR_BAD_ATTR_VALUE, ex.getCode().orElse(null));
            assertTrue(ex.getMessage().contains("field.enum 'confidence'"));
            assertTrue(ex.getMessage().contains("@enumDoc"));
            assertTrue(ex.getMessage().contains("'LOW'"));
            assertTrue(ex.getMessage().contains("cannot be empty (null)"));
        }
    }

    @Test
    public void freePropertiesBagPreservesListObjectAndNumberAcrossLoadWriteLoadRoundTrip() {
        String bagJson = "{ \"metadata.root\": { \"package\": \"acme::ai\", \"children\": ["
            + " { \"object.value\": { \"name\": \"ToolSpec\", \"children\": ["
            + "   { \"attr.properties\": { \"name\": \"settings\", \"value\": {"
            + "     \"tags\": [\"alpha\", \"beta\"],"
            + "     \"nested\": { \"zeta\": 2, \"alpha\": 1, \"flags\": [true, false] },"
            + "     \"retries\": 3,"
            + "     \"ratio\": 1.5,"
            + "     \"enabled\": true,"
            + "     \"label\": \"demo\","
            + "     \"nothing\": null"
            + "   } } }"
            + " ] } } ] } }";

        com.metaobjects.loader.MetaDataLoader first = newStrictLoader("bagRoundTrip1");
        first.load(java.util.List.of(
            new com.metaobjects.loader.InMemoryStringSource(
                bagJson, "meta.bag.json", com.metaobjects.loader.MetaDataSource.MetaDataFormat.JSON)));
        assertTrue(first.getErrors().isEmpty());

        java.util.Map<?, ?> loaded = (java.util.Map<?, ?>) first.getRoot()
            .getChild("acme::ai::ToolSpec", com.metaobjects.object.MetaObject.class)
            .getMetaAttr("settings").getValue();
        assertBagShape(loaded);

        String written = com.metaobjects.io.json.CanonicalJsonSerializer.canonicalSerialize(first.getRoot());

        com.metaobjects.loader.MetaDataLoader second = newStrictLoader("bagRoundTrip2");
        second.load(java.util.List.of(
            new com.metaobjects.loader.InMemoryStringSource(
                written, "meta.bag.roundtrip.json", com.metaobjects.loader.MetaDataSource.MetaDataFormat.JSON)));
        assertTrue(second.getErrors().isEmpty());

        java.util.Map<?, ?> reloaded = (java.util.Map<?, ?>) second.getRoot()
            .getChild("acme::ai::ToolSpec", com.metaobjects.object.MetaObject.class)
            .getMetaAttr("settings").getValue();
        assertBagShape(reloaded);
        assertEquals(written, com.metaobjects.io.json.CanonicalJsonSerializer.canonicalSerialize(second.getRoot()));
    }

    private static void assertBagShape(java.util.Map<?, ?> bag) {
        assertEquals(java.util.List.of("alpha", "beta"), bag.get("tags"));
        assertEquals(3L, bag.get("retries"));
        assertEquals(1.5d, bag.get("ratio"));
        assertEquals(Boolean.TRUE, bag.get("enabled"));
        assertEquals("demo", bag.get("label"));
        assertTrue(bag.containsKey("nothing"));
        assertNull(bag.get("nothing"));
        assertTrue(bag.get("nested") instanceof java.util.Map<?, ?>);
        java.util.Map<?, ?> nested = (java.util.Map<?, ?>) bag.get("nested");
        assertEquals(2L, nested.get("zeta"));
        assertEquals(1L, nested.get("alpha"));
        assertEquals(java.util.List.of(Boolean.TRUE, Boolean.FALSE), nested.get("flags"));
    }
}

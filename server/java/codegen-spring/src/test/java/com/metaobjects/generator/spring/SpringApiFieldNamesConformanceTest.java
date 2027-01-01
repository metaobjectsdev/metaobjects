package com.metaobjects.generator.spring;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.metaobjects.generator.GeneratorException;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.registry.SharedRegistryTestBase;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.net.URL;
import java.net.URLClassLoader;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import com.metaobjects.testsupport.Proof;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

/**
 * Java lane of {@code fixtures/api-field-names-conformance}: loads, generates, compiles,
 * checks database column names, round-trips JSON preserving original wire names, and refuses
 * post-escape member collisions naming both fields.
 */
public class SpringApiFieldNamesConformanceTest extends SharedRegistryTestBase {

    private static final ObjectMapper MAPPER = new ObjectMapper();
    private static final Path CORPUS =
        SpringTestFixtures.findCorpusRoot().getParent().resolve("api-field-names-conformance");

    @Rule
    public TemporaryFolder tempFolder = new TemporaryFolder();

    @Test
    public void loadsGeneratesCompilesAndRoundTripsOriginalWireNames() throws Exception {
        Path modelFile = CORPUS.resolve("model/meta.api-fields.json");
        MetaDataLoader loader = MetaDataLoader.fromUris("api-field-names", List.of(modelFile.toUri()));
        assertTrue("expected zero load errors, got: " + loader.getErrors(), loader.getErrors().isEmpty());

        Path srcDir = tempFolder.newFolder("src").toPath();
        Path classesDir = tempFolder.newFolder("classes").toPath();

        SpringValueObjectGenerator voGen = new SpringValueObjectGenerator();
        voGen.setArgs(Map.of("outputDir", srcDir.toString()));
        voGen.execute(loader);

        SpringDtoGenerator dtoGen = new SpringDtoGenerator();
        dtoGen.setArgs(Map.of("outputDir", srcDir.toString()));
        dtoGen.execute(loader);

        SpringNamesGenerator namesGen = new SpringNamesGenerator();
        namesGen.setArgs(Map.of("outputDir", srcDir.toString()));
        namesGen.execute(loader);

        SpringTestFixtures.compileGenerated(srcDir, classesDir);

        JsonNode payload = MAPPER.readTree(Files.readString(CORPUS.resolve("payload.json")));
        JsonNode itemJson = payload.get("Item");
        JsonNode recordJson = payload.get("Record");
        JsonNode expectedCols = payload.get("expectedColumns");

        try (URLClassLoader cl = new URLClassLoader(new URL[] { classesDir.toUri().toURL() }, getClass().getClassLoader())) {
            Class<?> itemClass = cl.loadClass("acme.api.Item");
            Object item = MAPPER.treeToValue(itemJson, itemClass);
            JsonNode itemRoundTrip = MAPPER.readTree(MAPPER.writeValueAsString(item));
            assertEquals("Item JSON round-trip must preserve original wire names and values", itemJson, itemRoundTrip);

            Class<?> recordDtoClass = cl.loadClass("acme.api.RecordDto");
            Object recordDto = MAPPER.treeToValue(recordJson, recordDtoClass);
            JsonNode recordRoundTrip = MAPPER.readTree(MAPPER.writeValueAsString(recordDto));
            assertEquals("RecordDto JSON round-trip must preserve original wire names and values", recordJson, recordRoundTrip);

            // Database columns stay as written.
            Class<?> recordNamesClass = cl.loadClass("acme.api.RecordNames");
            @SuppressWarnings("unchecked")
            Map<String, String> colsByField = (Map<String, String>) recordNamesClass.getField("COLUMNS_BY_FIELD").get(null);
            expectedCols.fields().forEachRemaining(e ->
                assertEquals("column for " + e.getKey(), e.getValue().asText(), colsByField.get(e.getKey())));
        }
        Proof.proveCase("api-field-names-conformance/payload");
    }

    @Test
    public void refusesPostEscapeMemberCollisionNamingBothFields() {
        Path collisionFile = CORPUS.resolve("collisions/class-escape-collision.json");
        MetaDataLoader loader = MetaDataLoader.fromUris("api-field-collision", List.of(collisionFile.toUri()));
        assertTrue("expected zero load errors", loader.getErrors().isEmpty());

        SpringValueObjectGenerator voGen = new SpringValueObjectGenerator();
        voGen.setArgs(Map.of("outputDir", tempFolder.getRoot().toPath().resolve("collision-out").toString()));
        GeneratorException ex = assertThrows(GeneratorException.class, () -> voGen.execute(loader));
        assertTrue("message must name 'class': " + ex.getMessage(), ex.getMessage().contains("\"class\""));
        assertTrue("message must name 'class_': " + ex.getMessage(), ex.getMessage().contains("\"class_\""));
        assertTrue("message must name colliding member: " + ex.getMessage(), ex.getMessage().contains("member \"class_\""));
        assertTrue("message must include outside-API guidance: " + ex.getMessage(),
            ex.getMessage().contains("Rename one if the names are yours. If they come from an outside API, rename one field in the model and set @jsonName on it to keep its JSON name."));
    }
}

package com.metaobjects.generator.spring;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.metaobjects.ErrorCode;
import com.metaobjects.MetaDataException;
import com.metaobjects.generator.Generator;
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
import java.util.Set;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

/**
 * Java lane of {@code fixtures/json-name-conformance} (ADR-0079): loads, generates, compiles,
 * reads and writes JSON with {@code @jsonName} keys ({@code content-type}, {@code @type},
 * resolved clashes, inherited {@code created_at}), checks database columns stay derived from
 * model field names, checks filter/sort allowlists use {@code @jsonName}, and verifies
 * duplicate JSON names fail at load with {@code ERR_JSON_NAME_COLLISION} naming both fields.
 */
public class SpringJsonNameConformanceTest extends SharedRegistryTestBase {

    private static final ObjectMapper MAPPER = new ObjectMapper();
    private static final Path CORPUS =
        SpringTestFixtures.findCorpusRoot().getParent().resolve("json-name-conformance");

    @Rule
    public TemporaryFolder tempFolder = new TemporaryFolder();

    @Test
    public void loadsGeneratesCompilesAndRoundTripsJsonNames() throws Exception {
        Path modelFile = CORPUS.resolve("model/meta.json-name.json");
        MetaDataLoader loader = MetaDataLoader.fromUris("json-name", List.of(modelFile.toUri()));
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

        SpringFilterAllowlistGenerator filterGen = new SpringFilterAllowlistGenerator();
        filterGen.setArgs(Map.of("outputDir", srcDir.toString()));
        filterGen.execute(loader);

        SpringTestFixtures.compileGenerated(srcDir, classesDir);

        JsonNode payload = MAPPER.readTree(Files.readString(CORPUS.resolve("payload.json")));
        JsonNode envJson = payload.get("ApiEnvelope");
        JsonNode recJson = payload.get("ApiRecord");
        JsonNode expectedCols = payload.get("expectedColumns");

        try (URLClassLoader cl = new URLClassLoader(new URL[] { classesDir.toUri().toURL() }, getClass().getClassLoader())) {
            Class<?> envClass = cl.loadClass("acme.jsonname.ApiEnvelope");
            Object env = MAPPER.treeToValue(envJson, envClass);
            JsonNode envRoundTrip = MAPPER.readTree(MAPPER.writeValueAsString(env));
            assertEquals("ApiEnvelope JSON round-trip must use @jsonName keys", envJson, envRoundTrip);

            Class<?> recDtoClass = cl.loadClass("acme.jsonname.ApiRecordDto");
            Object recDto = MAPPER.treeToValue(recJson, recDtoClass);
            JsonNode recRoundTrip = MAPPER.readTree(MAPPER.writeValueAsString(recDto));
            assertEquals("ApiRecordDto JSON round-trip must use @jsonName keys", recJson, recRoundTrip);

            // Database columns stay derived from model field names (or @column), never @jsonName.
            Class<?> recNamesClass = cl.loadClass("acme.jsonname.ApiRecordNames");
            @SuppressWarnings("unchecked")
            Map<String, String> colsByField = (Map<String, String>) recNamesClass.getField("COLUMNS_BY_FIELD").get(null);
            expectedCols.fields().forEachRemaining(e ->
                assertEquals("column for " + e.getKey(), e.getValue().asText(), colsByField.get(e.getKey())));

            // Filter and sort allowlists use @jsonName.
            Class<?> filterClass = cl.loadClass("acme.jsonname.ApiRecordFilterAllowlist");
            @SuppressWarnings("unchecked")
            Set<String> filterFields = (Set<String>) filterClass.getField("FIELDS").get(null);
            for (JsonNode f : payload.get("expectedFilterFields")) {
                assertTrue("missing filter field " + f.asText(), filterFields.contains(f.asText()));
            }
            Object rules = filterClass.getField("RULES").get(null);
            @SuppressWarnings("unchecked")
            Map<String, ?> sortMap = (Map<String, ?>) rules.getClass().getMethod("sorts").invoke(rules);
            for (JsonNode s : payload.get("expectedSortFields")) {
                assertTrue("missing sort field " + s.asText(), sortMap.containsKey(s.asText()));
            }
        }
    }

    /** {@code ?sort=} takes the JSON name, and a declared default order follows it. */
    @Test
    public void controllerSortsByJsonName() throws Exception {
        Path model = tempFolder.newFile("meta.sort.json").toPath();
        Files.writeString(model, """
            {"metadata.root": {"package": "acme::sortname", "children": [
              {"object.entity": {"name": "Doc", "children": [
                {"source.rdb": {"@table": "docs"}},
                {"field.long": {"name": "id", "@jsonName": "@id"}},
                {"field.string": {"name": "contentType", "@jsonName": "content-type", "@filterable": true,
                  "@sortable": true, "@sortableDefaultOrder": "desc"}},
                {"identity.primary": {"name": "pk", "@fields": ["id"], "@generation": "increment"}}
              ]}}
            ]}}
            """);
        MetaDataLoader loader = MetaDataLoader.fromUris("sort-name", List.of(model.toUri()));

        Path srcDir = tempFolder.newFolder("sort-src").toPath();
        Path classesDir = tempFolder.newFolder("sort-classes").toPath();
        for (Generator g : List.of(new SpringControllerGenerator(), new SpringDtoGenerator(),
                new SpringRepositoryGenerator(), new SpringFilterAllowlistGenerator())) {
            g.setArgs(Map.of("outputDir", srcDir.toString()));
            g.execute(loader);
        }
        SpringTestFixtures.compileGenerated(srcDir, classesDir);

        try (URLClassLoader cl = new URLClassLoader(new URL[] { classesDir.toUri().toURL() }, getClass().getClassLoader())) {
            var constant = cl.loadClass("acme.sortname.DocController").getDeclaredField("LIST_RULES");
            constant.setAccessible(true);
            Object rules = constant.get(null);
            Object sorts = rules.getClass().getMethod("sorts").invoke(rules);
            assertEquals(Map.of("@id", "asc", "content-type", "desc"), sorts);
        }
    }

    @Test
    public void rejectsDuplicateJsonNamesAtLoadNamingBothFields() {
        Path collisionFile = CORPUS.resolve("collisions/duplicate-json-name.json");
        RuntimeException thrown = assertThrows(RuntimeException.class, () ->
            MetaDataLoader.fromUris("json-name-collision", List.of(collisionFile.toUri())));
        Throwable cur = thrown;
        StringBuilder full = new StringBuilder();
        while (cur != null) {
            if (cur.getMessage() != null) full.append(cur.getMessage()).append('\n');
            cur = cur.getCause();
        }
        String msg = full.toString();
        assertTrue("expected ERR_JSON_NAME_COLLISION: " + msg,
            msg.contains(ErrorCode.ERR_JSON_NAME_COLLISION.name()));
        assertTrue("message must name 'code': " + msg, msg.contains("code"));
        assertTrue("message must name 'statusCode': " + msg, msg.contains("statusCode"));
    }
}

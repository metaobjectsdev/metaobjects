package com.metaobjects.generator.spring;

import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.datatype.jsr310.JavaTimeModule;
import com.metaobjects.ErrorCode;
import com.metaobjects.generator.Generator;
import com.metaobjects.generator.spring.runtime.FieldRule;
import com.metaobjects.generator.spring.runtime.ListMarker;
import com.metaobjects.generator.spring.runtime.ListQuery;
import com.metaobjects.generator.spring.runtime.ListQueryRules;
import com.metaobjects.generator.spring.runtime.PatchValidationException;
import com.metaobjects.generator.spring.runtime.ValidationIssues;
import com.metaobjects.generator.util.OperationWalk;
import com.metaobjects.generator.util.SecurityTestsWalk;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.object.MetaObject;
import com.metaobjects.object.extract.MetaObjectExtractor;
import com.metaobjects.registry.SharedRegistryTestBase;
import com.metaobjects.render.InMemoryProvider;
import com.metaobjects.render.Provider;
import com.metaobjects.render.extract.ExtractOptions;
import com.metaobjects.render.extract.ExtractionResult;
import com.metaobjects.render.extract.Format;
import com.metaobjects.testsupport.Proof;
import jakarta.validation.Validation;
import jakarta.validation.Validator;
import jakarta.validation.ValidatorFactory;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import org.springframework.http.ResponseEntity;

import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.lang.reflect.Proxy;
import java.net.URL;
import java.net.URLClassLoader;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.atomic.AtomicReference;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

/**
 * Java lane of {@code fixtures/json-name-conformance} and {@code full-surface/} (ADR-0079):
 * verifies DTOs, Patch.fromJson, controllers (create defaults, view groups, dbDefault, PATCH,
 * nested VO/array/map error paths, list sort/identity/nonNull/ListMarker, TPH), CSV/XML report
 * export, {@code @provided} VO validators & lenient output parser, filter allowlist swapped pairs,
 * keyed service routes, security tests walk, and Mustache prompt rendering.
 */
public class SpringJsonNameConformanceTest extends SharedRegistryTestBase {

    private static final ObjectMapper MAPPER = new ObjectMapper().registerModule(new JavaTimeModule());
    private static final Path CORPUS =
        SpringTestFixtures.findCorpusRoot().getParent().resolve("json-name-conformance");
    private static final Path FULL_SURFACE = CORPUS.resolve("full-surface");

    @Rule
    public TemporaryFolder tempFolder = new TemporaryFolder();

    /** Plain {@code @provided} POJO without Jackson annotations, so Bean Validation cannot infer {@code @jsonName} via reflection. */
    public static final class PlainProvidedExtMeta {
        private String mimeType;
        private String tagCode;
        private Integer scoreVal;
        private String tierKind;
        private PlainProvidedInnerMeta innerMeta;

        public PlainProvidedExtMeta(String mimeType, String tagCode, Integer scoreVal,
                                    String tierKind, PlainProvidedInnerMeta innerMeta) {
            this.mimeType = mimeType;
            this.tagCode = tagCode;
            this.scoreVal = scoreVal;
            this.tierKind = tierKind;
            this.innerMeta = innerMeta;
        }

        public String getMimeType() { return mimeType; }
        public String getTagCode() { return tagCode; }
        public Integer getScoreVal() { return scoreVal; }
        public String getTierKind() { return tierKind; }
        public PlainProvidedInnerMeta getInnerMeta() { return innerMeta; }
    }

    public static final class PlainProvidedInnerMeta {
        private String innerNote;
        public PlainProvidedInnerMeta(String innerNote) { this.innerNote = innerNote; }
        public String getInnerNote() { return innerNote; }
    }

    /** Hand-written {@code @provided} VO with Jackson annotations for lenient output-parser binding. */
    public static final class ProvidedExtMeta {
        @JsonProperty("mime-type")
        private String mimeType;
        @JsonProperty("tag_code")
        private String tagCode;
        @JsonProperty("score_val")
        private Integer scoreVal;
        @JsonProperty("tier_kind")
        private String tierKind;
        @JsonProperty("inner_meta")
        private ProvidedInnerMeta innerMeta;

        public ProvidedExtMeta() {}

        public ProvidedExtMeta(String mimeType, String tagCode, Integer scoreVal,
                               String tierKind, ProvidedInnerMeta innerMeta) {
            this.mimeType = mimeType;
            this.tagCode = tagCode;
            this.scoreVal = scoreVal;
            this.tierKind = tierKind;
            this.innerMeta = innerMeta;
        }

        public String getMimeType() { return mimeType; }
        public void setMimeType(String mimeType) { this.mimeType = mimeType; }
        public String getTagCode() { return tagCode; }
        public void setTagCode(String tagCode) { this.tagCode = tagCode; }
        public Integer getScoreVal() { return scoreVal; }
        public void setScoreVal(Integer scoreVal) { this.scoreVal = scoreVal; }
        public String getTierKind() { return tierKind; }
        public void setTierKind(String tierKind) { this.tierKind = tierKind; }
        public ProvidedInnerMeta getInnerMeta() { return innerMeta; }
        public void setInnerMeta(ProvidedInnerMeta innerMeta) { this.innerMeta = innerMeta; }
    }

    public static final class ProvidedInnerMeta {
        @JsonProperty("inner-note")
        private String innerNote;

        public ProvidedInnerMeta() {}
        public ProvidedInnerMeta(String innerNote) { this.innerNote = innerNote; }
        public String getInnerNote() { return innerNote; }
        public void setInnerNote(String innerNote) { this.innerNote = innerNote; }
    }

    @Test
    public void loadsGeneratesCompilesAndRoundTripsJsonNames() throws Exception {
        Path modelFile = CORPUS.resolve("model/meta.json-name.json");
        MetaDataLoader loader = MetaDataLoader.fromUris("json-name", List.of(modelFile.toUri()));
        assertTrue("expected zero load errors, got: " + loader.getErrors(), loader.getErrors().isEmpty());

        Path srcDir = tempFolder.newFolder("src").toPath();
        Path classesDir = tempFolder.newFolder("classes").toPath();

        for (Generator g : List.of(new SpringValueObjectGenerator(), new SpringDtoGenerator(),
                new SpringNamesGenerator(), new SpringFilterAllowlistGenerator())) {
            g.setArgs(Map.of("outputDir", srcDir.toString()));
            g.execute(loader);
        }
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
            Proof.proveCase("json-name-conformance/payload");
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

    // -------------------------------------------------------------------------
    // Full-surface conformance suite against fixtures/json-name-conformance/full-surface/
    // -------------------------------------------------------------------------

    @Test
    public void fullSurfaceCoversDtoPatchControllerFilterExportListMarkerTphAndRender() throws Exception {
        Path modelFile = FULL_SURFACE.resolve("model/meta.json-name-full.json");
        JsonNode cases = MAPPER.readTree(Files.readString(FULL_SURFACE.resolve("cases.json")));
        MetaDataLoader loader = MetaDataLoader.fromUris("json-name-full", List.of(modelFile.toUri()));
        assertTrue("expected zero load errors, got: " + loader.getErrors(), loader.getErrors().isEmpty());

        Path tplRoot = tempFolder.newFolder("full-tpl").toPath();
        Files.createDirectories(tplRoot.resolve("prompts"));
        String tplBody = cases.at("/templatePrompt/templateBodyModelNames").asText();
        // FilesystemProvider appends ".mustache" to @textRef; mirror full-surface/prompts/ under both spellings.
        Files.writeString(tplRoot.resolve("prompts/summarize.mustache"), tplBody);
        Files.writeString(tplRoot.resolve("prompts/summarize.mustache.mustache"), tplBody);
        Files.writeString(tplRoot.resolve("prompts/summarize-xml.mustache"), tplBody);
        Files.writeString(tplRoot.resolve("prompts/summarize-xml.mustache.mustache"), tplBody);

        Path srcDir = tempFolder.newFolder("full-src").toPath();
        Path classesDir = tempFolder.newFolder("full-classes").toPath();
        Map<String, String> args = Map.of(
            "outputDir", srcDir.toString(),
            "templateRoot", tplRoot.toString(),
            "reportExport", "true"
        );
        for (Generator g : List.of(
                new SpringValueObjectGenerator(),
                new SpringDtoGenerator(),
                new SpringRepositoryGenerator(),
                new SpringFilterAllowlistGenerator(),
                new SpringControllerGenerator(),
                new SpringReportExportGenerator(),
                new SpringRenderHelperGenerator(),
                new SpringOutputParserGenerator())) {
            g.setArgs(args);
            g.execute(loader);
        }
        SpringTestFixtures.compileGenerated(srcDir, classesDir);

        try (ValidatorFactory vf = Validation.buildDefaultValidatorFactory();
             URLClassLoader cl = new URLClassLoader(new URL[] { classesDir.toUri().toURL() }, getClass().getClassLoader())) {
            Validator validator = vf.getValidator();

            // 1. Filter allowlist: swapped pair (code int -> legacy_code, statusLabel string -> code) without model-name fallback (#21)
            Class<?> filterClass = cl.loadClass("acme.jsonnamefull.RecordFilterAllowlist");
            ListQueryRules filterRules = (ListQueryRules) filterClass.getField("RULES").get(null);
            assertEquals("swapped string field 'code' must be STRING, not int 'legacy_code'",
                FieldRule.Kind.STRING, filterRules.filters().get("code").kind());
            assertEquals("renamed int field 'legacy_code' must be NUMBER",
                FieldRule.Kind.NUMBER, filterRules.filters().get("legacy_code").kind());
            assertFalse("model name 'statusLabel' must not appear in filters",
                filterRules.filters().containsKey("statusLabel"));
            assertFalse("model name 'contentType' must not appear in filters",
                filterRules.filters().containsKey("contentType"));

            // 2. Patch.fromJson: renamed keys, explicit null on required, invalid decimal (#16)
            Class<?> patchClass = cl.loadClass("acme.jsonnamefull.RecordPatch");
            Method fromJson = patchClass.getMethod("fromJson", JsonNode.class, ObjectMapper.class);
            Object validPatch = fromJson.invoke(null,
                MAPPER.readTree("{\"content-type\":\"application/xml\",\"unit_price\":\"19.95\"}"), MAPPER);
            assertEquals(Boolean.TRUE, patchClass.getMethod("hasContentType").invoke(validPatch));
            assertEquals("application/xml", patchClass.getMethod("contentType").invoke(validPatch));
            assertEquals(Boolean.TRUE, patchClass.getMethod("hasUnitPrice").invoke(validPatch));

            InvocationTargetException nullReqEx = assertThrows(InvocationTargetException.class, () ->
                fromJson.invoke(null, cases.at("/record/patchNullRequired"), MAPPER));
            PatchValidationException pveNull = (PatchValidationException) nullReqEx.getCause();
            assertEquals(List.of("content-type"),
                pveNull.problems().stream().map(PatchValidationException.Problem::field).toList());

            InvocationTargetException badDecEx = assertThrows(InvocationTargetException.class, () ->
                fromJson.invoke(null, MAPPER.readTree("{\"unit_price\":\"not-a-decimal\"}"), MAPPER));
            PatchValidationException pveDec = (PatchValidationException) badDecEx.getCause();
            assertEquals(List.of("unit_price"),
                pveDec.problems().stream().map(PatchValidationException.Problem::field).toList());

            // 3. RecordController: create defaults (#12), redaction preserves 'class' & strips 'secret_key',
            //    validation paths for missing required & nested single/array/map VO (#19),
            //    PATCH validation paths (#2, #3, #4), list sort/identity/nonNull (#5, #6, #7, #11), ListMarker (#20)
            Class<?> recordRepoClass = cl.loadClass("acme.jsonnamefull.RecordRepository");
            Class<?> recordCtrlClass = cl.loadClass("acme.jsonnamefull.RecordController");
            AtomicReference<Object> savedRecord = new AtomicReference<>();
            Object recordRepo = Proxy.newProxyInstance(cl, new Class<?>[] { recordRepoClass }, (p, m, a) -> {
                if ("create".equals(m.getName())) {
                    // Simulate DB assigning auto-increment primary key id = 1L
                    Object dto = a[0];
                    var comps = dto.getClass().getRecordComponents();
                    Object[] argsArr = new Object[comps.length];
                    Class<?>[] types = new Class<?>[comps.length];
                    for (int i = 0; i < comps.length; i++) {
                        types[i] = comps[i].getType();
                        argsArr[i] = "id".equals(comps[i].getName()) ? 1L : comps[i].getAccessor().invoke(dto);
                    }
                    Object withId = dto.getClass().getDeclaredConstructor(types).newInstance(argsArr);
                    savedRecord.set(withId);
                    return withId;
                }
                if ("patch".equals(m.getName())) {
                    return Optional.ofNullable(savedRecord.get());
                }
                return null;
            });
            Object recordCtrl = recordCtrlClass
                .getConstructor(recordRepoClass, ObjectMapper.class, Validator.class)
                .newInstance(recordRepo, MAPPER, validator);

            Method recordCreate = recordCtrlClass.getMethod("create", JsonNode.class);
            ResponseEntity<?> createOk = (ResponseEntity<?>) recordCreate.invoke(recordCtrl,
                cases.at("/record/createValid"));
            assertEquals("valid Record create must return 201: " + createOk.getBody(), 201, createOk.getStatusCode().value());
            JsonNode createdBody = MAPPER.valueToTree(createOk.getBody());
            assertEquals("default status-code must be applied via @jsonName key",
                cases.at("/record/expectedDefaultStatusCode").asInt(), createdBody.get("status-code").asInt());
            assertEquals("default order_state must be applied via @jsonName key",
                "draft", createdBody.get("order_state").asText());
            for (JsonNode k : cases.at("/record/expectedReadKeys")) {
                assertTrue("missing read key '" + k.asText() + "' in " + createdBody, createdBody.has(k.asText()));
            }
            for (JsonNode k : cases.at("/record/forbiddenReadKeys")) {
                assertFalse("forbidden key '" + k.asText() + "' leaked in " + createdBody, createdBody.has(k.asText()));
            }

            // Missing required scalars on create -> error paths use @jsonName
            ResponseEntity<?> createMissing = (ResponseEntity<?>) recordCreate.invoke(recordCtrl, MAPPER.readTree("{}"));
            assertEquals(400, createMissing.getStatusCode().value());
            List<List<Object>> missingPaths = issuePaths(createMissing.getBody());
            assertTrue("missing required paths must include [content-type]: " + missingPaths,
                missingPaths.contains(List.of("content-type")));
            assertTrue("missing required paths must include [@type]: " + missingPaths,
                missingPaths.contains(List.of("@type")));

            // Nested single/array/map VO violations on create -> ValidationIssues unwraps List<Envelope> & Map<String, Envelope> (#19)
            ResponseEntity<?> createInvalidNested = (ResponseEntity<?>) recordCreate.invoke(recordCtrl,
                cases.at("/record/invalidNested"));
            assertEquals(400, createInvalidNested.getStatusCode().value());
            List<List<Object>> nestedCreatePaths = issuePaths(createInvalidNested.getBody());
            assertTrue("nested single VO create path: " + nestedCreatePaths,
                nestedCreatePaths.contains(List.of("api_envelope", "mime-type")));
            assertTrue("nested array VO create path: " + nestedCreatePaths,
                nestedCreatePaths.contains(List.of("line_items", 0, "mime-type")));
            assertTrue("nested map VO create path: " + nestedCreatePaths,
                nestedCreatePaths.contains(List.of("meta_labels", "k1", "mime-type")));

            // PATCH scalar constraint violation (#2) & nested single/array/map VO violations (#3, #4)
            Method recordUpdate = Arrays.stream(recordCtrlClass.getMethods())
                .filter(m -> "update".equals(m.getName())).findFirst().orElseThrow();
            ResponseEntity<?> patchScalarErr = (ResponseEntity<?>) recordUpdate.invoke(recordCtrl, 1L,
                MAPPER.readTree("{\"content-type\":\"this-content-type-string-is-way-over-forty-characters-long\"}"));
            assertEquals(400, patchScalarErr.getStatusCode().value());
            assertTrue("PATCH scalar error path must be [content-type]: " + issuePaths(patchScalarErr.getBody()),
                issuePaths(patchScalarErr.getBody()).contains(List.of("content-type")));

            ResponseEntity<?> patchNestedErr = (ResponseEntity<?>) recordUpdate.invoke(recordCtrl, 1L,
                MAPPER.readTree("""
                    {
                      "api_envelope": {"mime-type":"this-mime-type-is-definitely-too-long","@type":"Inner"},
                      "line_items": [{"mime-type":"this-mime-type-is-definitely-too-long","@type":"Row"}],
                      "meta_labels": {"k1":{"mime-type":"this-mime-type-is-definitely-too-long","@type":"Tag"}}
                    }
                    """));
            assertEquals(400, patchNestedErr.getStatusCode().value());
            List<List<Object>> patchNestedPaths = issuePaths(patchNestedErr.getBody());
            assertTrue("PATCH nested single VO path: " + patchNestedPaths,
                patchNestedPaths.contains(List.of("api_envelope", "mime-type")));
            assertTrue("PATCH nested array VO path: " + patchNestedPaths,
                patchNestedPaths.contains(List.of("line_items", 0, "mime-type")));
            assertTrue("PATCH nested map VO path: " + patchNestedPaths,
                patchNestedPaths.contains(List.of("meta_labels", "k1", "mime-type")));

            // Controller LIST_RULES, IDENTITY_FIELDS, NON_NULL_FIELDS (#5, #6, #7, #11)
            var listRulesField = recordCtrlClass.getDeclaredField("LIST_RULES");
            listRulesField.setAccessible(true);
            ListQueryRules ctrlListRules = (ListQueryRules) listRulesField.get(null);
            assertEquals("desc", ctrlListRules.sorts().get("created_at"));
            assertEquals("asc", ctrlListRules.sorts().get("code"));
            assertEquals("asc", ctrlListRules.sorts().get("record_id"));
            assertFalse("model name contentType must not be in controller sorts",
                ctrlListRules.sorts().containsKey("contentType"));

            var idField = recordCtrlClass.getDeclaredField("IDENTITY_FIELDS");
            idField.setAccessible(true);
            assertEquals(List.of("id"), idField.get(null));

            var nonNullField = recordCtrlClass.getDeclaredField("NON_NULL_FIELDS");
            nonNullField.setAccessible(true);
            @SuppressWarnings("unchecked")
            Set<String> nonNull = (Set<String>) nonNullField.get(null);
            assertTrue("NON_NULL_FIELDS holds model names: " + nonNull, nonNull.containsAll(Set.of("id", "contentType")));
            assertFalse("NON_NULL_FIELDS holds no JSON name: " + nonNull,
                nonNull.contains("record_id") || nonNull.contains("content-type"));

            // ListMarker.encode + decode by model name, as the list parser hands them over (#20)
            List<ListQuery.Sort> markerSorts = List.of(
                new ListQuery.Sort("statusLabel", "asc"),
                new ListQuery.Sort("publicClass", "asc"),
                new ListQuery.Sort("id", "desc"));
            String token = ListMarker.encode(savedRecord.get(), markerSorts);
            List<Object> decoded = ListMarker.decode(token, markerSorts, nonNull, ctrlListRules);
            assertNotNull("ListMarker.decode must succeed on encoded marker", decoded);
            assertEquals("statusLabel must read its own member, not the int field code (42)",
                "active-label", decoded.get(0));
            assertEquals("publicClass must read its own member, not the secret class",
                "public-tier", decoded.get(1));
            assertEquals("the renamed primary key must decode as 1L", 1L, decoded.get(2));
            // Forged cursor carrying null for @required renamed field contentType must be rejected (#7)
            String forgedNull = java.util.Base64.getUrlEncoder().withoutPadding().encodeToString(
                "{\"s\":[[\"contentType\",\"asc\"],[\"id\",\"asc\"]],\"v\":[null,1]}"
                    .getBytes(StandardCharsets.UTF_8));
            assertNull("forged marker with null for NON_NULL_FIELDS contentType must be rejected",
                ListMarker.decode(forgedNull,
                    List.of(new ListQuery.Sort("contentType", "asc"), new ListQuery.Sort("id", "asc")),
                    nonNull, ctrlListRules));

            // 4. GroupedRecordController: create group retain (#13), create view validator (#14), update view validator (#15)
            Class<?> groupedRepoClass = cl.loadClass("acme.jsonnamefull.GroupedRecordRepository");
            Class<?> groupedCtrlClass = cl.loadClass("acme.jsonnamefull.GroupedRecordController");
            AtomicReference<Object> savedGrouped = new AtomicReference<>();
            Object groupedRepo = Proxy.newProxyInstance(cl, new Class<?>[] { groupedRepoClass }, (p, m, a) -> {
                if ("create".equals(m.getName())) { savedGrouped.set(a[0]); return a[0]; }
                if ("patch".equals(m.getName())) return Optional.ofNullable(savedGrouped.get());
                return null;
            });
            Object groupedCtrl = groupedCtrlClass
                .getConstructor(groupedRepoClass, ObjectMapper.class, Validator.class)
                .newInstance(groupedRepo, MAPPER, validator);

            Method groupedCreate = groupedCtrlClass.getMethod("create", JsonNode.class);
            ResponseEntity<?> groupedOk = (ResponseEntity<?>) groupedCreate.invoke(groupedCtrl,
                MAPPER.readTree("{\"display_name\":\"Valid Name\"}"));
            assertEquals("create group retain must keep @jsonName key display_name: " + groupedOk.getBody(),
                201, groupedOk.getStatusCode().value());

            ResponseEntity<?> groupedCreateErr = (ResponseEntity<?>) groupedCreate.invoke(groupedCtrl,
                MAPPER.readTree("{\"display_name\":\"ab\"}"));
            assertEquals(400, groupedCreateErr.getStatusCode().value());
            assertTrue("create view validator must report [display_name]: " + issuePaths(groupedCreateErr.getBody()),
                issuePaths(groupedCreateErr.getBody()).contains(List.of("display_name")));

            Method groupedUpdate = Arrays.stream(groupedCtrlClass.getMethods())
                .filter(m -> "update".equals(m.getName())).findFirst().orElseThrow();
            ResponseEntity<?> groupedUpdateErr = (ResponseEntity<?>) groupedUpdate.invoke(groupedCtrl, 1L,
                MAPPER.readTree("{\"display_name\":\"ab\"}"));
            assertEquals(400, groupedUpdateErr.getStatusCode().value());
            assertTrue("update view validator must report [display_name]: " + issuePaths(groupedUpdateErr.getBody()),
                issuePaths(groupedUpdateErr.getBody()).contains(List.of("display_name")));

            // 5. TPH AssetController: base sort allowlist (#8) & subtype create error path (#9)
            Class<?> assetRepoClass = cl.loadClass("acme.jsonnamefull.AssetRepository");
            Class<?> assetCtrlClass = cl.loadClass("acme.jsonnamefull.AssetController");
            var assetListRulesField = assetCtrlClass.getDeclaredField("LIST_RULES");
            assetListRulesField.setAccessible(true);
            ListQueryRules assetListRules = (ListQueryRules) assetListRulesField.get(null);
            assertTrue("TPH base sorts must include created_at: " + assetListRules.sorts(),
                assetListRules.sorts().containsKey("created_at"));
            assertTrue("TPH base sorts must include asset_id: " + assetListRules.sorts(),
                assetListRules.sorts().containsKey("asset_id"));

            Object assetRepo = Proxy.newProxyInstance(cl, new Class<?>[] { assetRepoClass }, (p, m, a) -> a != null && a.length > 1 ? a[1] : null);
            Object assetCtrl = assetCtrlClass
                .getConstructor(assetRepoClass, ObjectMapper.class, Validator.class)
                .newInstance(assetRepo, MAPPER, validator);
            Method createBridge = assetCtrlClass.getMethod("createBridge", JsonNode.class);
            ResponseEntity<?> bridgeMissing = (ResponseEntity<?>) createBridge.invoke(assetCtrl, MAPPER.readTree("{}"));
            assertEquals(400, bridgeMissing.getStatusCode().value());
            List<List<Object>> bridgePaths = issuePaths(bridgeMissing.getBody());
            assertTrue("TPH subtype create missing required must report [bridge_span]: " + bridgePaths,
                bridgePaths.contains(List.of("bridge_span")));
            assertTrue("TPH subtype create missing required must report [created_at]: " + bridgePaths,
                bridgePaths.contains(List.of("created_at")));

            // 6. Report export CSV headers (#17)
            Class<?> recordExportClass = cl.loadClass("acme.jsonnamefull.RecordExport");
            @SuppressWarnings("unchecked")
            List<String> csvHeaders = (List<String>) recordExportClass.getField("FIELDS").get(null);
            for (JsonNode h : cases.at("/record/csv/expectedHeaders")) {
                assertTrue("CSV header missing '" + h.asText() + "' in " + csvHeaders, csvHeaders.contains(h.asText()));
            }
            for (JsonNode h : cases.at("/record/csv/forbiddenHeaders")) {
                assertFalse("CSV header must not contain '" + h.asText() + "' in " + csvHeaders, csvHeaders.contains(h.asText()));
            }

            // 7. RenderHelper: templates keep model names (not @jsonName)
            Class<?> payloadClass = cl.loadClass("acme.jsonnamefull.PromptPayload");
            Object promptPayload = payloadClass.getConstructor(String.class, String.class)
                .newInstance("application/json", "2026-12-31");
            Class<?> helperClass = cl.loadClass("acme.jsonnamefull.prompts.SummarizeJsonRenderHelper");
            InMemoryProvider provider = new InMemoryProvider(Map.of(
                "prompts/summarize.mustache", cases.at("/templatePrompt/templateBodyModelNames").asText()));
            String rendered = (String) helperClass.getMethod("render", payloadClass, Provider.class)
                .invoke(null, promptPayload, provider);
            assertEquals(cases.at("/templatePrompt/expectedRendered").asText(), rendered);
            Proof.proveCase("json-name-conformance/full-surface/cases");
        }
    }

    /** #1 (databaseFilledOnCreate error path) + #10 (TPH subtype create map VO error path). */
    @Test
    public void dbDefaultAndTphMapCreateErrorPathsUseJsonName() throws Exception {
        String modelJson = """
            {
              "metadata.root": { "package": "acme::jnextra", "children": [
                { "object.value": { "name": "TagVo", "children": [
                  { "field.string": { "name": "labelText", "@jsonName": "label-text", "@required": true, "@maxLength": 5 } }
                ] } },
                { "object.entity": { "name": "DbDefItem", "children": [
                  { "source.rdb": { "@table": "db_def_items" } },
                  { "field.long": { "name": "id", "@jsonName": "item_id" } },
                  { "field.string": { "name": "statusCode", "@jsonName": "status_code", "@required": true,
                                      "@maxLength": 4, "@dbDefault": "'OK'" } },
                  { "identity.primary": { "name": "pk", "@fields": ["id"], "@generation": "increment" } }
                ] } },
                { "object.entity": { "name": "Shape", "@discriminator": "kind", "children": [
                  { "source.rdb": { "@table": "shapes" } },
                  { "field.long": { "name": "id", "@jsonName": "shape_id" } },
                  { "field.enum": { "name": "kind", "@jsonName": "@kind", "@values": ["Box"] } },
                  { "identity.primary": { "name": "pk", "@fields": ["id"], "@generation": "increment" } }
                ] } },
                { "object.entity": { "name": "Box", "extends": "Shape", "@discriminatorValue": "Box", "children": [
                  { "field.map": { "name": "tags", "@objectRef": "TagVo", "@jsonName": "box_tags" } }
                ] } }
              ] }
            }
            """;
        MetaDataLoader loader = SpringTestFixtures.loadFixture(tempFolder.newFolder("extra-ws").toPath(), "jnextra", modelJson);
        Path srcDir = tempFolder.newFolder("extra-src").toPath();
        Path classesDir = tempFolder.newFolder("extra-classes").toPath();
        for (Generator g : List.of(new SpringValueObjectGenerator(), new SpringDtoGenerator(),
                new SpringRepositoryGenerator(), new SpringFilterAllowlistGenerator(),
                new SpringControllerGenerator())) {
            g.setArgs(Map.of("outputDir", srcDir.toString()));
            g.execute(loader);
        }
        SpringTestFixtures.compileGenerated(srcDir, classesDir);

        try (ValidatorFactory vf = Validation.buildDefaultValidatorFactory();
             URLClassLoader cl = new URLClassLoader(new URL[] { classesDir.toUri().toURL() }, getClass().getClassLoader())) {
            Validator validator = vf.getValidator();

            // #1: databaseFilledOnCreate error path uses status_code
            Class<?> dbRepoCls = cl.loadClass("acme.jnextra.DbDefItemRepository");
            Class<?> dbCtrlCls = cl.loadClass("acme.jnextra.DbDefItemController");
            Object dbRepo = Proxy.newProxyInstance(cl, new Class<?>[] { dbRepoCls }, (p, m, a) -> a[0]);
            Object dbCtrl = dbCtrlCls.getConstructor(dbRepoCls, ObjectMapper.class, Validator.class)
                .newInstance(dbRepo, MAPPER, validator);
            ResponseEntity<?> dbErr = (ResponseEntity<?>) dbCtrlCls.getMethod("create", JsonNode.class)
                .invoke(dbCtrl, MAPPER.readTree("{\"status_code\":\"TOOLONG\"}"));
            assertEquals(400, dbErr.getStatusCode().value());
            assertTrue("dbDefault create violation must report [status_code]: " + issuePaths(dbErr.getBody()),
                issuePaths(dbErr.getBody()).contains(List.of("status_code")));

            // #10: TPH subtype create map VO error path uses box_tags
            Class<?> shapeRepoCls = cl.loadClass("acme.jnextra.ShapeRepository");
            Class<?> shapeCtrlCls = cl.loadClass("acme.jnextra.ShapeController");
            Object shapeRepo = Proxy.newProxyInstance(cl, new Class<?>[] { shapeRepoCls }, (p, m, a) -> a[1]);
            Object shapeCtrl = shapeCtrlCls.getConstructor(shapeRepoCls, ObjectMapper.class, Validator.class)
                .newInstance(shapeRepo, MAPPER, validator);
            ResponseEntity<?> boxErr = (ResponseEntity<?>) shapeCtrlCls.getMethod("createBox", JsonNode.class)
                .invoke(shapeCtrl, MAPPER.readTree("{\"box_tags\":{\"k1\":{\"label-text\":\"toolong\"}}}"));
            assertEquals(400, boxErr.getStatusCode().value());
            assertTrue("TPH subtype map VO violation must report [box_tags, k1, label-text]: " + issuePaths(boxErr.getBody()),
                issuePaths(boxErr.getBody()).contains(List.of("box_tags", "k1", "label-text")));
        }
    }

    /** A stored row whose discriminator is null or names no subtype is answered with the base's fields. */
    @Test
    public void tphRowOfNoSubtypeIsAnsweredWithTheBaseFieldsUnderJsonNames() throws Exception {
        String modelJson = """
            {
              "metadata.root": { "package": "acme::nosub", "children": [
                { "object.entity": { "name": "Shape", "@discriminator": "kind", "children": [
                  { "source.rdb": { "@table": "shapes" } },
                  { "field.long": { "name": "id", "@jsonName": "shape_id" } },
                  { "field.enum": { "name": "kind", "@jsonName": "@kind", "@values": ["Box", "Ghost"] } },
                  { "field.decimal": { "name": "price", "@jsonName": "unit-price", "@precision": 8, "@scale": 2 } },
                  { "field.string": { "name": "pin", "@jsonName": "pin-code", "@secret": true } },
                  { "identity.primary": { "name": "pk", "@fields": ["id"], "@generation": "increment" } }
                ] } },
                { "object.entity": { "name": "Box", "extends": "Shape", "@discriminatorValue": "Box", "children": [
                  { "field.int": { "name": "width", "@jsonName": "box-width" } }
                ] } },
                { "api.operational": { "name": "ShapeApi", "children": [
                  { "operation.query": { "name": "featured", "@outputRef": "Shape", "@public": true, "children": [
                    { "binding.rest": { "@method": "GET", "@path": "/featured/{id}" } }
                  ] } }
                ] } }
              ] }
            }
            """;
        MetaDataLoader loader = SpringTestFixtures.loadFixture(tempFolder.newFolder("nosub-ws").toPath(), "nosub", modelJson);
        Path srcDir = tempFolder.newFolder("nosub-src").toPath();
        Path classesDir = tempFolder.newFolder("nosub-classes").toPath();
        for (Generator g : List.of(new SpringDtoGenerator(), new SpringRepositoryGenerator(),
                new SpringFilterAllowlistGenerator(), new SpringControllerGenerator(),
                new SpringServiceGenerator(), new SpringServiceRoutesGenerator())) {
            g.setArgs(Map.of("outputDir", srcDir.toString()));
            g.execute(loader);
        }
        SpringTestFixtures.compileGenerated(srcDir, classesDir);

        try (ValidatorFactory vf = Validation.buildDefaultValidatorFactory();
             URLClassLoader cl = new URLClassLoader(new URL[] { classesDir.toUri().toURL() }, getClass().getClassLoader())) {
            Class<?> dtoCls = cl.loadClass("acme.nosub.ShapeDto");
            Object row = MAPPER.readValue("{\"id\":1,\"kind\":\"Ghost\",\"price\":\"1.50\",\"pin\":\"s\"}", dtoCls);
            JsonNode expected = MAPPER.readTree("{\"shape_id\":1,\"@kind\":\"Ghost\",\"unit-price\":1.50}");

            Class<?> repoCls = cl.loadClass("acme.nosub.ShapeRepository");
            Object repo = Proxy.newProxyInstance(cl, new Class<?>[] { repoCls },
                (p, m, a) -> m.getReturnType() == Optional.class ? Optional.of(row) : List.of(row));
            Class<?> ctrlCls = cl.loadClass("acme.nosub.ShapeController");
            Object ctrl = ctrlCls.getConstructor(repoCls, ObjectMapper.class, Validator.class)
                .newInstance(repo, MAPPER, vf.getValidator());
            assertEquals(expected, sent(answer(cl, ctrl, "get", 1L)));
            assertEquals(expected, sent(answer(cl, ctrl, "list", null)).get(0));

            Class<?> serviceCls = cl.loadClass("acme.nosub.NosubService");
            Class<?> actorsCls = cl.loadClass("acme.nosub.Actors");
            Class<?> bodiesCls = cl.loadClass("acme.nosub.NosubBodies");
            Object bodies = Proxy.newProxyInstance(cl, new Class<?>[] { bodiesCls }, (p, m, a) -> row);
            Object service = serviceCls.getConstructor(bodiesCls).newInstance(bodies);
            Object actors = Proxy.newProxyInstance(cl, new Class<?>[] { actorsCls }, (p, m, a) -> null);
            Class<?> routesCls = cl.loadClass("acme.nosub.NosubServiceRoutes");
            Object routes = routesCls.getConstructor(serviceCls, actorsCls, ObjectMapper.class, Validator.class)
                .newInstance(service, actors, MAPPER, vf.getValidator());
            assertEquals(expected, sent(answer(cl, routes, "featured", 1L)));
        }
    }

    /** {@code body} as the client reads it. */
    private static JsonNode sent(Object body) throws Exception {
        return MAPPER.readTree(MAPPER.writeValueAsString(body));
    }

    /** The body a handler answers; its request holds no query. */
    private static Object answer(ClassLoader cl, Object handler, String name, Long id) throws Exception {
        Method method = Arrays.stream(handler.getClass().getMethods())
            .filter(m -> name.equals(m.getName())).findFirst().orElseThrow();
        Object[] args = new Object[method.getParameterCount()];
        for (int i = 0; i < args.length; i++) {
            Class<?> type = method.getParameterTypes()[i];
            if (type == jakarta.servlet.http.HttpServletRequest.class) {
                args[i] = Proxy.newProxyInstance(cl, new Class<?>[] { type }, (p, m, a) -> null);
            } else if (type == Long.class || type == long.class) {
                args[i] = id;
            }
        }
        return ((ResponseEntity<?>) method.invoke(handler, args)).getBody();
    }

    /** #17: Entity list CSV uses {@code @jsonName} headers (and escapes special characters). */
    @Test
    public void reportExportUsesJsonNameForCsvHeaders() throws Exception {
        String modelJson = """
            {
              "metadata.root": { "package": "acme::repjn", "children": [
                { "object.entity": { "name": "Sale", "children": [
                  { "source.rdb": { "@table": "sales" } },
                  { "field.long": { "name": "id", "@jsonName": "sale_id" } },
                  { "field.string": { "name": "contentType", "@jsonName": "content-type" } },
                  { "field.string": { "name": "atType", "@jsonName": "@type" } },
                  { "identity.primary": { "name": "pk", "@fields": ["id"], "@generation": "increment" } }
                ] } }
              ] }
            }
            """;
        MetaDataLoader loader = SpringTestFixtures.loadFixture(tempFolder.newFolder("rep-ws").toPath(), "repjn", modelJson);
        Path srcDir = tempFolder.newFolder("rep-src").toPath();
        Path classesDir = tempFolder.newFolder("rep-classes").toPath();
        for (Generator g : List.of(new SpringDtoGenerator(), new SpringReportExportGenerator())) {
            g.setArgs(Map.of("outputDir", srcDir.toString()));
            g.execute(loader);
        }
        SpringTestFixtures.compileGenerated(srcDir, classesDir);

        try (URLClassLoader cl = new URLClassLoader(new URL[] { classesDir.toUri().toURL() }, getClass().getClassLoader())) {
            Class<?> dtoCls = cl.loadClass("acme.repjn.SaleDto");
            Object row = dtoCls.getConstructor(Long.class, String.class, String.class)
                .newInstance(7L, "text/plain", "Invoice");
            Class<?> expCls = cl.loadClass("acme.repjn.SaleExport");

            String csv = new String((byte[]) expCls.getMethod("csv", List.class).invoke(null, List.of(row)), StandardCharsets.UTF_8);
            assertTrue("CSV header must use @jsonName: " + csv, csv.startsWith("sale_id,content-type,@type\r\n"));
        }
    }

    /** #18 (@provided VO non-required validators) + #23 (@provided VO lenient parser) + MetaObjectExtractor no-fallback. */
    @Test
    public void providedVoValidatorsAndOutputParserUseJsonName() throws Exception {
        String modelJson = """
            {
              "metadata.root": { "package": "acme::provjn", "children": [
                { "object.value": { "name": "PlainProvidedInnerMeta", "@provided": true, "children": [
                  { "field.string": { "name": "innerNote", "@jsonName": "inner-note", "@maxLength": 4 } }
                ] } },
                { "object.value": { "name": "PlainProvidedExtMeta", "@provided": true, "children": [
                  { "field.string": { "name": "mimeType", "@jsonName": "mime-type", "@required": true, "@maxLength": 10 } },
                  { "field.string": { "name": "tagCode", "@jsonName": "tag_code", "children": [
                    { "validator.regex": { "name": "upperOnly", "@pattern": "^[A-Z]+$" } }
                  ] } },
                  { "field.int": { "name": "scoreVal", "@jsonName": "score_val", "children": [
                    { "validator.numeric": { "name": "minScore", "@min": 10 } }
                  ] } },
                  { "field.enum": { "name": "tierKind", "@jsonName": "tier_kind", "@values": ["GOLD", "SILVER"] } },
                  { "field.object": { "name": "innerMeta", "@objectRef": "PlainProvidedInnerMeta", "@jsonName": "inner_meta" } }
                ] } },
                { "object.value": { "name": "ProvidedInnerMeta", "@provided": true, "children": [
                  { "field.string": { "name": "innerNote", "@jsonName": "inner-note", "@maxLength": 4 } }
                ] } },
                { "object.value": { "name": "ProvidedExtMeta", "@provided": true, "children": [
                  { "field.string": { "name": "mimeType", "@jsonName": "mime-type", "@required": true, "@maxLength": 10 } },
                  { "field.string": { "name": "tagCode", "@jsonName": "tag_code" } },
                  { "field.int": { "name": "scoreVal", "@jsonName": "score_val" } },
                  { "field.enum": { "name": "tierKind", "@jsonName": "tier_kind", "@values": ["GOLD", "SILVER"] } },
                  { "field.object": { "name": "innerMeta", "@objectRef": "ProvidedInnerMeta", "@jsonName": "inner_meta" } }
                ] } },
                { "object.entity": { "name": "Doc", "children": [
                  { "source.rdb": { "@table": "docs" } },
                  { "field.long": { "name": "id" } },
                  { "field.object": { "name": "extMeta", "@objectRef": "PlainProvidedExtMeta", "@storage": "jsonb", "@jsonName": "ext_meta" } },
                  { "identity.primary": { "name": "pk", "@fields": ["id"], "@generation": "increment" } }
                ] } },
                { "template.prompt": { "name": "ParseExt", "@payloadRef": "ProvidedExtMeta", "@responseRef": "ProvidedExtMeta",
                                       "@responseFormat": "json", "@textRef": "prompts/ext.mustache" } }
              ] }
            }
            """;
        MetaDataLoader loader = SpringTestFixtures.loadFixture(tempFolder.newFolder("prov-ws").toPath(), "provjn", modelJson);
        Path srcDir = tempFolder.newFolder("prov-src").toPath();
        Path classesDir = tempFolder.newFolder("prov-classes").toPath();
        Map<String, String> args = Map.of(
            "outputDir", srcDir.toString(),
            "providedEnumNamespace", SpringJsonNameConformanceTest.class.getName()
        );
        for (Generator g : List.of(new SpringDtoGenerator(), new SpringOutputParserGenerator())) {
            g.setArgs(args);
            g.execute(loader);
        }
        SpringTestFixtures.compileGenerated(srcDir, classesDir);

        try (ValidatorFactory vf = Validation.buildDefaultValidatorFactory();
             URLClassLoader cl = new URLClassLoader(new URL[] { classesDir.toUri().toURL() }, getClass().getClassLoader())) {
            Validator validator = vf.getValidator();

            // #18: non-required validators and nested VO prefix on @provided VO (plain POJO without @JsonProperty) report @jsonName
            Class<?> docDtoCls = cl.loadClass("acme.provjn.DocDto");
            PlainProvidedExtMeta badExt = new PlainProvidedExtMeta(
                "too-long-mime-type", "bad_lowercase", 5, "BRONZE", new PlainProvidedInnerMeta("toolong"));
            Object docDto = docDtoCls.getConstructor(Long.class, PlainProvidedExtMeta.class).newInstance(1L, badExt);
            ValidationIssues issues = new ValidationIssues().addViolations(validator.validate(docDto));
            List<List<Object>> paths = issuePaths(issues.body());
            assertTrue("expected [ext_meta, mime-type] in " + paths, paths.contains(List.of("ext_meta", "mime-type")));
            assertTrue("expected [ext_meta, tag_code] in " + paths, paths.contains(List.of("ext_meta", "tag_code")));
            assertTrue("expected [ext_meta, score_val] in " + paths, paths.contains(List.of("ext_meta", "score_val")));
            assertTrue("expected [ext_meta, tier_kind] in " + paths, paths.contains(List.of("ext_meta", "tier_kind")));
            assertTrue("expected [ext_meta, inner_meta, inner-note] in " + paths,
                paths.contains(List.of("ext_meta", "inner_meta", "inner-note")));

            // #23: SpringOutputParserGenerator extractLenient on @provided VO binds via @jsonName
            Class<?> parserCls = cl.loadClass("acme.provjn.prompts.ParseExtParser");
            @SuppressWarnings("unchecked")
            ExtractionResult<ProvidedExtMeta> res = (ExtractionResult<ProvidedExtMeta>) parserCls
                .getMethod("extractLenient", MetaDataLoader.class, String.class)
                .invoke(null, loader, "{\"mime-type\":\"text/plain\",\"tag_code\":\"ABC\",\"score_val\":42,\"tier_kind\":\"GOLD\",\"inner_meta\":{\"inner-note\":\"ok\"}}");
            assertEquals("text/plain", res.data().getMimeType());
            assertEquals("ABC", res.data().getTagCode());
            assertEquals(Integer.valueOf(42), res.data().getScoreVal());
            assertEquals("GOLD", res.data().getTierKind());
            assertNotNull(res.data().getInnerMeta());
            assertEquals("ok", res.data().getInnerMeta().getInnerNote());
        }

        // MetaObjectExtractor: swapped pair must NOT fall back to plain name in JSON or XML
        String swapJson = """
            {
              "metadata.root": { "package": "acme::swapext", "children": [
                { "object.value": { "name": "SwapVo", "children": [
                  { "field.string": { "name": "a", "@jsonName": "b" } },
                  { "field.string": { "name": "b", "@jsonName": "a" } }
                ] } }
              ] }
            }
            """;
        MetaDataLoader swapLoader = SpringTestFixtures.loadFixture(tempFolder.newFolder("swap-ws").toPath(), "swapext", swapJson);
        MetaObject swapVo = swapLoader.getMetaObjectByName("acme::swapext::SwapVo");
        @SuppressWarnings("unchecked")
        Map<String, Object> jsonExtracted = (Map<String, Object>) MetaObjectExtractor
            .extract(swapVo, "{\"a\":\"from-json-a\"}", Format.JSON, ExtractOptions.defaults()).data();
        assertNull("JSON extract must NOT fall back to model name 'a' when 'b' is absent", jsonExtracted.get("a"));
        assertEquals("from-json-a", jsonExtracted.get("b"));

        @SuppressWarnings("unchecked")
        Map<String, Object> xmlExtracted = (Map<String, Object>) MetaObjectExtractor
            .extract(swapVo, "<SwapVo><b>from-xml-b</b></SwapVo>", Format.XML, ExtractOptions.defaults()).data();
        assertNull("XML extract must NOT read @jsonName 'b' into field 'a'", xmlExtracted.get("a"));
        assertEquals("from-xml-b", xmlExtracted.get("b"));
    }

    /** #22 (OperationWalk + SpringServiceRoutesGenerator keyed op borrowing renamed PK) + #24 (SecurityTestsWalk). */
    @Test
    public void keyedServiceRoutesAndSecurityTestsWalkUseJsonName() throws Exception {
        String modelJson = """
            {
              "metadata.root": { "package": "acme::opsjn", "children": [
                { "object.entity": { "name": "Ticket", "children": [
                  { "source.rdb": { "@table": "tickets" } },
                  { "field.long": { "name": "id", "@jsonName": "ticket_id" } },
                  { "field.string": { "name": "subject", "@jsonName": "ticket_subject", "@required": true } },
                  { "identity.primary": { "name": "pk", "@fields": ["id"], "@generation": "increment" } }
                ] } },
                { "object.value": { "name": "CloseInput", "children": [
                  { "field.long": { "name": "ticketId", "extends": "Ticket.id" } },
                  { "field.string": { "name": "reason", "@jsonName": "close_reason", "@required": true } }
                ] } },
                { "object.value": { "name": "CloseResult", "children": [
                  { "field.boolean": { "name": "closed", "@jsonName": "is_closed" } }
                ] } },
                { "api.operational": { "name": "TicketApi", "children": [
                  { "operation.command": { "name": "closeTicket", "@target": "Ticket", "@keyed": true,
                                           "@inputRef": "CloseInput", "@outputRef": "CloseResult" } }
                ] } }
              ] }
            }
            """;
        MetaDataLoader loader = SpringTestFixtures.loadFixture(tempFolder.newFolder("ops-ws").toPath(), "opsjn", modelJson);

        // #22: OperationWalk + SpringServiceRoutesGenerator puts path key under borrowed field's @jsonName ("ticket_id")
        List<OperationWalk.Package> pkgs = OperationWalk.packagesOf(loader.getRoot());
        assertEquals(1, pkgs.size());
        OperationWalk.Operation op = pkgs.get(0).operations().get(0);
        assertEquals("ticketId", op.inputKeyField());

        Path srcDir = tempFolder.newFolder("ops-src").toPath();
        Path classesDir = tempFolder.newFolder("ops-classes").toPath();
        for (Generator g : List.of(new SpringValueObjectGenerator(), new SpringDtoGenerator(),
                new SpringServiceGenerator(), new SpringServiceRoutesGenerator())) {
            g.setArgs(Map.of("outputDir", srcDir.toString()));
            g.execute(loader);
        }
        SpringTestFixtures.compileGenerated(srcDir, classesDir);

        String routesSrc = Files.readString(srcDir.resolve("acme/opsjn/OpsjnServiceRoutes.java"));
        assertTrue("ServiceRoutes must inject path key under @jsonName 'ticket_id':\n" + routesSrc,
            routesSrc.contains("given.set(\"ticket_id\","));

        // #24: SecurityTestsWalk sample payloads use @jsonName keys for both entity and operation input
        SecurityTestsWalk.Plan secPlan = SecurityTestsWalk.planOf(loader, SecurityTestsWalk.PlanOptions.defaults());
        boolean sawEntityPayload = false;
        boolean sawOpPayload = false;
        for (SecurityTestsWalk.Route ec : secPlan.routes()) {
            if ("POST".equals(ec.method()) && ec.path().endsWith("/tickets")) {
                JsonNode body = MAPPER.readTree(ec.sampleBodyJson());
                assertTrue("entity sample payload must use ticket_subject: " + ec.sampleBodyJson(),
                    body.has("ticket_subject"));
                assertFalse("entity sample payload must not use model name subject: " + ec.sampleBodyJson(),
                    body.has("subject"));
                sawEntityPayload = true;
            }
            if ("POST".equals(ec.method()) && ec.path().contains("closeTicket")) {
                JsonNode body = MAPPER.readTree(ec.sampleBodyJson());
                assertTrue("op sample payload must use close_reason: " + ec.sampleBodyJson(),
                    body.has("close_reason"));
                assertFalse("op sample payload must not use model name reason: " + ec.sampleBodyJson(),
                    body.has("reason"));
                sawOpPayload = true;
            }
        }
        assertTrue("expected entity POST endpoint in SecurityTestsWalk plan", sawEntityPayload);
        assertTrue("expected closeTicket POST endpoint in SecurityTestsWalk plan", sawOpPayload);
    }

    @Test
    public void fieldNamesOfResolvesAllFourNamespacesFromOnePlace() throws Exception {
        Path modelFile = FULL_SURFACE.resolve("model/meta.json-name-full.json");
        MetaDataLoader loader = MetaDataLoader.fromUris("json-name-fn", List.of(modelFile.toUri()));
        MetaObject record = loader.getMetaObjectByName("acme::jsonnamefull::Record");

        SpringNaming.FieldNames ct = SpringNaming.fieldNamesOf(record.getMetaField("contentType"));
        assertEquals("contentType", ct.model());
        assertEquals("content-type", ct.json());
        assertEquals("\"content-type\"", ct.jsonLit());
        assertEquals("content_type", ct.column());
        assertEquals("contentType", ct.member());

        SpringNaming.FieldNames cls = SpringNaming.fieldNamesOf(record.getMetaField("class"));
        assertEquals("class", cls.model());
        assertEquals("secret_key", cls.json());
        assertEquals("\"secret_key\"", cls.jsonLit());
        assertEquals("class", cls.column());
        assertEquals("class_", cls.member());
    }

    @SuppressWarnings("unchecked")
    private static List<List<Object>> issuePaths(Object body) {
        Map<String, Object> map = (Map<String, Object>) body;
        List<Map<String, Object>> issues = (List<Map<String, Object>>) map.get("issues");
        List<List<Object>> out = new ArrayList<>();
        if (issues != null) {
            for (Map<String, Object> issue : issues) {
                out.add((List<Object>) issue.get("path"));
            }
        }
        return out;
    }
}

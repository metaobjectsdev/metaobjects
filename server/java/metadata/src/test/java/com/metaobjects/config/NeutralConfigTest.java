/*
 * Copyright 2003 Doug Mealing LLC dba Meta Objects
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */
package com.metaobjects.config;

import com.metaobjects.ErrorCode;
import com.metaobjects.MetaDataException;
import org.junit.Test;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertSame;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.assertThrows;

/**
 * Focused unit coverage for {@link NeutralConfig#read} on shapes NOT gated by the
 * shared {@code source-resolution-conformance} corpus — either because the
 * reference TypeScript implementation deliberately behaves differently
 * (whitespace-only path) or to pin a prior defect class directly.
 */
public class NeutralConfigTest {

    private static Path writeConfig(String payloadJson) throws IOException {
        Path dir = Files.createTempDirectory("neutral-config-");
        Path cfgDir = Files.createDirectories(dir.resolve(".metaobjects"));
        Files.write(cfgDir.resolve("config.json"), payloadJson.getBytes(StandardCharsets.UTF_8));
        return dir;
    }

    @Test
    public void whitespaceOnlyPathRaises() throws IOException {
        // Deliberately NOT gated by the shared cross-port corpus: the TS
        // reference (`config.ts`'s `z.string().min(1)`) rejects only a
        // fully-empty path, not a whitespace-only one, and the reference is out
        // of scope to change here. This port is stricter on this one edge case
        // by design.
        Path dir = writeConfig("{ \"schema_version\": 1, \"sources\": [ { \"path\": \"   \" } ] }");
        assertThrows(MetaDataException.class, () -> NeutralConfig.read(dir));
    }

    @Test
    public void migrateSchemaSettingsAreReadLeniently() throws IOException {
        // migrate.foreignKeyIndexes / conventions / dialect: the settings a table generator
        // must agree with `meta migrate` on. TS-owned and validated there, so a wrong type
        // reads as absent rather than failing this port's load.
        Path dir = writeConfig("{ \"schema_version\": 1, \"migrate\": { \"foreignKeyIndexes\": true, "
            + "\"conventions\": \"efcore\", \"dialect\": \"postgres\" } }");
        MigrateSettings m = NeutralConfig.read(dir).orElseThrow().getMigrateSettings();
        assertTrue(m.isForeignKeyIndexes());
        assertEquals("efcore", m.getConventions());
        assertEquals("postgres", m.getDialect());
        assertFalse("the efcore conventions already index every foreign key", m.indexesForeignKeys());

        Path loose = writeConfig("{ \"schema_version\": 1, \"migrate\": { \"foreignKeyIndexes\": \"yes\" } }");
        assertFalse(NeutralConfig.read(loose).orElseThrow().getMigrateSettings().isForeignKeyIndexes());
        Path none = writeConfig("{ \"schema_version\": 1 }");
        assertSame(MigrateSettings.DEFAULT, NeutralConfig.read(none).orElseThrow().getMigrateSettings());
    }

    @Test
    public void nonStringSourceValueRaises() throws IOException {
        Path dir = writeConfig("{ \"schema_version\": 1, \"sources\": [ { \"path\": 123 } ] }");
        MetaDataException ex = assertThrows(MetaDataException.class, () -> NeutralConfig.read(dir));
        assertEquals(ErrorCode.ERR_BAD_ATTR_VALUE, ex.getCode().orElseThrow());
    }

    @Test
    public void schemaVersionAsFloatLiteralIsAcceptedLikeTheOtherThreePorts() throws IOException {
        // `schema_version: 1.0` is valid JSON, equal to 1, and every other port
        // accepts it (C#'s NeutralConfigTests.cs pins the identical case).
        Path dir = writeConfig("{ \"schema_version\": 1.0, \"sources\": [ { \"path\": \"model\" } ] }");
        NeutralConfig cfg = NeutralConfig.read(dir).orElseThrow();
        assertEquals(1, cfg.getSources().size());
    }

    @Test
    public void unquotedKeysAndSingleQuotedStringsAreRejected() throws IOException {
        // F8 — Gson's `JsonParser.parseString` ALWAYS parses leniently regardless
        // of any JsonReader configuration (a well-known Gson quirk: both
        // `JsonParser.parseReader` and `Gson.fromJson(JsonReader, ...)` force
        // `setLenient(true)` internally before walking the reader). That silently
        // accepted unquoted keys and single-quoted strings — syntax the class
        // javadoc promises is rejected, and which TS's `JSON.parse`, Python's
        // `json.loads`, and C#'s `System.Text.Json` all reject.
        Path dir = writeConfig("{schema_version: 1, sources: [{path: 'model'}]}");
        MetaDataException ex = assertThrows(MetaDataException.class, () -> NeutralConfig.read(dir));
        assertEquals(ErrorCode.ERR_MALFORMED_JSON, ex.getCode().orElseThrow());
    }

    @Test
    public void nanAndInfinityLiteralsAreRejected() throws IOException {
        // Same Gson-leniency quirk as above, for the numeric-literal extensions
        // (`NaN` / `Infinity` / `-Infinity`) lenient mode also accepts.
        Path dir = writeConfig("{ \"schema_version\": NaN, \"sources\": [] }");
        MetaDataException ex = assertThrows(MetaDataException.class, () -> NeutralConfig.read(dir));
        assertEquals(ErrorCode.ERR_MALFORMED_JSON, ex.getCode().orElseThrow());
    }

    @Test
    public void schemaVersionNonIntegralRaisesRatherThanTruncating() throws IOException {
        // Regression: Gson's JsonPrimitive#getAsInt() TRUNCATES a non-integral
        // BigDecimal instead of raising, so `schema_version: 1.5` used to read as
        // 1 and pass silently. Comparing as a double (NeutralConfig.java) catches it.
        Path dir = writeConfig("{ \"schema_version\": 1.5, \"sources\": [] }");
        MetaDataException ex = assertThrows(MetaDataException.class, () -> NeutralConfig.read(dir));
        assertEquals(ErrorCode.ERR_BAD_ATTR_VALUE, ex.getCode().orElseThrow());
    }

    @Test
    public void unknownNamingStrategyErrorIncludesOriginAndSetting() {
        MetaDataException ex = assertThrows(MetaDataException.class, () -> NeutralConfig.parse(
            "{\"schema_version\":1,\"naming\":{\"columns\":\"unknown-rule\"}}",
            "classpath:.metaobjects/config.json"));
        assertEquals(ErrorCode.ERR_BAD_ATTR_VALUE, ex.getCode().orElseThrow());
        assertTrue(ex.getMessage(), ex.getMessage().contains("classpath:.metaobjects/config.json"));
        assertTrue(ex.getMessage(), ex.getMessage().contains("naming.columns"));
    }

    @Test
    public void anUnknownTopLevelKeyIsIgnoredNotRefused() {
        NeutralConfig cfg = NeutralConfig.parse(
            "{\"schema_version\":1,\"someFutureKey\":{\"x\":1},\"naming\":{\"columns\":\"literal\"}}", "test");
        assertEquals("literal", cfg.getPhysicalNaming().columns());
    }

    // FR-023 — `dependencies`, `scope.include` and `migrate.scope` are validated as in TS/Python.

    private static NeutralConfig dep(String dependenciesJson) {
        return NeutralConfig.parse("{\"schema_version\":1,\"dependencies\":" + dependenciesJson + "}", "test");
    }

    private static void assertBadAttr(String dependenciesJson) {
        MetaDataException e = assertThrows(MetaDataException.class, () -> dep(dependenciesJson));
        assertEquals(ErrorCode.ERR_BAD_ATTR_VALUE, e.getCode().orElse(null));
    }

    @Test
    public void readsADeclaredPathDependency() {
        NeutralConfig cfg = dep("[{\"name\":\"acme-common\",\"path\":\"../acme/metaobjects\"}]");
        assertEquals(1, cfg.getDependencies().size());
        assertEquals("acme-common", cfg.getDependencies().get(0).get("name"));
    }

    @Test
    public void refusesABadDependencyName() {
        assertBadAttr("[{\"name\":\"Acme Common\",\"path\":\"../a\"}]");
    }

    @Test
    public void refusesADependencyWithTwoTransports() {
        assertBadAttr("[{\"name\":\"a\",\"path\":\"../a\",\"npm\":\"@x/y\"}]");
    }

    @Test
    public void refusesADuplicateDependencyName() {
        assertBadAttr("[{\"name\":\"a\",\"path\":\"../a\"},{\"name\":\"a\",\"path\":\"../b\"}]");
    }

    @Test
    public void refusesAnUnknownDependencyKey() {
        assertBadAttr("[{\"name\":\"a\",\"path\":\"../a\",\"bogus\":1}]");
    }

    @Test
    public void refusesDirBesideAPathTransport() {
        assertBadAttr("[{\"name\":\"a\",\"path\":\"../a\",\"dir\":\"x\"}]");
    }

    @Test
    public void readsMavenAndNugetDependenciesWithTheirVersionAndDir() {
        NeutralConfig cfg = dep("[{\"name\":\"a\",\"maven\":\"com.acme:model\",\"version\":\"1.0.0\",\"dir\":\"shared\"},"
                + "{\"name\":\"b\",\"nuget\":\"Acme.Model\",\"version\":\"1.0\"}]");
        assertEquals("com.acme:model", cfg.getDependencies().get(0).get("maven"));
        assertEquals("1.0.0", cfg.getDependencies().get(0).get("version"));
        assertEquals("shared", cfg.getDependencies().get(0).get("dir"));
        assertEquals("Acme.Model", cfg.getDependencies().get(1).get("nuget"));
        assertEquals("1.0", cfg.getDependencies().get(1).get("version"));
    }

    @Test
    public void refusesAPackagedTransportWithoutAVersion() {
        assertBadAttr("[{\"name\":\"a\",\"maven\":\"com.acme:model\"}]");
        assertBadAttr("[{\"name\":\"a\",\"nuget\":\"Acme.Model\",\"version\":\"\"}]");
    }

    @Test
    public void refusesAVersionBesideAnotherTransport() {
        assertBadAttr("[{\"name\":\"a\",\"npm\":\"@x/y\",\"version\":\"1.0.0\"}]");
    }

    // ADR-0066 — the `rules` and `verify` blocks. An absent key takes its default; a mistake is
    // refused rather than silently defaulted, because a defaulted typo would change what verify reports.

    @Test
    public void rulesSettingsAbsentKeysTakeTheDefaults() throws IOException {
        Path dir = writeConfig("{ \"schema_version\": 1 }");
        assertEquals(RulesSettings.DEFAULT, NeutralConfig.read(dir).orElseThrow().getRulesSettings());
        assertEquals("derive", RulesSettings.DEFAULT.permissionNames().wireName());
        assertEquals("warn", RulesSettings.DEFAULT.lifecycleUnreachable().wireName());
        assertEquals("warn", RulesSettings.DEFAULT.requirementsMissing().wireName());
        assertEquals("optional", RulesSettings.DEFAULT.requirementsLevels().wireName());
        assertNull(RulesSettings.DEFAULT.requirementsLevelOne());
        assertEquals(java.util.List.of(), RulesSettings.DEFAULT.requirementsAnswered());
        assertFalse(RulesSettings.DEFAULT.refusesBeforeGenerating());
    }

    private RulesSettings requirements(String settings) throws IOException {
        Path dir = writeConfig("{ \"schema_version\": 1, \"verify\": { \"requirements\": { " + settings + " } } }");
        return NeutralConfig.read(dir).orElseThrow().getRulesSettings();
    }

    /** ADR-0057 Amendment 3: each one alone also stops code generation. */
    @Test
    public void requirementLevelSettingsAreRead() throws IOException {
        RulesSettings levels = requirements("\"levels\": \"required\"");
        assertEquals("required", levels.requirementsLevels().wireName());
        assertTrue(levels.refusesBeforeGenerating());

        assertEquals(Long.valueOf(0), requirements("\"levelOne\": 0").requirementsLevelOne());
        assertEquals(Long.valueOf(2), requirements("\"levelOne\": 2.0").requirementsLevelOne());
        assertTrue(requirements("\"levelOne\": 0").refusesBeforeGenerating());

        RulesSettings answered = requirements("\"answered\": [\"acme::defaults\"]");
        assertEquals(java.util.List.of("acme::defaults"), answered.requirementsAnswered());
        assertTrue(answered.refusesBeforeGenerating());

        assertFalse(requirements("\"levels\": \"optional\", \"answered\": []").refusesBeforeGenerating());
        assertFalse(requirements("\"verified\": \"required\"").refusesBeforeGenerating());
    }

    @Test
    public void aWrongRequirementLevelSettingIsRefusedByName() throws IOException {
        String[][] mistakes = {
            {"levels", "\"yes\""}, {"levels", "true"}, {"levels", "null"},
            {"levelOne", "-1"}, {"levelOne", "1.5"}, {"levelOne", "true"}, {"levelOne", "\"1\""}, {"levelOne", "null"},
            {"answered", "\"x\""}, {"answered", "[\"\"]"}, {"answered", "[1]"}, {"answered", "null"},
        };
        for (String[] m : mistakes) {
            MetaDataException ex = assertThrows(m[0] + ": " + m[1], MetaDataException.class,
                    () -> requirements("\"" + m[0] + "\": " + m[1]));
            assertEquals(ErrorCode.ERR_BAD_ATTR_VALUE, ex.getCode().orElseThrow());
            assertTrue(ex.getMessage(), ex.getMessage().contains("\"verify.requirements." + m[0] + "\""));
        }
    }

    @Test
    public void rulesSettingsEveryKeyIsRead() throws IOException {
        Path dir = writeConfig("{ \"schema_version\": 1, "
                + "\"rules\": { \"permissions\": { \"names\": \"require\" }, "
                + "\"lifecycle\": { \"create\": \"any\", \"commands\": \"none\" } }, "
                + "\"verify\": { \"handEdits\": \"fail\", \"lifecycle\": { \"unreachable\": \"error\" }, "
                + "\"requirements\": { \"missing\": \"off\" } } }");
        RulesSettings s = NeutralConfig.read(dir).orElseThrow().getRulesSettings();
        assertEquals("require", s.permissionNames().wireName());
        assertEquals("any", s.lifecycleCreate().wireName());
        assertEquals("none", s.lifecycleCommands().wireName());
        assertEquals("error", s.lifecycleUnreachable().wireName());
        assertEquals("off", s.requirementsMissing().wireName());
    }

    @Test
    public void rulesSettingsMistakesAreRefusedNotDefaulted() throws IOException {
        String[] mistakes = {
            "\"rules\": { \"permission\": { \"names\": \"advise\" } }",
            "\"rules\": { \"lifecycle\": { \"initial\": \"any\" } }",
            "\"rules\": { \"permissions\": { \"names\": \"strict\" } }",
            "\"rules\": { \"lifecycle\": { \"commands\": true } }",
            "\"rules\": \"advise\"",
            "\"rules\": null",
            "\"verify\": null",
            "\"verify\": { \"lifecycle\": { \"unreachable\": \"fail\" } }",
            "\"verify\": { \"lifecycles\": {} }",
            "\"verify\": { \"handEdits\": \"warn\" }",
            "\"verify\": { \"requirements\": { \"missing\": \"error\" } }",
            "\"verify\": { \"requirements\": { \"mising\": \"off\" } }",
            "\"verify\": { \"requirements\": \"off\" }",
        };
        for (String mistake : mistakes) {
            Path dir = writeConfig("{ \"schema_version\": 1, " + mistake + " }");
            MetaDataException ex = assertThrows(mistake, MetaDataException.class, () -> NeutralConfig.read(dir));
            assertEquals(mistake, ErrorCode.ERR_BAD_ATTR_VALUE, ex.getCode().orElseThrow());
        }
    }

    @Test
    public void librariesAbsentDefaultsToEmptyList() throws IOException {
        Path dir = writeConfig("{ \"schema_version\": 1 }");
        assertTrue(NeutralConfig.read(dir).orElseThrow().getLibraries().isEmpty());
    }

    @Test
    public void librariesReadsValidTokensAndLayers() throws IOException {
        Path dir = writeConfig("{ \"schema_version\": 1, \"libraries\": [\"timers\", \"iam\", \"iam/db\"] }");
        assertEquals(java.util.List.of("timers", "iam", "iam/db"),
                NeutralConfig.read(dir).orElseThrow().getLibraries());
    }

    @Test
    public void librariesRejectsMalformedShapes() throws IOException {
        String[] mistakes = {
            "\"libraries\": \"timers\"",
            "\"libraries\": null",
            "\"libraries\": [123]",
            "\"libraries\": [\"\"]",
            "\"libraries\": [\"   \"]"
        };
        for (String mistake : mistakes) {
            Path dir = writeConfig("{ \"schema_version\": 1, " + mistake + " }");
            MetaDataException ex = assertThrows(mistake, MetaDataException.class, () -> NeutralConfig.read(dir));
            assertEquals(mistake, ErrorCode.ERR_BAD_ATTR_VALUE, ex.getCode().orElseThrow());
        }
    }

    @Test
    public void librariesRejectsUnknownTokenNamingTokenFileAndAvailable() throws IOException {
        Path dir = writeConfig("{ \"schema_version\": 1, \"libraries\": [\"not-a-library\"] }");
        MetaDataException ex = assertThrows(MetaDataException.class, () -> NeutralConfig.read(dir));
        assertEquals(ErrorCode.ERR_UNKNOWN_LIBRARY, ex.getCode().orElseThrow());
        String msg = ex.getMessage();
        assertTrue("must name the wrong word, got: " + msg, msg.contains("not-a-library"));
        assertTrue("must name the config file, got: " + msg, msg.contains(".metaobjects"));
        assertTrue("must name the config file, got: " + msg, msg.contains("config.json"));
        assertTrue("must list available tokens including timers and iam/db, got: " + msg,
                msg.contains("timers") && msg.contains("iam/db"));
    }
}

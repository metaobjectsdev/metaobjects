package com.metaobjects.generator.util;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.metaobjects.config.ApiSettings;
import com.metaobjects.config.RulesSettings;
import com.metaobjects.config.SourceResolver;
import com.metaobjects.loader.LoaderOptions;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.loader.uri.URIHelper;
import org.junit.Test;

import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.List;
import java.util.Map;
import java.util.stream.Stream;
import com.metaobjects.testsupport.Proof;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

/**
 * Cross-port conformance runner for {@code fixtures/security-tests-conformance/} (JVM shared walk).
 */
public class SecurityTestsConformanceTest {

    private static final ObjectMapper MAPPER = new ObjectMapper();

    private static Path corpusDir() {
        Path cur = Paths.get("").toAbsolutePath();
        while (cur != null) {
            Path candidate = cur.resolve("fixtures/security-tests-conformance");
            if (Files.isDirectory(candidate)) return candidate;
            cur = cur.getParent();
        }
        throw new IllegalStateException("fixtures/security-tests-conformance not found");
    }

    @Test
    public void conformanceCorpusMatchesReference() throws Exception {
        Path dir = corpusDir();
        List<Path> caseDirs;
        try (Stream<Path> s = Files.list(dir)) {
            caseDirs = s.filter(Files::isDirectory).sorted().toList();
        }
        assertTrue("expected at least 5 conformance cases", caseDirs.size() >= 5);

        for (Path caseDir : caseDirs) {
            String name = caseDir.getFileName().toString();
            Path metaPath = caseDir.resolve("meta.json");
            MetaDataLoader loader = new MetaDataLoader(
                    LoaderOptions.create(false, false, true),
                    MetaDataLoader.SUBTYPE_MANUAL,
                    "security_tests_conformance_" + name.replace('-', '_'));
            loader.setSourceURIs(List.of(URIHelper.toURI("model:file:" + metaPath.toAbsolutePath().toString().replace('\\', '/'))));
            loader.init();

            if (Files.isRegularFile(caseDir.resolve(".metaobjects/config.json"))) {
                loader.getRoot().setPhysicalNaming(SourceResolver.resolvePhysicalNaming(caseDir));
                loader.getRoot().setApiSettings(
                        SourceResolver.discoverApiSettings(List.of(caseDir.toUri())).orElse(ApiSettings.DEFAULT));
                loader.getRoot().setRulesSettings(
                        SourceResolver.discoverRulesSettings(List.of(caseDir.toUri())).orElse(RulesSettings.DEFAULT));
            }

            String apiPrefix = "";
            List<String> expose = null;
            Path optsPath = caseDir.resolve("options.json");
            if (Files.isRegularFile(optsPath)) {
                Map<String, Object> optsMap = MAPPER.readValue(
                        Files.readString(optsPath), new TypeReference<>() {});
                if (optsMap.get("apiPrefix") instanceof String p) apiPrefix = p;
                if (optsMap.get("expose") instanceof List<?> list) {
                    expose = list.stream().map(String::valueOf).toList();
                }
            }

            SecurityTestsWalk.Plan plan = SecurityTestsWalk.planOf(
                    loader, new SecurityTestsWalk.PlanOptions(apiPrefix, expose, SecurityTestsWalk.Surface.ALL, null));
            Map<String, Object> actual = SecurityTestsWalk.toConformanceMap(plan);
            Map<String, Object> expected = MAPPER.readValue(
                    Files.readString(caseDir.resolve("expected.json")), new TypeReference<>() {});

            assertEquals("conformance mismatch on case " + name, expected, actual);
            Proof.proveFile(caseDir);
        }
    }
}

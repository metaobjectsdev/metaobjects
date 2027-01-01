package com.metaobjects.generator.spring;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.metaobjects.MetaData;
import com.metaobjects.config.DependencySet;
import com.metaobjects.generator.FileEmittingGenerator;
import com.metaobjects.generator.util.GeneratedFileWriter;
import com.metaobjects.generator.util.OperationWalk;
import com.metaobjects.loader.FileSource;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.loader.MetaDataSource;
import com.metaobjects.registry.SharedRegistryTestBase;
import com.metaobjects.testsupport.Proof;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.stream.Collectors;
import java.util.stream.Stream;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

/**
 * Shared conformance gate for call-only API skipping in Java service &amp; service-routes
 * codegen ({@code fixtures/call-only-api-conformance/cases.json}).
 */
public class CallOnlyApiConformanceTest extends SharedRegistryTestBase {

    @Rule
    public TemporaryFolder tempFolder = new TemporaryFolder();

    private static Path corpusDir() {
        return SpringTestFixtures.findCorpusRoot().getParent().resolve("call-only-api-conformance");
    }

    private static List<String> stringList(JsonArray arr) {
        List<String> out = new ArrayList<>();
        for (JsonElement el : arr) out.add(el.getAsString());
        return out;
    }

    @Test
    public void sharedCallOnlyApiConformanceCorpus() throws Exception {
        Path corpus = corpusDir();
        JsonObject doc = JsonParser.parseString(
            Files.readString(corpus.resolve("cases.json"), StandardCharsets.UTF_8)
        ).getAsJsonObject();
        JsonArray cases = doc.getAsJsonArray("cases");
        assertTrue("corpus must contain cases", cases.size() >= 3);

        for (JsonElement el : cases) {
            JsonObject c = el.getAsJsonObject();
            String name = c.get("name").getAsString();
            List<MetaDataSource> sources = new ArrayList<>();
            for (String rel : stringList(c.getAsJsonArray("files"))) {
                sources.add(new FileSource(corpus.resolve(rel)));
            }
            Set<String> importedPackages = new HashSet<>(stringList(c.getAsJsonArray("importedPackages")));
            List<String> expectedOps = stringList(c.getAsJsonArray("expectedOperations")).stream().sorted().toList();
            List<String> expectedSkipped = stringList(c.getAsJsonArray("expectedSkippedApis")).stream().sorted().toList();

            MetaDataLoader loader = new MetaDataLoader("call-only-" + name);
            loader.getRoot().setDependencySet(DependencySet.ofImportedPackages(importedPackages));
            loader.load(sources);
            assertTrue(name + ": load errors: " + loader.getErrors(), loader.getErrors().isEmpty());

            List<String> skipped = OperationWalk.callOnlyApisOf(loader.getRoot()).stream()
                .map(MetaData::getName).sorted().toList();
            assertEquals(name + ": skipped APIs", expectedSkipped, skipped);

            List<String> warnings = new ArrayList<>();
            List<OperationWalk.Package> pkgs = OperationWalk.packagesOf(loader.getRoot(), warnings::add);
            List<String> actualOps = pkgs.stream()
                .flatMap(p -> p.operations().stream())
                .map(OperationWalk.Operation::name)
                .sorted()
                .toList();
            assertEquals(name + ": operations", expectedOps, actualOps);

            if (expectedSkipped.isEmpty()) {
                assertTrue(name + ": unexpected warnings: " + warnings, warnings.isEmpty());
            } else {
                assertEquals(name + ": warning count", expectedSkipped.size(), warnings.size());
                for (String apiKey : expectedSkipped) {
                    assertTrue(name + ": warning must name " + apiKey + ": " + warnings,
                        warnings.stream().anyMatch(w -> w.contains(apiKey) && w.contains("grant.api")));
                }
            }

            // Full generator run: SpringServiceGenerator + SpringServiceRoutesGenerator
            Path outDir = tempFolder.newFolder("out-" + name).toPath();
            SpringServiceGenerator svc = new SpringServiceGenerator();
            svc.setArgs(Map.of("outputDir", outDir.toString()));
            SpringServiceRoutesGenerator routes = new SpringServiceRoutesGenerator();
            routes.setArgs(Map.of("outputDir", outDir.toString()));
            try (var ignored = GeneratedFileWriter.beginRun()) {
                svc.execute(loader);
                routes.execute(loader);
            }
            List<String> emitted;
            try (Stream<Path> s = Files.walk(outDir)) {
                emitted = s.filter(Files::isRegularFile)
                    .map(p -> outDir.relativize(p).toString())
                    .collect(Collectors.toList());
            }
            if (expectedOps.isEmpty()) {
                assertTrue(name + ": expected no service/route files, got " + emitted, emitted.isEmpty());
            } else {
                assertTrue(name + ": expected Service file in " + emitted,
                    emitted.stream().anyMatch(p -> p.endsWith("Service.java")));
                assertTrue(name + ": expected ServiceRoutes file in " + emitted,
                    emitted.stream().anyMatch(p -> p.endsWith("ServiceRoutes.java")));
            }
            for (String apiKey : expectedSkipped) {
                assertTrue(name + ": SpringServiceGenerator warning must name " + apiKey,
                    svc.getWarnings().stream().anyMatch(w -> w.contains(apiKey)));
                assertTrue(name + ": SpringServiceRoutesGenerator warning must name " + apiKey,
                    routes.getWarnings().stream().anyMatch(w -> w.contains(apiKey)));
            }
        }
        Proof.proveCase("call-only-api-conformance");
    }
}

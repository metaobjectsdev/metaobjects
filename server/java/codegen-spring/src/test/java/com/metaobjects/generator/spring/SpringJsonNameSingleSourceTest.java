package com.metaobjects.generator.spring;

import com.metaobjects.registry.SharedRegistryTestBase;
import org.junit.Test;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.regex.Pattern;
import java.util.stream.Stream;

import static org.junit.Assert.assertTrue;

/**
 * Single-source guard for {@code @jsonName} (ADR-0079): scans Java production sources under
 * {@code server/java/{metadata,codegen-base,codegen-spring,om}/src/main/} and asserts that ONLY
 * {@code MetaField.java} (core accessor + attribute registration), {@code JsonIOConstants.java}
 * (constant definition), and {@code ValidationPhase.java} (own-attribute blank check with
 * {@code includeParentData=false}) touch {@code ATTR_JSON_NAME} / {@code ATTR_JSONNAME} /
 * {@code "jsonName"}. Every other caller must read {@code MetaField.getJsonName()} (or
 * {@code SpringNaming.fieldNamesOf(field)}).
 */
public class SpringJsonNameSingleSourceTest extends SharedRegistryTestBase {

    private static final Pattern JSON_NAME_ATTR =
        Pattern.compile("\\bATTR_JSON_NAME\\b|\\bATTR_JSONNAME\\b|\"jsonName\"");

    private static final Set<String> ALLOWED_FILES = Set.of(
        "server/java/metadata/src/main/java/com/metaobjects/field/MetaField.java",
        "server/java/metadata/src/main/java/com/metaobjects/io/json/JsonIOConstants.java",
        "server/java/metadata/src/main/java/com/metaobjects/loader/ValidationPhase.java"
    );

    @Test
    public void onlySingleSourceReadsJsonNameAttribute() throws IOException {
        Path repoRoot = SpringTestFixtures.findCorpusRoot().getParent().getParent();
        List<String> modules = List.of("metadata", "codegen-base", "codegen-spring", "om");
        List<String> violations = new ArrayList<>();

        for (String mod : modules) {
            Path srcMain = repoRoot.resolve("server/java").resolve(mod).resolve("src/main");
            if (!Files.isDirectory(srcMain)) continue;
            try (Stream<Path> walk = Files.walk(srcMain)) {
                for (Path file : walk.filter(p -> p.toString().endsWith(".java")).sorted().toList()) {
                    String rel = repoRoot.relativize(file).toString().replace('\\', '/');
                    List<String> lines = Files.readAllLines(file, StandardCharsets.UTF_8);
                    for (int i = 0; i < lines.size(); i++) {
                        String line = lines.get(i);
                        if (!JSON_NAME_ATTR.matcher(line).find()) continue;
                        if (!ALLOWED_FILES.contains(rel)) {
                            violations.add(rel + ":" + (i + 1) + ": " + line.trim());
                        } else if (rel.endsWith("ValidationPhase.java") && !line.contains(", false)")) {
                            // ValidationPhase may only read ATTR_JSON_NAME own-only (includeParentData=false)
                            // for blank-value reporting; collision detection must use field.getJsonName().
                            violations.add(rel + ":" + (i + 1)
                                + " (expected own-only check or field.getJsonName()): " + line.trim());
                        }
                    }
                }
            }
        }

        assertTrue("Unexpected direct reads of @jsonName attribute:\n" + String.join("\n", violations),
            violations.isEmpty());
    }
}

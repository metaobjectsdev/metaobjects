package com.metaobjects.generator.spring;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.metaobjects.generator.GeneratorBase;
import com.metaobjects.generator.GeneratorException;
import com.metaobjects.generator.util.RuleNamesWalk;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.registry.SharedRegistryTestBase;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.lang.reflect.Field;
import java.lang.reflect.Modifier;
import java.net.URL;
import java.net.URLClassLoader;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.function.UnaryOperator;
import java.util.stream.Collectors;
import java.util.stream.Stream;
import com.metaobjects.testsupport.Proof;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

/**
 * Java lane of {@code fixtures/rules-names-conformance}: the generated names of operations,
 * permissions, errors, lifecycles, jobs and resources, and a renamed node breaks the code that
 * used its constant.
 */
public class SpringRulesNamesConformanceTest extends SharedRegistryTestBase {

    @Rule
    public TemporaryFolder tempFolder = new TemporaryFolder();

    private static final Path CORPUS =
        SpringTestFixtures.findCorpusRoot().getParent().resolve("rules-names-conformance");

    /** The names of both generators, for the corpus model after {@code edit}. */
    private Path generate(UnaryOperator<String> edit) throws Exception {
        Path dir = tempFolder.newFolder().toPath();
        List<java.net.URI> sources = new ArrayList<>();
        try (Stream<Path> files = Files.list(CORPUS.resolve("model"))) {
            for (Path p : files.sorted().collect(Collectors.toList())) {
                Path copy = dir.resolve(p.getFileName());
                Files.writeString(copy, edit.apply(Files.readString(p)));
                sources.add(copy.toUri());
            }
        }
        MetaDataLoader loader = MetaDataLoader.fromUris("rules-names", sources);
        Path out = tempFolder.newFolder().toPath();
        for (GeneratorBase gen : List.of(new SpringNamesGenerator(), new SpringRulesNamesGenerator())) {
            gen.setArgs(Map.of("outputDir", out.toString()));
            gen.execute(loader);
        }
        return out;
    }

    private static String member(String name) {
        return SpringNamesGenerator.namesMember(name);
    }

    private static String type(String name) {
        return RuleNamesWalk.typeIdent(name);
    }

    private static String text(JsonNode node, String key) {
        return node.get(key).isNull() ? null : node.get(key).asText();
    }

    private static String joined(JsonNode array) {
        List<String> out = new ArrayList<>();
        array.forEach(n -> out.add(n.asText()));
        return String.join(",", out);
    }

    /** Every constant the fixture calls for, by the path code reads it at. */
    private static Map<String, String> expectedConstants() throws Exception {
        JsonNode expected = new ObjectMapper().readTree(CORPUS.resolve("expected.json").toFile());
        Map<String, String> all = new TreeMap<>();
        for (JsonNode p : expected.get("packages")) {
            String at = text(p, "package").replace("::", ".");
            all.put(at + ".RulePermissions.ALL", joined(p.get("permissions")));
            all.put(at + ".RuleErrorCodes.BUSINESS_ERRORS", joined(p.get("businessErrors")));
            expected.get("shellErrors").forEach(c -> all.put(at + ".RuleErrorCodes." + member(c.asText()), c.asText()));
        }
        for (JsonNode l : expected.get("lifecycles")) {
            String at = text(l, "package").replace("::", ".") + "." + text(l, "entity") + "Rules." + type(text(l, "field"));
            all.put(at + ".FIELD", text(l, "field"));
            all.put(at + ".INITIAL", text(l, "initial"));
            all.put(at + ".TERMINAL_STATES", joined(l.get("terminal")));
            l.get("states").forEach(s -> all.put(at + ".States." + member(s.asText()), s.asText()));
            for (JsonNode t : l.get("transitions")) {
                all.put(at + ".Transitions." + member(text(t, "name")), text(t, "name"));
                if (text(t, "permission") != null) all.put(at + ".Permissions." + member(text(t, "name")), text(t, "permission"));
            }
        }
        for (JsonNode api : expected.get("apis")) {
            String cls = text(api, "package").replace("::", ".") + "." + text(api, "name") + "Operations";
            all.put(cls + ".API_FULL_NAME", text(api, "fullName"));
            for (JsonNode op : api.get("operations")) {
                String at = cls + "." + type(text(op, "name"));
                all.put(at + ".NAME", text(op, "name"));
                if (text(op, "permission") != null) all.put(at + ".PERMISSION", text(op, "permission"));
                op.get("errors").forEach(e -> all.put(at + ".Errors." + member(e.asText()), e.asText()));
            }
        }
        for (JsonNode system : expected.get("systems")) {
            String at = text(system, "package").replace("::", ".") + "." + text(system, "name");
            for (JsonNode job : system.get("jobs")) {
                String nested = at + "Jobs." + type(text(job, "name"));
                all.put(nested + ".NAME", text(job, "name"));
                all.put(nested + ".SCHEDULE", text(job, "schedule"));
                all.put(nested + ".TIME_ZONE", text(job, "timeZone"));
                all.put(at + "Jobs." + member(text(job, "name")) + "_FULL_NAME", text(job, "fullName"));
            }
            for (JsonNode r : system.get("resources")) {
                String prefix = at + "Resources." + member(text(r, "name"));
                all.put(prefix + "_NAME", text(r, "name"));
                all.put(prefix + "_KIND", text(r, "kind"));
                all.put(prefix + "_FULL_NAME", text(r, "fullName"));
            }
        }
        return all;
    }

    private static String valueOf(Object o) throws Exception {
        if (o instanceof Enum<?>) return (String) o.getClass().getMethod("value").invoke(o);
        if (o instanceof List<?> list) {
            List<String> out = new ArrayList<>();
            for (Object item : list) out.add(valueOf(item));
            return String.join(",", out);
        }
        return (String) o;
    }

    @Test
    public void everyNameInTheModelHasItsConstantAndNothingElseDoes() throws Exception {
        Path out = generate(s -> s);
        Path classes = tempFolder.newFolder().toPath();
        SpringTestFixtures.compileGenerated(out, classes);
        Map<String, String> constants = new TreeMap<>();
        List<String> types;
        try (Stream<Path> s = Files.walk(classes)) {
            types = s.map(p -> classes.relativize(p).toString()).filter(p -> p.endsWith(".class"))
                .map(p -> p.replace(".class", "").replace('/', '.')).filter(p -> !p.matches(".*\\.\\w+Names")).toList();
        }
        try (URLClassLoader loader = new URLClassLoader(new URL[] {classes.toUri().toURL()})) {
            for (String name : types) {
                for (Field f : loader.loadClass(name).getDeclaredFields()) {
                    if (f.isSynthetic() || !Modifier.isStatic(f.getModifiers())) continue;
                    constants.put(name.replace('$', '.') + "." + f.getName(), valueOf(f.get(null)));
                }
            }
        }
        assertEquals(expectedConstants(), constants);
        Proof.proveCase("rules-names-conformance/expected");
    }

    @Test
    public void renamingAnOperationAJobOrAResourceBreaksCodeThatUsedItsConstant() throws Exception {
        String consumer = """
            class Consumer {
                static final String[] USED = {
                    acme.shipping.ShippingOperations.PriceCheck.NAME,
                    acme.shipping.WarehouseJobs.NIGHTLY_EXPORT_FULL_NAME,
                    acme.shipping.WarehouseResources.DROPS_FULL_NAME,
                };
            }
            """;
        Path before = generate(s -> s);
        Files.writeString(before.resolve("Consumer.java"), consumer);
        SpringTestFixtures.compileGenerated(before, tempFolder.newFolder().toPath());

        Path after = generate(s -> s.replace("\"priceCheck\"", "\"quotePrice\"")
            .replace("\"drops\"", "\"uploads\"").replace("\"nightlyExport\"", "\"eveningExport\""));
        SpringTestFixtures.compileGenerated(after, tempFolder.newFolder().toPath());
        Files.writeString(after.resolve("Consumer.java"), consumer);
        Throwable failure = assertThrows(Throwable.class,
            () -> SpringTestFixtures.compileGenerated(after, tempFolder.newFolder().toPath()));
        // The message ends with a dump of every source; only the compiler's part counts.
        String diagnostics = failure.getMessage().split("\n=== ")[0];
        for (String old : List.of("PriceCheck", "NIGHTLY_EXPORT_FULL_NAME", "DROPS_FULL_NAME")) {
            assertTrue(diagnostics, diagnostics.contains(old));
        }
    }

    @Test
    public void aNamesFileNeverTakesTheNameOfAnObject() throws Exception {
        for (String taken : List.of("WarehouseResources", "ShippingOperations", "RuleErrorCodes")) {
            Path out = generate(s -> s.replace("\"PriceCheckInput\"", "\"" + taken + "\""));
            assertFalse(taken, Files.exists(out.resolve("acme/shipping/" + taken + ".java")));
            assertTrue(taken, Files.exists(out.resolve("acme/shipping/returns/" + taken + ".java")));
        }
    }

    @Test
    public void twoNamesThatFoldIntoOneConstantAreRefusedNamingBoth() {
        GeneratorException operations = assertThrows(GeneratorException.class,
            () -> generate(s -> s.replace("\"openShipments\"", "\"price_check\"")));
        assertTrue(operations.getMessage(), operations.getMessage().contains("\"priceCheck\"")
            && operations.getMessage().contains("\"price_check\""));
        GeneratorException resources = assertThrows(GeneratorException.class,
            () -> generate(s -> s.replace("\"labelJobs\"", "\"drops_full\"")));
        assertTrue(resources.getMessage(), resources.getMessage().contains("'drops'")
            && resources.getMessage().contains("'drops_full'"));
    }
}

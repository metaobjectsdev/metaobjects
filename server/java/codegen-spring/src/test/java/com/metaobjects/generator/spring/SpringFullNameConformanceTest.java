package com.metaobjects.generator.spring;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.registry.SharedRegistryTestBase;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.lang.reflect.Field;
import java.net.URL;
import java.net.URLClassLoader;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.TreeSet;
import java.util.function.UnaryOperator;
import java.util.stream.Collectors;
import java.util.stream.Stream;
import com.metaobjects.testsupport.Proof;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

/**
 * Java lane of {@code fixtures/full-name-conformance}: every object's generated names class
 * carries the object's own full name, and a renamed object breaks the code that used it.
 */
public class SpringFullNameConformanceTest extends SharedRegistryTestBase {

    @Rule
    public TemporaryFolder tempFolder = new TemporaryFolder();

    private static final Path CORPUS =
        SpringTestFixtures.findCorpusRoot().getParent().resolve("full-name-conformance");

    private Path generate(UnaryOperator<String> edit, String... entities) throws Exception {
        Path dir = tempFolder.newFolder().toPath();
        List<java.net.URI> sources = new ArrayList<>();
        try (Stream<Path> files = Files.list(CORPUS.resolve("model"))) {
            for (Path p : files.sorted().collect(Collectors.toList())) {
                Path copy = dir.resolve(p.getFileName());
                Files.writeString(copy, edit.apply(Files.readString(p)));
                sources.add(copy.toUri());
            }
        }
        return generate(MetaDataLoader.fromUris("full-names", sources), entities);
    }

    private Path generate(MetaDataLoader loader, String... entities) throws Exception {
        Path out = tempFolder.newFolder().toPath();
        SpringNamesGenerator gen = new SpringNamesGenerator();
        gen.setEntities(List.of(entities));
        gen.setArgs(Map.of("outputDir", out.toString()));
        gen.execute(loader);
        return out;
    }

    private static Set<String> filesUnder(Path out) throws Exception {
        try (Stream<Path> s = Files.walk(out)) {
            return s.filter(Files::isRegularFile).map(p -> out.relativize(p).toString())
                .collect(Collectors.toCollection(TreeSet::new));
        }
    }

    private static List<String> strings(JsonNode array) {
        List<String> out = new ArrayList<>();
        array.forEach(n -> out.add(n.asText()));
        return out;
    }

    /** The class's String constants: its own ones, or with {@code inherited} all it resolves. */
    private static Map<String, String> constants(Class<?> c, boolean inherited) throws Exception {
        Map<String, String> out = new TreeMap<>();
        for (Field f : inherited ? c.getFields() : c.getDeclaredFields()) {
            if (f.getType() == String.class) out.putIfAbsent(f.getName(), (String) f.get(null));
        }
        return out;
    }

    @Test
    public void everyObjectNamesItself() throws Exception {
        JsonNode expected = new ObjectMapper().readTree(CORPUS.resolve("expected.json").toFile()).get("objects");
        Path out = generate(s -> s);
        // Exactly one file per listed object, so an object the corpus says has no file has none.
        Set<String> paths = new TreeSet<>();
        expected.forEach(o -> paths.add(o.get("fullName").asText().replace("::", "/") + "Names.java"));
        assertEquals(paths, filesUnder(out));

        Path classes = tempFolder.newFolder().toPath();
        SpringTestFixtures.compileGenerated(out, classes);
        try (URLClassLoader loader = new URLClassLoader(new URL[] {classes.toUri().toURL()})) {
            for (JsonNode o : expected) {
                String fullName = o.get("fullName").asText();
                Class<?> type = loader.loadClass(fullName.replace("::", ".") + "Names");
                Map<String, String> own = constants(type, false);
                Map<String, String> all = constants(type, true);
                assertEquals(o.get("name").asText(), own.get("NAME"));
                assertEquals(fullName, own.get("FULL_NAME"));
                assertEquals(o.get("subType").asText(), own.get("SUB_TYPE"));
                Set<String> fields = strings(o.get("fields")).stream()
                    .map(f -> SpringNamesGenerator.namesMember(f) + "_FIELD").collect(Collectors.toCollection(TreeSet::new));
                assertTrue(fullName + ": " + all.keySet(), all.keySet().containsAll(fields));
                switch (o.get("form").asText()) {
                    case "names" -> {
                        // Only what is true of an object with no table: no empty source, column or key.
                        fields.addAll(List.of("TYPE", "SUB_TYPE", "NAME", "FULL_NAME"));
                        assertEquals(fields, all.keySet());
                        assertThrows(NoSuchFieldException.class, () -> type.getField("COLUMNS_BY_FIELD"));
                    }
                    case "fragment" ->
                        assertTrue(fullName, all.keySet().stream().noneMatch(k -> k.startsWith("SOURCE_")));
                    default -> assertTrue(fullName, own.entrySet().stream().anyMatch(e ->
                        e.getKey().startsWith("SOURCE_PRIMARY_") && e.getValue().equals(o.get("physical").asText())));
                }
            }
        }
        Proof.proveCase("full-name-conformance/expected");
    }

    @Test
    public void renamingAnObjectBreaksCodeThatUsedItsConstant() throws Exception {
        String consumer = """
            class Consumer {
                static final String[] USED =
                    { acme.shipping.ShipmentNames.FULL_NAME, acme.shipping.AddressNames.FULL_NAME };
            }
            """;
        Path before = generate(s -> s);
        Files.writeString(before.resolve("Consumer.java"), consumer);
        SpringTestFixtures.compileGenerated(before, tempFolder.newFolder().toPath());

        Path after = generate(s -> s
            .replace("\"Shipment\"", "\"Consignment\"").replace("\"Shipment.", "\"Consignment.")
            .replace("\"Address\"", "\"PostalAddress\""));
        SpringTestFixtures.compileGenerated(after, tempFolder.newFolder().toPath());
        Files.writeString(after.resolve("Consumer.java"), consumer);
        Throwable failure = assertThrows(Throwable.class,
            () -> SpringTestFixtures.compileGenerated(after, tempFolder.newFolder().toPath()));
        // The message ends with a dump of every source; only the compiler's part counts.
        String diagnostics = failure.getMessage().split("\n=== ")[0];
        assertTrue(diagnostics, diagnostics.contains("ShipmentNames"));
        assertTrue(diagnostics, diagnostics.contains("AddressNames"));
    }

    @Test
    public void anObjectItselfCalledAddressNamesKeepsItsName() throws Exception {
        // The value object's class would be generated over the other object's own class.
        Path out = generate(s -> s.replace("\"ReturnLabel\"", "\"AddressNames\""), "Address");
        assertEquals(Set.of("acme/shipping/returns/AddressNames.java"), filesUnder(out));
    }

    @Test
    public void whatAFileHoldsDoesNotDependOnTheSelection() throws Exception {
        // A concrete value object a stored object extends is that object's column fragment.
        String model = """
            { "metadata.root": { "package": "acme::probe", "children": [
              { "object.value": { "name": "Audit", "children": [ { "field.string": { "name": "createdBy" } } ] } },
              { "object.entity": { "name": "Order", "extends": "Audit", "children": [
                { "source.rdb": { "@table": "orders" } },
                { "field.long": { "name": "id" } },
                { "identity.primary": { "name": "pk", "@fields": "id" } } ] } } ] } }
            """;
        MetaDataLoader loader = SpringTestFixtures.loadFixture(tempFolder.newFolder().toPath(), "probe", model);
        String whole = Files.readString(generate(loader).resolve("acme/probe/AuditNames.java"));
        assertTrue(whole, whole.contains("CREATED_BY_COLUMN = \"created_by\";"));
        assertEquals(whole, Files.readString(generate(loader, "Audit").resolve("acme/probe/AuditNames.java")));
    }

    @Test
    public void aValueObjectWhoseFieldNamesCollideIsLeftOutAndTheRunGoesOn() throws Exception {
        Path out = generate(s -> s
            .replace("\"name\": \"street\"", "\"name\": \"street_line\"")
            .replace("\"name\": \"postCode\"", "\"name\": \"streetLine\""));
        Set<String> files = filesUnder(out);
        assertFalse(files.toString(), files.contains("acme/shipping/AddressNames.java"));
        assertTrue(files.toString(), files.contains("acme/shipping/ShipmentNames.java"));
    }
}

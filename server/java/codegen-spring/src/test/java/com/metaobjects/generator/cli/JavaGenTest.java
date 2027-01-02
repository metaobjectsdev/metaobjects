package com.metaobjects.generator.cli;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.metaobjects.testsupport.Proof;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.PrintStream;
import java.io.Reader;
import java.net.URISyntaxException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.FileTime;
import java.util.List;
import java.util.Set;
import java.util.TreeSet;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Collectors;
import java.util.stream.Stream;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

/**
 * The {@code cli} jar's {@code gen} command, run in-process: what it writes, the project settings it
 * honours, and how it refuses. That it gives the same files as {@code mvn metaobjects:generate} is
 * held by the plugin's {@code JavaCliSameOutputTest}; that the shaded jar boots is held by
 * {@code scripts/java-cli-smoke.sh}.
 */
public class JavaGenTest {

    @Rule
    public TemporaryFolder tmp = new TemporaryFolder();

    private Path project;
    private final ByteArrayOutputStream out = new ByteArrayOutputStream();
    private final ByteArrayOutputStream err = new ByteArrayOutputStream();

    @Before
    public void aProjectWithTheModel() throws IOException, URISyntaxException {
        project = tmp.newFolder("project").toPath();
        Path model = Path.of(JavaGenTest.class.getResource("/cli/meta.shop.json").toURI());
        Files.createDirectories(project.resolve("build"));
        Files.copy(model, project.resolve("build/meta.json"));
    }

    private int gen(String... extra) {
        String[] base = {"gen", "--model", "build/meta.json", "--project", project.toString(), "--out", "src-gen"};
        String[] args = new String[base.length + extra.length];
        System.arraycopy(base, 0, args, 0, base.length);
        System.arraycopy(extra, 0, args, base.length, extra.length);
        return run(args);
    }

    private int run(String... args) {
        out.reset();
        err.reset();
        return JavaGen.run(args, new PrintStream(out, true, StandardCharsets.UTF_8),
                new PrintStream(err, true, StandardCharsets.UTF_8));
    }

    private String read(String rel) throws IOException {
        return Files.readString(project.resolve(rel), StandardCharsets.UTF_8);
    }

    private List<String> files(String rel) throws IOException {
        try (Stream<Path> s = Files.walk(project.resolve(rel))) {
            return s.filter(Files::isRegularFile).map(p -> project.resolve(rel).relativize(p).toString())
                    .sorted().collect(Collectors.toList());
        }
    }

    @Test
    public void namesAndDtoWriteTheConstantsTheDtoAndTheSharedEnum() throws IOException {
        assertEquals(err.toString(), 0, gen("--generators", "names,value-object,dto"));

        assertEquals(List.of("shop/OrderDto.java", "shop/OrderNames.java", "shop/OrderPatch.java",
                "shop/Priority.java"), files("src-gen"));
        String names = read("src-gen/shop/OrderNames.java");
        assertTrue(names, names.contains("public static final String SOURCE_PRIMARY_TABLE = \"orders\";"));
        assertTrue(names, names.contains("public static final String CUSTOMER_NAME_COLUMN = \"customer_name\";"));
        String priority = read("src-gen/shop/Priority.java");
        assertTrue(priority, priority.contains("public enum Priority"));
        assertTrue(priority, priority.contains("HIGH(30)"));
        // The codegen hash manifest is kept where the plugin keeps it.
        assertTrue(Files.isRegularFile(project.resolve(".metaobjects/.gen-state/.hashes/shop.json")));
    }

    @Test
    public void namesAloneNeedsNothingElse() throws IOException {
        assertEquals(err.toString(), 0, gen("--generators", "names"));
        assertEquals(List.of("shop/OrderNames.java"), files("src-gen"));
    }

    @Test
    public void theProjectsNamingConfigChangesTheColumnConstants() throws IOException {
        Files.createDirectories(project.resolve(".metaobjects"));
        Files.writeString(project.resolve(".metaobjects/config.json"),
                "{\"schema_version\":1,\"naming\":{\"columns\":\"literal\"}}");

        assertEquals(err.toString(), 0, gen("--generators", "names"));

        String names = read("src-gen/shop/OrderNames.java");
        assertTrue(names, names.contains("public static final String CUSTOMER_NAME_COLUMN = \"customerName\";"));
    }

    @Test
    public void aSecondRunRewritesNothing() throws IOException {
        assertEquals(0, gen("--generators", "names,value-object,dto"));
        FileTime past = FileTime.fromMillis(1_000_000_000_000L);
        for (String f : files("src-gen")) Files.setLastModifiedTime(project.resolve("src-gen").resolve(f), past);

        assertEquals(err.toString(), 0, gen("--generators", "names,value-object,dto"));

        for (String f : files("src-gen")) {
            assertEquals(f, past, Files.getLastModifiedTime(project.resolve("src-gen").resolve(f)));
        }
    }

    @Test
    public void aHandEditedFileIsKeptAndNamed() throws IOException {
        assertEquals(0, gen("--generators", "names"));
        Path names = project.resolve("src-gen/shop/OrderNames.java");
        String edited = Files.readString(names) + "// mine\n";
        Files.writeString(names, edited);

        // A warning naming the file, never a failed run: the plugin's rule.
        assertEquals(0, gen("--generators", "names"));
        assertEquals(edited, Files.readString(names));
    }

    @Test
    public void aRenamedObjectsOldFileIsRemoved() throws IOException {
        assertEquals(0, gen("--generators", "names"));
        Files.writeString(project.resolve("build/meta.json"),
                read("build/meta.json").replace("\"name\": \"Order\"", "\"name\": \"Purchase\""));

        assertEquals(err.toString(), 0, gen("--generators", "names"));

        assertEquals(List.of("shop/PurchaseNames.java"), files("src-gen"));
    }

    /** The jar cannot see another invocation that writes the same directory (two Ant targets, say),
     *  so it judges only the files of the generators it was given. */
    @Test
    public void aDroppedGeneratorsFilesAreLeftAlone() throws IOException {
        assertEquals(0, gen("--generators", "names,value-object,dto"));
        assertEquals(0, gen("--generators", "names"));
        assertTrue(Files.isRegularFile(project.resolve("src-gen/shop/OrderDto.java")));
    }

    @Test
    public void aMissingRequiredGeneratorIsRefusedUnlessAllowed() throws IOException {
        assertEquals(1, gen("--generators", "names,dto"));
        assertTrue(err.toString(), err.toString().contains("needs \"value-object\""));
        assertTrue(err.toString(), err.toString().contains("in the same --generators"));
        assertFalse(Files.exists(project.resolve("src-gen")));

        assertEquals(err.toString(), 0, gen("--generators", "names,dto", "--allow-unmet-requires"));
        assertTrue(Files.isRegularFile(project.resolve("src-gen/shop/OrderDto.java")));
    }

    @Test
    public void twoGeneratorsWritingOneFileDifferentlyFail() throws IOException {
        Files.writeString(project.resolve("build/meta.json"), read("build/meta.json").replace(
                "\"object.entity\": {",
                "\"object.value\": { \"name\": \"Address\", \"children\": "
                        + "[ { \"field.string\": { \"name\": \"city\" } } ] } }, { \"object.entity\": {"));

        assertEquals(1, gen("--generators", "entity,value-object", "--arg", "entity.type=interface"));

        assertTrue(err.toString(), err.toString().contains("different content"));
        assertTrue(err.toString(), err.toString().contains("Address.java"));
    }

    /**
     * The refusal compares what the generators EMIT, not what reaches the disk: a hand-edited file is
     * left alone by both generators, and the two still disagree about its content.
     */
    @Test
    public void twoGeneratorsWritingOneHandEditedFileDifferentlyFail() throws IOException {
        Files.writeString(project.resolve("build/meta.json"), read("build/meta.json").replace(
                "\"object.entity\": {",
                "\"object.value\": { \"name\": \"Address\", \"children\": "
                        + "[ { \"field.string\": { \"name\": \"city\" } } ] } }, { \"object.entity\": {"));
        assertEquals(err.toString(), 0, gen("--generators", "value-object"));
        Path address = project.resolve("src-gen/shop/Address.java");
        String edited = Files.readString(address) + "// mine\n";
        Files.writeString(address, edited);

        assertEquals(1, gen("--generators", "entity,value-object", "--arg", "entity.type=interface"));

        assertTrue(err.toString(), err.toString().contains("different content"));
        assertTrue(err.toString(), err.toString().contains("Address.java"));
        assertEquals(edited, Files.readString(address));
    }

    @Test
    public void aPerGeneratorArgReachesOnlyThatGenerator() throws IOException {
        assertEquals(err.toString(), 0, gen("--generators", "names", "--arg", "names.outputDir=names-out"));
        assertEquals(List.of("shop/OrderNames.java"), files("names-out"));
        assertFalse(Files.exists(project.resolve("src-gen")));
    }

    @Test
    public void aGeneratorIsNamedByClassToo() throws IOException {
        assertEquals(err.toString(), 0,
                gen("--generators", "com.metaobjects.generator.spring.SpringNamesGenerator"));
        assertEquals(List.of("shop/OrderNames.java"), files("src-gen"));
    }

    @Test
    public void entitiesNarrowsAndAnUnknownOneIsRefused() {
        assertEquals(err.toString(), 0, gen("--generators", "names", "--entities", "Order"));
        assertEquals(1, gen("--generators", "names", "--entities", "Nope"));
        assertTrue(err.toString(), err.toString().contains("'Nope'"));
    }

    @Test
    public void anInvalidModelFailsWithTheLoadersErrors() throws IOException {
        Files.writeString(project.resolve("build/meta.json"), read("build/meta.json")
                .replace("\"@maxLength\": 80", "\"@maxLength\": 80, \"@notAnAttr\": true"));
        assertEquals(1, gen("--generators", "names"));
        assertTrue(err.toString(), err.toString().contains("loading the model failed"));
        assertTrue(err.toString(), err.toString().contains("notAnAttr"));
    }

    @Test
    public void badUsageExitsTwo() {
        assertEquals(2, run());
        assertEquals(2, run("frobnicate"));
        assertEquals(2, gen("--generators", "nope"));
        assertTrue(err.toString(), err.toString().contains("unknown generator 'nope'"));
        assertEquals(2, run("gen", "--generators", "names"));
        assertTrue(err.toString(), err.toString().contains("gen needs --model"));
        assertEquals(2, gen("--generators", "names", "--bogus"));
        assertEquals(2, gen("--generators", "names", "--arg", "novalue"));
    }

    @Test
    public void aMissingModelFileFails() {
        assertEquals(1, run("gen", "--model", "nope.json", "--project", project.toString(),
                "--generators", "names"));
        assertTrue(err.toString(), err.toString().contains("model file not found"));
    }

    @Test
    public void listNamesTheGenerators() {
        assertEquals(0, run("--list"));
        assertTrue(out.toString().lines().anyMatch(l -> l.startsWith("names ")));
        assertTrue(out.toString(), out.toString().lines()
                .anyMatch(l -> l.startsWith("dto ") && l.endsWith("(needs value-object)")));
        assertTrue(out.toString(), out.toString().lines()
                .anyMatch(l -> l.startsWith("html-docs ") && l.contains("8.5.0") && l.contains("metamodel-docs")));
        assertTrue(out.toString(), out.toString().lines()
                .anyMatch(l -> l.startsWith("ai-docs ") && l.contains("8.5.0") && l.contains("metamodel-docs")));
    }

    @Test
    public void retiredDocsGeneratorsWarnOnceAndNonRetiredWarnNothing() throws IOException {
        assertEquals(err.toString(), 0, gen("--generators", "names"));
        assertEquals("", err.toString());

        assertEquals(err.toString(), 0,
                gen("--generators", "html-docs", "--arg", "outputFilename=meta.html"));
        assertTrue(Files.isRegularFile(project.resolve("src-gen/meta.html")));
        List<String> htmlWarns = err.toString().lines().filter(l -> l.startsWith("warning: ")).toList();
        assertEquals(err.toString(), 1, htmlWarns.size());
        assertTrue(htmlWarns.get(0), htmlWarns.get(0).contains("html-docs")
                && htmlWarns.get(0).contains("metamodel-docs") && htmlWarns.get(0).contains("8.5.0"));

        assertEquals(err.toString(), 0,
                gen("--generators", "ai-docs", "--arg", "outputFilename=meta.json"));
        assertTrue(Files.isRegularFile(project.resolve("src-gen/meta.json")));
        List<String> aiWarns = err.toString().lines().filter(l -> l.startsWith("warning: ")).toList();
        assertEquals(err.toString(), 1, aiWarns.size());
        assertTrue(aiWarns.get(0), aiWarns.get(0).contains("ai-docs")
                && aiWarns.get(0).contains("metamodel-docs") && aiWarns.get(0).contains("8.5.0"));
    }

    /** ADR-0078: a command or a generator that only another language has gets its own answer. */
    @Test
    public void aFeatureOnlyAnotherLanguageHasGetsAClearAnswer() throws IOException {
        JsonObject texts;
        try (Reader in = new InputStreamReader(JavaGenTest.class.getResourceAsStream(
                "/metaobjects/port-gaps/java.json"), StandardCharsets.UTF_8)) {
            texts = JsonParser.parseReader(in).getAsJsonObject();
        }
        Set<String> rows = new TreeSet<>();
        assertFalse(texts.getAsJsonObject("commands").isEmpty());
        for (String command : texts.getAsJsonObject("commands").keySet()) {
            assertEquals(2, run(command));
            rows.add(clearRow(command));
        }
        for (String generator : texts.getAsJsonObject("generators").keySet()) {
            assertEquals(2, gen("--generators", generator));
            clearRow(generator);
        }

        Files.writeString(project.resolve("build/meta.json"), """
                { "metadata.root": { "package": "shop", "children": [
                  { "object.projection": { "name": "Totals", "children": [
                    { "source.rdb": { "@kind": "storedProc" } }, { "field.long": { "name": "total" } } ] } }
                ] } }
                """);
        assertEquals(err.toString(), 0, gen("--generators", "names"));
        assertTrue(err.toString(), err.toString().startsWith(
                "warning: Totals uses a feature that is not available in Java: stored procedures"));

        assertEquals(2, run("migrat"));
        assertTrue(err.toString(), err.toString().startsWith("error: unknown command 'migrat'"));
        for (String row : rows) Proof.proveCase("asks/" + row);
    }

    private String clearRow(String asked) {
        String answer = err.toString();
        assertTrue(answer, answer.contains("\"" + asked + "\" is not available in Java."));
        Matcher page = Pattern.compile("/docs/features/language-differences\\.md#([a-z0-9-]+)\\R$").matcher(answer);
        assertTrue(answer, page.find());
        return page.group(1);
    }
}

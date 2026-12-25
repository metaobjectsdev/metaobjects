package com.metaobjects.generator.spring;

import com.metaobjects.generator.GeneratorException;
import com.metaobjects.generator.Generator;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.registry.SharedRegistryTestBase;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import java.util.stream.Stream;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

/** ADR-0072 section 6: this port refuses to generate data access when the project sets {@code tenancy},
 * ADR-0074 when it lists {@code appendOnly} objects, and ADR-0073 when {@code api.rowCheck} is on. */
public class TenancyRefusalTest extends SharedRegistryTestBase {

    @Rule
    public TemporaryFolder tempFolder = new TemporaryFolder();

    private static final String MODEL = """
        { "metadata.root": { "package": "acme::shop", "children": [
          { "object.entity": { "name": "Item", "children": [
            { "source.rdb": { "@table": "items" } },
            { "field.long": { "name": "id" } },
            { "identity.primary": { "name": "pk", "@fields": "id" } }
          ]}}
        ]}}
        """;

    /** The project the loader walks up from: the setting is read from its {@code .metaobjects/config.json}. */
    private MetaDataLoader load() throws Exception {
        return load("\"tenancy\": { \"tenant\": \"acme::shop::Item\" }, \"verify\": { \"tenancy\": { \"globalKeys\": [] } }");
    }

    private MetaDataLoader load(String setting) throws Exception {
        Path project = tempFolder.newFolder().toPath();
        Files.createDirectories(project.resolve(".metaobjects"));
        Files.writeString(project.resolve(".metaobjects/config.json"), """
            { "schema_version": 1, %s }
            """.formatted(setting), StandardCharsets.UTF_8);
        Path meta = Files.createDirectories(project.resolve("metaobjects"));
        Files.writeString(meta.resolve("meta.shop.json"), MODEL, StandardCharsets.UTF_8);
        return MetaDataLoader.fromDirectory("tenancy", meta);
    }

    private static long filesIn(Path dir) throws Exception {
        try (Stream<Path> s = Files.walk(dir)) {
            return s.filter(Files::isRegularFile).count();
        }
    }

    @Test
    public void refusesEveryDataAccessGeneratorAndWritesNothing() throws Exception {
        assertRefused(load(), "`tenancy` is set in .metaobjects/config.json");
    }

    @Test
    public void refusesEveryDataAccessGeneratorWhenAnObjectIsAppendOnly() throws Exception {
        assertRefused(load("\"appendOnly\": [\"acme::shop::Item\"]"),
            "`appendOnly` lists objects in .metaobjects/config.json");
    }

    @Test
    public void refusesEveryDataAccessGeneratorWhenTheRowCheckIsOn() throws Exception {
        assertRefused(load("\"api\": { \"guard\": \"required\", \"rowCheck\": \"on\" }"),
            "`api.rowCheck` is on in .metaobjects/config.json");
    }

    @Test
    public void aRowCheckThatIsOffRefusesNothing() throws Exception {
        Path out = tempFolder.newFolder().toPath();
        SpringRepositoryGenerator repository = new SpringRepositoryGenerator();
        repository.setArgs(Map.of("outputDir", out.toString()));
        repository.execute(load("\"api\": { \"guard\": \"required\", \"rowCheck\": \"off\" }"));
        assertTrue(filesIn(out) > 0);
    }

    @Test
    public void anEmptyAppendOnlyListRefusesNothing() throws Exception {
        Path out = tempFolder.newFolder().toPath();
        SpringRepositoryGenerator repository = new SpringRepositoryGenerator();
        repository.setArgs(Map.of("outputDir", out.toString()));
        repository.execute(load("\"appendOnly\": []"));
        assertTrue(filesIn(out) > 0);
    }

    private void assertRefused(MetaDataLoader loader, String reason) throws Exception {
        for (Generator g : List.of(new SpringControllerGenerator(), new SpringRepositoryGenerator(),
                new SpringServiceGenerator(), new SpringServiceRoutesGenerator(),
                new SpringReportExportGenerator(), new LlmTraceHelperGenerator())) {
            Path out = tempFolder.newFolder().toPath();
            g.setArgs(Map.of("outputDir", out.toString()));
            GeneratorException e = assertThrows(g.getClass().getSimpleName(), GeneratorException.class,
                () -> g.execute(loader));
            assertTrue(e.getMessage(), e.getMessage().contains(reason));
            assertTrue(e.getMessage(), e.getMessage().contains(g.getClass().getSimpleName()));
            assertEquals(0, filesIn(out));
        }
    }

    @Test
    public void stillGeneratesTheModel() throws Exception {
        Path out = tempFolder.newFolder().toPath();
        SpringDtoGenerator dto = new SpringDtoGenerator();
        dto.setArgs(Map.of("outputDir", out.toString()));
        dto.execute(load());
        assertTrue(filesIn(out) > 0);
    }
}

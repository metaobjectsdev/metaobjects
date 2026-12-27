package com.metaobjects.generator.spring;

import com.metaobjects.generator.util.GeneratorUtil;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.registry.SharedRegistryTestBase;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Map;
import java.util.stream.Stream;

import static org.junit.Assert.assertTrue;

/** The net-bindings note carries the sentence, not the name of the constant holding it. */
public class GeneratedEditNoteNetBindingsTest extends SharedRegistryTestBase {

    @Rule
    public TemporaryFolder tmp = new TemporaryFolder();

    @Test
    public void theNetBindingsNoteCarriesTheSentence() throws Exception {
        MetaDataLoader loader = SpringTestFixtures.loadFixture(tmp.newFolder().toPath(), "netBindingsNote", """
            {"metadata.root": {"package": "acme::net", "children": [
              {"object.entity": {"name": "Host", "children": [
                {"field.long": {"name": "id"}},
                {"field.uri": {"name": "home"}},
                {"identity.primary": {"name": "pk", "@fields": "id"}}
              ]}}
            ]}}
            """);
        Path out = tmp.newFolder().toPath();
        SpringDtoGenerator generator = new SpringDtoGenerator();
        generator.setArgs(Map.of("outputDir", out.toString()));
        generator.execute(loader);

        Path bindings;
        try (Stream<Path> files = Files.walk(out)) {
            bindings = files.filter(p -> p.endsWith("MetaNetBindings.java")).findFirst().orElseThrow();
        }
        String source = Files.readString(bindings);
        assertTrue(source, source.contains(" * " + GeneratorUtil.EDIT_NOTE + " Dependency-free"));
    }
}

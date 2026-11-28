package com.metaobjects.mojo;

import org.apache.maven.project.MavenProject;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import org.mockito.Mockito;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;

import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

/**
 * A pom that still names a removed generator fails with a message naming its replacement, not a
 * bare {@code ClassNotFoundException}. {@code MustacheTemplateGenerator} and its module
 * {@code metaobjects-codegen-mustache} were removed in 1.3.0; {@code template} replaces them.
 */
public class RetiredGeneratorTest {

    @Rule
    public TemporaryFolder tmp = new TemporaryFolder();

    @Test
    public void aPomNamingTheMustacheGeneratorFailsAndNamesTemplate() throws Exception {
        Path module = tmp.getRoot().toPath().resolve("module");
        Files.createDirectories(module.resolve("metaobjects"));
        Files.writeString(module.resolve("metaobjects/meta.shop.json"), """
                {"metadata.root": {"package": "acme::shop", "children": [
                  {"object.entity": {"name": "Order", "children": [ {"field.long": {"name": "id"}} ]}}
                ]}}
                """);
        MetaDataGeneratorMojo mojo = new MetaDataGeneratorMojo();
        MavenProject project = Mockito.mock(MavenProject.class);
        Mockito.when(project.getBasedir()).thenReturn(module.toFile());
        mojo.project = project;
        mojo.setLoader(LoaderParam.builder("retired")
                .withClassname("com.metaobjects.loader.MetaDataLoader")
                .withSourceDir(module.resolve("metaobjects").toString())
                .build());
        mojo.setGenerators(new ArrayList<>(List.of(
                GeneratorParam.builder("com.metaobjects.generator.mustache.MustacheTemplateGenerator")
                        .withArg("outputDir", "generated").build())));
        mojo.setGlobals(java.util.Collections.emptyMap());
        try {
            mojo.execute();
            fail("a pom naming the removed mustache generator must fail the build");
        } catch (Exception e) {
            StringBuilder all = new StringBuilder();
            for (Throwable t = e; t != null; t = t.getCause()) all.append(t.getMessage()).append('|');
            String text = all.toString();
            assertTrue(text, text.contains("was removed in 1.3.0"));
            assertTrue(text, text.contains("`template`"));
            assertTrue(text, text.contains("TemplateScopeGenerator"));
            assertTrue(text, !text.contains("ClassNotFoundException"));
        }
    }
}

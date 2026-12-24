package com.metaobjects.mojo;

import com.metaobjects.generator.GeneratorRegistry;
import com.metaobjects.generator.cli.JavaGen;
import org.apache.maven.project.MavenProject;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import org.mockito.Mockito;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.stream.Stream;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;

/**
 * One model gives the same files through {@code mvn metaobjects:generate} and through the
 * {@code cli} jar of {@code codegen-spring}: the generated sources and the codegen hash manifest,
 * byte for byte. The two runners share their suite wiring, {@code requires} check, model refusals
 * and project settings ({@code GeneratorSuite}, {@code GeneratorRequires}, {@code ProjectSettings});
 * this holds them to it.
 */
public class JavaCliSameOutputTest {

    private static final List<String> GENERATORS = List.of("names", "value-object", "dto");

    @Rule
    public TemporaryFolder tmp = new TemporaryFolder();

    @Test
    public void namesValueObjectAndDtoGiveTheSameFilesBothWays() throws Exception {
        assertSameOutput(null);
    }

    @Test
    public void theSameUnderAProjectNamingConfig() throws Exception {
        assertSameOutput("{\"schema_version\":1,\"naming\":{\"columns\":\"kebab-case\"}}");
    }

    private void assertSameOutput(String config) throws Exception {
        Path viaMaven = project("maven", config);
        Path viaCli = project("cli", config);

        MetaDataGeneratorMojo mojo = new MetaDataGeneratorMojo();
        MavenProject mp = Mockito.mock(MavenProject.class);
        Mockito.when(mp.getBasedir()).thenReturn(viaMaven.toFile());
        mojo.project = mp;
        mojo.setLoader(LoaderParam.builder("java-cli-same-output")
                .withClassname("com.metaobjects.loader.MetaDataLoader")
                .withSourceDir(viaMaven.resolve("model").toString())
                .withSource("meta.shop.json")
                .build());
        List<GeneratorParam> params = new ArrayList<>();
        for (String g : GENERATORS) {
            params.add(GeneratorParam.builder(GeneratorRegistry.get(g).classname())
                    .withArg("outputDir", "src-gen").build());
        }
        mojo.setGenerators(params);
        mojo.setGlobals(Collections.emptyMap());
        mojo.execute();

        ByteArrayOutputStream err = new ByteArrayOutputStream();
        int code = JavaGen.run(new String[] {"gen", "--model", "model/meta.shop.json",
                        "--project", viaCli.toString(), "--out", "src-gen",
                        "--generators", String.join(",", GENERATORS)},
                new PrintStream(new ByteArrayOutputStream(), true, StandardCharsets.UTF_8),
                new PrintStream(err, true, StandardCharsets.UTF_8));
        assertEquals(err.toString(StandardCharsets.UTF_8), 0, code);

        Map<String, String> maven = tree(viaMaven);
        Map<String, String> cli = tree(viaCli);
        assertFalse("the plugin wrote nothing", maven.isEmpty());
        assertEquals(maven.keySet(), cli.keySet());
        for (String path : maven.keySet()) assertEquals(path, maven.get(path), cli.get(path));
    }

    /** A project holding the shared sample model, and {@code config} as its config file. */
    private Path project(String name, String config) throws IOException {
        Path root = tmp.newFolder(name).toPath();
        Files.createDirectories(root.resolve("model"));
        Files.copy(sampleModel(), root.resolve("model/meta.shop.json"));
        if (config != null) {
            Files.createDirectories(root.resolve(".metaobjects"));
            Files.writeString(root.resolve(".metaobjects/config.json"), config);
        }
        return root;
    }

    /** Every generated file and manifest file under {@code root}, by relative path. The plugin's
     *  whole-run skip key is tool state the jar does not keep, and the inputs are the same. */
    private static Map<String, String> tree(Path root) throws IOException {
        Map<String, String> out = new TreeMap<>();
        try (Stream<Path> s = Files.walk(root)) {
            for (Path p : (Iterable<Path>) s.filter(Files::isRegularFile)::iterator) {
                String rel = root.relativize(p).toString().replace(File.separatorChar, '/');
                if (rel.startsWith("model/") || rel.equals(".metaobjects/config.json")) continue;
                if (p.getFileName().toString().startsWith(".fingerprint-")) continue;
                out.put(rel, Files.readString(p, StandardCharsets.UTF_8));
            }
        }
        return out;
    }

    private static Path sampleModel() {
        Path dir = Paths.get("").toAbsolutePath();
        while (dir != null) {
            Path candidate = dir.resolve("server/java/codegen-spring/src/test/resources/cli/meta.shop.json");
            if (Files.isRegularFile(candidate)) return candidate;
            dir = dir.getParent();
        }
        throw new AssertionError("server/java/codegen-spring/src/test/resources/cli/meta.shop.json not found");
    }
}

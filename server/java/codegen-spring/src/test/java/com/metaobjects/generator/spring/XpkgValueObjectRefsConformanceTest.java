package com.metaobjects.generator.spring;

import com.metaobjects.generator.Generator;
import com.metaobjects.generator.direct.object.javacode.JavaObjectCodeGenerator;
import com.metaobjects.generator.util.GeneratedFileWriter;
import com.metaobjects.generator.util.OutputPackageCollisions;
import com.metaobjects.loader.LoaderOptions;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.loader.uri.URIHelper;
import com.metaobjects.registry.SharedRegistryTestBase;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.net.URI;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Pattern;
import java.util.stream.Collectors;
import java.util.stream.Stream;
import com.metaobjects.testsupport.Proof;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

/**
 * fixtures/codegen-conformance/xpkg-value-object-refs/ (Java lane). One generated file meets two
 * same-named types from two packages: {@code acme::app::Host} holds value-object fields typed
 * {@code acme::alpha::Note} and {@code acme::beta::Note}. Nothing is renamed; Java keys output by
 * metadata package, so each file must name the pair unambiguously (fully qualified), because a
 * bare {@code Note} either fails to resolve or, worse, silently binds to the wrong package.
 *
 * <p>Every tier but the controller is compiled with the in-memory compiler (the controller needs
 * Spring, which this module does not depend on, see {@link CodegenCompileConformanceTest});
 * the controller's type references are asserted as text instead.
 */
public class XpkgValueObjectRefsConformanceTest extends SharedRegistryTestBase {
    private static final Runnable PROOF = Proof.proveTogether("codegen-conformance/xpkg-value-object-refs", 4);


    @Rule
    public TemporaryFolder tempFolder = new TemporaryFolder();

    private static Path fixtureInput() {
        Path cur = Paths.get("").toAbsolutePath();
        while (cur != null) {
            Path c = cur.resolve("fixtures/codegen-conformance/xpkg-value-object-refs/input");
            if (Files.isDirectory(c)) return c;
            cur = cur.getParent();
        }
        throw new IllegalStateException("xpkg-value-object-refs/input not found");
    }

    private MetaDataLoader load() throws Exception {
        List<URI> uris = new ArrayList<>();
        try (Stream<Path> s = Files.list(fixtureInput())) {
            for (Path f : s.filter(p -> p.toString().endsWith(".json")).sorted().collect(Collectors.toList())) {
                uris.add(URIHelper.toURI("model:file:" + f.toAbsolutePath().toString().replace('\\', '/')));
            }
        }
        MetaDataLoader loader = new MetaDataLoader(
            LoaderOptions.create(false, false, true), MetaDataLoader.SUBTYPE_MANUAL, "xpkg-vo-refs");
        loader.setSourceURIs(uris);
        loader.init();
        return loader;
    }

    private Path generate(MetaDataLoader loader, Map<String, Generator> gens) throws Exception {
        Path out = tempFolder.newFolder().toPath();
        try (GeneratedFileWriter.Run run = GeneratedFileWriter.beginRun()) {
            for (Map.Entry<String, Generator> e : gens.entrySet()) {
                run.attributeTo(e.getKey());
                Map<String, String> args = new LinkedHashMap<>();
                if ("entity".equals(e.getKey())) { args.put("type", "class"); args.put("flavor", "pojoAware"); }
                args.put("outputDir", out.toString());
                e.getValue().setArgs(args).execute(loader);
            }
        }
        return out;
    }

    private static final Pattern LINE_COMMENT = Pattern.compile("//[^\n]*");
    private static final Pattern BLOCK_COMMENT = Pattern.compile("/\\*.*?\\*/", Pattern.DOTALL);
    private static final Pattern STRING_LIT = Pattern.compile("\"(?:\\\\.|[^\"\\\\])*\"");

    /** Source text with comments and string literals blanked, so only code references remain. */
    private static String code(String src) {
        String s = BLOCK_COMMENT.matcher(src).replaceAll(" ");
        s = STRING_LIT.matcher(s).replaceAll("\"\"");
        return LINE_COMMENT.matcher(s).replaceAll(" ");
    }

    /**
     * Every generated file that names a type of another package, among the same-named pair
     * ({@code Note}, {@code Summary}), must name it by its fully-qualified name: no
     * single-type import of either, and no bare use of a name the file does not itself declare.
     */
    private static void assertPairNamedUnambiguously(Path root) throws Exception {
        List<String> problems = new ArrayList<>();
        try (Stream<Path> s = Files.walk(root)) {
            for (Path f : s.filter(p -> p.toString().endsWith(".java")).collect(Collectors.toList())) {
                String text = Files.readString(f);
                String c = code(text);
                for (String name : new String[] {"Note", "Summary"}) {
                    boolean declares = Pattern.compile("\\b(class|record|interface|enum)\\s+" + name + "\\b").matcher(c).find();
                    if (declares) continue;
                    if (Pattern.compile("import\\s+[\\w.]+\\." + name + "\\s*;").matcher(c).find()) {
                        problems.add(f.getFileName() + ": single-type import of " + name);
                    }
                    if (Pattern.compile("(?<![\\w.])" + name + "(?!\\w)").matcher(c.replaceAll("import\\s+[^;]*;", " ")).find()) {
                        problems.add(f.getFileName() + ": bare " + name);
                    }
                }
            }
        }
        assertTrue("every file meeting two same-named types must qualify them:\n" + String.join("\n", problems),
            problems.isEmpty());
    }

    @Test
    public void thePackagesStayApartAndTheTwoNotesAreNotACollision() throws Exception {
        // Distinct metadata packages map to distinct Java packages: nothing to refuse.
        OutputPackageCollisions.assertDistinct(new ArrayList<>(load().getMetaObjects()));
        PROOF.run();
    }

    @Test
    public void theModelTierNamesEachNoteUnambiguouslyAndCompiles() throws Exception {
        Map<String, Generator> gens = new LinkedHashMap<>();
        gens.put("entity", new JavaObjectCodeGenerator());
        gens.put("names", new SpringNamesGenerator());
        Path out = generate(load(), gens);
        assertTrue(Files.exists(out.resolve("acme/app/Host.java")));
        assertPairNamedUnambiguously(out);
        SpringTestFixtures.compileGenerated(out, tempFolder.newFolder().toPath());
        PROOF.run();
    }

    @Test
    public void theWebTierNamesEachNoteUnambiguouslyAndCompiles() throws Exception {
        Map<String, Generator> gens = new LinkedHashMap<>();
        gens.put("value-object", new SpringValueObjectGenerator());
        gens.put("dto", new SpringDtoGenerator());
        gens.put("repository", new SpringRepositoryGenerator());
        gens.put("filter-allowlist", new SpringFilterAllowlistGenerator());
        gens.put("names", new SpringNamesGenerator());
        Path out = generate(load(), gens);
        String dto = Files.readString(out.resolve("acme/app/HostDto.java"));
        assertTrue(dto, dto.contains("acme.alpha.Note"));
        assertTrue(dto, dto.contains("acme.beta.Note"));
        assertPairNamedUnambiguously(out);
        SpringTestFixtures.compileGenerated(out, tempFolder.newFolder().toPath());
        PROOF.run();
    }

    @Test
    public void theControllerNamesEachNoteUnambiguously() throws Exception {
        // Not compiled: the controller imports Spring. Its type references are asserted instead.
        Map<String, Generator> gens = new LinkedHashMap<>();
        gens.put("controller", new SpringControllerGenerator());
        Path out = generate(load(), gens);
        Path controller = out.resolve("acme/app/HostController.java");
        assertTrue("controller emitted", Files.exists(controller));
        assertPairNamedUnambiguously(out);
        String text = Files.readString(controller);
        // The controller reaches the value objects only through HostDto's accessors, so it names
        // neither Note (no import, no bare use: assertPairNamedUnambiguously above).
        assertTrue(text, text.contains("HostDto"));
        assertFalse(text, text.contains("acme.alpha.Note") || text.contains("acme.beta.Note"));
        PROOF.run();
    }
}

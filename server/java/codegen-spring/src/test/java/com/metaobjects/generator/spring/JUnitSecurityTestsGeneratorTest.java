package com.metaobjects.generator.spring;

import com.metaobjects.config.ApiSettings;
import com.metaobjects.config.SourceResolver;
import com.metaobjects.config.WireFormat;
import com.metaobjects.generator.Generator;
import com.metaobjects.generator.util.GeneratedFileWriter;
import com.metaobjects.loader.DirectorySource;
import com.metaobjects.loader.LoaderOptions;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.loader.uri.URIHelper;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import javax.tools.Diagnostic;
import javax.tools.DiagnosticCollector;
import javax.tools.JavaCompiler;
import javax.tools.JavaFileObject;
import javax.tools.StandardJavaFileManager;
import javax.tools.StandardLocation;
import javax.tools.ToolProvider;
import java.io.File;
import java.io.IOException;
import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.net.URI;
import java.net.URL;
import java.net.URLClassLoader;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeSet;
import java.util.stream.Stream;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;

/**
 * End-to-end proof for {@link JUnitSecurityTestsGenerator}:
 * generates the guarded controllers AND {@code GeneratedSecurityTest.java} for
 * {@code fixtures/api-contract-conformance/guarded/}, compiles them with {@code javac},
 * mounts them in a real Spring {@code AnnotationConfigWebApplicationContext} + {@code MockMvc}
 * + {@code RequestMappingHandlerMapping}, and proves:
 * <ul>
 *   <li>Every generated {@code @Test} passes against the guarded controllers.</li>
 *   <li>Adding a hand-written {@code @GetMapping("/api/x")} breaks the route inventory test naming {@code GET /api/x},
 *       and adding {@code "GET /api/x"} to {@code harness.allow()} restores green.</li>
 *   <li>Breaking 401 (no actor treated as authenticated) fails an unauthenticated test.</li>
 *   <li>Breaking 403 (policy always allows) fails a forbidden test.</li>
 *   <li>A model with no served routes emits nothing, and emitted code imports nothing from MetaObjects.</li>
 * </ul>
 */
public class JUnitSecurityTestsGeneratorTest {

    @Rule
    public TemporaryFolder tmp = new TemporaryFolder();

    private static Path repoRoot() {
        for (Path p = Path.of("").toAbsolutePath(); p != null; p = p.getParent()) {
            if (Files.isDirectory(p.resolve("fixtures")) && Files.isDirectory(p.resolve("server"))) return p;
        }
        throw new IllegalStateException("repo root not found");
    }

    private static MetaDataLoader loadGuardedCorpus() {
        Path corpusRoot = repoRoot().resolve("fixtures/api-contract-conformance/guarded");
        Path metaJson = corpusRoot.resolve("meta.json");
        URI uri = URIHelper.toURI("model:file:" + metaJson.toAbsolutePath().toString().replace('\\', '/'));
        MetaDataLoader loader = new MetaDataLoader(LoaderOptions.create(false, false, true),
                MetaDataLoader.SUBTYPE_MANUAL, "security_tests_java_" + System.nanoTime());
        loader.setSourceURIs(List.of(uri));
        loader.init();
        assertTrue("strict load: " + loader.getErrors(), loader.getErrors().isEmpty());
        loader.getRoot().setPhysicalNaming(SourceResolver.resolvePhysicalNaming(corpusRoot));
        loader.getRoot().setWireFormat(
                SourceResolver.discoverWireFormat(List.of(corpusRoot.toUri())).orElse(WireFormat.DEFAULT));
        loader.getRoot().setApiSettings(
                SourceResolver.discoverApiSettings(List.of(corpusRoot.toUri())).orElse(ApiSettings.DEFAULT));
        assertTrue("expected api.guard=required", loader.getRoot().getApiSettings().isGuardRequired());
        return loader;
    }

    private Path generateGuardedSuite(MetaDataLoader loader) throws IOException {
        Path srcDir = tmp.newFolder().toPath();
        Map<String, String> args = new HashMap<>();
        args.put("outputDir", srcDir.toString());
        for (Generator g : List.of(
                new SpringValueObjectGenerator(),
                new SpringDtoGenerator(),
                new SpringRepositoryGenerator(),
                new SpringFilterAllowlistGenerator(),
                new SpringServiceGenerator(),
                new SpringControllerGenerator())) {
            g.setArgs(args);
            g.execute(loader);
        }
        Map<String, String> secArgs = new HashMap<>();
        secArgs.put("outputDir", srcDir.toString());
        secArgs.put("testPackage", "acme.security");
        secArgs.put("harnessClass", "acme.security.TestHarness");
        JUnitSecurityTestsGenerator secGen = new JUnitSecurityTestsGenerator();
        secGen.setArgs(secArgs);
        secGen.execute(loader);
        return srcDir;
    }

    private URLClassLoader compile(Path srcDir, String harnessSource) throws IOException {
        Path harnessFile = srcDir.resolve("acme/security/TestHarness.java");
        Files.createDirectories(harnessFile.getParent());
        Files.writeString(harnessFile, harnessSource, StandardCharsets.UTF_8);

        List<File> sources = new ArrayList<>();
        try (Stream<Path> s = Files.walk(srcDir)) {
            s.filter(p -> p.toString().endsWith(".java")).forEach(p -> sources.add(p.toFile()));
        }
        Path classesDir = tmp.newFolder().toPath();
        JavaCompiler javac = ToolProvider.getSystemJavaCompiler();
        DiagnosticCollector<JavaFileObject> diagnostics = new DiagnosticCollector<>();
        try (StandardJavaFileManager fm = javac.getStandardFileManager(diagnostics, null, StandardCharsets.UTF_8)) {
            fm.setLocation(StandardLocation.CLASS_OUTPUT, List.of(classesDir.toFile()));
            boolean ok = javac.getTask(null, fm, diagnostics,
                    List.of("-classpath", System.getProperty("java.class.path"), "-encoding", "UTF-8", "-parameters"),
                    null, fm.getJavaFileObjectsFromFiles(sources)).call();
            StringBuilder errs = new StringBuilder();
            for (Diagnostic<? extends JavaFileObject> d : diagnostics.getDiagnostics()) {
                if (d.getKind() == Diagnostic.Kind.ERROR) errs.append(d).append('\n');
            }
            assertTrue("generated security suite failed to compile:\n" + errs, ok && errs.length() == 0);
        }
        return new URLClassLoader(new URL[]{classesDir.toUri().toURL()}, getClass().getClassLoader());
    }

    private Map<String, Throwable> runAllTests(URLClassLoader cl) throws Exception {
        Class<?> testClass = cl.loadClass("acme.security.GeneratedSecurityTest");
        Object instance = testClass.getDeclaredConstructor().newInstance();
        Method setUp = testClass.getDeclaredMethod("setUp");
        Method tearDown = testClass.getDeclaredMethod("tearDown");
        setUp.setAccessible(true);
        tearDown.setAccessible(true);

        List<Method> tests = new ArrayList<>();
        for (Method m : testClass.getDeclaredMethods()) {
            if (m.getAnnotation(org.junit.jupiter.api.Test.class) != null) {
                m.setAccessible(true);
                tests.add(m);
            }
        }
        tests.sort(Comparator.comparing(Method::getName));
        assertTrue("expected generated @Test methods", tests.size() > 10);

        Map<String, Throwable> failures = new java.util.LinkedHashMap<>();
        setUp.invoke(instance);
        try {
            for (Method m : tests) {
                try {
                    m.invoke(instance);
                } catch (InvocationTargetException e) {
                    failures.put(m.getName(), e.getCause());
                }
            }
        } finally {
            tearDown.invoke(instance);
        }
        return failures;
    }

    @Test
    public void emittedFileHasNoMetaObjectsImportsAndIsDeterministic() throws Exception {
        MetaDataLoader loader = loadGuardedCorpus();
        Path a = tmp.newFolder("det-a").toPath();
        Path b = tmp.newFolder("det-b").toPath();
        for (Path out : List.of(a, b)) {
            JUnitSecurityTestsGenerator g = new JUnitSecurityTestsGenerator();
            g.setArgs(Map.of("outputDir", out.toString(), "testPackage", "acme.security"));
            g.execute(loader);
        }
        String srcA = Files.readString(a.resolve("acme/security/GeneratedSecurityTest.java"), StandardCharsets.UTF_8);
        String srcB = Files.readString(b.resolve("acme/security/GeneratedSecurityTest.java"), StandardCharsets.UTF_8);
        assertEquals(srcA, srcB);
        assertTrue(GeneratedFileWriter.looksGenerated(srcA));
        assertFalse("must not import com.metaobjects", srcA.contains("com.metaobjects"));
    }

    @Test
    public void sourcelessModelEmitsNothing() throws Exception {
        Path dir = tmp.newFolder("empty-model").toPath();
        Files.writeString(dir.resolve("meta.empty.yaml"),
                "metadata:\n  package: acme::empty\n  children:\n"
                        + "    - object.value:\n        name: Note\n        children:\n"
                        + "          - field.string: { name: text }\n",
                StandardCharsets.UTF_8);
        MetaDataLoader loader = new MetaDataLoader(LoaderOptions.create(false, false, true),
                MetaDataLoader.SUBTYPE_MANUAL, "empty_sec_" + System.nanoTime());
        loader.init();
        loader.load(new DirectorySource(dir, new DirectorySource.Options()).expandToList());
        assertTrue(loader.getErrors().isEmpty());

        Path out = tmp.newFolder("empty-out").toPath();
        JUnitSecurityTestsGenerator g = new JUnitSecurityTestsGenerator();
        g.setArgs(Map.of("outputDir", out.toString()));
        g.execute(loader);

        TreeSet<String> emitted = new TreeSet<>();
        try (Stream<Path> s = Files.walk(out)) {
            s.filter(Files::isRegularFile).forEach(p -> emitted.add(out.relativize(p).toString()));
        }
        assertTrue("expected no files for sourceless model, got " + emitted, emitted.isEmpty());
    }

    @Test
    public void guardedControllersPassAllGeneratedSecurityTests() throws Exception {
        MetaDataLoader loader = loadGuardedCorpus();
        Path srcDir = generateGuardedSuite(loader);
        try (URLClassLoader cl = compile(srcDir, harnessSource(false, "List.of()", false, false))) {
            Map<String, Throwable> failures = runAllTests(cl);
            assertTrue("expected all generated security tests to pass, failed: " + failures, failures.isEmpty());
        }
    }

    @Test
    public void undeclaredRouteFailsRouteInventoryAndAllowRestoresGreen() throws Exception {
        MetaDataLoader loader = loadGuardedCorpus();
        Path srcDir1 = generateGuardedSuite(loader);
        try (URLClassLoader cl = compile(srcDir1, harnessSource(true, "List.of()", false, false))) {
            Map<String, Throwable> failures = runAllTests(cl);
            Throwable inv = failures.get("routeInventory_everyServedRouteIsDeclaredOrAllowed");
            assertNotNull("route inventory must fail on undeclared GET /api/x; failures=" + failures.keySet(), inv);
            assertTrue("expected GET /api/x in message: " + inv.getMessage(),
                    inv.getMessage().contains("GET /api/x"));
        }

        Path srcDir2 = generateGuardedSuite(loader);
        try (URLClassLoader cl = compile(srcDir2, harnessSource(true, "List.of(\"GET /api/x\")", false, false))) {
            Map<String, Throwable> failures = runAllTests(cl);
            assertTrue("expected all tests green once GET /api/x is allowed, failed: " + failures, failures.isEmpty());
        }
    }

    @Test
    public void broken401And403PoliciesAreCaughtByGeneratedTests() throws Exception {
        MetaDataLoader loader = loadGuardedCorpus();

        Path src401 = generateGuardedSuite(loader);
        try (URLClassLoader cl = compile(src401, harnessSource(false, "List.of()", true, false))) {
            Map<String, Throwable> failures = runAllTests(cl);
            assertTrue("expected an unauthenticated_returns401 failure, got " + failures.keySet(),
                    failures.keySet().stream().anyMatch(k -> k.endsWith("_unauthenticated_returns401")));
        }

        Path src403 = generateGuardedSuite(loader);
        try (URLClassLoader cl = compile(src403, harnessSource(false, "List.of()", false, true))) {
            Map<String, Throwable> failures = runAllTests(cl);
            assertTrue("expected a forbidden_returns403 failure, got " + failures.keySet(),
                    failures.keySet().stream().anyMatch(k -> k.endsWith("_forbidden_returns403")));
        }
    }

    private static String harnessSource(boolean addExtraRoute, String allowExpr, boolean break401, boolean break403) {
        String extraRegistration = addExtraRoute ? "ctx.register(ExtraController.class);" : "";
        String actorsBody = break401
                ? "String grants = req.getHeader(\"x-grants\"); return new Actor(\"anon\", grants == null || grants.isEmpty() ? Set.of() : Set.of(grants.split(\",\")));"
                : "String name = req.getHeader(\"x-actor\"); if (name == null || name.isEmpty()) return null; String grants = req.getHeader(\"x-grants\"); return new Actor(name, grants == null || grants.isEmpty() ? Set.of() : Set.of(grants.split(\",\")));";
        String policyBody = break403
                ? "return req.actor() != null;"
                : "return req.actor() != null && req.actor().grants().contains(req.permission());";

        return """
            package acme.security;

            import acme.catalog.*;
            import com.fasterxml.jackson.databind.ObjectMapper;
            import com.metaobjects.generator.spring.runtime.FilterPredicate;
            import jakarta.validation.Validation;
            import jakarta.validation.Validator;
            import org.springframework.context.annotation.Bean;
            import org.springframework.context.annotation.Configuration;
            import org.springframework.mock.web.MockServletContext;
            import org.springframework.test.web.servlet.MockMvc;
            import org.springframework.test.web.servlet.setup.MockMvcBuilders;
            import org.springframework.web.bind.annotation.GetMapping;
            import org.springframework.web.bind.annotation.RestController;
            import org.springframework.web.context.support.AnnotationConfigWebApplicationContext;
            import org.springframework.web.servlet.config.annotation.EnableWebMvc;
            import org.springframework.web.servlet.mvc.method.annotation.RequestMappingHandlerMapping;

            import java.util.*;

            public class TestHarness implements GeneratedSecurityTest.SecurityHarness {
                public record Actor(String name, Set<String> grants) {}

                @Configuration
                @EnableWebMvc
                public static class MvcConfig {
                    private final ObjectMapper mapper = new ObjectMapper();
                    private final Validator validator = Validation.buildDefaultValidatorFactory().getValidator();
                    private final Actors<Actor> actors = req -> {
                        __ACTORS_BODY__
                    };
                    private final CatalogPolicy<Actor> policy = req -> {
                        __POLICY_BODY__
                    };

                    @Bean public ItemController<Actor> itemController() { return new ItemController<>(itemRepo(), mapper, validator, policy, actors); }
                    @Bean public TagController<Actor> tagController() { return new TagController<>(tagRepo(), mapper, validator, policy, actors); }
                    @Bean public ItemTagController<Actor> itemTagController() { return new ItemTagController<>(itemTagRepo(), mapper, validator, policy, actors); }
                    @Bean public ItemSummaryController<Actor> itemSummaryController() { return new ItemSummaryController<>(summaryRepo(), policy, actors); }
                    @Bean public CategoryTotalsController<Actor> categoryTotalsController() { return new CategoryTotalsController<>(reportRepo(), policy, actors); }
                    @Bean public AssetController<Actor> assetController() { return new AssetController<>(assetRepo(), mapper, validator, policy, actors); }
                }

                @RestController
                public static class ExtraController {
                    @GetMapping("/api/x")
                    public Map<String, Boolean> extra() {
                        return Map.of("ok", true);
                    }
                }

                @Override
                public GeneratedSecurityTest.SecurityTestApp createApp() {
                    AnnotationConfigWebApplicationContext ctx = new AnnotationConfigWebApplicationContext();
                    ctx.setClassLoader(TestHarness.class.getClassLoader());
                    ctx.setServletContext(new MockServletContext());
                    ctx.register(MvcConfig.class);
                    __EXTRA_REG__
                    ctx.refresh();

                    MockMvc mockMvc = MockMvcBuilders.webAppContextSetup(ctx).build();
                    RequestMappingHandlerMapping mapping = ctx.getBean("requestMappingHandlerMapping", RequestMappingHandlerMapping.class);
                    List<GeneratedSecurityTest.SecurityTestRoute> routes = GeneratedSecurityTest.readHandlerMapping(mapping);
                    return new GeneratedSecurityTest.SecurityTestApp() {
                        @Override public MockMvc mockMvc() { return mockMvc; }
                        @Override public List<GeneratedSecurityTest.SecurityTestRoute> routes() { return routes; }
                        @Override public void close() { ctx.close(); }
                    };
                }

                @Override
                public Map<String, String> as(List<String> grants) {
                    if (grants == null) return Map.of();
                    return Map.of("x-actor", "tester", "x-grants", String.join(",", grants));
                }

                @Override
                public List<String> allow() {
                    return __ALLOW_EXPR__;
                }

                private static TagRepository tagRepo() {
                    return new TagRepository() {
                        @Override public List<TagDto> list(int limit, int offset, SortClause sort, List<FilterPredicate> filters) { return List.of(); }
                        @Override public long count(List<FilterPredicate> filters) { return 0; }
                        @Override public Optional<TagDto> findById(Long id) { return Optional.empty(); }
                        @Override public TagDto create(TagDto dto) { return new TagDto(1L, dto.name()); }
                        @Override public Optional<TagDto> update(Long id, TagDto dto) { return Optional.empty(); }
                        @Override public Optional<TagDto> patch(Long id, TagPatch patch) { return Optional.empty(); }
                        @Override public boolean delete(Long id) { return false; }
                    };
                }

                private static ItemTagRepository itemTagRepo() {
                    return new ItemTagRepository() {
                        @Override public List<ItemTagDto> list(int limit, int offset, SortClause sort, List<FilterPredicate> filters) { return List.of(); }
                        @Override public long count(List<FilterPredicate> filters) { return 0; }
                        @Override public Optional<ItemTagDto> findById(Long id) { return Optional.empty(); }
                        @Override public ItemTagDto create(ItemTagDto dto) { return new ItemTagDto(dto.itemId(), dto.tagId()); }
                        @Override public Optional<ItemTagDto> update(Long id, ItemTagDto dto) { return Optional.empty(); }
                        @Override public Optional<ItemTagDto> patch(Long id, ItemTagPatch patch) { return Optional.empty(); }
                        @Override public boolean delete(Long id) { return false; }
                        public List<ItemTagDto> findByItem(Long id) { return List.of(); }
                        public List<ItemTagDto> findByTag(Long id) { return List.of(); }
                        public List<ItemTagDto> findByItemIn(List<Long> ids) { return List.of(); }
                        public List<ItemTagDto> findByTagIn(List<Long> ids) { return List.of(); }
                    };
                }

                private static ItemRepository itemRepo() {
                    return new ItemRepository() {
                        @Override public List<ItemDto> list(int limit, int offset, SortClause sort, List<FilterPredicate> filters) { return List.of(); }
                        @Override public long count(List<FilterPredicate> filters) { return 0; }
                        @Override public Optional<ItemDto> findById(Long id) { return Optional.empty(); }
                        @Override public ItemDto create(ItemDto dto) { return new ItemDto(1L, dto.name(), dto.category(), dto.priceCents()); }
                        @Override public Optional<ItemDto> update(Long id, ItemDto dto) { return Optional.empty(); }
                        @Override public Optional<ItemDto> patch(Long id, ItemPatch patch) { return Optional.empty(); }
                        @Override public boolean delete(Long id) { return false; }
                        @Override public List<TagDto> findTags(Long id, int limit, int offset) { return List.of(); }
                    };
                }

                private static ItemSummaryRepository summaryRepo() {
                    return new ItemSummaryRepository() {
                        @Override public List<ItemSummaryDto> list(int limit, int offset, SortClause sort, List<FilterPredicate> filters) { return List.of(); }
                        @Override public long count(List<FilterPredicate> filters) { return 0; }
                        @Override public Optional<ItemSummaryDto> findById(Long id) { return Optional.empty(); }
                    };
                }

                private static CategoryTotalsRepository reportRepo() {
                    return new CategoryTotalsRepository() {
                        @Override public List<CategoryTotalsDto> list(int limit, int offset, SortClause sort, List<FilterPredicate> filters) { return List.of(); }
                        @Override public long count(List<FilterPredicate> filters) { return 0; }
                    };
                }

                private static AssetRepository assetRepo() {
                    return new AssetRepository() {
                        @Override public List<AssetDto> list(int limit, int offset, SortClause sort, List<FilterPredicate> filters) { return List.of(); }
                        @Override public long count(List<FilterPredicate> filters) { return 0; }
                        @Override public Optional<AssetDto> findById(Long id) { return Optional.empty(); }
                        @Override public List<AssetDto> listByType(String disc, int limit, int offset, SortClause sort, List<FilterPredicate> filters) { return List.of(); }
                        @Override public Optional<AssetDto> findByIdAndType(Long id, String disc) { return Optional.empty(); }
                        @Override public AssetDto createWithType(String disc, AssetDto dto) { return new AssetDto(1L, AssetDto.AssetKind.valueOf(disc), dto.title(), dto.pages(), dto.durationSec()); }
                        @Override public Optional<AssetDto> updateByIdAndType(Long id, String disc, AssetDto dto) { return Optional.empty(); }
                        @Override public Optional<AssetDto> patchByIdAndType(Long id, String disc, Map<String, Object> a) { return Optional.empty(); }
                        @Override public boolean deleteByIdAndType(Long id, String disc) { return false; }
                    };
                }
            }
            """
            .replace("__ACTORS_BODY__", actorsBody)
            .replace("__POLICY_BODY__", policyBody)
            .replace("__EXTRA_REG__", extraRegistration)
            .replace("__ALLOW_EXPR__", allowExpr);
    }
}

package com.metaobjects.integration.api.generated;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.metaobjects.config.ApiSettings;
import com.metaobjects.config.SourceResolver;
import com.metaobjects.config.WireFormat;
import com.metaobjects.generator.Generator;
import com.metaobjects.generator.spring.SpringControllerGenerator;
import com.metaobjects.generator.spring.SpringDtoGenerator;
import com.metaobjects.generator.spring.SpringFilterAllowlistGenerator;
import com.metaobjects.generator.spring.SpringRepositoryGenerator;
import com.metaobjects.generator.spring.SpringServiceGenerator;
import com.metaobjects.generator.spring.SpringValueObjectGenerator;
import com.metaobjects.integration.api.TomcatHost;
import com.metaobjects.loader.LoaderOptions;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.loader.uri.URIHelper;
import jakarta.validation.Validation;
import jakarta.validation.Validator;
import org.springframework.beans.factory.NoSuchBeanDefinitionException;
import org.springframework.context.annotation.AnnotationConfigApplicationContext;

import javax.tools.DiagnosticCollector;
import javax.tools.JavaCompiler;
import javax.tools.JavaFileObject;
import javax.tools.ToolProvider;
import java.io.File;
import java.lang.reflect.Method;
import java.net.URI;
import java.net.URL;
import java.net.URLClassLoader;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.stream.Collectors;
import java.util.stream.Stream;

/**
 * Hosts the GENERATED guarded controllers of {@code fixtures/api-contract-conformance/guarded/}
 * over real HTTP (embedded Tomcat): {@code ItemController}, {@code ItemSummaryController},
 * {@code CategoryTotalsController}, and {@code AssetController} (TPH), together with the
 * {@code CatalogPolicy} emitted by {@link SpringServiceGenerator} and {@code Actors} emitted by
 * {@link SpringControllerGenerator}, backed by in-memory repositories implementing the generated
 * repository interfaces.
 */
public final class GeneratedGuardedControllerHarness implements AutoCloseable {

    private static final String PKG = "acme.catalog";

    private final ObjectMapper mapper = new ObjectMapper();
    private final Validator validator = Validation.buildDefaultValidatorFactory().getValidator();
    private final URLClassLoader classLoader;
    private final Method controllersFactory;
    private final Method verifySpringDi;
    private final Map<String, Object> seed;
    private TomcatHost host;

    public GeneratedGuardedControllerHarness(Path corpusRoot, Path genDir, Map<String, Object> seed) throws Exception {
        this.seed = seed;
        Path srcDir = genDir.resolve("src");
        Path classesDir = genDir.resolve("classes");
        Files.createDirectories(srcDir);
        Files.createDirectories(classesDir);

        MetaDataLoader loader = loadCorpus(corpusRoot.resolve("meta.json"));
        loader.getRoot().setPhysicalNaming(SourceResolver.resolvePhysicalNaming(corpusRoot));
        loader.getRoot().setWireFormat(
            SourceResolver.discoverWireFormat(List.of(corpusRoot.toUri())).orElse(WireFormat.DEFAULT));
        loader.getRoot().setApiSettings(
            SourceResolver.discoverApiSettings(List.of(corpusRoot.toUri())).orElse(ApiSettings.DEFAULT));
        if (!loader.getRoot().getApiSettings().isGuardRequired()) {
            throw new IllegalStateException("expected api.guard=required in " + corpusRoot);
        }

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

        Path pkgDir = srcDir.resolve(PKG.replace('.', '/'));
        for (String f : List.of("Actors.java", "CatalogPolicy.java", "ItemController.java",
                "ItemSummaryController.java", "CategoryTotalsController.java", "AssetController.java")) {
            if (!Files.exists(pkgDir.resolve(f))) throw new IllegalStateException("not generated: " + pkgDir.resolve(f));
        }
        Files.writeString(pkgDir.resolve("HandCatalog.java"), HAND_CATALOG);
        compile(srcDir, classesDir);

        this.classLoader = new URLClassLoader(new URL[]{classesDir.toUri().toURL()}, getClass().getClassLoader());
        Class<?> hand = classLoader.loadClass(PKG + ".HandCatalog");
        this.controllersFactory = hand.getMethod("controllers", Map.class, ObjectMapper.class, Validator.class);
        this.verifySpringDi = hand.getMethod("verifySpringContextRequiresPolicyAndActors", ObjectMapper.class, Validator.class);
    }

    /** Prove Spring fails to start a guarded controller without Policy or Actors, and starts with both. */
    public void verifySpringContextStartup() throws Exception {
        verifySpringDi.invoke(null, mapper, validator);
    }

    public void reset() throws Exception {
        if (host != null) host.close();
        Object[] controllers = (Object[]) controllersFactory.invoke(null, seed, mapper, validator);
        host = TomcatHost.start(mapper, controllers);
    }

    public TomcatHost.Response exchange(String method, String path, Object body, Map<String, String> headers) throws Exception {
        return host.exchange(method, path, body == null ? null : mapper.writeValueAsString(body), headers);
    }

    public Object parseBody(String body) {
        return TomcatHost.parseBody(mapper, body);
    }

    @Override
    public void close() throws Exception {
        if (host != null) host.close();
        classLoader.close();
    }

    private static MetaDataLoader loadCorpus(Path metaJson) {
        URI uri = URIHelper.toURI("model:file:" + metaJson.toAbsolutePath().toString().replace('\\', '/'));
        MetaDataLoader loader = new MetaDataLoader(LoaderOptions.create(false, false, true),
            MetaDataLoader.SUBTYPE_MANUAL, "api-contract-guarded-generated");
        loader.setSourceURIs(List.of(uri));
        loader.init();
        return loader;
    }

    private static void compile(Path srcDir, Path classesDir) throws Exception {
        List<File> sources;
        try (Stream<Path> s = Files.walk(srcDir)) {
            sources = s.filter(p -> p.toString().endsWith(".java")).map(Path::toFile).collect(Collectors.toList());
        }
        JavaCompiler javac = ToolProvider.getSystemJavaCompiler();
        DiagnosticCollector<JavaFileObject> diags = new DiagnosticCollector<>();
        var fm = javac.getStandardFileManager(diags, null, StandardCharsets.UTF_8);
        List<String> opts = List.of("-classpath", System.getProperty("java.class.path"), "-d", classesDir.toString(), "-parameters");
        if (!javac.getTask(null, fm, diags, opts, null, fm.getJavaFileObjectsFromFiles(sources)).call()) {
            StringBuilder sb = new StringBuilder("generated guarded sources failed to compile:\n");
            for (var d : diags.getDiagnostics()) {
                sb.append("  ").append(d.getKind()).append(": ").append(d.getMessage(null));
                if (d.getSource() != null) sb.append(" at ").append(d.getSource().getName()).append(':').append(d.getLineNumber());
                sb.append('\n');
            }
            throw new IllegalStateException(sb.toString());
        }
    }

    private static final String HAND_CATALOG = """
        package acme.catalog;

        import com.fasterxml.jackson.databind.ObjectMapper;
        import com.metaobjects.generator.spring.runtime.FilterPredicate;
        import com.metaobjects.generator.spring.runtime.PermissionRequest;
        import jakarta.validation.Validator;
        import org.springframework.beans.factory.UnsatisfiedDependencyException;
        import org.springframework.context.annotation.AnnotationConfigApplicationContext;

        import java.util.ArrayList;
        import java.util.Comparator;
        import java.util.LinkedHashMap;
        import java.util.List;
        import java.util.Map;
        import java.util.Objects;
        import java.util.Optional;
        import java.util.Set;
        import java.util.concurrent.atomic.AtomicLong;
        import java.util.stream.Collectors;

        public final class HandCatalog {

            public record Actor(String name, Set<String> grants) {}

            public static Actors<Actor> actors() {
                return request -> {
                    String name = request.getHeader("x-actor");
                    if (name == null || name.isEmpty()) return null;
                    String grants = request.getHeader("x-grants");
                    return new Actor(name, grants == null || grants.isEmpty() ? Set.of() : Set.of(grants.split(",")));
                };
            }

            public static CatalogPolicy<Actor> policy() {
                return request -> request.actor() != null && request.actor().grants().contains(request.permission());
            }

            @SuppressWarnings("unchecked")
            public static Object[] controllers(Map<String, Object> seed, ObjectMapper mapper, Validator validator) {
                InMemoryStore store = new InMemoryStore(seed);
                CatalogPolicy<Actor> policy = policy();
                Actors<Actor> actors = actors();
                return new Object[] {
                    new ItemController<>(store.itemsRepo(), mapper, validator, policy, actors),
                    new ItemSummaryController<>(store.summaryRepo(), policy, actors),
                    new CategoryTotalsController<>(store.reportRepo(), policy, actors),
                    new AssetController<>(store.assetRepo(), mapper, validator, policy, actors),
                };
            }

            public static void verifySpringContextRequiresPolicyAndActors(ObjectMapper mapper, Validator validator) {
                // Missing both Policy and Actors -> context startup fails.
                try (AnnotationConfigApplicationContext ctx = new AnnotationConfigApplicationContext()) {
                    ctx.setClassLoader(HandCatalog.class.getClassLoader());
                    InMemoryStore store = new InMemoryStore(Map.of());
                    ctx.registerBean(ItemRepository.class, store::itemsRepo);
                    ctx.registerBean(ObjectMapper.class, () -> mapper);
                    ctx.registerBean(Validator.class, () -> validator);
                    ctx.register(ItemController.class);
                    try {
                        ctx.refresh();
                        throw new AssertionError("Spring context started without CatalogPolicy and Actors beans");
                    } catch (UnsatisfiedDependencyException expected) {
                        // expected: missing policy / actors
                    }
                }
                // Missing Actors alone -> context startup fails.
                try (AnnotationConfigApplicationContext ctx = new AnnotationConfigApplicationContext()) {
                    ctx.setClassLoader(HandCatalog.class.getClassLoader());
                    InMemoryStore store = new InMemoryStore(Map.of());
                    ctx.registerBean(ItemRepository.class, store::itemsRepo);
                    ctx.registerBean(ObjectMapper.class, () -> mapper);
                    ctx.registerBean(Validator.class, () -> validator);
                    ctx.registerBean(CatalogPolicy.class, HandCatalog::policy);
                    ctx.register(ItemController.class);
                    try {
                        ctx.refresh();
                        throw new AssertionError("Spring context started without Actors bean");
                    } catch (UnsatisfiedDependencyException expected) {
                        // expected: missing actors
                    }
                }
                // Both supplied -> context starts cleanly.
                try (AnnotationConfigApplicationContext ctx = new AnnotationConfigApplicationContext()) {
                    ctx.setClassLoader(HandCatalog.class.getClassLoader());
                    InMemoryStore store = new InMemoryStore(Map.of());
                    ctx.registerBean(ItemRepository.class, store::itemsRepo);
                    ctx.registerBean(ObjectMapper.class, () -> mapper);
                    ctx.registerBean(Validator.class, () -> validator);
                    ctx.registerBean(CatalogPolicy.class, HandCatalog::policy);
                    ctx.registerBean(Actors.class, HandCatalog::actors);
                    ctx.register(ItemController.class);
                    ctx.refresh();
                    if (ctx.getBean(ItemController.class) == null) {
                        throw new AssertionError("ItemController bean not created");
                    }
                }
            }

            static final class InMemoryStore {
                final Map<Long, ItemDto> items = new LinkedHashMap<>();
                final Map<Long, TagDto> tags = new LinkedHashMap<>();
                final List<long[]> itemTags = new ArrayList<>();
                final Map<Long, AssetDto> assets = new LinkedHashMap<>();
                final AtomicLong nextItemId = new AtomicLong(100);
                final AtomicLong nextAssetId = new AtomicLong(100);

                @SuppressWarnings("unchecked")
                InMemoryStore(Map<String, Object> seed) {
                    List<Map<String, Object>> itemRows = (List<Map<String, Object>>) seed.getOrDefault("items", List.of());
                    for (Map<String, Object> r : itemRows) {
                        long id = ((Number) r.get("id")).longValue();
                        items.put(id, new ItemDto(id, (String) r.get("name"), (String) r.get("category"),
                                ((Number) r.get("priceCents")).longValue()));
                    }
                    List<Map<String, Object>> tagRows = (List<Map<String, Object>>) seed.getOrDefault("tags", List.of());
                    for (Map<String, Object> r : tagRows) {
                        long id = ((Number) r.get("id")).longValue();
                        tags.put(id, new TagDto(id, (String) r.get("name")));
                    }
                    List<Map<String, Object>> linkRows = (List<Map<String, Object>>) seed.getOrDefault("item_tags", List.of());
                    for (Map<String, Object> r : linkRows) {
                        itemTags.add(new long[] { ((Number) r.get("itemId")).longValue(), ((Number) r.get("tagId")).longValue() });
                    }
                    List<Map<String, Object>> assetRows = (List<Map<String, Object>>) seed.getOrDefault("assets", List.of());
                    for (Map<String, Object> r : assetRows) {
                        long id = ((Number) r.get("id")).longValue();
                        Integer pages = r.get("pages") == null ? null : ((Number) r.get("pages")).intValue();
                        Integer durationSec = r.get("durationSec") == null ? null : ((Number) r.get("durationSec")).intValue();
                        assets.put(id, new AssetDto(id, AssetDto.AssetKind.valueOf((String) r.get("kind")), (String) r.get("title"), pages, durationSec));
                    }
                }

                ItemRepository itemsRepo() {
                    return new ItemRepository() {
                        @Override
                        public List<ItemDto> list(int limit, int offset, SortClause sort, List<FilterPredicate> filters) {
                            List<ItemDto> rows = new ArrayList<>(items.values());
                            if (sort != null && "id".equals(sort.field())) {
                                rows.sort(Comparator.comparing(ItemDto::id));
                                if ("desc".equals(sort.direction())) java.util.Collections.reverse(rows);
                            }
                            return page(rows, limit, offset);
                        }

                        @Override
                        public long count(List<FilterPredicate> filters) {
                            return items.size();
                        }

                        @Override
                        public Optional<ItemDto> findById(Long id) {
                            return Optional.ofNullable(items.get(id));
                        }

                        @Override
                        public ItemDto create(ItemDto dto) {
                            long id = nextItemId.incrementAndGet();
                            ItemDto saved = new ItemDto(id, dto.name(), dto.category(), dto.priceCents());
                            items.put(id, saved);
                            return saved;
                        }

                        @Override
                        public Optional<ItemDto> update(Long id, ItemDto dto) {
                            if (!items.containsKey(id)) return Optional.empty();
                            ItemDto saved = new ItemDto(id, dto.name(), dto.category(), dto.priceCents());
                            items.put(id, saved);
                            return Optional.of(saved);
                        }

                        @Override
                        public Optional<ItemDto> patch(Long id, ItemPatch patch) {
                            ItemDto cur = items.get(id);
                            if (cur == null) return Optional.empty();
                            Map<String, Object> a = patch.assignedValues();
                            ItemDto updated = new ItemDto(
                                    id,
                                    a.containsKey("name") ? (String) a.get("name") : cur.name(),
                                    a.containsKey("category") ? (String) a.get("category") : cur.category(),
                                    a.containsKey("priceCents") ? ((Number) a.get("priceCents")).longValue() : cur.priceCents());
                            items.put(id, updated);
                            return Optional.of(updated);
                        }

                        @Override
                        public boolean delete(Long id) {
                            return items.remove(id) != null;
                        }

                        @Override
                        public List<TagDto> findTags(Long id, int limit, int offset) {
                            List<TagDto> out = new ArrayList<>();
                            for (long[] pair : itemTags) {
                                if (pair[0] == id) {
                                    TagDto t = tags.get(pair[1]);
                                    if (t != null) out.add(t);
                                }
                            }
                            out.sort(Comparator.comparing(TagDto::id));
                            return page(out, limit, offset);
                        }
                    };
                }

                ItemSummaryRepository summaryRepo() {
                    return new ItemSummaryRepository() {
                        @Override
                        public List<ItemSummaryDto> list(int limit, int offset, SortClause sort, List<FilterPredicate> filters) {
                            List<ItemSummaryDto> rows = items.values().stream()
                                    .map(i -> new ItemSummaryDto(i.id(), i.name(), i.priceCents()))
                                    .collect(Collectors.toCollection(ArrayList::new));
                            if (sort != null && "id".equals(sort.field())) {
                                rows.sort(Comparator.comparing(ItemSummaryDto::id));
                                if ("desc".equals(sort.direction())) java.util.Collections.reverse(rows);
                            }
                            return page(rows, limit, offset);
                        }

                        @Override
                        public long count(List<FilterPredicate> filters) {
                            return items.size();
                        }

                        @Override
                        public Optional<ItemSummaryDto> findById(Long id) {
                            ItemDto i = items.get(id);
                            return i == null ? Optional.empty() : Optional.of(new ItemSummaryDto(i.id(), i.name(), i.priceCents()));
                        }
                    };
                }

                CategoryTotalsRepository reportRepo() {
                    return new CategoryTotalsRepository() {
                        private List<CategoryTotalsDto> rows() {
                            Map<String, List<ItemDto>> grouped = new LinkedHashMap<>();
                            for (ItemDto i : items.values()) {
                                grouped.computeIfAbsent(i.category(), k -> new ArrayList<>()).add(i);
                            }
                            List<CategoryTotalsDto> out = new ArrayList<>();
                            for (Map.Entry<String, List<ItemDto>> e : grouped.entrySet()) {
                                long count = e.getValue().size();
                                long sum = e.getValue().stream().mapToLong(ItemDto::priceCents).sum();
                                out.add(new CategoryTotalsDto(e.getKey(), count, sum));
                            }
                            return out;
                        }

                        @Override
                        public List<CategoryTotalsDto> list(int limit, int offset, SortClause sort, List<FilterPredicate> filters) {
                            List<CategoryTotalsDto> out = rows();
                            if (sort != null && "category".equals(sort.field())) {
                                out.sort(Comparator.comparing(CategoryTotalsDto::category));
                                if ("desc".equals(sort.direction())) java.util.Collections.reverse(out);
                            }
                            return page(out, limit, offset);
                        }

                        @Override
                        public long count(List<FilterPredicate> filters) {
                            return rows().size();
                        }
                    };
                }

                AssetRepository assetRepo() {
                    return new AssetRepository() {
                        @Override
                        public List<AssetDto> list(int limit, int offset, SortClause sort, List<FilterPredicate> filters) {
                            List<AssetDto> rows = new ArrayList<>(assets.values());
                            if (sort != null && "id".equals(sort.field())) {
                                rows.sort(Comparator.comparing(AssetDto::id));
                                if ("desc".equals(sort.direction())) java.util.Collections.reverse(rows);
                            }
                            return page(rows, limit, offset);
                        }

                        @Override
                        public long count(List<FilterPredicate> filters) {
                            return assets.size();
                        }

                        @Override
                        public Optional<AssetDto> findById(Long id) {
                            return Optional.ofNullable(assets.get(id));
                        }

                        @Override
                        public List<AssetDto> listByType(String disc, int limit, int offset, SortClause sort, List<FilterPredicate> filters) {
                            List<AssetDto> rows = assets.values().stream()
                                    .filter(a -> a.kind() != null && Objects.equals(disc, a.kind().name()))
                                    .collect(Collectors.toCollection(ArrayList::new));
                            if (sort != null && "id".equals(sort.field())) {
                                rows.sort(Comparator.comparing(AssetDto::id));
                                if ("desc".equals(sort.direction())) java.util.Collections.reverse(rows);
                            }
                            return page(rows, limit, offset);
                        }

                        @Override
                        public Optional<AssetDto> findByIdAndType(Long id, String disc) {
                            AssetDto a = assets.get(id);
                            return a != null && a.kind() != null && Objects.equals(disc, a.kind().name()) ? Optional.of(a) : Optional.empty();
                        }

                        @Override
                        public AssetDto createWithType(String disc, AssetDto dto) {
                            long id = nextAssetId.incrementAndGet();
                            AssetDto saved = new AssetDto(id, AssetDto.AssetKind.valueOf(disc), dto.title(), dto.pages(), dto.durationSec());
                            assets.put(id, saved);
                            return saved;
                        }

                        @Override
                        public Optional<AssetDto> updateByIdAndType(Long id, String disc, AssetDto dto) {
                            AssetDto cur = assets.get(id);
                            if (cur == null || cur.kind() == null || !Objects.equals(disc, cur.kind().name())) return Optional.empty();
                            AssetDto saved = new AssetDto(id, AssetDto.AssetKind.valueOf(disc), dto.title(), dto.pages(), dto.durationSec());
                            assets.put(id, saved);
                            return Optional.of(saved);
                        }

                        @Override
                        public Optional<AssetDto> patchByIdAndType(Long id, String disc, Map<String, Object> a) {
                            AssetDto cur = assets.get(id);
                            if (cur == null || cur.kind() == null || !Objects.equals(disc, cur.kind().name())) return Optional.empty();
                            AssetDto saved = new AssetDto(
                                    id,
                                    AssetDto.AssetKind.valueOf(disc),
                                    a.containsKey("title") ? (String) a.get("title") : cur.title(),
                                    a.containsKey("pages") ? (a.get("pages") == null ? null : ((Number) a.get("pages")).intValue()) : cur.pages(),
                                    a.containsKey("durationSec") ? (a.get("durationSec") == null ? null : ((Number) a.get("durationSec")).intValue()) : cur.durationSec());
                            assets.put(id, saved);
                            return Optional.of(saved);
                        }

                        @Override
                        public boolean deleteByIdAndType(Long id, String disc) {
                            AssetDto cur = assets.get(id);
                            if (cur == null || cur.kind() == null || !Objects.equals(disc, cur.kind().name())) return false;
                            assets.remove(id);
                            return true;
                        }
                    };
                }

                private static <T> List<T> page(List<T> rows, int limit, int offset) {
                    if (offset >= rows.size()) return List.of();
                    int end = (int) Math.min((long) rows.size(), (long) offset + limit);
                    return rows.subList(offset, end);
                }
            }
        }
        """;
}

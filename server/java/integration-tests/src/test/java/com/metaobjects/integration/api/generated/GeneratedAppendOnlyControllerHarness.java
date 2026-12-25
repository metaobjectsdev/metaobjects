package com.metaobjects.integration.api.generated;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.metaobjects.generator.spring.SpringControllerGenerator;
import com.metaobjects.generator.spring.SpringDtoGenerator;
import com.metaobjects.generator.spring.SpringFilterAllowlistGenerator;
import com.metaobjects.generator.spring.SpringRepositoryGenerator;
import com.metaobjects.integration.api.TomcatHost;
import com.metaobjects.loader.LoaderOptions;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.loader.uri.URIHelper;
import jakarta.validation.Validation;
import jakarta.validation.Validator;

import javax.tools.DiagnosticCollector;
import javax.tools.JavaCompiler;
import javax.tools.JavaFileObject;
import javax.tools.ToolProvider;
import java.io.File;
import java.lang.reflect.Constructor;
import java.net.URI;
import java.net.URL;
import java.net.URLClassLoader;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.stream.Collectors;
import java.util.stream.Stream;

/**
 * ADR-0074: host the GENERATED Java Spring {@code @RestController}s of
 * {@code fixtures/api-contract-conformance/append-only/} ({@code AuditEntry},
 * {@code InheritedEntry}, {@code Note}) over embedded Tomcat and drive the shared scenarios.
 */
public final class GeneratedAppendOnlyControllerHarness implements AutoCloseable {

    private static final String PKG = "acme.audit";

    private final ObjectMapper mapper = new ObjectMapper();
    private final Validator validator = Validation.buildDefaultValidatorFactory().getValidator();
    private final URLClassLoader classLoader;
    private final Map<String, List<Map<String, Object>>> seed;
    private final Class<?> auditDtoClass;
    private final Class<?> inheritedDtoClass;
    private final Class<?> noteDtoClass;
    private final Constructor<?> auditRepoCtor;
    private final Constructor<?> inheritedRepoCtor;
    private final Constructor<?> noteRepoCtor;
    private final Constructor<?> auditCtrlCtor;
    private final Constructor<?> inheritedCtrlCtor;
    private final Constructor<?> noteCtrlCtor;
    private TomcatHost host;

    public GeneratedAppendOnlyControllerHarness(Path corpusRoot, Path genDir,
                                                Map<String, List<Map<String, Object>>> seed) throws Exception {
        this.seed = seed;
        Path srcDir = genDir.resolve("src");
        Path classesDir = genDir.resolve("classes");
        Files.createDirectories(srcDir);
        Files.createDirectories(classesDir);

        MetaDataLoader loader = loadCorpus(corpusRoot.resolve("append-only/meta.json"));
        loader.getRoot().setPhysicalNaming(com.metaobjects.config.SourceResolver.resolvePhysicalNaming(corpusRoot));
        loader.getRoot().setWireFormat(com.metaobjects.config.SourceResolver
            .discoverWireFormat(List.of(corpusRoot.toUri()))
            .orElse(com.metaobjects.config.WireFormat.DEFAULT));

        runGenerator(new SpringControllerGenerator(), loader, srcDir);
        runGenerator(new SpringDtoGenerator(), loader, srcDir);
        runGenerator(new SpringRepositoryGenerator(), loader, srcDir);
        runGenerator(new SpringFilterAllowlistGenerator(), loader, srcDir);

        Path pkgDir = srcDir.resolve(PKG.replace('.', '/'));
        // Append-only repositories must not declare update/patch/delete.
        for (String name : List.of("AuditEntry", "InheritedEntry")) {
            String repoSrc = Files.readString(pkgDir.resolve(name + "Repository.java"), StandardCharsets.UTF_8);
            if (repoSrc.contains("update(") || repoSrc.contains("patch(") || repoSrc.contains("delete(")) {
                throw new IllegalStateException(name + "Repository unexpectedly declared update/patch/delete");
            }
        }

        Files.writeString(pkgDir.resolve("InMemoryAuditEntryRepository.java"), inMemoryAppendOnlyRepo("AuditEntry", "actor", "message"));
        Files.writeString(pkgDir.resolve("InMemoryInheritedEntryRepository.java"), inMemoryAppendOnlyRepo("InheritedEntry", "source", "detail"));
        Files.writeString(pkgDir.resolve("InMemoryNoteRepository.java"), inMemoryNoteRepo());

        compile(srcDir, classesDir);

        this.classLoader = new URLClassLoader(new URL[]{ classesDir.toUri().toURL() }, getClass().getClassLoader());
        this.auditDtoClass = classLoader.loadClass(PKG + ".AuditEntryDto");
        this.inheritedDtoClass = classLoader.loadClass(PKG + ".InheritedEntryDto");
        this.noteDtoClass = classLoader.loadClass(PKG + ".NoteDto");

        this.auditRepoCtor = classLoader.loadClass(PKG + ".InMemoryAuditEntryRepository").getDeclaredConstructor(List.class);
        this.inheritedRepoCtor = classLoader.loadClass(PKG + ".InMemoryInheritedEntryRepository").getDeclaredConstructor(List.class);
        this.noteRepoCtor = classLoader.loadClass(PKG + ".InMemoryNoteRepository").getDeclaredConstructor(List.class);

        this.auditCtrlCtor = classLoader.loadClass(PKG + ".AuditEntryController")
            .getDeclaredConstructor(classLoader.loadClass(PKG + ".AuditEntryRepository"), ObjectMapper.class, Validator.class);
        this.inheritedCtrlCtor = classLoader.loadClass(PKG + ".InheritedEntryController")
            .getDeclaredConstructor(classLoader.loadClass(PKG + ".InheritedEntryRepository"), ObjectMapper.class, Validator.class);
        this.noteCtrlCtor = classLoader.loadClass(PKG + ".NoteController")
            .getDeclaredConstructor(classLoader.loadClass(PKG + ".NoteRepository"), ObjectMapper.class, Validator.class);
    }

    public void reset() throws Exception {
        List<Object> auditRows = convert("audit_entries", auditDtoClass);
        List<Object> inheritedRows = convert("inherited_entries", inheritedDtoClass);
        List<Object> noteRows = convert("notes", noteDtoClass);

        Object auditCtrl = auditCtrlCtor.newInstance(auditRepoCtor.newInstance(auditRows), mapper, validator);
        Object inheritedCtrl = inheritedCtrlCtor.newInstance(inheritedRepoCtor.newInstance(inheritedRows), mapper, validator);
        Object noteCtrl = noteCtrlCtor.newInstance(noteRepoCtor.newInstance(noteRows), mapper, validator);

        if (host != null) host.close();
        this.host = TomcatHost.start(mapper, auditCtrl, inheritedCtrl, noteCtrl);
    }

    private List<Object> convert(String key, Class<?> dtoClass) {
        List<Object> out = new ArrayList<>();
        for (Map<String, Object> row : seed.getOrDefault(key, List.of())) {
            out.add(mapper.convertValue(row, dtoClass));
        }
        return out;
    }

    public Response exchange(String method, String path, Object jsonBody) throws Exception {
        TomcatHost.Response res = host.exchange(method, path, jsonBody == null ? null : mapper.writeValueAsString(jsonBody));
        return new Response(res.status(), res.body());
    }

    public Object parseBody(String body) {
        return TomcatHost.parseBody(mapper, body);
    }

    @Override
    public void close() throws Exception {
        if (host != null) host.close();
        classLoader.close();
    }

    public record Response(int status, String body) {}

    private static String inMemoryAppendOnlyRepo(String name, String f1, String f2) {
        String dto = name + "Dto";
        return """
            package %s;
            import com.fasterxml.jackson.databind.ObjectMapper;
            import com.metaobjects.generator.spring.runtime.FilterPredicate;
            import java.util.*;
            public final class InMemory%sRepository implements %sRepository {
                private static final ObjectMapper M = new ObjectMapper();
                private final List<%s> rows = new ArrayList<>();
                private long nextId = 1;
                public InMemory%sRepository(List<%s> initial) {
                    for (%s r : initial) {
                        rows.add(r);
                        if (r.id() != null && r.id() >= nextId) nextId = r.id() + 1;
                    }
                }
                @Override public List<%s> list(int limit, int offset, SortClause sort, List<FilterPredicate> filters) {
                    List<%s> out = new ArrayList<>(rows);
                    out.sort(Comparator.comparing(%s::id));
                    int from = Math.min(offset, out.size());
                    int to = Math.min(from + limit, out.size());
                    return new ArrayList<>(out.subList(from, to));
                }
                @Override public long count(List<FilterPredicate> filters) { return rows.size(); }
                @Override public Optional<%s> findById(Long id) {
                    return rows.stream().filter(r -> Objects.equals(r.id(), id)).findFirst();
                }
                @SuppressWarnings("unchecked")
                @Override public %s create(%s dto) {
                    long id = dto.id() != null ? dto.id() : nextId++;
                    Map<String, Object> m = M.convertValue(dto, Map.class);
                    m.put("id", id);
                    %s saved = M.convertValue(m, %s.class);
                    rows.add(saved);
                    return saved;
                }
            }
            """.formatted(PKG, name, name, dto, name, dto, dto, dto, dto, dto, dto, dto, dto, dto, dto);
    }

    private static String inMemoryNoteRepo() {
        return """
            package %s;
            import com.fasterxml.jackson.databind.ObjectMapper;
            import com.metaobjects.generator.spring.runtime.FilterPredicate;
            import java.util.*;
            public final class InMemoryNoteRepository implements NoteRepository {
                private static final ObjectMapper M = new ObjectMapper();
                private final List<NoteDto> rows = new ArrayList<>();
                private long nextId = 1;
                public InMemoryNoteRepository(List<NoteDto> initial) {
                    for (NoteDto r : initial) {
                        rows.add(r);
                        if (r.id() != null && r.id() >= nextId) nextId = r.id() + 1;
                    }
                }
                @Override public List<NoteDto> list(int limit, int offset, SortClause sort, List<FilterPredicate> filters) {
                    List<NoteDto> out = new ArrayList<>(rows);
                    out.sort(Comparator.comparing(NoteDto::id));
                    int from = Math.min(offset, out.size());
                    int to = Math.min(from + limit, out.size());
                    return new ArrayList<>(out.subList(from, to));
                }
                @Override public long count(List<FilterPredicate> filters) { return rows.size(); }
                @Override public Optional<NoteDto> findById(Long id) {
                    return rows.stream().filter(r -> Objects.equals(r.id(), id)).findFirst();
                }
                @SuppressWarnings("unchecked")
                @Override public NoteDto create(NoteDto dto) {
                    long id = dto.id() != null ? dto.id() : nextId++;
                    Map<String, Object> m = M.convertValue(dto, Map.class);
                    m.put("id", id);
                    NoteDto saved = M.convertValue(m, NoteDto.class);
                    rows.add(saved);
                    return saved;
                }
                @SuppressWarnings("unchecked")
                @Override public Optional<NoteDto> update(Long id, NoteDto dto) {
                    for (int i = 0; i < rows.size(); i++) {
                        if (Objects.equals(rows.get(i).id(), id)) {
                            Map<String, Object> m = M.convertValue(dto, Map.class);
                            m.put("id", id);
                            NoteDto next = M.convertValue(m, NoteDto.class);
                            rows.set(i, next);
                            return Optional.of(next);
                        }
                    }
                    return Optional.empty();
                }
                @SuppressWarnings("unchecked")
                @Override public Optional<NoteDto> patch(Long id, NotePatch patch) {
                    for (int i = 0; i < rows.size(); i++) {
                        if (Objects.equals(rows.get(i).id(), id)) {
                            Map<String, Object> m = M.convertValue(rows.get(i), Map.class);
                            if (patch.hasBody()) m.put("body", patch.body());
                            NoteDto next = M.convertValue(m, NoteDto.class);
                            rows.set(i, next);
                            return Optional.of(next);
                        }
                    }
                    return Optional.empty();
                }
                @Override public boolean delete(Long id) {
                    return rows.removeIf(r -> Objects.equals(r.id(), id));
                }
            }
            """.formatted(PKG);
    }

    private static MetaDataLoader loadCorpus(Path metaJson) {
        URI uri = URIHelper.toURI("model:file:" + metaJson.toAbsolutePath().toString().replace('\\', '/'));
        MetaDataLoader loader = new MetaDataLoader(LoaderOptions.create(false, false, true),
            MetaDataLoader.SUBTYPE_MANUAL, "api-contract-append-only-generated");
        loader.setSourceURIs(List.of(uri));
        loader.init();
        return loader;
    }

    private static void runGenerator(Object generator, MetaDataLoader loader, Path outDir) {
        Map<String, String> args = new HashMap<>();
        args.put("outputDir", outDir.toString());
        ((com.metaobjects.generator.direct.MultiFileDirectGeneratorBase<?>) generator).setArgs(args);
        ((com.metaobjects.generator.direct.MultiFileDirectGeneratorBase<?>) generator).execute(loader);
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
        boolean ok = javac.getTask(null, fm, diags, opts, null, fm.getJavaFileObjectsFromFiles(sources)).call();
        if (!ok) {
            StringBuilder sb = new StringBuilder("generated sources failed to compile:\n");
            for (var d : diags.getDiagnostics()) sb.append("  ").append(d.getKind()).append(": ").append(d.getMessage(null)).append('\n');
            throw new IllegalStateException(sb.toString());
        }
    }
}

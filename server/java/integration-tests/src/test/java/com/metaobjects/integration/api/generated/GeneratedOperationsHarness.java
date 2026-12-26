package com.metaobjects.integration.api.generated;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.metaobjects.generator.FileEmittingGenerator;
import com.metaobjects.generator.spring.SpringDtoGenerator;
import com.metaobjects.generator.spring.SpringServiceGenerator;
import com.metaobjects.generator.spring.SpringServiceRoutesGenerator;
import com.metaobjects.generator.spring.SpringValueObjectGenerator;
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
 * Hosts the GENERATED declared-operation shells of the {@code operations/} corpus over real HTTP:
 * the {@code value-object}, {@code service} and {@code service-routes} generators' output, plus
 * the one hand-written piece, {@code acme.notes.HandNotes} — the bodies, the policy and the actor
 * the corpus README describes, over an in-memory note store.
 */
public final class GeneratedOperationsHarness implements AutoCloseable {

    private static final String PKG = "acme.notes";

    private final ObjectMapper mapper = new ObjectMapper();
    private final Validator validator = Validation.buildDefaultValidatorFactory().getValidator();
    private final URLClassLoader classLoader;
    private final Method routes;
    private final List<Map<String, Object>> seed;
    private TomcatHost host;

    public GeneratedOperationsHarness(Path corpusRoot, Path genDir, List<Map<String, Object>> seed) throws Exception {
        this.seed = seed;
        Path srcDir = genDir.resolve("src");
        Path classesDir = genDir.resolve("classes");
        Files.createDirectories(srcDir);
        Files.createDirectories(classesDir);

        MetaDataLoader loader = loadCorpus(corpusRoot.resolve("meta.json"));
        loader.getRoot().setPhysicalNaming(com.metaobjects.config.SourceResolver.resolvePhysicalNaming(corpusRoot));
        loader.getRoot().setWireFormat(
            com.metaobjects.config.SourceResolver.discoverWireFormat(List.of(corpusRoot.toUri()))
                .orElse(com.metaobjects.config.WireFormat.DEFAULT));

        Map<String, String> args = new HashMap<>();
        args.put("outputDir", srcDir.toString());
        SpringValueObjectGenerator vo = new SpringValueObjectGenerator();
        vo.setArgs(args);
        vo.execute(loader);
        SpringDtoGenerator dto = new SpringDtoGenerator();
        dto.setArgs(args);
        dto.execute(loader);
        for (FileEmittingGenerator g : List.of(new SpringServiceGenerator(), new SpringServiceRoutesGenerator())) {
            g.setArgs(args);
            g.execute(loader);
        }
        Path pkgDir = srcDir.resolve(PKG.replace('.', '/'));
        for (String f : List.of("Actors.java", "NotesBodies.java", "NotesPolicy.java", "NotesService.java", "NotesServiceRoutes.java")) {
            if (!Files.exists(pkgDir.resolve(f))) throw new IllegalStateException("not generated: " + pkgDir.resolve(f));
        }
        Files.writeString(pkgDir.resolve("HandNotes.java"), HAND_NOTES);
        compile(srcDir, classesDir);

        this.classLoader = new URLClassLoader(new URL[]{classesDir.toUri().toURL()}, getClass().getClassLoader());
        this.routes = classLoader.loadClass(PKG + ".HandNotes")
            .getMethod("routes", List.class, ObjectMapper.class, Validator.class);
    }

    /** A fresh store from the seed, and fresh routes on a fresh Tomcat. */
    public void reset() throws Exception {
        if (host != null) host.close();
        host = TomcatHost.start(mapper, routes.invoke(null, seed, mapper, validator));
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

    /** The corpus README's hand-written bodies, policy and actor. */
    private static final String HAND_NOTES = """
        package acme.notes;

        import com.fasterxml.jackson.databind.ObjectMapper;
        import com.metaobjects.generator.spring.runtime.BodyContext;
        import com.metaobjects.generator.spring.runtime.PermissionRequest;
        import jakarta.validation.Validator;

        import java.util.LinkedHashMap;
        import java.util.List;
        import java.util.Locale;
        import java.util.Map;
        import java.util.Set;

        public final class HandNotes implements NotesBodies<HandNotes.Actor>, NotesPolicy<HandNotes.Actor> {

            public record Actor(String name, Set<String> grants) {}

            record Note(long id, String title, boolean pinned, String editKey) {
                NoteDto dto() {
                    return new NoteDto(id, title, pinned, editKey);
                }
            }

            private final Map<Long, Note> notes = new LinkedHashMap<>();

            public static Object routes(List<Map<String, Object>> seed, ObjectMapper mapper, Validator validator) {
                HandNotes hand = new HandNotes();
                for (Map<String, Object> row : seed) {
                    long id = ((Number) row.get("id")).longValue();
                    hand.notes.put(id, new Note(id, (String) row.get("title"), (Boolean) row.get("pinned"), (String) row.get("editKey")));
                }
                NotesService<Actor> service = new NotesService<>(hand, hand);
                Actors<Actor> actors = request -> {
                    String name = request.getHeader("x-actor");
                    if (name == null) return null;
                    String grants = request.getHeader("x-grants");
                    return new Actor(name, grants == null || grants.isEmpty() ? Set.of() : Set.of(grants.split(",")));
                };
                return new NotesServiceRoutes<>(service, actors, mapper, validator);
            }

            @Override
            public boolean allows(PermissionRequest<Actor> request) {
                return request.actor() != null && request.actor().grants().contains(request.permission());
            }

            @Override
            public NoteCount noteCount(BodyContext<Actor> ctx) {
                long pinned = notes.values().stream().filter(Note::pinned).count();
                return new NoteCount((long) notes.size(), pinned);
            }

            @Override
            public SearchHits searchNotes(SearchInput input, BodyContext<Actor> ctx) {
                String q = input.q().toLowerCase(Locale.ROOT);
                return new SearchHits(notes.values().stream().filter(n -> n.title().toLowerCase(Locale.ROOT).contains(q)).count());
            }

            @Override
            public MessageReceipt postMessage(PostMessageInput input, BodyContext<Actor> ctx) {
                if ("nobody".equals(input.to())) return ctx.refuse("recipient_unknown");
                return new MessageReceipt(input.to(), (long) input.text().length());
            }

            @Override
            public void clearDrafts(BodyContext<Actor> ctx) {
            }

            @Override
            public NoteDigest renameNote(RenameInput input, BodyContext<Actor> ctx) {
                Long key = ctx.key();
                Note note = notes.get(key);
                if (note == null) return ctx.notFound();
                if (note.title().equals(input.title())) return ctx.refuse("title_unchanged");
                Note renamed = new Note(note.id(), input.title(), note.pinned(), note.editKey());
                notes.put(key, renamed);
                return digest(renamed);
            }

            @Override
            public NoteCount pinNotes(PinNotesInput input, BodyContext<Actor> ctx) {
                if (!notes.keySet().containsAll(input.noteIds())) return ctx.notFound();
                for (Long id : input.noteIds()) {
                    notes.computeIfPresent(id, (k, n) -> new Note(n.id(), n.title(), true, n.editKey()));
                }
                return noteCount(ctx);
            }

            @Override
            public NoteDigest noteDigest(NoteRef input, BodyContext<Actor> ctx) {
                Note note = notes.get(input.noteId());
                if (note == null) return ctx.notFound();
                return digest(note);
            }

            @Override
            public NoteDto noteRecord(NoteRef input, BodyContext<Actor> ctx) {
                Note note = notes.get(input.noteId());
                if (note == null) return ctx.notFound();
                return note.dto();
            }

            @Override
            public List<NoteDto> noteRecords(Map<String, String> query, BodyContext<Actor> ctx) {
                return notes.values().stream().map(Note::dto).toList();
            }

            private static NoteDigest digest(Note note) {
                return new NoteDigest(note.id(), note.title(), (long) note.title().length());
            }
        }
        """;

    private static MetaDataLoader loadCorpus(Path metaJson) {
        URI uri = URIHelper.toURI("model:file:" + metaJson.toAbsolutePath().toString().replace('\\', '/'));
        MetaDataLoader loader = new MetaDataLoader(LoaderOptions.create(false, false, true),
            MetaDataLoader.SUBTYPE_MANUAL, "api-contract-operations-generated");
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
            StringBuilder sb = new StringBuilder("generated sources failed to compile:\n");
            for (var d : diags.getDiagnostics()) {
                sb.append("  ").append(d.getKind()).append(": ").append(d.getMessage(null));
                if (d.getSource() != null) sb.append(" at ").append(d.getSource().getName()).append(':').append(d.getLineNumber());
                sb.append('\n');
            }
            throw new IllegalStateException(sb.toString());
        }
    }
}

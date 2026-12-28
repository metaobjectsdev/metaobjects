package com.metaobjects.integration.api.generated;

import com.fasterxml.jackson.core.JsonParser;
import com.fasterxml.jackson.databind.DeserializationContext;
import com.fasterxml.jackson.databind.JsonDeserializer;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.SerializationFeature;
import com.fasterxml.jackson.databind.module.SimpleModule;
import com.fasterxml.jackson.datatype.jsr310.JavaTimeModule;
import com.metaobjects.generator.spring.SpringControllerGenerator;
import com.metaobjects.generator.spring.SpringDtoGenerator;
import com.metaobjects.generator.spring.SpringFilterAllowlistGenerator;
import com.metaobjects.generator.spring.SpringRepositoryGenerator;
import com.metaobjects.integration.api.TomcatHost;
import com.metaobjects.io.json.MetaEndpoint;
import com.metaobjects.loader.LoaderOptions;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.loader.uri.URIHelper;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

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
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.stream.Collectors;
import java.util.stream.Stream;

/**
 * SP-F Unit 1 — host the GENERATED Java Spring {@code @RestController} for the
 * {@code Author} corpus entity over real HTTP (an embedded Tomcat, {@link TomcatHost}) and
 * drive the api-contract scenarios against it.
 *
 * <p>Mechanism (the SP-C / SP-E generate→compile→load pattern):</p>
 * <ol>
 *   <li>Load {@code fixtures/api-contract-conformance/meta.json} into a
 *       {@link MetaDataLoader}.</li>
 *   <li>Run the four codegen-spring generators — {@link SpringControllerGenerator},
 *       {@link SpringDtoGenerator}, {@link SpringRepositoryGenerator},
 *       {@link SpringFilterAllowlistGenerator} — for {@code Author} into a temp
 *       dir. The {@code AuthorController} emitted here is the artifact under
 *       test; it is hosted UNMODIFIED.</li>
 *   <li>Emit the ONLY hand-written piece — the in-memory
 *       {@link InMemoryAuthorRepositorySource} (the consumer seam behind the
 *       generated {@code AuthorRepository} interface) — into the same dir so it
 *       compiles against the generated interface + DTO.</li>
 *   <li>Compile every emitted source with the system Java compiler (classpath =
 *       the test classpath, so {@code FilterPredicate} etc. resolve); load via a
 *       child-first-of-test {@link URLClassLoader}.</li>
 *   <li>Instantiate the in-memory repo (seeded from {@code seed.json}) and the
 *       generated controller (constructor-injecting the repo), and serve it from an
 *       embedded Tomcat ({@link TomcatHost}) over a real socket — the servlet container
 *       is where raw brackets, malformed escapes and raw {@code %} are decided, and
 *       MockMvc reproduces none of it.</li>
 * </ol>
 *
 * <p>The harness is re-seeded per scenario (a fresh repo + controller +
 * Tomcat), matching the per-scenario isolation the hand-rolled lane gets from
 * TRUNCATE/seed.</p>
 */
public final class GeneratedAuthorControllerHarness implements AutoCloseable {

    private static final String ENTITY_PKG = "acme.blog";
    private static final String CONTROLLER_FQCN = ENTITY_PKG + ".AuthorController";
    private static final String DTO_FQCN = ENTITY_PKG + ".AuthorDto";
    private static final String REPO_FQCN = ENTITY_PKG + ".AuthorRepository";

    // ADR-0036 Wave 2: createdAt is a bare field.timestamp → instant/tz-aware, so the
    // generated AuthorDto.createdAt is a java.time.Instant. The corpus seed strings are
    // offset-less wall-clock (yyyy-MM-ddTHH:mm:ss); an offset-less instant body is
    // interpreted as UTC (the cross-port instant wire contract — mirrors the C# lane).
    private static final String UTC_SUFFIX = "Z";

    /** Jackson mapper used both by the served controller's converter and to (de)serialize bodies. */
    private final ObjectMapper mapper;
    private final URLClassLoader classLoader;
    private final Class<?> dtoClass;
    private final Constructor<?> dtoCtor;       // (Long id, String name, String bio, Instant createdAt, String issuedCurrency, Instant autoCreatedAt, Instant autoUpdatedAt)
    private final Constructor<?> controllerCtor;
    private final Constructor<?> repoCtor;       // (List<AuthorDto> seed)
    private final List<Map<String, Object>> seedRows;
    private final byte[] servedMetaBytes;
    // FR-036: the generated controller now injects a jakarta Validator (3-arg ctor) so it can
    // enforce the DTO's field constraints over HTTP. One reference-impl validator for the harness.
    private final Validator validator = Validation.buildDefaultValidatorFactory().getValidator();

    private TomcatHost host;

    /**
     * One-time setup shared by all scenarios: generate, compile, load. The
     * compiled artifacts + classloader are reused; only the seeded repo +
     * controller + Tomcat are rebuilt per scenario.
     *
     * @param corpusRoot fixtures/api-contract-conformance
     * @param genDir     a temp dir (sources + classes are written under it)
     * @param seedRows   the corpus seed rows
     */
    public GeneratedAuthorControllerHarness(Path corpusRoot, Path genDir, List<Map<String, Object>> seedRows)
            throws Exception {
        this(corpusRoot, genDir, seedRows, null);
    }

    public GeneratedAuthorControllerHarness(
            Path corpusRoot, Path genDir, List<Map<String, Object>> seedRows, String listSort)
            throws Exception {
        this.seedRows = seedRows;
        // ADR-0036 Wave 2: createdAt deserializes into java.time.Instant. The corpus
        // scenario/seed bodies are offset-less wall-clock (yyyy-MM-ddTHH:mm:ss), which
        // Jackson's default Instant deserializer rejects. Register an Instant deserializer
        // that interprets an offset-less value as UTC (the instant wire contract — mirrors
        // the C# lane's UtcDateTimeOffsetConverter).
        SimpleModule utcInstant = new SimpleModule()
            .addDeserializer(Instant.class, new JsonDeserializer<Instant>() {
                @Override
                public Instant deserialize(JsonParser p, DeserializationContext ctx)
                        throws java.io.IOException {
                    String raw = p.getValueAsString();
                    if (raw == null || raw.isEmpty()) return null;
                    return parseInstant(raw);
                }
            });
        this.mapper = new ObjectMapper()
            .registerModule(new JavaTimeModule())
            .registerModule(utcInstant)
            .disable(SerializationFeature.WRITE_DATES_AS_TIMESTAMPS)
            // Mirrors Spring Boot's default mapper. The generated request handling does not depend on it:
            // it reads body keys off the raw JSON and the DTOs ignore unknown properties.
            .disable(com.fasterxml.jackson.databind.DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES);

        Path srcDir = genDir.resolve("src");
        Path classesDir = genDir.resolve("classes");
        Files.createDirectories(srcDir);
        Files.createDirectories(classesDir);

        // 1. Load the corpus metadata.
        MetaDataLoader loader = loadCorpus(corpusRoot.resolve("meta.json"));
        // ADR-0058 — this corpus's committed .metaobjects/config.json (at corpusRoot,
        // fixtures/api-contract-conformance/) declares naming.columns: literal; every field
        // here declares no @column, so the generated columns and the runtime's reads of them
        // depend on this. Read with the SAME NeutralConfig reader every port uses.
        loader.getRoot().setPhysicalNaming(
                com.metaobjects.config.SourceResolver.resolvePhysicalNaming(corpusRoot));
        // ADR-0019 Amendment 2 - the corpus's config.json (found by walking up from the corpus dir) pins the wire form (string / omit).
        loader.getRoot().setWireFormat(
                com.metaobjects.config.SourceResolver.discoverWireFormat(java.util.List.of((corpusRoot).toUri()))
                        .orElse(com.metaobjects.config.WireFormat.DEFAULT));
        this.servedMetaBytes = MetaEndpoint.metaJson(loader.getRoot()).getBytes(StandardCharsets.UTF_8);

        // 2. Run the four generators — emit the GENERATED controller + DTO + repo interface +
        //    filter allowlist into srcDir, UNMODIFIED.
        Map<String, String> ctrlExtra = listSort == null ? Map.of() : Map.of(SpringControllerGenerator.ARG_LIST_SORT, listSort);
        runGenerator(new SpringControllerGenerator(), loader, srcDir, ctrlExtra);
        runGenerator(new SpringDtoGenerator(), loader, srcDir, Map.of());
        runGenerator(new SpringRepositoryGenerator(), loader, srcDir, Map.of());
        runGenerator(new SpringFilterAllowlistGenerator(), loader, srcDir, Map.of());

        // 3. Emit the ONLY hand-written piece — the in-memory repo impl — alongside.
        Path repoImpl = srcDir.resolve(ENTITY_PKG.replace('.', '/'))
            .resolve("InMemoryAuthorRepository.java");
        Files.createDirectories(repoImpl.getParent());
        Files.writeString(repoImpl, InMemoryAuthorRepositorySource.SOURCE);

        // 4. Compile everything against the test classpath.
        compile(srcDir, classesDir);

        // 5. Load the compiled classes (child of the test loader so Spring + runtime types resolve).
        this.classLoader = new URLClassLoader(
            new URL[]{ classesDir.toUri().toURL() }, getClass().getClassLoader());
        this.dtoClass = classLoader.loadClass(DTO_FQCN);
        // The DTO record's components follow DECLARED field order: id, name, bio, createdAt,
        // issuedCurrency (FR-037 R1 @mutability "writeOnce"), then the two @autoSet timestamp
        // columns (autoCreatedAt onCreate, autoUpdatedAt onUpdate) — issue #203 / ADR-0045.
        this.dtoCtor = dtoClass.getDeclaredConstructor(
            Long.class, String.class, String.class, Instant.class, String.class,
            Instant.class, Instant.class);
        Class<?> repoInterface = classLoader.loadClass(REPO_FQCN);
        Class<?> controllerClass = classLoader.loadClass(CONTROLLER_FQCN);
        this.controllerCtor = controllerClass.getDeclaredConstructor(
            repoInterface, ObjectMapper.class, Validator.class);
        Class<?> repoImplClass = classLoader.loadClass(InMemoryAuthorRepositorySource.FQCN);
        this.repoCtor = repoImplClass.getDeclaredConstructor(List.class);
    }

    /**
     * Re-seed for a scenario. {@code seed=false} hosts an empty repo (the
     * {@code list-empty} scenario's TRUNCATE analogue); otherwise the 5 corpus
     * authors are loaded fresh.
     */
    public void reset(boolean seed) throws Exception {
        List<Object> dtos = new ArrayList<>();
        if (seed) {
            for (Map<String, Object> row : seedRows) dtos.add(dtoFromRow(row));
        }
        Object repo = repoCtor.newInstance(dtos);
        Object controller = controllerCtor.newInstance(repo, mapper, validator);

        if (host != null) host.close();
        this.host = TomcatHost.start(mapper, controller, new ServedMetaController(servedMetaBytes));
    }

    /** Loopback base URL of the running embedded Tomcat server (without trailing slash). */
    public String baseUrl() {
        if (host == null) throw new IllegalStateException("call reset(...) before baseUrl()");
        return host.baseUrl();
    }

    @RestController
    public static final class ServedMetaController {
        private final byte[] body;

        ServedMetaController(byte[] body) {
            this.body = body;
        }

        @GetMapping("/api" + MetaEndpoint.META_ROUTE_PATH)
        public ResponseEntity<byte[]> meta() {
            return ResponseEntity.ok().contentType(MediaType.APPLICATION_JSON).body(body);
        }
    }

    /** Issue a scenario request and return the (status, body-string) pair. */
    public Response exchange(String method, String path, Object jsonBody) throws Exception {
        TomcatHost.Response res = host.exchange(
            method, path, jsonBody == null ? null : mapper.writeValueAsString(jsonBody));
        return new Response(res.status(), res.body());
    }

    /** Parse a response body string into Map/List/scalar/null (the assertion shape). */
    public Object parseBody(String body) {
        return TomcatHost.parseBody(mapper, body);
    }

    @Override
    public void close() throws Exception {
        if (host != null) host.close();
        classLoader.close();
    }

    /** HTTP status + raw body string. */
    public record Response(int status, String body) {}

    // -----------------------------------------------------------------------
    // setup helpers
    // -----------------------------------------------------------------------

    private static MetaDataLoader loadCorpus(Path metaJson) {
        URI uri = URIHelper.toURI(
            "model:file:" + metaJson.toAbsolutePath().toString().replace('\\', '/'));
        MetaDataLoader loader = new MetaDataLoader(
            LoaderOptions.create(false, false, true),
            MetaDataLoader.SUBTYPE_MANUAL,
            "api-contract-generated");
        loader.setSourceURIs(List.of(uri));
        loader.init();
        return loader;
    }

    /** Run one MultiFileDirectGenerator into {@code outDir} via its {@code outputDir} arg. */
    private static void runGenerator(Object generator, MetaDataLoader loader, Path outDir, Map<String, String> extra) {
        Map<String, String> args = new HashMap<>(extra);
        args.put("outputDir", outDir.toString());
        // All four generators extend MultiFileDirectGeneratorBase; setArgs + execute are shared.
        ((com.metaobjects.generator.direct.MultiFileDirectGeneratorBase<?>) generator).setArgs(args);
        ((com.metaobjects.generator.direct.MultiFileDirectGeneratorBase<?>) generator).execute(loader);
    }

    private static void compile(Path srcDir, Path classesDir) throws Exception {
        List<File> sources;
        try (Stream<Path> s = Files.walk(srcDir)) {
            sources = s.filter(p -> p.toString().endsWith(".java"))
                       .map(Path::toFile)
                       .collect(Collectors.toList());
        }
        if (sources.isEmpty()) {
            throw new IllegalStateException("no generated .java sources under " + srcDir);
        }

        JavaCompiler javac = ToolProvider.getSystemJavaCompiler();
        if (javac == null) {
            throw new IllegalStateException(
                "JDK (not JRE) required — ToolProvider.getSystemJavaCompiler() returned null");
        }
        String cp = System.getProperty("java.class.path");
        DiagnosticCollector<JavaFileObject> diags = new DiagnosticCollector<>();
        var fm = javac.getStandardFileManager(diags, null, StandardCharsets.UTF_8);
        // -parameters: Spring resolves @RequestParam/@PathVariable without an explicit
        // name= from the reflective parameter name. Spring Boot's build compiles with this
        // flag by default; the generated controller legitimately relies on it. This is a
        // host-compilation concern, not generated code — we host the controller as-is.
        List<String> opts = List.of("-classpath", cp, "-d", classesDir.toString(), "-parameters");

        boolean ok = javac.getTask(null, fm, diags, opts, null,
            fm.getJavaFileObjectsFromFiles(sources)).call();
        if (!ok) {
            StringBuilder sb = new StringBuilder("generated sources failed to compile:\n");
            for (var d : diags.getDiagnostics()) {
                sb.append("  ").append(d.getKind()).append(": ").append(d.getMessage(null)).append('\n');
                if (d.getSource() != null) {
                    sb.append("    at ").append(d.getSource().getName())
                      .append(':').append(d.getLineNumber()).append('\n');
                }
            }
            throw new IllegalStateException(sb.toString());
        }
    }

    /**
     * Build a generated {@code AuthorDto} from a seed row map. Issue #203 / ADR-0045: the two
     * {@code @autoSet} columns are read from the seed VERBATIM (the OLD sentinel) — this is a DIRECT
     * insert into the in-memory repo behind the controller's repository seam, NOT a stamping POST,
     * so a seeded row keeps its old autoCreatedAt/autoUpdatedAt. A later PATCH bumps autoUpdatedAt
     * (server-owned) while autoCreatedAt stays old → the fieldsNotEqual divergence is robust.
     */
    private Object dtoFromRow(Map<String, Object> row) throws Exception {
        Long id = row.get("id") == null ? null : ((Number) row.get("id")).longValue();
        String name = (String) row.get("name");
        String bio = (String) row.get("bio");
        Object createdRaw = row.get("createdAt");
        Instant createdAt = createdRaw == null ? null : parseInstant(String.valueOf(createdRaw));
        // FR-037 R1: the @mutability "writeOnce" column, seeded verbatim so a later
        // PATCH can be observed to leave it alone.
        String issuedCurrency = (String) row.get("issuedCurrency");
        Object autoCreatedRaw = row.get("autoCreatedAt");
        Instant autoCreatedAt = autoCreatedRaw == null ? null : parseInstant(String.valueOf(autoCreatedRaw));
        Object autoUpdatedRaw = row.get("autoUpdatedAt");
        Instant autoUpdatedAt = autoUpdatedRaw == null ? null : parseInstant(String.valueOf(autoUpdatedRaw));
        return dtoCtor.newInstance(id, name, bio, createdAt, issuedCurrency, autoCreatedAt, autoUpdatedAt);
    }

    /**
     * Parse a corpus createdAt string into an {@link Instant}. Corpus values are
     * offset-less wall-clock (yyyy-MM-ddTHH:mm:ss); per the instant wire contract an
     * offset-less value is interpreted as UTC, so we append {@code Z} when no zone is
     * present before {@code Instant.parse} (ISO-8601 with {@code Z}).
     */
    private static Instant parseInstant(String raw) {
        String s = (raw.endsWith(UTC_SUFFIX) || raw.contains("+")) ? raw : raw + UTC_SUFFIX;
        return Instant.parse(s);
    }
}

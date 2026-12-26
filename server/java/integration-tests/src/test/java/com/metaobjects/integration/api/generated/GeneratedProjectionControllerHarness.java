package com.metaobjects.integration.api.generated;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.metaobjects.integration.api.TomcatHost;
import com.metaobjects.generator.spring.SpringControllerGenerator;
import com.metaobjects.generator.spring.SpringDtoGenerator;
import com.metaobjects.generator.spring.SpringFilterAllowlistGenerator;
import com.metaobjects.generator.spring.SpringReportExportGenerator;
import com.metaobjects.generator.spring.SpringRepositoryGenerator;
import com.metaobjects.loader.LoaderOptions;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.loader.uri.URIHelper;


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
 * F22 — host the GENERATED Java Spring {@code @RestController} of every view-only
 * projection in the {@code projection/} corpus ({@code InvoiceSummary}, {@code InvoiceLedger},
 * {@code InvoiceRegister}, {@code InvoiceStub}) over real HTTP (one embedded Tomcat,
 * {@link TomcatHost}) and drive the api-contract scenarios against them. Sibling of {@link GeneratedJsonbControllerHarness}.
 *
 * <p>The artifacts under test are the GENERATED {@code <Projection>Controller}s — read
 * routes plus a 405 refusal on every write verb — together with the read-only
 * {@code <Projection>Repository} interfaces they delegate to. The only hand-written piece
 * is {@link InMemoryProjectionRepositorySource}, the consumer seam.</p>
 *
 * <p>The projections AND the writable {@code Invoice} entity are generated and compiled,
 * because the interesting failure is a gate that admits one shape and breaks the other.
 * Only the projections' controllers are MOUNTED — mounting Invoice's too would need a
 * second in-memory seam for a surface no scenario exercises.</p>
 */
public final class GeneratedProjectionControllerHarness implements AutoCloseable {

    private static final String ENTITY_PKG = "acme.sales";

    /**
     * One mounted projection: the columns its view returns (view column to {@code invoices}
     * column; the view derives from the seeded base table, so the harness models it by
     * selecting and renaming), the DTO component its {@code findById} matches, or
     * {@code null} for a projection that declares no primary identity, and that component's
     * Java type.
     */
    private record Spec(Map<String, String> columns, String keyComponent, String keyType) {}

    private static final Map<String, Spec> SPECS = new LinkedHashMap<>();
    static {
        SPECS.put("InvoiceSummary", new Spec(columns(
            "id", "id", "reference", "reference", "status", "status", "amountCents", "amountCents"),
            "id", "Long"));
        // Keyed on `number`; the view has NO `id` column.
        SPECS.put("InvoiceLedger", new Spec(columns(
            "number", "id", "reference", "reference", "discount", "discount", "weight", "weight"),
            "number", "Long"));
        // Keyed on `regNo`, the identity omitting `@fields` (derived); the view has NO `id` column.
        SPECS.put("InvoiceRegister", new Spec(columns(
            "regNo", "id", "reference", "reference"),
            "regNo", "Long"));
        // No declared identity; the view carries an `id` column all the same.
        SPECS.put("InvoiceStub", new Spec(columns("id", "id", "reference", "reference"), null, null));
    }

    private static Map<String, String> columns(String... pairs) {
        Map<String, String> out = new LinkedHashMap<>();
        for (int i = 0; i < pairs.length; i += 2) out.put(pairs[i], pairs[i + 1]);
        return out;
    }

    /** A mounted projection's generated row type and the constructors a scenario rebuilds it with. */
    private record Mount(Class<?> dtoClass, Constructor<?> repoCtor, Constructor<?> controllerCtor,
                         List<Map<String, Object>> viewRows) {}

    private final ObjectMapper mapper = new ObjectMapper();
    private final URLClassLoader classLoader;
    private final Map<String, Mount> mounts = new LinkedHashMap<>();

    private TomcatHost host;

    public GeneratedProjectionControllerHarness(Path corpusRoot, Path genDir,
                                                List<Map<String, Object>> seedRows) throws Exception {
        Path srcDir = genDir.resolve("src");
        Path classesDir = genDir.resolve("classes");
        Files.createDirectories(srcDir);
        Files.createDirectories(classesDir);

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

        SpringControllerGenerator controllerGen = new SpringControllerGenerator();
        SpringReportExportGenerator exportGen = new SpringReportExportGenerator();
        controllerGen.setRun(List.of(controllerGen, exportGen));
        runGenerator(controllerGen, loader, srcDir);
        exportGen.setArgs(Map.of("outputDir", srcDir.toAbsolutePath().toString(), "maxRows", "60"));
        exportGen.execute(loader);
        runGenerator(new SpringDtoGenerator(), loader, srcDir);
        runGenerator(new SpringRepositoryGenerator(), loader, srcDir);
        runGenerator(new SpringFilterAllowlistGenerator(), loader, srcDir);

        Path pkgDir = srcDir.resolve(ENTITY_PKG.replace('.', '/'));
        for (Map.Entry<String, Spec> e : SPECS.entrySet()) {
            String name = e.getKey();
            // Every projection's controller must have been emitted at all — a silently-skipped
            // generator would otherwise surface downstream as a ClassNotFoundException with no
            // hint that codegen, not the harness, was the cause.
            Path emittedController = pkgDir.resolve(name + "Controller.java");
            if (!Files.exists(emittedController)) {
                throw new IllegalStateException(
                    "no controller was generated for the " + name + " projection at "
                        + emittedController + " — the F22 emit gate did not admit it");
            }
            // The generated repository is the contract: a keyless projection must not have
            // grown a findById, and a keyed one must have kept it.
            boolean hasFindById = Files.readString(pkgDir.resolve(name + "Repository.java")).contains("findById(");
            if (hasFindById != (e.getValue().keyComponent() != null)) {
                throw new IllegalStateException(
                    name + "Repository " + (hasFindById ? "has" : "has no") + " findById, but the corpus "
                        + (e.getValue().keyComponent() != null ? "declares" : "declares no") + " identity");
            }
            Files.writeString(pkgDir.resolve(InMemoryProjectionRepositorySource.simpleName(name) + ".java"),
                InMemoryProjectionRepositorySource.source(
                    name, e.getValue().keyComponent(), e.getValue().keyType()));
        }

        compile(srcDir, classesDir);

        this.classLoader = new URLClassLoader(
            new URL[]{ classesDir.toUri().toURL() }, getClass().getClassLoader());
        for (Map.Entry<String, Spec> e : SPECS.entrySet()) {
            String name = e.getKey();
            Class<?> dtoClass = classLoader.loadClass(ENTITY_PKG + "." + name + "Dto");
            Class<?> repoInterface = classLoader.loadClass(ENTITY_PKG + "." + name + "Repository");
            // (<Projection>Repository) — no ObjectMapper, no Validator: nothing here binds a body.
            Constructor<?> controllerCtor = classLoader.loadClass(ENTITY_PKG + "." + name + "Controller")
                .getDeclaredConstructor(repoInterface);
            Constructor<?> repoCtor = classLoader.loadClass(InMemoryProjectionRepositorySource.fqcn(name))
                .getDeclaredConstructor(List.class);
            List<Map<String, Object>> viewRows = new ArrayList<>();
            for (Map<String, Object> row : seedRows) {
                Map<String, Object> view = new LinkedHashMap<>();
                e.getValue().columns().forEach((col, src) -> view.put(col, row.get(src)));
                viewRows.add(view);
            }
            mounts.put(name, new Mount(dtoClass, repoCtor, controllerCtor, viewRows));
        }
    }

    /** Re-seed for a scenario: fresh repositories and controllers, all on one Tomcat. */
    public void reset() throws Exception {
        List<Object> controllers = new ArrayList<>();
        for (Mount m : mounts.values()) {
            List<Object> dtos = new ArrayList<>();
            for (Map<String, Object> row : m.viewRows()) dtos.add(mapper.convertValue(row, m.dtoClass()));
            controllers.add(m.controllerCtor().newInstance(m.repoCtor().newInstance(dtos)));
        }
        if (host != null) host.close();
        this.host = TomcatHost.start(mapper, controllers.toArray());
    }

    public Response exchange(String method, String path, Object jsonBody) throws Exception {
        return exchange(method, path, jsonBody, Map.of());
    }

    public Response exchange(String method, String path, Object jsonBody, Map<String, String> headers) throws Exception {
        TomcatHost.Response res = host.exchange(method, path, jsonBody == null ? null : mapper.writeValueAsString(jsonBody), headers);
        return new Response(res.status(), res.body(), res.headers());
    }

    public Object parseBody(String body) {
        return TomcatHost.parseBody(mapper, body);
    }

    @Override
    public void close() throws Exception {
        if (host != null) host.close();
        classLoader.close();
    }

    public record Response(int status, String body, Map<String, String> headers) {
        public Response(int status, String body) { this(status, body, Map.of()); }
    }

    // -----------------------------------------------------------------------
    // setup helpers (mirror GeneratedJsonbControllerHarness)
    // -----------------------------------------------------------------------

    private static MetaDataLoader loadCorpus(Path metaJson) {
        URI uri = URIHelper.toURI(
            "model:file:" + metaJson.toAbsolutePath().toString().replace('\\', '/'));
        MetaDataLoader loader = new MetaDataLoader(
            LoaderOptions.create(false, false, true),
            MetaDataLoader.SUBTYPE_MANUAL,
            "api-contract-projection-generated");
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
}

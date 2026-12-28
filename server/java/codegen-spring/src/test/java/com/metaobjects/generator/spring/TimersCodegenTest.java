package com.metaobjects.generator.spring;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.metaobjects.config.TimersSettings;
import com.metaobjects.generator.spring.runtime.BodyContext;
import com.metaobjects.generator.spring.runtime.ListQuery;
import com.metaobjects.generator.spring.runtime.ServiceRefusal;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.registry.SharedRegistryTestBase;
import com.metaobjects.timers.CallTimers;
import com.metaobjects.timers.TimerRegistry;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Validation;
import jakarta.validation.Validator;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import org.springframework.http.ResponseEntity;
import org.springframework.mock.web.MockHttpServletRequest;

import javax.tools.Diagnostic;
import javax.tools.DiagnosticCollector;
import javax.tools.JavaCompiler;
import javax.tools.JavaFileObject;
import javax.tools.StandardJavaFileManager;
import javax.tools.StandardLocation;
import javax.tools.ToolProvider;
import java.io.File;
import java.lang.reflect.Constructor;
import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.lang.reflect.Proxy;
import java.net.URL;
import java.net.URLClassLoader;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.TreeMap;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.stream.Collectors;
import java.util.stream.Stream;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertSame;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

/**
 * Generated Java call timers ({@code "timers": { "generate": true }}):
 * <ul>
 *   <li>Byte-identical proof: absent and {@code generate: false} emit identical bytes with zero timer references.</li>
 *   <li>When {@code generate: true}: controllers and services emit {@link CallTimers#openLayer}, compile,
 *       time calls and failures, pass exceptions unchanged, and never double-time an inner DB layer.</li>
 * </ul>
 */
public class TimersCodegenTest extends SharedRegistryTestBase {

    @Rule
    public TemporaryFolder tempFolder = new TemporaryFolder();

    private static final String MODEL = """
        { "metadata.root": { "package": "acme::ship", "children": [
          { "object.entity": { "name": "Shipment", "children": [
            { "source.rdb": { "@table": "shipments" } },
            { "field.long": { "name": "id" } },
            { "field.string": { "name": "code", "@required": true } },
            { "identity.primary": { "name": "pk", "@fields": "id" } }
          ]}},
          { "object.projection": { "name": "ShipmentView", "children": [
            { "source.rdb": { "@kind": "view", "@view": "shipment_view" } },
            { "field.long": { "name": "id", "extends": "Shipment.id" } },
            { "identity.primary": { "name": "pk", "extends": "Shipment.pk" } },
            { "field.string": { "name": "code", "children": [
              { "origin.passthrough": { "@from": "Shipment.code" } }
            ]}}
          ]}},
          { "object.value": { "name": "Quote", "children": [
            { "field.double": { "name": "amount" } }
          ]}},
          { "api.operational": { "name": "Rates", "children": [
            { "operation.query": { "name": "rateLookup", "@outputRef": "Quote", "@public": true } }
          ]}}
        ]}}
        """;

    private Map<String, String> emitAll(MetaDataLoader loader, Path outDir) throws Exception {
        Map<String, String> args = Map.of("outputDir", outDir.toString());
        new SpringValueObjectGenerator().setArgs(args).execute(loader);
        new SpringDtoGenerator().setArgs(args).execute(loader);
        new SpringRepositoryGenerator().setArgs(args).execute(loader);
        new SpringFilterAllowlistGenerator().setArgs(args).execute(loader);
        new SpringControllerGenerator().setArgs(args).execute(loader);
        new SpringServiceGenerator().setArgs(args).execute(loader);
        new SpringServiceRoutesGenerator().setArgs(args).execute(loader);
        Map<String, String> out = new TreeMap<>();
        try (Stream<Path> s = Files.walk(outDir)) {
            for (Path p : s.filter(Files::isRegularFile).collect(Collectors.toList())) {
                out.put(outDir.relativize(p).toString().replace('\\', '/'), Files.readString(p, StandardCharsets.UTF_8));
            }
        }
        return out;
    }

    private MetaDataLoader loadWithTimers(String json, String name, TimersSettings setting) throws Exception {
        MetaDataLoader loader = SpringTestFixtures.loadFixture(tempFolder.newFolder().toPath(), name, json);
        if (setting != null) loader.getRoot().setTimersSettings(setting);
        return loader;
    }

    private static TimerRegistry.SnapshotRow findRow(String name, String kind) {
        for (TimerRegistry.SnapshotRow r : CallTimers.snapshot()) {
            if (name.equals(r.name()) && kind.equals(r.kind())) return r;
        }
        return null;
    }

    private static Path compile(Path srcDir, Path classesDir) throws Exception {
        List<File> files;
        try (Stream<Path> s = Files.walk(srcDir)) {
            files = s.filter(p -> p.toString().endsWith(".java")).map(Path::toFile).collect(Collectors.toList());
        }
        JavaCompiler javac = ToolProvider.getSystemJavaCompiler();
        DiagnosticCollector<JavaFileObject> diag = new DiagnosticCollector<>();
        try (StandardJavaFileManager fm = javac.getStandardFileManager(diag, null, StandardCharsets.UTF_8)) {
            fm.setLocation(StandardLocation.CLASS_OUTPUT, List.of(classesDir.toFile()));
            boolean ok = javac.getTask(null, fm, diag, List.of("-classpath", System.getProperty("java.class.path")),
                null, fm.getJavaFileObjectsFromFiles(files)).call();
            StringBuilder errs = new StringBuilder();
            for (Diagnostic<? extends JavaFileObject> d : diag.getDiagnostics()) {
                if (d.getKind() == Diagnostic.Kind.ERROR) errs.append(d).append('\n');
            }
            assertTrue("generated timed code failed to compile:\n" + errs, ok && errs.length() == 0);
        }
        return classesDir;
    }

    @Test
    public void absentAndFalseEmitByteIdenticalCodeWithNoTimerReferences() throws Exception {
        Path fitnessJson = SpringTestFixtures.findCorpusRoot().resolve("canonical/meta.fitness.json");
        Path opsJson = SpringTestFixtures.findCorpusRoot().getParent().resolve("api-contract-conformance/operations/meta.json");
        for (String[] pair : new String[][]{
            { "model", MODEL },
            { "fitness", Files.readString(fitnessJson, StandardCharsets.UTF_8) },
            { "operations", Files.readString(opsJson, StandardCharsets.UTF_8) },
        }) {
            Map<String, String> absent = emitAll(loadWithTimers(pair[1], pair[0] + "-absent", null), tempFolder.newFolder().toPath());
            Map<String, String> explicitOff = emitAll(loadWithTimers(pair[1], pair[0] + "-off", new TimersSettings(false)), tempFolder.newFolder().toPath());
            assertEquals(pair[0] + ": same file set", absent.keySet(), explicitOff.keySet());
            for (Map.Entry<String, String> e : absent.entrySet()) {
                assertEquals(pair[0] + ":" + e.getKey(), e.getValue(), explicitOff.get(e.getKey()));
                assertFalse(e.getKey() + " must not mention CallTimers", e.getValue().contains("CallTimers"));
                assertFalse(e.getKey() + " must not mention openLayer", e.getValue().contains("openLayer"));
            }
        }
    }

    @Test
    public void generateTrueWiresCompilesAndTimesOnceAcrossLayers() throws Exception {
        String pkgSuffix = "t" + Math.abs(System.nanoTime() % 1_000_000L);
        String uniqueModel = MODEL.replace("acme::ship", "acme::" + pkgSuffix);
        String shipFqn = "acme::" + pkgSuffix + "::Shipment";
        String viewFqn = "acme::" + pkgSuffix + "::ShipmentView";
        String ratesFqn = "acme::" + pkgSuffix + "::Rates";

        Path out = tempFolder.newFolder("timed-gen").toPath();
        Map<String, String> files = emitAll(loadWithTimers(uniqueModel, "timed-on", new TimersSettings(true)), out);

        String ctrlSrc = files.get("acme/" + pkgSuffix + "/ShipmentController.java");
        assertTrue(ctrlSrc, ctrlSrc.contains("CallTimers.openLayer(\"" + shipFqn + "\", \"list\")"));
        assertTrue(ctrlSrc, ctrlSrc.contains("CallTimers.openLayer(\"" + shipFqn + "\", \"get\")"));
        assertTrue(ctrlSrc, ctrlSrc.contains("CallTimers.openLayer(\"" + shipFqn + "\", \"create\")"));
        assertTrue(ctrlSrc, ctrlSrc.contains("CallTimers.openLayer(\"" + shipFqn + "\", \"update\")"));
        assertTrue(ctrlSrc, ctrlSrc.contains("CallTimers.openLayer(\"" + shipFqn + "\", \"delete\")"));

        String viewSrc = files.get("acme/" + pkgSuffix + "/ShipmentViewController.java");
        assertTrue(viewSrc, viewSrc.contains("CallTimers.openLayer(\"" + viewFqn + "\", \"list\")"));
        assertTrue(viewSrc, viewSrc.contains("CallTimers.openLayer(\"" + viewFqn + "\", \"get\")"));

        String svcSrc = files.get("acme/" + pkgSuffix + "/" + Character.toUpperCase(pkgSuffix.charAt(0)) + pkgSuffix.substring(1) + "Service.java");
        assertTrue(svcSrc, svcSrc.contains("CallTimers.openLayer(\"" + ratesFqn + "\", \"rateLookup\")"));

        Path classes = compile(out, tempFolder.newFolder("timed-classes").toPath());

        // Also prove the full fitness corpus (TPH, M2M, projections, reports, @autoSet, @formExclude)
        // compiles cleanly with timers.generate: true.
        Path fitnessJson = SpringTestFixtures.findCorpusRoot().resolve("canonical/meta.fitness.json");
        Path fitnessOut = tempFolder.newFolder("fitness-timed-gen").toPath();
        Map<String, String> fitnessFiles = emitAll(
            loadWithTimers(Files.readString(fitnessJson, StandardCharsets.UTF_8), "fitness-timed", new TimersSettings(true)),
            fitnessOut);
        assertTrue(fitnessFiles.values().stream().anyMatch(s -> s.contains("CallTimers.openLayer(")));
        compile(fitnessOut, tempFolder.newFolder("fitness-timed-classes").toPath());
        String javaPkg = "acme." + pkgSuffix;
        String innerDbTag = "acme::" + pkgSuffix + "::InnerDb";
        try (URLClassLoader cl = new URLClassLoader(new URL[]{ classes.toUri().toURL() }, getClass().getClassLoader())) {
            Class<?> repoIface = cl.loadClass(javaPkg + ".ShipmentRepository");
            Class<?> ctrlClass = cl.loadClass(javaPkg + ".ShipmentController");
            RuntimeException dbBoom = new RuntimeException("db down");
            AtomicBoolean unsupportedList = new AtomicBoolean();
            Object repo = Proxy.newProxyInstance(cl, new Class<?>[]{ repoIface }, (proxy, method, args) -> {
                if ("list".equals(method.getName())) {
                    if (unsupportedList.get()) {
                        new ListQuery(null, new ListQuery.Search("x", List.of("code")), List.of(),
                            null, null, false, false, null, null, null).predicates();
                    }
                    // Simulate an inner OMDB call: must NOT record a second timer row!
                    return CallTimers.timedLayer(innerDbTag, "list", List::of);
                }
                if ("findById".equals(method.getName())) {
                    if (Long.valueOf(99L).equals(args[0])) throw dbBoom;
                    return Optional.empty();
                }
                return null;
            });

            Validator validator = Validation.buildDefaultValidatorFactory().getValidator();
            Constructor<?> ctor = ctrlClass.getConstructor(repoIface, ObjectMapper.class, Validator.class);
            Object ctrl = ctor.newInstance(repo, new ObjectMapper(), validator);

            Method listMethod = ctrlClass.getMethod("list", Integer.class, HttpServletRequest.class);
            ResponseEntity<?> listRes = (ResponseEntity<?>) listMethod.invoke(ctrl, null, new MockHttpServletRequest());
            assertEquals(200, listRes.getStatusCode().value());

            // Controller timed once; inner OMDB layer NOT double-timed
            assertEquals(1L, findRow(shipFqn, "list").calls());
            assertNull(findRow(innerDbTag, "list"));

            // A list request the repository cannot serve is a 400, not a failure
            unsupportedList.set(true);
            try {
                listMethod.invoke(ctrl, null, new MockHttpServletRequest());
                fail("expected InvocationTargetException");
            } catch (InvocationTargetException ite) {
                assertTrue(ite.getCause() instanceof ListQuery.Unsupported);
            }
            assertEquals(2L, findRow(shipFqn, "list").calls());
            assertEquals(0L, findRow(shipFqn, "list").failed());

            // Throwing repository call counts failure and propagates exact exception
            Method getMethod = ctrlClass.getMethod("get", Long.class);
            getMethod.invoke(ctrl, 1L); // 404 -> not a failure
            try {
                getMethod.invoke(ctrl, 99L);
                fail("expected InvocationTargetException");
            } catch (InvocationTargetException ite) {
                assertSame(dbBoom, ite.getCause());
            }
            TimerRegistry.SnapshotRow getRow = findRow(shipFqn, "get");
            assertNotNull(getRow);
            assertEquals(2L, getRow.calls());
            assertEquals(1L, getRow.failed());

            // Generated Service: normal call, 409 ServiceRefusal (not failed), unexpected throw (failed)
            String stem = Character.toUpperCase(pkgSuffix.charAt(0)) + pkgSuffix.substring(1);
            Class<?> bodiesIface = cl.loadClass(javaPkg + "." + stem + "Bodies");
            Class<?> svcClass = cl.loadClass(javaPkg + "." + stem + "Service");
            Class<?> quoteClass = cl.loadClass(javaPkg + ".Quote");
            Object quote = quoteClass.getConstructor(Double.class).newInstance(12.5);
            RuntimeException svcBoom = new RuntimeException("upstream failed");
            Object bodies = Proxy.newProxyInstance(cl, new Class<?>[]{ bodiesIface }, (proxy, method, args) -> {
                BodyContext<?> ctx = (BodyContext<?>) args[0];
                if ("refuse".equals(ctx.actor())) throw ServiceRefusal.notFound();
                if ("boom".equals(ctx.actor())) throw svcBoom;
                return quote;
            });
            Object svc = svcClass.getConstructor(bodiesIface).newInstance(bodies);
            Method rateLookup = svcClass.getMethod("rateLookup", Object.class);
            assertEquals(quote, rateLookup.invoke(svc, "ok"));
            try { rateLookup.invoke(svc, "refuse"); fail("expected refusal"); }
            catch (InvocationTargetException ite) { assertTrue(ite.getCause() instanceof ServiceRefusal); }
            try { rateLookup.invoke(svc, "boom"); fail("expected boom"); }
            catch (InvocationTargetException ite) { assertSame(svcBoom, ite.getCause()); }

            TimerRegistry.SnapshotRow rateRow = findRow(ratesFqn, "rateLookup");
            assertNotNull(rateRow);
            assertEquals(3L, rateRow.calls());
            assertEquals(1L, rateRow.failed());
        }
    }
}

package com.metaobjects.render;

import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.BeforeClass;
import org.junit.Test;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.function.Function;
import java.util.stream.Stream;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;

/**
 * A template given by ref shares one engine with every other render of its format. These tests hold
 * that sharing to the output of an engine used once, which is what an inline template still gets.
 */
public class RendererReuseTest {

    private static final ObjectMapper JSON = new ObjectMapper();
    private static final Provider NO_PARTIALS = new InMemoryProvider(Map.of());

    private record Job(String name, String template, Object payload, Provider partials, String format) {
        /** The text, or the failure's message: a render that raises must go on raising the same way. */
        String fresh() {
            return outcome(new RenderRequest(template, null, payload, partials, format, null, null));
        }

        String shared() {
            Provider provider = ref -> ref.equals(name) ? template : partials.resolve(ref);
            return outcome(new RenderRequest(null, name, payload, provider, format, null, null));
        }
    }

    private static final List<Job> JOBS = new ArrayList<>();

    private static String outcome(RenderRequest request) {
        try {
            return "ok: " + new Renderer().render(request);
        } catch (RenderException e) {
            return "raised: " + e.getMessage();
        }
    }

    @BeforeClass
    public static void loadSharedFixtures() throws IOException {
        JOBS.clear();
        Path root = Path.of("").toAbsolutePath();
        while (root != null && !Files.exists(root.resolve("fixtures/render-conformance"))) root = root.getParent();
        assertNotNull("fixtures/render-conformance not found", root);
        List<Path> dirs;
        try (Stream<Path> s = Files.list(root.resolve("fixtures/render-conformance"))) {
            dirs = s.filter(d -> Files.exists(d.resolve("template.mustache"))).sorted().toList();
        }
        for (Path dir : dirs) {
            Path meta = dir.resolve("meta.json");
            Object format = Files.exists(meta) ? JSON.readValue(meta.toFile(), Map.class).get("format") : null;
            JOBS.add(new Job(dir.getFileName().toString(),
                Files.readString(dir.resolve("template.mustache")),
                JSON.readValue(dir.resolve("payload.json").toFile(), Object.class),
                Files.isDirectory(dir.resolve("partials")) ? new FilesystemProvider(dir) : NO_PARTIALS,
                format == null ? "text" : (String) format));
        }
        // One template, payloads of different shapes: the lookups one leaves behind must not answer another.
        String section = "{{#on}}{{name}}|{{a.b}};{{/on}}{{^on}}off{{/on}}";
        Map<String, Object> outer = Map.of("name", "outer", "a", Map.of("b", 1));
        for (Object on : new Object[] {true, false, "text", 7, 0, List.of(), List.of("x", 2, true),
                Map.of("name", "inner"), Map.of("a", Map.of("b", "inner")), List.of(Map.of("name", "n"), "s")}) {
            Map<String, Object> payload = new java.util.HashMap<>(outer);
            payload.put("on", on);
            JOBS.add(new Job("shapes", section, payload, NO_PARTIALS, "text"));
            JOBS.add(new Job("shapes", section, Map.of("on", on), NO_PARTIALS, "text"));
        }
        JOBS.add(new Job("optional", "{{name}}", Optional.of("text"), NO_PARTIALS, "text"));
        JOBS.add(new Job("optional", "{{name}}", Optional.of(Map.of("name", "n")), NO_PARTIALS, "text"));
        JOBS.add(new Job("dynamic", "{{*name}}", Map.of("name", "n", "n", "v"), NO_PARTIALS, "text"));
        JOBS.add(new Job("dynamic", "{{*name}}", Map.of("*name", 1, "name", "n", "n", "v"), NO_PARTIALS, "text"));
        JOBS.add(new Job("broken", "{{#open}}", Map.of("open", true), NO_PARTIALS, "text"));
        JOBS.add(new Job("absent-parent", "{{<nowhere}}{{/nowhere}}", Map.of("nowhere", 1), NO_PARTIALS, "text"));
    }

    @Test
    public void aReusedEngineRendersWhatAFreshOneDoes() {
        assertTrue(JOBS.stream().anyMatch(j -> j.fresh().contains(Verify.ERR_VAR_NOT_ON_PAYLOAD)));
        List<Job> backwards = new ArrayList<>(JOBS);
        Collections.reverse(backwards);
        for (List<Job> order : List.of(JOBS, backwards, JOBS)) {
            for (Job job : order) assertEquals(job.name(), job.fresh(), job.shared());
        }
    }

    @Test
    public void aMissingVariableRaisesOnEveryRenderAndLeavesTheNextPayloadAlone() {
        for (String tag : List.of("name", "a.b")) {
            Object whole = tag.equals("name") ? Map.of("name", "v") : Map.of("a", Map.of("b", "v"));
            Job good = new Job("missing", "{{" + tag + "}}", whole, NO_PARTIALS, "text");
            Job bad = new Job("missing", "{{" + tag + "}}", Map.of("other", 1), NO_PARTIALS, "text");
            for (int round = 0; round < 3; round++) {
                assertEquals("raised: render verify failed: ERR_VAR_NOT_ON_PAYLOAD (" + tag + ")", bad.shared());
                assertEquals("ok: v", good.shared());
            }
        }
    }

    @Test
    public void rendersFromSeveralThreadsMatchOneThread() throws Exception {
        List<String> expected = JOBS.stream().map(Job::fresh).toList();
        int threads = 8;
        ExecutorService pool = Executors.newFixedThreadPool(threads);
        try {
            for (int round = 0; round < 10; round++) {
                // New text each round, so the threads also race to compile and to make the first lookups.
                String suffix = "<" + round + ">";
                CountDownLatch start = new CountDownLatch(1);
                List<Future<?>> running = new ArrayList<>();
                for (int t = 0; t < threads; t++) {
                    int offset = t;
                    running.add(pool.submit(() -> {
                        start.await();
                        for (int i = 0; i < JOBS.size() * 3; i++) {
                            int at = (i + offset) % JOBS.size();
                            Job job = JOBS.get(at);
                            String want = expected.get(at);
                            assertEquals(job.name(), want.startsWith("ok: ") ? want + suffix : want,
                                new Job(job.name(), job.template() + suffix, job.payload(), job.partials(),
                                    job.format()).shared());
                        }
                        return null;
                    }));
                }
                start.countDown();
                for (Future<?> f : running) f.get();
            }
        } finally {
            pool.shutdownNow();
        }
    }

    @Test
    public void theEngineHoldsABoundedNumberOfTemplates() {
        Job stored = new Job("stored", "{{a}}", Map.of("a", "v"), NO_PARTIALS, "xml");
        for (int i = 0; i < Renderer.MAX_COMPILED_TEMPLATES * 3; i++) {
            String text = "v" + i;
            // New text from the provider, and new template text returned by a payload function.
            assertEquals("ok: v" + text, new Job("varies", "{{a}}" + text, Map.of("a", "v"), NO_PARTIALS, "xml").shared());
            Function<Object, Object> lambda = ignored -> text;
            assertEquals("ok: " + text, new Job("lambda", "{{f}}", Map.of("f", lambda), NO_PARTIALS, "xml").shared());
            assertEquals("ok: v", stored.shared());
            assertTrue(Renderer.compiledTemplates("xml") <= Renderer.MAX_COMPILED_TEMPLATES);
        }
    }

    @Test
    public void anInlineTemplateIsNotKept() {
        int before = Renderer.compiledTemplates("csv");
        assertEquals("ok: v", new Job("inline", "{{a}}", Map.of("a", "v"), NO_PARTIALS, "csv").fresh());
        assertEquals(before, Renderer.compiledTemplates("csv"));
    }
}

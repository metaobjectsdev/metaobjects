package com.metaobjects.generator.util;

import com.metaobjects.generator.GeneratorException;
import org.junit.Test;

import javax.tools.JavaCompiler;
import javax.tools.StandardJavaFileManager;
import javax.tools.StandardLocation;
import javax.tools.ToolProvider;
import java.lang.reflect.Proxy;
import java.util.ArrayList;
import java.util.Collections;
import java.util.IdentityHashMap;
import java.util.List;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

public class JavaSyntaxCheckTest {

    @Test
    public void withNoJdkCompilerValidJavaIsRefusedNotPassedUnchecked() {
        JavaSyntaxCheck onAJre = new JavaSyntaxCheck(() -> null);
        try {
            onAJre.firstError("Ok.java", "// GENERATED\nrecord Ok(int a) {}\n");
            fail("expected ERR_GEN_SYNTAX: a bare JRE cannot parse generated Java");
        } catch (GeneratorException e) {
            String m = e.getMessage();
            assertTrue(m, m.contains("ERR_GEN_SYNTAX") && m.contains("Ok.java") && m.contains("JDK"));
        }
    }

    @Test
    public void withTheSystemCompilerValidJavaParses() {
        assertTrue(new JavaSyntaxCheck().firstError("Ok.java", "// GENERATED\nrecord Ok(int a) {}\n").isEmpty());
    }

    /** Sources that parse and sources that do not, in the order a run could meet them. */
    private static final List<String> SOURCES = List.of(
        "record Ok(int a) {}\n",
        "class Broken {\n  int a = ;\n}\n",
        "class Ok { void m() { Unknown.call(new Missing()); } }\n",
        "class Broken { void m() { \n",
        "import no.such.Package;\n@Missing class Ok extends Nowhere {}\n",
        "class Broken { String s = \"open; }\n",
        "sealed interface Ok permits A {}\nrecord A(String... s) implements Ok {}\n",
        "");

    @Test
    public void aReusedCheckAnswersAsAFreshOneDoes() {
        JavaSyntaxCheck shared = new JavaSyntaxCheck();
        for (int round = 0; round < 3; round++) {
            for (String source : SOURCES) {
                var answer = shared.firstError("a/F.java", source);
                assertEquals(source, new JavaSyntaxCheck().firstError("a/F.java", source), answer);
                assertEquals(source, source.contains("Broken"), answer.isPresent());
            }
        }
        assertEquals(2, shared.firstError("a/F.java", SOURCES.get(1)).orElseThrow().line());
    }

    /** Searching the classpath for compiler plugins costs far more than the parse, so no file may do it. */
    @Test
    public void everyFileIsParsedWithOneFileManagerThatHasNoPluginPath() {
        JavaCompiler jdk = ToolProvider.getSystemJavaCompiler();
        Set<Object> managers = Collections.newSetFromMap(new IdentityHashMap<>());
        JavaCompiler watched = (JavaCompiler) Proxy.newProxyInstance(getClass().getClassLoader(),
            new Class<?>[] {JavaCompiler.class}, (proxy, method, args) -> {
                if (method.getName().equals("getTask")) {
                    StandardJavaFileManager files = (StandardJavaFileManager) args[1];
                    assertTrue(files.hasLocation(StandardLocation.ANNOTATION_PROCESSOR_PATH));
                    assertFalse(files.getLocation(StandardLocation.ANNOTATION_PROCESSOR_PATH).iterator().hasNext());
                    managers.add(files);
                }
                return method.invoke(jdk, args);
            });
        JavaSyntaxCheck check = new JavaSyntaxCheck(() -> watched);
        for (String source : SOURCES) check.firstError("F.java", source);
        assertEquals(1, managers.size());
    }

    @Test
    public void filesCheckedFromSeveralThreadsAnswerAsOneThreadDoes() throws Exception {
        JavaSyntaxCheck shared = new JavaSyntaxCheck();
        var expected = SOURCES.stream().map(s -> new JavaSyntaxCheck().firstError("F.java", s)).toList();
        ExecutorService pool = Executors.newFixedThreadPool(8);
        try {
            List<Future<?>> running = new ArrayList<>();
            for (int t = 0; t < 8; t++) {
                int offset = t;
                running.add(pool.submit(() -> {
                    for (int i = 0; i < SOURCES.size() * 10; i++) {
                        int at = (i + offset) % SOURCES.size();
                        assertEquals(expected.get(at), shared.firstError("F.java", SOURCES.get(at)));
                    }
                }));
            }
            for (Future<?> f : running) f.get();
        } finally {
            pool.shutdownNow();
        }
    }
}

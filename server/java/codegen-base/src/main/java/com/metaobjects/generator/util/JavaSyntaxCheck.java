package com.metaobjects.generator.util;

import java.net.URI;
import java.util.List;
import java.util.Optional;
import java.util.concurrent.atomic.AtomicBoolean;

import javax.tools.Diagnostic;
import javax.tools.DiagnosticCollector;
import javax.tools.JavaCompiler;
import javax.tools.JavaFileObject;
import javax.tools.SimpleJavaFileObject;
import javax.tools.ToolProvider;

import com.sun.source.util.JavacTask;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * Parses generated {@code .java} with the JDK's own parser ({@code JavacTask.parse()}, never
 * {@code analyze()}): a syntax error is found with no classpath and no symbol resolution.
 *
 * <p>When the running JVM is a bare JRE ({@code getSystemJavaCompiler()} is null) the check is
 * skipped with one WARN rather than failing the build: Maven normally runs on a JDK, and refusing
 * to generate on a JRE would punish the build for a tool it lacks, not for broken output.
 */
final class JavaSyntaxCheck implements GeneratedSyntaxCheck {
    private static final Logger LOG = LoggerFactory.getLogger(JavaSyntaxCheck.class);
    private static final AtomicBoolean WARNED = new AtomicBoolean();

    @Override
    public boolean handles(String fileName) {
        return fileName.endsWith(".java");
    }

    @Override
    public Optional<Error> firstError(String fileName, String content) {
        JavaCompiler compiler = ToolProvider.getSystemJavaCompiler();
        if (compiler == null) {
            if (WARNED.compareAndSet(false, true)) {
                LOG.warn("No JDK compiler is available (running on a JRE): generated .java files are not syntax-checked.");
            }
            return Optional.empty();
        }
        JavaFileObject source = new SimpleJavaFileObject(URI.create("string:///" + fileName.replace('\\', '/')),
                JavaFileObject.Kind.SOURCE) {
            @Override
            public CharSequence getCharContent(boolean ignoreEncodingErrors) {
                return content;
            }
        };
        DiagnosticCollector<JavaFileObject> diagnostics = new DiagnosticCollector<>();
        try {
            JavacTask task = (JavacTask) compiler.getTask(null, null, diagnostics, List.of("-proc:none"), null,
                    List.of(source));
            task.parse();
        } catch (java.io.IOException e) {
            throw new IllegalStateException("javac parse failed for " + fileName, e);
        }
        for (Diagnostic<? extends JavaFileObject> d : diagnostics.getDiagnostics()) {
            if (d.getKind() == Diagnostic.Kind.ERROR) {
                return Optional.of(new Error((int) Math.max(1, d.getLineNumber()),
                        (int) Math.max(1, d.getColumnNumber()), d.getMessage(null)));
            }
        }
        return Optional.empty();
    }
}

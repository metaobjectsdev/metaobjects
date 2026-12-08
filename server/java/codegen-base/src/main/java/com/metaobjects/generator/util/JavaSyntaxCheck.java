package com.metaobjects.generator.util;

import java.net.URI;
import java.util.List;
import java.util.Optional;
import java.util.function.Supplier;

import javax.tools.Diagnostic;
import javax.tools.DiagnosticCollector;
import javax.tools.JavaCompiler;
import javax.tools.JavaFileObject;
import javax.tools.SimpleJavaFileObject;
import javax.tools.ToolProvider;

import com.metaobjects.generator.GeneratorException;
import com.sun.source.util.JavacTask;

/**
 * Parses generated {@code .java} with the JDK's own parser ({@code JavacTask.parse()}, never
 * {@code analyze()}): a syntax error is found with no classpath and no symbol resolution.
 *
 * <p>When the running JVM is a bare JRE ({@code getSystemJavaCompiler()} is null) the check fails
 * closed with {@code ERR_GEN_SYNTAX}: output that cannot be parsed is never reported as generated.
 */
final class JavaSyntaxCheck implements GeneratedSyntaxCheck {
    private final Supplier<JavaCompiler> compilers;

    JavaSyntaxCheck() {
        this(ToolProvider::getSystemJavaCompiler);
    }

    JavaSyntaxCheck(Supplier<JavaCompiler> compilers) {
        this.compilers = compilers;
    }

    @Override
    public boolean handles(String fileName) {
        return fileName.endsWith(".java");
    }

    @Override
    public Optional<Error> firstError(String fileName, String content) {
        JavaCompiler compiler = compilers.get();
        if (compiler == null) {
            throw new GeneratorException("ERR_GEN_SYNTAX: no JDK compiler is available (this JVM is a bare JRE), so "
                + fileName + " cannot be parsed. Generation needs a JDK to parse generated Java: run the build "
                + "on a JDK (set JAVA_HOME to one).");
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

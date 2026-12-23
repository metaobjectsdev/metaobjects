package com.metaobjects.generator.util;

import java.nio.file.Path;
import java.util.List;
import java.util.Optional;

/**
 * A parse-only check of one kind of generated source file (no symbol resolution, no compilation).
 * {@link GeneratedFileWriter} asks every registered check, by file extension, before a file is
 * written or compared. The Java check is built in; the Kotlin check lives in codegen-kotlin (so a
 * Java-only project never loads the Kotlin compiler) and is found through
 * {@link java.util.ServiceLoader}. A check whose parser is too large to ship with the build tool
 * asks the tool for it through {@link ParserLibraries}, the first time it has a file to parse.
 */
public interface GeneratedSyntaxCheck {

    /** The first syntax error: 1-based line and column, and the parser's message. */
    record Error(int line, int column, String message) {}

    /** How the running build tool fetches a parser that is not on its own classpath. */
    @FunctionalInterface
    interface ParserLibraries {
        /**
         * The jars of {@code coordinates} ({@code groupId:artifactId:version}) and everything they
         * need. Fails with a message naming the artifact when they cannot be fetched.
         */
        List<Path> resolve(String coordinates);
    }

    /** True when this check parses files named {@code fileName}. */
    boolean handles(String fileName);

    /** The first syntax error in {@code content}, or empty when it parses. */
    Optional<Error> firstError(String fileName, String content);

    /** {@link #firstError(String, String)} for a check that may have to fetch its parser first. */
    default Optional<Error> firstError(String fileName, String content, ParserLibraries libraries) {
        return firstError(fileName, content);
    }
}

package com.metaobjects.generator.util;

import java.util.Optional;

/**
 * A parse-only check of one kind of generated source file (no symbol resolution, no compilation).
 * {@link GeneratedFileWriter} asks every registered check, by file extension, before a file is
 * written or compared. The Java check is built in; the Kotlin check lives in codegen-kotlin (so a
 * Java-only project never loads the Kotlin compiler) and is found through
 * {@link java.util.ServiceLoader}.
 */
public interface GeneratedSyntaxCheck {

    /** The first syntax error: 1-based line and column, and the parser's message. */
    record Error(int line, int column, String message) {}

    /** True when this check parses files named {@code fileName}. */
    boolean handles(String fileName);

    /** The first syntax error in {@code content}, or empty when it parses. */
    Optional<Error> firstError(String fileName, String content);
}

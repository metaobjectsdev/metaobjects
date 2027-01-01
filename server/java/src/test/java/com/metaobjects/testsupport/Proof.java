package com.metaobjects.testsupport;

import java.io.File;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * The proof line a shared test case leaves when it passed (ADR-0078). scripts/port-answers.mjs
 * reads the lines: a language's answer for a feature comes from its own test run, never from a
 * person. Call this AFTER the case's last assertion, and never for a case that was skipped or is
 * on a list of known failures.
 *
 * <p>One source file for every module under {@code server/java}, added as a test source by the
 * parent pom. The module says which language it is, through the {@code mo.proof.language}
 * system property the pom hands to surefire.</p>
 */
public final class Proof {

    /** The folder the lines go to. Unset, as in a hand-run test, nothing is written. */
    public static final String PROOF_DIR_VARIABLE = "MO_CI_PROOF_DIR";

    private static final String LANGUAGE_PROPERTY = "mo.proof.language";
    private static final String FIXTURES = "/fixtures/";

    private Proof() {
    }

    /** @param sharedCase its path under {@code fixtures/} without the extension */
    public static void proveCase(String sharedCase) {
        write(System.getenv(PROOF_DIR_VARIABLE), System.getProperty(LANGUAGE_PROPERTY), sharedCase);
    }

    /** For a test of the Maven plugin, which serves Java and Kotlin: the test names the language. */
    public static void proveCase(String language, String sharedCase) {
        write(System.getenv(PROOF_DIR_VARIABLE), language, sharedCase);
    }

    /** The same for a case known by its file or folder on disk, such as a loaded scenario. */
    public static void proveFile(Path file) {
        proveCase(caseOf(file.toAbsolutePath().normalize().toString()));
    }

    /** @see #proveFile(Path) */
    public static void proveFile(File file) {
        proveFile(file.toPath());
    }

    /**
     * For one case that several tests assert together: each runs the returned hook last, and the
     * line is written once all of them have. Keep the hook in a static field.
     */
    public static Runnable proveTogether(String sharedCase, int tests) {
        AtomicInteger passed = new AtomicInteger();
        return () -> {
            if (passed.incrementAndGet() == tests) {
                proveCase(sharedCase);
            }
        };
    }

    static String caseOf(String file) {
        String path = file.replace('\\', '/');
        return path.substring(path.lastIndexOf(FIXTURES) + FIXTURES.length())
                .replaceFirst("\\.(json|ya?ml)$", "");
    }

    static void write(String dir, String language, String sharedCase) {
        if (dir == null || dir.isEmpty() || language == null) {
            return;
        }
        try {
            Path folder = Files.createDirectories(Path.of(dir));
            // One small append per line, so test processes running side by side do not mix lines.
            Files.write(folder.resolve(language + ".tsv"),
                    (language + "\t" + sharedCase + "\n").getBytes(StandardCharsets.UTF_8),
                    StandardOpenOption.CREATE, StandardOpenOption.APPEND);
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }
}

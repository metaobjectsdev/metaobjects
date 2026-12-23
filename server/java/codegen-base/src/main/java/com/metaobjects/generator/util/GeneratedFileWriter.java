package com.metaobjects.generator.util;

import com.metaobjects.MetaData;
import com.metaobjects.attr.MetaAttribute;
import com.metaobjects.generator.GeneratorException;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.ServiceLoader;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * The write guard every Java and Kotlin generator goes through.
 *
 * <p><b>Why this exists.</b> {@code docs/features/codegen-concepts.md} §7 states a
 * product-wide safety backstop — <i>"the generator will not silently eat your work"</i> —
 * and every generator on these two ports was calling {@link Files#writeString} directly,
 * so the backstop was not implemented here at all. A file at a generated output path was
 * overwritten unconditionally, whatever it contained and whoever wrote it.
 *
 * <p><b>What it does.</b> The write decision comes from a committed HASH MANIFEST of what
 * {@code mvn metaobjects:generate} previously wrote — the same rule the TypeScript, Python
 * and C# ports already share — not from the {@code GENERATED} marker alone. The marker
 * rule it replaced was wrong in both directions: a hand-EDITED generated file keeps its
 * marker, so the one case worth protecting was overwritten silently; and a file this
 * generator wrote whose template later stopped emitting the marker was refused as though
 * it were somebody's hand-written source. The marker still matters at the ONE moment the
 * manifest cannot help: an existing file at a generated path that has never been recorded.
 * There, carrying the marker is what lets a pre-manifest file (adopted from before this
 * project committed {@code .metaobjects/.gen-state/.hashes/}) be taken as this
 * toolchain's own rather than refused as hand-written — see {@link #write} for the full
 * decision tree. Absent any manifest configuration on the active {@link Run} (an embedder,
 * or a test driving a generator directly), the marker alone still decides, exactly as
 * before.
 *
 * <p>Each {@code <generator>} entry in the pom carries its own {@code handEdits} setting
 * ({@code keep}, the default, or {@code overwrite}, set via {@link Run#attributeTo(String,
 * String)}): {@code keep} refuses a hand-edited file by name; {@code overwrite} replaces it
 * with fresh output and re-baselines its recorded hash, printing one line per file so the
 * replacement is never silent. {@code overwrite} never applies to a file that was never
 * recorded as ours (a stranger) — only to a file the manifest shows this toolchain wrote.
 *
 * <p>Refusing is a WARNING, never a build failure. These generators run inside
 * {@code mvn metaobjects:generate}, where failing the reactor over a file the user chose
 * to own would punish exactly the person the guard is protecting.
 *
 * <p><b>Output that cannot carry the marker.</b> "No marker ⇒ not ours" is sound only for
 * output whose header <i>we</i> control. Some output has no room for one, and goes through
 * {@link #writeUnmarked} instead of {@link #write}:
 *
 * <ul>
 *   <li>The {@code api-docs} generators' pages — rendered from {@code templates/api/*.mustache},
 *       which emit no marker and are under no obligation to.</li>
 *   <li>{@code TemplateScopeGenerator} — emits whatever a user's {@code --template-spec}
 *       renders (SQL, markdown, CSV); the content is not ours to require a marker of.</li>
 *   <li>The HTML, JSON and PlantUML documentation generators.</li>
 *   <li>{@code JavaObjectCodeGenerator}'s {@code META-INF/services} registration — the file's
 *       entire content is a bare provider FQN, with nowhere to put a marker.</li>
 * </ul>
 *
 * <p>Routing these through {@link #write} would make the FIRST run write and every run after
 * refuse, so the artifact froze while the build stayed green. {@link #writeUnmarked} records them
 * in the hash manifest like every other generated file, so a hand edit to one is refused by name
 * as it is in the other ports, but an existing file it has no record of is taken as this
 * toolchain's output (the path has only ever been written by it) rather than refused for lacking
 * a marker it could never have carried.
 *
 * <p>Every generator writes through this class. {@code GeneratorWritePathTest} (in the Maven plugin) runs
 * every registered Java and Kotlin generator and fails the build when a file is left on disk that
 * this class did not write, or when a second run rewrites a file, so a new generator cannot skip
 * the manifest or the unchanged-bytes check.
 */
public final class GeneratedFileWriter {

    private static final Logger LOG = LoggerFactory.getLogger(GeneratedFileWriter.class);

    private GeneratedFileWriter() {}

    /** The token every generator on these ports emits in its file header. */
    public static final String GENERATED_MARKER = "GENERATED";

    /**
     * Where the marker is allowed to appear: at the start of a line, directly after
     * comment punctuation.
     *
     * <p>A bare {@code contains(GENERATED_MARKER)} was tolerant of every generator's
     * phrasing — which was the point — but it also failed OPEN in the other direction. A
     * hand-written file containing {@code // NOT GENERATED - hand-maintained}, an enum
     * member named {@code GENERATED}, or a javadoc sentence merely using the word all
     * read as this toolchain's output and got clobbered: the exact silent overwrite this
     * class exists to prevent, produced by its own guard.
     *
     * <p>Anchoring to the header SHAPE keeps the tolerance that matters — the prose after
     * the token still varies freely across generators — while excluding incidental
     * mentions: in {@code // NOT GENERATED} the token is not what follows the comment
     * punctuation, and an identifier has no comment punctuation before it at all.
     */
    private static final Pattern GENERATED_HEADER = Pattern.compile(
        "^[ \\t]*(?://+|/\\*+|\\*+)[ \\t]*" + GENERATED_MARKER + "\\b", Pattern.MULTILINE);

    /** Whether {@code content} carries this toolchain's generated-file header. */
    public static boolean looksGenerated(String content) {
        return GENERATED_HEADER.matcher(content).find();
    }

    /**
     * A multi-generator run, within which no output path may be claimed twice with
     * differing content.
     *
     * <p><b>Why this exists.</b> TypeScript and Python both refuse a conflicting duplicate
     * output path — {@code runner.ts} errors when two generators emit the same full path
     * with different content, and {@code run_gen} raises {@code Output path collision}.
     * Java has no runner: {@code MetaDataGeneratorMojo} simply calls {@code execute(loader)}
     * on each generator in turn, and each writes straight to disk, so nothing was in a
     * position to notice. The result was not theoretical. {@code entity} and
     * {@code value-object} both emit a Java type for an {@code object.value} at the same
     * path — a POJO class and a record, not variants of one thing — and whichever ran
     * second lost, leaving the adopter's DTO tier bound to a type that carries none of the
     * jakarta constraints it was built to validate. The only signal was a WARN.
     *
     * <p>Byte-identical re-emission is allowed, matching the TypeScript rule: a shared
     * artifact rendered once per entity is one file, not a conflict. Only DIFFERING content
     * at one path is a defect, because only then does the output depend on generator order.
     *
     * <p>Opt-in and thread-scoped. A caller that never opens a run — a test driving one
     * generator, an embedder — behaves exactly as before.
     */
    public static final class Run implements AutoCloseable {
        private final Map<Path, String> contentByPath = new HashMap<>();
        private final Map<Path, String> writerByPath = new HashMap<>();
        private String current = "(unattributed generator)";
        private String currentHandEdits = HAND_EDITS_KEEP;
        private HashManifest.Owner currentOwner;
        // What the generator is called in the manifest's provenance, and what each recorded path was
        // rendered from. The map starts as what the manifest already says, so an unchanged run is clean.
        private String currentGeneratedBy = current;
        private Map<String, HashManifest.Provenance> provenance;
        // The node the write in progress was rendered from; null for a whole-model file.
        private String currentSourceNode;

        // Manifest configuration — unset (null genStateDir/projectRoot) means "no manifest
        // for this run", which keeps every write on the legacy marker-only rule. Set once,
        // by the Mojo, right after beginRun().
        private Path genStateDir;
        private Path projectRoot;
        // The manifest, read once when it is configured and written back once by flush().
        private Map<String, String> hashes;
        private Map<String, HashManifest.Owner> owners;
        private boolean dirty;
        // Where each entry is filed among the per-package manifests; set by the runner once the
        // model is loaded. Unset: an entry stays in the file it is in.
        private HashManifest.Placement placement;

        // Every path write() was asked to produce this run, whatever the outcome — written,
        // unchanged, refused or adopted. This is the "emitted" set the caller's orphan sweep
        // must not touch: a refused or adopted path is still spoken for.
        private final Set<Path> emittedPaths = new LinkedHashSet<>();
        // Per path, the content hash each owner emitted, for every write that is ours to
        // make: a file the adopter hand-owns is no generator's output, so it is left out.
        private final Map<Path, Map<HashManifest.Owner, String>> emissions = new LinkedHashMap<>();
        // Aggregate state for the Mojo's end-of-run notices.
        private final List<String> adoptedPaths = new ArrayList<>();
        private final List<String> overwrittenHandEditedPaths = new ArrayList<>();
        private int untrackedCount = 0;
        private int refusedCount = 0;
        // Non-null for a capture run (verify, ADR-0064 §4): every write lands here, keyed by the
        // normalized absolute path, and nothing is written to disk.
        private Map<Path, byte[]> captured;
        // This run's generated files, keyed as the manifest keys them, with the provenance each was
        // recorded with: what the docs view lists. A capture run keys a rendered path by the real
        // output directory it stands in for.
        private final Map<String, HashManifest.Provenance> generated = new LinkedHashMap<>();
        private Map<Path, Path> realDirByRendered = Map.of();
        // True when a string value in the loaded model carries the stringified-object marker, so
        // output carrying it may be the model's own prose. Set by the runner once the model is loaded.
        private boolean modelCarriesStringifiedObject;
        // Files whose content did not parse, each already formatted for the error; never written.
        private final List<String> syntaxFailures = new ArrayList<>();
        // How a syntax check fetches a parser this build tool does not ship; set by the runner.
        private GeneratedSyntaxCheck.ParserLibraries parserLibraries = NO_PARSER_LIBRARIES;

        private Run() {}

        /** Fail with {@code ERR_GEN_SYNTAX} naming every file this run refused for not parsing. The
         *  runners call it after the last generator and before anything else is recorded or compared. */
        public void assertSyntaxClean() {
            if (syntaxFailures.isEmpty()) return;
            throw new GeneratorException(syntaxMessage(syntaxFailures));
        }

        /** Fetch a syntax check's parser through {@code libraries} when it is not on the classpath.
         *  Asked only when there is a file that parser reads. */
        public Run fetchParsersWith(GeneratedSyntaxCheck.ParserLibraries libraries) {
            this.parserLibraries = libraries;
            return this;
        }

        /** Read the loaded model's string values for the stringified-object marker, so an
         *  {@code @description} or a requirement counterexample naming it still generates.
         *  Called by the runner once the model is loaded. */
        public Run readModelText(MetaData root) {
            this.modelCarriesStringifiedObject = root != null && mentions(root, STRINGIFIED_OBJECT_TEXT);
            return this;
        }

        /**
         * The files this run has generated so far, {@code path → provenance}, keyed as the manifest
         * keys them, after the committed files the runner carried in ({@link #carryCommittedFiles});
         * {@code null} when the run has no project root to key them by.
         */
        public Map<String, HashManifest.Provenance> generatedFiles() {
            return projectRoot == null ? null : Collections.unmodifiableMap(generated);
        }

        /** List {@code committed} (manifest files another execution, or the objects a narrowed run
         *  does not render, account for) beside this run's. Called by the runner before any
         *  generator runs; a file this run records replaces its committed entry. */
        public Run carryCommittedFiles(Map<String, HashManifest.Provenance> committed) {
            generated.putAll(committed);
            return this;
        }

        /**
         * Key a capture run's files as the write run keys them: {@code projectRoot} is what keys
         * are relative to, and {@code realDirByRendered} maps each directory the capture renders
         * into to the output directory it stands in for.
         */
        public Run keyCapturesAs(Path projectRoot, Map<Path, Path> realDirByRendered) {
            this.projectRoot = projectRoot;
            this.realDirByRendered = realDirByRendered;
            return this;
        }

        private void noteCaptured(Path outFile) {
            String key = OrphanSweep.keyFor(projectRoot, realPath(outFile));
            if (key != null) generated.put(key, new HashManifest.Provenance(currentGeneratedBy, currentSourceNode));
        }

        /** The output path {@code outFile} stands in for: a capture run's rendered path mapped to
         *  the real output directory; any other path unchanged. */
        private Path realPath(Path outFile) {
            Path real = outFile.toAbsolutePath().normalize();
            for (Map.Entry<Path, Path> e : realDirByRendered.entrySet()) {
                Path rendered = e.getKey().toAbsolutePath().normalize();
                if (real.startsWith(rendered)) {
                    return e.getValue().toAbsolutePath().normalize().resolve(rendered.relativize(real));
                }
            }
            return real;
        }

        /** The bytes a capture run's generators emitted, by normalized absolute path; {@code null}
         *  for an ordinary run. Read-only view. */
        public Map<Path, byte[]> captured() {
            return captured == null ? null : Collections.unmodifiableMap(captured);
        }

        /** Name the generator whose writes follow, with {@code handEdits=keep}. Equivalent
         *  to {@code attributeTo(generatorName, "keep")}. */
        public Run attributeTo(String generatorName) {
            return attributeTo(generatorName, HAND_EDITS_KEEP, null);
        }

        /**
         * Name the generator whose writes follow, its {@code handEdits} policy
         * ({@link #HAND_EDITS_KEEP} or {@link #HAND_EDITS_OVERWRITE}) and the
         * {@link HashManifest.Owner} its writes are recorded against ({@code null}: none).
         * Called once per generator by the runner, before that generator executes.
         */
        public Run attributeTo(String generatorName, String handEdits, HashManifest.Owner owner) {
            return attributeTo(generatorName, handEdits, owner, generatorName);
        }

        /**
         * {@link #attributeTo(String, String, HashManifest.Owner)} that also names the generator as
         * the manifest's {@code generatedBy} provenance field says it (its stable registry name, e.g.
         * {@code dto}); the other overloads use {@code generatorName}.
         */
        public Run attributeTo(String generatorName, String handEdits, HashManifest.Owner owner,
                               String generatedBy) {
            this.current = generatorName;
            this.currentHandEdits = handEdits;
            this.currentOwner = owner;
            this.currentGeneratedBy = generatedBy;
            return this;
        }

        /**
         * Turn on manifest-aware writes for this run: {@code genStateDir} is the directory
         * holding {@code .hashes/} (typically {@code <basedir>/.metaobjects/.gen-state}),
         * and {@code projectRoot} is what manifest keys are relative to (typically the
         * module basedir). Called once, by the Mojo, right after {@link #beginRun}. Leaving
         * this unset keeps every write on the legacy marker-only rule.
         */
        public Run configureManifest(Path genStateDir, Path projectRoot) {
            this.genStateDir = genStateDir;
            this.projectRoot = projectRoot;
            this.hashes = HashManifest.load(genStateDir);
            this.owners = HashManifest.loadOwners(genStateDir);
            this.provenance = HashManifest.loadProvenance(genStateDir);
            // A run that finds the pre-1.3.0 single manifest always saves, so it is migrated.
            this.dirty = HashManifest.hasLegacy(genStateDir);
            return this;
        }

        /** The placement the runner set, or {@code null}. */
        public HashManifest.Placement placement() {
            return placement;
        }

        /** File each manifest entry under the package of the model object it belongs to
         *  (ADR-0064 Amendment 1). Called by the runner once the model is loaded. */
        public Run placeBy(HashManifest.Placement placement) {
            this.placement = placement;
            return this;
        }

        /** Write this run's manifest changes to disk, if any. The Mojo calls it once every
         *  generator has run, before its orphan sweep reads the manifest; {@link #close}
         *  calls it for whatever is still unwritten. */
        public void flush() {
            if (!dirty) return;
            HashManifest.save(genStateDir, hashes, owners, placement, provenance);
            dirty = false;
        }

        private void record(String key, String hash) {
            if (!hash.equals(hashes.put(key, hash))) dirty = true;
            HashManifest.Owner previous = currentOwner == null ? owners.remove(key) : owners.put(key, currentOwner);
            if (!Objects.equals(previous, currentOwner)) dirty = true;
            // Provenance: the generator, and the node when this file was rendered from one. A file
            // with no node, written by a generator the manifest names nothing for, stays plain.
            HashManifest.Provenance now = new HashManifest.Provenance(currentGeneratedBy, currentSourceNode);
            HashManifest.Provenance before = provenance.get(key);
            generated.put(key, now);
            if (currentSourceNode != null) {
                if (!now.equals(provenance.put(key, now))) dirty = true;
            } else if (before != null && before.sourceNode() != null) {
                provenance.put(key, now);   // returns the entry to the plain form
                dirty = true;
            }
        }

        /** The files written, left in place, or adopted this run — the orphan sweep's
         *  "do not touch" set. */
        public Set<Path> emittedPaths() {
            return emittedPaths;
        }

        /** Each path a generator emitted as its own output (not refused as hand-owned), with
         *  the hash of the content each owner emitted there. */
        public Map<Path, Map<HashManifest.Owner, String>> emissions() {
            return emissions;
        }

        /** Project-relative paths adopted into a fresh manifest (or a manifest that had no
         *  record for them yet) this run — for the Mojo's one-time adoption notice. */
        public List<String> adoptedPaths() {
            return adoptedPaths;
        }

        /** Paths overwritten under {@code handEdits=overwrite} despite having been
         *  hand-edited since this toolchain last wrote them. */
        public List<String> overwrittenHandEditedPaths() {
            return overwrittenHandEditedPaths;
        }

        /** How many writes this run landed outside {@code projectRoot} and so could not be
         *  recorded in the manifest at all. */
        public int untrackedCount() {
            return untrackedCount;
        }

        /** How many writes this run refused (hand-written files left alone; a kept hand edit is tracked by the stored key and not counted).
         *  A run that refused anything is not a clean run: ADR-0064 stores no key for it. */
        public int refusedCount() {
            return refusedCount;
        }

        private void note(Path outFile, String content) {
            if (currentOwner == null) return;
            emissions.computeIfAbsent(outFile.toAbsolutePath().normalize(), k -> new LinkedHashMap<>())
                .putIfAbsent(currentOwner, HashManifest.contentHash(content));
        }

        private void claim(Path outFile, String content) {
            note(outFile, content);
            Path key = outFile.toAbsolutePath().normalize();
            String previous = contentByPath.get(key);
            if (previous == null) {
                contentByPath.put(key, content);
                writerByPath.put(key, current);
                return;
            }
            if (previous.equals(content)) {
                return; // same artifact, emitted twice — one file, no conflict
            }
            throw new GeneratorException(
                "Output path collision: " + key + " emitted by both '" + writerByPath.get(key)
                    + "' and '" + current + "' with different content. One of them would "
                    + "silently win depending on generator order, so neither is written. "
                    + "Select only one of these generators, or give one of them a different "
                    + "output directory.");
        }

        @Override
        public void close() {
            try {
                flush();
            } finally {
                ACTIVE_RUN.remove();
            }
        }
    }

    private static final ThreadLocal<Run> ACTIVE_RUN = new ThreadLocal<>();

    /**
     * Open a collision-checked run on this thread. Close it (try-with-resources) to end it.
     *
     * <p>Nesting is not supported and is not needed: the one caller that spans generators
     * is the runner, and a nested run would silently narrow the very scope the check needs.
     */
    public static Run beginRun() {
        Run run = new Run();
        ACTIVE_RUN.set(run);
        return run;
    }

    /**
     * Open a run that writes nothing to disk: every file a generator emits is held in memory
     * ({@link Run#captured()}) instead. {@code verify --codegen} renders through one, so it
     * compares the rendered bytes with the committed tree without writing a rendered tree
     * (ADR-0064 §4). A capture run has no manifest, so every write takes the marker-only path.
     */
    public static Run beginCaptureRun() {
        Run run = beginRun();
        run.captured = new LinkedHashMap<>();
        return run;
    }

    /** The open run on this thread, or {@code null}. */
    public static Run currentRun() {
        return ACTIVE_RUN.get();
    }

    /** {@link Run#attributeTo(String, String, HashManifest.Owner)}'s default: refuse a hand-edited file by name. */
    public static final String HAND_EDITS_KEEP = "keep";
    /** {@link Run#attributeTo(String, String, HashManifest.Owner)}: replace a hand-edited file with fresh output. */
    public static final String HAND_EDITS_OVERWRITE = "overwrite";

    /** What happened to one file. */
    public enum Outcome {
        /** Written — the path was new, held this toolchain's own output, or was adopted
         *  or overwritten per the active {@code handEdits} policy. */
        WRITTEN,
        /** Left alone — hand-written (or hand-edited under {@code handEdits=keep}). */
        REFUSED,
        /** Nothing to do — the file already holds exactly this content. */
        UNCHANGED
    }

    /**
     * Write {@code content} to {@code outFile} unless an existing file there is not ours,
     * creating parent directories as needed. Logs its own refusal.
     *
     * <p><b>No manifest configured on the active {@link Run}</b> (none open, or
     * {@link Run#configureManifest} was never called — an embedder, or a test driving a
     * generator directly): the legacy rule stands. A file that carries the
     * {@code GENERATED} marker is overwritten; one that does not is refused.
     *
     * <p><b>With a manifest</b> (the normal {@code mvn metaobjects:generate} path), per
     * file:
     * <ol>
     *   <li>absent → write, record its hash;</li>
     *   <li>exists, no record for this key yet → carries the marker? <b>adopt</b> it
     *       (write fresh content, record the hash) — this is how a file generated before
     *       this project committed a manifest, or by a generator just added to one, is
     *       taken as ours without a human having to say so. No marker → refused, exactly
     *       as always (a stranger, never touched regardless of {@code handEdits});</li>
     *   <li>exists, content already matches the fresh output → re-affirm the record,
     *       {@link Outcome#UNCHANGED};</li>
     *   <li>exists, recorded hash matches the current content (pristine) → overwrite,
     *       record the new hash;</li>
     *   <li>exists, recorded hash does NOT match (hand-edited since we wrote it) →
     *       {@code handEdits=keep} (default) refuses by name; {@code handEdits=overwrite}
     *       replaces it and re-baselines the record, logging the replacement.</li>
     * </ol>
     *
     * <p>A path outside the run's configured project root is never recorded (nothing to
     * key it by) and falls back to the marker-only rule, same as having no manifest at
     * all — the Mojo counts these via {@link Run#untrackedCount()}.
     *
     * <p>Throws {@link IOException} rather than wrapping it: every call site already sits
     * inside a {@code try/catch (IOException)} that raises a {@link GeneratorException}
     * naming the specific artifact. Swallowing it here would make those catches
     * unreachable — a compile error — and would replace each generator's precise message
     * with a generic one.
     */
    public static Outcome write(Path outFile, String content) throws IOException {
        return write(outFile, content, false);
    }

    /**
     * {@link #write} for output that cannot carry the {@code GENERATED} marker (template output,
     * documentation pages, a {@code META-INF/services} file; see the class comment). The one
     * difference: a file at this path that the manifest has no record of, or any file when no
     * manifest is configured, is taken as this toolchain's output instead of refused for lacking
     * the marker. Once recorded, it is guarded like every other generated file: unchanged bytes
     * are not rewritten and a hand edit is refused under {@code handEdits=keep}.
     */
    public static Outcome writeUnmarked(Path outFile, String content) throws IOException {
        return write(outFile, content, true);
    }

    /**
     * {@link #write(Path, String)} for a file rendered from one metadata node: the manifest entry
     * also names that node's resolution key ({@code pkg::Name}) as {@code sourceNode}, and the
     * generator as {@code generatedBy}. A file rendered from the whole model (a barrel, a names
     * index) uses the overload without a node and carries no {@code sourceNode}.
     */
    public static Outcome write(Path outFile, String content, MetaData sourceNode) throws IOException {
        return writeFrom(sourceNode == null ? null : resolutionKey(sourceNode), outFile, content, false);
    }

    /** {@link #write(Path, String, MetaData)} for a caller that holds the node's resolution key, not the node. */
    public static Outcome write(Path outFile, String content, String sourceNodeKey) throws IOException {
        return writeFrom(sourceNodeKey, outFile, content, false);
    }

    /** {@link #writeUnmarked(Path, String)} for a file rendered from one metadata node. */
    public static Outcome writeUnmarked(Path outFile, String content, MetaData sourceNode) throws IOException {
        return writeFrom(sourceNode == null ? null : resolutionKey(sourceNode), outFile, content, true);
    }

    /** {@link #writeUnmarked(Path, String, MetaData)} for a caller that holds the node's resolution key, not the node. */
    public static Outcome writeUnmarked(Path outFile, String content, String sourceNodeKey) throws IOException {
        return writeFrom(sourceNodeKey, outFile, content, true);
    }

    private static Outcome writeFrom(String sourceNodeKey, Path outFile, String content, boolean unmarked)
            throws IOException {
        Run run = ACTIVE_RUN.get();
        if (run == null || sourceNodeKey == null) return write(outFile, content, unmarked);
        run.currentSourceNode = sourceNodeKey;
        try {
            return write(outFile, content, unmarked);
        } finally {
            run.currentSourceNode = null;
        }
    }

    /** The node's resolution key as every port writes it: {@code pkg::Name}, or the bare name with no package. */
    public static String resolutionKey(MetaData node) {
        return node.getName();
    }

    /** {@link #writeUnmarked(Path, String)} for UTF-8 bytes already encoded. */
    public static Outcome writeUnmarked(Path outFile, byte[] utf8) throws IOException {
        return write(outFile, new String(utf8, StandardCharsets.UTF_8), true);
    }

    private static Outcome write(Path outFile, String content, boolean unmarked) throws IOException {
        Run run = ACTIVE_RUN.get();
        refuseStringifiedObject(outFile, content, run);
        if (!parses(outFile, content, run)) return Outcome.REFUSED;
        if (run != null) {
            run.emittedPaths.add(outFile.toAbsolutePath().normalize());
        }

        if (run == null || run.genStateDir == null) {
            return writeMarkerOnly(outFile, content, run, unmarked);
        }

        String key = OrphanSweep.keyFor(run.projectRoot, outFile);
        if (key == null) {
            run.untrackedCount++;
            return writeMarkerOnly(outFile, content, run, unmarked);
        }

        if (!Files.exists(outFile)) {
            performWrite(outFile, content, run);
            run.record(key, HashManifest.contentHash(content));
            return Outcome.WRITTEN;
        }

        String current = Files.readString(outFile, StandardCharsets.UTF_8);
        String recorded = run.hashes.get(key);

        if (recorded == null) {
            // Never recorded under this key. Marker present ⇒ this toolchain's own prior
            // output, from before a manifest existed (or before this generator's entry did)
            // — adopt it. No marker ⇒ hand-written, refused exactly as always; `handEdits`
            // never applies here, because a file never recorded as ours is not ours to
            // replace under any policy. Unmarked output has no marker to look for: its path
            // was only ever written by this toolchain, unconditionally before it joined the
            // manifest, so it is adopted.
            if (unmarked || looksGenerated(current)) {
                performWrite(outFile, content, run);
                run.record(key, HashManifest.contentHash(content));
                run.adoptedPaths.add(outFile.toString());
                return Outcome.WRITTEN;
            }
            LOG.warn(refusedMessage(outFile));
            run.refusedCount++;
            return Outcome.REFUSED;
        }

        if (current.equals(content)) {
            // Nothing to write, but re-affirm the record: a first run over already-correct
            // output should leave the file recognised as ours next time.
            run.claim(outFile, content);
            run.record(key, HashManifest.contentHash(content));
            return Outcome.UNCHANGED;
        }

        if (recorded.equals(HashManifest.contentHash(current))) {
            // Pristine: matches what we last wrote, safe to overwrite with fresh content.
            performWrite(outFile, content, run);
            run.record(key, HashManifest.contentHash(content));
            return Outcome.WRITTEN;
        }

        // Edited: differs from both the fresh output and the last recorded hash.
        if (HAND_EDITS_OVERWRITE.equals(run.currentHandEdits)) {
            performWrite(outFile, content, run);
            run.record(key, HashManifest.contentHash(content));
            run.overwrittenHandEditedPaths.add(outFile.toString());
            LOG.warn("overwrote hand-edited " + outFile + " (handEdits: overwrite)");
            return Outcome.WRITTEN;
        }
        run.record(key, recorded);
        run.note(outFile, content);
        // Kept, and recorded: the whole-run skip tracks the file's bytes (ADR-0064 Amendment A),
        // so a kept hand edit is not an unclean run.
        LOG.warn(refusedHandEditedMessage(outFile));
        return Outcome.REFUSED;
    }

    /** The legacy, manifest-less decision: overwrite a marker-bearing file, refuse any other. */
    private static Outcome writeMarkerOnly(Path outFile, String content, Run run, boolean unmarked)
            throws IOException {
        // The marker question comes FIRST, and a refusal returns before anything is
        // claimed. A path the adopter hand-owns is a path NO generator can write, so two
        // generators emitting different content there is not an order-dependent output —
        // there is no output. Claiming first threw a GeneratorException and killed the
        // build over a conflict that could not reach disk, contradicting this class's own
        // rule that refusing is a WARNING and never a build failure.
        if (!unmarked && Files.exists(outFile)
            && !looksGenerated(Files.readString(outFile, StandardCharsets.UTF_8))) {
            LOG.warn(refusedMessage(outFile));
            if (run != null) run.refusedCount++;
            return Outcome.REFUSED;
        }
        performWrite(outFile, content, run);
        if (run != null && run.captured != null && run.projectRoot != null) run.noteCaptured(outFile);
        return Outcome.WRITTEN;
    }

    /**
     * {@code [object Object]} anywhere but as the exact quoted string literal, which is code on
     * purpose (an emitted query-string encoder mirroring JavaScript's).
     */
    private static final Pattern STRINGIFIED_OBJECT = Pattern.compile("(?<!\")\\[object Object\\](?!\")");

    private static final String STRINGIFIED_OBJECT_TEXT = "[object Object]";

    /**
     * True when a string value {@code node} or a node under it declares contains {@code text}.
     * Walks every node's own children, attributes included (ADR-0039: each node is visited, so an
     * inherited value is read on its declaring node).
     */
    private static boolean mentions(MetaData node, String text) {
        for (MetaData child : node.getChildren()) {
            if (child instanceof MetaAttribute<?> attr && String.valueOf(attr.getValue()).contains(text)) return true;
            if (mentions(child, text)) return true;
        }
        return false;
    }

    /**
     * Text an object was turned into reads {@code [object Object]} where code belongs. It often
     * still compiles, so it is refused by name before the write, and a capture run (the drift
     * gate) fails on it the same way instead of reporting the tree in sync.
     */
    static void refuseStringifiedObject(Path outFile, String content, Run run) {
        if (!STRINGIFIED_OBJECT.matcher(content).find()) return;
        if (run != null && run.modelCarriesStringifiedObject) return;
        String by = run == null || run.current == null ? "" : " (generator '" + run.current + "')";
        throw new GeneratorException(
            "ERR_GEN_STRINGIFIED_OBJECT: generated output contains \"[object Object]\", which no string in the "
                + "model carries, so " + outFile
                + by + " was not written. A generator turned an object into text where code belongs; "
                + "build the text with the code writer instead.");
    }

    /** With no runner to fetch it, a parser must already be on the classpath. */
    private static final GeneratedSyntaxCheck.ParserLibraries NO_PARSER_LIBRARIES = coordinates -> {
        throw new GeneratorException("Checking the syntax of generated files needs " + coordinates
            + ", which is not on the classpath. Add it as a dependency.");
    };

    private static final List<GeneratedSyntaxCheck> SYNTAX_CHECKS = loadSyntaxChecks();

    private static List<GeneratedSyntaxCheck> loadSyntaxChecks() {
        List<GeneratedSyntaxCheck> checks = new ArrayList<>();
        checks.add(new JavaSyntaxCheck());
        for (GeneratedSyntaxCheck c : ServiceLoader.load(GeneratedSyntaxCheck.class,
                GeneratedFileWriter.class.getClassLoader())) {
            checks.add(c);
        }
        return checks;
    }

    private static String syntaxMessage(List<String> failures) {
        return "ERR_GEN_SYNTAX: generated output does not parse in "
            + failures.size() + " file(s), so it was neither written nor reported as in sync. "
            + "A generator emitted source its language's parser rejects: "
            + String.join("; ", failures);
    }

    /**
     * Parse-only check of a generated {@code .java} or {@code .kt} file, before it is written or
     * compared. Inside a run the failure is recorded, the file is not written, and the runner raises
     * {@code ERR_GEN_SYNTAX} listing every such file via {@link Run#assertSyntaxClean()}; with no run
     * it is raised at once. Returns false when the file did not parse.
     */
    private static boolean parses(Path outFile, String content, Run run) {
        String name = outFile.getFileName().toString();
        for (GeneratedSyntaxCheck check : SYNTAX_CHECKS) {
            if (!check.handles(name)) continue;
            java.util.Optional<GeneratedSyntaxCheck.Error> error = check.firstError(name, content,
                run == null ? NO_PARSER_LIBRARIES : run.parserLibraries);
            if (error.isEmpty()) return true;
            GeneratedSyntaxCheck.Error e = error.get();
            String shown = outFile.toString();
            if (run != null && run.projectRoot != null) {
                String key = OrphanSweep.keyFor(run.projectRoot, run.realPath(outFile));
                if (key != null) shown = key;
            }
            String by = run == null || run.current == null ? "(no generator)" : run.current;
            String line = shown + " (generator '" + by + "') " + e.line() + ":" + e.column() + " " + e.message();
            if (run == null) throw new GeneratorException(syntaxMessage(List.of(line)));
            run.syntaxFailures.add(line);
            return false;
        }
        return true;
    }

    /**
     * Claim the path in the active run (the ordering/collision check — raised, never
     * warned, since an order-dependent output is not something the user can act on from a
     * log line) and write it to disk, creating parent directories as needed.
     */
    private static void performWrite(Path outFile, String content, Run run) throws IOException {
        if (run != null) {
            run.claim(outFile, content);
        }
        writeIfChanged(outFile, content);
    }

    /**
     * Write {@code content} (UTF-8) to {@code file}, creating parent directories, unless the file
     * already holds exactly these bytes. A rewrite moves the file's timestamp and every build tool
     * downstream then recompiles it (ADR-0064 §2), so identical bytes are never rewritten.
     *
     * @return {@code true} when the file was written, {@code false} when it was left alone
     */
    public static boolean writeIfChanged(Path file, String content) throws IOException {
        return writeIfChanged(file, content.getBytes(StandardCharsets.UTF_8));
    }

    /** {@link #writeIfChanged(Path, String)} for a caller that encodes with another charset. */
    public static boolean writeIfChanged(Path file, String content, java.nio.charset.Charset charset)
            throws IOException {
        return writeIfChanged(file, content.getBytes(charset));
    }

    /** {@link #writeIfChanged(Path, String)} for bytes already encoded. */
    public static boolean writeIfChanged(Path file, byte[] bytes) throws IOException {
        Run run = ACTIVE_RUN.get();
        if (run != null) {
            run.emittedPaths.add(file.toAbsolutePath().normalize());
        }
        if (run != null && run.captured != null) {
            run.captured.put(file.toAbsolutePath().normalize(), bytes.clone());
            return true;
        }
        if (Files.isRegularFile(file) && java.util.Arrays.equals(Files.readAllBytes(file), bytes)) {
            return false;
        }
        if (file.getParent() != null) {
            Files.createDirectories(file.getParent());
        }
        Files.write(file, bytes);
        return true;
    }

    /**
     * The message shown when a file is refused.
     *
     * <p>It has to say what happened, why nothing was written, and how to get the
     * generated version back — an unexplained refusal invites deleting the file, which is
     * the outcome refusing exists to prevent.
     */
    public static String refusedMessage(Path outFile) {
        return "refusing to overwrite " + outFile + " — it carries no '" + GENERATED_MARKER
            + "' marker, so it is treated as hand-written and was left untouched. "
            + "If you want the generated version, move or delete this file and re-run.";
    }

    /**
     * The message shown when a file this toolchain DID previously write is refused because
     * it was edited since ({@code handEdits=keep}, the default).
     */
    public static String refusedHandEditedMessage(Path outFile) {
        return "refusing to overwrite " + outFile + " — it was edited since metaobjects "
            + "generated it, so it is treated as hand-edited and was left untouched "
            + "(handEdits: keep). Move your edits into a file of your own, delete this file and "
            + "re-run to accept the generated version, or set this generator's <handEdits> to "
            + "'overwrite' to have it replace hand edits automatically.";
    }
}

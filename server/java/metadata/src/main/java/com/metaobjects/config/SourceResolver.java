/*
 * Copyright 2003 Doug Mealing LLC dba Meta Objects
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */
package com.metaobjects.config;

import com.metaobjects.ErrorCode;
import com.metaobjects.MetaDataException;
import com.metaobjects.database.PhysicalNaming;
import com.metaobjects.loader.DirectorySource;
import com.metaobjects.loader.FileSource;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.stream.Stream;

/**
 * Turns a declared source SET ({@code .metaobjects/config.json}'s {@code sources}, or
 * the single-entry default when it is absent/empty) into a de-duplicated list of
 * metadata file paths.
 *
 * <p>Behavioral contract: {@code server/typescript/packages/sdk/src/sources.ts} +
 * {@code collection.ts} (the cross-port authority). File ORDER is deliberately NOT a
 * cross-port contract (each port keeps its own natural order — this port's is a
 * basename sort within a directory) — only the resolved SET and the error behavior
 * are gated by the shared corpus at
 * {@code fixtures/source-resolution-conformance/cases.json}.
 */
public final class SourceResolver {

    private SourceResolver() {}

    /**
     * Resolve a declared source SET to a de-duplicated list of metadata files.
     *
     * <p>A relative {@code path} resolves against {@code configDir} — the directory
     * HOLDING the {@code .metaobjects/} folder — never against the process working
     * directory.
     *
     * <p>Validation runs in two passes: EVERY spec's kind is checked first, in
     * declared order, before any spec is resolved against the filesystem.
     * Interleaving the two (validate-then-resolve spec by spec) would make which
     * error fires depend on which unsupported spec or missing path happens to sit
     * first — the corpus pins that an unsupported KIND anywhere in the list wins over
     * an unresolved PATH regardless of which is declared first
     * ({@code unsupported-kind-precedes-unresolved-path-when-path-is-declared-first}/
     * {@code -second}).
     *
     * <p>Pass 2 processes the validated specs in CONTENT order (natural string
     * ordering of each spec's {@code path}), not declared order — mirroring the
     * reference implementation's {@code orderedPathSpecs}
     * ({@code sources.ts}: kind-validated, then sorted by
     * {@code JSON.stringify(spec)}, which for a validated {@code path}-only spec
     * reduces to sorting by the path string alone). This does not change the
     * resolved file SET — de-duplication is order-independent — only which
     * declared path's {@code ERR_SOURCE_UNRESOLVED} fires first when more than one
     * is simultaneously unresolvable, which order-independence alone cannot pin.
     */
    public static List<Path> resolveSources(Path configDir, List<Map<String, String>> specs) {
        return resolveSourceFiles(configDir, specs).files();
    }

    /**
     * The resolved file set of {@link #resolveSources}, split into the files every reaching spec
     * declares a REFERENCE source ({@code "reference": "true"} beside the {@code path}) and the
     * rest. A file an ordinary spec also reaches is the project's own — ordinary wins.
     *
     * @param files     every resolved file, de-duplicated
     * @param reference the subset of {@code files} only reference specs reach
     */
    public record ResolvedFiles(List<Path> files, java.util.Set<Path> reference) {}

    /** {@link #resolveSources} that also reports which files are reference-only. */
    public static ResolvedFiles resolveSourceFiles(Path configDir, List<Map<String, String>> specs) {
        // Pass 1 — kind validation across the WHOLE set, no filesystem I/O yet.
        List<String> pathSpecs = new ArrayList<>(specs.size());
        java.util.Set<String> referencePaths = new java.util.HashSet<>();
        java.util.Set<String> ordinaryPaths = new java.util.HashSet<>();
        for (Map<String, String> spec : specs) {
            String rawPath = spec.get(NeutralConfig.SOURCE_KEY_PATH);
            if (rawPath == null) {
                String kind = spec.keySet().stream().findFirst().orElse("<empty>");
                throw new MetaDataException(
                        "source kind \"" + kind + "\" is not supported by this toolchain yet; use a \"path\" source",
                        ErrorCode.ERR_SOURCE_KIND_UNSUPPORTED);
            }
            pathSpecs.add(rawPath);
            (Boolean.parseBoolean(spec.get(NeutralConfig.SOURCE_KEY_REFERENCE)) ? referencePaths : ordinaryPaths)
                    .add(rawPath);
        }
        Collections.sort(pathSpecs);

        // Pass 2 — resolve each validated path spec against the filesystem.
        LinkedHashSet<Path> seen = new LinkedHashSet<>();
        java.util.Set<Path> ordinary = new java.util.HashSet<>();
        for (String rawPath : pathSpecs) {
            List<Path> found = new ArrayList<>();
            Path raw = Path.of(rawPath);
            Path target = raw.isAbsolute() ? raw : configDir.resolve(raw).normalize();

            boolean isDir = Files.isDirectory(target);
            if (!isDir && !Files.isRegularFile(target)) {
                throw new MetaDataException(
                        "source path \"" + rawPath + "\" does not exist (resolved to " + target
                                + ", relative to " + configDir + ")",
                        ErrorCode.ERR_SOURCE_UNRESOLVED);
            }

            if (isDir) {
                // Directory expansion — extension filter and basename sort (this
                // port's own order, deliberately NOT a cross-port contract — see the
                // class javadoc) — is DirectorySource's, the SAME code the loader
                // itself uses to turn a directory into metadata files. Reimplementing
                // the walk here would be a second, driftable definition of "which
                // files count as metadata". `_pending/`-at-any-depth exclusion is OFF
                // by default at the loader level (a runtime app embedding
                // DirectorySource directly gets every file) — this CLI-facing
                // resolver turns it ON, since `_pending/` is the TypeScript CLI's
                // pending/promote-workflow concept, not a loader concept.
                // try-with-resources: expand() wraps Files.walk(), which the JDK
                // documents as requiring prompt closing of its underlying
                // directory-handle resource ("must be used within a try-with-resources
                // statement or similar control structure") — a plain `.forEach()`
                // with no `close()` leaks it on every directory source resolved.
                try (Stream<FileSource> stream =
                        new DirectorySource(target, new DirectorySource.Options().setExcludePending(true)).expand()) {
                    stream.forEach(fs -> found.add(fs.getPath().toAbsolutePath().normalize()));
                }
            } else {
                found.add(target.toAbsolutePath().normalize());
            }
            seen.addAll(found);
            // A file is reference-only unless some ordinary spec reaches it.
            if (ordinaryPaths.contains(rawPath)) ordinary.addAll(found);
        }

        java.util.Set<Path> reference = new java.util.LinkedHashSet<>();
        if (!referencePaths.isEmpty()) {
            for (Path p : seen) if (!ordinary.contains(p)) reference.add(p);
        }
        return new ResolvedFiles(new ArrayList<>(seen), reference);
    }

    /**
     * The full ladder: declared {@code sources}, else the default directory. Only the
     * DEFAULT may be silently absent — a declared source that does not resolve is
     * {@code ERR_SOURCE_UNRESOLVED}, a louder failure than "nothing declared".
     */
    public static List<Path> resolveCollection(Path root) {
        return resolveCollectionFiles(root).files();
    }

    /** {@link #resolveCollection(Path)} that also reports which files are reference-only. */
    public static ResolvedFiles resolveCollectionFiles(Path root) {
        Path base = root.toAbsolutePath().normalize();
        List<Map<String, String>> specs = NeutralConfig.read(base)
                .map(NeutralConfig::getSources)
                .orElse(List.of());

        if (specs.isEmpty()) {
            Path defaultDir = base.resolve(NeutralConfig.DEFAULT_METADATA_DIR);
            if (!Files.isDirectory(defaultDir)) {
                throw new MetaDataException(
                        "no metadata sources declared in " + base + " and no default \""
                                + NeutralConfig.DEFAULT_METADATA_DIR + "\" directory found. Declare \"sources\" in "
                                + ".metaobjects/config.json, or run 'meta init' to scaffold.",
                        ErrorCode.ERR_COLLECTION_NOT_FOUND);
            }
            specs = List.of(Map.of(NeutralConfig.SOURCE_KEY_PATH, NeutralConfig.DEFAULT_METADATA_DIR));
        }

        return resolveSourceFiles(base, specs);
    }

    /**
     * FR-023 — the resolved collection: the project's own files plus the dependency snapshot that
     * leads the load.
     *
     * @param ownFiles     the project's own metadata files, as {@link #resolveCollection} returns them
     *                     (reference files included: they load into the same root)
     * @param referenceFiles the subset of {@code ownFiles} only reference sources reach
     * @param dependencies the verified dependencies and the predicates over them; {@link DependencySet#EMPTY}
     *                     when the project declares none
     */
    public record ResolvedCollection(List<Path> ownFiles, DependencySet dependencies, java.util.Set<Path> referenceFiles) {

        public ResolvedCollection(List<Path> ownFiles, DependencySet dependencies) {
            this(ownFiles, dependencies, java.util.Set.of());
        }

        /**
         * Every file the load reads, in order: dependency artifacts (in dependency-NAME order)
         * first, then the project's own files. Equal to {@link #ownFiles()} when nothing is imported.
         */
        public List<Path> files() {
            List<Path> out = new ArrayList<>();
            for (Dependencies.ResolvedDependency d : dependencies.dependencies()) out.add(d.artifactPath());
            out.addAll(ownFiles);
            return out;
        }
    }

    /**
     * {@link #resolveCollection(Path)} plus the project's metadata dependencies (FR-023): the
     * neutral config's {@code dependencies} are read and the committed snapshot is verified against
     * {@code .metaobjects/deps.lock.json}, offline. A project declaring none resolves exactly as
     * {@link #resolveCollection(Path)} does.
     */
    public static ResolvedCollection resolveCollectionWithDependencies(Path root) {
        Path base = root.toAbsolutePath().normalize();
        ResolvedFiles own = resolveCollectionFiles(base);
        return new ResolvedCollection(own.files(), DependencySet.resolve(base), own.reference());
    }

    /**
     * ADR-0058 — the project's physical-naming rules declared in {@code root}'s
     * {@code .metaobjects/config.json}, or {@link PhysicalNaming#DEFAULT} when the file is
     * absent. A caller that resolves a collection for project {@code root} (whether or not
     * the pom names an explicit {@code <sourceDir>}/{@code <sources>}, which only changes
     * where FILES come from — {@code naming} is a project-wide setting) should set this on
     * the loaded root alongside the resolved files, so every resolver downstream of that
     * load reads the one setting.
     */
    public static PhysicalNaming resolvePhysicalNaming(Path root) {
        Path base = root.toAbsolutePath().normalize();
        return NeutralConfig.read(base)
                .map(NeutralConfig::getPhysicalNaming)
                .orElse(PhysicalNaming.DEFAULT);
    }

    /**
     * ADR-0019 Amendment 2 — the wire-format setting declared in {@code root}'s
     * {@code .metaobjects/config.json}, or {@link WireFormat#DEFAULT} when the file is absent.
     * Set on the loaded root beside {@link #resolvePhysicalNaming(Path)}.
     */
    public static WireFormat resolveWireFormat(Path root) {
        Path base = root.toAbsolutePath().normalize();
        return NeutralConfig.read(base)
                .map(NeutralConfig::getWireFormat)
                .orElse(WireFormat.DEFAULT);
    }

    /**
     * ADR-0019 Amendment 2 — the wire-format setting of the {@code .metaobjects/config.json}
     * found by the same walk as {@link #discoverPhysicalNaming(List)}, or empty when there is none.
     */
    public static java.util.Optional<WireFormat> discoverWireFormat(List<java.net.URI> uris) {
        return discoverConfig(uris).map(NeutralConfig::getWireFormat);
    }

    /** The {@code rules} settings of the {@code .metaobjects/config.json} the same walk finds, if any. */
    public static java.util.Optional<RulesSettings> discoverRulesSettings(List<java.net.URI> uris) {
        return discoverConfig(uris).map(NeutralConfig::getRulesSettings);
    }

    /** The {@code api} settings of the {@code .metaobjects/config.json} the same walk finds, if any. */
    public static java.util.Optional<ApiSettings> discoverApiSettings(List<java.net.URI> uris) {
        return discoverConfig(uris).map(NeutralConfig::getApiSettings);
    }

    /** Whether the {@code .metaobjects/config.json} the same walk finds sets {@code tenancy} (ADR-0072). */
    public static boolean discoverTenancySet(List<java.net.URI> uris) {
        return discoverConfig(uris).map(NeutralConfig::isTenancySet).orElse(false);
    }

    /** The enum storage defaults of the {@code .metaobjects/config.json} the same walk finds, if any. */
    public static java.util.Optional<EnumDefaults> discoverEnumDefaults(List<java.net.URI> uris) {
        return discoverConfig(uris).map(NeutralConfig::getEnumDefaults);
    }

    /** The {@code migrate} schema settings from the project config found the same way, if any. */
    public static java.util.Optional<MigrateSettings> discoverMigrateSettings(List<java.net.URI> uris) {
        return discoverConfig(uris).map(NeutralConfig::getMigrateSettings);
    }

    /** The {@code timers} settings from the project config found the same way, if any. */
    public static java.util.Optional<TimersSettings> discoverTimersSettings(List<java.net.URI> uris) {
        return discoverConfig(uris).map(NeutralConfig::getTimersSettings);
    }

    /**
     * ADR-0058 — the physical-naming rules of the {@code .metaobjects/config.json} found by
     * walking up from the first {@code file:} URI (stopping after a directory holding
     * {@code .git}), or empty when there is no {@code file:} URI or no config on the walk.
     * The same walk the Maven plugin does for its source location.
     */
    public static java.util.Optional<PhysicalNaming> discoverPhysicalNaming(List<java.net.URI> uris) {
        return discoverConfig(uris).map(NeutralConfig::getPhysicalNaming);
    }

    /**
     * The {@code .metaobjects/config.json} found by walking up from the first {@code file:} URI
     * (stopping after a directory holding {@code .git}), or empty when there is no {@code file:}
     * URI or no config on the walk.
     */
    public static java.util.Optional<NeutralConfig> discoverConfig(List<java.net.URI> uris) {
        for (java.net.URI uri : uris) {
            if (!"file".equalsIgnoreCase(uri.getScheme())) continue;
            Path location;
            try {
                location = Path.of(uri).toAbsolutePath().normalize();
            } catch (RuntimeException e) {
                return java.util.Optional.empty();
            }
            for (Path dir = location; dir != null; dir = dir.getParent()) {
                java.util.Optional<NeutralConfig> cfg = NeutralConfig.read(dir);
                if (cfg.isPresent()) return cfg;
                if (Files.exists(dir.resolve(".git"))) break;
            }
            return java.util.Optional.empty();
        }
        return java.util.Optional.empty();
    }
}

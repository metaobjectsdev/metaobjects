package com.metaobjects.generator;

import com.metaobjects.MetaDataException;
import com.metaobjects.generator.util.GeneratorUtil;
import com.metaobjects.generator.util.HashManifest;
import com.metaobjects.generator.util.OrphanSweep;
import com.metaobjects.generator.util.OutputPackageCollisions;
import com.metaobjects.generator.util.RouteNaming;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.object.MetaObject;

import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import java.util.function.Supplier;

/**
 * The steps of a Java generation run that span its generators: wiring the suite, the order it
 * runs in, the refusals over the whole model, and where manifest entries are filed.
 *
 * <p>Both Java runners call these, {@code mvn metaobjects:generate} and the {@code cli} jar of
 * {@code codegen-spring}, so one model gives the same output through either.</p>
 */
public final class GeneratorSuite {

    /**
     * Stock Java generators scheduled for removal in Maven 8.5.0 (ADR-0034 Amendment 13), keyed
     * by exact packaged class name so an ejected copy in a project's own package never matches.
     */
    private static final Map<String, String> DEPRECATED_STOCK_GENERATORS = Map.of(
            "com.metaobjects.generator.direct.metadata.html.MetaDataHtmlDocumentationGenerator",
            "html-docs (com.metaobjects.generator.direct.metadata.html.MetaDataHtmlDocumentationGenerator) "
                    + "is deprecated and will be removed in Maven 8.5.0. Use metamodel-docs "
                    + "(com.metaobjects.generator.MetamodelDocsGenerator) instead, or eject it with "
                    + "`mvn metaobjects:eject -Dnames=html-docs` to keep owning it.",
            "com.metaobjects.generator.direct.metadata.ai.MetaDataAIDocumentationGenerator",
            "ai-docs (com.metaobjects.generator.direct.metadata.ai.MetaDataAIDocumentationGenerator) "
                    + "is deprecated and will be removed in Maven 8.5.0. Use metamodel-docs "
                    + "(com.metaobjects.generator.MetamodelDocsGenerator) instead, or eject it with "
                    + "`mvn metaobjects:eject -Dnames=ai-docs` to keep owning it.",
            "com.metaobjects.generator.direct.plantuml.PlantUMLGenerator",
            "plantuml (com.metaobjects.generator.direct.plantuml.PlantUMLGenerator) "
                    + "is deprecated and will be removed in Maven 8.5.0. Use docs-site "
                    + "(com.metaobjects.generator.DocsSiteGenerator) for model diagrams instead "
                    + "(docs-site builds an interactive HTML model explorer and does not write a "
                    + "plain .puml file), or eject plantuml with `mvn metaobjects:eject -Dnames=plantuml` "
                    + "to keep owning it.");

    private GeneratorSuite() {
    }

    /**
     * One warning line per retiring stock Java generator in {@code classnames}, in declaration
     * order (deduplicated so a generator configured more than once in a run warns once). Matches
     * exact packaged class names only: an ejected copy lives in the project's own package and
     * never warns.
     */
    public static List<String> deprecationWarnings(List<String> classnames) {
        if (classnames == null || classnames.isEmpty()) return List.of();
        Set<String> seen = new LinkedHashSet<>();
        List<String> warnings = new ArrayList<>();
        for (String classname : classnames) {
            if (classname == null) continue;
            String warning = DEPRECATED_STOCK_GENERATORS.get(classname);
            if (warning != null && seen.add(classname)) {
                warnings.add(warning);
            }
        }
        return warnings;
    }

    /**
     * Hand each generator its args, then hand every {@link RunAware} generator the suite.
     *
     * <p>NO MAGIC STRINGS: {@code useNames} is derived from the SUITE. A generator that
     * references {@code <Entity>Names} in a run with no names generator emits code referencing
     * a type nothing generated; the suite is the one place that knows whether one runs. An
     * explicit {@code useNames} arg still wins ({@link EmitsPhysicalNameConstants#deriveUseNames}).
     * A generator whose output depends on its siblings (the routes generator mounts a report's
     * {@code ?format} branch only beside a report-export generator) is handed the suite.</p>
     *
     * @param generators the built generators, in declaration order
     * @param argsByGenerator each generator's args, in the same order
     */
    public static void wire(List<Generator> generators, List<Map<String, String>> argsByGenerator) {
        for (int i = 0; i < generators.size(); i++) {
            generators.get(i).setArgs(EmitsPhysicalNameConstants.deriveUseNames(argsByGenerator.get(i), generators));
        }
        List<Generator> run = Collections.unmodifiableList(generators);
        for (Generator impl : generators) {
            if (impl instanceof RunAware) ((RunAware) impl).setRun(run);
        }
    }

    /** The order a run executes {@code generators} in, as indices: declaration order, with every
     *  generator that reads the run's output ({@link Generator#readsRunOutput}) after every other. */
    public static List<Integer> runOrder(List<Generator> generators) {
        List<Integer> order = new ArrayList<>();
        for (int i = 0; i < generators.size(); i++) if (!generators.get(i).readsRunOutput()) order.add(i);
        for (int i = 0; i < generators.size(); i++) if (generators.get(i).readsRunOutput()) order.add(i);
        return order;
    }

    /**
     * The refusals over the whole own object set that no single generator can make: two metadata
     * packages generating into one output directory (#546, ERR_NAME_COLLISION) and two objects
     * claiming one REST collection (ERR_COLLECTION_NAME_COLLISION). Run before any generator.
     */
    public static void refuseModelCollisions(MetaDataLoader loader) {
        // FR-023: an object a dependency owns gets no route here, so it cannot collide with one.
        List<MetaObject> own = GeneratorUtil.ownMetaObjects(loader);
        OutputPackageCollisions.assertDistinct(own);
        RouteNaming.assertNoCollectionNameCollisions(own);
    }

    /** Who emitted a path first, and the hash of what it emitted there. */
    public record Emission(HashManifest.Owner owner, String hash) {}

    /**
     * Refuse two generator/output-dir pairs emitting one path with different content: the output
     * would depend on which ran last. Byte-identical re-emission is one file.
     *
     * @param emissions what a run emitted ({@code GeneratedFileWriter.Run#emissions()})
     * @param emittedBy the first emitter of every path so far, added to here
     * @param runner    how the refusal names the runner
     */
    public static void refuseSharedPaths(Map<Path, Map<HashManifest.Owner, String>> emissions,
                                         Map<Path, Emission> emittedBy, String runner) {
        List<String> shared = new ArrayList<>();
        for (Path path : new TreeSet<>(emissions.keySet())) {
            for (Map.Entry<HashManifest.Owner, String> e : emissions.get(path).entrySet()) {
                Emission previous = emittedBy.putIfAbsent(path, new Emission(e.getKey(), e.getValue()));
                if (previous != null && !previous.owner().equals(e.getKey()) && !previous.hash().equals(e.getValue())) {
                    shared.add(path + " ('" + previous.owner() + "' and '" + e.getKey() + "')");
                }
            }
        }
        if (!shared.isEmpty()) {
            throw new MetaDataException("Two generators of " + runner + " emitted the same "
                    + "file with different content, so each would overwrite the other's output: "
                    + String.join(", ", shared) + ". Configure only one generator to emit it, in one output "
                    + "directory.");
        }
    }

    /** Where manifest entries are filed (ADR-0064 Amendment 1): the loaded model's root-level
     *  objects, by name and package. {@code null} for no loader. */
    public static HashManifest.Placement placementOf(MetaDataLoader loader) {
        if (loader == null) return null;
        List<HashManifest.ModelObject> objects = new ArrayList<>();
        for (MetaObject child : loader.getRoot().getChildren(MetaObject.class, false)) {
            // getName() is package-qualified ("pkg::Name"); placement matches the bare name.
            String name = child.getName() == null ? "" : child.getName();
            objects.add(new HashManifest.ModelObject(name.substring(name.lastIndexOf("::") + 2), child.getPackage()));
        }
        return new HashManifest.Placement(objects);
    }

    /**
     * The committed files a run lists beside its own: every manifest entry its orphan sweep leaves
     * alone ({@link OrphanSweep#isCandidate}), such as another execution's, or every entry when
     * {@code narrowed}, since a narrowed run sweeps nothing.
     *
     * @param runOwners  the owner of every generator in the run
     * @param runDirs    every output directory of the run, absolute and normalized
     * @param configured the owners the project configures anywhere ({@code null}: unknown)
     */
    public static Map<String, HashManifest.Provenance> committedFilesBeside(
            Path genStateDir, Path projectRoot, boolean narrowed, Set<HashManifest.Owner> runOwners,
            List<Path> runDirs, Supplier<Set<HashManifest.Owner>> configured) {
        Map<String, HashManifest.Provenance> provenance = HashManifest.loadProvenance(genStateDir);
        if (narrowed) return provenance;
        Map<String, HashManifest.Owner> owners = HashManifest.loadOwners(genStateDir);
        Path root = projectRoot.toAbsolutePath().normalize();
        Map<String, HashManifest.Provenance> out = new LinkedHashMap<>();
        for (Map.Entry<String, HashManifest.Provenance> e : provenance.entrySet()) {
            Path file = root.resolve(e.getKey()).normalize();
            boolean inRunDir = runDirs.stream().anyMatch(file::startsWith);
            if (!OrphanSweep.isCandidate(owners.get(e.getKey()), inRunDir, runOwners, configured)) {
                out.put(e.getKey(), e.getValue());
            }
        }
        return out;
    }
}

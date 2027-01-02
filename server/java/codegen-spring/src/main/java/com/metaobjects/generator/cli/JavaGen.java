package com.metaobjects.generator.cli;

import com.metaobjects.MetaDataException;
import com.metaobjects.config.DependencySet;
import com.metaobjects.config.NeutralConfig;
import com.metaobjects.config.ProjectSettings;
import com.metaobjects.generator.DocsSiteGenerator;
import com.metaobjects.generator.Generator;
import com.metaobjects.generator.GeneratorBase;
import com.metaobjects.generator.GeneratorRegistry;
import com.metaobjects.generator.GeneratorRequires;
import com.metaobjects.generator.GeneratorSuite;
import com.metaobjects.generator.ProjectClassLoaderAware;
import com.metaobjects.generator.util.GeneratedFileWriter;
import com.metaobjects.generator.util.HashManifest;
import com.metaobjects.generator.util.OrphanSweep;
import com.metaobjects.generator.util.PortGaps;
import com.metaobjects.loader.LoaderOptions;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.loader.LoaderConfigurationBuilder;
import com.metaobjects.loader.LoaderConfigurationConstants;
import com.metaobjects.object.MetaObject;
import com.metaobjects.registry.RegistryBootstrap;

import java.io.File;
import java.io.PrintStream;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * The Java generators without Maven: {@code java -jar metaobjects-codegen-spring-<v>-cli.jar gen ...}.
 *
 * <p>It runs the same generators as {@code mvn metaobjects:generate}, through the same suite wiring,
 * {@code requires} check, model refusals, syntax check and codegen hash manifest
 * ({@link GeneratorSuite}, {@link GeneratorRequires}, {@link ProjectSettings}), so one model gives the
 * same files either way. It reads a model file (what {@code meta export} writes) rather than a source
 * tree, and the project's {@code .metaobjects/config.json} for the settings that change output.</p>
 *
 * <p>Exit codes: 0 success, 1 a model or generation error, 2 bad usage.</p>
 */
public final class JavaGen {

    /** Who refuses, as the manifest notices and refusals name the runner. */
    static final String OWNER = "metaobjects-codegen-spring cli";

    static final int OK = 0;
    static final int FAILED = 1;
    static final int USAGE = 2;

    /** The usage text, kept as a resource so its layout is plain text. */
    private static final String USAGE_TEXT = readUsage();

    private static String readUsage() {
        try (java.io.InputStream in = JavaGen.class.getResourceAsStream("usage.txt")) {
            if (in == null) throw new IllegalStateException("usage.txt is missing from the jar");
            return new String(in.readAllBytes(), java.nio.charset.StandardCharsets.UTF_8).stripTrailing();
        } catch (java.io.IOException e) {
            throw new java.io.UncheckedIOException(e);
        }
    }

    private final PrintStream out;
    private final PrintStream err;

    JavaGen(PrintStream out, PrintStream err) {
        this.out = out;
        this.err = err;
    }

    public static void main(String[] args) {
        // Generators log through SLF4J; on the command line only warnings belong on the console.
        if (System.getProperty("logback.configurationFile") == null) {
            System.setProperty("logback.configurationFile", "com/metaobjects/generator/cli/logback-cli.xml");
        }
        System.exit(run(args, System.out, System.err));
    }

    /** Run one command; returns the exit code. In-process entry point for tests. */
    public static int run(String[] args, PrintStream out, PrintStream err) {
        return new JavaGen(out, err).run(args);
    }

    /** A usage error: exit 2 with the message and the usage text. */
    static final class UsageException extends RuntimeException {
        /** False when the message already says what to do instead. */
        final boolean showUsage;

        UsageException(String message) {
            this(message, true);
        }

        private UsageException(String message, boolean showUsage) {
            super(message);
            this.showUsage = showUsage;
        }

        /** What only another language has is told by its own text, else {@code otherwise}. */
        static UsageException missing(String elsewhere, String otherwise) {
            return elsewhere == null ? new UsageException(otherwise) : new UsageException(elsewhere, false);
        }
    }

    int run(String[] args) {
        try {
            if (args.length == 0) throw new UsageException("no command");
            switch (args[0]) {
                case "--list":
                case "list":
                    list();
                    return OK;
                case "--help":
                case "-h":
                case "help":
                    out.println(USAGE_TEXT);
                    return OK;
                case "gen":
                    return gen(Options.parse(args));
                default:
                    throw UsageException.missing(PortGaps.JAVA.command(args[0]), "unknown command '" + args[0] + "'");
            }
        } catch (UsageException e) {
            err.println("error: " + e.getMessage());
            if (e.showUsage) {
                err.println();
                err.println(USAGE_TEXT);
            }
            return USAGE;
        } catch (MetaDataException | IllegalArgumentException | IllegalStateException e) {
            err.println("error: " + e.getMessage());
            return FAILED;
        }
    }

    private void list() {
        for (GeneratorRegistry.GeneratorInfo info : GeneratorRegistry.list().values()) {
            String classFile = info.classname().replace('.', '/') + ".class";
            if (JavaGen.class.getClassLoader().getResource(classFile) == null) continue;
            String needs = info.requires().isEmpty() ? ""
                    : " (needs " + String.join(", ", info.requires()) + ")";
            out.println(String.format("%-26s %s%s", info.stableName(), info.description(), needs));
        }
    }

    // ---------------------------------------------------------------------------------------
    // Options

    /** The parsed {@code gen} options. */
    static final class Options {
        final List<Path> models = new ArrayList<>();
        final List<String> generators = new ArrayList<>();
        Path project = Path.of(".");
        String outDir;
        final Map<String, String> globalArgs = new LinkedHashMap<>();
        /** Per-generator args, keyed by the name the generator was given in {@code --generators}. */
        final Map<String, Map<String, String>> generatorArgs = new LinkedHashMap<>();
        List<String> entities;
        boolean allowUnmetRequires;
        boolean lax;

        static Options parse(String[] args) {
            Options o = new Options();
            List<String> rawModels = new ArrayList<>();
            List<String> rawArgs = new ArrayList<>();
            for (int i = 1; i < args.length; i++) {
                String a = args[i];
                switch (a) {
                    case "--model" -> rawModels.addAll(csv(value(args, ++i, a)));
                    case "--generators" -> o.generators.addAll(csv(value(args, ++i, a)));
                    case "--project" -> o.project = Path.of(value(args, ++i, a));
                    case "--out" -> o.outDir = value(args, ++i, a);
                    case "--arg" -> rawArgs.add(value(args, ++i, a));
                    case "--entities" -> {
                        o.entities = csv(value(args, ++i, a));
                        if (o.entities.isEmpty()) throw new UsageException("--entities names no object");
                    }
                    case "--allow-unmet-requires" -> o.allowUnmetRequires = true;
                    case "--lax" -> o.lax = true;
                    default -> throw new UsageException("unknown option '" + a + "'");
                }
            }
            if (rawModels.isEmpty()) throw new UsageException("gen needs --model");
            if (o.generators.isEmpty()) throw new UsageException("gen needs --generators");
            o.project = o.project.toAbsolutePath().normalize();
            for (String m : rawModels) o.models.add(o.project.resolve(m).normalize());
            for (String raw : rawArgs) o.addArg(raw);
            return o;
        }

        private void addArg(String raw) {
            int eq = raw.indexOf('=');
            if (eq <= 0) throw new UsageException("--arg needs key=value, got '" + raw + "'");
            String key = raw.substring(0, eq);
            String value = raw.substring(eq + 1);
            // name.key: a generator's own arg when `name` is one of --generators, as given there.
            int dot = key.indexOf('.');
            if (dot > 0) {
                String target = key.substring(0, dot);
                for (String g : generators) {
                    if (g.equals(target) || (g.contains(".") && key.startsWith(g + "."))) {
                        generatorArgs.computeIfAbsent(g, k -> new LinkedHashMap<>())
                                .put(key.substring(g.length() + 1), value);
                        return;
                    }
                }
            }
            globalArgs.put(key, value);
        }

        private static String value(String[] args, int i, String flag) {
            if (i >= args.length || args[i].startsWith("--")) throw new UsageException(flag + " needs a value");
            return args[i];
        }

        private static List<String> csv(String value) {
            List<String> out = new ArrayList<>();
            for (String part : value.split(",")) {
                String p = part.trim();
                if (!p.isEmpty() && !out.contains(p)) out.add(p);
            }
            return out;
        }
    }

    // ---------------------------------------------------------------------------------------
    // gen

    private int gen(Options o) {
        List<String> classnames = new ArrayList<>();
        for (String g : o.generators) classnames.add(classnameOf(g));

        RegistryBootstrap.warmUpDefaults();
        MetaDataLoader loader = load(o);
        for (String line : PortGaps.JAVA.wordWarnings(loader)) err.println("warning: " + line);
        for (String line : GeneratorSuite.deprecationWarnings(classnames)) err.println("warning: " + line);

        // The generators, built and argued as the plugin builds a <generators> list.
        ClassLoader classLoader = JavaGen.class.getClassLoader();
        List<Generator> generators = new ArrayList<>();
        List<Map<String, String>> argsByGenerator = new ArrayList<>();
        for (int i = 0; i < classnames.size(); i++) {
            generators.add(instantiate(classnames.get(i), classLoader));
            argsByGenerator.add(argsFor(o, o.generators.get(i)));
        }
        GeneratorSuite.wire(generators, argsByGenerator);

        GeneratorRequires requires = requires();
        boolean guardRequired = loader.getRoot().getApiSettings().isGuardRequired();
        List<String> unmet = requires.unmet(classnames, Map.of(), guardRequired, "--generators");
        if (!unmet.isEmpty()) {
            if (!o.allowUnmetRequires) {
                for (String line : unmet) err.println("error: " + line);
                err.println("Add each to --generators. If you supply those files another way, pass "
                        + "--allow-unmet-requires.");
                return FAILED;
            }
            for (String line : unmet) err.println("warning: " + line);
        }

        GeneratorSuite.refuseModelCollisions(loader);

        if (o.entities != null) {
            refuseUnknownEntities(loader, o.entities);
            for (Generator gen : generators) {
                if (gen instanceof GeneratorBase base) {
                    base.setEntities(o.entities);
                } else {
                    err.println("warning: " + gen.getClass().getName()
                            + " cannot narrow to --entities; it renders every object.");
                }
            }
        }

        Path projectRoot = o.project;
        Path genStateDir = projectRoot.resolve(".metaobjects").resolve(".gen-state");
        boolean narrowed = o.entities != null;

        List<HashManifest.Owner> owners = new ArrayList<>();
        Set<HashManifest.Owner> runOwners = new HashSet<>();
        List<Path> runDirs = new ArrayList<>();
        for (int i = 0; i < generators.size(); i++) {
            String dir = argsByGenerator.get(i).get(GeneratorBase.ARG_OUTPUTDIR);
            Path abs = Path.of(dir).toAbsolutePath().normalize();
            HashManifest.Owner owner = new HashManifest.Owner(requires.registryId(classnames.get(i)),
                    relativeTo(projectRoot, abs));
            owners.add(owner);
            runOwners.add(owner);
            if (!runDirs.contains(abs)) runDirs.add(abs);
        }

        try (GeneratedFileWriter.Run run = GeneratedFileWriter.beginRun()) {
            run.readModelText(loader.getRoot());
            run.configureManifest(genStateDir, projectRoot);
            run.placeBy(GeneratorSuite.placementOf(loader));
            // What this project configures beyond this run is unknown here, so the run judges
            // only its own entries: everything else in the manifest is carried as it stands.
            run.carryCommittedFiles(GeneratorSuite.committedFilesBeside(
                    genStateDir, projectRoot, narrowed, runOwners, runDirs, () -> null));

            for (int i : GeneratorSuite.runOrder(generators)) {
                Generator gen = generators.get(i);
                run.attributeTo(gen.getClass().getSimpleName(), GeneratedFileWriter.HAND_EDITS_KEEP,
                        owners.get(i), requires.generatorName(classnames.get(i)));
                gen.execute(loader);
            }

            // ERR_GEN_SYNTAX: a file that did not parse was never written; refuse before the manifest is.
            run.assertSyntaxClean();
            run.flush();
            GeneratorSuite.refuseSharedPaths(run.emissions(), new HashMap<>(), OWNER);

            // As in the plugin, a refused file (edited by hand, or never generated) is a warning
            // naming the file, and never a failed run.
            if (!narrowed) {
                List<OrphanSweep.Entry> dirs = new ArrayList<>();
                for (Path d : runDirs) dirs.add(new OrphanSweep.Entry(d, d + File.separator, false));
                OrphanSweep.Result swept = OrphanSweep.sweep(genStateDir, projectRoot, dirs,
                        run.emittedPaths(), runOwners, () -> null, run.placement());
                for (String path : swept.removed) out.println("removed " + path + " (no longer generated)");
                if (!swept.refused.isEmpty()) {
                    err.println("warning: " + OrphanSweep.refusedMessage(swept.refused, OWNER, loader.getRoot()));
                }
            }

            out.println(run.emittedPaths().size() + " generated file(s) from "
                    + String.join(", ", o.generators) + " (a file whose bytes did not change is not rewritten)");
            return OK;
        }
    }

    /** The loaded model: strict, the given files only. A {@code meta export} file already holds
     *  the project's libraries and dependency nodes, so none are added here. */
    private MetaDataLoader load(Options o) {
        List<String> sources = new ArrayList<>();
        for (Path m : o.models) {
            if (!m.toFile().isFile()) throw new MetaDataException("model file not found: " + m);
            // An explicit model:file: source: a bare path containing a colon would be read as a URI.
            sources.add("model:file:" + m.toString().replace(File.separatorChar, '/'));
        }
        MetaDataLoader loader = new MetaDataLoader(LoaderOptions.create(false, false, !o.lax),
                MetaDataLoader.SUBTYPE_MANUAL, "metaobjects-cli");
        loader.getTypeRegistry().getRegisteredTypes();
        Map<String, String> loaderArgs = new HashMap<>();
        loaderArgs.put(LoaderConfigurationConstants.ARG_STRICT, Boolean.toString(!o.lax));
        loader.configure(new LoaderConfigurationBuilder()
                .classLoader(JavaGen.class.getClassLoader())
                .sources(sources)
                .dependencies(DependencySet.EMPTY)
                .arguments(loaderArgs)
                .build());

        List<MetaDataException> errors = loader.getErrors();
        if (errors != null && !errors.isEmpty()) {
            for (MetaDataException e : errors) err.println("error: " + e.getMessage());
            throw new MetaDataException("loading the model failed (" + errors.size() + " error(s), above)");
        }
        ProjectSettings.apply(loader.getRoot(), NeutralConfig.read(o.project));
        return loader;
    }

    /** The class a {@code --generators} entry names: a registry stable name, or a class name. */
    private static String classnameOf(String name) {
        GeneratorRegistry.GeneratorInfo info = GeneratorRegistry.get(name);
        if (info != null) return info.classname();
        if (name.contains(".")) return name;
        throw UsageException.missing(PortGaps.JAVA.generator(name), "unknown generator '" + name + "' (see --list)");
    }

    private static Generator instantiate(String classname, ClassLoader classLoader) {
        try {
            Generator impl = (Generator) classLoader.loadClass(classname).getDeclaredConstructor().newInstance();
            if (impl instanceof ProjectClassLoaderAware aware) aware.setProjectClassLoader(classLoader);
            return impl;
        } catch (ClassNotFoundException e) {
            throw new UsageException("generator class not found: " + classname);
        } catch (ReflectiveOperationException | ClassCastException e) {
            throw new MetaDataException("cannot construct generator " + classname + ": " + e);
        }
    }

    /** A generator's args: the global args, its own over them, {@code outputDir} defaulted, and
     *  every path arg resolved against the project directory. */
    private static Map<String, String> argsFor(Options o, String name) {
        Map<String, String> args = new LinkedHashMap<>(o.globalArgs);
        Map<String, String> own = o.generatorArgs.get(name);
        if (own != null) args.putAll(own);
        if (o.outDir != null) args.putIfAbsent(GeneratorBase.ARG_OUTPUTDIR, o.outDir);
        args.putIfAbsent(GeneratorBase.ARG_OUTPUTDIR, "src/main/java");
        // The project directory, as the plugin defaults it to the module: docs-site resolves its
        // project-relative inputs against it.
        args.putIfAbsent(DocsSiteGenerator.ARG_PROJECT_ROOT, o.project.toString());
        for (String key : PathArgs.SINGLE) {
            String v = args.get(key);
            if (v != null && !v.isEmpty()) args.put(key, o.project.resolve(v).normalize().toString());
        }
        for (String key : PathArgs.LISTS) {
            String v = args.get(key);
            if (v == null || v.isBlank()) continue;
            List<String> resolved = new ArrayList<>();
            for (String part : v.split(",")) {
                String p = part.trim();
                if (!p.isEmpty()) resolved.add(o.project.resolve(p).normalize().toString());
            }
            args.put(key, String.join(",", resolved));
        }
        return args;
    }

    /** The Java generators this jar can run, for the requires check and manifest names. */
    private static GeneratorRequires requires() {
        List<GeneratorRequires.Entry> known = new ArrayList<>();
        for (GeneratorRegistry.GeneratorInfo info : GeneratorRegistry.list().values()) {
            known.add(new GeneratorRequires.Entry("java", info.stableName(), info.classname(), info.requires()));
        }
        return new GeneratorRequires(known);
    }

    private static void refuseUnknownEntities(MetaDataLoader loader, List<String> names) {
        Set<String> known = new HashSet<>();
        for (MetaObject o : loader.getMetaObjects()) known.add(o.getShortName());
        List<String> unknown = new ArrayList<>();
        for (String name : names) if (!known.contains(name)) unknown.add("'" + name + "'");
        if (!unknown.isEmpty()) {
            throw new MetaDataException("--entities names " + String.join(", ", unknown)
                    + ", which matches no object in the model.");
        }
    }

    /** {@code dir} as a manifest owner names it: relative to the project when inside it. */
    private static String relativeTo(Path projectRoot, Path dir) {
        String shown = dir.startsWith(projectRoot) ? projectRoot.relativize(dir).toString() : dir.toString();
        return shown.replace(File.separatorChar, '/');
    }
}

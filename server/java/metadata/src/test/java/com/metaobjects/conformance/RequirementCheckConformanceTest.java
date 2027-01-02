package com.metaobjects.conformance;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.metaobjects.MetaData;
import com.metaobjects.MetaRoot;
import com.metaobjects.attr.IntAttribute;
import com.metaobjects.attr.StringAttribute;
import com.metaobjects.config.DependencySet;
import com.metaobjects.config.NeutralConfig;
import com.metaobjects.config.RulesSettings;
import com.metaobjects.library.LibrarySources;
import com.metaobjects.loader.DirectorySource;
import com.metaobjects.loader.LoaderOptions;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.loader.MetaDataSource;
import com.metaobjects.registry.AttrRefs;
import com.metaobjects.registry.MetaDataRegistry;
import com.metaobjects.registry.MetaDataTypeProvider;
import com.metaobjects.requirement.ArchitecturalRequirement;
import com.metaobjects.requirement.FunctionalRequirement;
import com.metaobjects.requirement.MetaRequirement;
import com.metaobjects.requirement.RequirementCheck;
import com.metaobjects.requirement.RequirementResults;
import com.metaobjects.validation.ReferenceFacet;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.junit.runners.Parameterized;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collection;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Stream;
import com.metaobjects.testsupport.Proof;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

/**
 * Cross-port requirement-check conformance corpus — {@code fixtures/requirement-check-conformance/}.
 * See that directory's README.md for the fixture format and the three runner steps: load
 * {@code input/} STRICT, in file-name order, beside the libraries {@code options.json}
 * names; run the gate with no scope predicate and no forced coverage answer; compare the
 * diagnostics (an unordered multiset) and the summary with {@code expected.json}.
 *
 * <p>Mirrors the TypeScript reference ({@code requirement-check-conformance.test.ts}). A
 * mismatch here is a bug in THIS port's gate, never in the fixture.</p>
 */
@RunWith(Parameterized.class)
public class RequirementCheckConformanceTest {

    private static final Path CORPUS = CorpusRoot.locate().resolveSibling("requirement-check-conformance");

    /** The whole of {@code options.json}: a key outside this list is refused, not ignored. */
    private static final List<String> OPTION_KEYS = List.of(
        "libraries", "providers", "requireImplementers", "results", "requireVerified", "verify", "imported");

    /** A case whose {@code input/} must be, file for file, another case's. */
    private static final Map<String, String> SAME_INPUT_AS = Map.of(
        "require-implementers", "nothing-implements-subtree",
        "results-require-verified", "results-failed-skipped-missing",
        "results-verified-config-required", "results-failed-skipped-missing",
        "level-one-exact", "level-one-too-many");

    public static final class EstateNode extends MetaData {
        public EstateNode(String type, String subType, String name) {
            super(type, subType, name);
        }
    }

    private static final MetaDataTypeProvider ESTATE_LINKS_PROVIDER = new MetaDataTypeProvider() {
        @Override public String getProviderId() { return "estate-links"; }
        @Override public String[] getDependencies() { return new String[]{"core-types", "requirement-types"}; }
        @Override public void registerTypes(MetaDataRegistry registry) {
            registry.registerType(EstateNode.class, def -> {
                def.type("constant").subType("int")
                    .description("Test-only integer constant node.")
                    .optionalChild("attr", "*", "*");
                def.requiredAttributeWithConstraints("literal")
                    .ofType(IntAttribute.SUBTYPE_INT).asSingle();
            });
            registry.registerType(EstateNode.class, def -> {
                def.type("tool").subType("command")
                    .description("Test-only tool node that links onto requirements.")
                    .optionalChild("attr", "*", "*");
                def.optionalAttributeWithConstraints("claims")
                    .ofType(StringAttribute.SUBTYPE_STRING).asArray();
                AttrRefs.give(def, "claims", new ReferenceFacet(List.of(MetaRequirement.TYPE_REQUIREMENT), null, false, false, null, null));
            });
            registry.extendStructuralChild("metadata", "root", "constant", "*");
            registry.extendStructuralChild("metadata", "root", "tool", "*");
            for (Class<? extends MetaRequirement> reqClass : List.of(FunctionalRequirement.class, ArchitecturalRequirement.class)) {
                registry.extendType(reqClass, def -> {
                    def.optionalAttributeWithConstraints("dependsOnValue")
                        .ofType(StringAttribute.SUBTYPE_STRING).asArray();
                    AttrRefs.give(def, "dependsOnValue", new ReferenceFacet(List.of("constant"), null, false, false, null, null));
                    def.optionalAttributeWithConstraints("relatesTo")
                        .ofType(StringAttribute.SUBTYPE_STRING).asSingle();
                    AttrRefs.give(def, "relatesTo", new ReferenceFacet(List.of(MetaRequirement.TYPE_REQUIREMENT), null, false, false, null, null));
                });
            }
        }
        @Override public String getDescription() { return "Test-only estate links provider for requirement-check conformance."; }
    };

    private static final Map<String, MetaDataTypeProvider> NAMED_PROVIDERS = Map.of(
        "estate-links", ESTATE_LINKS_PROVIDER
    );

    private static final Pattern DOCUMENTED_CASE = Pattern.compile("^\\| `([^`]+)` \\|", Pattern.MULTILINE);

    @Parameterized.Parameters(name = "{0}")
    public static Collection<Object[]> fixtures() throws IOException {
        List<Object[]> params = new ArrayList<>();
        for (String name : caseNames()) params.add(new Object[]{name});
        return params;
    }

    private static List<String> caseNames() throws IOException {
        try (Stream<Path> dirs = Files.list(CORPUS)) {
            return dirs.filter(Files::isDirectory).map(d -> d.getFileName().toString()).sorted().toList();
        }
    }

    private final String name;

    public RequirementCheckConformanceTest(String name) {
        this.name = name;
    }

    @Test
    public void everyCaseOnDiskIsDocumentedInTheReadmeAndNothingElseIs() throws IOException {
        String readme = Files.readString(CORPUS.resolve("README.md"), StandardCharsets.UTF_8);
        String section = readme.substring(readme.indexOf("\n## Cases\n"));
        int next = section.indexOf("\n## ", 1);
        if (next > 0) section = section.substring(0, next);
        List<String> documented = new ArrayList<>();
        Matcher m = DOCUMENTED_CASE.matcher(section);
        while (m.find()) documented.add(m.group(1));
        documented.sort(Comparator.naturalOrder());
        assertEquals(caseNames(), documented);
    }

    @Test
    public void fixture() throws IOException {
        Path dir = CORPUS.resolve(name);
        Path expectedFile = dir.resolve("expected.json");
        assertTrue(name + ": no expected.json", Files.isRegularFile(expectedFile));
        JsonObject expected = JsonParser.parseString(Files.readString(expectedFile, StandardCharsets.UTF_8)).getAsJsonObject();

        List<String> libraries = new ArrayList<>();
        List<String> providerIds = new ArrayList<>();
        List<String> resultFiles = new ArrayList<>();
        List<String> imported = new ArrayList<>();
        boolean requireImplementers = false;
        boolean requireVerified = false;
        RulesSettings settings = RulesSettings.DEFAULT;
        Path optionsFile = dir.resolve("options.json");
        if (Files.isRegularFile(optionsFile)) {
            JsonObject options = JsonParser.parseString(Files.readString(optionsFile, StandardCharsets.UTF_8)).getAsJsonObject();
            for (String key : options.keySet()) {
                assertTrue(optionsFile + ": unknown option " + key, OPTION_KEYS.contains(key));
            }
            if (options.has("libraries")) {
                for (JsonElement l : options.getAsJsonArray("libraries")) libraries.add(l.getAsString());
            }
            if (options.has("providers")) {
                for (JsonElement p : options.getAsJsonArray("providers")) providerIds.add(p.getAsString());
            }
            if (options.has("results")) {
                for (JsonElement r : options.getAsJsonArray("results")) resultFiles.add(r.getAsString());
            }
            if (options.has("imported")) {
                for (JsonElement p : options.getAsJsonArray("imported")) imported.add(p.getAsString());
            }
            if (options.has("requireImplementers")) {
                assertTrue(optionsFile + ": 'requireImplementers' must be a boolean",
                    options.get("requireImplementers").getAsJsonPrimitive().isBoolean());
                requireImplementers = options.get("requireImplementers").getAsBoolean();
            }
            if (options.has("requireVerified")) {
                assertTrue(optionsFile + ": 'requireVerified' must be a boolean",
                    options.get("requireVerified").getAsJsonPrimitive().isBoolean());
                requireVerified = options.get("requireVerified").getAsBoolean();
            }
            if (options.has("verify")) {
                // The verify block exactly as a project writes it, through the port's own config reader.
                JsonObject cfg = new JsonObject();
                cfg.addProperty("schema_version", 1);
                cfg.add("verify", options.get("verify"));
                settings = NeutralConfig.parse(cfg.toString(), optionsFile.toString()).getRulesSettings();
            }
        }

        String twin = SAME_INPUT_AS.get(name);
        if (twin != null) assertEquals(name, inputFiles(twin), inputFiles(name));

        // Step 1: STRICT, libraries first and then input/ in file-name order, one batch.
        LoaderOptions loaderOpts = LoaderOptions.create(false, false, true);
        if (!providerIds.isEmpty()) {
            List<MetaDataTypeProvider> extra = new ArrayList<>();
            for (String pid : providerIds) {
                MetaDataTypeProvider p = NAMED_PROVIDERS.get(pid);
                assertTrue(optionsFile + ": unknown provider " + pid, p != null);
                extra.add(p);
            }
            loaderOpts.setProviders(extra);
        }
        MetaDataLoader loader = new MetaDataLoader(loaderOpts,
            MetaDataLoader.SUBTYPE_MANUAL, "requirement_check_" + name.replace('-', '_'));
        loader.init();
        List<MetaDataSource> sources = new ArrayList<>(LibrarySources.librarySources(libraries));
        sources.addAll(new DirectorySource(dir.resolve("input"), new DirectorySource.Options()).expandToList());
        loader.load(sources);
        assertTrue(name + ": expected a clean strict load, got: " + loader.getErrors(), loader.getErrors().isEmpty());

        // Step 2: no scope predicate, no forced coverage answer.
        MetaRoot root = loader.getRoot();
        // `imported` packages are a dependency's, and the project inherits their requirements.
        if (!imported.isEmpty()) {
            root.setDependencySet(DependencySet.ofImportedPackages(Set.copyOf(imported),
                imported.stream().map(p -> p + "::**").toList()));
        }
        Map<String, RequirementResults.Outcome> testResults = resultFiles.isEmpty()
            ? null
            : RequirementResults.readJUnitResults(resultFiles, dir);
        boolean effectiveRequireVerified = requireVerified
            || settings.requirementsVerified() == RulesSettings.RequirementsVerified.REQUIRED;
        RequirementCheck.Scan scan = RequirementCheck.scan(root, RequirementCheck.Options.of(
            settings, requireImplementers, testResults, effectiveRequireVerified));

        // Step 3: compare.
        assertEquals(name, multiset(expected.getAsJsonArray("diagnostics")), actualRows(RequirementCheck.check(root, scan)));
        assertEquals(name, expectedSummary(expected.get("summary")), actualSummary(RequirementCheck.summarise(root, scan)));
        Proof.proveFile(dir);
    }

    private static Map<String, String> inputFiles(String caseName) throws IOException {
        Map<String, String> out = new TreeMap<>();
        try (Stream<Path> files = Files.list(CORPUS.resolve(caseName).resolve("input"))) {
            for (Path f : files.toList()) out.put(f.getFileName().toString(), Files.readString(f, StandardCharsets.UTF_8));
        }
        return out;
    }

    /** A row is {@code severity | code | path | message}; an absent path compares as the empty string. */
    private static List<String> multiset(JsonArray diagnostics) {
        List<String> rows = new ArrayList<>();
        for (JsonElement e : diagnostics) {
            JsonObject d = e.getAsJsonObject();
            rows.add(row(d.get("severity").getAsString(), d.get("code").getAsString(),
                d.has("path") ? d.get("path").getAsString() : "", d.get("message").getAsString()));
        }
        rows.sort(Comparator.naturalOrder());
        return rows;
    }

    private static List<String> actualRows(List<RequirementCheck.Diagnostic> diagnostics) {
        List<String> rows = new ArrayList<>();
        for (RequirementCheck.Diagnostic d : diagnostics) {
            rows.add(row(d.severity().name().toLowerCase(java.util.Locale.ROOT), d.code(),
                d.path() == null ? "" : d.path(), d.message()));
        }
        rows.sort(Comparator.naturalOrder());
        return rows;
    }

    private static String row(String severity, String code, String path, String message) {
        return severity + " | " + code + " | " + path + " | " + message;
    }

    /** The summary as a key-sorted {@code key=value} list; {@code null} for no requirement. */
    private static List<String> expectedSummary(JsonElement summary) {
        if (summary == null || summary.isJsonNull()) return null;
        JsonObject s = summary.getAsJsonObject();
        List<String> out = new ArrayList<>();
        for (String key : s.keySet()) {
            if (key.equals("byStatus")) {
                for (Map.Entry<String, JsonElement> e : s.getAsJsonObject("byStatus").entrySet()) {
                    out.add("byStatus." + e.getKey() + "=" + e.getValue().getAsInt());
                }
            } else if (s.get(key).getAsJsonPrimitive().isBoolean()) {
                out.add(key + "=" + s.get(key).getAsBoolean());
            } else {
                out.add(key + "=" + s.get(key).getAsInt());
            }
        }
        out.sort(Comparator.naturalOrder());
        return out;
    }

    private static List<String> actualSummary(RequirementCheck.Summary s) {
        if (s == null) return null;
        List<String> out = new ArrayList<>(Arrays.asList(
            "total=" + s.total(), "functional=" + s.functional(), "architectural=" + s.architectural(),
            "undecided=" + s.undecided(), "deferredUntracked=" + s.deferredUntracked(),
            "liveLinked=" + s.liveLinked(), "verificationMeasured=" + s.verificationMeasured(),
            "untouchedStubs=" + s.untouchedStubs()));
        for (Map.Entry<String, Integer> e : s.byStatus().entrySet()) out.add("byStatus." + e.getKey() + "=" + e.getValue());
        if (s.entitiesTotal() != null) out.add("entitiesTotal=" + s.entitiesTotal());
        if (s.entitiesClaimed() != null) out.add("entitiesClaimed=" + s.entitiesClaimed());
        if (s.liveVerified() != null) out.add("liveVerified=" + s.liveVerified());
        if (s.liveNotVerified() != null) out.add("liveNotVerified=" + s.liveNotVerified());
        if (s.liveFailed() != null) out.add("liveFailed=" + s.liveFailed());
        if (s.liveSkipped() != null) out.add("liveSkipped=" + s.liveSkipped());
        if (s.liveMissing() != null) out.add("liveMissing=" + s.liveMissing());
        out.sort(Comparator.naturalOrder());
        return out;
    }
}

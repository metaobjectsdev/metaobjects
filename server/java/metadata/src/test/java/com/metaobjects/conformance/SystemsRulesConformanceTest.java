/*
 * Copyright 2026 Doug Mealing LLC dba Meta Objects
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
package com.metaobjects.conformance;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.metaobjects.MetaRoot;
import com.metaobjects.api.RulesCheck;
import com.metaobjects.config.DependencySet;
import com.metaobjects.config.NeutralConfig;
import com.metaobjects.config.RulesSettings;
import com.metaobjects.config.SourceResolver;
import com.metaobjects.loader.FileSource;
import com.metaobjects.loader.LoaderOptions;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.loader.MetaDataSource;
import com.metaobjects.modelrules.ModelRulesCheck;
import com.metaobjects.requirement.RequirementCheck.Diagnostic;
import org.junit.AfterClass;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.junit.runners.Parameterized;
import org.yaml.snakeyaml.DumperOptions;
import org.yaml.snakeyaml.Yaml;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Comparator;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.stream.Stream;
import com.metaobjects.testsupport.Proof;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

/**
 * The systems model rules and the business-rules gate over the Quillhaven estate
 * ({@code fixtures/systems-conformance/quillhaven/}): arm 4 (each repository, loaded from its own
 * root, raises no model-rule finding and no finding from the ADR-0066 rules gate run under its own
 * {@code rules} and {@code verify} settings, read from its {@code .metaobjects/config.json}) and the
 * {@code "stage": "verify"} and {@code "stage": "rules"} cases of arm 5 (changes to a scratch copy of
 * one repository; the load is clean and the model rules, or the rules gate under the repository's
 * settings, report exactly {@code expectFindings}, as (severity, code, path), in order). Mirrors the TypeScript reference and the C# runner; a mismatch is a bug in this port.
 */
@RunWith(Parameterized.class)
public class SystemsRulesConformanceTest {

    private static final Path ESTATE = CorpusRoot.locate().resolveSibling("systems-conformance").resolve("quillhaven");
    private static final Path REPOS = ESTATE.resolve("repos");
    private static final String STAGE_LOAD = "load";
    private static final String STAGE_VERIFY = "verify";
    private static final String STAGE_RULES = "rules";
    private static Path scratch;

    private final String kind;
    private final String name;

    public SystemsRulesConformanceTest(String kind, String name) {
        this.kind = kind;
        this.name = name;
    }

    @Parameterized.Parameters(name = "{0}: {1}")
    public static Collection<Object[]> parameters() throws IOException {
        List<Object[]> out = new ArrayList<>();
        for (String repo : repoNames()) out.add(new Object[]{"repo", repo});
        for (JsonObject c : allCases()) {
            String stage = c.get("stage").getAsString();
            if ((STAGE_VERIFY.equals(stage) || STAGE_RULES.equals(stage)) && !c.has("knownGap")) {
                out.add(new Object[]{"case", c.get("name").getAsString()});
            }
        }
        return out;
    }

    private static List<String> repoNames() throws IOException {
        try (Stream<Path> dirs = Files.list(REPOS)) {
            return dirs.filter(Files::isDirectory).map(d -> d.getFileName().toString()).sorted().toList();
        }
    }

    private static List<String> expectedBaseFindings(String repo) throws IOException {
        JsonObject doc = JsonParser.parseString(
            Files.readString(ESTATE.resolve("expected").resolve("base-findings.json"), StandardCharsets.UTF_8)).getAsJsonObject();
        List<String> out = new ArrayList<>();
        for (JsonElement el : doc.getAsJsonArray(repo)) {
            JsonObject e = el.getAsJsonObject();
            out.add(row(e.get("severity").getAsString(), e.get("code").getAsString(),
                e.has("path") ? e.get("path").getAsString() : ""));
        }
        return out;
    }

    private static List<JsonObject> allCases() throws IOException {
        JsonObject doc = JsonParser.parseString(Files.readString(ESTATE.resolve("cases.json"), StandardCharsets.UTF_8)).getAsJsonObject();
        List<JsonObject> out = new ArrayList<>();
        for (JsonElement el : doc.getAsJsonArray("cases")) out.add(el.getAsJsonObject());
        return out;
    }

    private static JsonObject caseNamed(String name) throws IOException {
        for (JsonObject c : allCases()) if (name.equals(c.get("name").getAsString())) return c;
        throw new IllegalStateException("no case " + name);
    }

    private static Path scratch() throws IOException {
        if (scratch == null) {
            String base = System.getenv("DEV_SCRATCH");
            scratch = base != null && Files.isDirectory(Path.of(base))
                ? Files.createTempDirectory(Path.of(base), "systems-rules-")
                : Files.createTempDirectory("systems-rules-");
        }
        return scratch;
    }

    @AfterClass
    public static void removeScratch() throws IOException {
        if (scratch == null) return;
        try (Stream<Path> all = Files.walk(scratch)) {
            for (Path p : all.sorted(Comparator.reverseOrder()).toList()) Files.delete(p);
        }
        scratch = null;
    }

    // ---- loading and reporting ----------------------------------------------------------------

    /** Loads a repository from its own root as {@code metaobjects:verify} would, strict, with its dependencies. */
    private static MetaRoot load(Path repoDir) {
        SourceResolver.ResolvedCollection collection = SourceResolver.resolveCollectionWithDependencies(repoDir);
        DependencySet deps = collection.dependencies();
        List<MetaDataSource> sources = new ArrayList<>(deps.sources());
        for (Path own : collection.ownFiles()) sources.add(new FileSource(own));
        MetaDataLoader loader = new MetaDataLoader(LoaderOptions.create(false, false, true),
            MetaDataLoader.SUBTYPE_MANUAL, "systems_rules_" + repoDir.getFileName().toString().replace('-', '_'));
        loader.init();
        loader.getRoot().setDependencySet(deps);
        loader.load(sources);
        assertTrue(repoDir.getFileName() + ": expected a clean load, got: " + loader.getErrors(), loader.getErrors().isEmpty());
        return loader.getRoot();
    }

    private static List<String> findings(MetaRoot root) {
        List<String> out = new ArrayList<>();
        for (Diagnostic d : ModelRulesCheck.check(root).diagnostics()) {
            out.add(row(d.severity().name().toLowerCase(Locale.ROOT), d.code(), d.path() == null ? "" : d.path()));
        }
        return out;
    }

    /** The rules gate's findings, under the {@code rules} and {@code verify} blocks of the repository's own config. */
    private static List<String> rulesFindings(MetaRoot root, Path repoDir) {
        RulesSettings settings = NeutralConfig.read(repoDir).map(NeutralConfig::getRulesSettings).orElse(RulesSettings.DEFAULT);
        List<String> out = new ArrayList<>();
        for (Diagnostic d : RulesCheck.check(root, settings).diagnostics()) {
            out.add(row(d.severity().name().toLowerCase(Locale.ROOT), d.code(), d.path() == null ? "" : d.path()));
        }
        return out;
    }

    private static String row(String severity, String code, String path) {
        return severity + " | " + code + " | " + path;
    }

    // ---- case application ---------------------------------------------------------------------

    private static boolean stepMatches(String key, Object body, String step, Map<String, Integer> index) {
        int hash = step.indexOf('#');
        if (hash != -1) {
            String fused = step.substring(0, hash);
            if (!key.equals(fused)) return false;
            int seen = index.getOrDefault(fused, 0);
            index.put(fused, seen + 1);
            return seen == Integer.parseInt(step.substring(hash + 1));
        }
        int colon = step.indexOf(':');
        return key.equals(step.substring(0, colon))
            && body instanceof Map<?, ?> map
            && step.substring(colon + 1).equals(map.get("name"));
    }

    @SuppressWarnings("unchecked")
    private static List<Object> childrenOf(Map<String, Object> body) {
        Object c = body.get("children");
        return c instanceof List<?> l ? (List<Object>) l : new ArrayList<>();
    }

    private record Found(Map<String, Object> body, List<Object> parent, int at) {}

    @SuppressWarnings("unchecked")
    private static Found findNode(Map<String, Object> doc, List<String> path) {
        List<Object> children = childrenOf((Map<String, Object>) doc.get("metadata"));
        Found found = null;
        for (String step : path) {
            Map<String, Integer> index = new HashMap<>();
            int at = -1;
            for (int i = 0; i < children.size(); i++) {
                Map.Entry<String, Object> entry = ((Map<String, Object>) children.get(i)).entrySet().iterator().next();
                if (stepMatches(entry.getKey(), entry.getValue(), step, index)) {
                    at = i;
                    break;
                }
            }
            if (at == -1) throw new IllegalStateException("no node at step \"" + step + "\" of " + path);
            Map<String, Object> body = (Map<String, Object>) ((Map<String, Object>) children.get(at)).values().iterator().next();
            found = new Found(body, children, at);
            children = childrenOf(body);
        }
        if (found == null) throw new IllegalStateException("a node path names at least one step");
        return found;
    }

    private static Object toYaml(JsonElement value) {
        if (value.isJsonArray()) {
            List<Object> out = new ArrayList<>();
            for (JsonElement e : value.getAsJsonArray()) out.add(toYaml(e));
            return out;
        }
        if (value.isJsonObject()) {
            Map<String, Object> out = new LinkedHashMap<>();
            for (Map.Entry<String, JsonElement> e : value.getAsJsonObject().entrySet()) out.put(e.getKey(), toYaml(e.getValue()));
            return out;
        }
        if (value.isJsonNull()) return null;
        var p = value.getAsJsonPrimitive();
        if (p.isBoolean()) return p.getAsBoolean();
        if (p.isNumber()) return p.getAsNumber();
        return p.getAsString();
    }

    @SuppressWarnings("unchecked")
    private static void editFile(Path repoDir, String file, java.util.function.Consumer<Map<String, Object>> edit) throws IOException {
        Path path = repoDir.resolve(file);
        Map<String, Object> doc = (Map<String, Object>) new Yaml().load(Files.readString(path, StandardCharsets.UTF_8));
        edit.accept(doc);
        DumperOptions options = new DumperOptions();
        options.setDefaultFlowStyle(DumperOptions.FlowStyle.BLOCK);
        Files.writeString(path, new Yaml(options).dump(doc), StandardCharsets.UTF_8);
    }

    private static List<String> nodePath(JsonObject change) {
        List<String> out = new ArrayList<>();
        for (JsonElement e : change.getAsJsonArray("node")) out.add(e.getAsString());
        return out;
    }

    private static void apply(Path repoDir, JsonObject change) throws IOException {
        String op = change.get("op").getAsString();
        String file = change.has("file") ? change.get("file").getAsString() : "";
        switch (op) {
            case "set" -> editFile(repoDir, file, doc ->
                findNode(doc, nodePath(change)).body().put(change.get("attr").getAsString(), toYaml(change.get("value"))));
            case "unset" -> editFile(repoDir, file, doc -> {
                String attr = change.get("attr").getAsString();
                if (findNode(doc, nodePath(change)).body().remove(attr) == null) {
                    throw new IllegalStateException("no \"" + attr + "\" to unset");
                }
            });
            case "addChild" -> editFile(repoDir, file, doc -> {
                Map<String, Object> body = findNode(doc, nodePath(change)).body();
                List<Object> children = childrenOf(body);
                if (!body.containsKey("children")) body.put("children", children);
                children.add(toYaml(change.get("child")));
            });
            case "removeNode" -> editFile(repoDir, file, doc -> {
                Found f = findNode(doc, nodePath(change));
                f.parent().remove(f.at());
            });
            case "deleteFile" -> Files.delete(repoDir.resolve(file));
            // addDependency is a load-stage change (it needs the publish arm's lock entry); no verify case uses it.
            default -> throw new IllegalStateException("a verify case uses change op \"" + op + "\", which this runner does not apply");
        }
    }

    private static void copyTree(Path from, Path to) throws IOException {
        try (Stream<Path> all = Files.walk(from)) {
            for (Path p : all.toList()) {
                Path target = to.resolve(from.relativize(p).toString());
                if (Files.isDirectory(p)) Files.createDirectories(target);
                else Files.copy(p, target);
            }
        }
    }

    // ---- the arms -------------------------------------------------------------------------------

    @Test
    public void theCorpusHasRepositoriesAndVerifyCasesAndEveryStageIsKnown() throws IOException {
        assertEquals(6, repoNames().size());
        boolean anyVerify = false;
        for (JsonObject c : allCases()) {
            String stage = c.get("stage").getAsString();
            assertTrue(c.get("name") + ": unknown stage " + stage, STAGE_LOAD.equals(stage) || STAGE_VERIFY.equals(stage) || STAGE_RULES.equals(stage));
            anyVerify |= STAGE_VERIFY.equals(stage);
        }
        assertTrue(anyVerify);
    }

    @Test
    public void reportsWhatTheReferenceReports() throws IOException {
        if ("repo".equals(kind)) {
            MetaRoot root = load(REPOS.resolve(name));
            List<String> got = findings(root);
            assertTrue(name + ": expected no error, got " + got, got.stream().noneMatch(r -> r.startsWith("error | ")));
            assertEquals(name, expectedBaseFindings(name), got);
            assertEquals(name + " (rules gate)", List.of(), rulesFindings(root, REPOS.resolve(name)));
            Proof.proveCase("systems-conformance/quillhaven/repos/" + name);
            return;
        }
        JsonObject c = caseNamed(name);
        Path copy = scratch().resolve(name);
        copyTree(REPOS, copy);
        Path repoDir = copy.resolve(c.get("repo").getAsString());
        for (JsonElement change : c.getAsJsonArray("changes")) apply(repoDir, change.getAsJsonObject());

        MetaRoot root = load(repoDir);
        List<String> got = STAGE_RULES.equals(c.get("stage").getAsString()) ? rulesFindings(root, repoDir) : findings(root);
        if (c.has("expectError")) {
            String code = c.get("expectError").getAsString();
            assertFalse(name + ": expected " + code + " among " + got,
                got.stream().noneMatch(r -> r.split(" \\| ")[1].equals(code)));
        }
        List<String> wanted = new ArrayList<>();
        JsonArray expect = c.getAsJsonArray("expectFindings");
        for (JsonElement el : expect) {
            JsonObject e = el.getAsJsonObject();
            wanted.add(row(e.get("severity").getAsString(), e.get("code").getAsString(),
                e.has("path") ? e.get("path").getAsString() : ""));
        }
        assertEquals(name, wanted, got);
        Proof.proveCase("systems-conformance/quillhaven/cases#" + name);
    }
}

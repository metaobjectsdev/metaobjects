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
import com.metaobjects.field.MetaField;
import com.metaobjects.loader.DirectorySource;
import com.metaobjects.loader.InMemoryStringSource;
import com.metaobjects.loader.LoaderOptions;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.modelrules.ModelRule;
import com.metaobjects.modelrules.ModelRuleContext;
import com.metaobjects.modelrules.ModelRuleFinding;
import com.metaobjects.modelrules.ModelRulesCheck;
import com.metaobjects.modelrules.RegisteredModelRule;
import com.metaobjects.object.AppendOnlyCascadeDeleteRule;
import com.metaobjects.object.MetaObject;
import com.metaobjects.registry.MetaDataRegistry;
import com.metaobjects.registry.MetaDataTypeProvider;
import com.metaobjects.requirement.RequirementCheck.Diagnostic;
import com.metaobjects.systems.SystemsTypesMetaDataProvider;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.junit.runners.Parameterized;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.Function;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Stream;
import com.metaobjects.testsupport.Proof;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

/**
 * Cross-port model-rules hook corpus (round 2 call 16(a)): {@code fixtures/model-rules-conformance/}.
 * The corpus pins the hook, not any rule: each case names probe rules from the README's catalogue,
 * which this runner implements, registers them under the providers the case names, loads the input
 * strict and compares what the hook reports. Mirrors the TypeScript reference
 * ({@code model-rules-conformance.test.ts}); a mismatch here is a bug in THIS port's hook, never in
 * the fixture.
 */
@RunWith(Parameterized.class)
public class ModelRulesConformanceTest {

    private static final Path CORPUS = CorpusRoot.locate().resolveSibling("model-rules-conformance");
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

    public ModelRulesConformanceTest(String name) {
        this.name = name;
    }

    // ---- the README's probe catalogue ------------------------------------------------------------

    private record Probe(String id, Function<MetaRoot, List<ModelRuleFinding>> run) implements ModelRule {
        @Override
        public List<ModelRuleFinding> check(MetaRoot root, ModelRuleContext context) {
            return run.apply(root);
        }
    }

    private static List<ModelRuleFinding> lowerCase(MetaRoot root, String severity) {
        List<ModelRuleFinding> out = new ArrayList<>();
        for (MetaObject o : root.objects()) {
            String n = o.getShortName();
            if (!n.isEmpty() && n.charAt(0) >= 'a' && n.charAt(0) <= 'z') {
                out.add(ModelRuleFinding.at(severity, "WARN_PROBE_OBJECT_NAME_CASE", o,
                    "object \"" + n + "\" starts with a lower-case letter"));
            }
        }
        return out;
    }

    private static Function<MetaRoot, List<ModelRuleFinding>> probeCheck(String rule) {
        return switch (rule) {
            case "none" -> root -> List.of();
            case "objects-without-fields" -> root -> {
                List<ModelRuleFinding> out = new ArrayList<>();
                for (MetaObject o : root.objects()) {
                    // ADR-0039: resolving, so inherited fields count.
                    if (o.getChildren(MetaField.class, true).isEmpty()) {
                        out.add(ModelRuleFinding.at(ModelRuleFinding.ERROR, "ERR_PROBE_OBJECT_NO_FIELDS", o,
                            "object \"" + o.getShortName() + "\" declares no field"));
                    }
                }
                return out;
            };
            case "lower-case-objects" -> root -> lowerCase(root, ModelRuleFinding.WARN);
            case "lower-case-objects-promoted" -> root -> lowerCase(root, ModelRuleFinding.ERROR);
            case "settings-path" -> root -> List.of(ModelRuleFinding.atPath(ModelRuleFinding.WARN, "WARN_PROBE_SETTING",
                "settings.probe", "the probe setting is read"));
            case "throws" -> root -> {
                throw new IllegalStateException("probe failure");
            };
            default -> throw new IllegalStateException("options.json names an unknown probe rule \"" + rule + "\"");
        };
    }

    /** A provider that registers the probe rules a case names, during its own turn. */
    private record ProbeProvider(String id, List<ModelRule> rules) implements MetaDataTypeProvider {
        @Override
        public String getProviderId() {
            return id;
        }

        @Override
        public String[] getDependencies() {
            return new String[]{"core-types"};
        }

        @Override
        public void registerTypes(MetaDataRegistry registry) {
            for (ModelRule r : rules) registry.registerModelRule(r);
        }
    }

    private static List<MetaDataTypeProvider> providersFor(JsonObject options) {
        Map<String, List<ModelRule>> byProvider = new LinkedHashMap<>();
        for (JsonElement el : options.getAsJsonArray("rules")) {
            JsonObject r = el.getAsJsonObject();
            String rule = r.get("rule").getAsString();
            byProvider.computeIfAbsent(r.get("provider").getAsString(), k -> new ArrayList<>())
                .add(new Probe(rule, probeCheck(rule)));
        }
        List<MetaDataTypeProvider> out = new ArrayList<>();
        byProvider.forEach((id, rules) -> out.add(new ProbeProvider(id, rules)));
        return out;
    }

    private static JsonObject readJson(Path file) throws IOException {
        return JsonParser.parseString(Files.readString(file, StandardCharsets.UTF_8)).getAsJsonObject();
    }

    private static String row(String severity, String code, String path, String message) {
        return severity + " | " + code + " | " + (path == null ? "" : path) + " | " + message;
    }

    // ---- the cases ---------------------------------------------------------------------------------

    @Test
    public void everyCaseOnDiskIsDocumentedInTheReadmeAndNothingElseIs() throws IOException {
        String readme = Files.readString(CORPUS.resolve("README.md"), StandardCharsets.UTF_8);
        String section = null;
        for (String s : readme.split("(?m)^## ")) if (s.startsWith("Cases\n")) section = s;
        assertTrue("the README has a Cases section", section != null);
        List<String> documented = new ArrayList<>();
        Matcher m = DOCUMENTED_CASE.matcher(section);
        while (m.find()) documented.add(m.group(1));
        assertEquals(caseNames(), documented.stream().sorted().toList());
    }

    @Test
    public void reportsWhatTheReferenceReports() throws IOException {
        Path dir = CORPUS.resolve(name);
        JsonObject expected = readJson(dir.resolve("expected.json"));
        List<MetaDataTypeProvider> probes = providersFor(readJson(dir.resolve("options.json")));

        // Strict; the files load in ascending file-name order.
        MetaDataLoader loader = new MetaDataLoader(LoaderOptions.create(false, false, true).setProviders(probes),
            MetaDataLoader.SUBTYPE_MANUAL, "model_rules_" + name.replace('-', '_'));
        loader.init();
        loader.load(new DirectorySource(dir.resolve("input"), new DirectorySource.Options()).expandToList());
        assertTrue(name + ": expected a clean strict load, got: " + loader.getErrors(), loader.getErrors().isEmpty());

        // The corpus pins the hook over the rules a case names. The rules this port's own core
        // registers (the systems provider's, held by fixtures/systems-conformance/) are set aside
        // (the README, "The bundled providers").
        Set<String> probeIds = new LinkedHashSet<>();
        for (MetaDataTypeProvider p : probes) probeIds.add(p.getProviderId());
        List<RegisteredModelRule> named = new ArrayList<>();
        for (RegisteredModelRule r : loader.getRoot().getModelRules()) {
            if (r.providerId() != null && probeIds.contains(r.providerId())) named.add(r);
        }
        ModelRulesCheck.Result result = ModelRulesCheck.check(loader.getRoot(), named, ModelRuleContext.EMPTY);

        List<String> wanted = new ArrayList<>();
        for (JsonElement el : expected.getAsJsonArray("diagnostics")) {
            JsonObject d = el.getAsJsonObject();
            wanted.add(row(d.get("severity").getAsString(), d.get("code").getAsString(),
                d.has("path") ? d.get("path").getAsString() : null, d.get("message").getAsString()));
        }
        List<String> actual = new ArrayList<>();
        for (Diagnostic d : result.diagnostics()) {
            actual.add(row(d.severity().name().toLowerCase(java.util.Locale.ROOT), d.code(), d.path(), d.message()));
        }
        assertEquals(name, wanted, actual);

        JsonElement summary = expected.get("summary");
        if (summary.isJsonNull()) {
            assertNull(name, result.summary());
        } else {
            JsonObject s = summary.getAsJsonObject();
            assertEquals(name, new ModelRulesCheck.Summary(s.get("rules").getAsInt(), s.get("providers").getAsInt()),
                result.summary());
        }
        Proof.proveFile(dir);
    }

    // ---- beyond the corpus -------------------------------------------------------------------------

    @Test
    public void aFindingWithAnUnknownSeverityFailsItsRuleAndTheNextRuleStillRuns() {
        MetaDataLoader loader = new MetaDataLoader(LoaderOptions.create(false, false, true),
            MetaDataLoader.SUBTYPE_MANUAL, "model_rules_severity_" + name.replace('-', '_'));
        loader.init();
        loader.load(new DirectorySource(CORPUS.resolve("clean-rules").resolve("input"), new DirectorySource.Options()).expandToList());
        ModelRule bad = new Probe("loud", root -> List.of(new ModelRuleFinding("info", "WARN_PROBE", "dropped", null, null)));
        ModelRule good = new Probe("quiet", root -> List.of(ModelRuleFinding.atPath(ModelRuleFinding.WARN, "WARN_PROBE", "settings.x", "kept")));
        ModelRulesCheck.Result result = ModelRulesCheck.check(loader.getRoot(),
            List.of(new RegisteredModelRule(bad, "p"), new RegisteredModelRule(good, null)), ModelRuleContext.EMPTY);
        List<String> actual = new ArrayList<>();
        for (Diagnostic d : result.diagnostics()) {
            actual.add(row(d.severity().name().toLowerCase(java.util.Locale.ROOT), d.code(), d.path(), d.message()));
        }
        assertEquals(List.of(
            row("error", ModelRulesCheck.ERR_MODEL_RULE_FAILED, null,
                "model rule \"loud\" of provider \"p\" returned a finding with severity \"info\"; a finding's severity is \"error\" or \"warn\". Its findings are not reported; fix the rule or leave its provider out."),
            row("warn", "WARN_PROBE", "settings.x", "kept")), actual);
        // A rule registered outside a provider counts as no provider.
        assertEquals(new ModelRulesCheck.Summary(2, 1), result.summary());
    }

    @Test
    public void theBundledProvidersRegisterTheirRulesInOrder() {
        MetaDataLoader loader = new MetaDataLoader(LoaderOptions.create(false, false, true),
            MetaDataLoader.SUBTYPE_MANUAL, "model_rules_bundled_" + name.replace('-', '_'));
        loader.init();
        loader.load(new DirectorySource(CORPUS.resolve("no-rules").resolve("input"), new DirectorySource.Options()).expandToList());
        List<String> got = new ArrayList<>();
        for (RegisteredModelRule r : loader.getRoot().getModelRules()) got.add(r.rule().id() + "@" + r.providerId());
        String c = com.metaobjects.field.CredentialByViewRule.PROVIDER_ID;
        String p = SystemsTypesMetaDataProvider.LOGICAL_ID;
        assertEquals(List.of("append-only-cascade-delete@" + c, "credential-by-view@" + c, "default-is-expression@metaobjects-db", "apis@" + p, "extracts@" + p, "schedules@" + p, "security@" + p, "triggers@" + p), got);
    }

    @Test
    public void theAppendOnlyCascadeDeleteRuleFlagsExactlyTheSharedCases() throws IOException {
        JsonObject shared = readJson(CORPUS.resolve("append-only-cascade-delete.json"));
        MetaDataLoader loader = new MetaDataLoader(LoaderOptions.create(false, false, true),
            MetaDataLoader.SUBTYPE_MANUAL, "model_rules_append_only_" + name.replace('-', '_'));
        loader.init();
        loader.load(List.of(new InMemoryStringSource(shared.get("model").toString(), "append-only.json")));
        assertTrue("expected a clean strict load, got: " + loader.getErrors(), loader.getErrors().isEmpty());
        List<String> wanted = new ArrayList<>();
        for (JsonElement el : shared.getAsJsonArray("findings")) wanted.add(el.getAsString());
        List<String> actual = AppendOnlyCascadeDeleteRule.INSTANCE.check(loader.getRoot(), ModelRuleContext.EMPTY).stream()
            .map(f -> {
                if (f.node() != null) {
                    return f.node().getParent().getShortName() + "." + f.node().getShortName();
                }
                String path = f.path();
                int idx = path.lastIndexOf("::");
                return idx >= 0 ? path.substring(idx + 2) : path;
            })
            .sorted()
            .toList();
        assertEquals(wanted, actual);
    }
}

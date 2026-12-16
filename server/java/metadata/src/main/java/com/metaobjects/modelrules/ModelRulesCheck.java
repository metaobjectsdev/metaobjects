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
package com.metaobjects.modelrules;

import com.google.gson.GsonBuilder;
import com.metaobjects.MetaRoot;
import com.metaobjects.api.RulesCheck;
import com.metaobjects.requirement.RequirementCheck.Diagnostic;
import com.metaobjects.requirement.RequirementCheck.Severity;

import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;

/**
 * The model-rules gate: runs each registered rule once over the loaded model, in registration
 * order, and reports its findings at the two severities every other gate uses. Its one diagnostic
 * of its own: {@code ERR_MODEL_RULE_FAILED}, when a rule throws or returns a finding whose
 * severity is not {@code error} or {@code warn}; that rule's other findings are dropped and the
 * other rules still run.
 *
 * <p>Java port of {@code server/typescript/packages/cli/src/lib/model-rules-check.ts}: the code,
 * the summary and the hook's own message are the same text.</p>
 */
public final class ModelRulesCheck {

    private ModelRulesCheck() {}

    public static final String ERR_MODEL_RULE_FAILED = "ERR_MODEL_RULE_FAILED";

    /**
     * What {@code verify} prints on every run that has a rule to run.
     *
     * @param rules     rules run
     * @param providers providers that registered them; a rule registered outside a provider counts as none
     */
    public record Summary(int rules, int providers) {}

    /** @param summary {@code null} when no rule is registered */
    public record Result(List<Diagnostic> diagnostics, Summary summary) {}

    /** How a registered rule is named in a diagnostic about the rule itself. */
    private static String ruleName(RegisteredModelRule r) {
        return r.providerId() == null
            ? "\"" + r.rule().id() + "\""
            : "\"" + r.rule().id() + "\" of provider \"" + r.providerId() + "\"";
    }

    /** A string as {@code JSON.stringify} writes it; {@code undefined} for null, as TypeScript prints an absent severity. */
    private static String jsonOf(String s) {
        return s == null ? "undefined" : new GsonBuilder().disableHtmlEscaping().create().toJson(s);
    }

    private static Diagnostic toDiagnostic(ModelRuleFinding f) {
        String path = f.node() != null ? RulesCheck.rulesAddress(f.node()) : f.path();
        Severity severity = ModelRuleFinding.ERROR.equals(f.severity()) ? Severity.ERROR : Severity.WARN;
        return new Diagnostic(severity, f.code(), path == null || path.isEmpty() ? null : path, f.message());
    }

    /** Run every model rule the load registered on {@code root} once, in registration order. */
    public static Result check(MetaRoot root) {
        return check(root, root.getModelRules(), ModelRuleContext.EMPTY);
    }

    /** Run {@code registered} once over {@code root}, in order. */
    public static Result check(MetaRoot root, List<RegisteredModelRule> registered, ModelRuleContext context) {
        if (registered.isEmpty()) return new Result(List.of(), null);
        ModelRuleContext ctx = context == null ? ModelRuleContext.EMPTY : context;
        List<Diagnostic> diagnostics = new ArrayList<>();
        for (RegisteredModelRule r : registered) {
            List<Diagnostic> findings = new ArrayList<>();
            String why = null;
            try {
                List<ModelRuleFinding> found = r.rule().check(root, ctx);
                for (ModelRuleFinding f : found == null ? List.<ModelRuleFinding>of() : found) {
                    String severity = f == null ? null : f.severity();
                    if (!ModelRuleFinding.SEVERITIES.contains(severity)) {
                        why = "returned a finding with severity " + jsonOf(severity)
                            + "; a finding's severity is \"error\" or \"warn\"";
                        break;
                    }
                    findings.add(toDiagnostic(f));
                }
            } catch (RuntimeException e) {
                why = "threw: " + e.getMessage();
            }
            if (why != null) {
                diagnostics.add(new Diagnostic(Severity.ERROR, ERR_MODEL_RULE_FAILED, null,
                    "model rule " + ruleName(r) + " " + why
                        + ". Its findings are not reported; fix the rule or leave its provider out."));
                continue;
            }
            diagnostics.addAll(findings);
        }
        Set<String> providers = new LinkedHashSet<>();
        for (RegisteredModelRule r : registered) if (r.providerId() != null) providers.add(r.providerId());
        return new Result(diagnostics, new Summary(registered.size(), providers.size()));
    }
}

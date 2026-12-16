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

import com.metaobjects.MetaRoot;

import java.util.List;

/**
 * A whole-model check a provider registers (round 2 call 16(a)). A per-node validator sees one
 * node and can only fail the load; some checks need the whole model at once (an API nothing
 * carries, an extract chain whose shapes disagree) and some findings are advice, not errors. A
 * model rule is that check: a provider registers it beside its vocabulary
 * ({@link com.metaobjects.registry.MetaDataRegistry#registerModelRule}), {@code metaobjects:verify}
 * runs it once over the loaded model ({@link ModelRulesCheck}) and reports each finding at its
 * severity. The loader never runs it, so a rule can never make a model fail to load.
 *
 * <p>TypeScript is the reference ({@code server/typescript/packages/metadata/src/model-rules.ts});
 * {@code fixtures/model-rules-conformance/} holds this port to it.</p>
 */
public interface ModelRule {

    /** Names the rule in the runner's own diagnostics (a rule that throws). Unique within its provider. */
    String id();

    /** What the rule checks, for a reader; {@code null} when it says nothing. */
    default String description() {
        return null;
    }

    /** The rule's findings over {@code root}, in the order it reports them. */
    List<ModelRuleFinding> check(MetaRoot root, ModelRuleContext context);
}

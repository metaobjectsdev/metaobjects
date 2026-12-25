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
package com.metaobjects.object;

import com.metaobjects.MetaData;
import com.metaobjects.MetaRoot;
import com.metaobjects.identity.ReferenceIdentity;
import com.metaobjects.loader.References;
import com.metaobjects.modelrules.ModelRule;
import com.metaobjects.modelrules.ModelRuleContext;
import com.metaobjects.modelrules.ModelRuleFinding;
import com.metaobjects.relationship.MetaRelationship;
import com.metaobjects.systems.SystemsRules;

import java.util.ArrayList;
import java.util.List;

/**
 * Core model rule — {@code WARN_APPEND_ONLY_CASCADE_DELETE}: advises when a relationship or
 * reference delete rule would cascade-delete rows of an {@code @appendOnly: true} entity.
 *
 * <p>Registered under {@code metaobjects-core-types} so {@code metaobjects:verify} (shared by
 * Java and Kotlin) runs it through the model-rules gate. Mirrors TypeScript's
 * {@code core/object/append-only-cascade-delete-rule.ts}.</p>
 */
public final class AppendOnlyCascadeDeleteRule implements ModelRule {

    public static final String WARN_APPEND_ONLY_CASCADE_DELETE = "WARN_APPEND_ONLY_CASCADE_DELETE";
    public static final String RULE_ID = "append-only-cascade-delete";
    public static final String PROVIDER_ID = "metaobjects-core-types";
    private static final String REFERENTIAL_ACTION_CASCADE = "cascade";

    public static final AppendOnlyCascadeDeleteRule INSTANCE = new AppendOnlyCascadeDeleteRule();

    private AppendOnlyCascadeDeleteRule() {}

    @Override
    public String id() {
        return RULE_ID;
    }

    @Override
    public String description() {
        return "Advises when a relationship or reference delete rule would cascade-delete rows of an @appendOnly entity.";
    }

    @Override
    public List<ModelRuleFinding> check(MetaRoot root, ModelRuleContext context) {
        List<ModelRuleFinding> out = new ArrayList<>();
        // ADR-0039 sanctioned own: report each relationship / reference once on the object that declares it.
        for (MetaData top : root.getChildren(MetaData.class, false)) {
            if (!SystemsRules.isOwnTopLevel(root, top)) continue;
            if (!(top instanceof MetaObject obj)) continue;

            for (MetaRelationship rel : obj.getChildren(MetaRelationship.class, false)) {
                String explicit = rel.getOnDeleteRaw();
                String effective = explicit != null ? explicit
                    : "composition".equals(rel.getSubType()) ? REFERENTIAL_ACTION_CASCADE : null;
                if (!REFERENTIAL_ACTION_CASCADE.equals(effective)) continue;
                MetaObject target = References.refTarget(rel, MetaRelationship.ATTR_OBJECT_REF);
                if (target == null || !AppendOnly.isAppendOnly(target, root)) continue;
                String why = explicit != null
                    ? "declares @onDelete: \"cascade\""
                    : "is a relationship.composition (default @onDelete: \"cascade\")";
                out.add(ModelRuleFinding.at(
                    ModelRuleFinding.WARN,
                    WARN_APPEND_ONLY_CASCADE_DELETE,
                    rel,
                    "relationship \"" + rel.getShortName() + "\" on \"" + obj.getShortName() + "\" " + why
                        + " targeting @appendOnly entity \"" + target.getShortName()
                        + "\"; deleting a parent row would cascade-delete append-only rows. "
                        + "Set @onDelete: \"restrict\" or \"setNull\" (or use relationship.association)."));
            }

            if (AppendOnly.isAppendOnly(obj, root)) {
                for (ReferenceIdentity ref : obj.getChildren(ReferenceIdentity.class, false)) {
                    if (!REFERENTIAL_ACTION_CASCADE.equals(ref.getOnDeleteRaw())) continue;
                    String target = ref.getTargetEntity() != null ? ref.getTargetEntity() : "its parent";
                    out.add(ModelRuleFinding.at(
                        ModelRuleFinding.WARN,
                        WARN_APPEND_ONLY_CASCADE_DELETE,
                        ref,
                        "identity.reference \"" + ref.getShortName() + "\" on @appendOnly entity \""
                            + obj.getShortName() + "\" declares @onDelete: \"cascade\" to \"" + target
                            + "\"; deleting a parent row would cascade-delete append-only rows. "
                            + "Set @onDelete: \"restrict\" or \"setNull\"."));
                }
            }
        }
        return out;
    }
}

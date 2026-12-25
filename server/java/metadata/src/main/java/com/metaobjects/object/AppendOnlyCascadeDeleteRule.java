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
import java.util.Locale;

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
            if (!(top instanceof MetaObject obj) || !MetaObject.SUBTYPE_ENTITY.equals(obj.getSubType())) continue;

            for (MetaRelationship rel : obj.getChildren(MetaRelationship.class, false)) {
                checkRelationship(obj, rel, root, out);
            }

            if (AppendOnly.isAppendOnly(obj, root)) {
                for (ReferenceIdentity ref : obj.getChildren(ReferenceIdentity.class, false)) {
                    checkReference(obj, ref, out);
                }
            }
        }
        return out;
    }

    private static List<ReferenceIdentity> referencesTo(MetaObject child, MetaObject parent) {
        return child.getChildren(ReferenceIdentity.class).stream()
            .filter(ref -> ref.isEnforced() && References.refTarget(ref, ReferenceIdentity.ATTR_REFERENCES) == parent)
            .toList();
    }

    /** True when every enforced FK from {@code child} to {@code parent} overrides {@code @onDelete} away from cascade. */
    private static boolean overriddenAwayFromCascade(MetaObject child, MetaObject parent) {
        List<ReferenceIdentity> refs = referencesTo(child, parent);
        return !refs.isEmpty() && refs.stream().allMatch(ref -> {
            String explicit = ref.getOnDeleteRaw();
            return explicit != null && !explicit.isEmpty() && !REFERENTIAL_ACTION_CASCADE.equals(explicit);
        });
    }

    private static void checkRelationship(MetaObject owner, MetaRelationship rel, MetaRoot root,
                                          List<ModelRuleFinding> out) {
        // M:N relationships delegate FKs to the junction entity's own references.
        if (rel.getThrough() != null) return;
        String explicit = rel.getOnDeleteRaw();
        String effective = explicit != null && !explicit.isEmpty() ? explicit
            : "composition".equals(rel.getSubType()) ? REFERENTIAL_ACTION_CASCADE : null;
        if (!REFERENTIAL_ACTION_CASCADE.equals(effective)) return;
        MetaObject target = References.refTarget(rel, MetaRelationship.ATTR_OBJECT_REF);
        if (target == null || !MetaObject.SUBTYPE_ENTITY.equals(target.getSubType())) return;

        // getCardinality() defaults an absent @cardinality to "one"; the rule needs the declared value.
        String card = rel.hasMetaAttr(MetaRelationship.ATTR_CARDINALITY) ? rel.getCardinality() : null;
        boolean toOne = isToOneCardinality(card);
        boolean toMany = isToManyCardinality(card);
        boolean ownerHoldsFk = !referencesTo(owner, target).isEmpty();
        boolean targetHoldsFk = !referencesTo(target, owner).isEmpty();

        // Parent-side relationship: deleting `owner` would cascade-delete rows of append-only `target`.
        boolean parentToChild = toMany || (targetHoldsFk && !ownerHoldsFk) || (!toOne && !ownerHoldsFk);
        if (parentToChild && AppendOnly.isAppendOnly(target, root) && !overriddenAwayFromCascade(target, owner)) {
            out.add(ModelRuleFinding.at(
                ModelRuleFinding.WARN,
                WARN_APPEND_ONLY_CASCADE_DELETE,
                rel,
                "relationship \"" + rel.getShortName() + "\" on \"" + owner.getShortName()
                    + "\" has delete rule \"cascade\" targeting append-only entity \"" + target.getShortName()
                    + "\", which would delete rows of \"" + target.getShortName() + "\" when a \""
                    + owner.getShortName() + "\" is deleted. Set @onDelete: restrict (or no-action) instead."));
            return;
        }

        // Child-side relationship: deleting `target` would cascade-delete rows of append-only `owner`.
        boolean childToParent = (toOne && (!targetHoldsFk || ownerHoldsFk)) || (ownerHoldsFk && !toMany);
        if (childToParent && AppendOnly.isAppendOnly(owner, root) && !overriddenAwayFromCascade(owner, target)) {
            out.add(ModelRuleFinding.at(
                ModelRuleFinding.WARN,
                WARN_APPEND_ONLY_CASCADE_DELETE,
                rel,
                "relationship \"" + rel.getShortName() + "\" on append-only entity \"" + owner.getShortName()
                    + "\" has delete rule \"cascade\" to \"" + target.getShortName()
                    + "\", which would delete rows of \"" + owner.getShortName() + "\" when a \""
                    + target.getShortName() + "\" is deleted. Set @onDelete: restrict (or no-action) instead."));
        }
    }

    private static void checkReference(MetaObject owner, ReferenceIdentity ref, List<ModelRuleFinding> out) {
        if (!ref.isEnforced() || !REFERENTIAL_ACTION_CASCADE.equals(ref.getOnDeleteRaw())) return;
        MetaObject target = References.refTarget(ref, ReferenceIdentity.ATTR_REFERENCES);
        String targetName = target != null ? target.getShortName() : ref.getTargetEntity();
        out.add(ModelRuleFinding.at(
            ModelRuleFinding.WARN,
            WARN_APPEND_ONLY_CASCADE_DELETE,
            ref,
            "reference \"" + ref.getShortName() + "\" on append-only entity \"" + owner.getShortName()
                + "\" sets @onDelete: cascade to \"" + targetName + "\", which would delete rows of \""
                + owner.getShortName() + "\" when a \"" + targetName
                + "\" is deleted. Set @onDelete: restrict (or no-action) instead."));
    }

    private static boolean isToOneCardinality(String card) {
        if (card == null) return false;
        String c = card.toLowerCase(Locale.ROOT);
        return c.equals("one") || c.equals("many-to-one") || c.equals("one-to-one");
    }

    private static boolean isToManyCardinality(String card) {
        if (card == null) return false;
        String c = card.toLowerCase(Locale.ROOT);
        return c.equals("many") || c.equals("one-to-many");
    }
}

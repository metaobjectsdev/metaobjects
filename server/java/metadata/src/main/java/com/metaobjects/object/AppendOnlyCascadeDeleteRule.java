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
import com.metaobjects.api.RulesCheck;
import com.metaobjects.identity.ReferenceIdentity;
import com.metaobjects.loader.References;
import com.metaobjects.modelrules.ModelRule;
import com.metaobjects.modelrules.ModelRuleContext;
import com.metaobjects.modelrules.ModelRuleFinding;
import com.metaobjects.relationship.MetaRelationship;
import com.metaobjects.systems.SystemsRules;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;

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
    private static final String[] PAIRING_SUFFIXES = { "reference", "ref", "id", "key" };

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
        // ADR-0039: concrete entities hold tables; walk their effective (resolving) references and relationships.
        for (MetaData top : root.getChildren(MetaData.class, false)) {
            if (!SystemsRules.isOwnTopLevel(root, top)) continue;
            if (!(top instanceof MetaObject obj) || !MetaObject.SUBTYPE_ENTITY.equals(obj.getSubType())) continue;
            if (isAbstractObject(obj)) continue;

            if (AppendOnly.isAppendOnly(obj, root)) {
                for (ReferenceIdentity ref : obj.getChildren(ReferenceIdentity.class)) {
                    checkEnforcedReference(obj, ref, out);
                }
            }
            for (MetaRelationship rel : obj.getChildren(MetaRelationship.class)) {
                checkConceptualRelationship(obj, rel, root, out);
            }
        }
        return out;
    }

    private static boolean isAbstractObject(MetaObject obj) {
        return obj.hasMetaAttr(MetaData.ATTR_IS_ABSTRACT, false)
            && Boolean.TRUE.equals(obj.getMetaAttr(MetaData.ATTR_IS_ABSTRACT, false).getValue());
    }

    private static List<ReferenceIdentity> allReferencesTo(MetaObject child, MetaObject parent) {
        return child.getChildren(ReferenceIdentity.class).stream()
            .filter(ref -> References.refTarget(ref, ReferenceIdentity.ATTR_REFERENCES) == parent)
            .toList();
    }

    private static List<ReferenceIdentity> enforcedReferencesTo(MetaObject child, MetaObject parent) {
        return allReferencesTo(child, parent).stream()
            .filter(ReferenceIdentity::isEnforced)
            .toList();
    }

    private static String effectiveOnDelete(MetaRelationship rel) {
        String explicit = rel.getOnDeleteRaw();
        if (explicit != null && !explicit.isEmpty()) return explicit;
        return MetaRelationship.ON_DELETE_DEFAULT_BY_SUBTYPE.get(rel.getSubType());
    }

    private static String refFkField(ReferenceIdentity ref) {
        List<String> fields = ref.getFields();
        for (String f : fields) {
            if (f != null && !f.isEmpty()) return f;
        }
        return null;
    }

    private static String stripOneSuffix(String value) {
        for (String suffix : PAIRING_SUFFIXES) {
            if (value.length() > suffix.length() && value.endsWith(suffix)) {
                return value.substring(0, value.length() - suffix.length());
            }
        }
        return value;
    }

    private static Set<String> referencePairingKeys(ReferenceIdentity ref) {
        Set<String> keys = new HashSet<>();
        addPairingKey(keys, ref.getShortName());
        addPairingKey(keys, refFkField(ref));
        return keys;
    }

    private static void addPairingKey(Set<String> keys, String value) {
        if (value == null || value.isEmpty()) return;
        String lower = value.toLowerCase(Locale.ROOT);
        keys.add(lower);
        keys.add(stripOneSuffix(lower));
    }

    private static ReferenceIdentity resolveRelationshipReference(
            MetaObject holder, String relationshipName, MetaObject targetEntity, String sourceRefField) {
        List<ReferenceIdentity> candidates = holder.getChildren(ReferenceIdentity.class).stream()
            .filter(r -> refFkField(r) != null
                && References.refTarget(r, ReferenceIdentity.ATTR_REFERENCES) == targetEntity)
            .toList();
        if (candidates.isEmpty()) return null;
        if (candidates.size() == 1) return candidates.get(0);

        if (sourceRefField != null && !sourceRefField.isEmpty()) {
            for (ReferenceIdentity c : candidates) {
                if (sourceRefField.equals(refFkField(c))) return c;
            }
            return null;
        }

        String wanted = relationshipName.toLowerCase(Locale.ROOT);
        List<ReferenceIdentity> paired = candidates.stream()
            .filter(c -> referencePairingKeys(c).contains(wanted))
            .toList();
        return paired.size() == 1 ? paired.get(0) : null;
    }

    private static MetaRelationship findSiblingRelationship(
            MetaObject child, ReferenceIdentity ref, MetaObject parent) {
        for (MetaRelationship r : child.getChildren(MetaRelationship.class)) {
            if (r.getThrough() != null) continue;
            if (References.refTarget(r, MetaRelationship.ATTR_OBJECT_REF) != parent) continue;
            if (resolveRelationshipReference(child, r.getShortName(), parent, r.getSourceRefField()) == ref) {
                return r;
            }
        }
        return null;
    }

    private static MetaRelationship findReverseRelationship(
            MetaObject child, ReferenceIdentity ref, MetaObject parent) {
        List<ReferenceIdentity> enforced = enforcedReferencesTo(child, parent);
        if (enforced.size() != 1 || enforced.get(0) != ref) return null;
        List<MetaRelationship> reverse = parent.getChildren(MetaRelationship.class).stream()
            .filter(r -> r.getThrough() == null
                && References.refTarget(r, MetaRelationship.ATTR_OBJECT_REF) == child)
            .toList();
        return reverse.size() == 1 ? reverse.get(0) : null;
    }

    private static boolean hasNonThroughRelationshipTo(MetaObject owner, MetaObject target) {
        for (MetaRelationship r : owner.getChildren(MetaRelationship.class)) {
            if (r.getThrough() == null && References.refTarget(r, MetaRelationship.ATTR_OBJECT_REF) == target) {
                return true;
            }
        }
        return false;
    }

    private static ModelRuleFinding findingFor(MetaObject owner, MetaData member, String message) {
        if (member.getParent() == owner) {
            return ModelRuleFinding.at(ModelRuleFinding.WARN, WARN_APPEND_ONLY_CASCADE_DELETE, member, message);
        }
        return ModelRuleFinding.atPath(
            ModelRuleFinding.WARN,
            WARN_APPEND_ONLY_CASCADE_DELETE,
            RulesCheck.rulesAddress(owner) + "." + member.getShortName(),
            message);
    }

    private static void checkEnforcedReference(MetaObject child, ReferenceIdentity ref, List<ModelRuleFinding> out) {
        if (!ref.isEnforced()) return;

        // Tier 1: explicit @onDelete directly on the identity.reference governs.
        String refOnDelete = ref.getOnDeleteRaw();
        if (refOnDelete != null && !refOnDelete.isEmpty()) {
            if (REFERENTIAL_ACTION_CASCADE.equals(refOnDelete)) {
                MetaObject target = References.refTarget(ref, ReferenceIdentity.ATTR_REFERENCES);
                String targetName = target != null ? target.getShortName() : ref.getTargetEntity();
                out.add(findingFor(
                    child,
                    ref,
                    "reference \"" + ref.getShortName() + "\" on append-only entity \"" + child.getShortName()
                        + "\" sets @onDelete: cascade to \"" + targetName + "\", which would delete rows of \""
                        + child.getShortName() + "\" when a \"" + targetName
                        + "\" is deleted. Set @onDelete: restrict (or no-action) instead."));
            }
            return;
        }

        MetaObject parent = References.refTarget(ref, ReferenceIdentity.ATTR_REFERENCES);
        if (parent == null || !MetaObject.SUBTYPE_ENTITY.equals(parent.getSubType())) return;

        // Tier 2: correlated sibling relationship on `child` governs over any parent-side relationship.
        MetaRelationship sibling = findSiblingRelationship(child, ref, parent);
        if (sibling != null) {
            if (REFERENTIAL_ACTION_CASCADE.equals(effectiveOnDelete(sibling))) {
                out.add(findingFor(
                    child,
                    sibling,
                    "relationship \"" + sibling.getShortName() + "\" on append-only entity \"" + child.getShortName()
                        + "\" has delete rule \"cascade\" to \"" + parent.getShortName()
                        + "\", which would delete rows of \"" + child.getShortName() + "\" when a \""
                        + parent.getShortName() + "\" is deleted. Set @onDelete: restrict (or no-action) instead."));
            }
            return;
        }

        // Tier 3: correlated reverse relationship on `parent`.
        MetaRelationship reverse = findReverseRelationship(child, ref, parent);
        if (reverse != null && REFERENTIAL_ACTION_CASCADE.equals(effectiveOnDelete(reverse))) {
            out.add(findingFor(
                parent,
                reverse,
                "relationship \"" + reverse.getShortName() + "\" on \"" + parent.getShortName()
                    + "\" has delete rule \"cascade\" targeting append-only entity \"" + child.getShortName()
                    + "\", which would delete rows of \"" + child.getShortName() + "\" when a \""
                    + parent.getShortName() + "\" is deleted. Set @onDelete: restrict (or no-action) instead."));
        }
    }

    private static void checkConceptualRelationship(
            MetaObject owner, MetaRelationship rel, MetaRoot root, List<ModelRuleFinding> out) {
        // M:N relationships delegate FKs to the junction entity's own references.
        if (rel.getThrough() != null) return;
        if (!REFERENTIAL_ACTION_CASCADE.equals(effectiveOnDelete(rel))) return;
        MetaObject target = References.refTarget(rel, MetaRelationship.ATTR_OBJECT_REF);
        if (target == null || !MetaObject.SUBTYPE_ENTITY.equals(target.getSubType()) || isAbstractObject(target)) return;

        // Pairs with any identity.reference are governed solely by the FK pass above.
        if (!allReferencesTo(owner, target).isEmpty() || !allReferencesTo(target, owner).isEmpty()) return;

        // getCardinality() defaults an absent @cardinality to "one"; the rule needs the declared value.
        String card = rel.hasMetaAttr(MetaRelationship.ATTR_CARDINALITY) ? rel.getCardinality() : null;
        boolean toOne = isToOneCardinality(card);
        boolean toMany = isToManyCardinality(card);

        if ((toMany || !toOne) && AppendOnly.isAppendOnly(target, root)) {
            if (hasNonThroughRelationshipTo(target, owner)) return;
            out.add(findingFor(
                owner,
                rel,
                "relationship \"" + rel.getShortName() + "\" on \"" + owner.getShortName()
                    + "\" has delete rule \"cascade\" targeting append-only entity \"" + target.getShortName()
                    + "\", which would delete rows of \"" + target.getShortName() + "\" when a \""
                    + owner.getShortName() + "\" is deleted. Set @onDelete: restrict (or no-action) instead."));
            return;
        }

        if (toOne && AppendOnly.isAppendOnly(owner, root)) {
            out.add(findingFor(
                owner,
                rel,
                "relationship \"" + rel.getShortName() + "\" on append-only entity \"" + owner.getShortName()
                    + "\" has delete rule \"cascade\" to \"" + target.getShortName()
                    + "\", which would delete rows of \"" + owner.getShortName() + "\" when a \""
                    + target.getShortName() + "\" is deleted. Set @onDelete: restrict (or no-action) instead."));
        }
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

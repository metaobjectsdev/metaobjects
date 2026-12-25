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
package com.metaobjects.field;

import com.metaobjects.MetaData;
import com.metaobjects.MetaRoot;
import com.metaobjects.modelrules.ModelRule;
import com.metaobjects.modelrules.ModelRuleContext;
import com.metaobjects.modelrules.ModelRuleFinding;
import com.metaobjects.object.MetaObject;
import com.metaobjects.systems.SystemsRules;
import com.metaobjects.view.MetaView;
import com.metaobjects.view.PresentationView;

import java.util.ArrayList;
import java.util.List;

/**
 * Core model rule — {@code WARN_CREDENTIAL_BY_VIEW}: advises when a field declares
 * {@code view.password} without an effective {@code @secret: true}.
 *
 * <p>Registered under {@code metaobjects-core-types} so {@code metaobjects:verify} (shared by
 * Java and Kotlin) runs it through the model-rules gate. Mirrors TypeScript's
 * {@code core/field/credential-by-view-rule.ts}.</p>
 */
public final class CredentialByViewRule implements ModelRule {

    public static final String WARN_CREDENTIAL_BY_VIEW = "WARN_CREDENTIAL_BY_VIEW";
    public static final String RULE_ID = "credential-by-view";
    public static final String PROVIDER_ID = "metaobjects-core-types";

    public static final CredentialByViewRule INSTANCE = new CredentialByViewRule();

    private CredentialByViewRule() {}

    @Override
    public String id() {
        return RULE_ID;
    }

    @Override
    public String description() {
        return "Advises when a field declares view.password without @secret: true.";
    }

    @Override
    public List<ModelRuleFinding> check(MetaRoot root, ModelRuleContext context) {
        List<ModelRuleFinding> out = new ArrayList<>();
        // ADR-0039 sanctioned own: the root has no super chain, and an object's own children are
        // its declared fields (so an inherited field is reported once on its declaring base).
        for (MetaData top : root.getChildren(MetaData.class, false)) {
            if (!SystemsRules.isOwnTopLevel(root, top)) continue;
            if (MetaField.TYPE_FIELD.equals(top.getType())) {
                checkField(top, out);
            } else if (MetaObject.TYPE_OBJECT.equals(top.getType())) {
                for (MetaData child : top.getChildren(MetaData.class, false)) {
                    if (!MetaField.TYPE_FIELD.equals(child.getType())) continue;
                    if (MetaObject.SUBTYPE_VALUE.equals(top.getSubType())) {
                        checkValueMember(top, child, out);
                    } else {
                        checkField(child, out);
                    }
                }
            }
        }
        return out;
    }

    private static boolean ownsPasswordView(MetaData field) {
        // ADR-0039 sanctioned own: report the declaration once, on the field that declares
        // view.password, rather than repeating it on every extending field or subtype.
        for (MetaView view : field.getChildren(MetaView.class, false)) {
            if (PresentationView.SUBTYPE_PASSWORD.equals(view.getSubType())) {
                return true;
            }
        }
        return false;
    }

    /**
     * A value object's member is a different finding: no generated route strips it, so its value is
     * sent, and marking it {@code @secret} in place would refuse the routes that send it.
     */
    private static void checkValueMember(MetaData owner, MetaData field, List<ModelRuleFinding> out) {
        // ADR-0039: resolving — the member is sent whichever declaration put the view on it.
        boolean passwordView = field.getChildren(MetaView.class, true).stream()
                .anyMatch(view -> PresentationView.SUBTYPE_PASSWORD.equals(view.getSubType()));
        if (!passwordView || CredentialFields.isSecret(field)) return;
        out.add(ModelRuleFinding.at(
                ModelRuleFinding.WARN,
                WARN_CREDENTIAL_BY_VIEW,
                field,
                "field \"" + field.getShortName() + "\" of value object \"" + owner.getShortName()
                        + "\" uses view.password, but its value IS sent: a value object goes into an answer whole, "
                        + "and view.password only masks the form input. Move the secret to the entity, as a field of "
                        + "its own, and mark it @secret: true."));
    }

    private static void checkField(MetaData field, List<ModelRuleFinding> out) {
        if (!ownsPasswordView(field) || CredentialFields.isSecret(field)) return;
        out.add(ModelRuleFinding.at(
                ModelRuleFinding.WARN,
                WARN_CREDENTIAL_BY_VIEW,
                field,
                "field \"" + field.getShortName() + "\" uses view.password without @secret: true. "
                        + "Marking a credential through a UI view is deprecated and will stop hiding the field "
                        + "at the next major; add @secret: true (or run `meta upgrade --apply`)."));
    }
}

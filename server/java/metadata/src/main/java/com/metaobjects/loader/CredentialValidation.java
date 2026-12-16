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
package com.metaobjects.loader;

import com.metaobjects.ErrorCode;
import com.metaobjects.MetaData;
import com.metaobjects.MetaDataException;
import com.metaobjects.MetaRoot;
import com.metaobjects.reporting.ReportingConstants;
import com.metaobjects.systems.SystemsNode;

import java.util.ArrayList;
import java.util.List;

/**
 * ADR-0070 Amendment 3 — the rules on a {@code credential} that no reference facet states: it has
 * one issuer, and its {@code @maxAge} is a duration. A rule-for-rule port of the TypeScript
 * reference {@code loader/credential-validation.ts}; every port implements the same rules WITH THE
 * SAME MESSAGE TEXT, and {@code error-credential-*} under {@code fixtures/conformance/} are the
 * contract.
 *
 * <ul>
 *   <li>C1 ERR_BAD_ATTR_VALUE: a credential sets both {@code @issuerSystem} and {@code @issuerOrganization}</li>
 *   <li>C2 ERR_BAD_ATTR_VALUE: {@code @maxAge} is not an unsigned ISO 8601 duration</li>
 * </ul>
 */
final class CredentialValidation {

    private static final String ATTR_ISSUER_SYSTEM = "issuerSystem";
    private static final String ATTR_ISSUER_ORGANIZATION = "issuerOrganization";
    private static final String ATTR_MAX_AGE = "maxAge";

    private CredentialValidation() { }

    static List<MetaDataException> validate(MetaRoot root) {
        List<MetaDataException> errors = new ArrayList<>();
        for (MetaData system : root.getChildren(MetaData.class, true)) {
            if (!SystemsNode.TYPE_SYSTEM.equals(system.getType())) continue;
            for (MetaData credential : system.getChildren(MetaData.class, true)) {
                if (!SystemsNode.TYPE_CREDENTIAL.equals(credential.getType())) continue;
                String label = "credential." + credential.getSubType() + " \"" + system.getShortName()
                    + "." + credential.getShortName() + "\"";
                if (credential.hasMetaAttr(ATTR_ISSUER_SYSTEM) && credential.hasMetaAttr(ATTR_ISSUER_ORGANIZATION)) {
                    errors.add(new MetaDataException(
                        label + " sets both @" + ATTR_ISSUER_SYSTEM + " and @" + ATTR_ISSUER_ORGANIZATION
                            + "; a credential has one issuer, so remove one.",
                        ErrorCode.ERR_BAD_ATTR_VALUE, credential.getSource()));
                }
                if (credential.hasMetaAttr(ATTR_MAX_AGE)) {
                    String maxAge = credential.getMetaAttr(ATTR_MAX_AGE).getValueAsString();
                    if (maxAge == null || !maxAge.startsWith("P")
                            || !ReportingConstants.ISO_DURATION_RE.matcher(maxAge).matches()) {
                        errors.add(new MetaDataException(
                            label + " attribute '@" + ATTR_MAX_AGE + "' has value '" + maxAge
                                + "', which is not an ISO 8601 duration (for example P365D, P1Y or PT12H).",
                            ErrorCode.ERR_BAD_ATTR_VALUE, credential.getSource()));
                    }
                }
            }
        }
        return errors;
    }
}

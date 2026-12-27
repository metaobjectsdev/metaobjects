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
import com.metaobjects.systems.SystemsConstants;
import com.metaobjects.systems.SystemsNode;
import com.metaobjects.validation.ReferenceFacet;
import com.metaobjects.validation.ReferenceMatch;
import com.metaobjects.validation.SymbolTable;

import java.util.ArrayList;
import java.util.Collections;
import java.util.IdentityHashMap;
import java.util.List;
import java.util.Set;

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
    private static final String TYPE_ORGANIZATION = "organization";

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

    private static MetaData declaringNodeFor(MetaData node, String attr) {
        Set<MetaData> seen = Collections.newSetFromMap(new IdentityHashMap<>());
        for (MetaData n = node; n != null && seen.add(n); n = n.hasSuperData() ? n.getSuperData() : null) {
            if (n.hasMetaAttr(attr, false)) return n;
        }
        return node;
    }

    /**
     * ADR-0070 Amendment 9 — a {@code role.service} may list a {@code role.token} in {@code @holds}
     * only when that token's {@code @heldBy} names the service role's system.
     */
    static List<MetaDataException> validateTokenHolds(MetaRoot root) {
        List<MetaDataException> errors = new ArrayList<>();
        SymbolTable table = null;
        ReferenceFacet holdsFacet = new ReferenceFacet(
            List.of(SystemsConstants.TYPE_ROLE), List.of(SystemsConstants.ROLE_SUBTYPE_TOKEN), false, false, null, null);
        ReferenceFacet heldByFacet = new ReferenceFacet(
            List.of(TYPE_ORGANIZATION, SystemsNode.TYPE_SYSTEM), null, false, false, null, null);
        for (MetaData system : root.getChildren(MetaData.class, true)) {
            if (!SystemsNode.TYPE_SYSTEM.equals(system.getType())) continue;
            for (MetaData role : system.getChildren(MetaData.class, true)) {
                if (!SystemsConstants.TYPE_ROLE.equals(role.getType())
                        || !SystemsConstants.ROLE_SUBTYPE_SERVICE.equals(role.getSubType())) continue;
                if (!role.hasMetaAttr(SystemsConstants.ROLE_ATTR_HOLDS)) continue;
                Object raw = role.getMetaAttr(SystemsConstants.ROLE_ATTR_HOLDS).getValue();
                List<String> refs = new ArrayList<>();
                if (raw instanceof String s) {
                    if (!s.isEmpty()) refs.add(s);
                } else if (raw instanceof List<?> many) {
                    for (Object v : many) if (v instanceof String s && !s.isEmpty()) refs.add(s);
                }
                if (refs.isEmpty()) continue;
                if (table == null) table = SymbolTable.build(root);
                MetaData roleDeclarer = declaringNodeFor(role, SystemsConstants.ROLE_ATTR_HOLDS);
                String rolePkg = References.effectivePackageOf(References.topLevelNodeOf(roleDeclarer));
                for (String ref : refs) {
                    ReferenceMatch found = table.lookup(roleDeclarer, ref, holdsFacet, rolePkg);
                    if (found.ambiguous() != null || found.path() == null || found.path().isEmpty()) continue;
                    MetaData token = found.path().get(found.path().size() - 1);
                    if (!SystemsConstants.TYPE_ROLE.equals(token.getType())
                            || !SystemsConstants.ROLE_SUBTYPE_TOKEN.equals(token.getSubType())) continue;
                    String tokenAddress = found.path().get(0).getName() + "." + token.getShortName();
                    MetaData heldByNode = null;
                    if (token.hasMetaAttr(SystemsConstants.ROLE_ATTR_HELD_BY)) {
                        Object heldRaw = token.getMetaAttr(SystemsConstants.ROLE_ATTR_HELD_BY).getValue();
                        if (heldRaw instanceof String heldByStr && !heldByStr.isEmpty()) {
                            MetaData tokenDeclarer = declaringNodeFor(token, SystemsConstants.ROLE_ATTR_HELD_BY);
                            String tokenPkg = References.effectivePackageOf(References.topLevelNodeOf(tokenDeclarer));
                            ReferenceMatch heldFound = table.lookup(tokenDeclarer, heldByStr, heldByFacet, tokenPkg);
                            if (heldFound.ambiguous() == null && heldFound.path() != null && !heldFound.path().isEmpty()) {
                                heldByNode = heldFound.path().get(heldFound.path().size() - 1);
                            }
                        }
                    }
                    if (heldByNode == system) continue;
                    String message = heldByNode == null
                        ? "role.service \"" + system.getShortName() + "." + role.getShortName() + "\" @"
                            + SystemsConstants.ROLE_ATTR_HOLDS + " \"" + tokenAddress + "\", which declares no @"
                            + SystemsConstants.ROLE_ATTR_HELD_BY
                            + "; a role may hold a token only when the token's @"
                            + SystemsConstants.ROLE_ATTR_HELD_BY + " names its system \"" + system.getName() + "\"."
                        : "role.service \"" + system.getShortName() + "." + role.getShortName() + "\" @"
                            + SystemsConstants.ROLE_ATTR_HOLDS + " \"" + tokenAddress + "\", whose @"
                            + SystemsConstants.ROLE_ATTR_HELD_BY + " is \"" + heldByNode.getName() + "\" ("
                            + heldByNode.getType() + "." + heldByNode.getSubType() + "), not system \""
                            + system.getName() + "\"; the owner of the token decides which system may hold it.";
                    errors.add(new MetaDataException(message, ErrorCode.ERR_TOKEN_NOT_HELD_BY_SYSTEM, role.getSource()));
                }
            }
        }
        return errors;
    }
}

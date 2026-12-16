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

import com.metaobjects.MetaData;

import java.util.List;

/**
 * One finding of a model rule. {@code code} is {@code ERR_<NAME>} or {@code WARN_<NAME>}, upper
 * case; a {@code WARN_} code may be reported at {@code error}. {@code node} is the node the finding
 * is about (the runner prints its package-qualified address); {@code path} is the address when the
 * finding is about something that is not a node (a settings key). At most one of the two.
 *
 * @param severity {@link #ERROR} or {@link #WARN}; anything else fails the rule ({@code ERR_MODEL_RULE_FAILED})
 */
public record ModelRuleFinding(String severity, String code, String message, MetaData node, String path) {

    /** Fails {@code verify}. */
    public static final String ERROR = "error";

    /** Advice; never fails {@code verify}. */
    public static final String WARN = "warn";

    /** The two severities a finding may have. */
    public static final List<String> SEVERITIES = List.of(ERROR, WARN);

    /** A finding about a node. */
    public static ModelRuleFinding at(String severity, String code, MetaData node, String message) {
        return new ModelRuleFinding(severity, code, message, node, null);
    }

    /** A finding about something that is not a node, named by {@code path}. */
    public static ModelRuleFinding atPath(String severity, String code, String path, String message) {
        return new ModelRuleFinding(severity, code, message, null, path);
    }
}

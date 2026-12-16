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

/**
 * What a rule may read beside the model. TypeScript passes the project's deploy settings
 * ({@code .metaobjects/settings.json}, ADR-0070), which only TypeScript reads; this port passes
 * none, so a rule here never sees settings.
 *
 * @param settings the project's settings; always {@code null} in this port
 */
public record ModelRuleContext(Object settings) {

    /** The context with nothing beside the model. */
    public static final ModelRuleContext EMPTY = new ModelRuleContext(null);
}

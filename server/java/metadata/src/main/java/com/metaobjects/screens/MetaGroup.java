/*
 * Copyright 2003 Doug Mealing LLC dba Meta Objects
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
package com.metaobjects.screens;

import com.metaobjects.MetaData;

import java.util.List;

/**
 * A named, ordered view group ({@code group.views}, ADR-0075) declared on an {@code object.*}.
 */
@SuppressWarnings("serial")
public class MetaGroup extends MetaData {

    public static final String TYPE_GROUP = "group";
    public static final String SUBTYPE_VIEWS = "views";
    public static final String ATTR_VIEWS = "views";
    public static final String ATTR_CONFIRM = "confirm";

    public static final String NAME_LIST = "list";
    public static final String NAME_VIEW = "view";
    public static final String NAME_CREATE = "create";
    public static final String NAME_UPDATE = "update";
    public static final String NAME_CHOICE = "choice";

    public static final List<String> BUILT_IN_ACTIONS = List.of(NAME_CREATE, NAME_UPDATE, "delete");

    public MetaGroup(String type, String subType, String name) {
        super(type, subType, name);
    }

    public MetaGroup(String subType, String name) {
        super(TYPE_GROUP, subType, name);
    }

    /** Effective {@code @views} entry strings in display order (ADR-0039: resolving). */
    public List<String> views() {
        return MetaGroups.effectiveViews(this);
    }
}

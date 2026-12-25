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

/**
 * A named, ordered group of an object's members ({@code group.members}, ADR-0075).
 */
@SuppressWarnings("serial")
public class MetaGroup extends MetaData {

    public static final String TYPE_GROUP = "group";
    public static final String SUBTYPE_MEMBERS = "members";

    public static final String NAME_CREATE = "create";
    public static final String NAME_UPDATE = "update";
    public static final String NAME_VIEW = "view";
    public static final String NAME_LIST = "list";
    public static final String NAME_CHOICE = "choice";

    public MetaGroup(String type, String subType, String name) {
        super(type, subType, name);
    }

    public MetaGroup(String subType, String name) {
        super(TYPE_GROUP, subType, name);
    }
}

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
 * One field entry inside a {@code group.members} ({@code member.field}, ADR-0075).
 */
@SuppressWarnings("serial")
public class MetaMember extends MetaData {

    public static final String TYPE_MEMBER = "member";
    public static final String SUBTYPE_FIELD = "field";

    public MetaMember(String type, String subType, String name) {
        super(type, subType, name);
    }

    public MetaMember(String subType, String name) {
        super(TYPE_MEMBER, subType, name);
    }
}

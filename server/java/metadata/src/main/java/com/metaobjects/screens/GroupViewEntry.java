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
 * One resolved entry of a view group ({@link MetaGroups#groupViews(MetaData, String)}).
 *
 * @param text         the entry text ({@code "id"}, {@code "id.link"}, {@code "customer"}, {@code "customer.contact"}, {@code "ship"}, {@code "create"})
 * @param field        the resolved effective {@code field.*} node when {@code kind == FIELD}, or {@code null}
 * @param view         the resolved effective {@code view.*} node when {@code kind == FIELD}, or {@code null}
 * @param kind         what kind of target this entry resolved to
 * @param relationship the resolved effective {@code relationship.*} node for {@code RELATIONSHIP} / {@code RELATIONSHIP_GROUP}, or {@code null}
 * @param targetGroup  the resolved effective {@code group.views} node on the relationship's target for {@code RELATIONSHIP_GROUP}, or {@code null}
 * @param action       the resolved {@code transition.action} or {@code operation.command} node for {@code ACTION}, or {@code null} for built-in CRUD actions
 * @param actionKind   which kind of action ({@code BUILTIN}, {@code TRANSITION}, {@code COMMAND}) when {@code kind == ACTION}, or {@code null}
 * @param section      the section {@code group.views} node this entry was opened from, or {@code null}
 */
public record GroupViewEntry(
        String text,
        MetaData field,
        MetaData view,
        GroupViewEntryKind kind,
        MetaData relationship,
        MetaData targetGroup,
        MetaData action,
        GroupViewActionKind actionKind,
        MetaData section) {

    /** Backwards-compatible constructor for direct field entries. */
    public GroupViewEntry(String text, MetaData field, MetaData view) {
        this(text, field, view, GroupViewEntryKind.FIELD, null, null, null, null, null);
    }
}

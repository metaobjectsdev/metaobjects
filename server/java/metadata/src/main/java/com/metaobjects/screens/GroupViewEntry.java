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
 * @param text  the entry text ({@code "id"}, {@code "id.link"}, {@code "orderNumber"})
 * @param field the resolved effective {@code field.*} node, or {@code null} when none exists
 * @param view  the resolved effective {@code view.*} node (explicitly named or the field's first
 *              declared view), or {@code null} meaning derived from the field's type
 */
public record GroupViewEntry(String text, MetaData field, MetaData view) {}

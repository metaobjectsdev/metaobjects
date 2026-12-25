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

import java.util.ArrayList;
import java.util.List;

/**
 * A hand-written screen ({@code place.page}, written {@code place}) at the document root or
 * nested as a step inside another place.
 */
@SuppressWarnings("serial")
public class MetaPlace extends MetaData {

    public static final String TYPE_PLACE = "place";
    public static final String SUBTYPE_PAGE = "page";
    public static final String ATTR_OPENS = "opens";

    public MetaPlace(String type, String subType, String name) {
        super(type, subType, name);
    }

    public MetaPlace(String subType, String name) {
        super(TYPE_PLACE, subType, name);
    }

    /** Effective {@code @opens} place names in declaration order (ADR-0039: resolving). */
    public List<String> opens() {
        return ScreenMaps.stringArrayAttr(this, ATTR_OPENS);
    }

    /** Effective nested step {@code place.page} children in declaration order. */
    public List<MetaPlace> steps() {
        List<MetaPlace> out = new ArrayList<>();
        for (MetaData c : MetaGroups.effectiveChildrenInOrder(this)) {
            if (TYPE_PLACE.equals(c.getType()) && SUBTYPE_PAGE.equals(c.getSubType()) && c instanceof MetaPlace p) {
                out.add(p);
            }
        }
        return out;
    }

    /**
     * Lift {@link MetaData#checkValidChild}'s same-type refusal so nested steps
     * ({@code place.page} inside {@code place.page}) are accepted per {@code spec/metamodel/screens.json}.
     */
    @Override
    protected void checkValidChild(MetaData data) {
        if (data != null && TYPE_PLACE.equals(data.getType())) {
            return;
        }
        super.checkValidChild(data);
    }
}

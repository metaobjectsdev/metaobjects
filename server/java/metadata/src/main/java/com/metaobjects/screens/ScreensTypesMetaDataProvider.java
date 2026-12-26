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

import com.metaobjects.attr.MetaAttribute;
import com.metaobjects.attr.StringAttribute;
import com.metaobjects.registry.MetaDataRegistry;
import com.metaobjects.registry.MetaDataTypeProvider;
import com.metaobjects.registry.spec.SpecMetamodelReader;

import java.util.Map;

/**
 * Screens pack ({@code metaobjects-screens}, ADR-0075): registers {@code group.views}
 * (default subtype {@code group}), admits {@code group.*} under every {@code object.*},
 * and admits {@code validator.*} under every {@code view.*}, single-sourced from
 * {@code spec/metamodel/screens.json}.
 */
public class ScreensTypesMetaDataProvider implements MetaDataTypeProvider {

    /** The pack's cross-port logical id, the {@code provider} of screens.json. */
    public static final String LOGICAL_ID = "metaobjects-screens";

    @Override
    public void registerTypes(MetaDataRegistry registry) {
        registry.registerType(MetaGroup.class, d -> {
            d.type(MetaGroup.TYPE_GROUP)
                .subType(MetaGroup.SUBTYPE_VIEWS)
                .description("A named, ordered list of views for one use of an object.")
                .optionalChild(MetaAttribute.TYPE_ATTR, "*", "*");
            d.optionalAttributeWithConstraints(MetaGroup.ATTR_VIEWS)
                .ofType(StringAttribute.SUBTYPE_STRING)
                .asArray();
        });

        registry.registerType(MetaPlace.class, d -> {
            d.type(MetaPlace.TYPE_PLACE)
                .subType(MetaPlace.SUBTYPE_PAGE)
                .description("A hand-written screen (a place a person can be) or a step, tab or pop-up inside another place.")
                .optionalChild(MetaAttribute.TYPE_ATTR, "*", "*")
                .optionalChild(MetaPlace.TYPE_PLACE, "*", "*");
            d.optionalAttributeWithConstraints(MetaPlace.ATTR_OPENS)
                .ofType(StringAttribute.SUBTYPE_STRING)
                .asArray();
        });

        registry.applyProviderExtends(SpecMetamodelReader.load(), LOGICAL_ID, Map.of());

        registry.setDefaultSubType(MetaGroup.TYPE_GROUP, MetaGroup.SUBTYPE_VIEWS);
        registry.setDefaultSubType(MetaPlace.TYPE_PLACE, MetaPlace.SUBTYPE_PAGE);
    }

    @Override
    public String getProviderId() {
        return "screens-types";
    }

    @Override
    public String[] getDependencies() {
        return new String[]{"core-types", "object-types", "view-types", "rules-types"};
    }

    @Override
    public String getDescription() {
        return "Screens (ADR-0075): named view groups (`group.views`) on objects, validators under views, places (`place.page`) at root or nested as steps, `@opens` on places, links and actions, and `@confirm` on actions.";
    }
}

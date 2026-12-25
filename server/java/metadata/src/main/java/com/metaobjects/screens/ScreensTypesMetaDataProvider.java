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
import com.metaobjects.registry.MetaDataRegistry;
import com.metaobjects.registry.MetaDataTypeProvider;
import com.metaobjects.registry.spec.SpecMetamodelReader;

import java.util.List;
import java.util.Map;

/**
 * Screens pack ({@code metaobjects-screens}, ADR-0075): registers {@code group.members}
 * (default subtype {@code group}) and {@code member.field} (default subtype {@code member}),
 * and admits {@code group.*} under every {@code object.*}, single-sourced from
 * {@code spec/metamodel/screens.json}.
 */
public class ScreensTypesMetaDataProvider implements MetaDataTypeProvider {

    /** The pack's cross-port logical id, the {@code provider} of screens.json. */
    public static final String LOGICAL_ID = "metaobjects-screens";

    @Override
    public void registerTypes(MetaDataRegistry registry) {
        registry.registerType(MetaGroup.class, d -> {
            d.type(MetaGroup.TYPE_GROUP)
                .subType(MetaGroup.SUBTYPE_MEMBERS)
                .description("A named, ordered set of an object's members for one use.")
                .optionalChild(MetaAttribute.TYPE_ATTR, "*", "*")
                .optionalChild(MetaMember.TYPE_MEMBER, "*", "*");
        });

        registry.registerType(MetaMember.class, d -> {
            d.type(MetaMember.TYPE_MEMBER)
                .subType(MetaMember.SUBTYPE_FIELD)
                .description("One entry of a group, naming a field of the owning object by its name.")
                .optionalChild(MetaAttribute.TYPE_ATTR, "*", "*")
                .parents(List.of(MetaGroup.TYPE_GROUP + "." + MetaGroup.SUBTYPE_MEMBERS));
        });

        registry.applyProviderExtends(SpecMetamodelReader.load(), LOGICAL_ID, Map.of());

        registry.setDefaultSubType(MetaGroup.TYPE_GROUP, MetaGroup.SUBTYPE_MEMBERS);
        registry.setDefaultSubType(MetaMember.TYPE_MEMBER, MetaMember.SUBTYPE_FIELD);
    }

    @Override
    public String getProviderId() {
        return "screens-types";
    }

    @Override
    public String[] getDependencies() {
        return new String[]{"core-types", "object-types"};
    }

    @Override
    public String getDescription() {
        return "Screens (ADR-0075): named, ordered field groups (group.members) and their field entries (member.field) on any object.*.";
    }
}

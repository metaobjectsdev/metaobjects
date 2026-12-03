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
package com.metaobjects.systems;

import com.metaobjects.MetaData;
import com.metaobjects.attr.BooleanAttribute;
import com.metaobjects.attr.StringAttribute;
import com.metaobjects.constraint.CustomConstraint;
import com.metaobjects.registry.MetaDataRegistry;
import com.metaobjects.registry.MetaDataTypeProvider;
import com.metaobjects.registry.TypeDefinitionBuilder;
import com.metaobjects.registry.spec.SpecMetamodelReader;

import java.util.Map;
import java.util.function.Consumer;

/**
 * Systems pack ({@code metaobjects-systems-core}, ADR-0070): the vocabulary that describes who
 * owns a system and what it is made of. {@code organization.*}, {@code system.*}, {@code app.*},
 * {@code build.*}, {@code resource.*} and {@code role.*}. Descriptions, structural children and
 * the reference facet on {@code @owner} / {@code @runsAs} / {@code @memberOf} / {@code @heldBy}
 * come from {@code spec/metamodel/systems.json}; this class registers the shape the loader
 * needs. The pack's {@code extends} (an organization and a system under {@code metadata.root})
 * is applied under the logical id, so leaving the pack out leaves neither the types nor the rule.
 */
public class SystemsTypesMetaDataProvider implements MetaDataTypeProvider {

    /** The pack's cross-port logical id, the {@code provider} of systems.json. */
    public static final String LOGICAL_ID = "metaobjects-systems-core";

    @Override
    public void registerTypes(MetaDataRegistry registry) {
        // organization
        base(registry, "organization", d -> { });
        sub(registry, "organization", "company", d -> d.optionalChild("organization", "unit", "*"));
        sub(registry, "organization", "unit", d -> d.optionalChild("organization", "unit", "*"));

        // system
        base(registry, "system", d -> str(d, "owner"));
        sub(registry, "system", "software", d -> {
            d.optionalChild("app", "*", "*");
            d.optionalChild("resource", "*", "*");
            d.optionalChild("role", "*", "*");
        });

        // app
        base(registry, "app", d -> {
            str(d, "runsAs");
            d.optionalChild("build", "*", "*");
        });
        sub(registry, "app", "service", d -> bool(d, "public"));
        sub(registry, "app", "client", d -> str(d, "shell"));
        sub(registry, "app", "job", d -> str(d, "schedule"));

        // build
        base(registry, "build", d -> { });
        sub(registry, "build", "image", d ->
            d.requiredAttributeWithConstraints("repository").ofType(StringAttribute.SUBTYPE_STRING).asSingle());

        // resource
        base(registry, "resource", d ->
            d.optionalAttributeWithConstraints("residency").ofType(StringAttribute.SUBTYPE_STRING)
                .withEnum("free", "confined"));
        sub(registry, "resource", "rdb", d ->
            d.optionalAttributeWithConstraints("schemas").ofType(StringAttribute.SUBTYPE_STRING).asArray());
        sub(registry, "resource", "keyValue", d -> bool(d, "volatile"));
        sub(registry, "resource", "objectStore", d -> bool(d, "publicRead"));
        sub(registry, "resource", "document", d -> { });
        sub(registry, "resource", "search", d -> { });
        sub(registry, "resource", "queue", d -> {
            bool(d, "ordered");
            bool(d, "deadLetter");
        });
        sub(registry, "resource", "stream", d -> { });
        sub(registry, "resource", "volume", d -> { });

        // role
        base(registry, "role", d -> {
            d.optionalAttributeWithConstraints("memberOf").ofType(StringAttribute.SUBTYPE_STRING).asArray();
            str(d, "credential");
        });
        sub(registry, "role", "service", d -> { });
        sub(registry, "role", "user", d -> { });
        sub(registry, "role", "group", d -> { });
        sub(registry, "role", "token", d -> str(d, "heldBy"));

        // The array-shape constraint a `.asArray()` attr generates is keyed on the DECLARING
        // subtype, and the loader's bare-string sugar looks it up by the node's OWN subtype.
        // @memberOf is declared once on role.base, so each concrete role subtype needs its key.
        for (String sub : new String[]{"service", "user", "group", "token"}) {
            registry.addConstraint(new CustomConstraint(
                "role." + sub + ".memberOf.array",
                "memberOf attribute must be an array on role." + sub,
                m -> "role".equals(m.getType()) && sub.equals(m.getSubType()),
                (m, v) -> true,
                "Array constraint validation"));
        }

        registry.applyProviderExtends(SpecMetamodelReader.load(), LOGICAL_ID, Map.of());
    }

    private static void str(TypeDefinitionBuilder d, String name) {
        d.optionalAttributeWithConstraints(name).ofType(StringAttribute.SUBTYPE_STRING).asSingle();
    }

    private static void bool(TypeDefinitionBuilder d, String name) {
        d.optionalAttributeWithConstraints(name).ofType(BooleanAttribute.SUBTYPE_BOOLEAN).asSingle();
    }

    private static void base(MetaDataRegistry registry, String type, Consumer<TypeDefinitionBuilder> body) {
        registry.registerType(SystemsNode.class, d -> {
            d.type(type).subType(MetaData.SUBTYPE_BASE)
                .description("Registry anchor for " + type + " nodes (ADR-0070)")
                .inheritsFrom(MetaData.TYPE_METADATA, MetaData.SUBTYPE_BASE);
            body.accept(d);
        });
    }

    private static void sub(MetaDataRegistry registry, String type, String subType,
                            Consumer<TypeDefinitionBuilder> body) {
        registry.registerType(SystemsNode.class, d -> {
            d.type(type).subType(subType)
                .description(type + "." + subType + " (ADR-0070)")
                .inheritsFrom(type, MetaData.SUBTYPE_BASE);
            body.accept(d);
        });
    }

    @Override
    public String getProviderId() {
        return "systems-types";
    }

    @Override
    public String[] getDependencies() {
        return new String[]{"core-types"};
    }

    @Override
    public String getDescription() {
        return "Systems Types (organization, system, app, build, resource, role) — ADR-0070";
    }
}

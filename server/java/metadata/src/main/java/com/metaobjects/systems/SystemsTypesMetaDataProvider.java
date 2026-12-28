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
 * {@code build.*}, {@code resource.*}, {@code role.*}, {@code grant.*} and {@code credential.*}. Descriptions, structural children and
 * the reference facet on {@code @owner} / {@code @runsAs} / {@code @memberOf} / {@code @heldBy}
 * come from {@code spec/metamodel/systems.json}; this class registers the shape the loader
 * needs. The pack's {@code extends} (an organization and a system under {@code metadata.root})
 * is applied under the logical id, so leaving the pack out leaves neither the types nor the rule.
 * It also registers the systems model rules ({@link SystemsRules}: {@code apis}, {@code extracts},
 * {@code schedules}; ADR-0070 Amendment 5), which {@code metaobjects:verify} runs.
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
            d.optionalChild("credential", "*", "*");
        });

        // app
        base(registry, "app", d -> {
            str(d, "runsAs");
            d.optionalChild("build", "*", "*");
        });
        sub(registry, "app", "service", d -> {
            bool(d, "public");
            strArray(d, "provides");
        });
        sub(registry, "app", "client", d -> str(d, "shell"));
        sub(registry, "app", "job", d -> {
            str(d, "schedule");
            str(d, "timeZone");
            strArray(d, "onMessages");
            strArray(d, "onEvents");
            strArray(d, "onFiles");
            strArray(d, "provides");
            str(d, "extracts");
        });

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
        sub(registry, "resource", "objectStore", d -> {
            bool(d, "publicRead");
            strArray(d, "carries");
        });
        sub(registry, "resource", "document", d -> { });
        sub(registry, "resource", "search", d -> { });
        sub(registry, "resource", "queue", d -> {
            bool(d, "ordered");
            bool(d, "deadLetter");
            strArray(d, "carries");
        });
        sub(registry, "resource", "stream", d -> strArray(d, "carries"));
        sub(registry, "resource", "volume", d -> { });

        // role
        base(registry, "role", d -> {
            d.optionalAttributeWithConstraints("memberOf").ofType(StringAttribute.SUBTYPE_STRING).asArray();
            str(d, "credential");
            d.optionalChild("grant", "*", "*");
        });
        sub(registry, "role", "service", d -> strArray(d, "holds"));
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

        // A credential a role presents that the model cannot derive. It never holds a value:
        // the key's name in its store is a setting. keyPair and certificate are reserved.
        base(registry, "credential", d -> {
            str(d, "issuerSystem");
            str(d, "issuerOrganization");
            str(d, "maxAge");
        });
        sub(registry, "credential", "secret", d -> { });

        // What a role may do: one grant per resource or API it uses. A grant on a resource
        // names it in @resource; the reference facets (kind, same system) come from
        // systems.json.
        base(registry, "grant", d -> { });
        sub(registry, "grant", "rdb", d -> {
            required(d, "resource");
            str(d, "schema");
            access(d, "owner", "readWrite", "read");
            bool(d, "maintain");
            str(d, "credential");
        });
        sub(registry, "grant", "keyValue", d -> {
            required(d, "resource");
            str(d, "keyPrefix");
            access(d, "readWrite", "read");
            str(d, "credential");
        });
        sub(registry, "grant", "objectStore", d -> {
            required(d, "resource");
            str(d, "prefix");
            access(d, "read", "write", "readWrite", "manage");
            str(d, "credential");
        });
        sub(registry, "grant", "volume", d -> {
            required(d, "resource");
            access(d, "readWrite", "read");
        });
        sub(registry, "grant", "document", d -> {
            required(d, "resource");
            str(d, "collection");
            access(d, "readWrite", "read");
            str(d, "credential");
        });
        sub(registry, "grant", "search", d -> {
            required(d, "resource");
            str(d, "index");
            access(d, "read", "write", "manage");
            str(d, "credential");
        });
        sub(registry, "grant", "queue", d -> {
            required(d, "resource");
            access(d, "publish", "consume");
            str(d, "credential");
        });
        sub(registry, "grant", "stream", d -> {
            required(d, "resource");
            access(d, "publish", "consume");
            str(d, "credential");
        });
        sub(registry, "grant", "api", d -> {
            required(d, "api");
            d.optionalAttributeWithConstraints("operations").ofType(StringAttribute.SUBTYPE_STRING).asArray();
            str(d, "credential");
        });

        // The document and search sources (ADR-0007's paradigms): sources, backed by their
        // MetaSource subclasses, registered here because they are systems vocabulary.
        com.metaobjects.source.DocumentSource.registerTypes(registry);
        com.metaobjects.source.SearchSource.registerTypes(registry);
        registry.applyProviderExtends(SpecMetamodelReader.load(), LOGICAL_ID, Map.of());

        // ADR-0070 Amendment 5: the whole-model rules `verify` runs over this vocabulary, under the
        // pack's cross-port logical id, so a diagnostic about one names the provider as every port does.
        registry.registerModelRule(SystemsRules.APIS, LOGICAL_ID);
        registry.registerModelRule(SystemsRules.EXTRACTS, LOGICAL_ID);
        registry.registerModelRule(SystemsRules.SCHEDULES, LOGICAL_ID);
        registry.registerModelRule(SystemsRules.SECURITY, LOGICAL_ID);
        registry.registerModelRule(SystemsRules.TRIGGERS, LOGICAL_ID);
    }

    private static void str(TypeDefinitionBuilder d, String name) {
        d.optionalAttributeWithConstraints(name).ofType(StringAttribute.SUBTYPE_STRING).asSingle();
    }

    private static void strArray(TypeDefinitionBuilder d, String name) {
        d.optionalAttributeWithConstraints(name).ofType(StringAttribute.SUBTYPE_STRING).asArray();
    }

    private static void required(TypeDefinitionBuilder d, String name) {
        d.requiredAttributeWithConstraints(name).ofType(StringAttribute.SUBTYPE_STRING).asSingle();
    }

    private static void access(TypeDefinitionBuilder d, String... values) {
        d.requiredAttributeWithConstraints("access").ofType(StringAttribute.SUBTYPE_STRING).withEnum(values);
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
        return "Systems Types (organization, system, app, build, resource, role, grant, credential) — ADR-0070, experimental";
    }
}

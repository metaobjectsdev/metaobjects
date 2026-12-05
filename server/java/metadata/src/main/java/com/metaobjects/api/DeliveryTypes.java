/*
 * Copyright 2026 Doug Mealing LLC dba Meta Objects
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
package com.metaobjects.api;

import com.metaobjects.MetaData;
import com.metaobjects.attr.StringAttribute;
import com.metaobjects.registry.MetaDataRegistry;
import com.metaobjects.registry.TypeDefinitionBuilder;

import java.util.function.Consumer;

/** Registers {@code api.eventing}, {@code api.batch}, their operations and bindings; text and children come from {@code spec/metamodel/api.json}. */
public final class DeliveryTypes {

    private DeliveryTypes() {
    }

    public static void registerTypes(MetaDataRegistry registry) {
        type(registry, DeliveryApi.class, ApiConstants.TYPE_API, ApiConstants.API_SUBTYPE_EVENTING, d ->
            d.optionalChild(ApiConstants.TYPE_OPERATION, ApiConstants.OPERATION_SUBTYPE_EVENT, "*"));
        type(registry, DeliveryApi.class, ApiConstants.TYPE_API, ApiConstants.API_SUBTYPE_BATCH, d -> {
            d.optionalChild(ApiConstants.TYPE_OPERATION, ApiConstants.OPERATION_SUBTYPE_EXPORT, "*");
            d.optionalChild(ApiConstants.TYPE_OPERATION, ApiConstants.OPERATION_SUBTYPE_IMPORT, "*");
        });

        type(registry, DeliveryOperation.class, ApiConstants.TYPE_OPERATION, ApiConstants.OPERATION_SUBTYPE_EVENT, d -> {
            d.optionalChild(ApiConstants.TYPE_BINDING, ApiConstants.BINDING_SUBTYPE_MESSAGING, "*");
            required(d, ApiConstants.ATTR_OUTPUT_REF);
            optional(d, ApiConstants.ATTR_KEY);
        });
        type(registry, DeliveryOperation.class, ApiConstants.TYPE_OPERATION, ApiConstants.OPERATION_SUBTYPE_EXPORT, d -> {
            d.optionalChild(ApiConstants.TYPE_BINDING, ApiConstants.BINDING_SUBTYPE_FILE, "*");
            required(d, ApiConstants.ATTR_OUTPUT_REF);
            d.requiredAttributeWithConstraints(ApiConstants.ATTR_FREQUENCY).ofType(StringAttribute.SUBTYPE_STRING)
                .withEnum(ApiConstants.FREQUENCIES.toArray(new String[0]));
            optional(d, ApiConstants.ATTR_AVAILABLE_BY);
        });
        type(registry, DeliveryOperation.class, ApiConstants.TYPE_OPERATION, ApiConstants.OPERATION_SUBTYPE_IMPORT, d -> {
            d.optionalChild(ApiConstants.TYPE_BINDING, ApiConstants.BINDING_SUBTYPE_FILE, "*");
            required(d, ApiConstants.ATTR_INPUT_REF);
            d.requiredAttributeWithConstraints(ApiConstants.ATTR_FREQUENCY).ofType(StringAttribute.SUBTYPE_STRING)
                .withEnum(ApiConstants.FREQUENCIES.toArray(new String[0]));
        });

        type(registry, DeliveryBinding.class, ApiConstants.TYPE_BINDING, ApiConstants.BINDING_SUBTYPE_MESSAGING, d ->
            enumAttr(d, false, ApiConstants.ATTR_PROTOCOL, "kafka", "amqp", "mqtt", "sqs"));
        type(registry, DeliveryBinding.class, ApiConstants.TYPE_BINDING, ApiConstants.BINDING_SUBTYPE_FILE, d -> {
            enumAttr(d, true, ApiConstants.ATTR_TRANSPORT, "sftp", "objectStore");
            optional(d, ApiConstants.ATTR_PATH);
            required(d, ApiConstants.ATTR_FILE_NAME);
            enumAttr(d, true, ApiConstants.ATTR_FORMAT, "csv", "jsonLines", "parquet");
            enumAttr(d, false, ApiConstants.ATTR_COMPRESSION, "none", "gzip");
            enumAttr(d, false, ApiConstants.ATTR_COMPLETION, "rename", "marker", "none");
            enumAttr(d, false, ApiConstants.ATTR_ENCRYPTION, "none", "pgp");
        });
    }

    private static void type(MetaDataRegistry registry, Class<? extends MetaData> nodeClass, String type, String subType,
                             Consumer<TypeDefinitionBuilder> body) {
        registry.registerType(nodeClass, d -> {
            d.type(type).subType(subType)
                .description(type + "." + subType + " (ADR-0030)")
                .inheritsFrom(type, MetaData.SUBTYPE_BASE);
            body.accept(d);
        });
    }

    private static void optional(TypeDefinitionBuilder d, String name) {
        d.optionalAttributeWithConstraints(name).ofType(StringAttribute.SUBTYPE_STRING).asSingle();
    }

    private static void required(TypeDefinitionBuilder d, String name) {
        d.requiredAttributeWithConstraints(name).ofType(StringAttribute.SUBTYPE_STRING).asSingle();
    }

    private static void enumAttr(TypeDefinitionBuilder d, boolean required, String name, String... values) {
        (required ? d.requiredAttributeWithConstraints(name) : d.optionalAttributeWithConstraints(name))
            .ofType(StringAttribute.SUBTYPE_STRING).withEnum(values);
    }
}

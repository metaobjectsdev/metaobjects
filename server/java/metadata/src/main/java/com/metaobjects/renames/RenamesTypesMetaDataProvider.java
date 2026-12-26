package com.metaobjects.renames;

import com.metaobjects.attr.PropertiesAttribute;
import com.metaobjects.registry.MetaDataRegistry;
import com.metaobjects.registry.MetaDataTypeProvider;

/**
 * The renames pack ({@code metaobjects-renames}, ADR-0076): the one common attr
 * {@code @renamedFrom}, accepted on every metatype. Its description is single-sourced from
 * {@code spec/metamodel/renames.json}.
 */
public class RenamesTypesMetaDataProvider implements MetaDataTypeProvider {

    /** The pack's cross-port logical id, the {@code provider} of renames.json. */
    public static final String LOGICAL_ID = "metaobjects-renames";

    /** This port's provider id. */
    public static final String PROVIDER_ID = "renames-types";

    @Override
    public void registerTypes(MetaDataRegistry registry) {
        registry.registerCommonAttribute(RenamedFrom.ATTR_RENAMED_FROM, PropertiesAttribute.SUBTYPE_PROPERTIES, false);
    }

    @Override
    public String getProviderId() {
        return PROVIDER_ID;
    }

    @Override
    public String[] getDependencies() {
        return new String[]{"core-types"};
    }

    @Override
    public String getDescription() {
        return "Renames (ADR-0076): the common attr `@renamedFrom`, which says what name an item had before.";
    }
}

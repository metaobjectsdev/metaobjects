package com.metaobjects.source;

import com.metaobjects.attr.StringAttribute;
import com.metaobjects.registry.MetaDataRegistry;

/**
 * Search-index source metadata ({@code source.search}), ADR-0007's {@code search} paradigm.
 *
 * <p>Registered by the systems provider ({@code metaobjects-systems-core}, ADR-0070), not
 * core: {@code @resource} names the store, the second attr the store-side name. No generator
 * writes from it yet.</p>
 */
public class SearchSource extends MetaSource {

    /** Search-index source subtype constant. */
    public static final String SUBTYPE_SEARCH = "search";

    public SearchSource(String name) {
        super(SUBTYPE_SEARCH, name);
    }

    /** Register the concrete {@code source.search} subtype. */
    public static void registerTypes(MetaDataRegistry registry) {
        registry.registerType(SearchSource.class, def -> def.type(TYPE_SOURCE).subType(SUBTYPE_SEARCH)
            .description("Search-index source — records kept in a search index")
            .inheritsFrom(TYPE_SOURCE, SUBTYPE_BASE)
            .optionalAttributeWithConstraints("resource").ofType(StringAttribute.SUBTYPE_STRING).asSingle()
            .optionalAttributeWithConstraints("index").ofType(StringAttribute.SUBTYPE_STRING).asSingle());
    }
}

package com.metaobjects.source;

import com.metaobjects.attr.StringAttribute;
import com.metaobjects.registry.MetaDataRegistry;

/**
 * Document-store source metadata ({@code source.document}), ADR-0007's {@code document} paradigm.
 *
 * <p>Registered by the systems provider ({@code metaobjects-systems-core}, ADR-0070), not
 * core: {@code @resource} names the store, the second attr the store-side name. No generator
 * writes from it yet.</p>
 */
public class DocumentSource extends MetaSource {

    /** Document-store source subtype constant. */
    public static final String SUBTYPE_DOCUMENT = "document";

    public DocumentSource(String name) {
        super(SUBTYPE_DOCUMENT, name);
    }

    /** Register the concrete {@code source.document} subtype. */
    public static void registerTypes(MetaDataRegistry registry) {
        registry.registerType(DocumentSource.class, def -> def.type(TYPE_SOURCE).subType(SUBTYPE_DOCUMENT)
            .description("Document-store source — records kept as documents in a collection")
            .inheritsFrom(TYPE_SOURCE, SUBTYPE_BASE)
            .optionalAttributeWithConstraints("resource").ofType(StringAttribute.SUBTYPE_STRING).asSingle()
            .optionalAttributeWithConstraints("collection").ofType(StringAttribute.SUBTYPE_STRING).asSingle());
    }
}

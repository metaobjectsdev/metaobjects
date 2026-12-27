package com.metaobjects.registry;

import com.metaobjects.validation.ReferenceFacet;

/** Lets a test provider in another package give an attr its reference facet. */
public final class AttrRefs {

    private AttrRefs() {}

    public static void give(TypeDefinitionBuilder def, String attrName, ReferenceFacet ref) {
        def.attrRef(attrName, ref);
    }
}

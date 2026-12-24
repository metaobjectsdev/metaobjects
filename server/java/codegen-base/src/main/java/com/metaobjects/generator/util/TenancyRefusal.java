package com.metaobjects.generator.util;

import com.metaobjects.generator.Generator;
import com.metaobjects.generator.GeneratorException;
import com.metaobjects.loader.MetaDataLoader;

/**
 * ADR-0072 section 6: a project that sets {@code tenancy} gets no unscoped data access from this
 * port. Every Java and Kotlin generator whose output reads or writes rows calls this first; the
 * others (models, tables, names, prompts, docs) keep running, because nothing they emit can cross a
 * tenant.
 */
public final class TenancyRefusal {

    private TenancyRefusal() {}

    /** Refuse {@code generator} when the loaded project sets {@code tenancy}. */
    public static void refuseDataAccess(Generator generator, MetaDataLoader loader) {
        if (!loader.getRoot().isTenancySet()) return;
        throw new GeneratorException("`tenancy` is set in .metaobjects/config.json, and the Java and Kotlin "
            + "ports do not scope generated data access to a tenant yet, so this generator refuses to run: "
            + generator.getClass().getSimpleName() + ". Generate data access with the TypeScript port, or take "
            + "this generator out of the run.");
    }
}

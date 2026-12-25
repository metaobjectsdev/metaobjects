package com.metaobjects.generator.util;

import com.metaobjects.generator.Generator;
import com.metaobjects.generator.GeneratorException;
import com.metaobjects.loader.MetaDataLoader;

/**
 * What the Java and Kotlin ports refuse rather than generate wrongly: unscoped data access in a
 * project that sets {@code tenancy} (ADR-0072 section 6), and updates and deletes in one that lists
 * {@code appendOnly} objects (ADR-0074). Every Java and Kotlin generator whose output reads or writes rows calls this first; the
 * others (models, tables, names, prompts, docs) keep running, because nothing they emit reads or
 * writes a row.
 */
public final class TenancyRefusal {

    private TenancyRefusal() {}

    /** Refuse {@code generator} when the loaded project sets {@code tenancy} or lists {@code appendOnly} objects. */
    public static void refuseDataAccess(Generator generator, MetaDataLoader loader) {
        if (loader.getRoot().isAppendOnlySet() && !loader.getRoot().isTenancySet()) {
            throw new GeneratorException("`appendOnly` lists objects in .metaobjects/config.json, and the Java and "
                + "Kotlin ports do not leave the update and delete of a listed object out yet, so this generator "
                + "refuses to run: " + generator.getClass().getSimpleName() + ". Generate data access with the "
                + "TypeScript port, or take this generator out of the run.");
        }
        if (!loader.getRoot().isTenancySet()) return;
        throw new GeneratorException("`tenancy` is set in .metaobjects/config.json, and the Java and Kotlin "
            + "ports do not scope generated data access to a tenant yet, so this generator refuses to run: "
            + generator.getClass().getSimpleName() + ". Generate data access with the TypeScript port, or take "
            + "this generator out of the run.");
    }
}

package com.metaobjects.generator.util;

import com.metaobjects.generator.Generator;
import com.metaobjects.generator.GeneratorException;
import com.metaobjects.loader.MetaDataLoader;

/**
 * What the Java and Kotlin ports refuse rather than generate wrongly: unscoped data access in a
 * project that sets {@code tenancy} (ADR-0072 section 6), and a policy never asked about the row
 * in one that sets {@code api.rowCheck: on} (ADR-0073). Every Java and Kotlin generator whose
 * output reads or writes rows calls this first; the others (models, tables, names, prompts, docs)
 * keep running, because nothing they emit reads or writes a row.
 */
public final class TenancyRefusal {

    private TenancyRefusal() {}

    /** Refuse {@code generator} when the loaded project sets {@code tenancy} or {@code api.rowCheck: on}. */
    public static void refuseDataAccess(Generator generator, MetaDataLoader loader) {
        String setting = loader.getRoot().isTenancySet() ? "tenancy"
            : loader.getRoot().getApiSettings().rowCheck() ? "api.rowCheck" : null;
        if (setting == null) return;
        throw new GeneratorException(
            PortGaps.of(generator.getClass()).stop(setting, generator.getClass().getSimpleName()));
    }
}

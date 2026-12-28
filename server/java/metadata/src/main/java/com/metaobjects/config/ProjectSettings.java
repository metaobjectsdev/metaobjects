package com.metaobjects.config;

import com.metaobjects.MetaRoot;
import com.metaobjects.database.PhysicalNaming;

import java.util.Optional;

/**
 * Sets a project's {@code .metaobjects/config.json} settings on a loaded root, so every
 * generator and runtime downstream of that load reads one setting: physical naming
 * (ADR-0058), the wire form (ADR-0019 Amendment 2), the enum storage defaults, the
 * {@code api}, {@code rules}, {@code migrate} and {@code timers} blocks, and whether
 * {@code tenancy} is set. Each setting a config does not carry, or every setting when there
 * is no config, takes its default.
 *
 * <p>Every Java entry point calls this — {@code mvn metaobjects:generate}, the {@code cli}
 * jar's {@code gen} command, {@link com.metaobjects.loader.MetaDataLoader#fromDirectory},
 * {@link com.metaobjects.loader.MetaDataLoader#fromUris}, and the Spring runtime — so every
 * load path applies the file the same way.</p>
 */
public final class ProjectSettings {

    private ProjectSettings() {
    }

    /** Set each setting of {@code config} (or its default) on {@code root}. */
    public static void apply(MetaRoot root, Optional<NeutralConfig> config) {
        root.setPhysicalNaming(config.map(NeutralConfig::getPhysicalNaming).orElse(PhysicalNaming.DEFAULT));
        root.setWireFormat(config.map(NeutralConfig::getWireFormat).orElse(WireFormat.DEFAULT));
        root.setEnumDefaults(config.map(NeutralConfig::getEnumDefaults).orElse(EnumDefaults.DEFAULT));
        root.setApiSettings(config.map(NeutralConfig::getApiSettings).orElse(ApiSettings.DEFAULT));
        // Whether the project sets `tenancy` (ADR-0072): the data-access generators then refuse.
        root.setTenancySet(config.map(NeutralConfig::isTenancySet).orElse(false));
        root.setRulesSettings(config.map(NeutralConfig::getRulesSettings).orElse(RulesSettings.DEFAULT));
        root.setMigrateSettings(config.map(NeutralConfig::getMigrateSettings).orElse(MigrateSettings.DEFAULT));
        root.setTimersSettings(config.map(NeutralConfig::getTimersSettings).orElse(TimersSettings.DEFAULT));
    }
}

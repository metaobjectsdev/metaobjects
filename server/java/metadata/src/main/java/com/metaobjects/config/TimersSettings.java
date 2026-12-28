package com.metaobjects.config;

import com.metaobjects.MetaData;
import com.metaobjects.MetaRoot;

/** Project {@code timers} setting in {@code .metaobjects/config.json}; absent or false is off. */
public record TimersSettings(boolean generate) {

    public static final TimersSettings DEFAULT = new TimersSettings(false);

    public static TimersSettings of(MetaData node) {
        for (MetaData n = node; n != null; n = n.getParent()) {
            if (n instanceof MetaRoot root) return root.getTimersSettings();
        }
        return DEFAULT;
    }
}

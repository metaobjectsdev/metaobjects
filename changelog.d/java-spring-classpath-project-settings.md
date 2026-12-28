- **java (metadata, core-spring), fix: Spring runtime applies every `.metaobjects/config.json`
  setting from the classpath the same way as from disk.** Previously, `MetaDataLoaderConfiguration`
  parsed the packaged `classpath:.metaobjects/config.json` (or `metaobjects.physical-naming-config`)
  once and forwarded only `naming`, `timers`, and `dependencies`; `wire`, `enums`, `api`, `tenancy`,
  `rules`/`verify`, and `migrate` stayed at their defaults unless a `.metaobjects/config.json` also
  lay on disk above a `file:` metadata source. `MetaDataLoader.fromDirectory`, `fromUris`, and
  `MetaDataLoaderConfiguration` now read `.metaobjects/config.json` once and apply every setting
  through `ProjectSettings.apply`, regardless of whether the file came from the classpath or from
  disk. Startup fails with a message naming both the file location and the setting when an explicit
  location is missing or unreadable (including a directory), when the JSON is malformed, or when any
  setting (including an unknown `naming` strategy) is invalid; an absent default
  `classpath:.metaobjects/config.json` stays silent, and codegen-only keys remain ignored at
  runtime. `metaobjects.metadata-sources` entries now resolve through the same resource locator so
  `classpath:` (including inside packaged JARs), `file:`, and plain file paths all work, and a
  missing named source fails startup naming the entry. Projects loading from disk or with no config
  see no change.

  **Upgrading packaged Spring apps (Java and Kotlin):** if your packaged `.metaobjects/config.json`
  already set `wire`, `enums`, `api`, `rules`/`verify`, `migrate`, or `tenancy`, runtime code reading
  those settings from `MetaRoot` (for example `EnumLength.resolveMaxLength`, `WireFormat.of`, or
  `ApiSettings.of`) now receives the configured values instead of the defaults. To keep the old
  default behavior, omit or reset those keys in the packaged config file (or point
  `metaobjects.physical-naming-config` at a runtime config with only the settings you want).

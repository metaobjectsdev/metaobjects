- **java/kotlin: Maven plugin reads `libraries` from `.metaobjects/config.json`.**
  `NeutralConfig` and `AbstractMetaDataMojo` now read the port-neutral `libraries` setting in
  `.metaobjects/config.json` across every Maven goal (`generate`, `verify`, `fmt`, and sibling
  goals), combining it with any `<loader><libraries>` entries in `pom.xml` without duplicates.
  An unknown library name in either file stops the build with `ERR_UNKNOWN_LIBRARY`, naming the
  unknown token, the file it came from, and the available library tokens.

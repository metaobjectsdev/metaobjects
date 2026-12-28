- **Loader (all five languages): refuse nested objects and nulls inside declared `properties` map attributes, and keep structured values in Java's free `attr.properties` bags.**
  Writing a nested object or an empty (`null`) value as the value of a key inside a declared
  `properties`-typed map attribute (such as `@enumDoc`, `@enumAlias`, `@stringValueMap`, or any
  provider-declared `properties` attribute), whether inline or as an `attr.properties` child in JSON
  or YAML (including overlays), is now refused with `ERR_BAD_ATTR_VALUE` in TypeScript, Python,
  Java/Kotlin, C#, and Rust. Previously such a nested object or null loaded without error — Java
  silently turned a nested object into text while the other languages stopped sorting the map's keys.
  The error names the node, the attribute, and the offending key and states that each value must be
  a single text, number, or true/false.

  In Java, `PropertiesAttribute` now stores its entries in a `Map<String, Object>` (`DataTypes.OBJECT`)
  rather than stringifying every value through `java.util.Properties`, so undeclared `attr.properties`
  escape-hatch bags preserve lists, nested objects, numbers, booleans, and nulls on load and across
  canonical JSON round-trips, matching the other ports.

  Upgrading: A model that previously placed a nested object or `null` inside a declared `properties`
  map attribute will now fail to load; replace each nested object or empty entry with a single text,
  number, or true/false value (or omit unset keys). A project whose own provider declares a
  `properties`-typed attribute that must hold lists, nested objects, or nulls will also stop loading;
  declare that attribute without the `properties` value type (omit `valueType` in TypeScript, pass
  `value_type=None` in Python, `ValueType: null` in C#, `None` in Rust, or `optionalAttribute(name)`
  without `.ofType("properties")` in Java/Kotlin) so strict load still recognizes the attribute name
  while allowing structured values. In Java code reading a `PropertiesAttribute`, read its value as
  `Map<?, ?>` rather than casting to `java.util.Properties` (constructing one from
  `java.util.Properties` still works).

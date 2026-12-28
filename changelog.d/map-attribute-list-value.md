- **Loader (all five languages): refuse list and null values inside declared `properties` map attributes.**
  Writing a list or an empty (`null`) value as the value of a key inside a declared `properties`-typed
  map attribute (such as `@enumDoc`, `@enumAlias`, `@stringValueMap`, or any provider-declared
  `properties` attribute), whether inline or as an `attr.properties` child in JSON or YAML (including
  overlays), is now refused with `ERR_BAD_ATTR_VALUE` in TypeScript, Python, Java/Kotlin, C#, and
  Rust. Previously such a list or null loaded without error — Java silently turned a list into JSON
  text while the other languages stopped sorting the map's keys. The error names the node, the
  attribute, and the offending key and states that each value must be a single text, number, or
  true/false. Undeclared `attr.properties` escape-hatch bags remain free-form and load unchanged,
  lists and nulls included.

  Upgrading: A model that previously placed a list or `null` inside `@enumDoc`, `@enumAlias`, or
  `@stringValueMap` will now fail to load. Replace each list or empty entry with a single text,
  number, or true/false value — for example, in `@enumAlias` write one entry per alias mapping to
  the canonical member (`{ "hi": "HIGH", "high": "HIGH" }`) rather than a list of aliases, and in
  `@enumDoc` write a single description string per member (or drop undocumented keys instead of
  writing `null`). A project whose own provider declares a `properties`-typed attribute that must
  hold lists, nested objects, or nulls will also stop loading; declare that attribute without the
  `properties` value type (omit `valueType` in TypeScript, pass `value_type=None` in Python,
  `ValueType: null` in C#, `None` in Rust, or `optionalAttribute(name)` without `.ofType("properties")`
  in Java/Kotlin) so strict load still recognizes the attribute name while allowing structured values.

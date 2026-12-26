- **Loader (all five languages): refuse list values inside declared `properties` map attributes.**
  Writing a list as the value of a key inside a declared `properties`-typed map attribute (such as
  `@enumDoc`, `@enumAlias`, or `@stringValueMap`), whether inline or as an `attr.properties` child
  in JSON or YAML (including overlays), is now refused with `ERR_BAD_ATTR_VALUE` in TypeScript,
  Python, Java/Kotlin, C#, and Rust. Previously such a list loaded without error — Java silently
  turned it into JSON text while the other languages stopped sorting the map's keys. The error names
  the node, the attribute, and the offending key and states that each value must be a single text,
  number, or true/false. Undeclared `attr.properties` escape-hatch bags remain free-form and load
  unchanged.

  Upgrading: A model that previously placed a list inside `@enumDoc`, `@enumAlias`, or
  `@stringValueMap` will now fail to load. Replace each list entry with a single text, number, or
  true/false value — for example, in `@enumAlias` write one entry per alias mapping to the canonical
  member (`{ "hi": "HIGH", "high": "HIGH" }`) rather than a list of aliases, and in `@enumDoc` write
  a single description string per member.

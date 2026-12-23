- **Kotlin (`codegen-kotlin`): the entity generator can write a builder on a projection.** Set
  `<emitProjectionBuilder>true</emitProjectionBuilder>` in the `<args>` of `KotlinEntityGenerator` and
  each `object.projection` data class gets the nested `Builder` and `builder()` that entities and
  value objects already have, for a Java caller that builds one itself. Off by default, and generated
  output is unchanged when it is off. The row of an `object.report` never has one.

- **Kotlin (`codegen-kotlin`): the repository of an entity with a field that is both `@required` and
  `@autoSet` compiles.** Its `applyAutoSetColumns` wrote a nullable value into a non-null column.
  `insertPreserving` now refuses a missing value for such a field by name.

- **codegen-kotlin: every generator now routes Exposed table column references through
  `KotlinNaming.safeColumnProperty`.** Previously `KotlinExposedTableGenerator` suffixed fields
  colliding with Exposed `Table` members (such as `source` to `sourceColumn`), while
  `KotlinGenUtil.insertColumnLine`, `KotlinSpringControllerGenerator` (create, update, TPH, M:N,
  and primary-key lookups), `KotlinRepositoryGenerator`, and `KotlinRelationsGenerator` still
  referenced the bare field name and failed to compile. Projects without fields matching
  `RESERVED_TABLE_MEMBERS` (or `RESERVED_TABLE_MEMBERS_EXPOSED_1X` under `exposedApi=1`) are
  unchanged. Generated-output change — regenerate to pick it up.

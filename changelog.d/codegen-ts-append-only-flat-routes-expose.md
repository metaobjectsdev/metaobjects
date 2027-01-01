- **codegen-ts: `routesFile()` and `routesFileHono()` accept an `@appendOnly` entity whose
  `expose` leaves out `update` and `delete`.** The flat mounts emit an `expose` member, so a
  read-only-plus-create `expose` makes a routes file in which no mounted verb changes or deletes
  a row. They still refuse when `update` or `delete` is exposed, or when no `expose` is set (all
  five verbs then mount), and the refusal message names the `expose` way out beside the service
  routes and the `filter`.
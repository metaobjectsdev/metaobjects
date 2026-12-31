- **codegen-ts: the Hono routes of a base entity take the column options of the whole
  hierarchy, as the Fastify routes do.** For an entity with `@discriminator` and subtypes,
  the generated `<Entity>.routes.hono.ts` passes the base and every subtype to the mount's
  `hiddenColumns`, `decimalColumns` and `writeDeniedColumns` — a column any declaration of
  the hierarchy marks is a column of the whole table, and the base's routes answer it the
  way the Fastify routes already did. Generated-output change — regenerate to pick it up;
  three-way merge preserves hand edits.
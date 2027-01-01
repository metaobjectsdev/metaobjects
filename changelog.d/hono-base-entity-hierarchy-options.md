- **codegen-ts: the Hono routes of a base entity take the column options of the whole hierarchy.** For an
  entity with `@discriminator`, `<Entity>.routes.hono.ts` now passes the `hiddenColumns`, `decimalColumns`
  and `writeDeniedColumns` of the base and every subtype, as the Fastify routes do. **Generated-output
  change — regenerate to pick it up; three-way merge preserves hand edits.**

# Changelog: systems pack

This pack's own changelog (ADR-0069). The root `CHANGELOG.md` records core only.

## [0.1.0] - unreleased

- **Core owns the shared types from metamodel 1.4.** Core's `metaobjects-systems-core` provider
  now registers `system.base`, `app.service`, `.client`, `.job` and `resource.queue`, `.volume`
  (ADR-0070), so this pack stops registering them and requires metamodel 1.4. It adds `@needs`,
  `@calls` and `@settings` to core's apps and `@engine`, `@version`, `@managedBy` to core's queue
  and volume. `@shell` and `@schedule` are core's now, with the same meaning. The pack keeps
  `system.internal`, `system.external` and `resource.database`, `.cache`, `.bucket`, `.keyvalue`
  until they move onto core's names: `database` → `rdb`, `bucket` → `objectStore`, `keyvalue` and
  `cache` → `keyValue`, `internal` and `external` → `software`. `@needs` and `@calls` are checked
  only for apps under `system.internal`; under core's `system.software` they are carried but not
  checked until D2 replaces this pack.

- **First version.** `system.internal`, `system.external`; `app.service`, `app.client`,
  `app.job` (replacing the earlier design's `container.*`); `resource.database`, `.cache`,
  `.bucket`, `.keyvalue`, `.queue`, `.volume`. An app's `@needs` and `@calls` are resolved at
  load (`ERR_SYSTEMS_UNRESOLVED_REF`); `@settings` and `@shell` are names only. TypeScript port.

# Changelog: systems pack

This pack's own changelog (ADR-0069). The root `CHANGELOG.md` records core only.

## [0.1.0] - unreleased

- **Breaking: `resource.cache` and `@version` are removed (plan row W1).** Only the Railway emitter read
  them, and it now generates from core's model. A cache is core's `resource.keyValue` with
  `@volatile: true`; a product's version is `version` under the settings' `resourceDefaults`. What is
  left is read by the Cloudflare emitter alone, until plan row CF.

- **Reduced to what the Railway and Cloudflare emitters still read (plan row D2).** Removed:
  `system.internal` and `system.external` (core's `system.software` with `@owner`), `app @calls`
  (derived from `grant.api`), the `metadata.root` entry for them, and the hand-written resolver
  `resolveSystemRef` / `checkRefs` / `refList` with its validator (the loader resolves
  `System.child`; code reading a loaded model uses core's `lookupReference`). `@needs` now carries
  the reference facet, so the loader checks it under any system with `ERR_SYSTEMS_UNRESOLVED_REF`,
  which no longer covers `@calls`; the fixture `error-calls-wrong-kind` became
  `error-needs-wrong-kind`. Kept until plan rows W1 and CF: `resource.database`, `.cache`,
  `.bucket`, `.keyvalue`, `@engine`, `@version`, `@managedBy`, `@needs` and `@settings`. The
  delivery pack no longer requires this pack; Railway and Cloudflare do. Because the loader now resolves
  `@needs`, a loaded model holds each value in canonical form (`acme::shop::Shop.db`, not `db`):
  code that reads it should resolve the reference, not compare the string.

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

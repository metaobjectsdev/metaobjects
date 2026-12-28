- **`@metaobjectsdev/runtime-web`: full `/_meta` browser reader and browser-safe `groupViews`.**
  `loadMetaModel` now exposes `group.views`, `identity.*`, `relationship.*`, `validator.*`
  (on objects, fields, and views), `source.*`, `origin.*`, `transition.action`, `api.*` /
  `operation.*` / `binding.*`, `place.page` (including nested steps), `app.*`, `isArray`,
  `isAbstract`, and `extends` from `GET /_meta` while staying browser-bundleable.
  Added browser-safe `groupViews`, `takesInput`, `sharedMetaModelContext`, and shared screen
  helpers (`choiceEntriesFor`, `referenceTargetFor`, `restPathFor`, `crudPermissionFor`,
  `commandTargetOf`), plus cross-port `/_meta` screens coverage on
  `fixtures/screen-map-conformance/model.json` across TypeScript, C#, Java, Kotlin, Python,
  and Rust. Generated output is unchanged.
  A command's or inherited transition's `@opens` now resolves in the package that declares it, so a cross-package target no longer warns.

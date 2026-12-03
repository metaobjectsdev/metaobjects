- **The systems vocabulary is core, in every port (ADR-0070, part 1).** A new bundled provider,
  `metaobjects-systems-core` (`spec/metamodel/systems.json`), registers `organization.company` and
  `.unit`; `system.software` with `@owner`; `app.service` (`@public`), `.client` (`@shell`) and
  `.job` (`@schedule`), each with `@runsAs`; `build.image` (`@repository`); the resource kinds
  `resource.rdb`, `.keyValue`, `.objectStore`, `.document`, `.search`, `.queue`, `.stream` and
  `.volume`, with `@residency`, `@schemas`, `@volatile`, `@publicRead`, `@ordered` and
  `@deadLetter`; and `role.service`, `.user`, `.group` and `.token`, with `@memberOf`, `@heldBy`
  and `@credential`. It is in the default provider set of TypeScript, C#, Java and Kotlin, Python
  and Rust, so a model that declares none of these types is unchanged. `@owner`, `@runsAs`,
  `@memberOf` and `@heldBy` are checked by the reference facet with its default codes: a name
  that resolves to nothing is `ERR_REF_UNRESOLVED`, and one that names the wrong kind of node is
  `ERR_REF_WRONG_KIND`. `@heldBy` names an organization only for now: a token held by a system
  raises `ERR_REF_WRONG_KIND` until the facet accepts more than one target type. New conformance
  fixtures `systems-vocabulary`, `error-ref-wrong-kind-runsas` and `error-ref-unresolved-runsas`
  pin the vocabulary and the facet's two worked cases. `@residency` is a closed set (`free`,
  `confined`) in every port: any other value is `ERR_BAD_ATTR_VALUE` (fixture
  `error-resource-residency-bad-value`). An app holds at most one build of any kind: every port's
  loader now enforces a child rule's `max` on the parent's effective children, so a build the app
  inherits through `extends` counts, and each build past the bound is `ERR_TOO_MANY_OCCURRENCES`
  (fixtures `error-app-two-builds`, `error-app-three-builds` and
  `error-app-build-beside-inherited`). `metamodelVersion` moves to `1.4`.

  Upgrading: a project that composes the independent `systems` or `delivery` pack needs
  metamodel 1.4. The `systems` pack no longer registers `system.base`, `app.*` or
  `resource.queue` / `.volume` (core does) and adds `@needs`, `@calls` and `@settings` to core's
  apps; the `delivery` pack's builds extend core's `build.base`. A pack fixture or provider list
  that names `metaobjects-systems` must also name `metaobjects-systems-core`. The pack's own
  resource kinds map onto core's: `database` → `rdb`, `bucket` → `objectStore`, `keyvalue` and
  `cache` → `keyValue`, and `system.internal` / `.external` → `system.software`.

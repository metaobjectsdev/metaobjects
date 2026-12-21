- **Java and Kotlin: guarded CRUD routes (`api.guard: required`) and the 401 rule.**
  `NeutralConfig` and `ApiSettings` now parse `api.guard` (`"required"` | `"open"`, refusing any
  other value). Under `api.guard: required`, `SpringServiceGenerator` and `KotlinServiceGenerator`
  emit `<Stem>Policy<A>` (with every derived CRUD permission point in `PERMISSIONS`, even for
  packages with no declared operations), `SpringControllerGenerator` and
  `KotlinSpringControllerGenerator` emit per-package `Actors<A>` and inject `<Stem>Policy<A>` and
  `Actors<A>` into every generated controller (Spring fails to start without both beans), checking
  `<package>.<Entity>.<verb>` on every verb (`PUT` asks `update`, M:N asks target `list`,
  projections/reports keep `405 method_not_allowed` before permission, TPH subtypes use their own
  concrete names) with no row passed. All Java and Kotlin permission points now answer
  `401 {"error": "unauthenticated"}` when refused with no actor and `403 {"error": "forbidden"}`
  with an actor. `mvn metaobjects:init` writes `"api": { "guard": "required" }`, `metaobjects:generate`
  requires `service` alongside `routes` under `required`, and `metaobjects:verify` emits the
  non-failing `WARN_ROUTES_UNGUARDED` advisory when `api.guard` is absent. Both Java and Kotlin
  generated lanes pass `fixtures/api-contract-conformance/guarded/`.

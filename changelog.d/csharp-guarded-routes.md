- **C#: guarded CRUD routes (`api.guard`), the 401 refusal rule, `init` default and `verify` advisory.**
  `NeutralConfig` reads `api.guard` (`"required"` | `"open"`, refusing any other value). Under
  `api.guard: required`, `service` emits `I<Stem>Policy<TActor>` and `<Stem>Service.Permissions`
  for every package with served CRUD routes (even with no declared operations), and `routes`
  requires `service` in the same run and emits `Map<Entity>Routes<TActor>(actorOf, prefix)`,
  failing at startup (`RouteGuard.EnsurePolicyRegistered`) if the policy is not registered in DI
  and asking per verb for `<package>.<Entity>.<verb>` (PUT asks `update`, M:N asks the target's
  `list`, projections/reports keep `405 method_not_allowed` before permission, TPH subtypes ask
  their own concrete names, never passing a row). `ServiceRefusal.Denied` in `MetaObjects.AspNetCore`
  answers `401 {"error": "unauthenticated"}` when no actor is present and `403 {"error": "forbidden"}`
  when an actor is present across both declared operations and derived CRUD. `dotnet meta init`
  writes `"api": { "guard": "required" }`, and `dotnet meta verify` emits the non-failing advisory
  `WARN_ROUTES_UNGUARDED` when `api.guard` is absent and `routes` or `service-routes` is wired.
  Gated by the 12-scenario `fixtures/api-contract-conformance/guarded/` sub-corpus in the C#
  generated lane and the Roslyn compile gate under `api.guard: required`. Generated-output change —
  regenerate to pick it up; `dotnet meta gen` has no three-way merge and refuses to overwrite a
  hand-edited file, naming it.

- **Python: guarded derived CRUD routes (`api.guard: required`) and the 401 rule.**
  `metaobjects.config.neutral_config` now parses and validates `api.guard` (`"required"` |
  `"open"`), `metaobjects init` writes `"api": {"guard": "required"}` for new projects, and
  `metaobjects verify` emits the non-failing `WARN_ROUTES_UNGUARDED` advisory when `routes` or
  `service-routes` is wired and `api.guard` is absent. Under `api.guard: required`, `service`
  emits `<Stem>Policy` and `<STEM>_PERMISSIONS` for every package with routed objects (even
  without declared operations), `routes` requires `service` in the same run, and each generated
  router exposes `include(app, *, policy, get_actor)` (both keywords required) and checks the
  derived CRUD permission (`<package>.<Entity>.<verb>`, `PUT` asking `update`, M:N asking the
  target's `list`, projections/reports under their own names with writes staying 405 before
  permission, TPH subtypes under their own names, no row passed). `service_runtime.py` and the
  generated service and router shells answer `401 {"error": "unauthenticated"}` when no actor is
  present and `403 {"error": "forbidden"}` when an actor is refused. Gated by
  `fixtures/api-contract-conformance/guarded/` in both output layouts. Generated-output change —
  regenerate to pick it up.

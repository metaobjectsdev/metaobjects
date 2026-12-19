- **Contract: derived CRUD permission points, `api.guard` and the 401 rule.**
  [ADR-0066 Amendment 1](spec/decisions/ADR-0066-business-rules-operations-and-lifecycles.md#amendment-1-2026-12-19-derived-crud-permission-points-apiguard-and-the-401-rule)
  and [ADR-0067 §7](spec/decisions/ADR-0067-layering-and-the-service-seam.md#7-the-actor) specify
  the language-neutral contract for `api.guard: required | open` (no new vocabulary;
  `metamodelVersion` unchanged), derived CRUD permission points (`<package>.<Entity>.<verb>`,
  `PUT` asking `update`, M:N traversals asking the target's `list`, projections and reports under
  their own names with writes staying `405 method_not_allowed` before permission, TPH subtypes
  under their own names, no row passed to the policy), and the 401 `unauthenticated` vs. 403
  `forbidden` refusal rule across every permission point. Pinned by the new 12-scenario
  `fixtures/api-contract-conformance/guarded/` sub-corpus (each port wires `api.guard`, the 401
  rule and its runner in its own PR).

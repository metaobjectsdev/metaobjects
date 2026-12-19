- **Agent context, route comments and repository integrity gate: declare operations instead of
  hand-writing routes or authorization checks.** Rewrote the shipped skills
  (`metaobjects-runtime-ui` in every port fragment, `metaobjects-codegen` and `choosing-layers`,
  `metaobjects-audit`), the always-on rules block (`.metaobjects/AGENTS.md`), the five ports'
  generated route doc comments (TypeScript Fastify/Hono and `routes.index`, C#, Java, Kotlin,
  Python) and `docs/recipes/guarding-generated-routes.md` so none of them tell an agent to
  hand-write routes, endpoints or authorization checks. For any rule beyond "is the caller signed
  in" — including owner-scoped rows — they now direct agents to narrow or omit stock CRUD and
  declare an `operation.command` or `operation.query` with `@permission` (served by `service` and
  `service-routes` across all six ports), reading the actor (`ctx.actor` / `ctx.Actor` /
  `ctx.actor()`) in the operation body. `metaobjects-audit` keeps authentication mechanisms bespoke
  and flags typed handler authorization checks as `handwritten-authorization-check`, backed by
  new security rows in `agent-context/shared/capabilities.yaml` so `.metaobjects/conformance-review.md`
  picks them up from the same single source. Extended the `skills share one source` gate
  (`build-agent-context-shared.ts --check`) with a guidance-integrity check covering
  `agent-context/`, the shipped trees and the route-doc helpers: it fails on forbidden hand-write
  phrasing near route, endpoint, verb, controller, auth or permission-check terms (with
  `agent-context/shared/guidance-allowlist.yaml` for true negatives) and on invisible or
  bidirectional Unicode (`U+200B`–`U+200F`, `U+202A`–`U+202E`, `U+2066`–`U+2069`, `U+FEFF`).
  Generated-output change — regenerate to pick it up; three-way merge preserves hand edits. No
  metadata vocabulary changes.

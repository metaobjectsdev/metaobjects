# Python codegen — known gaps

This document tracks deliberate Day-1 deferrals in the Python codegen
(`metaobjects.codegen.generators`).

Which feature works in Python, with the reason for every gap, is in
[What differs by language](https://github.com/metaobjectsdev/metaobjects/blob/main/docs/features/language-differences.md).
This file keeps the design notes behind some of those gaps.

## Composite primary keys are not served

**Status:** deliberate; the single-field key types are NOT a gap.

The generated router derives the key's Python type from the `identity.primary` field through
the same mapper the Pydantic model uses: `field.uuid` is `uuid.UUID`, `field.string` is `str`,
`field.int` and `field.long` are `int`. The path parameter, the repository Protocol's
`find_by_id` / `update` / `delete` and the M:N traversal all take that type. The shared
`api-contract-conformance/key-types/` sub-corpus gates it in the generated lane.

A composite key has no URL grammar in the cross-port contract (`/api/<entity>/{id_a}_{id_b}` or
similar), so entities and projections with a composite primary key mount only collection routes
(`GET` list and, for writable entities, `POST` create) and omit `/{id}` item routes, single-id
M:N traversal routes, and single-id repository protocol methods (`find_by_id` / `update` /
`delete`). Generation emits no warning; the generated router carries a module-docstring note
naming the omitted routes and pointing to multi-column lookup instead.

## DTO equals `dict[str, Any]` (no separate request / response Pydantic models)

**Status:** intentional Day-1 simplification.

The generated router takes `dto: dict[str, Any]` for `POST` / `PATCH` /
`PUT` request bodies and returns `Any` for responses. The repository
`Protocol` likewise uses `Any` for the row type.

**FR-036 update:** the router now DOES import the generated Pydantic models
(`from .<Entity> import <Entity>, <Entity>Patch`) and constructs them to enforce
field constraints over HTTP — POST validates `<Entity>(**dto)`, PATCH validates
the all-optional `<Entity>Patch(**dto)` (present values only) → `400 {"error":"validation", "issues": [...]}`, every
Pydantic error mapped to the cross-port `{code, path, message}` shape with Zod's code names
(`constraint_errors.validation_envelope`; bare before 1.3.0).
The repository seam receives only the keys the input model validated, as a `dict`
(the FR-035 present-key tristate + wire values are kept), so the strong-typing
simplification below remains for the repo/response types.

This keeps the router module decoupled from sibling generated files
(the entity-model generator emits one `@dataclass`/Pydantic model per
entity in a separate file — wiring router→entity-model would require
the path-resolution and import-base machinery that is not yet on the
Python codegen surface). Consumers wanting strong typing can hand-edit
the generated router to import their preferred entity shape.

**When it ships:** the Python codegen now has a per-target output-directory
targets registry via the declarative `metaobjects.config.yaml` (#267 — mirrors
the TS `targets` registry). The remaining deferred piece is the router→entity-model
import wiring itself (`from .<snake>_entity import <Entity>`), which still needs the
path-resolution/import-base machinery; the config's per-target `outDir` is the
prerequisite that is now in place.

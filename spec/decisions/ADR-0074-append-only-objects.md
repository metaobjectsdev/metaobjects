# ADR-0074: Append-only objects are a project setting, in preview

## Status

**Accepted as a preview** (2026-12-24). TypeScript only. This record registers no vocabulary:
`metamodelVersion` and `expected-registry.json` are unchanged by it. It adds one project setting,
`appendOnly`, to `.metaobjects/config.json`.

**Open, and the owner's to settle before the setting leaves preview:** whether append-only should be
a word in the model instead.

## Context

An audit row is worth reading only if nobody can quietly change it. The `audit` library
([audit.md](../../docs/features/audit.md)) adds a table whose rows must never be updated or deleted
through generated code. Nothing in the model says that: an `object.entity` with a writable source
gets all five operations, and a read-only `@kind` also takes away the insert the audit writer needs.

ADR-0072 met the same shape of problem for a shared object, and answered it with a project setting
that takes write verbs away from named objects.

## Decision

1. **`appendOnly` lists objects by full name.**

   ```json
   { "appendOnly": ["metaobjects::audit::AuditEntry"] }
   ```

   A listed object keeps its insert path. Every TypeScript generator that writes data access leaves
   out its update, its delete and its lifecycle transitions, because a transition is an update.
   Types that share one table are append-only together.
2. **A refused verb answers `405 {"error": "method_not_allowed"}`**, as a projection's writes and a
   shared object's writes already do. A generator whose mount cannot leave a verb out
   (`routesFile()`, `routesFileHono()`) refuses the object by name.
3. **The project writes the setting.** A library never fills in project settings. The audit
   generator refuses to run when its table is not listed, and prints the entry to add.
4. **The other ports refuse** to generate data access while the list names anything, as they do for
   `tenancy`. A port that ignored the setting would mount the update and delete it takes away.
5. **The loader never refuses for it.** A model is valid with or without the setting. A name that
   matches no object is the generator's error.

## Why not a word in the model yet

The case for a word is real: "these rows never change" is a fact about the data, every port could
read it, and it would travel with a library. ADR-0037 asks for evidence and ADR-0023 for explicit
agreement before a word is registered, and one library is one example. A setting can be withdrawn; a
registered word cannot be, without a breaking change to the metadata contract.

## Consequences

- The promise covers generated code. Direct SQL, a migration, and the runtime `ObjectManager`, which
  does not read the setting, can still change a row. A project that needs more takes `UPDATE` and
  `DELETE` on the table away from the application's database role.
- A project that sets nothing gets byte-identical output (`fixtures/codegen-noop/append-only/`).

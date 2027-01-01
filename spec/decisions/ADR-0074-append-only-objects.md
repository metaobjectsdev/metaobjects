# ADR-0074: Append-only objects (`@appendOnly` on `object.entity`)

## Status

**Accepted** (2026-12-25; supersedes the 2026-12-24 preview setting). Registers one boolean
attribute, `@appendOnly`, on `object.entity` in all six languages (TypeScript, C#, Java, Kotlin,
Python, Rust) from `spec/metamodel/object.json`, with the shared registry fixture. `metamodelVersion`
stays `1.4` (unreleased). The preview `appendOnly` key in `.metaobjects/config.json` is removed.

## Context

An audit row is worth reading only if nobody can quietly change it. The `audit` library
([audit.md](../../docs/features/audit.md)) adds a table whose rows must never be updated or deleted
through generated code or by the application's database account. Nothing in the earlier model said
that: an `object.entity` with a writable source got all five CRUD operations, and a read-only
`@kind` also took away the insert the audit writer needs.

The 2026-12-24 preview tested this as a TypeScript-only `appendOnly` list in
`.metaobjects/config.json` while leaving open whether it should be a word in the model. The owner
decided to make it a word in 1.4.0 before the setting shipped to adopters: "these rows may only be
added, never changed" is a durable fact about the data itself, travels with a library such as
`audit`, and every language port should enforce it uniformly (ADR-0023, ADR-0037).

## Decision

1. **One boolean attribute, `@appendOnly`, on `object.entity`.**

   ```yaml
   - object.entity:
       name: AuditEntry
       appendOnly: true
   ```

   Registered in all six ports from `spec/metamodel/object.json`. Inherited like any attribute and
   read through the resolving accessor (ADR-0039). No new load refusal: a model is valid with or
   without it.

2. **Generated code in all six languages.** An object marked `@appendOnly: true` keeps its read and
   insert paths. Every port's generators leave out its update, its delete, any upsert-that-updates,
   and its lifecycle transitions (a transition is an update). Objects that share one table — a
   single-table inheritance (TPH) hierarchy or multiple objects targeting the same `source.rdb`
   table, including an entity that extends a saved one and adds only a replica source — are append-only together. Clients, forms and grids offer no edit or delete for such an
   object, a form that shows it as a joined record only shows it, and the documentation pages say
   that its `update` view group accepts nothing.

3. **Refused HTTP verbs answer `405 {"error": "method_not_allowed"}`** (`PATCH`, `PUT`, `DELETE`)
   where the language answers `405` for a read-only projection today, across all six ports. A
   generator whose mount would include `update` or `delete` (TypeScript `routesFile()` and
   `routesFileHono()`, unless their `expose` leaves both out) refuses an append-only object by name.

4. **Runtime object managers refuse updates and deletes.** Every port that ships a runtime
   `ObjectManager` (TypeScript, Java OMDB, Python) refuses an update or delete of an append-only
   object, by key or by filter, with a clear error. So does Java's `ObjectManagerXML`.

5. **Database role rights and `meta verify --db`.** Generated table rights per role
   (`provisioningSql`, `meta migrate`) omit `UPDATE`, `DELETE` and `TRUNCATE` for an append-only
   table regardless of what the role asks for, and `meta verify --db` reports any role that holds
   one of those privileges on an append-only table.

6. **The preview setting is removed.** `appendOnly` is removed from `.metaobjects/config.json` and
   from the other ports' preview refusal list (`tenancy` and `api.rowCheck` refusals stay). Because
   1.4.0 is unpublished, there is no compatibility path: a config that still carries `"appendOnly"`
   fails with an error naming `@appendOnly`. `library/audit` declares `appendOnly: true` on
   `AuditEntry` itself, and `audit-events` no longer asks for a config list.

7. **Advisory check in `meta verify`, never a failure.** Core model rule
   `append-only-cascade-delete` (`WARN_APPEND_ONLY_CASCADE_DELETE`) advises when a relationship or
   reference delete rule would cascade-delete rows of an append-only object.

8. **Fixed rows only add.** `meta migrate` refuses a [rows file](../../docs/features/fixed-rows.md)
   that would update, rename or delete a row of an append-only table: its rows need `once: true`,
   and `delete` and `@renamedFrom` are errors. A renamed row in another table stops the script when
   an append-only row holds its old key, even where the reference has `@onUpdate: cascade`. The
   database rights of decision 5 do not cover this, because a migration usually runs as the
   table's owner.

## Consequences

- **Direct SQL is held off only by the database rights of decision 5.** Generated code and runtime
  `ObjectManager`s refuse updates and deletes, and application database roles receive no `UPDATE`,
  `DELETE` or `TRUNCATE` on append-only tables. Direct SQL run under a migration or superuser role
  is outside generated code and is constrained only by database privileges.
- **Byte-identical output when unused.** An object without `@appendOnly` produces the same bytes as
  before (`fixtures/codegen-noop/append-only/`).
- **Shared conformance.** Shared loader cases (`fixtures/conformance/object-append-only-written/`,
  `object-append-only-inherited/`, `object-append-only-base/`) and shared HTTP API cases
  (`fixtures/api-contract-conformance/append-only/`: `POST` succeeds, `PATCH`/`PUT`/`DELETE` answer
  `405`) gate all six languages.

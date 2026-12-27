- **Append-only objects: `@appendOnly` on `object.entity` (ADR-0074).** Mark an `object.entity`
  with `@appendOnly: true` (inherited through `extends`) and every language port (TypeScript, C#,
  Java, Kotlin, Python, Rust) leaves out its update, delete, upsert-that-updates and lifecycle
  transitions across generated stores, services, clients, forms, grids, OpenAPI and security tests,
  while keeping reads and inserts; refused HTTP verbs (`PATCH`, `PUT`, `DELETE`) answer
  `405 {"error": "method_not_allowed"}`. TypeScript's flat route generators (`routesFile()`,
  `routesFileHono()`) refuse an append-only object by name. Runtime `ObjectManager`s (TypeScript,
  Java OMDB and XML, Python) refuse update and delete, filtered updates included, with a clear error. Generated database role rights
  omit `UPDATE`, `DELETE` and `TRUNCATE` for append-only tables, and `meta verify --db` reports any
  role holding them. `meta verify` advises (`WARN_APPEND_ONLY_CASCADE_DELETE`, never a failure)
  when a delete rule would cascade-delete rows of an append-only object. The preview `appendOnly`
  config key is removed (a config still containing it fails with an error naming `@appendOnly`),
  and `library/audit` declares `appendOnly: true` on `AuditEntry`. An object without `@appendOnly`
  produces byte-identical output. See `docs/features/audit.md`.

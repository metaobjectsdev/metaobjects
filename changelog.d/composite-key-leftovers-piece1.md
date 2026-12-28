- **Composite primary keys and two-part key lookups (wrong-row fixes across TypeScript, C#, Kotlin and Rust).**
  Fixes places where a two-part key fell back to only its first column and could return, update, or
  delete rows sharing that first column (such as another row in the same tenant):
  - **Item routes (`/:id` and `/:id/<relation>`) are no longer generated for entities or
    projections with composite primary keys in TypeScript (Fastify and Hono) and Kotlin.** A single
    path segment cannot identify a multi-column primary key without matching every row that shares
    the first column. Collection `GET` (and `POST` for writable entities) remain mounted with no
    warning: TypeScript writes a comment above the entity's generated routes explaining which
    routes are omitted and which helpers read one record, and Kotlin logs at `INFO`.
    In Python, the first key column still decides until the follow-up change updates it to the
    same rule. Java's writable controller still mounts `/{id}` routes for a composite key that
    take one `Long`, which cannot name a row by itself; the follow-up removes them.
    - **What to use instead:** call the generated typed query helpers with every key column
      (`find<Entity>ById(db, k1, k2)`, `update<Entity>(db, k1, k2, patch)`,
      `delete<Entity>ById(db, k1, k2)` — now updated to take and AND every primary-key column),
      query the collection endpoint with filters (`GET /<collection>?filter[<k1>]=...&filter[<k2>]=...`),
      or use `ObjectManager.load("<Entity>:k1,k2")` / `findFirst(...)` (`ObjectManager.findById` now
      refuses composite keys with `MetadataError` instead of querying only the first column). In
      Kotlin, filter `GET /api/<collection>` or query `<Entity>Table` directly.
    - **Runtime safety guard (TypeScript):** `mountGetRoute`, `mountUpdateRoute`,
      `mountDeleteRoute`, and `mountReadOnlyCrudRoutes` (when `itemRoutes !== false`) in both
      Fastify and Hono now throw if called with multi-column `keyColumns`, so older generated route
      files cannot silently update or delete every row matching the first column. Downstream
      TypeScript generators (OpenAPI, API docs, TanStack hooks, Angular services, and security
      tests) match the same single-column item-route rule.
  - **Single-id related reads (TypeScript, C# and Kotlin):** composite-PK sources emit no single-id
    `GET /:id/<relation>` routes or single-id relation query helpers (TypeScript notes the omission
    in a comment above the generated routes with no warning, Kotlin logs the controller omission at
    `INFO` and warns when skipping single-id relation helpers, and C# warns on route omission);
    single-PK sources traversing a composite source-side link now fetch the source record and match
    every column of the source key; TypeScript `queriesFile()` no longer generates single-scalar
    reverse FK finders for composite references.
  - **TypeScript symmetric M:N deduplication:** `ObjectManager` / `n2m-resolver` now compares and
    deduplicates symmetric M:N keys by canonical target field name across every key column, so
    mirrored rows collapse and reordered composite references keep distinct rows.
  - **Rust junction arity mismatch:** `resolve_pairs` and junction planning skip a junction that has
    one two-column reference and one mismatched single-column reference with a warning on either
    side instead of halting generation.

  Single-column primary keys and references are otherwise unchanged. One exception: Kotlin's generated
  create handler now writes a caller-supplied value for a key column that has a default (`@default` /
  `@dbDefault`), where it dropped that value before.

# Generated mutations — create, partial patch, delete, and `@autoSet` stamping

The generated data-access surface gives you `create`, a **partial-update patch**,
and `delete` per entity — driven entirely by the metadata, so a renamed or dropped
column is a build error, not a silent write. This page is the durable **contract**
(identical in every port) plus the per-port shape it takes.

> The one rule that saves the most hand-written code: **never hand-write a
> single-column `UPDATE`.** Use the generated patch. A hand-maintained setter is a
> place the column list can typo, drift from the metadata, or silently revert a
> concurrent writer's column. The generated patch touches only what you assign.

## Why partial patch, not full-row update

A full-row `update(model)` writes *every* column, which forces a read-modify-write
and is a **lost-update hazard**: between the read and the write, another writer's
change to an *unrelated* column is silently reverted, because the full row carries
stale values for every column you didn't touch. Partial patch removes both
problems — the SQL `SET` clause contains only the columns you assigned (a single
statement, no read-first), so disjoint concurrent writes don't clobber each other.

## The patch contract (identical in every port)

The surface syntax is per-port idiomatic (native codegen, not the shared engine),
but the semantics are one contract — call them **PATCH-1..7** (FR-035):

- **PATCH-1 (subset).** A patch is a set of `field → value` assignments over an
  entity's *settable* fields. Exactly the assigned columns are written; **absent
  fields are untouched.**
- **PATCH-2 (tristate — absent ≠ null).** An explicit `null` sets the column NULL
  and is valid only on a non-`@required` field (else a validation error). An
  *omitted* field is left alone. This is JSON-Merge-Patch present-key semantics
  with `null` meaning *set null*, not *delete*. A create reads `null` the same way:
  `null` stores NULL, and an omitted field takes its `@default`
  ([api-contract.md](api-contract.md#defaults-on-create)).
- **PATCH-3 (settable set).** Never settable: the primary key, the TPH
  discriminator, `@mutability: "readOnly"` fields, `@mutability: "writeOnce"` fields
  (settable on POST, frozen thereafter), `origin.*`-derived fields.
  `@autoSet:onUpdate` columns are stamped server-side regardless of the caller;
  `@autoSet:onCreate` columns are not patch-settable.
  **A non-settable key present in a PATCH body is STRIPPED, not rejected.** The
  generated `<Entity>UpdateSchema` is a plain `z.object()` (never `.strict()`) that
  simply omits every non-settable field, and Zod drops unknown keys — so
  `safeParse` succeeds and the key never reaches the `SET`. The TPH discriminator
  is additionally deleted by hand after parse, the same convention. A malformed
  *value* on a settable key is still `400 {"error":"validation", "issues": [...]}`. A key the entity
  does not declare at all is NOT one of these: under `api.unknownFields: reject` (the default)
  it answers `400 {"error":"unknown_fields","fields":[...]}` before validation, and only under
  `drop` is it ignored the same way ([api-contract.md](api-contract.md#unknown-request-fields-apiunknownfields)).
  The Python routes hand the repository only the keys their input model validated.
  This matters for `writeOnce` specifically: callers that submit a full row object on
  `PATCH` will not fail on a frozen key (the generated edit form renders `writeOnce`,
  `readOnly`, `@autoSet`, assigned primary key, and `origin.*` fields as read-only values
  without an input control, and `UpdateSchema` still strips any frozen key a caller sends).
- **PATCH-4 (validation).** Assigned values run the same per-field validation and
  the same write codec as `create`.
- **PATCH-5 (empty patch).** A body that strips to zero *caller* assignments answers
  `200` with the current row — never a `400`, and never an empty-`SET` SQL error.
  Note how this meets PATCH-3: the server-side `@autoSet:onUpdate` stamp is itself an
  assignment, so on an entity carrying one the `SET` is never actually empty and an
  ordinary write runs (bumping that column, as it does for any other patch). The
  literal zero-assignment read-back path is reachable only for an entity with **no**
  onUpdate column. Both routes answer identically, which is what makes the contract
  stable; what a port must not do is let the caller's empty set decide the status.
  Gated cross-port by `fixtures/api-contract-conformance/scenarios/patch-empty-noop.yaml`.
- **PATCH-6 (result).** The patch returns the full updated row (`RETURNING`, or a
  same-transaction re-read); a missing row is the port's not-found idiom
  (`null` / `Optional.empty` / `404`).
- **PATCH-7 (verbs).** At the HTTP tier both `PATCH` and `PUT` route to the update
  handler with partial-merge semantics. True PUT-as-full-replace is out of scope.

**Create stores only what a client may set, in every port.** A generated create route
never writes a client-sent value for a server-generated primary key (`@generation`
`increment` or `uuid`), a `@mutability: "readOnly"` or `origin.*`-derived field, the TPH
discriminator (a per-subtype route takes the subtype from the URL), a column only a
sibling subtype declares, or (C#) an M:N navigation graph. Each is dropped silently, not
answered with a 400. An assigned key (no `@generation`) is the caller's on create in
TypeScript, C#, Java and Python, and on update it is the primary key like any other, so it
is left out of the TypeScript `<Entity>UpdateSchema` too. (Kotlin's generated create is the
exception: it never binds a declared key, assigned or not — `increment` is left to the
column and a `uuid` key is minted app-side.) A key the entity does not declare at all is
a separate case: `api.unknownFields` decides it in every port, `400 unknown_fields` under
`reject` (the default) and dropped under `drop`
([api-contract.md](api-contract.md#unknown-request-fields-apiunknownfields)).
Gated cross-port by `fixtures/api-contract-conformance/scenarios/input-server-owned-dropped.yaml`
and the `tph/` and `secret-fields/` input scenarios.

The generated update does **not** guard against a concurrent write: two callers
patching the same row both succeed, and the last one wins. Adding that guard is
adopter-owned — see [Optimistic concurrency](#optimistic-concurrency-adopter-owned).

## The generated surface, per port

All of these are **generated output** — what an adopter calls.

**TypeScript** — the update function is already partial; it is typed against
`<Entity>Patch` (a compile-safe partial shape) and validates through
`<Entity>UpdateSchema`:

```ts
export async function updateAuthor(db: Db, id: number, patch: AuthorPatch): Promise<Author | null> {
  const validated = AuthorUpdateSchema.parse(patch);
  if (Object.keys(validated).length === 0) return findAuthorById(db, id); // PATCH-5
  const [author] = await db.update(authors).set(validated).where(eq(authors.id, id)).returning();
  return author ?? null;
}

await updateAuthor(db, 42, { bio: "…" });   // writes ONE column; a renamed field is a compile error
```

The create side is typed the same way: `create<Entity>(db, data: <Entity>Create)`, where
`<Entity>Create` is `z.input` of `<Entity>InsertSchema` (and `insertPreserving<Entity>`
takes `<Entity>CreatePreserving`; a TPH subtype's `create<Sub>` / `update<Sub>ById` take
`<Sub>Create` / `Partial<<Sub>Create>`). A misspelt or missing field is a compile error at
the call site, and the schema still validates at runtime, so a caller holding an untyped
request body casts it (`body as AuthorCreate`) and relies on that parse. The generated
queries module spells the parameter as `z.input<typeof …>` of the schema the function parses
with rather than importing the alias, so a queries generator you ejected before the alias
existed keeps compiling against the current engine.

That schema is `<Entity>InsertWithNullsSchema` where the entity has a field a create may set to
null, and `<Entity>InsertSchema` where it has none. The first is the insert schema plus an
explicit `null` for those fields, and the generated routes and service use it too. So
`create<Entity>` takes every `<Entity>Create`, and also a null for those fields.
`<Entity>InsertSchema`, `<Entity>Create` and the generated create form never hold one, so the insert
schema is the one to build your own schema on:
`AuthorInsertSchema.shape.bio.unwrap()` is a required `bio`, which refuses a missing value and
a null.

**Kotlin** — the generated repository ships both a full `update(id, dto)` and a
`patch` that takes the Exposed statement lambda, so a renamed/dropped column is a
compile error at the call site:

```kotlin
repo.patch(id) { it[Authors.bio] = "…" }     // touches only what you set
```

**Java** — the repository interface gains `Optional<Dto> patch(PkType id, <Entity>Patch patch)`;
the controller binds the partial JSON body via `<Entity>Patch.fromJson` (presence-tracked)
and delegates to `repository.patch`, so an omitted key is never written.

**Python** — the generated FastAPI route binds the JSON body (the set of
*present* keys — the tristate signal), validates the present values against the
generated `<Entity>Patch` model, and hands the repository only the keys that model
validated. The runtime `update` then `SET`s only those keys.

**C#** — the generated route runs a per-field merge loop over the present JSON keys
(the app's configured `JsonSerializerOptions`), writing only the columns the body
carried; omitted columns are untouched.

## `@autoSet` timestamp stamping

Mark a `field.timestamp` with `@autoSet: onCreate` or `onUpdate` and the generated
CRUD stamps `now()` for you — so adopters stop hand-writing `now()` in every
repository. The contract (cross-port):

- **create** stamps every `onCreate` *and* `onUpdate` column with `now()`; the
  model's value is ignored (a fresh row's `updatedAt` equals its `createdAt`).
- **update / patch** stamps `onUpdate` columns with `now()` and **skips `onCreate`
  entirely** — `createdAt` is never rewritten (omitting this is the latent
  lost-update bug the feature closes). On a patch, `onUpdate` is stamped even when
  the caller assigns nothing else, so a partial update still bumps `updatedAt`.
- **`insertPreserving`** — an escape hatch that writes the `@autoSet` columns
  verbatim (import / restore / replication); generated only for entities that
  declare `@autoSet` fields.

```jsonc
{ "field.timestamp": { "name": "updatedAt", "@autoSet": "onUpdate" }}
```

The runtime `ObjectManager` in Java (`om`, `omdb`), TypeScript (`runtime-ts`) and Python
(`metaobjects.runtime`) applies the same `onCreate` and `onUpdate` rules to single and bulk
writes. Create stamps both columns and overrides caller values. Update stamps `onUpdate`
and does not write `onCreate`. C#, Kotlin and Rust stamp these times in the generated
service or web layer, not in their persistence layer; that gap is recorded on each port's
conformance ledger (see [CONFORMANCE.md](../CONFORMANCE.md)).

## Optimistic concurrency (adopter-owned)

Optimistic concurrency means an update succeeds only if the row has not changed since
the caller read it. Without it, two people editing the same record both save, and the
second silently overwrites the first.

**What the metadata already carries.** An `@autoSet: onUpdate` field changes on every
write, so it is the lock column. There is no separate attribute for this: a dedicated
`@rowVersion` was declined (owner ruling 2026-07-13, ADR-0023), because it would be a
second name for what `@autoSet: onUpdate` already says.

**What is not generated.** No port's generated update route or query checks the lock
column. The update code is a [reference helper](own-your-codegen.md) (ADR-0034 Amendment 3),
so the guard belongs in your owned copy: `meta eject` the query and route generators
(`dotnet meta eject`, `mvn metaobjects:eject`, `metaobjects eject` in the other ports)
and add it there.

**The pattern, in any port:**

1. The client sends back the lock value it read (for example `updatedAt`, as a body
   field or an `If-Match` header).
2. The update adds it to the `WHERE` clause:
   `UPDATE … SET … WHERE id = ? AND updated_at = ?`. The generated update already
   stamps the `onUpdate` column with `now()` on every write, so a successful update
   moves the lock forward.
3. When no row matches, read the row by id. If it is gone, answer `404`. If it exists,
   someone saved first: answer `409` with the standard error envelope, for example
   `{ "error": "stale_write" }`, and let the client re-read and retry.

In an ejected TypeScript query module (Drizzle) the guarded update is one extra
condition:

```ts
import { and, eq } from "drizzle-orm";

export async function updateOrderIfCurrent(
  db: Db, id: number, seenUpdatedAt: Date, patch: OrderPatch,
): Promise<Order | null> {
  const validated = OrderUpdateSchema.parse(patch);   // also stamps updatedAt = now()
  const [order] = await db.update(orders).set(validated)
    .where(and(eq(orders.id, id), eq(orders.updatedAt, seenUpdatedAt)))
    .returning();
  return order ?? null;   // null: the row is gone, or someone saved since seenUpdatedAt
}
```

**Known limit: SQLite and D1 timestamps.** A timestamp lock is only as fine as the
stored value. SQLite and D1 commonly store whole seconds, so two writes within the same
second carry the same lock value and the second is not caught. On those dialects use a
store that keeps sub-second precision, or keep an integer counter you increment in the
same `SET`. The metamodel does not declare an integer lock column today. If one is
needed, the approved route is to allow `@autoSet` on `field.int`/`field.long` rather
than add a new attribute.

## See also

- [`docs/features/api-contract.md`](api-contract.md) — the REST contract these
  mutations mount into (routes, verbs, error shapes)
- [`docs/features/codegen-data-shapes.md`](codegen-data-shapes.md) — the
  create / update / patch input shapes per port
- [`docs/features/field-types.md`](field-types.md) — `field.timestamp`,
  `@autoSet`, and per-subtype wire encoding
- `docs/superpowers/specs/2026-07-13-generated-mutation-surface-design.md` — the
  full FR-035 design (prior art, per-port plan, the owner rulings)

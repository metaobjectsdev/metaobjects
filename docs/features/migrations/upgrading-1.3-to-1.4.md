# Upgrading from 1.3 to 1.4 (1.3.x → 1.4.0)

This is the one page for moving a project from any `1.3.x` release (`1.3.0`–`1.3.6`) to `1.4.0`
(npm, PyPI, NuGet, and crates.io `1.4.0`; Maven Central `8.4.0`). It lists the steps in order and
every change that needs action from you, grouped by scope and language, each with the message or
behavior you see, who it affects, and the fix.

If your project is still on `1.0.x`–`1.2.x`, follow [upgrading-1.0-to-1.1.md](upgrading-1.0-to-1.1.md)
and [owned-generators-1.2-to-1.3.md](owned-generators-1.2-to-1.3.md) first, then continue here.
After this page, continue with [Upgrading from 1.4.0 to 1.4.1](upgrading-1.4.0-to-1.4.1.md).

`1.4.0` moves `metamodelVersion` from `1.3` to `1.4`. Most new features are opt-in, but several
loader checks, HTTP contracts, generated helper signatures, and migration rules changed. Read the
sections for your languages before you regenerate and migrate.

## Before you start

- **Upgrade every port together.** All six ports read `.metaobjects/config.json` and enforce
  `metamodelVersion` `1.4`. If you use any TypeScript deploy pack (`config`, `delivery`,
  `cloudflare`, `compose`, `railway`, `systemd`, `files`), upgrade every pack in the same change
  as core: `1.4.0` core now declares attributes such as `@secret` and systems types that earlier
  pack versions declared themselves. The packs are on npm from `0.1.0`
  ([Generate a deployment](../deployments.md)); a `0.1.0-rc` test build before `rc.2` does not load on core 1.4.
- **Upgrade every machine that runs `meta migrate` together.** Schema snapshots move from format 4
  to format 5 so `@renamedFrom` can track model provenance. An older `meta` CLI cannot read a
  format 5 snapshot.
- **Commit first.** Every step below shows its effect as a diff. A clean working tree makes the
  diff easy to review.

## The steps

1. **Refresh the agent context first:** run `meta init --docs-only --refresh-docs` (or your port's
   `agent-docs` command: `metaobjects agent-docs`, `dotnet meta agent-docs`,
   `mvn metaobjects:agent-docs`, `cargo meta agent-docs`). A coding agent doing this upgrade reads
   the `metaobjects-*` skills; refresh them first so it follows `1.4.0` rules. Any file you edited
   is kept and the new copy is written beside it as `<file>.new`; merge and delete the `.new` file.
2. **Bump every MetaObjects package together:** set all `@metaobjectsdev/*` packages to `1.4.0`,
   `metaobjects` to `1.4.0` (PyPI), `MetaObjects*` to `1.4.0` (NuGet), `com.metaobjects:*` and
   `metaobjects-maven-plugin` to `8.4.0` (Maven Central), and the `metaobjects*` crates to `1.4.0`
   (crates.io). Reinstall cleanly and confirm the resolved versions.
3. **Run `meta upgrade`**, then `meta upgrade --apply` if it reports changes (or edit the model
   files by hand if your project does not use Node; see
   [Database default expressions](#database-default-expressions)). It rewrites the six
   legacy SQL spellings in `@default` to `@dbDefault` and adds `@secret: true` beside `view.password`
   where safe.
4. **Load and verify the model** (`meta verify`, `metaobjects verify`, `dotnet meta verify`,
   `mvn metaobjects:verify`, `cargo meta verify`). Fix any load errors listed under
   [Model and loader](#model-and-loader-all-six-languages) before regenerating.
5. **Resync owned (ejected) generators.** Run `meta eject --list` (`metaobjects gen --list` in
   Python, `dotnet meta gen --list` in C#, `mvn metaobjects:eject -Dlist=true` in Java/Kotlin,
   `cargo meta eject --list` in Rust). Re-eject any copy you want updated with `eject <name> --force`
   (`-Dforce=true` in Maven) and reapply your edits. See
   [Owned generator copies and `runtimeImport`](#owned-generator-copies-and-runtimeimport) if your
   TypeScript `tsconfig.json` sets `rootDir: "src"`.
6. **Regenerate** (`meta gen`, `metaobjects gen`, `dotnet meta gen`, `mvn metaobjects:generate`,
   `cargo meta gen`). Read the diff carefully: every generated file carries an updated header note,
   and composite-key helpers, filter types, forms, and lists may change.
7. **Run `meta migrate` and review what it proposes** before applying it. View definitions may
   change from composite-key `origin.first` tie-breaking, and single-table subtype indexes may be
   added.
8. **Build, update affected call sites, run tests, and run `verify --codegen`** (plus `verify --db`
   if you check database drift).

## Model and loader (all six languages)

### Names MetaObjects now declares

**Message:**

```text
ERR_PROVIDER_ATTR_CONFLICT: Provider "<your-provider>" declares attribute "<name>" on "<type>.<subType>", ... cannot declare it again (ADR-0062).
```

or `ERR_PROVIDER_ATTR_SHADOW` when a custom provider declares the same attribute name on a related
slot in the same inheritance chain.

**Who it concerns:** Projects with a custom `MetaDataTypeProvider` that registers an attribute or
type name now built into `1.4.0`.

**New attributes on existing types:**

- Every type (common attribute): `@renamedFrom`
- `field.base` and every `field.*` subtype: `@secret`, `@dbDefault`
- `object.entity`: `@appendOnly`
- `object.value`: `@provided`
- `operation.command` and `transition.action`: `@confirm`, `@opens`
- `view.hotlink`: `@opens`
- `source.rdb`: `@resource`
- `layout.dataGrid`: `@textSortCase`
- Store grants (`grant.rdb`, `grant.keyValue`, `grant.objectStore`, `grant.document`,
  `grant.search`, `grant.queue`, `grant.stream`): `@credential`

**New type families and subtypes:**

- New top-level type families: `app` (`app.base`, `app.client`, `app.job`, `app.service`), `build`
  (`build.base`, `build.image`), `credential` (`credential.base`, `credential.secret`), `grant`
  (`grant.api`, `grant.base`, `grant.document`, `grant.keyValue`, `grant.objectStore`,
  `grant.queue`, `grant.rdb`, `grant.search`, `grant.stream`, `grant.volume`), `group.views`,
  `organization` (`organization.base`, `organization.company`, `organization.unit`), `place`
  (`place.page`), `resource` (`resource.base`, `resource.document`, `resource.keyValue`,
  `resource.objectStore`, `resource.queue`, `resource.rdb`, `resource.search`, `resource.stream`,
  `resource.volume`), `role` (`role.base`, `role.group`, `role.service`, `role.token`,
  `role.user`), and `system` (`system.base`, `system.software`).
- New subtypes on existing families: `api.batch`, `api.eventing`, `binding.file`,
  `binding.messaging`, `operation.event`, `operation.export`, `operation.import`,
  `source.document`, and `source.search`.

**Fix:** If your attribute or type has the same meaning as the built-in one, remove your duplicate
declaration and keep any extra validation rules your provider runs. If it means something else,
rename yours.

### Dependency packages belong to their publisher

**Message:** `ERR_DEPENDENCY_PACKAGE_NOT_OWNED` naming the node, the file that declares it, and the
dependency that owns the package.

**Who it concerns:** Any project declaring a top-level node in a package provided by a metadata
dependency without `overlay: true` — including local placeholder files left behind after the
upstream publisher starts shipping its package.

**Fix:**

- To amend a node the dependency exports, add `overlay: true` to the local top-level declaration.
- If the local file was a placeholder that the dependency now supplies, delete the placeholder file.
- If the node is yours, move it into a package your project owns.

### Map attributes refuse nested objects, lists, and nulls

**Message:** `ERR_BAD_ATTR_VALUE` naming the node, the attribute, and the offending key, stating
that each value must be a single text, number, or true/false.

**Who it concerns:** Models that place a nested object, a list, or `null` inside a declared
`properties`-typed map attribute (`@enumDoc`, `@enumAlias`, `@stringValueMap`, or a custom
provider's `properties` attribute), in JSON or YAML, inline or as an `attr.properties` child.

**Fix:**

- Replace each list, nested object, or `null` value with a single string, number, or boolean, or
  omit undocumented keys. For `@enumAlias`, write one entry per alias mapping to the canonical
  member (`{ "hi": "HIGH", "high": "HIGH" }`).
- Undeclared `attr.properties` escape-hatch bags stay free-form and still accept structured values.
- If a custom provider declares a map attribute that must hold lists, nested objects, or nulls,
  declare it without the `properties` value type: omit `valueType` in TypeScript, pass
  `value_type=None` in Python, `ValueType: null` in C#, `None` in Rust, or
  `optionalAttribute(name)` without `.ofType("properties")` in Java and Kotlin.

### Ambiguous relationships sharing a leading column

**Message:**

```text
ERR_INVALID_RELATIONSHIP: relationship "<Entity>.<rel>" sets @sourceRefField "<col>", which matches <N> identity.reference nodes targeting "<Target>" and cannot tell them apart. Candidates: ... Name a column only one of them has.
```

**Who it concerns:** Models with two or more composite `identity.reference` nodes to the same
target that share their leading column (for example `(tenantId, buyerId)` and `(tenantId, sellerId)`)
where `@sourceRefField` (or name pairing) names the shared column. Previously the loader silently
picked the first declared reference.

**Fix:** Set `@sourceRefField` to a column that uniquely identifies one candidate (for example
`buyerId` or `sellerId`).

### Prompts cannot send secret fields to an LLM

**Message:** `ERR_PROMPT_PAYLOAD_CREDENTIAL` naming the prompt, the credential field, and the path
in the payload that reaches it.

**Who it concerns:** Any `template.prompt` whose `@payloadRef` object reaches a `@secret: true` or
`view.password` field directly, through inheritance, through nested objects or maps, or through
`origin.passthrough`, `origin.first`, or `origin.aggregate` (`min`, `max`, `collect`, or currency
`sum`).

**Fix:** Remove the secret field from the prompt payload. If the prompt only needs to know whether
a secret is set, expose a boolean with `origin.computed`. If the field is not a secret, remove
`@secret` and `view.password`. There is no setting to turn this check off.

### Database default expressions

**Message:** `WARN_DEFAULT_IS_EXPRESSION` (advisory) for legacy SQL spellings in `@default`, or
`ERR_DEFAULT_AND_DB_DEFAULT` when one field declares both `@default` and `@dbDefault`.

**Who it concerns:** Models that write a SQL expression in `@default`.

**Fix:**

- `@default` is now always a plain literal value, except for six legacy spellings (`now`, `now()`,
  `current_timestamp`, `current_date`, `current_time`, and `gen_random_uuid()`, case-insensitive,
  on non-enum fields). Any other SQL expression in `@default` (such as `uuid_generate_v4()` or
  `nextval('s')`) is now stored as literal text.
- Move every database-computed expression to `@dbDefault`. Run `meta upgrade --apply` to rewrite
  the six legacy spellings automatically.
- **Maven, C#, and Rust projects without Node:** `mvn metaobjects:verify`, `dotnet meta verify`,
  and `cargo meta verify` print the same `WARN_DEFAULT_IS_EXPRESSION` advisory (it does not fail
  the build). In `1.4.0` (Maven `8.4.0`) it suggests `meta upgrade --apply`, which only the Node
  `meta` CLI provides; later releases tell you to edit the model file. Without Node,
  for each field the warning names, replace `@default` with `@dbDefault` by hand in the model file
  using the expression printed in the warning (bare `"now"` becomes `"now()"`) and run the verify
  command again (`mvn metaobjects:verify`, `dotnet meta verify`, or `cargo meta verify`).
- In C# and Kotlin, rewriting a `@required` field from `@default` to `@dbDefault` makes its
  generated property nullable so a create can omit it and receive the database value. Update code
  that reads that property as non-null.

### Custom operation subtypes

**Message:** `ERR_CHILD_NOT_ALLOWED` or missing inherited attributes on a custom operation subtype.

**Who it concerns:** Projects whose own provider defines a custom subtype of `operation.base` or
places a custom operation subtype under `api.operational`.

**Fix:** `operation.base` no longer declares attributes, and `api.operational` admits only
`operation.command` and `operation.query`. Declare `@inputRef`, `@outputRef`, `@objectRef`,
`@permission`, `@public`, and binding children on your own subtype and place it under your own
`api.*` subtype.

### Reached dependency value objects

**Message:** Generation stops naming a referencing field, a dependency's `object.value`, and
`scope.exclude`.

**Who it concerns:** Projects whose own generated objects reference a dependency's `object.value`
(through `field.object`, `field.map @objectRef`, `@parameterRef`, `@payloadRef`, or `@responseRef`).

**Fix:** All six ports now generate reached dependency value objects (and their shared enums)
automatically so generated code compiles. If `.metaobjects/config.json` lists a reached dependency
value object under `scope.exclude`, remove it from `scope.exclude` and regenerate.

### Requirements checks and JUnit XML test names

**Messages and symptoms:**

- `WARN_REQUIREMENT_LEDGER_EMPTY` on every `verify` run in a project that has at least one writable
  entity and declares no requirements of its own. This advisory never fails the build. Turn it off
  with `"verify": { "requirements": { "missing": "off" } }` in `.metaobjects/config.json`.
- `verify --requirement-results <junit.xml>` does not match stubs generated by an older ejected
  `requirement-tests` copy in TypeScript or Python.

**Fix:** If you ejected `requirement-tests`, re-eject it (`meta eject requirement-tests --force` or
`metaobjects eject requirement-tests --force`) and regenerate. TypeScript test names now include
the package (`<package>::<path> [<unit>]`), and Python emits `<witnessKey>` functions beside a
generated `requirements/conftest.py`.

## HTTP API, queries, and runtime (all six languages)

### Composite primary keys

**Symptoms and messages:**

- Single-item HTTP routes (`GET`/`PATCH`/`PUT`/`DELETE /:id` and `GET /:id/<relation>`) are no
  longer generated for entities or projections with multi-part (composite) primary keys in any of
  the six languages. Collection `GET` (and `POST` for writable entities) stay mounted.
- TypeScript typed lookup and mutation helpers now fail to compile when called with one key part
  instead of every key part.
- TypeScript, C# and Python no longer generate the finders `find<Plural>By<Column>` and
  `find<Plural>By<Column>In` (`find_<plural>_by_<column>` and `…_in` in Python) for an
  `identity.reference` of two or more columns. They took the first column only, so they could
  return rows of another parent. The compiler reports a removed finder in TypeScript and C#. In Python
  the method is gone from the generated repository `Protocol`, so only a type checker reports a call
  to it. Java and Kotlin never generated them.
- TypeScript `ObjectManager.findById` throws `MetadataError` and Python `ObjectManager.find_by_id`,
  `update`, and `delete` raise `ValueError` on composite-key entities.
- React and Angular whole forms for a composite-key entity reject `mode`, `id`, and `defaultValues`
  props, and a joined to-one section in an `update` group targeting a composite-key entity fails
  code generation with an error naming the form, entry, target, and key columns.

**Who it concerns:** Any project with an entity or projection whose `identity.primary` lists two or
more columns, or an `identity.reference` of two or more columns.

**Fix:**

- **HTTP callers:** Read one composite-key record by filtering the list route
  (`GET /<collection>?filter[<k1>]=...&filter[<k2>]=...`), or expose a declared `operation.query`
  or `operation.command` that takes the full key.
- **TypeScript query helpers (`queriesFile()` and `nodeSqliteQueriesFile()`):** Pass every primary
  key column as its own argument. For example, for a two-part key `(k1, k2)`:
  - `find<Entity>ById(db, k1, k2)` (previously `find<Entity>ById(db, k1)`)
  - `update<Entity>(db, k1, k2, patch)` (moves from 3 arguments to 4)
  - `delete<Entity>ById(db, k1, k2)` (moves from 2 arguments to 3)
  - With `tenancy`, the tenant argument still comes first, so `find<Entity>ById(db, tenantId, k1, k2)`
    moves from 3 arguments to 4.
- **Finders by a composite reference (TypeScript, C# and Python):** Write the query yourself and filter
  on every column of the reference.
- **TypeScript and Python `ObjectManager`:** Use `ObjectManager.load("<Entity>:k1,k2")` or
  `findFirst` in TypeScript, and filtered `find_many` / `update_many` / `delete_many` in Python.
- **React and Angular forms:** Whole forms for composite-key entities now only create. Remove
  `mode`, `id`, and `defaultValues` props from those call sites. For a joined to-one section in an
  `update` group targeting a composite-key entity, remove that joined section from the `update`
  group and edit the target through its own screen or a declared command.
- **Java and Python repositories:** Single-id repository methods (`findById`, `update`, `patch`,
  `delete` in Java; `find_by_id`, `update`, `delete` in Python) are omitted for composite-key
  entities; use multi-column queries instead.

### Many-to-many lists cap at 1000 rows

**Message:** `400 {"error": "limit_too_large", "maxLimit": 1000, "message": "..."}` or
`400 {"error": "pagination.invalid_value"}`.

**Who it concerns:** Any client or repository reading a generated many-to-many traversal route
(`GET /<source>/{id}/<relation>`) across all six languages, TanStack Query callers passing options
as the second argument to `use<Source><Relation>`, and Java, Python, or Rust code implementing or
calling generated M:N repository, service, or client methods.

**Fix:** Page with `?limit=` and `?offset=` or raise `api.pagination.maxLimit` in
`.metaobjects/config.json`. Update two-argument TanStack calls from
`usePostTags(id, { enabled })` to `usePostTags(id, undefined, { enabled })`. Update Java, Python,
and Rust M:N repository/service/client signatures to accept `limit` and `offset` (`RelatedQuery` in
Rust). Full per-language guide: [m2m-list-limit-of-thousand.md](m2m-list-limit-of-thousand.md).

### Single primary keys are filterable everywhere

**Symptom:** Regenerating adds `eq` and `in` filters on the single-field primary key (`id`) and on
relationship back-reference fields for every `object.entity` across all six languages, even on
entities where no field is marked `@filterable`.

**Who it concerns:** Every port; projects with snapshot tests over generated routes, filter
allowlists, client filter types, or OpenAPI documents.

**Fix:** Regenerate routes, filter allowlists, client filter types, and OpenAPI docs together.
`?sort=` and `?search=` are unchanged, and credential fields remain excluded.

### Commands taking a list of keys

**Symptom:** A command whose `@inputRef` value object has an array field extending its target
entity's primary key moves from `/<collection>/{key}/<operation>` to
`/<collection>/<operation>`, with the keys in the request body.

**Who it concerns:** Projects with declared `operation.command` operations that take a list of keys
across all six languages.

**Fix:** Update callers to call `/<collection>/<operation>`, remove any key placeholder from
`binding.rest @path`, and regenerate. In TypeScript and Rust, a bulk-key command or an unkeyed
command can no longer name its target entity as `@outputRef`; return a value object instead.

### Constraint errors use exact driver codes

**Symptom:**

- Constraint classifiers across all six languages now inspect each error in the chain by exact
  driver code (PostgreSQL SQLSTATE `23001`/`23503`/`23505`/`23514`/`23502`, MySQL codes and
  numbers, SQLite extended codes, H2 codes in Java/Kotlin) instead of searching concatenated
  exception text. Written user values that happen to contain words like `"unique constraint"` no
  longer turn a `500` or data-too-long error into a `409`.
- **SQL Server:** SQL Server error codes are not in the classifier, so SQL Server constraint errors
  now answer `500` instead of `400` or `409`.
- **Rust:** A delete blocked by an `ON DELETE RESTRICT` foreign key (PostgreSQL `23001` or SQLite
  `1811` with `FOREIGN KEY constraint failed`) now answers `409 constraint_violation`
  (`foreign_key`) instead of `500 internal`.

**Who it concerns:** Any project running on SQL Server, any Rust test asserting `500` on a
`RESTRICT` delete, and Kotlin projects that must regenerate controllers to pick up the updated
classifier.

**Fix:** Update Rust tests that expected `500` on blocked `RESTRICT` deletes to expect `409`.
Regenerate Kotlin controllers. If you run on SQL Server and require `400`/`409` on constraint
violations, handle `SqlException` error numbers in your application error middleware.

### Secret members on response value objects

**Message:** Code generation refuses a route or declared operation whose response reaches a
`@secret: true` member on an `object.value` (nested, array, or map included), naming the member.

**Who it concerns:** Any port whose route or declared operation returns a value object containing a
`@secret: true` field.

**Fix:** Remove the secret member from the returned value object or return a separate non-secret
response value object.

## TypeScript and web client

### Owned generator copies and runtimeImport

**Messages:**

- `meta eject --list` reports owned copies as `DIFFERS`.
- `tsc` fails with `TS6059: File '.../codegen/runtime/...' is not under 'rootDir'` when your
  `tsconfig.json` sets `rootDir: "src"`.

**Who it concerns:** TypeScript projects that own ejected generator copies (`codegen/generators/`).

**Fix:**

1. Run `meta eject --list` to see which copies you own and whether they differ from `1.4.0`.
2. Re-eject each owned copy (`meta eject <name> --force`) and reapply your custom edits so you pick
   up `1.4.0` fixes (composite keys, list queries, M:N caps, call timers, and header wording).
3. If your `tsconfig.json` sets `rootDir: "src"`, pass `runtimeImport: "@metaobjectsdev/runtime-ts"`
   to each ejected generator that takes it (`entityFile`, `routesFile`, `routesFileHono`,
   `serviceRoutesFile`, `serviceRoutesHonoFile`), keep `@metaobjectsdev/runtime-ts` installed, run
   `npm i -D @types/qs`, regenerate, and delete `codegen/runtime/`. See
   [owned-generators-1.2-to-1.3.md](owned-generators-1.2-to-1.3.md) for the full steps.
4. If you ejected `docs-site` and want the new explorer layout, run `meta eject docs-site --force`
   and carry your edits into the new templates, CSS, and JS together.

### Generated headers, InsertWithNullsSchema, and filter format

**Symptoms:**

- Every generated file carries a new top comment naming the model-first rule and that language's
  hand-edit behavior. In TypeScript it reads:
  `"A hand edit is merged, but meta verify --codegen reports it, and fails on it if verify.handEdits is fail."`
  (`"always fails on it"` in `*.names.ts`). `verify --codegen` fails on every generated file until
  you regenerate once and commit.
- On entities with optional nullable columns, generated entity modules also export
  `<Entity>InsertWithNullsSchema` (and `<Entity>InsertPreservingWithNullsSchema` when `@autoSet` is
  present). This was added in `1.3.6`; projects moving from `1.3.0`–`1.3.5` see it for the first
  time on regeneration. `<Entity>InsertSchema` keeps its non-null shape.
- Generated `<Entity>Filter` types gain `search`, `withCount`, `withMore`, `withNext`, `after`, and
  `format?: "csv" | "json" | "xml"`.
- `BoundInputProps` in `@metaobjectsdev/react` is now a typed shape (`name`, `onChange`, `onBlur`,
  `ref`, `aria-label`) instead of `Record<string, any>`.

**Fix:**

- Regenerate once (`meta gen`) and commit the header updates.
- If your code switches exhaustively over `<Entity>Filter["format"]`, handle `"xml"` (or narrow to
  the formats your caller uses).
- If you hand-build `BoundInputProps` values in tests, supply the required properties.
- A `field.string` stored with `@dbColumnType: jsonb` now types its read schema as `z.unknown()`
  instead of `z.string()`; update callers that assumed `string`.

### Form defaults and read-only edit fields

**Symptoms:**

- Plain (ungrouped) generated create forms now start with the model's `@default` values. For
  example, a checkbox with `@default: true` opens checked and submits `true` (previously it opened
  unchecked and submitted `false`).
- Regenerated React forms drive every field from `takesInput(field, mode)`: non-input fields are
  omitted on create, and joined (`origin.*`), `@autoSet`, `@mutability: "readOnly"`,
  `@mutability: "writeOnce"`, and assigned primary-key fields render as read-only text
  (`.metaobjects-field-value`) on edit instead of `<input>` controls.

**Fix:** Regenerate forms (`meta gen`). Update UI tests or CSS selectors that looked for
`<input name="...">` (or a `disabled` input on an assigned primary key) during edit to target
`.metaobjects-field-value` instead, and verify tests that submit a plain create form expect the
model's `@default` values.

### View tie-breaking and MySQL subtype unique keys

**Messages and symptoms:**

- `origin.first` view DDL now appends every primary-key column of the related entity in key order as
  `ASC` tie-breakers, and Drizzle tables emit table-level `foreignKey({ columns: [...], foreignColumns: [...] })`
  for enforced composite references. Existing SQL views may differ on `meta migrate`.
- `ERR_DRIZZLE_UNSUPPORTED_INDEX` when generating Drizzle schemas with `dialect: "mysql"` for a
  single-table (TPH) subtype declaring `@unique` or `identity.secondary`.

**Fix:**

- Run `meta migrate` after upgrading and read every proposed view or index change before applying
  it.
- On MySQL with Drizzle, partial indexes do not exist: move the subtype unique key to the base
  entity or enforce uniqueness in application code.

### Migrations, format 5 snapshots, and database roles

**Messages and symptoms:**

- Schema snapshots advance from format 4 to format 5 (`@renamedFrom`). An older `meta` CLI refuses
  a format 5 snapshot.
- `meta migrate apply-pending` now exits `1` when the migrations directory does not exist (instead
  of printing `already up to date`), and lists extra database migrations absent from the local
  folder instead of printing `already up to date` (still exiting `0`).
- `ERR_DUPLICATE_SQL_NAME` when two distinct foreign keys on one table collide on their generated
  or declared constraint name.
- On PostgreSQL, when migrated objects declare `source.rdb @resource` and a role holds
  `grant.rdb @access: owner` on that resource, `meta migrate` now connects as that owner role
  (`ERR_MIGRATE_NOT_OWNER`, `ERR_MIGRATE_OWNER_PASSWORD_UNSET`, `ERR_MIGRATE_RESOURCES_MIXED`,
  `ERR_MIGRATE_OWNER_AMBIGUOUS`), and `meta verify --db` compares database roles, grants, schema
  owners, and `PUBLIC` schema privileges against the model (`ERR_VERIFY_ROLES_RESOURCES_MIXED`).

**Fix:**

- Upgrade every machine and CI runner that runs `meta migrate` together.
- Ensure your deploy artifact includes the migrations directory (create an empty directory if no
  migrations exist yet, or pass `--out-dir`). Update scripts matching `already up to date` when a
  database can be ahead of the code.
- Set `@constraintName` on colliding foreign keys.
- For PostgreSQL models using `source.rdb @resource` with an `owner` grant, provision the owner
  role first, remove any other login from `--db` / `DATABASE_URL` and set
  `<SYSTEM>_<ROLE>_<RESOURCE>_PASSWORD` (or connect as the owner role), and revoke any undeclared
  `PUBLIC` schema privileges (`REVOKE ALL ON SCHEMA <schema> FROM PUBLIC`).
- `--rename-column`, `--rename-table`, and `--on-ambiguous` still work with a deprecation notice;
  record renames with `@renamedFrom` in the model instead.

### TypeScript runtime, providers, IAM library, and deploy packs

- **TPH bulk writes (`@metaobjectsdev/runtime-ts`):** `ObjectManager.updateMany`, `deleteMany`, and
  `createMany` on a single-table subtype now scope writes to that subtype's discriminator value
  (fixing sibling-row modification in `0.10.0`–`1.3.6`). Remove any manual discriminator workaround
  after upgrading.
- **Custom providers reading `ReferenceFacet.targetType`:** `ReferenceFacet.targetType` is now
  `string | readonly string[]`. Call `referenceTargetTypes(facet)` to read it as a list.
- **`iam` library (`"iam/db"`):** `iam_group` gains a required `organisation_id` and
  `uqGroupKey (organisation_id, key)`; `iam_role` gains a nullable `organisation_id`,
  `uqRoleKey (organisation_id, key)`, and `uqBuiltInRoleKey`; `iam_group_member` gains `status`
  (default `active`) and `source` (default `manual`); permission keys use dotted names
  (`purchasing.approve`). Backfill `iam_group.organisation_id` before making it `NOT NULL`. Copies
  made with `meta eject iam` do not change. See `docs/features/libraries.md`.
- **Deploy packs (preview, on npm from `0.1.0`; this is for projects that ran an earlier test build):**
  - The generated scripts read each secret from the environment variable of its name. To keep reading an Infisical store
    with `keys-axi`, add `"reader": "keys-axi"` to that store under `secrets.stores`.
  - Replace `backup` with `backupSchedule` and `keepBackups` with `backupDays` in
    `.metaobjects/settings.json` (`ERR_SETTINGS_INVALID`), and update `RESOURCE_SETTING_BACKUP` /
    `RESOURCE_SETTING_KEEP_BACKUPS` imports from `@metaobjectsdev/pack-systemd` to
    `RESOURCE_SETTING_BACKUP_SCHEDULE` / `RESOURCE_SETTING_BACKUP_DAYS`.
  - When a store grant or held token needs an adopted secret store and none is set, `verify` fails
    with `ERR_SECRET_STORE_UNSET`: set `secrets.adopted` (or `environments.<Env>.secrets.adopted`).
  - Plain scalar values for secret settings fail with `ERR_SECRET_VALUE_IN_SETTINGS`; use a
    `{ "key": "..." }` reference instead.
  - On Cloudflare (`@metaobjectsdev/pack-cloudflare`), queue consumers now require
    `onMessages: [<queue>]` on an `app.job` (`ERR_CLOUDFLARE_TRIGGER`); a consuming `app.service`
    must move to an `app.job`.
  - Models still using retired `deployment.worker`, `deployment.pages`, `cloudflare.*`, or
    `deployment.railway` follow `packs/cloudflare/CHANGELOG.md` and `packs/railway/CHANGELOG.md`.
  - Volumes use `grant.volume` and `<VOLUME>_PATH`; remove manual `<VOLUME>_PATH` variables and
    `product` settings on Compose, systemd, and Railway volumes.
  - Active-active two-region jobs now run in the first location only; regenerate deploy files to
    remove duplicate second-region jobs.

## Java and Kotlin

- **Strict list-query refusals (`400 filter.bare_field`, `400 filter.leading_wildcard_disallowed`):**
  Java and Kotlin now enforce the cross-port list-query contract. Bare field query parameters
  (`?status=active`, previously ignored) now answer `400 filter.bare_field` — send
  `?filter[status]=active` instead. Unescaped leading `%` in a `like` filter now answers
  `400 filter.leading_wildcard_disallowed` unless `@leadingWildcard: true` is declared — use
  `?search=` or remove the leading `%`.
- **Packaged Spring apps apply all `.metaobjects/config.json` settings:**
  `MetaDataLoaderConfiguration` now applies `wire`, `enums`, `api`, `rules`/`verify`, `migrate`,
  and `tenancy` from `classpath:.metaobjects/config.json` (or `metaobjects.physical-naming-config`),
  not just `naming`, `timers`, and `dependencies`. Missing or invalid explicit config paths or
  `metaobjects.metadata-sources` entries now fail startup. If your packaged config already set keys
  you did not expect to take effect at runtime, remove or reset them in the packaged file.
- **`PropertiesAttribute` stores `Map<String, Object>`:** Java code that cast a
  `PropertiesAttribute` value to `java.util.Properties` must now read it as `Map<?, ?>`.
  Constructing a `PropertiesAttribute` from `java.util.Properties` still works.
- **Nested Java classes and `@provided` value objects:** Stock Java and Kotlin generators name an
  external `@provided` value object by its configured package and short name, so they cannot name a
  nested Java class (`Outer.Inner`). Use a top-level class or a custom generator.
- **Closed-set attribute validation:** Java and Kotlin now refuse attribute values outside their
  registered closed set with `ERR_BAD_ATTR_VALUE`, matching the other ports.
- **Kotlin returning inserts on SQLite and MariaDB:** Regenerated Kotlin controllers and
  repositories import `SQLiteDialect` (and `MariaDBDialect` under `exposedApi=1`) and use
  `insertReturning`, which requires SQLite 3.35+ (modern `sqlite-jdbc`) and MariaDB 10.5+. Creates
  on those databases no longer issue a follow-up `SELECT`, so `AFTER INSERT` trigger mutations are
  not reflected in the create response.
- **Kotlin credential-table database errors:** Generated Kotlin controllers and repositories now
  rethrow a redacted `java.sql.SQLException` rather than `ExposedSQLException` on tables holding a
  credential field.
- **Removed or changed public and protected APIs:**
  - `SpringControllerGenerator`: removed protected helpers `PARAM_SORT`, `filterAllowlistArgs`,
    `writeFilterParse`, `writeParseSortHelper`, `writeSortParse`, and `writeTphListHead`, replaced
    by the generated `ListQuery` parser. Regenerate Java controllers and update subclasses.
  - `KotlinSpringControllerGenerator`: removed `emitTypedCoercer` and its empty file-facade class
    `KotlinSpringControllerGeneratorKt`, replaced by the generated `ListQuery` runtime. Regenerate
    Kotlin controllers and update subclasses.
  - `ReferenceDescriptor`: now `(attr, facet)` with `ReferenceFacet`. `targetType` and `errorCode`
    move onto `ReferenceFacet`, `targetSubType` becomes `ReferenceFacet.targetSubTypes()`, and
    `dottedFieldPath` becomes `ReferenceFacet.fieldPath()`.
  - `SymbolTable`: the public no-argument constructor `SymbolTable()` is removed; call
    `SymbolTable.build(root)`.

## C#

- **Removed or changed public and protected APIs:**
  - `MetaObjects.Codegen.Generators.RoutesGenerator`: removed protected helpers `NullsLargestSort`
    and `WriteListPage`, replaced by `WriteListQuery` and `WriteListPageAndAnswer` (using
    `EfCoreFilterDispatch.ApplySort` and `ListMarker.PageBody`). Regenerate routes and update
    subclasses.
  - `StandardRoutesPlan` and `TphRoutesPlan`: removed `SortFields` and `DecimalSortFields`; read
    `SortFieldNodes` instead.
  - `ReferenceDescriptor`: now `(Attr, Facet)` with `ReferenceFacet`. `TargetType` (now
    `TargetTypes`, with a single-name constructor kept) and `ErrorCode` move onto `ReferenceFacet`,
    `TargetSubType` becomes `ReferenceFacet.TargetSubTypes`, and `DottedFieldPath` becomes
    `ReferenceFacet.FieldPath`.

## Python

- **Strict list-query refusals (`400 filter.bare_field`, `400 filter.leading_wildcard_disallowed`):**
  Bare field query parameters (`?status=active`) now answer `400 filter.bare_field` (send
  `?filter[status]=active`), and unescaped leading `%` in `like` answers
  `400 filter.leading_wildcard_disallowed` unless `@leadingWildcard: true` (use `?search=` or
  remove the leading `%`).
- **`ObjectManagerDb.find_many` and `count` refuse unknown filter and sort names:** Passing an
  unknown field or column name now raises `ValueError` before SQL is sent (and generated routers
  answer `400` when the unknown name came from the client).
- **Unnamed nested nodes across files:** Redeclaring an unnamed nested node (such as a validator,
  view, or `source.rdb`) in a second file is no longer folded into the first. Two primary
  `source.rdb` children now fail with `ERR_SOURCE_MULTIPLE_PRIMARY` unless one declares another
  `@role`, and `overlay: true` on an unnamed nested node fails with `ERR_OVERLAY_NO_TARGET`.
- **Removed or moved exports:**
  - `metaobjects.codegen.runtime.shared_predicates`: removed `SQL_EXPR_DEFAULT_PATTERNS` and
    `is_sql_expr_default`; use `database_default_expression` from
    `metaobjects.meta.persistence.db.default_expression`.
  - `metaobjects.loader.registered_validation`: `SymbolTable` moved to
    `metaobjects.loader.symbol_table`.
  - `ReferenceDescriptor`: now `(attr, facet)` with `ReferenceFacet`. `target_type` and
    `error_code` move onto `ReferenceFacet`, `target_sub_type` becomes
    `ReferenceFacet.target_sub_types`, and `dotted_field_path` becomes `ReferenceFacet.field_path`.
- If you are upgrading from `1.2.x`, also see
  [python-object-manager-split.md](python-object-manager-split.md).

## Rust

- **Declared dependencies require snapshots and a lock file:** `resolve_collection` now loads
  declared `dependencies` from `.metaobjects/deps/` and verifies `.metaobjects/deps.lock.json`
  (`ERR_DEPENDENCY_SNAPSHOT_STALE`, `ERR_DEPENDENCY_METAMODEL_INCOMPATIBLE`,
  `ERR_DEPENDENCY_NODE_COLLISION`). Run `meta deps sync` and commit the snapshot and lock file.
- **Struct and constructor changes:**
  - `Collection` gained `resolved_dependencies`, `file_ids`, `imported_packages`,
    `imported_nodes`, and a private field; construct it with `resolve_collection` instead of a
    struct literal.
  - `ReferenceDescriptor` is now `{ attr, facet }` with `ReferenceFacet` (`target_type`,
    `error_code`, `field_path`, and `within: Option<_>`).
  - `AttrSchema` gained `reference: Option<_>`, `MetaError` gained `provider_code: Option<_>`,
    `metaobjects::node::Attr` gained `resolved_targets: Option<_>`, and `GenContext` gained
    `registry`; set them on any hand-built struct literals.
  - `TimerRegistry::record_at` is now `pub(crate)`.
- **`RESTRICT` foreign-key deletes answer `409 constraint_violation`:** see
  [Constraint errors use exact driver codes](#constraint-errors-use-exact-driver-codes).

## Turning on call timers

Call timers are **off by default**: leaving them off keeps generated code byte-identical.

1. Ensure the timer runtime package is a **runtime dependency** (`@metaobjectsdev/runtime-ts`,
   `MetaObjects.AspNetCore`, `metaobjects-metadata` and `metaobjects-core-spring`, `metaobjects`,
   or the `metaobjects` crate).
2. Add `"timers": { "generate": true }` to `.metaobjects/config.json` and regenerate. Generated
   routes, declared services, and supported data-access layers (plus `iamPolicyFile()`'s
   `allows(...)` in TypeScript) then record calls, failures, and percentiles in fixed memory.
3. To serve `GET /timers`, add `"libraries": ["timers"]` to `.metaobjects/config.json` (Java and
   Kotlin on 1.4.0: declare `timers` under `<loader><libraries>` in `pom.xml` instead) and mount
   your port's timers endpoint, passing the environment variable name holding the secret key (when
   unset or empty, the route is not mounted):
   - **TypeScript:** `mountTimersRoute` (`@metaobjectsdev/runtime-ts/fastify`) or
     `mountTimersRouteHono` (`@metaobjectsdev/runtime-ts/hono`), and optionally
     `mountTimersPageRoute` / `mountTimersPageRouteHono` for `GET /timers/page` (note that
     `/timers/page` sends its own strict SHA-256 `Content-Security-Policy`; pass `env` on
     Cloudflare Workers where secrets are not in `process.env`). `securityTests()` recognizes
     library-owned runtime routes like `GET /timers` and omits 401/403 assertions for them while
     keeping them in `EXPECTED_ROUTES`.
   - **Java and Kotlin:** `TimersRoute.route(...)` (`metaobjects-core-spring`).
   - **C#:** `MapTimersRoute(...)` (`MetaObjects.AspNetCore`).
   - **Python:** `timers_router` / `mount_timers_route` (`metaobjects.timers_endpoint`).
   - **Rust:** `meta_http::timers_router("TIMERS_KEY", "/api")` (generated into `meta_http` when
     routes exist and either `"libraries"` includes `"timers"` or `"timers": { "generate": true }`).
4. Wrap by hand only calls that leave the process (external HTTP, AI providers, hand-written SQL,
   queues, files) or long jobs — never fast in-memory helpers or tight loops. On routes, services,
   and all TypeScript timers, 4xx refusals count as calls, not failures.

Full reference and per-language examples:
[call-timers.md](../../../agent-context/skills/metaobjects-codegen/references/call-timers.md) (also
installed at `.claude/skills/metaobjects-codegen/references/call-timers.md` by `agent-docs`) and
the "Call timers" section of your port's guide under [docs/ports/](../../ports/).

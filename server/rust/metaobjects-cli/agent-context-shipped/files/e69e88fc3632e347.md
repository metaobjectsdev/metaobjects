# Schema migrations — `meta migrate`, the reference migration helper (every port)

`meta migrate` is **one option** for any port. Each language's native migration tool
is first-class — EF Core Migrations, Flyway or Liquibase, Exposed, Alembic, sqlx —
handed the schema `npx meta schema` prints. The Node `meta` CLI
(`@metaobjectsdev/cli`, on top of `@metaobjectsdev/migrate-ts`) hosts the reference
helper, and `meta verify --db` checks a live database whichever tool migrated it. The
non-TS ports ship **no** migration command of their own, and (ADR-0015 Decision 2) the
JVM runtime's dev/test schema auto-create path (`MetaClassDBValidatorService` + the
drivers' DDL) was removed: OMDB is pure data-access.

This page is for a project that chose `meta migrate` (any server language). Only schema
crosses to Node; per-port `gen`/codegen stays native to the language.

## Contents
- Install (Node, dev-only)
- Output format
- The workflow
- Renames and destructive changes
- Fixed rows (reference data)
- Dialects
- Live-DB drift: `meta verify --db`
- Index modeling (Postgres)
- Projection views (generated view DDL)
- DDL-ownership escape valves (`@sql` / `@unmanaged`)
- Adopting an existing database (non-destructive)
- Ratchet lints for what `verify` cannot see
- Not yet shipped

## Install (Node, dev-only)

```bash
npm install --save-dev @metaobjectsdev/cli @metaobjectsdev/migrate-ts
npm install --save-dev pg                       # Postgres
npm install --save-dev @libsql/kysely-libsql    # SQLite: remote libsql: URLs, `verify --replay`, or Node before 22.13
```

A local SQLite file needs no driver on Node 22.13 or later (built-in `node:sqlite`) or on Bun.

Install the driver in the **same package** as `@metaobjectsdev/cli`: the CLI loads it
from its own install location. In a monorepo that is the package that depends on the CLI,
not necessarily the one that runs your app. D1 needs no driver here (it goes through
Wrangler).

You point the tool at the **same database your server connects to** — its
connection is independent of your runtime tier.

## Output format

`meta migrate` (and the CLI generally) is TTY-aware: when stdout is a terminal it
emits human-readable text; when piped to an agent or CI system it defaults to TOON
(a compact, unambiguous machine-readable format). Override with `--format`:

```bash
meta migrate ... --format toon   # TOON (machine-readable, the pipe/agent default)
meta migrate ... --format json   # JSON
meta migrate ... --format text   # human-readable text (the TTY default)
```

Structured errors and next-step hints are also emitted on stdout (not stderr) in the
active format, so callers can parse them without scraping stderr.

## The workflow

### Fresh database: create the tables with `--from-db … --apply`

The default `meta migrate` path is **offline** — it diffs metadata against a
committed schema snapshot rather than the live DB. On a fresh database there is no
snapshot yet, so the first command introspects the (empty) database instead:

```bash
meta migrate --from-db --db file:dev.sqlite --dialect sqlite --slug init --apply
```

That diffs metadata against what is *actually* in the database (nothing), emits the
full `CREATE TABLE` set, applies it, and records the resulting snapshot — so the
everyday offline flow works immediately afterwards, with no extra step.

**Do NOT reach for `meta migrate baseline` on a database that does not exist yet.**
An offline baseline derives the "existing" snapshot from your *metadata*, recording
your entities' target shape as already applied: no table is ever created, every
later `meta migrate` reports `no changes` (exit 0), and the failure only surfaces at
the API layer as `no such table`. The CLI now refuses an offline baseline when it can
prove the target `--db` is empty, and its no-snapshot hint routes to the `--from-db`
command above.

`baseline` is for the other case — **adopting** metadata onto a database that already
has its schema (a pre-existing, non-MetaObjects setup), where you want to record
current state without emitting any DDL:

```bash
meta migrate baseline --from-db --db postgresql://... --dialect postgres
```

### Generating a migration

1. **Generate a migration** by diffing metadata vs the prior state (the live DB or a
   committed snapshot). The engine emits paired `up.sql` + `down.sql`:

   ```bash
   meta migrate --dialect postgres --slug add-user-shipping   # offline: diff vs the committed snapshot
   meta migrate --dialect postgres --slug add-user-shipping --dry-run   # preview without writing
   meta migrate --from-db --db postgresql://... --dialect postgres --slug add-user-shipping
                                                              # diff vs the LIVE database instead
   ```

   `--dialect` is load-bearing — it selects the diff pipeline, not just the SQL
   flavor. It is *required* offline and on `baseline`; with `--db` it is
   auto-detected from the URL scheme. The default path is offline (`--db` is
   ignored without `--from-db` or `--apply`); pass `--from-db` when you want the
   diff taken against the live database.

2. **Review the SQL.** Read the emitted `up.sql` (forward) and `down.sql`
   (rollback) before applying. Destructive changes (drop column / drop table) are
   opt-in — the engine refuses them until you allow each kind by name (`--allow`,
   below). A drop beside an add stops the run until the model records the rename or
   you allow that drop. It never guesses.

3. **Apply** the pending migrations against the DB; migration history is tracked in
   a ledger table:

   ```bash
   meta migrate --dialect postgres --slug add-user-shipping --db postgresql://... --apply
                                                              # generate ...and apply it
   meta migrate apply-pending --db postgresql://... --dialect postgres
                                                              # replay committed migrations, no diff (fresh DB / CI)
   meta migrate --db postgresql://... --rollback <target>     # run down.sql for migrations newer than <target>
   meta migrate --db postgresql://... --rollback ""           # roll back everything (empty target)
   ```

## Renames and destructive changes

A renamed field or object is a renamed column or table, and the diff cannot tell that
from a drop plus an add. Record the old name on the item itself, and the data is kept:

```yaml
- field.string:
    name: originPort
    "@renamedFrom": { name: "acme::shipping::Shipment.originCity" }
```

- The value is the item's old full name: `pkg::Object` or `pkg::Object.member`. When the
  model declares the physical name and that is what changed, the key is `column`
  (`"public.shipments.origin_city"`), `table` or `view` (`"public.stops"`), always with the
  schema, `public` when the model names none.
- Several old names go in one string, separated by commas.
- **If you forget it, `meta migrate` writes nothing and prints the line to add.** Paste it into
  the item it names, at the indent of that item's other keys, and run the same command again.
- Leave the line in place. It is used only where a database still has the old name;
  `meta verify --db <url>` says which databases do. Delete it only when the old name is in use
  again (`ERR_RENAMED_FROM_IN_USE`).
- Change a column's type, nullability or default in a later run, not in the rename's.
- `verify` lists what a rename leaves for you to do (`WARN_RENAMED_FROM_*`): a topic or
  collection, keys in stored JSON, a derived permission name. These never fail a build.
- `--rename-column`, `--rename-table` and `--on-ambiguous` are deprecated: they fix one database
  and leave the next one to lose its data.
- `--allow <csv>` permits a destructive change by kind. A refusal names the token it
  needs. The tokens: `drop-column`, `drop-table`, `type-change`, `drop-index`, `drop-fk`,
  `drop-check`, `drop-view`, `drop-view-cascade`, `drop-column-read-by-view`,
  `adopt-view`, `nullable-to-not-null`, `drop-identity-default`, `drop-comment`,
  `drop-unmanaged`. `drop-column:<schema.table.column>` and `drop-table:<schema.table>`
  permit one named drop. Changing an enum's values replaces its CHECK, so it needs
  `--allow drop-check`. `drop-column` deletes the column's data: for a rename use
  `@renamedFrom`, never `--allow drop-column`.
- `migrate.allow` in `.metaobjects/config.json` sets the same thing for every run. Prefer the flag: a standing allowance hides the next destructive
  change from review.

`docs/features/migrations-and-drift.md`, "Renames and populated tables", covers what a
rename carries with it (constraint names, views) and changes that need a backfill.

## Fixed rows (reference data)

Rows the app needs in every environment (order statuses, countries, message texts) go in a file in
`rows/`, beside the model. Never hand-write `INSERT`s for them in a migration.

```yaml
# rows/OrderStatus.yaml
shop::OrderStatus:
  rows:
    - { code: open,    label: Open, "@renamedFrom": new }   # new becomes open, keeps its id
    - { code: shipped, label: Shipped }
  delete:
    - { code: lost }
```

- Then run `meta migrate --slug <name>` as for a schema change. It writes the rows after the schema changes.
- Do not give ids, keys or an order. Rows match by the model's unique key (`identity.secondary`), and
  a reference is written as the other row's key: `status: open`.
- A row that must go moves from `rows` to `delete` and stays there. Taking it out of both stops
  `meta migrate`, which prints the line to paste.
- A delete stops the whole migration while another row still uses the row. Move that data in a
  migration of its own first; do not remove the check.
- `once: true` beside `rows` is for texts people may edit: a missing row is added, an existing one
  never changed.
- `key: <name>` is needed only when `meta migrate` asks for it.
- `meta verify --db` fails on a missing row, a changed value or a deleted row that is still there.
- Postgres, SQLite and D1. Not for large data, secrets, or values that differ per environment.

`docs/features/fixed-rows.md` has worked examples and the limits.

## Dialects

- `postgres` (default) — native `ALTER`s.
- `sqlite` (libsql / Turso) — native `ALTER`s where supported (≥ 3.35), bundling
  recreate-and-copy per table when a change needs it.
- `d1` (Cloudflare D1) — **TS-only**; targets D1 via the wrangler CLI, writes
  Wrangler's native `migrations/<seq>_<slug>.sql` layout. Pass `--dialect d1`.

## Live-DB drift: `meta verify --db`

`meta verify --db` introspects the live database and fails if its schema has
diverged from the metadata (a column the metadata no longer declares, a missing
index, a type mismatch). This is the **authoritative** DB-vs-metadata gate for every
port — wire it into CI. The JVM ports have no runtime schema-validation surface of
their own (ADR-0015 Decision 2 removed it); the Node `meta verify --db` is the only
gate that owns DB drift, for every port.

A clean run is silent; a failure names the drifted table/column. Bias toward
trusting the tool — a drift failure almost always means the metadata changed and the
DB didn't follow.

## Index modeling (Postgres)

Two index types, distinguished by uniqueness (ADR-0040) — both carry the same
physical-shape escapes contributed by the db provider:

- **`identity.secondary`** — a UNIQUE alternate key (uniqueness is the type; the legacy
  `@unique` attr was removed from it).
- **`index.lookup`** — a NON-unique retrieval index (`@fields` required).

Shared physical escapes:

- `@orders` — per-key sort direction, positional to `@fields` (`["asc", "desc"]`).
  Omit for all-ascending; drives `DESC`-ordered index keys (e.g. a recency index).
- `@where` — a partial-index predicate (raw SQL, e.g. `"delivered_at IS NULL"`),
  emitted as `WHERE (<pred>)`. The index then covers only matching rows.
- `@using` / `@expr` — index method and functional-expression escapes.

A non-unique recency index is `index.lookup`:

```json
{ "index.lookup": { "@fields": ["userId", "createdAt"],
    "@orders": ["asc", "desc"], "@where": "archived_at IS NULL" } }
```

The `@where` / `@using` / `@expr` / `@orders` attributes are **index** physical
escapes on `identity.secondary` / `index.lookup` — they are NOT a raw-SQL escape
hatch for views. For a genuinely-irreducible view body, use the `source.rdb`
**`@sql`** escape (a tool-managed, opaque hand-written body — see the
"DDL-ownership escape valves" section below); for a DB object owned entirely by
Flyway / a hand-migration, use **`@unmanaged`**.

## Projection views (generated view DDL)

A read-only projection (`object.projection` with a `source.rdb` `@kind: view` child)
does **not** get a hand-written `CREATE VIEW`. `meta migrate` synthesizes the view
DDL from the projection's `origin.*` children — `passthrough` columns, `aggregate`
rollups (`count`/`sum`/`avg`/`min`/`max`), and `collect` array rollups — through the one
canonical view-SQL emitter shared with drift detection.

- Change the projection (add a passthrough, change an aggregate) → `meta migrate`
  emits a `create-view` / `replace-view`; a change to a source-table column the view
  selects auto-recreates the dependent view.
- `meta verify --db` **body-compares** a modeled view — a live `CREATE VIEW` that no
  longer matches the projection is `replace-view` drift.
- A **hand-authored, unmodeled** DB view is *unmanaged* — never diffed, never
  dropped, never reported as actionable drift. That is the blind spot: a hand-written
  view that could have been a projection drifts silently, so it is caught by the
  `metaobjects-audit` skill, not here.

**Do not hand-author view SQL for a shape origins can express** — model it as a
projection so the view DDL is generated and drift-checked. For a genuinely
irreducible view (recursive CTE, window function, set operation) that origins
can't express, use the `@sql` escape below rather than a hand-edited migration
file — that keeps the view tool-managed (emitted, fingerprinted, drift-checked)
instead of accidentally unmanaged.

## DDL-ownership escape valves (`@sql` / `@unmanaged`)

Two mutually-exclusive `source.rdb` attributes express *who owns a DB object's
DDL* (ADR-0043). They are the escape from "a projection's view is always
synthesized from its `origin.*` children."

**`@sql`** — a hand-written view body the tool **registers, fingerprints, and
drift-checks but never authors or parses**. The value is the body *inside*
`CREATE VIEW <name> AS …` (not the `CREATE` wrapper, not the name). Legal only on
a read-only kind; v1 migrate lowers it on `@kind: view` only (matview/proc → a
hard error, deferred). Authored sigil-free in YAML as a block scalar:

```yaml
object.projection:
  name: OrgTree
  children:
    - source.rdb:
        kind: view
        view: v_org_tree
        sql: |
          WITH RECURSIVE t AS (
            SELECT id, parent_id FROM org WHERE parent_id IS NULL
            UNION ALL SELECT o.id, o.parent_id FROM org o JOIN t ON o.parent_id = t.id)
          SELECT * FROM t
    - field.long: { name: id, extends: Org.id }
    - identity.primary: { extends: Org.pk }
```

The `extends`-bound identity/fields declare the read model's shape and row
identity *without* triggering wrong synthesis (the suppression rule). The view is
emitted verbatim with a fingerprint COMMENT stamp; a second `meta migrate` is a
no-op. **Adopting a pre-existing hand-written view** at that name: the first diff
reports `replace-view` **blocked** (an unstamped view is indistinguishable from
someone else's SQL) — run **`meta migrate --allow adopt-view`** once to stamp it,
then it converges. `@sql` **forbids** `origin.*` children and a `@filter` on the
same host (two sources of truth → load error).

**`@unmanaged: true`** — this DB object (a view **or a table**) is managed
elsewhere (Flyway / a hand-migration owns its DDL). `meta migrate` never creates,
drops, or drift-checks it; `meta verify --db` reports it as *external (declared)*.
Legal on any `@kind`, including `table` (the Flyway-owned-entity case). An FK from
a managed table into an `@unmanaged` table resolves its physical name, but the
external object must exist before that FK is applied (a documented ordering caveat,
not enforced).

`@sql` and `@unmanaged` are **mutually exclusive** on one source.

## Adopting an existing database (non-destructive)

`meta verify --db` / `meta migrate` can reach **zero drift** against a hand-built
schema without a rewrite:

- **`meta migrate --from-db`** reverse-engineers a baseline from the live DB so the
  first diff is empty.
- **Auto schema-scope** — the diff manages only the schemas the metadata *declares*
  (via `source.rdb @schema`); tables in undeclared schemas belong to another owner
  and are left untouched. This is what lets several apps share one database, each
  owning its own schema, with a clean per-owner `verify --db` and no manual ignore
  lists. A downstream app that extends the toolkit's DB declares its own `@schema`,
  models only its tables, and runs its own migrate/verify against that scope.
- **`identity.reference @constraintName`** pins a foreign-key constraint name so the
  metadata can match an existing DB's naming convention without a destructive
  rename.
- **`identity.reference @onDelete` / `@onUpdate`** pin a foreign key's referential
  actions directly on the FK (ADR-0047) — the way to match an adopted DB's existing
  `ON DELETE`/`ON UPDATE` behavior when the model declares no `relationship.*` for
  that FK (a relationship's explicit action or subtype default otherwise supplies
  it, whichever side of the FK declares the relationship).

## Ratchet lints for what `verify` cannot see

`verify` compares artifacts with the metadata, so it passes a model that is consistently
wrong, such as a UUID column modeled as `field.string` with `@dbColumnType: uuid`. For a rule
like that, add a project-local CI lint over the metadata sources. A grep is enough:

```
# fail the build if any field.string carries @dbColumnType: uuid.
# Illustrative: tune the matcher to your source format (canonical JSON or sigil-free YAML).
! grep -rEzl '"field\.string"[^}]*"@dbColumnType"[^}]*"uuid"' metaobjects/
```

Make it a ratchet: it stays red until the last offending field is `field.uuid`, so it is both
the migration's completion check and a permanent guard against the smell coming back.

The other rule worth a ratchet is **no physical name as a literal**. Nothing in `verify`
reads the code you wrote: `--codegen` compares generated files with a fresh generation and
`--db` compares the database with the metadata. Build the alternation from the metadata's own
`@table` / `@view` / `@column` values and fail on any hit outside generated output:

```
# fail the build if a declared physical name is spelled in hand-written source.
# Illustrative: generate the alternation from your metadata. A typed ORM handle never matches.
! grep -rEn '"(orders|created_at|purpose_code)"' src/ --exclude-dir=generated
```

The fix for a hit is the `<Entity>Names` constant (`metaobjects-runtime-ui`).

An **enum member as a literal** takes the same ratchet, one alternation per enum built from its
`@values`. Scope it to the enum's own field so an ordinary word does not match, and exempt a
test that pins the wire value on purpose. On TypeScript `meta verify` already advises on these
(`enum-literal`); this is the form for the other ports, or to make it fail:

```
# fail the build if a member of Order.status is typed as a string in hand-written source.
! grep -rEn "status['\"]?[^a-zA-Z]{1,8}['\"](PENDING|PAID)['\"]" src/ --exclude-dir=generated
```

## Not yet shipped

Triggers, generated (computed) columns, exclusion (`EXCLUDE`) constraints, MySQL
(the dialects are `postgres`, `sqlite` and `d1`), and data migrations: a column type
change IS emitted (Postgres `ALTER COLUMN … TYPE` with the `USING` conversion the cast
needs; SQLite rebuilds the table), but a change that needs a data transformation
beyond a cast — a backfill, a split or merge of columns — is yours to write.

What *is* shipped, since this list used to say otherwise: **CHECK constraints are
emitted, created, diffed and dropped** — derived from the model, never written as raw
SQL. `field.enum` membership (`IN (…)`, the mapped integers for an `@intValueMap`
enum), `validator.numeric` min/max, `validator.length` min/max, `validator.regex`
(Postgres only — SQLite has no regex operator), and the entity-level cross-field
validators (`comparison`, `requiredWhen`, `presentIff`, `atLeastOne`, `exactlyOne`) each become a
named `CHECK`. Array columns get none (the element rules are enforced app-side).
(Partial + descending **indexes** are supported too — see Index modeling above.)

# Migrations and drift detection

MetaObjects treats metadata as the source of truth and generated code + database
schema as derived. Migration is the build-time pipeline that emits SQL DDL from
metadata diffs; **drift detection** is the cross-cutting discipline that catches
divergence between metadata, code, DB, and prompts.

There are **7 drift sources**, and the toolchain has a guard for each.

## The 7 drift sources

| Drift source | Caught by | When |
|---|---|---|
| **Code-vs-DB** | Codegen — the generated SQL DDL is emitted from the same metadata as the entity / table code. | Build time |
| **Code-vs-API-doc** | Cross-port codegen from the same metadata. | Build time |
| **DB-vs-metadata** | `meta verify --db` (TS CLI) — introspects the live DB and fails if it has drifted from metadata. Includes modeled projection **view bodies** (a changed `CREATE VIEW` is drift, reported with what differs: the first differing excerpt of the text on SQLite/D1, the deparsed body on Postgres's scratch-database path, a fingerprint mismatch otherwise), and the fixed rows of any [rows files](fixed-rows.md). A view `meta migrate` drops and recreates only because the migration alters a table it reads, with its definition unchanged, is not drift and is not reported; a hand-authored *unmodeled* view is unmanaged and never flagged. Run by the Node CLI whichever tool built the schema (ADR-0015 Amendment 2); on the JVM ports the runtime auto-create/validator path was removed (ADR-0015) and the `metaobjects:verify` Maven goal is not available. Cloudflare D1 has no client wire protocol, so it can't go through `--db`'s Kysely-driver introspection — use `meta verify --dialect d1 [--d1 <binding>] [--remote]` instead (the same wrangler-shelled-out path `meta migrate --dialect d1` uses); `--remote` is required to check the *deployed* database, not the local `wrangler dev` shadow copy. Pointing `--db file:` at wrangler's local D1 state directory (`.wrangler/state/**/d1/**`) still runs, but only verifies that local copy — `verify` warns when it detects this. | CI on every PR |
| **Migration-vs-metadata** | The Node `meta migrate` emits migrations FROM metadata diffs — they cannot drift from metadata by construction. The Node `meta migrate` is the reference migration helper for every port (`@metaobjectsdev/cli migrate`, ADR-0015); each language's own tool is equally first-class (ADR-0015 Amendment 2). The C# and Python migrate surfaces were removed. | Build time |
| **Generated-edited** | A committed hash manifest refuses an edited generated file by name in every port; only TypeScript also three-way merges, on the machine that generated it. The rule is in [own-your-codegen.md](own-your-codegen.md#hand-edits-and-the-hash-manifest-every-port). `verify --codegen` names each edited file in every port. In TypeScript it fails on one when `.metaobjects/config.json` sets `"verify": { "handEdits": "fail" }` (what `meta init` writes) and reports it as a notice otherwise — except a file its generator declares meant to be filled in by a person (a requirement-test stub), whose edit is the product's own instruction and is not judged; the C#, Java, Kotlin and Python gates compare bytes, so an edit always fails there ([cli.md](cli.md)). | Build time (CI) |
| **Prompt-vs-payload** | FR-004 `Renderer.verify` parses `{{...}}` references in templates and checks each one exists on the payload VO. | Build time + runtime |
| **Generated-vs-runtime** | Kotlin / Java `MetadataStartupValidator` (from Spring `ApplicationReadyEvent`) re-loads metadata at startup and asserts the generated table objects match. | App startup |

## Authoring (no metadata change required)

Migration is invisible to the metadata author — the same `Author` declaration
drives a `CREATE TABLE` on the first run and an `ALTER TABLE` on later runs.

```json
{
  "object.entity": {
    "name": "Author",
    "children": [
      { "source.rdb": { "@table": "authors" } },
      { "field.long":   { "name": "id" } },
      { "field.string": { "name": "name", "@required": true, "@maxLength": 200 } },
      { "field.string": { "name": "bio",  "@maxLength": 2000 } },
      { "identity.primary": { "@fields": "id", "@generation": "increment" } }
    ]
  }
}
```

Add a new `email` field tomorrow — the next `meta migrate` emits the
`ALTER TABLE` for the new column.

## Migration commands per port

### TypeScript

Diff metadata vs DB and emit migration SQL:

```bash
meta migrate
```

Preview without writing:

```bash
meta migrate --dry-run
```

The Cloudflare D1 dialect (TS-only):

```bash
meta migrate --dialect d1
```

Dialects: `postgres` (default), `sqlite`, `d1`. MySQL is a code generation and runtime
dialect only; `meta migrate --dialect mysql` is refused with that explanation, and the DDL is
yours (`docs/recipes/mysql.md`). Output lands under the path
configured in `metaobjects.config.ts` (typically `./migrations/<timestamp>__<slug>.sql`).

**The SQLite driver on Node.** `meta migrate --db` and `meta verify --db` use
`@libsql/kysely-libsql` when it is installed. When it is not, a local `file:` URL or `:memory:`
opens through Node's built-in `node:sqlite` (Node 22.13 or later), so a project needs no native
driver to migrate or check a local database. A remote `libsql:` URL and `meta verify --replay`
still need the libsql driver.

**`meta schema`** prints the expected schema without migrating anything: the `CREATE`
statements `meta migrate` would write for an empty database (`--as ddl`, the default), or the
neutral JSON document (`--as json`), the same format as the committed snapshot and described in
[schema-snapshot-format.md](schema-snapshot-format.md). It builds the schema as `meta migrate`
does, with the project's conventions, `migrate.scope`, the dependency exclusion and the
projection and report views, and reads no database and no snapshot. Use it to hand the schema
to a native migration tool, to review it, or to diff it between two commits.

```bash
meta schema --dialect postgres > schema.sql
meta schema --dialect postgres --as json --out schema.json
```

**`meta migrate apply-pending`** replays the committed migration files against `--db`
in order, ledger-tracked (`_metaobjects_migrations`) and transactional — with **no
diff**. It takes the database from `--db`, `DATABASE_URL` or `migrate.databaseUrl`, and
prints the database name and which of the three it came from on its first line. It loads
the metadata only on Postgres, and only to learn which role owns the database
([below](#migrations-run-as-the-databases-owner)); a project with no metadata replays as before. For a project whose chain *builds* the schema, it is the
way to provision a fresh or CI database from the committed migrations; run
[`meta verify --replay`](#meta-verify---replay--the-chain-applies-from-empty) to know
you are one of those. A project adopted with `migrate baseline --from-db` is not: its
chain starts after the schema already existed, so there is nothing for `apply-pending`
to build. `meta migrate --apply`, by contrast, is diff-first — it authors a new
migration from the metadata-vs-DB diff before applying it. `apply-pending` just runs
the pending already-committed files, making it idempotent; `--dry-run` lists what would
run without writing to the database — it reads `_metaobjects_migrations` if it exists
and treats an absent ledger as empty, creating neither the ledger table nor (on
Postgres) its schema. postgres/sqlite only — on D1 use `wrangler d1 migrations apply`.

A deploy that stops partway continues when it is run again. Each migration executes and
records its `_metaobjects_migrations` row in one transaction, so a migration that fails
rolls back cleanly and stays unrecorded; fixing the cause and running `apply-pending`
again picks up from the migration that failed (`meta migrate status` shows where it
stopped).

When the migrations directory does not exist, `apply-pending` refuses with exit 1 and
names the directory it looked for rather than reporting up to date. A directory that
exists and holds no migrations stays exit 0 (for example, a project adopted with
`migrate baseline --from-db` before its first migration). For a project whose deploy has
no migrations folder — because it has not written a migration yet, or because a release
artifact or container image omitted the hidden `.metaobjects/` directory — `apply-pending`
stops with exit 1 instead of silently succeeding; include the migrations directory in the
deploy, create an empty directory if no migrations exist yet, or pass `--out-dir` to
point at the right path.

When `_metaobjects_migrations` holds migrations that are not present in the migrations
directory, `apply-pending` lists them rather than saying `already up to date`, changes
nothing for them, and exits 0 (if pending migrations are also present, it lists the extra
migrations first and then applies the pending ones). This is expected after rolling back
to older code, and can also happen when two projects share one ledger table.

**`meta migrate status`** checks the database against the committed migrations directory
without writing anything: it reads `_metaobjects_migrations` if it exists (treating an
absent ledger as empty), creates neither the ledger table nor its Postgres schema, and
takes no lock. It takes the database from `--db`, `DATABASE_URL` or `migrate.databaseUrl`
and prints the database name and where the address came from, matching `apply-pending`:

```bash
meta migrate status --db postgresql://localhost/mydb
meta migrate status --format json
```

Exit codes:

- **0** — up to date for this code, including when the database also has extra migrations
  this code does not have (expected after a rollback, when another project shares the
  ledger table, or when old migration folders were deleted). A script that must stop on
  extra migrations reads `ahead` from `--format json`.
- **1** — the database is behind (lists pending migrations and prints the `apply-pending`
  command to run), an already-applied migration's `up.sql` checksum changed, or the
  migrations directory is missing or unreadable.
- **2** — no database was given, a database permission error occurred, or the project uses
  D1 or Flyway (refused with a pointer to `wrangler d1 migrations list` or `flyway validate`).

On SQLite, when the database file does not exist yet, `status` and `apply-pending --dry-run`
do not open or create the file: they treat the ledger as empty, list every migration as
pending, and print a line noting that the file does not exist yet along with its path.

#### Migrations run as the database's owner

When the model describes its database (ADR-0070), `meta migrate` connects as the role granted
`owner` on it, so that role owns every table and view a migration creates. The model says
which role; it never holds a password. Every subcommand that connects (`--from-db`, `--apply`,
`--rollback`, `baseline`, `apply-pending` and `status`) does this, on Postgres:

1. **Which database.** The objects the run migrates (after `migrate.scope` and the dependency
   exclusion) name a `resource.rdb` through `source.rdb @resource`. Objects in two databases are
   refused (`ERR_MIGRATE_RESOURCES_MIXED`) when one of those databases has an owner: one run
   connects to one, so give each its own `migrate.scope`. With no owner granted on any of them,
   the run goes on as before.
2. **Which role.** The role holding a `grant.rdb` with `@access: owner` on that resource that
   covers the schemas the run migrates (a grant without `@schema` covers them all). Two such roles
   are refused (`ERR_MIGRATE_OWNER_AMBIGUOUS`); narrow `migrate.scope` to one owner's schemas.
3. **How to log in as it.** The login is the role's derived name, `<system>_<role>` in snake
   case (`fit_migrator` for role `migrator` of system `Fit`), the name the provisioning step
   creates. Leave the login out of `--db` / `DATABASE_URL` and the run takes the owner's, with
   its password from the environment variable `<SYSTEM>_<ROLE>_<RESOURCE>_PASSWORD`
   (`FIT_MIGRATOR_DB_PASSWORD`), the key the provisioning step set it from. If that variable is
   not set the run stops and names it (`ERR_MIGRATE_OWNER_PASSWORD_UNSET`). An address that
   already names the owner's login, with its password, is used as given.
4. **Anyone else is refused.** An address that names another login (an app's role, or the
   administrator) is refused before it connects, `ERR_MIGRATE_NOT_OWNER`. After connecting, the
   run checks `session_user` on the server and refuses the same way if it is not the owner.

```bash
infisical run --env=prod -- npx meta migrate apply-pending --db postgres://db.internal:5432/fit
```

The address carries no login; the owner's password comes from the environment, filled here by
a key store's own command.

Nothing changes for a model whose sources name no `resource.rdb`, for a resource that grants
`owner` to nobody, or on SQLite and D1, which have no roles: the run connects with the address
and login it was given, as before. Creating the roles is a separate step that runs first, as an
administrator (the delivery pack's provisioning SQL). The scratch database a Postgres comparison
uses (`--shadow-db`, or one created on the server) is not the migrated database and is not
checked; when the owner may not create databases, give `--shadow-db`.

#### Renames and populated tables

A replay against a fresh database proves a migration applies to **no rows**. Four kinds
of change behave differently once the table has data, and `meta migrate` handles each
one explicitly.

**Record a rename in the model with `@renamedFrom`.** A renamed field, object, column, table or
schema looks to a diff like one thing gone and a new empty one. `@renamedFrom` says what the item
was called before, and `meta migrate` writes a rename that keeps the rows
([ADR-0076](../../spec/decisions/ADR-0076-renamed-from.md)). It is a map from a kind of name to its
old value:

```yaml
- field.string:
    name: workEmail
    "@renamedFrom": { name: "acme::crm::Customer.email" }
```

```sql
ALTER TABLE "customers" RENAME COLUMN "email" TO "work_email";
```

| Key | Goes on | The old value |
|---|---|---|
| `name` | any object or member | `pkg::Object`, or `pkg::Object.member` |
| `column` | a field whose `@column` changed | `schema.table.column` |
| `table`, `view` | a source whose `@table`, `@view` or `@schema` changed | `schema.table`, `schema.view` |
| `collectionName` | an object whose `@collectionName` changed | the old collection name. No migration renames it: `verify` reports `WARN_RENAMED_FROM_NOT_APPLIED` |
| an attribute your own provider marks as a name | the item that has it | the form the provider declares ([extending with providers](extending-with-providers.md#mark-an-attribute-that-holds-a-name)) |

- **Write old names in full.** The schema is always part of a database name: `public` when the
  model names none, on SQLite and D1 too. The loader refuses a short form and prints the full one.
- **Several old names go in one string**, separated by commas:
  `{ name: "acme::crm::Customer.email, acme::crm::Customer.mail" }`. Their order means nothing. An
  old name that holds a dot or a comma goes in double quotes.
- **`name` is enough when the table or column name comes from the item's name.** Use `column` or
  `table` when the model declares the name itself and that is what changed.
- **One line serves every database.** It is used only where the new name is missing and the old one
  is present. Leave it in place: it costs nothing. Delete it when the old name is in use again; the
  loader then refuses it (`ERR_RENAMED_FROM_IN_USE`). `meta verify --db <url>` says for each line
  whether that database still needs it.
- **Change a column's shape in a later migration.** Its type, nullability, default and identity must
  not change in the same run as its name.

**A forgotten rename stops the run.** When a column or table would be dropped while another is
added, `meta migrate` writes nothing, exits 1 and prints the line to add:

```text
public.customers.email would be dropped and public.customers.work_email added.
Nothing was written.

If the field acme::crm::Customer.email was renamed to workEmail, add this
to that field in metaobjects/meta.crm.yaml and run the same command again:

    "@renamedFrom": { "name": "acme::crm::Customer.email" }

If the column and its data should be deleted:

    --allow drop-column:public.customers.email
```

`--allow drop-column:<schema.table.column>` and `--allow drop-table:<schema.table>` permit that one
drop and no other. The message can name the field because the committed schema file records which
model item each table and column came from
([the schema snapshot format](schema-snapshot-format.md)). A file written before format 5 does not:
the message then prints the `column` or `table` key instead, and it works the same way. The next
migration, or `meta migrate baseline --from-db`, adds the model items.

A renamed column carries the constraints named after it. CHECK and FK names derive from
the physical column (`reviews_rating_numeric_chk`, `reviews_book_id_fk`), so the new
name is a new constraint name, but it is the same rule over the same data and needs no
`--allow drop-check` or `--allow drop-fk`. On Postgres the migration is `RENAME COLUMN`
followed by `RENAME CONSTRAINT` (Postgres rewrites the constraint body itself); on
SQLite and D1 the table is rebuilt with the constraint under its new name while the
column's values are copied across. A constraint whose rule changed beyond the rename (a
`validator.numeric` whose `max` moved in the same run) is not carried: its drop stays
gated, so migrate the rename first, then the rule.

**Some old names no tool here changes.** `meta migrate` and every port's `verify` list them. These
advisories never fail a build:

| Code | What is left to do |
|---|---|
| `WARN_RENAMED_FROM_NOT_APPLIED` | A renamed topic, collection or other name outside the database. Nothing was changed there: rename it with that system's own tool. |
| `WARN_RENAMED_FROM_STORED_JSON` | A renamed field of an object stored as JSON or as a document. Rows already written keep the old key. The message lists each column; rewrite the keys yourself. |
| `WARN_RENAMED_FROM_PERMISSION` | A permission name derived from a renamed item is a new name. Grant it to everybody who holds the old one, or keep the old one with `@permission`. |

An old name used elsewhere in the model, such as in `@objectRef`, `extends` or `@implementedBy`, is
still an error, and the message gives the new name.

**The rename flags are deprecated.** `--rename-column`, `--rename-table` and `--on-ambiguous` still
work and print a notice. A flag is typed once for one database, and nothing in the repository tells
the next one. They take **database** names, not metadata names, with an optional schema prefix:
`--rename-column [schema.]table.old=new`, `--rename-table [schema.]old=new`. When a table and one of
its columns change in the same run, pass `--rename-table` first and write `--rename-column` with the
new table name. A flag that does not apply is refused (exit 1) and says which flag to use, or lists
the dropped and added names to choose from.

**Three changes apply to an empty table and fail on a populated one.** The diff cannot
see rows, so it warns instead of refusing. On Postgres the migration file also carries
the preparation step as a comment above the statement:

| Change | Fails when | Preparation the comment names |
|---|---|---|
| New required field with no `@default` (`ADD COLUMN … NOT NULL`) | the table has any row | give the field a `@default`, or add it optional, backfill, then make it required |
| Optional field made required (`SET NOT NULL`, needs `--allow nullable-to-not-null`) | any row holds NULL | `UPDATE … SET <col> = <value> WHERE <col> IS NULL` |
| New CHECK on an existing table, e.g. an enum narrowed to fewer `@values` | any row violates it | `SELECT * FROM … WHERE NOT (<check>)`, then fix those rows |

Postgres runs each migration in a transaction, so a failure rolls the migration back and
loses nothing. The warning moves the discovery from deploy time to authoring time.

### `meta verify --replay` — the chain applies from empty

The committed chain applies to an empty database, and `--replay-snapshot` also reproduces
the committed schema snapshot:

```bash
meta verify --replay
meta verify --replay-snapshot
```

A committed chain can be broken without anything saying so. `meta migrate` writes a
`DROP TABLE "x"` whenever `x` is in the live database and absent from the metadata —
including when **no migration in the chain ever created `x`**, which is what happens
when another tool owns that table. Every incremental migrate keeps succeeding against
the database that already has `x`; the chain only fails the day somebody provisions a
fresh one ([#313](https://github.com/metaobjectsdev/metaobjects/issues/313)).

**`--replay`** replays the whole committed chain into an empty throwaway database and
asserts it applies. Nothing is compared. This is the gate for the promise
`apply-pending` makes.

**`--replay-snapshot`** additionally asserts the replayed schema equals the committed
snapshot. That catches a different thing: **hand-edited structural DDL** — a committed
`up.sql` someone changed so the chain still applies but no longer produces the schema
the snapshot records.

Neither needs a database. The engine is local and disposable — real Postgres in-process
via [PGlite](https://pglite.dev), a throwaway temp file for sqlite — so there is nothing
to provision, no credentials, and no scratch database to collide with or accidentally
drop. PGlite is an **optional peer dependency** of `@metaobjectsdev/migrate-ts`: install
it (`npm i -D @electric-sql/pglite`) to replay a postgres chain. Without it the gate
exits 2 and says so.

With no `--db` there is no URL to infer a dialect from, so: `--dialect` wins, else
`migrate.dialect` from `.metaobjects/config.json`, else the run refuses naming
`--dialect`. `--migration-format flyway` and `--dialect d1` are refused — replay those
with `flyway migrate` and `wrangler d1 migrations apply` against a scratch database.

Exit codes follow `verify`'s convention: a chain that fails to apply, or a snapshot
mismatch, is drift → **1**; an engine that cannot start is operational → **2**. An
empty chain, or a missing snapshot, passes → **0**, and says which, because a gate that
is silent when it checked nothing cannot be told apart from one that passed.

**`--replay-snapshot` does not apply to a project adopted with
`migrate baseline --from-db`.** Such a project's snapshot is the whole introspected
database while its chain is empty, so the comparison cannot pass by construction. Use
`--replay` there. This is documented rather than auto-detected: the only signal that
could distinguish the two lives in the target database's ledger, and this gate runs
against a fresh engine that has no ledger at all.

**If the gate goes red**, applied migrations are checksum-immutable — hand-editing a
committed `up.sql` is rejected on any database that already applied it. The supported
fix is a **compensating migration**: author a new one that creates the missing object,
or that supersedes the bad drop.

#### `--allow drop-unmanaged` — the same problem, caught earlier

`meta migrate --from-db` **refuses** to author a drop for a table or view the committed
snapshot never contained, because that is precisely the statement that cannot replay:

```
migrate: refusing to drop public.other_owned_table — absent from the committed schema
snapshot, so this toolchain never managed it and the migration could not replay against
a database where it never existed. Re-run with '--allow drop-unmanaged' if the drop is
intended.
```

Pass `--allow drop-unmanaged` when the drop is genuinely what you want. The refusal does
not fire for brownfield projects: `baseline --from-db` puts the foreign table *in* the
snapshot, and a project declaring `migrate.scope` carries its out-of-scope entries
forward, so both read as managed. It fires precisely when nothing ever claimed the
object. A project with no snapshot yet — every greenfield first run — is unaffected.

#### Emitted forward drops carry `IF EXISTS`

Every forward `DROP TABLE` / `DROP VIEW` / `DROP INDEX` / `DROP CONSTRAINT` a migration
emits is now `IF EXISTS`, in both dialects, so an already-absent object cannot break a
replay. **Down statements stay bare** deliberately: `rollbackTo` runs `down.sql` and the
ledger delete in one transaction, so a silently-no-op down would still record the
rollback as done — rollback is the one place a loud failure is load-bearing.

A chain that creates a table or view in a non-default schema now also emits
`CREATE SCHEMA IF NOT EXISTS "<schema>";` ahead of it. Without that, an `@schema`
project's chain could never apply to a virgin database, because nothing ever created
the schema. The down does **not** drop the schema: it may hold objects this tool does
not own and cannot restore.

#### D1: rebuilding a foreign-key-referenced table

Cloudflare D1 applies each migration inside its own implicit transaction, and SQLite
ignores `PRAGMA foreign_keys` while a transaction is open. The SQLite table-rebuild
recipe (used for a `CHECK`, column type/nullability/default, foreign-key, or
`field.enum` values change) relies on `PRAGMA foreign_keys = OFF` taking effect before
it drops and recreates the table — which does not happen on remote D1.

`meta migrate --dialect d1` handles this by **auto-generating a cascade**
([#241](https://github.com/metaobjectsdev/metaobjects/issues/241), closing
[#226](https://github.com/metaobjectsdev/metaobjects/issues/226)'s residual
under-refuse gap below) instead of refusing outright. When a change would rebuild a
table that another table's foreign key references, the emitter rebuilds that table
together with every table that transitively references it, in one pass: any new parent
table, column, or unique index on a non-affected table that the cascade's foreign keys
need runs first, then the affected tables are copied (creating a temporary unique index on
any affected parent whose non-primary-key unique key is referenced by another affected
table, dropped once its real index is recreated), dropped referrers-first and recreated
parents-first, under `PRAGMA defer_foreign_keys = ON` so every foreign-key check defers
to the end of D1's implicit transaction instead of firing mid-rebuild. When a leaf table
rebuilds without a cascade, its rebuild runs after `add-index` so a parent's new unique
index is already in place before rows are copied. The result applies cleanly against a
populated production database and re-converges — a follow-up `meta verify`/`meta
migrate` sees no drift. The cascade is built over the **union of the actual (live) and
expected (target) schemas' foreign-key graphs**, so it also covers the case a
target-schema-only check would miss: a single migration that both rebuilds a
referenced table *and* drops the referencing foreign key in the same run. A
projection/view that reads a rebuilt table is dropped before the rebuild and recreated
after — for the CHECK/FK/enum-values rebuild class as well as column changes — so a
dependent view is never stranded mid-migration.

The one case still hand-written: a **multi-table foreign-key cycle** (table A
references B references … references A, two or more tables). A cycle has no
parents-first rebuild order, so `meta migrate --dialect d1` still **refuses at
generation time** — hand-write the migration (drop the foreign key on one side of the
cycle, rebuild the tables, then restore it) or break the cycle in your metadata. A
self-referencing table (a table whose own foreign key targets itself) is not a cycle
in this sense and is handled by the cascade like any other rebuild.

#### A moved primary key (adoption-time refusal)

The diff/emit has no `add-primary-key` / `drop-primary-key` change kind, so an **existing**
table whose live `PRIMARY KEY` differs from the metadata identity cannot be expressed as a
migration. When adopting such a database (`--from-db`), `meta migrate` now **refuses at
generation time** instead of emitting un-appliable SQL — detect-and-refuse, the same arc as
[#226](https://github.com/metaobjectsdev/metaobjects/issues/226)→[#241](https://github.com/metaobjectsdev/metaobjects/issues/241)
for the D1 foreign-key rebuilds above. It throws a `PrimaryKeyChangeError` (naming the table
and both PKs), the CLI catches it and exits 1
([#258](https://github.com/metaobjectsdev/metaobjects/issues/258)).

Previously the move degraded **silently** into an add-column + drop-column: the old PK
column and its constraint were dropped while the new column was never made primary key,
leaving the table with no primary key, so every foreign key referencing it failed at apply
(`there is no unique constraint matching given keys`). This surfaces only when **adopting**
an existing database whose PK disagrees with the metadata — a greenfield `create-table`
carries its primary key inline.

The check is engine-wide (`postgres` / `sqlite` / `d1` — the diff is shared) and runs
**after** rename detection, mapping live PK column names through any detected
`rename-column` change, so a primary-key column that was merely **renamed** (the engine
preserves the PK through `RENAME COLUMN`) is not mistaken for a move. The read-only
`meta verify` / drift path does not set the refusal flag, so `verify` keeps **reporting**
primary-key drift rather than throwing. Auto-migrating the move (adding the
`add-primary-key` / `drop-primary-key` change kinds) is a documented future follow-up.

#### A legacy `serial` primary key (adoption-time refusal)

When migrating against a live Postgres database whose primary key is a legacy
`serial` / `bigserial` column — one carrying a live `nextval(...)` default — and the
metadata declares that `identity.primary` **without** `@generation`, the diff would
otherwise emit `ALTER COLUMN … DROP DEFAULT`. That is destructive: every insert that
omits the id starts failing. The missing `@generation` is genuinely ambiguous — it reads
identically whether the author simply never declared it (and wants to keep
auto-increment) or deliberately dropped it (to move the column onto app-assigned ids) —
so `meta migrate` **refuses rather than guessing**, the same detect-and-refuse arc as the
primary-key move above. Declare `@generation: increment` on the identity to keep the
sequence, or pass `--allow drop-identity-default` if removing auto-increment is
intentional. An identity that *does* declare `@generation: increment` never reaches this
gate (its default diff is skipped), so only the undeclared case fires.

#### An increment key's sequence: `@sequenceStart` and `@sequenceName`

An `@generation: increment` key draws from a sequence. Two attributes on the
`identity.primary` declare the sequence's first value and its physical name, so the model can
state both instead of taking the database's defaults:

```json
{ "identity.primary": { "@fields": "id", "@generation": "increment",
    "@sequenceStart": 1000000000, "@sequenceName": "Ticket_Id_seq" } }
```

- `@sequenceStart` is the first value handed out. Absent: 1. For example, a table that keeps a
  low id range for rows it seeds itself.
- `@sequenceName` is the sequence's physical name. Absent: the database's own default
  (`<table>_<column>_seq` on Postgres). For example, a sequence that kept its name when its
  table was renamed.

On Postgres `meta migrate` creates the column as
`GENERATED BY DEFAULT AS IDENTITY (SEQUENCE NAME "…" START WITH n)` (and adds an identity to an
existing column with the same options), and `meta verify --db` reads the live sequence back
from the catalog. A live sequence whose start or name differs from the declaration is altered
in place, never dropped:

- a different start records it (`ALTER SEQUENCE … START WITH n`) and moves the counter forward
  only: when the next value would be below `GREATEST(n, max(id) + 1)`, a `setval` moves it there.
  It never restarts the sequence and never moves a counter back, because live rows already hold
  the ids it handed out. The down migration restores the old start value and leaves the counter
  where it is. Every port that writes DDL holds the same rule (C# through its generated design-time
  services, Kotlin's Exposed table on a fresh database).
- a different name renames it (`ALTER SEQUENCE … RENAME TO …`); the down renames it back.

Only what the model declares is compared, on every path (a live database, a shadow database,
a committed snapshot): a database whose sequence kept an old name or a non-default start sees
no change until the model names it, and a model that declares neither writes the same SQL and
snapshots it always did. SQLite and D1 have no sequences, so both attributes change nothing
there; `meta migrate` and `meta verify --db` print an advisory when they create such a column
there. At load, either attribute without `@generation: increment` is refused
(`ERR_SEQUENCE_WITHOUT_INCREMENT`), and so is a `@sequenceStart` below 1 or past what the key
can hold, 2147483647 for a `field.int` (`ERR_SEQUENCE_START_OUT_OF_RANGE`). A declared name
shares the namespace of tables, views and indexes, so two tables declaring one (an abstract
base's identity extended twice, say) is refused when the schema is built
(`ERR_DUPLICATE_SQL_NAME`).

### Java

A Java project migrates with its own tool (Flyway, Liquibase), handed the expected schema
`meta schema` prints, or with the reference migration helper, `meta migrate` (one option;
`--migration-format flyway` writes Flyway-named files). The Java Maven plugin's `meta:migrate`
goal was removed, and per ADR-0015 the OMDB runtime auto-create path was removed too —
OMDB is pure data-access (CRUD/query/codec/transactions).

The reference helper runs against the same database the Java service connects to. Emit the
migration SQL:

```bash
meta migrate --db postgresql://... --slug initial
```

Apply pending migrations:

```bash
meta migrate --db postgresql://... --apply
```

### Kotlin

Kotlin follows the same story as Java: its own tool (Exposed's migration support, Flyway)
handed the schema `meta schema` prints, or the reference migration helper. The Java Maven
plugin's `meta:migrate` mojo was removed and there is no Kotlin-specific migrate command. The
reference helper:

```bash
meta migrate --db postgresql://... --slug initial
meta migrate --db postgresql://... --apply
```

### C#

A C# project's native path is EF Core Migrations, `dotnet ef migrations add` over the generated
`AppDbContext` (ADR-0015 Amendment 1, [C# port](../ports/csharp.md)); the reference migration
helper, `meta migrate`, is the other option. Per ADR-0015 the C# migrate engine and the
`--from-db` introspection surface were removed — the C# CLI (`dotnet meta`) is
`gen` / `verify` only. The reference helper runs against the same database the C# service
connects to. Emit the migration SQL:

```bash
meta migrate --db postgresql://... --slug initial
```

Apply pending migrations:

```bash
meta migrate --db postgresql://... --apply
```

### Python

A Python project migrates with its own tool (Alembic, say), handed the expected schema
`meta schema` prints, or with the reference migration helper, `meta migrate`. Per ADR-0015 the
Python `migrate` module was removed — the `metaobjects` console script is `gen` / `verify` only
(the runtime is pure data-access via ObjectManager). The reference helper runs against the
same database the Python service connects to. Emit the migration SQL:

```bash
meta migrate --db postgresql://... --slug initial
```

Apply pending migrations:

```bash
meta migrate --db postgresql://... --apply
```

## SQLite version floor

SQLite parses every `CREATE TABLE` / `CREATE VIEW` in `sqlite_master` when a database is
OPENED, so one statement an engine cannot parse makes the whole file unopenable there
(`malformed database schema (<name>) - near "…"`) — not just that table. What `meta migrate`
emits for `sqlite` / `d1` is therefore held to a floor:

| Construct | Needs | Emitted when |
|---|---|---|
| `ALTER TABLE … DROP COLUMN` | 3.35 | a column is dropped (`--allow drop-column`) |
| `ALTER TABLE … RENAME COLUMN` | 3.25 | a declared column rename |
| aggregate `FILTER (WHERE …)`, `NULLS LAST` | 3.30 | a projection view with `origin.*` scoping / ordering |
| `json_each`, `json_group_array` (JSON1) | 3.35 in practice (JSON1 built in since 3.38; earlier builds usually enable it) | a projection view using `origin.collect` |

**The floor is SQLite 3.35, for tables and views alike** (Ubuntu 22.04 ships 3.37.2; D1's
baseline is 3.44). Up to 1.0.9 a view using `origin.collect` ordered its elements with an
in-aggregate `ORDER BY` (`json_group_array(x ORDER BY …)`), which needs SQLite 3.44. A
collect column is now built in two steps: the grouped query gathers each element together
with its sort keys, and an outer query sorts them, which every SQLite from 3.35 runs. The
next `meta migrate` against a database made before that change replaces such views once;
the re-diff is empty afterwards.

A `field.timestamp` whose default is "now" (`@autoSet`, or `@dbDefault: now()`) defaults to
`strftime('%Y-%m-%dT%H:%M:%fZ','now')`, the same ISO UTC form generated code writes, rather
than `CURRENT_TIMESTAMP`'s `YYYY-MM-DD HH:MM:SS`. A column that already defaults to
`CURRENT_TIMESTAMP` is not rebuilt for the spelling: the two are treated as the same default,
and the ISO one arrives the next time something else rebuilds that table.

Null-safe (in)equality in a derived CHECK (`validator.requiredWhen`, `validator.presentIff`)
is spelled with SQLite's own `IS NOT` / `IS`, which every version parses. Up to 1.0.8 it was
the standard `IS [NOT] DISTINCT FROM`, which needs SQLite 3.39: such a database cannot be
opened by an older SQLite (Python 3.10's stdlib, Ubuntu 22.04's `sqlite3`). The next
`meta migrate` against it re-spells those CHECKs ONCE — a table rebuild that is not gated
behind `--allow drop-check` and raises no data hazard, because the rule is the same — and
the re-diff is empty afterwards. Postgres keeps `IS [NOT] DISTINCT FROM`.

### CHECKs from validators: names, conditions, how many

A `validator.*` node and a `field.enum`'s member list each become a CHECK constraint. A validator
on a derived field — one carrying an `origin.*`, or a cross-field validator naming one — makes
none: the field is no column of the table, so a CHECK on it would fail `CREATE TABLE`; the C#
context skips the same validators. Four
attributes shape it, all database-only (no generated code reads them):

- **`@constraintName`** names the CHECK, for a database whose CHECKs were named by hand. On the
  validators that generate a CHECK (`numeric`, `length`, `regex`, `comparison`, `requiredWhen`,
  `presentIff`, `atLeastOne`, `exactlyOne`; `required` is a NOT NULL, not a CHECK), and on a
  `field.enum` for its
  membership CHECK. Absent, the name is derived (`<table>_<column>_<kind>_chk`,
  `<table>_<column>_chk` for an enum), as before. A declared name is refused (`ERR_CHECK_NAME`) when
  another constraint on the table already has it, or, on Postgres, when it is over 63 bytes
  (Postgres would truncate it, and the CHECK would never match its declaration). A CHECK with a
  declared name is always emitted, even where `migrate.checks.skipRedundant` (below) would leave
  it out.
- **`@dbCheck: false`** leaves the CHECK out: `meta migrate`, `meta verify --db` and a generated
  EF model declare none for that validator or enum (absent, `true`). It is per node, on a
  `numeric`, `length` or `regex` validator and on `field.enum`. Use it for a column whose legacy
  rows break the rule: a CHECK added `NOT VALID` still refuses an `UPDATE` of such a row, whatever
  the update changes. The generated app-level validation is unchanged, so the validator still holds
  every write and an enum's members still bound the property. A cross-field validator
  (`comparison`, `requiredWhen`, `presentIff`, `atLeastOne`, `exactlyOne`) is enforced only by its CHECK, so
  `false` on one is refused (`ERR_CROSS_FIELD_WITHOUT_CHECK`): remove the validator instead.
  A live CHECK the model no longer declares is proposed for dropping (under `--allow drop-check`
  on Postgres). Declaring `@constraintName` too is refused (`ERR_CONSTRAINT_NAME_WITHOUT_CHECK`):
  there is no CHECK for the name to name. `migrate.checks.skipRedundant` (below) is independent:
  it only ever leaves more out.
- **`@condition`** on a cross-field validator (`comparison`, `requiredWhen`, `presentIff`,
  `atLeastOne`, `exactlyOne`) is an expression, in the grammar `origin.computed` uses, over the entity's fields.
  It refuses `case` and `now` (`ERR_BAD_ATTR_VALUE`): a database CHECK can hold neither.
  The rule holds only where the condition does: the CHECK is `(NOT condition) OR (rule)`, with
  the negation folded in (`kind = 'Owned'` becomes `kind <> 'Owned'`). It is checked at load
  (`ERR_BAD_ATTR_VALUE`): every field it names is a field of the entity, it is a boolean
  expression, a literal compared with a field is of that field's kind (and, for an enum, one of
  its `@values`), and no comparison has a `null` literal (`x = NULL` is never true: use `isNull`
  or `isNotNull`). An int-backed enum's member is compared as its stored integer.
- **`validator.exactlyOne`** says exactly one of its `@fields` is present:
  `num_nonnulls(a, b) = 1` on Postgres, a sum of `IS NOT NULL` tests on SQLite and D1. Its CHECK
  is `<table>_<column>_exactlyone_chk` after the first field. It must name two or more fields
  (`ERR_BAD_ATTR_VALUE`): exactly one of one field is a required field.

```json
{ "object.entity": { "name": "Note", "children": [
  { "source.rdb": { "@table": "Notes" } },
  { "field.long": { "name": "id" } },
  { "field.enum": { "name": "kind", "@values": ["Owned", "Shared"], "@constraintName": "CK_Notes_Kind" } },
  { "field.long": { "name": "customerId" } },
  { "field.long": { "name": "accountId" } },
  { "identity.primary": { "name": "pk", "@fields": "id", "@generation": "increment" } },
  { "validator.exactlyOne": { "name": "oneOwner", "@fields": ["customerId", "accountId"],
    "@constraintName": "CK_Notes_Owner",
    "@condition": { "op": "eq", "left": { "field": "kind" }, "right": { "value": "Owned" } } } }
] } }
```

On Postgres the last one is `CK_Notes_Owner CHECK (("kind" <> 'Owned') OR (num_nonnulls("customer_id", "account_id") = 1))`.

Renaming a CHECK this way is a drop and an add of the same rule on Postgres, under
`--allow drop-check`. On SQLite and D1 a CHECK is matched by its expression when the name does not
match, so a rename alone proposes nothing and the database keeps the old name.

**Leaving out the CHECKs a column type already enforces.** By default every validator that has
a SQL form becomes a CHECK, including one the column already guarantees. For a database whose
CHECKs were written by hand only where the column type does not already enforce the rule, set:

```json
{ "schema_version": 1, "migrate": { "checks": { "skipRedundant": true } } }
```

`meta migrate` and `meta verify --db` then leave out a `validator.length` maximum the column's
`VARCHAR(n)` enforces (n at most the maximum; not on SQLite or D1, which store a longer value in a
`VARCHAR(n)` column anyway) and a length minimum of 0 or less; the rest of the validator's CHECK
stands. A validator with a declared `@constraintName` keeps its CHECK whole: an explicit
declaration beats a project default, as a declared name beats a convention. Default `false`. A
`checks` that is not an object, a key other than `skipRedundant`, or a non-boolean value is
refused when the config loads. Turning it on for a database migrate already built proposes a
`drop-check` for each CHECK it now leaves out, which is gated behind `--allow drop-check`.

## Schema conventions: names for objects no code addresses

Some database objects have names that no program ever reads: a primary-key constraint, most
foreign-key constraints, the index on a foreign key. Their names, and a few physical choices,
come from the project's **schema conventions**, selected in `.metaobjects/config.json`:

```json
{ "schema_version": 1, "migrate": { "conventions": "efcore" } }
```

| Decides | `default` (absent) | `efcore` |
|---|---|---|
| Primary-key constraint name (Postgres; SQLite and D1 emit an unnamed primary key) | `<table>_pkey` | `PK_<table>` |
| Foreign-key constraint name | `<table>_<first column>_fk` | `FK_<table>_<principal>_<columns>` |
| Index on a foreign key | none (unless [`migrate.foreignKeyIndexes`](#foreign-key-indexes-migrateforeignkeyindexes) is on, which gives each uncovered one `<table>_<columns>_idx`) | `IX_<table>_<columns>`, unless the primary key or another index (a partial one included) already starts with the FK's columns; an FK index another FK index covers is dropped, so FK order does not matter |
| Unique key (`identity.secondary`, a `@unique` field) | a unique index; a live UNIQUE constraint is also accepted | a UNIQUE constraint when a foreign key references it, else a unique index |

`efcore` is a reference preset. It reproduces one ORM's documented naming to show what the
mechanism does; the mechanism is general, and a project whose database was built by another tool
supplies its own conventions (below). `efcore` follows EF Core's own conventions, including, on
PostgreSQL (Npgsql), its truncation of a
name longer than 63 characters to 62 characters and `~`. EF Core's SQLite provider truncates
nothing, so on SQLite and D1 neither does `efcore`. A database first built by EF Core
migrations and one built by `meta migrate` then agree on these objects. Where the EF Core model
carried something its conventions do not (a hand-named key, an index dropped by raw SQL), declare
it in metadata. A unique key keeps the name its metadata node declares (EF Core would call an
alternate key `AK_…`; name the node that if you want EF's). A key with a `DESC` column or a
non-btree `@using` stays an index, since a UNIQUE constraint carries neither. `default` is what
migrate has always emitted, and it has no preference between the two kinds of unique key: a
database whose keys are UNIQUE constraints (Drizzle's `unique()` makes them) is left as it is.
A conventions object says which kind it wants with `uniqueKeyKind`: `index`, `constraint`, or
`either`, which is `default`'s answer.

Names code does address are not conventions. Tables, views and columns resolve in core
naming (`naming`, and `@table` / `@column`), the same in every port. A constraint or index a
program compares against (a unique-violation handler checking the constraint name) is
declared in metadata: `@constraintName` on an `identity.reference`, or the index node's own
name. A declared name always wins over a convention.

On Postgres an index name over the 63-byte identifier limit is created cut to its first 63
bytes — the name Postgres stores — whether the name is declared (`index.lookup`,
`identity.secondary`) or derived (a `@unique` field's `<table>_<column>_unique`, and the
[foreign-key indexes](#foreign-key-indexes-migrateforeignkeyindexes)); two names that cut to the
same 63 bytes are refused with `ERR_DUPLICATE_SQL_NAME`. Two distinct foreign keys on one table
whose constraint names collide — for example two references sharing their first column under the
`default` convention's `<table>_<first column>_fk`, or two names that cut to the same 63 bytes on
Postgres — are also refused with `ERR_DUPLICATE_SQL_NAME`, naming both references and
`@constraintName`, rather than silently dropping the second constraint. A declared CHECK name is
the exception, refused rather than cut, so the CHECK always matches its declaration. The generated Drizzle
tables, EF Core context and Exposed tables declare the cut name on Postgres as well, so the
mapping names the index the database holds; the generated names artifacts (`Names`,
`IDENTITY_<NAME>_INDEX`) keep the declared name, which is dialect-neutral. MySQL refuses an
over-long name rather than cutting it, and `meta migrate` writes no MySQL DDL, so nothing is cut
there.

A project can supply its own conventions from `metaobjects.config.ts`, which wins over the
preset name. Start from a preset so every member is present; an object missing one is refused
by name:

```ts
import { defineConfig } from "@metaobjectsdev/cli";
import { efcoreConventions } from "@metaobjectsdev/migrate-ts";

export default defineConfig({
  generators: [/* … */],
  schemaConventions: { ...efcoreConventions, id: "acme", primaryKeyName: ({ table }) => `pk_${table}` },
});
```

Such an object reaches only the TypeScript toolchain: `meta migrate`, `meta verify --db`, and
the TypeScript generators resolve it. The C# and Kotlin generators read only the
`migrate.conventions` preset name from `.metaobjects/config.json` and apply the default rule for
every derived name, foreign-key indexes included.

**Changing the conventions of an existing database.** On Postgres, a primary key, FK, CHECK or
index whose definition is unchanged and whose name differs is renamed in place (`RENAME
CONSTRAINT` / `ALTER INDEX … RENAME`), never dropped and re-created; new FK indexes are created.
A unique key that is now wanted as a UNIQUE constraint instead of a plain index is promoted in
place (`ADD CONSTRAINT … UNIQUE USING INDEX`), so an FK that relies on it keeps working. A key the
conventions want as a plain index (`uniqueKeyKind` answers `index`, as `efcore` does for a key
no FK references) is converted the other way, which has no in-place form: the constraint is dropped and the index re-created, and each FK
onto that key is dropped first and added back after, so the plan is gated behind `--allow
drop-index` and `--allow drop-fk`. `meta verify --db` reports each of these as drift. SQLite
cannot rename a constraint and rebuilds the table instead.

## Foreign-key indexes: `migrate.foreignKeyIndexes`

Postgres and SQLite index the referenced side of a foreign key and not the referencing side, so
without an index every join from the parent, and every `ON DELETE` check it runs, scans the child
table. `migrate.foreignKeyIndexes` asks `meta migrate` to index each foreign key, with no other
change to the schema's names:

```json
{ "schema_version": 1, "migrate": { "foreignKeyIndexes": true } }
```

With it on, each enforced foreign key that nothing already leads with gets a plain index named
`<table>_<column>[_<column>…]_idx`. The primary key, a `@unique` field, an `identity.secondary`
and an `index.lookup` without `@expr` (a partial one included) cover a foreign key whose columns
they start with, in any order; a junction's first foreign key is usually covered by its composite
primary key. Two foreign keys over the same columns get one index, and a foreign key that leads a
longer one shares the longer one's index. A name that collides with another index is refused with
`ERR_DUPLICATE_SQL_NAME`.

On Postgres a name over 63 bytes is cut to its first 63 bytes (on a character boundary), which is
the name Postgres stores for it, so a converged schema compares equal and the next run proposes
nothing. SQLite and D1 have no limit and keep the whole name. Two foreign keys on one table whose
names cut to the same 63 bytes are refused with `ERR_DUPLICATE_SQL_NAME`; cover one of them with
an `index.lookup` of your own naming. The diff also matches a foreign-key constraint by the name
Postgres stores, so a derived `<table>_<column>_fk` over the limit is not proposed as a rename on
every run. The shared corpus
[`fixtures/foreign-key-index-conformance/`](../../fixtures/foreign-key-index-conformance/README.md)
pins which foreign keys get an index and under what name, and the TypeScript, C# and Kotlin rules
all pass it.

It is separate from the `efcore` conventions, which index every foreign key too but also rename
the primary-key and foreign-key constraints: a team can have the indexes without the renames.
Under `efcore` the option adds nothing, since the preset's `IX_` indexes already cover every
foreign key. On MySQL it adds nothing either: MetaObjects emits no DDL there, and InnoDB indexes
each foreign key itself.

`meta init` writes it on for a new project. A project without the key is unchanged: migrate adds
no foreign-key index, and `meta verify` keeps its advisory naming each unindexed foreign key
(which now also names the option). Turning it on for an existing database is an additive
migration (`CREATE INDEX` per key), with nothing blocked.

The generators that map indexes declare the same indexes under the same names, from the same
setting, so the mapping and the database agree:

| Generator | With the option on |
|---|---|
| Drizzle (`entityFile()`, TypeScript) | `index("<name>").on(table.<column>)` in the table's index callback |
| Prisma (`prismaSchemaFile()`, TypeScript) | `@@index([...], map: "<name>")`, read from the same expected schema |
| EF Core `AppDbContext` (C#) | `HasIndex(x => x.<Property>, "<name>").HasDatabaseName("<name>")` |
| Exposed table (Kotlin) | `index("<name>", false, <column>)` in the table's `init {}` |

Java (OMDB is data access only and maps no indexes) and Python (Pydantic models and routes, no
ORM mapping) generate nothing that declares an index, so the option changes no output there.

A project that pairs its own conventions object with `migrate.foreignKeyIndexes` and a C# or
Kotlin mapping should make the object's `foreignKeyIndexes` match the default rule (index each
foreign key nothing leads with, named `<table>_<columns>_idx`) or leave the option off;
otherwise the C# DbContext or Kotlin Exposed tables may declare an index `meta migrate` did not
create.

## Unique keys on TPH subtypes

When subtypes share one table under a `@discriminator` base, an `identity.secondary` or a
`@unique` field declared on a subtype (or on an abstract level between the base and a subtype)
is created as a partial unique index. Its `WHERE` filters on the discriminator values of the
declaring subtype and its concrete descendants, so rows of other subtypes never collide with it.
A key declared on the base stays unfiltered. Postgres and SQLite create these indexes, and the
generated TypeScript Drizzle table declares the same filtered unique indexes (refusing them on
MySQL with `ERR_DRIZZLE_UNSUPPORTED_INDEX`, because MySQL has no partial indexes); `meta
verify --db` reports one as missing until `meta migrate` creates it.

Adding a concrete descendant subtype changes that filter. `meta migrate` replaces the index in one
migration with no `--allow drop-index`, but only when the drop pairs with an add of the same name on
the same table and the only difference is the discriminator value list. Any other predicate edit,
including a hand-written `@where`, still requires `--allow drop-index`.

Before a unique index is created on an existing table, `meta migrate` checks the live database for
duplicate keys. The check is read-only, runs for every unique `add-index` (using the index's filter
when it has one), and runs before any migration is written or applied. On a duplicate it stops and
reports the index, the table, the filter, the number of duplicated keys, and the primary keys of up
to 5 offending rows, with a `SELECT` that lists them all. The duplicated values are never printed.
An offline plan (no live database) carries an `add-unique-index` data hazard instead, with a SQL
comment. `meta migrate apply-pending` does not run this pre-check.

## A foreign key onto a non-unique target: `migrate.foreignKeyTargets`

A foreign key must reference columns its target table holds unique: the primary key, a plain
`identity.secondary` (no `@where`, no `@expr`) or a single `@unique` field. Postgres refuses any other
foreign key when it is applied, after earlier statements have already run, so `meta migrate` and
`meta verify --db` stop first and list every offending reference at once.

Some databases hold the unique index by hand, in a form the metadata does not declare. For those,
`migrate.foreignKeyTargets` turns the refusal into a report:

```json
{ "schema_version": 1, "migrate": { "foreignKeyTargets": "warn" } }
```

`"refuse"` is the default. With `"warn"`, each such reference is printed as a warning, naming the
reference, its target and the fix, and the run goes on and still emits the foreign key. The database
then decides: Postgres refuses the foreign key at apply time unless a unique index it already holds
covers the target. Declaring the unique key on the target entity makes the warning go away and keeps
the model honest, so prefer it when the index is yours to declare. SQLite reports the same references
whatever this says, because it accepts the table and checks foreign keys only with `PRAGMA
foreign_keys` on.

## How CHECK constraints and expression indexes are compared

Postgres rewrites an expression before it stores it (`"k" IN ('x')` becomes `k = 'x'::text`,
`a IS NOT DISTINCT FROM b` becomes `NOT (a IS DISTINCT FROM b)`, an `IN` list becomes
`= ANY (ARRAY[…])`, and casts and brackets are added), so the text `meta migrate` generates never
comes back from the database as written. On Postgres, a plan against the database
(`meta verify --db`, `meta migrate --from-db` and `--apply`) therefore **asks Postgres** instead of
guessing. There are three ways it asks, tried in this order, and every Postgres run of
`meta verify --db`, `meta migrate` and `meta migrate baseline --from-db` says which one ran.

**1. A scratch (shadow) database, the primary path.** The practice Atlas, Prisma and migra share:
the model's full expected schema (the DDL `meta migrate` emits for an empty database) is applied to
a throwaway Postgres database, in one transaction that is always rolled back, and read with the same
introspector that reads your live database. Drift is then the **same diff run on two catalogs**,
`introspect(shadow)` as the expected side against `introspect(live)`, for every object in the run's
scope: tables, columns and types, nullability, defaults, identity, CHECKs, primary/foreign/unique
constraints and their actions, indexes, view bodies and comments. Both sides are Postgres's own
spelling, so a shape nobody wrote a rule for (`int4` against `integer`, `ON DELETE SET NULL`, a
view body written differently from Postgres's deparse) needs none. Model-only knowledge stays an
input to that diff, not a second comparison: renames, `@unmanaged` and scope are applied as always.
Identity is read from `pg_attribute.attidentity` on both sides (a legacy `serial` column also reads
as an `increment` key, so it is not drift against one); a GENERATED identity added or dropped is a
`change-column-identity`, and dropping one is gated behind `--allow drop-identity-default`. Table
and column comments are read from `pg_description` on both sides, and a changed one is a
`change-comment` (`COMMENT ON … IS …`). Clearing a live comment the metadata does not declare
(somebody else may have written it) needs `--allow drop-comment`: without it `meta migrate`
leaves the comment in place, plans the rest and says so in a note, and `meta verify --db` still
reports it as drift. A committed snapshot written before `formatVersion` 4 never recorded comments
or a GENERATED identity, so the committed-snapshot check treats both as unknown rather than absent
and does not compare them; re-run `meta migrate baseline --from-db` to record them. A view's body is compared as Postgres's deparse
(`pg_get_viewdef`) of the shadow's copy against the live one; each view is created under its own
savepoint, so a view whose body reads something only the live database has is left out of the
shadow and compared by its fingerprint instead, without costing the run its table comparison.
Off the shadow path identity and comments are not compared, and views are compared by fingerprint.
No per-shape rule is involved, so `NOW()`/`now()`, `current_date`, a date
literal on a `timestamptz` (read in the session `TimeZone`), `'1e3'` on a double, `'007'` on an
integer, `now() + interval '1 day'`, a regrouped `NOT` and a precedence change are all decided by
the database. A real change of any of them is still reported. The scratch database comes from:

| Source | How |
|---|---|
| An explicit URL | `--shadow-db <url>` on `verify` and on `migrate --from-db` / `--apply` (a plain `meta migrate` reads no database, says so, and refuses the flag), else `SHADOW_DATABASE_URL`, else `migrate.shadowDatabaseUrl` in `.metaobjects/config.json`. Used as given and never dropped; nothing is left in it because the schema is applied inside a rolled-back transaction. |
| `CREATE DATABASE` | With none of the above, a database named `mo_shadow_<random>` is created on the `--db` server when the role may, and **always dropped** afterwards, including on error. |

A run opens its scratch database once, and every comparison it makes uses it: `meta verify --db`
compares the committed snapshot with the database on the same scratch database as the drift check.

An explicitly configured scratch database that cannot be opened, or that the expected schema does
not apply to (an FK to a table outside the run's scope, a missing extension), is an **error** naming
the cause: you asked for a scratch database so the target would not be written to, so the run does
not fall back to the probe on the target. A `CREATE DATABASE` that the role may not run, or that the
schema does not apply to, falls back to the next path, and the output says why.

**2. The temp-object probe, the first fallback.** For each table it creates a **temporary table with
the live table's columns** on the target itself, inside a transaction it rolls back (a savepoint, when the connection is already in one), adds the expected
CHECK to it, creates each expected expression or partial-index predicate as a temporary index,
and reads back `pg_get_constraintdef` / `pg_get_indexdef` / `pg_get_expr`. Those are compared with
the live definitions as plain strings. Nothing persists, and nothing is written to your table, but
the probe **needs write privileges on the target** (it creates temporary objects) and **takes brief
locks** on it, which is why a scratch database is preferred.
Two expressions that mean different things never compare equal: a precedence change
(`(a OR b) AND c` against `a OR (b AND c)`), a regrouped `NOT`, and a changed enum-member or regex
literal are all drift.

**3. The string normaliser, the last fallback.** Where neither question can be asked, the comparison uses it
(`check-expr-compare.ts`), which rewrites both texts toward one shape. It always applies to:

- SQLite and D1, which store the text as written;
- the default **offline** `meta migrate`, which diffs the committed snapshot and has no database;
- a read-only connection or a hot standby, and a role without the `TEMP` privilege;
- a table the role cannot read (no `SELECT` on it, or no `USAGE` on its schema): that table only,
  the other tables are still asked;
- an expected expression that does not compile against the live columns (the column diff reports
  that case);
- an expression containing a `;` anywhere, quoted or not, or an index `@using` that is not a plain
  access-method name: neither is ever sent to the database.

The normaliser cannot tell a precedence change from a bracket-only change (it deletes every
bracket), so on the fallback path `(a OR b) AND c` and `a OR (b AND c)` compare as equal. A fallback
never reports drift of its own: a probe that fails changes nothing about the answer.

The probe answers column defaults the same way. Postgres re-spells a default (`NOW()` becomes
`now()`, `current_date` becomes `CURRENT_DATE`, a date literal on a `timestamptz` becomes a full
timestamp read in the session's `TimeZone`, `'1e3'` on a double becomes `'1000'`), so for a column
with a default on both sides the expected one is set on the scratch table and `pg_get_expr` is
read back. That covers any [`@dbDefault`](field-types.md#default-values--default-and-dbdefault)
expression. SQLite and MySQL have no such probe: there the two texts are compared after the known
re-spellings are folded, so write `@dbDefault` the way the database reports it. A column rename that carries a CHECK is answered on a scratch copy whose columns are
renamed first.

`meta migrate baseline --from-db` on Postgres closes the offline gap. Where the live database
proves a CHECK, or an expression index's key or predicate, is what the metadata would generate, the
snapshot records the **generated** text rather than Postgres's spelling, so the offline plan
compares like with like and a baselined project starts clean. Anything it cannot prove keeps
Postgres's text. If the metadata does not load, the baseline is written as before.

## Drift verify commands per port

A bare `verify` runs the same default gate set in every port (including Rust): **codegen drift**,
**prompt-template drift**, the **requirement ledger** and the **business-rules gate**. What a check does when the run has
no configuration for it differs by port. TypeScript, Java and Python skip it with a one-line
note and do not fail: TypeScript skips the codegen gate when there is no `metaobjects.config.ts`
(and its template gate passes with a note when the model has no `template.*` nodes), Java skips
the template gate when `templateRoot` is unset, and Python skips the template gate when there
is no `metaobjects.config.yaml` and no `--prompts`. C# does not skip: a bare `dotnet meta verify`
needs a `prompts/` (else `templates/`) directory, or `--templates <root>`, and exits 2 with
`templates directory not found` when neither exists (full contract:
[cli.md, "`verify` is one verb with explicit subverbs"](cli.md#verify-is-one-verb-with-explicit-subverbs-adr-0021-d2)).

| Port | Bare command | Config each check needs | One check alone |
|---|---|---|---|
| TypeScript | `meta verify` | Codegen: `metaobjects.config.ts`. Templates: the `template.*` nodes in the model, with bodies under `--prompts <dir>`, else `templates` in `metaobjects.config.ts`, else `prompts/`. | `meta verify --codegen`, `meta verify --templates` |
| Java | `mvn metaobjects:verify` | Codegen: the `<generators>` in the plugin configuration. Templates: `-Dmeta.verify.templateRoot`. | `-Dmeta.verify.mode=codegen`, `-Dmeta.verify.mode=templates` (`-Dmeta.verify.mode=deps` for dependency drift, opt-in) |
| Kotlin | `mvn metaobjects:verify` (the same goal as Java) | As Java. `MetadataStartupValidator` adds a startup check. | As Java |
| C# | `dotnet meta verify` | Codegen: an output directory (`csharp.outDir` in `.metaobjects/config.json`, or `--out <dir>`) and `codegen/Generators.cs`. Templates: `--templates <root>`, or a `prompts/` (else `templates/`) directory in the working directory; with neither, a bare run exits 2. | `dotnet meta verify --codegen`, `dotnet meta verify --templates <root>` |
| Python | `metaobjects verify` | Codegen: `metaobjects.config.yaml`. Templates: `metaobjects.config.yaml` or `--prompts <dir>`. | `metaobjects verify --codegen`, `metaobjects verify --templates` |
| Rust | `cargo meta verify` | Codegen: `.metaobjects/config.json` and the project's generator list (`metaobjects.config.json`; every generator runs when it is absent). Templates: a `prompts/` (else `--prompts <dir>`) directory under the project root. | `cargo meta verify --codegen`, `cargo meta verify --templates` |

Schema drift is a separate, opt-in check run by the Node CLI, whichever migration tool built the database (ADR-0015 Amendment 2): `meta verify --db <url>`
introspects the live database and reports database-versus-metadata drift. The other five
ports reject `--db` (C#, Python, Rust and the Maven goal exit 2 or fail with a pointer to the
TypeScript CLI); the live-DB-schema `metaobjects:verify` goal was removed along with the
runtime auto-create validator.

**The address from the environment.** `meta verify --db-from-env` runs the same check with the
address in `DATABASE_URL`, so the password stays out of the process list. `meta migrate` reads
`DATABASE_URL` by itself; `meta verify` reads it only with `--db-from-env`, so a verify that was
not asked for a database does not check one just because the variable is set.

### `meta verify --db` — roles, grants, schema owners and `MAINTAIN`

When the model describes its database (ADR-0070), `meta verify --db` on Postgres also compares the
database's roles and privileges with the model, beside the table check. It reads the catalogs and
changes nothing: a role or privilege the model does not name is reported, never dropped or revoked.
A role the model does not name is in scope when it holds a privilege on the model's database, its
schemas or their tables and sequences; a role with no privilege there cannot affect the store, and
is not listed.

**Which database.** The one the verified objects name through `source.rdb @resource`, found exactly
as [`meta migrate` finds the one it runs as owner of](#migrations-run-as-the-databases-owner), after
`migrate.scope` and the dependency exclusion. A `resource.rdb` that no `grant.rdb` names is not
judged, and neither is a model whose sources name none, nor SQLite or D1. Objects in two databases
that both declare roles are refused (`ERR_VERIFY_ROLES_RESOURCES_MIXED`): one run connects to one,
so give each its own `migrate.scope`.

**What the model grants**, read as the delivery pack's provisioning SQL writes it:

| The model | Compared with |
|---|---|
| Each role holding a `grant.rdb` on the database, and each role that is a member of one (`@memberOf`, at any depth), named `<system>_<role>` | The server's roles. A group cannot log in; a service, user or token role can. Each may connect to the database. |
| `@memberOf` between two of those roles | The role memberships |
| `@access: owner` with no `@schema` | The database's owner, and every schema's |
| `@access: owner` with a `@schema` | That schema's owner |
| The resource's `@schemas`, else the schemas its grants name, else `public` | The schemas present |
| `@access: readWrite` | `USAGE` on the schema; `SELECT`, `INSERT`, `UPDATE`, `DELETE` on every table and view in it; `USAGE`, `SELECT` on every sequence; and the same as the schema owner's default privileges, for the tables it creates later |
| `@access: read` | `USAGE`; `SELECT`, now and by default |
| `@maintain: true` | `MAINTAIN` as well (refresh a materialized view), now and by default. A server older than PostgreSQL 17 has no such privilege, and that is a finding. |

A member holds what its group is granted through the membership, so it needs no grant of its own.

**PUBLIC holds nothing on the schemas.** The delivery pack's provisioning SQL revokes `PUBLIC`'s
privileges on every schema of the database, `public` included (PostgreSQL gives `PUBLIC` `USAGE`
on it), so a database it provisioned passes. A database provisioned before that revoke fails this
check until `REVOKE ALL ON SCHEMA <schema> FROM PUBLIC` is run, or the provisioning step runs again.

**What the database grants beyond the model** is reported too: a privilege on the database, on one
of its schemas, or on a table or sequence in them, held by `PUBLIC`, by a role the model does not
name, or by a named role beyond its grants; and a default privilege the schema owner gives beyond
them. The owner of each object and superusers are not judged by the access lists, since
PostgreSQL gives them what they hold. A schema the model gives no owner belongs to the
administrator that ran the provisioning step, whom the model does not name, so that schema's
default privileges are not checked.

Each difference is one line starting `roles:`, in the text report and in `--format json`'s
`schemaDrift.findings`, and any of them fails the run:

```text
  roles: role parcels_api lacks INSERT on app.parcels (grant.rdb access readWrite).
  roles: role parcels_reports lacks MAINTAIN on app.parcels (grant.rdb access read, maintain).
  roles: role parcels_stranger, which the model does not name, holds SELECT on app.parcels, which the model does not grant.
  roles: schema app is owned by parcels_api; the model's owner is parcels_migrator.
```

Run it as a login that may read the catalogs (any role can); the administrator is the usual
choice. Extensions are not compared: nothing in the model or the settings declares them yet.

### `meta verify --uuid-values` — stored values the uuid write check refuses

It reads a `--db` url (SQLite, libSQL or Postgres), or a D1 project:

```bash
meta verify --uuid-values --db <url>
meta verify --uuid-values --dialect d1 [--d1 DB] [--remote]
```

Since 1.3.0 the generated create and update models refuse a `field.uuid` value that is not the
8-4-4-4-12 hex shape, on every dialect. SQLite and D1 store a uuid as text and accepted any
string, so a database may already hold ids such as `"mbr1"`: those rows still read, but no
client can write the value again. Run this check before upgrading. It never writes.

It reads every place the model types `field.uuid`, in every table the model stores rows in.
That includes `@unmanaged` tables, tables outside `migrate.scope` and tables from an imported
package, because the write check applies to them and reading changes nothing. Which column holds
which field comes from the same code `meta migrate` lays out its columns with. Inside a column the
check follows the nesting the write check validates:

- a `field.uuid` column (keys, foreign keys and every other uuid field);
- each element of an `isArray` list of uuids. A JSON `null` element counts as not canonical, and so
  does a stored value that is not a list, because the write check refuses both;
- each `field.uuid` member of a value object stored as JSON (any `field.object` that is not
  `@storage: flattened`), through nested value objects and lists of value objects;
- each value of a `field.map` of value objects;
- a flattened value object's members: a uuid member is its own column, and a member that is itself
  an object or a map is read inside its JSON column. A flattened value object declared on a TPH
  subtype is one JSON column, as migrate stores it;
- a column that TPH sibling subtypes each declare with a different field: every field is followed,
  and where only some siblings put a uuid at a place, only the rows whose discriminator names one of
  those subtypes are read, so a sibling's `field.string` values are not reported. A subtype that
  redeclares a field its base stores is handled the same way: the subtype's field is read in that
  subtype's rows and the base's field in every other row, in either direction (a uuid replacing a
  string, or a string replacing a uuid).

Each place is reported with its column and JSON path, for example `claims.meta $.memberId`,
`claims.history $[*].tagIds[*]` or `claims.by_region $.*.regionId`, with the count of values that
are not canonical and up to five of them. An absent or `null` member is not counted. A container of
the wrong type on the way down (a string where an object should be) holds no uuid and is not
counted. Not read: a `field.string`, even one declared `@dbColumnType: uuid`, a
`field.map @valueType: uuid` and a `field.object` with no `@objectRef` (the write check does not
check any of them as a uuid), and views (their rows live in a table already read).

Every place ends in one status:

| Status | Meaning | Counts as read |
|---|---|---|
| scanned | every stored value was read | yes |
| native | a Postgres `uuid` or `uuid[]` column: the database stores nothing else | yes |
| missing | the table or the column is not in this database | no |
| unreadable | the read failed, the column type cannot hold what the model says (a value object in a Postgres column that is not `json`/`jsonb`), the stored SQLite text is not JSON, or a value object that holds a `field.uuid` contains itself (one with no `field.uuid` inside is no place at all) | no |

The check exits 1 when it finds a value that is not canonical. It passes only when every place was
read: a missing or unreadable place makes the run incomplete, exits 1 and is listed with its reason
(under `--format json`, in `errors[]`). A model whose tables live in more than one database is
therefore incomplete against each one, and says which tables it did not find. A `--db` file inside
wrangler's local D1 state (`.wrangler/state/**/d1/**`) is the local database, so the check warns and
points to `--uuid-values --dialect d1 --remote` for the deployed one.

Fix what it lists in one of two ways. Either rewrite each value to a canonical uuid, along with
every foreign key that points at it, or declare the field `field.string` if it never held uuids.
With `--uuid-values`, the `--db` connection is used for this check only. Run `meta verify --db <url>`
separately for schema drift. Under `--format json` the findings are in `uuidValues[]`, one row per
place, with its status and the reason for each place not read. Only the Node CLI has this check, as it has the other checks that read a live database.

## Generated-vs-runtime: Kotlin startup validator

`KotlinSpringConfigGenerator` emits a `@Configuration` class that re-loads
metadata at Spring `ApplicationReadyEvent` and asserts that the generated `Table`
objects still match the metadata. If a developer hand-edited a generated table
and the regen didn't catch it (or a CI race shipped a stale build), the app
fails-fast at startup instead of silently serving wrong data.

```kotlin
// GENERATED — MetadataExposedConfig.kt
@Configuration
class MetadataExposedConfig(private val dataSource: DataSource) {
    init { Database.connect(dataSource) }

    @EventListener(ApplicationReadyEvent::class)
    fun validateMetadata() {
        val loader = loadResources("app", listOf("meta.entities.json"))
        MetadataStartupValidator.validate(loader)
    }
}
```

## Migrating views (projections)

A projection's `CREATE VIEW` is generated from its `origin.*` children, so `meta migrate`
owns the view. Three things are worth knowing.

**Append projection fields; don't insert them.** Postgres can update a view in place
(`CREATE OR REPLACE VIEW`) only when every existing output column keeps its name, type and
position and any new ones are added at the **end**. A view's columns come out in projection
*declaration* order, so:

- adding a field **at the end** of a projection, or changing a body without changing a
  column (a different join path, an `origin.aggregate @filter`) → the view can be replaced
  in place. Dependent views, grants, and the view's identity all survive.
- inserting a field **in the middle**, reordering, renaming, removing or retyping one → the
  view must be **dropped and recreated**, which is destructive to anything that depends on
  it.

**Postgres decides which, and only a plan against the database can ask it.** The types a
query produces are Postgres's to say: `max` of a `numeric(9,2)` column is `numeric`,
`COALESCE` of a `varchar(40)` column and a literal is a bare `character varying`, and `json`
is not `jsonb`. So `meta migrate` does not predict them. When a live view exists and its
definition differs, a plan against the database (`meta migrate --from-db`, `--apply`, and the
drift report of `meta verify --db`) creates the new definition as a **temporary view inside a
transaction it rolls back**, reads the column names and types Postgres gave it, and compares
them with the live view's. Planning on this path therefore writes inside a rolled-back
transaction (a savepoint, when the connection is already in one); nothing persists. A replace
is planned only on that proof. When the question cannot be asked, the plan is a `DROP VIEW`
and a `CREATE VIEW`:

- the default **offline** `meta migrate`, which diffs the committed snapshot and has no
  database;
- a role that may not create a temporary view (no `TEMPORARY` privilege on the database);
- a new definition that does not compile against the schema as it stands, because it reads a
  column the same migration adds;
- an `@sql` body, in a migration that also changes any table's columns (adds, drops, renames
  or retypes a column, changes its nullability or default, or drops a table). `meta migrate`
  does not parse the body, so it cannot tell which tables the body joins. The probe sees the
  schema before those changes, the replace runs after them, and Postgres refuses to retype or
  drop what a standing view reads. A derived projection or report view lists every table its
  new definition reads, so a change to some other table does not do this to it;
- a body that reads columns it does not name (`SELECT *`, `NATURAL JOIN`), in a migration
  that also alters any table or any other view. Its column list comes from what it reads, so
  an answer taken before the change would not hold;
- any view, derived ones included, whose definition **in the database** reads a table the new
  definition no longer reads, in a migration that also retypes, drops or renames a column of
  that table, or drops the table. The probe proves the new definition only. The old view
  stands while the table changes, and Postgres refuses to retype or drop what it reads.
  `meta migrate` finds the table by name in the old view's stored definition, so a view that
  merely names something spelled like that table is dropped and created too. Renaming the
  table alone does not do this: a view follows a renamed table.

A drop and a create of the same view needs no `--allow`. It has two costs a replace does not:

- **Privileges granted on the view are carried over, but the view gets a new owner.**
  `DROP VIEW` removes the view's grants with it, so on Postgres the migration reads them from the
  catalog first (the view's own privileges and its column privileges, not the owner's) into a
  session temporary table, and after the `CREATE` grants each one again to the same role, `WITH
  GRANT OPTION` where it was held. A column privilege is granted again only when the new view
  still has that column; one on a column the new definition dropped is gone. The apply log shows
  a `NOTICE` with the count carried over. The down migration does the same when it drops and
  creates a view. The recreated view is owned by whoever applies the migration, not by the old
  view's owner. In an offline plan every changed Postgres view takes this path. These are the
  only `GRANT` statements `meta migrate` writes: it declares no privileges of its own (#574
  tracks that). SQLite and D1 have no privileges.
- If something depends on the view, Postgres refuses the `DROP VIEW` at apply and names the
  dependent.

Plan with `--from-db` to get the in-place replace when it is legal, which keeps the view's
owner and its dependents. The reference migration helper is the only MetaObjects tool that
writes a migration (ADR-0015), so it is the only one that carries privileges over; a project on
its own migration tool carries them in that tool.

A view whose definition does **not** change is dropped and created too, when the migration
retypes, drops or renames a column the view reads: Postgres refuses to retype or drop it
while the view stands. The table may be one the model does not list for the view, which is
the case of an `@sql` body that joins it. `meta migrate` finds it by name in the view's
stored definition, and recreates the view only when that definition also names the changed
column. The same two costs apply.

A rename never rewrites a view body. When a migration renames a column and a view's `@sql`
still names the old one, that view is recreated as declared and the migration fails at apply.
`meta migrate` prints an advisory for it (`view <name> still names <table>.<column>, which this
migration renames to <new>`), so the view, column and new name are all shown. The advisory does not block the plan. Change the view's `@sql` to the
new name before you apply.

SQLite and D1 have no `CREATE OR REPLACE VIEW`: every replaced view is written as `DROP VIEW`
and `CREATE VIEW` there, so there is no refusal to avoid and no probe. They refuse something
else: a `DROP COLUMN`, or the rebuild of a table, while a view that reads the table stands. So
a view is dropped before such a change and created after it, for every table its definition
in the database names, including one the new definition no longer reads and one an `@sql`
body joins. The D1 foreign-key cascade does the same for every table it rebuilds.

**A cascading drop is blocked, loudly.** If dropping a view would destroy dependent
objects — another application's view, a materialized view — `meta migrate` blocks and
names every one of them. Proceeding requires `--allow drop-view,drop-view-cascade`, and
the emitted migration carries a `WARNING: CASCADE DROP` banner listing what it destroys.
MetaObjects does not manage those objects and cannot restore them. `--allow drop-view`
**alone never cascades.**

**One-time upgrade step (`--allow adopt-view`).** Managed views carry a MetaObjects
fingerprint in their `COMMENT ON VIEW`; that fingerprint — not the view's SQL text — is
how migrate knows whether a view is current. (It cannot use the text: Postgres does not
store view SQL, it stores a parse tree and regenerates the SQL in its own style, so what
you wrote never comes back.) A view with **no** fingerprint is either hand-written or was
created before fingerprinting existed, and those are indistinguishable — so migrate fails
closed rather than overwrite somebody's hand-written SQL. Run this once per environment, after
upgrading:

```bash
meta migrate --allow adopt-view
```

That stamps the existing views. Afterwards they converge silently. An adopted view follows
the rule above, whether the tool derives its body or it is an `@sql` one: replaced in place
when the database shows its columns are kept, dropped and recreated otherwise, including
whenever the probe cannot run. This is also what
closes the loop on the doctrine in
[downstream-metadata-decisions.md](downstream-metadata-decisions.md): a hand-written view
sitting where a projection expects one is now **visible to `meta verify --db`** as drift,
instead of being silently invisible to it.

**Genuinely-irreducible views and externally-owned objects (`@sql` / `@unmanaged`, #208).**
Some read models cannot be expressed as `origin.*` (a recursive CTE, a window function, a
set operation). Rather than hand-write such a view *outside* the tool — where it degrades
to accidentally-unmanaged — carry its body in a `source.rdb` **`@sql`** attribute. The tool
registers, fingerprints, and drift-checks that verbatim body (never parsing it) exactly like
a synthesized view: it emits `CREATE VIEW … AS <your body>` with a fingerprint stamp, a
second migrate is a no-op, and a pre-existing hand-written view at that name is adopted via
the same `--allow adopt-view` step above. An `@sql` view may carry an `extends`-bound
`identity.primary` / fields (for row identity and read-model shape) without the tool
mis-synthesizing a body. For a DB object whose DDL is owned entirely elsewhere (Flyway, a
hand-migration) — a view **or a table** — mark its source **`@unmanaged: true`**: `meta
migrate` never creates, drops, or drift-checks it, and `meta verify --db` reports it as
*external (declared)*. The two are mutually exclusive. See
[ADR-0043](../../spec/decisions/ADR-0043-ddl-ownership-escape-valves.md).

**An `@sql` view that selects `*` can drift on Postgres.** Postgres expands `*` when the view
is created, so the live view keeps the columns its tables had then. The scratch database
`meta verify --db` compares through expands `*` over every column the tables have now. The report
shows one changed view (also when the plan behind it is a drop and a create) and names `*` as a
possible cause. To clear the drift, list the view's columns explicitly, or drop and recreate the
view by hand. `meta verify` also names each such view before any drift happens (advisory rule
`view-selects-star`; it never changes the exit code, and SQLite and D1 are not checked). The offline `meta migrate` plans nothing for it. `meta migrate --from-db` makes the
same comparison and can plan a replace, or a drop and a create, so review that plan before
`--apply`.

**Removing a column a view reads.** For a view the tool derives, `meta migrate` finds the
views that read the column and drops and recreates them around the change. Two kinds of view
are not rewritten, so you edit them yourself:

- **An `@sql` body.** The tool never parses it, so it cannot know the body still names a
  column you removed. **Edit the body in the same change that removes the column.** Left
  alone, the migration is still written. On Postgres it then fails at apply with `column
  "…" does not exist`. On SQLite it applies and leaves a view that errors when queried.
- **An `@unmanaged` view, or a hand-made one.** With `--from-db`, `meta migrate` reads the
  live view bodies. If one it does not own names the column the plan drops, the drop is
  blocked at plan time and the message names the view and the column; otherwise Postgres
  fails at apply (`cannot drop column … because other objects depend on it`) and SQLite
  fails with `error in view … after drop column`. Change the view first, or pass `--allow
  drop-column-read-by-view` to proceed anyway. A view with no recorded body cannot be
  matched, and an offline run (no database) cannot see live views, so neither is checked.

A rollback of a dropped column re-adds it on every engine, with its type, but the data is
not restored. On SQLite a column that was `NOT NULL` with no default comes back nullable,
because SQLite cannot add it any other way. SQLite also cannot add a column with an
expression default (or a `uuid` identity default) to a populated table, so the rollback
omits that default and says so in a `NOTE`.

## Verified by

The following conformance fixtures gate this feature's behavior across ports:

**Schema migration (`fixtures/persistence-conformance/migrations/`)**

- [`bootstrap-canonical-from-empty.yaml`](../../fixtures/persistence-conformance/migrations/bootstrap-canonical-from-empty.yaml) — full-CREATE bootstrap from an empty database
- [`add-nullable-column.yaml`](../../fixtures/persistence-conformance/migrations/add-nullable-column.yaml) — incremental `ALTER TABLE … ADD COLUMN` for a new nullable field
- [`drop-table-blocked-without-allow.yaml`](../../fixtures/persistence-conformance/migrations/drop-table-blocked-without-allow.yaml) — destructive operations require an explicit allow-flag
- [`foreign-key-indexes-added.yaml`](../../fixtures/persistence-conformance/migrations/foreign-key-indexes-added.yaml) — `migrate.foreignKeyIndexes` turned on for an existing schema adds one `<table>_<columns>_idx` per uncovered foreign key and nothing else
- [`foreign-key-index-long-name-added.yaml`](../../fixtures/persistence-conformance/migrations/foreign-key-index-long-name-added.yaml) and [`noop-converged-long-foreign-key-index-name.yaml`](../../fixtures/persistence-conformance/migrations/noop-converged-long-foreign-key-index-name.yaml) — a foreign-key index name over Postgres's 63-byte limit is created under its cut name and the next run proposes nothing
- [`noop-converged-foreign-key-indexes.yaml`](../../fixtures/persistence-conformance/migrations/noop-converged-foreign-key-indexes.yaml) — with the option on, a converged schema emits zero SQL (the indexes introspect back exactly as emitted)
- [`noop-converged-canonical.yaml`](../../fixtures/persistence-conformance/migrations/noop-converged-canonical.yaml) — **the idempotence gate**: apply the whole canonical schema, then diff the same metadata against the database it just produced. A converged schema must emit **zero** SQL. This is what catches any asymmetry between what `emit` writes, what `introspect` reads back, and what the expected schema models — the class of bug that makes `meta migrate` re-propose (and on SQLite, destructively rebuild) unchanged tables forever.

**Template drift (`fixtures/verify-conformance/`)** — the `Renderer.verify` engine
asserts that every variable, section, partial, and required-tag in a template
resolves against its declared payload. 37 fixtures, grouped:

- *Variables*: `verify-var-known-clean`, `verify-var-unknown`, `verify-var-implicit-iterator-clean`, `verify-var-unescaped-and-triple-unknown`
- *Dotted paths*: `verify-dotted-path-clean`, `verify-dotted-path-head-nonfield`, `verify-dotted-path-tail-nonfield`
- *Sections*: `verify-section-over-nonfield`, `verify-section-pushes-element-clean`, `verify-section-element-nonfield`, `verify-nested-sections-clean`, `verify-nested-section-nonfield`, `verify-parent-context-in-section-clean`, `verify-scalar-section-conditional-clean`, `verify-scalar-section-conditional-nonfield`
- *Inverted sections*: `verify-inverted-section-clean`, `verify-inverted-section-over-nonfield`
- *Positional accessor (`-last`)*: `verify-positional-accessor-clean`, `verify-positional-accessor-transparent-sections-clean`, `verify-positional-accessor-outside-element`, `verify-positional-accessor-object-section`, `verify-positional-accessor-scalar-list`, `verify-positional-accessor-nested-scalar-list`
- *Partials*: `verify-partial-no-provider`, `verify-partial-unresolved`, `verify-partial-resolved-clean`, `verify-partial-resolved-drift`, `verify-partial-in-section-context`
- *Required slots / tags*: `verify-required-slot-used-clean`, `verify-required-slot-unused`, `verify-required-slot-via-section`, `verify-required-tags-present`, `verify-required-tag-in-partial`, `verify-required-tag-self-closing`, `verify-required-tag-missing-open`, `verify-required-tag-missing-close`, `verify-required-tag-prefix-no-overmatch`

Browse the full set under [`fixtures/verify-conformance/`](../../fixtures/verify-conformance/).

Cross-port runner coverage: TS / Java / Kotlin / C# / Python all execute these
via their respective conformance runners. See [`docs/CONFORMANCE.md`](../CONFORMANCE.md)
for the per-port pass/skip ledger.

## See also

- [fixed-rows.md](fixed-rows.md) — load the rows an app needs, and check them
- [entities.md](entities.md) — what's being migrated
- [source-kinds.md](source-kinds.md) — `meta migrate` emits view + table DDL
- [templates-and-payloads.md](templates-and-payloads.md) — `Renderer.verify` is the FR-004 drift gate
- [loaders.md](loaders.md) — the runtime validator re-uses the same loader
- [`docs/RELEASING.md`](../RELEASING.md) — `scripts/integration-test.sh` runs persistence-conformance per port pre-release

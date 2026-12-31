# Python codegen specifics

The Python port targets FastAPI consumers. Codegen runs through the **`metaobjects`
console-script** (`pip install metaobjects`). As on every port, schema migrations
run in your own tool or the Node reference helper (ADR-0015 Amendment 2): `meta migrate` / `meta verify --db` run
through the Node `meta` tool — the Python CLI has **no `migrate` subcommand** and
`metaobjects verify --db` is rejected. Everything below is `metaobjects`.

## Contents
- Install
- Run
- Docs — one more entry in a target's `generators`
- Write your own generator
- Generators
- Discriminator inheritance (TPH)
- No ORM — you own persistence (unlike the C# port)
- The JSON the routers write
- Call timers
- Known gaps (current — may require a hand-edit)
- Re-scaffold this context

## Install

```bash
pip install "metaobjects[pydantic]" fastapi uvicorn  # CLI + generated models/routes runtime
# add pydantic[email] if any field carries @stringFormat email (including the shipped iam
# library's User.email): the entity generator types it as EmailStr, which imports
# email-validator when the model class is defined:
pip install "pydantic[email]>=2"
```

## Run

The generator list is `metaobjects.config.yaml` (ADR-0034 Amendment 9): each target names
its `outDir` and the generators that write into it, documentation included. Nothing is
generated that the config does not declare.

```yaml
# metaobjects.config.yaml
metadata: metadata
outputLayout: package
templates: prompts         # where template refs resolve from (default: prompts/, else templates/)
targets:
  app:
    outDir: generated
    generators: [entity, filter-allowlist, service, routes]
```

**Column names come from `naming` in `.metaobjects/config.json`, the one setting every port
reads** (ADR-0058): `meta migrate`, every port's codegen and every runtime `ObjectManager`.
The default is `snake_case`, what `meta migrate` creates. A database whose columns are named
exactly like the fields declares it there, once, for every port:

```json
{ "schema_version": 1, "naming": { "columns": "literal" } }
```

There is no per-port or command-line naming: `--column-naming` is refused, and
`verify --codegen` names a naming mismatch as one rather than telling you to regenerate. A `--templates` that contradicts
the config's `templates` is refused.

```bash
metaobjects gen                               # runs every target's generators into its outDir
metaobjects gen --generators entity           # narrow to declared entries (never adds one)
metaobjects verify --codegen                  # regenerate the same list in memory + diff
```

With no `metaobjects.config.yaml`, `gen` and `verify --codegen` exit 2 and write nothing.
The 1.0 form `metaobjects gen <metadata_dir> --out <dir> --generators <names>` is not read;
`--target`, `--entities`, `--provider` and `--baseline` still apply to the list;
`--templates` only where the config declares no `templates` (a flag that disagrees with the
config is refused). `verify --templates` reads
`metadata` and `templates` from the same config (`--prompts` overrides only when the config
names no `templates`). A bare `metaobjects verify` runs `--codegen` (it shares the exact
`gen` code path so the two can't diverge) and `--templates`, the prompt/template drift gate
(see the prompts reference), which it skips with a note when there is no template root to
resolve against; it also runs the requirement and business-rules gates. Schema migration + live-DB drift are **not** `metaobjects` —
they run through the Node `meta` tool (see the migration reference).

## Docs — one more entry in a target's `generators`

There is no `metaobjects docs` command (removed in 1.1.0, ADR-0034 Amendment 9): the api
reference is the `api-docs` generator, named in a target's `generators` like any other, in a
target whose `outDir` holds generated files only:

```yaml
targets:
  docs:
    outDir: docs/python          # → docs/python/api/python
    generators: [api-docs]
apiDocs:                         # optional: apiSubDir (default api/python), projectName, modelBaseUrl
  projectName: acme
```

`metaobjects gen` writes it (`AGENT-API.md` + per-entity pages), alongside everything else
the config declares, and `verify --codegen` checks the pages like code. `AGENT-API.md` has
the exact imports, signatures, and payload field shapes for the generated code. **Before
calling any generated code, read `api/python/AGENT-API.md`.** To write only the
documentation, `metaobjects gen --generators api-docs`. In a repository with more than one port, give each port's documentation its own
directory: another port's generated pages count as foreign files, and in a shared
directory each port's `verify --codegen` reports the other ports' pages as drift. Migrating a project that ran
`metaobjects docs`: <https://github.com/metaobjectsdev/metaobjects/blob/main/docs/features/migrations/docs-are-generators.md>, section "Python".

The other documentation generators are entries in the same list: `docs-site` writes the model
explorer (a browser app under `site/`), `agent-docs` writes `agent/requirements.md` and
`agent/schema.md` for a coding agent, `requirements` writes the ledger as `requirements.toon`
for tools, and `metamodel-docs` writes the reference of the built-in metamodel.

## Write your own generator

For any output the model describes and no reference emits, write one. A generator is an
object with a `name` and `generate(ctx) -> list[EmittedFile]`, plus an optional
`filter(obj)` the runner applies as `ctx.matches`:

```python
# codegen/generators/field_list.py  (codegen/ and codegen/generators/ each need an __init__.py)
from metaobjects.codegen.model_walk import EmittedFile, field_is_array, is_abstract, is_required, per_entity


class FieldList:
    name = "field-list"

    def filter(self, obj):  # ctx.entities is EVERY object, abstract bases included
        return not is_abstract(obj)

    def generate(self, ctx):
        def one(obj, _ctx):
            lines = [f"{f.name}: {f.sub_type}{'[]' if field_is_array(f) else ''}{'' if is_required(f) else '?'}"
                     for f in obj.fields()]  # fields() RESOLVES: inherited fields included
            return EmittedFile(path=f"field-list/{obj.name}.txt", content="\n".join(lines) + "\n")

        return per_entity(one)(ctx)


def field_list():  # the module:symbol target: an instance, or a function returning one — never the class
    return FieldList()
```

Wire it as `codegen.generators.field_list:field_list` in a target's `generators` in
`metaobjects.config.yaml`, beside any stable names; `metaobjects verify --codegen` gates it. Read the model through
`metaobjects.codegen.model_walk` (`is_required`, `max_length`, `field_is_array`,
`enum_values`, `object_ref_target`, `description`, `primary_key_fields`, `package_of`,
`route_path`, `per_entity` / `per_package` / `per_model`) — never through a field's `attr(n)`,
which is OWN-ONLY in Python and drops what a field inherits. Output can be any format; an
`__init__.py` is added only beside generated `.py` files.

## Generators

List generators by their stable name in a target's `generators`. There is no default set:
a target whose list is empty writes nothing and says so. `metaobjects gen --list` is the
catalog. `verify --codegen` regenerates the same list and diffs. Output lands under the
target's `outDir`, each file with an `@generated` header; whether a run may overwrite a file is
decided by the committed hash manifest, not by the header. Metadata is the shared canonical
JSON (fused-key form, `source.rdb` + `@table`, `@column` for a renamed physical column).

| Stable name | Output |
|---|---|
| `entity` | one **Pydantic model** per top-level object — entity, value object and projection (the `entity-model` generator), as `<Name>.py`: typed fields from the metadata, nullability from `@required`, `@maxLength`/validators, enum fields → a Python `Enum`. This is the typed data model, and a value object's model IS the template tier's payload/response type (ADR-0056). The package is flat, so a value object whose short name another object shares is package-qualified (`AcmeAlphaNote.py`). A TPH concrete subtype (`@discriminatorValue`) pins the inherited `@discriminator` field to a `Literal[...]` so the model rejects a foreign-subtype tag. |
| `routes` | a **FastAPI `APIRouter`** per writable entity (`source.rdb @kind="table"`) on the cross-port REST contract (`?filter[field][op]=`, `?sort=field:asc`, `?limit`/`?offset`, `?withCount=1` envelope, 400/404 envelopes). The router declares a repository **`Protocol`** you implement and inject. A TPH `@discriminator` base emits ONE polymorphic router: `GET /<base>(+/{id})` plus a per-subtype CRUD set at `/<base>/<discriminatorValue lowercased>` — create injects the discriminator from the URL (never the body); get/update/delete scoped to the subtype (cross-subtype → 404); discriminator immutable. Its repository `Protocol` is subtype-keyed (`subtype=None` for the polymorphic base) so your implementation applies the single-table discriminator scope. |
| `filter-allowlist` | per-entity filter allowlist (the server-side field+operator allowlist the routes validate against). |
| `output-parser` / `output-prompt` / `extractor` / `render-helper` / `trace-helper` | the prompt-pillar artifacts for a **responding `template.prompt`** — one carrying `@responseRef` (ADR-0052: these tiers are INBOUND; `template.output` is outbound only and emits no parser) — plus the render helper for a `template.output`. The strict parser (`<template>_response_parser`), the **output-format prompt fragment** (`<template>_response_format`; presentation via `@promptStyle: guide`/`inline`/`exampleOnly`), the tolerant `extract`, the typed render helper, and the LLM-trace helper. They import the value objects' `entity` models and declare none of their own, so `output-parser` / `extractor` / `render-helper` need `entity` in the run (`--list` marks them). See the **prompts** reference. |
| `names` | `<entity_snake>_names.py` — module-level `Final` constants mirroring the object's metadata tree. Every node carries its own `_TYPE`/`_SUB_TYPE`/`_NAME`; `<ENTITY>_NAME` is the OBJECT's name, and a physical name sits under the member naming what it is: `<ENTITY>_SOURCE_<ROLE>_{TABLE,VIEW,MATERIALIZED_VIEW,PROC,FUNCTION}` (`<ROLE>` is `PRIMARY` or `REPLICA`, so a write-through entity's read view has a slot), plus `<ENTITY>_SOURCE_<ROLE>_{KIND,SCHEMA}`, a `<ENTITY>_<FIELD>_FIELD`/`_COLUMN` pair each (a derived `origin.*` field of an entity read from its table has neither, since it is no column of that table, and is not in `<ENTITY>_COLUMNS_BY_FIELD`; a projection's or write-through entity's derived field is a column of its view and keeps both), `<ENTITY>_IDENTITY_<NAME>_*` / `<ENTITY>_INDEX_<NAME>_*` carrying `_INDEX` (the database index name) for `identity.secondary` and `index.lookup`, and a complete `<ENTITY>_COLUMNS_BY_FIELD`. No `_READ_ONLY` — it was derived from `@kind`, never declared; ask `_SOURCE_<ROLE>_KIND`. `<ENTITY>_FULL_NAME` beside it is the package and name (`"acme::Author"`), unique in the whole model: what timers, logs and loader lookups take. Emitted for every object: one with no source (a value object, a report with no view) gets its names and field names only, and an abstract object gets one only when it has its own table or a stored object extends it, in the second case as a fragment (columns and keys only, no `_SOURCE_*` — it has no table and must never acquire one). Python has no static inheritance, so a module whose object extends another **imports and re-exports** the parent's constants (`AUTHOR_CREATED_AT_COLUMN: Final[str] = BASEENTITY_CREATED_AT_COLUMN`) instead of restating the literal; a TPH subtype re-exports `_SOURCE_PRIMARY_*` too, since it shares its base's table. **This port generates no SQL**, so nothing generated consumes these — they exist for the repository `Protocol` implementation you write. |
| `report-export` | per-report CSV and XML export writers over a served `object.report`, plus one shared writer module; adds the `?format=csv\|json\|xml` branch to the report list routes (options `maxRows`, `xmlNulls`, `csvBom`). |
| `shared-model` | a publisher's flattened shared-model artifact plus the manifest that pins it, for a consumer's `deps sync`. |
| `requirement-tests` | one pytest file per package of requirements (below). |
| `api-docs`, `docs-site`, `agent-docs`, `requirements`, `metamodel-docs` | the documentation generators (see "Docs" above). |
| `template` | the generic Mustache `template` primitive. |

**Requirement tests (`requirement-tests`).** A recommended approach, not a contract. For a
model that declares `requirement.*` nodes it writes
`requirements/test_<pkgKey>_requirements.py`, one pytest file per metamodel package,
rewritten whole on every run, so never edit it. Each test calls a **witness**: a function
named by the test's witness key (`req_acme_shop_Orders_Recorded__object_entity`) in the
witness module, `tests.requirement_witnesses` by default. A `live` or `partial`
requirement with no witness fails, naming the function to write; `planned` and `retired`
are skipped. Nothing reports a witness whose requirement is gone, so delete it with the
requirement. Options live in the `requirementTests` block of `metaobjects.config.yaml`:
`witnessModule`, `grain` (`concern` or `member`), `filter` and `renderer` (`module:symbol`;
a filter REPLACES the default of functional L4/L5; a renderer imports `RenderedTest` from
`metaobjects.codegen.requirement_hooks`), `warnUncovered`. The generated tests need only
pytest and run on Python 3.9 or later, while the tool itself needs 3.11
(`uv tool run --python 3.12 metaobjects gen` runs it on another interpreter).
`metaobjects eject requirement-tests` copies the generator with its default renderer to
`codegen/generators/requirement_tests.py`. The requirement checks in `metaobjects verify`
are core and are not ejectable.

**Projections + entity read-views.** An `object.projection` (read-only `source.rdb`
`@kind: view` child) gets a read-only Pydantic model from the `entity` generator.

Its REST surface is generated and READ-ONLY (F22): GET list + GET by id, the same
`?filter[...]`/`?sort=` grammar as a table entity against allowlists built from the
projection's OWN declared field set, and `POST` / `PATCH` / `PUT` / `DELETE` each
answering `405 {"error": "method_not_allowed"}` — 405 and not 404 because the same
path answers GET. A KEYLESS projection mounts no `/{id}` route at all, so it refuses only
the collection verb, and its repository Protocol has no `find_by_id`. Keyless means no
declared `identity.primary`: a field that is merely named `id` is a convention, not a key, so
a projection with an `id` field and no declared identity is keyless too (in every port).
The read-only router is a separate assembly from the writable one, sharing only the
emitters they genuinely have in common; `router_generator` and
`filter_allowlist_generator` ask one shared `emits_router()` predicate.

**Reports.** A concrete `object.report` whose read source is `source.rdb @kind: view` is
served like a keyless projection, from a detached read model of its derived fields. For
a report `<R>`: `<R>.py` (a Pydantic row model), `<snake>_filter_allowlist.py`,
`<snake>_router.py` (`GET ""` list, `POST ""` answering 405, no `/{id}` route; its
repository Protocol has `list` and `count` only) and `<snake>_names.py`. You implement
the repository against the view. Every derived field with filter operators is filterable
and sortable. A report with no view source generates only its names, an abstract one nothing. The
route and contract: `references/reporting.md` in the `metaobjects-authoring` skill.

Its `CREATE VIEW` DDL is emitted by the Node `meta migrate` from the projection's `origin.*`
children (`passthrough` / `aggregate` / `computed` / `first`) — never
hand-write the view SQL for a shape origins can express. An `object.entity` that adds a
`@role: replica` `@kind: view` source alongside its writable `table` is a write-through
**entity read-view**: the generated read model carries the derived `origin.*`
fields and writes exclude them — reads route to the view, writes to the table (your
repository implements the split).

## Discriminator inheritance (TPH)

Python codegen fully supports **table-per-hierarchy (TPH) inheritance**
(`tph_plan.py` is the shared descriptor): an `object.entity` carrying
`@discriminator` (naming a `field.enum`) is the base; concrete entities that
`extends` it and declare `@discriminatorValue` are its subtypes, all persisted to
the base's **single** table (single-table inheritance). The `entity` generator
pins each subtype's inherited discriminator to a `Literal`; the `routes` generator
emits the polymorphic router + per-subtype CRUD scoped by the discriminator (inject
on create, subtype-scope + cross-subtype 404 on get/update/delete, immutable
discriminator). Because Python owns no ORM (see below), your repository — keyed by
subtype — applies the single-table discriminator scope (idiomatically a
SQLAlchemy polymorphic/single-table mapping). The cross-port conformance tests gate both the HTTP wire shape and the
single-table runtime semantics.

## No ORM — you own persistence (unlike the C# port)

Python codegen emits the **Pydantic models + the FastAPI routers**, but **no ORM /
persistence layer and no runnable server**. Two things you hand-write:

1. **The repository** — each generated router depends on a repository `Protocol`;
   implement it over `metaobjects.runtime.ObjectManagerDb` (with `SqliteDriver` /
   `PostgresDriver` / `MySqlDriver`) or your own SQLAlchemy / asyncpg layer, and inject it.
2. **The app entrypoint** — there is no generated `main.py`. Create one and mount the
   guarded routers (with `outputLayout: package` and `api.guard: "required"`, the
   `metaobjects init` defaults):
   ```python
   from fastapi import FastAPI
   from generated.acme.blog import author_router
   app = FastAPI()
   author_router.include(app, policy=my_policy, get_actor=actor_from_request)
   app.dependency_overrides[author_router.get_repository] = lambda: author_repo
   ```

## The JSON the routers write

With no `wire` setting, a generated router writes a decimal as Pydantic writes a `Decimal`,
`str(value)` (`"12.50"`), and a value object as the runtime holds it. `"wire": { "decimals":
"string" }` in `.metaobjects/config.json` writes the canonical string (`"12.5"`).
`"nullMembers": "emit"` writes every declared value-object member, `null` when unset, and
`"omit"` leaves null members out. The input checks hold in every mode. Set `wire` and regenerate
rather than editing `render_wire(..., _WIRE)` in a router. `metaobjects verify` names the
`wire` block that reproduces committed output generated under another setting. See
`references/wire-format.md`.

## Call timers

Adding `"timers": { "generate": true }` to `.metaobjects/config.json` emits timers into
generated FastAPI routers (`routes`), declared services (`service`), and `ObjectManager` /
`ObjectManagerDb` persistence calls. Manual timing uses `timed` (`metaobjects.timers`,
re-exported from `metaobjects`) and works with or without that setting:

```python
from metaobjects import timed

quote = timed("acme::shipping::Shipment", "priceCheck", lambda: price_order(order))
quote = await timed("acme::shipping::Shipment", "priceCheck", lambda: fetch_price(order))
```

To read timings over HTTP, add `"libraries": ["timers"]` to `.metaobjects/config.json` and
mount the FastAPI router (`metaobjects.timers_endpoint`, re-exported from `metaobjects`),
passing the env var name that holds the secret key:

```python
from fastapi import FastAPI
from metaobjects import timers_router

app = FastAPI()
app.include_router(timers_router("TIMERS_KEY", prefix="/api"))
```

See `references/call-timers.md` for when to wrap by hand, naming rules, nesting, and failures.

## Known gaps (current — may require a hand-edit)

- **Composite PKs need a hand-edit.** The generated router/repository key on a single
  primary key whose Python type is **derived from the PK field's subtype** (`field.uuid`
  PK → `uuid.UUID`, `field.long` → `int`, `field.string` → `str`) via the same mapper the
  Pydantic model uses — so a `field.uuid` PK is `uuid.UUID`, not `int`. A **composite** PK
  falls back to `@fields[0]` and needs a hand-edit until specified.
- **DTO param is `dict[str, Any]`.** The `POST`/`PATCH`/`PUT` body param is typed
  `dto: dict[str, Any]` and responses return `Any`; the repository `Protocol` uses `Any`
  for the row type. This does **not** mean constraints are unenforced — the router
  validates the body against the generated `<Entity>Create` / `<Entity>Patch` Pydantic
  models before the repository call (field constraints run on POST/PATCH over
  HTTP). You can further tighten the router signatures to the typed model by hand.

## Re-scaffold this context

Run `metaobjects agent-docs` to (re)scaffold the slim always-on Markdown and these
`metaobjects-*` skills into the project. It needs no Node: the files ship inside the
`metaobjects` package. Add `--client <fw>` for a web client and `--out <dir>` for another
project root.

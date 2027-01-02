# Python port

Targets Python 3.11+ on the FastAPI / Pydantic stack. Ships the
metadata loader (canonical JSON + sigil-free YAML), conformance runner over the
shared corpora, the FR-004 render engine, and the entity / payload / router
codegen. **Keep your ORM:** the `entity` generator writes Pydantic v2 models (Pydantic 2.11 or later:
a `validator.regex` field passes a compiled `re.ASCII` pattern, whose flags Pydantic keeps from 2.8)
with no ORM of any kind, so your SQLAlchemy or Django models stay hand-written beside them. Schema migrations run in your own
migration tool (Alembic, say), handed the schema the Node command `meta schema` prints; `meta migrate` is
the reference migration helper, one option (ADR-0015). The Python port has no `migrate` command
by design.

> **The database schema comes from the Node `meta` tool.** `metaobjects` generates and verifies code. Printing the schema for your own migration tool (`npx meta schema`), the reference migration helper (`npx meta migrate`, `npx meta migrate apply-pending`) and checking a live database against the model (`npx meta verify --db`) need Node: `npm i -D @metaobjectsdev/cli`, then `npx meta init --config-only` to point it at your metadata. So does [generating a deployment](../features/deployments.md). Node is needed on the machine that runs those commands, not in your running service. What else behaves differently in this port is listed in [What differs by language](../features/language-differences.md).

## Quick start

Go from an empty folder to a running, guarded FastAPI app backed by SQLite, then watch `metaobjects verify` catch a stale generated file. Requires Python 3.11+.

### 1. Create a folder, install, and initialize

The commands below create a virtual environment; run every later command with it active. If your `python3` is older than 3.11, create it with `python3.11 -m venv .venv` instead. On Debian and Ubuntu, install the matching `venv` package first (`sudo apt install python3-venv`, or `python3.11-venv`).

```bash
mkdir my-blog && cd my-blog
python3 -m venv .venv && . .venv/bin/activate
pip install "metaobjects[pydantic]" fastapi uvicorn
metaobjects init
```

`metaobjects init` writes `metaobjects.config.yaml`, an empty `metaobjects/meta.app.yaml`, and `.metaobjects/config.json` with `api.guard: "required"` so generated routes stay protected by default. It also writes the agent-context files: `.metaobjects/AGENTS.md`, the `metaobjects-*` skills and the import line in the root `AGENTS.md` and `CLAUDE.md`; `--no-wire-root` leaves the root files alone.

### 2. Declare the model

Create `metaobjects/meta.blog.yaml`:

```yaml
# metaobjects/meta.blog.yaml
metadata:
  package: acme::blog
  children:
    - object.entity:
        name: Author
        children:
          - source.rdb:
              table: authors
          - field.long:
              name: id
          - field.string:
              name: name
              required: true
              maxLength: 200
              filterable: true
          - field.string:
              name: bio
              maxLength: 2000
          - identity.primary:
              fields: id
              generation: increment
```

### 3. List the generators and generate

Replace `metaobjects.config.yaml` with the generator list (`service` is required alongside `routes` when `api.guard` is `"required"`):

```yaml
# metaobjects.config.yaml
metadata: metaobjects
outputLayout: package
targets:
  app:
    outDir: generated
    generators: [entity, names, filter-allowlist, service, routes]
```

Run codegen:

```bash
metaobjects gen
```

### 4. Wire the app, SQLite storage, and test sign-in

Python has no built-in schema migration command, so `app.py` creates the `authors` table once on startup and connects the generated `AuthorRepository` protocol to MetaObjects' `ObjectManagerDb` and `SqliteDriver`. It also wires a small test policy (`BlogPolicy`) reading an `x-user` header: `admin` can read and write, `reader` can list authors only, and requests without `x-user` get `401`.

Create `app.py`:

```python
# app.py
from __future__ import annotations
import sqlite3
from typing import Any
from fastapi import FastAPI, Request
from metaobjects import load_directory
from metaobjects.codegen.runtime.service_runtime import PermissionRequest
from metaobjects.runtime import ObjectManagerDb, SqliteDriver
from generated.acme.blog import author_router

conn = sqlite3.connect("blog.db", check_same_thread=False)
conn.execute(
    "CREATE TABLE IF NOT EXISTS authors "
    "(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, bio TEXT)"
)
conn.commit()
om = ObjectManagerDb(load_directory("metaobjects").root, SqliteDriver(conn))


class AuthorStore:
    def list(self, limit: int, offset: int, sort: Any, filters: list[Any]) -> list[dict[str, Any]]:
        where = {"and": [{f.field: {f.op: f.value}} for f in filters]} if filters else None
        order = [(sort.field, sort.direction)] if sort is not None else None
        return om.find_many("Author", where, sort=order, limit=limit, offset=offset)

    def count(self, filters: list[Any]) -> int:
        where = {"and": [{f.field: {f.op: f.value}} for f in filters]} if filters else None
        return om.count("Author", where)

    def find_by_id(self, id: int) -> dict[str, Any] | None:
        return om.find_by_id("Author", id)

    def create(self, dto: dict[str, Any]) -> dict[str, Any]:
        return om.create("Author", dto)

    def update(self, id: int, dto: dict[str, Any]) -> dict[str, Any] | None:
        return om.update("Author", id, dto)

    def delete(self, id: int) -> bool:
        return om.delete("Author", id)


class BlogPolicy:
    def allows(self, request: PermissionRequest[str]) -> bool:
        if request.actor == "admin":
            return True
        return request.actor == "reader" and request.permission == "acme::blog.Author.list"


def get_actor(request: Request) -> str | None:
    return request.headers.get("x-user") or None


app = FastAPI()
author_router.include(app, policy=BlogPolicy(), get_actor=get_actor)
app.dependency_overrides[author_router.get_repository] = AuthorStore
```

### 5. Start the app and call it over HTTP

Start the server:

```bash
uvicorn app:app --host 127.0.0.1 --port 8000
```

In another terminal, call the API without a sign-in header (expect `401`):

```bash
curl -i -X POST -H 'content-type: application/json' \
  -d '{"name":"Ada Lovelace","bio":"First programmer"}' \
  http://127.0.0.1:8000/api/authors
```

Save as `admin` (expect `201`):

```bash
curl -i -X POST -H 'x-user: admin' -H 'content-type: application/json' \
  -d '{"name":"Ada Lovelace","bio":"First programmer"}' \
  http://127.0.0.1:8000/api/authors
```

Read the list as `reader` with a filter (expect `200`):

```bash
curl -g -H 'x-user: reader' \
  'http://127.0.0.1:8000/api/authors?filter[name][eq]=Ada%20Lovelace'
```

Read one record as `reader` (expect `403`), then as `admin` (expect `200`):

```bash
curl -i -H 'x-user: reader' http://127.0.0.1:8000/api/authors/1
curl -H 'x-user: admin' http://127.0.0.1:8000/api/authors/1
```

### 6. Change a field and catch the stale code

Add a `website` field to `metaobjects/meta.blog.yaml`:

```yaml
# metaobjects/meta.blog.yaml
metadata:
  package: acme::blog
  children:
    - object.entity:
        name: Author
        children:
          - source.rdb:
              table: authors
          - field.long:
              name: id
          - field.string:
              name: name
              required: true
              maxLength: 200
              filterable: true
          - field.string:
              name: bio
              maxLength: 2000
          - field.string:
              name: website
              maxLength: 500
          - identity.primary:
              fields: id
              generation: increment
```

Stop the server (Ctrl+C) and, in the same terminal, run `metaobjects verify` to see the drift check fail on the stale generated files (exits `1`, listing `Author.py`, `author_names.py`, and `author_router.py` as drifted):

```bash
metaobjects verify
```

Regenerate the three stale files and verify again (exits `0`, back in sync):

```bash
metaobjects gen
metaobjects verify
```

The database does not change by itself: `CREATE TABLE IF NOT EXISTS` adds no column to an existing table. Add `website TEXT` to the `CREATE TABLE` statement in `app.py`, delete the sample `blog.db`, and start the server again.

## Regeneration and hand edits

Change the model and run `metaobjects gen`; do not edit a generated file. `metaobjects verify --codegen`
fails on any hand edit. `metaobjects agent-docs --end-of-turn-check on` has Claude Code run
that check each time it finishes ([End-of-turn check](../features/end-of-turn-check.md)).

`metaobjects gen` has no three-way merge (that is TypeScript-only). It decides per file from a
committed hash manifest, `.metaobjects/.gen-state/.hashes/`: a file that still matches what
the generator wrote is overwritten, and an edited one is refused by name. To change what a
generator emits, `metaobjects eject <name>` copies it into `codegen/generators/` for you to own.
Commit the manifest.

## Install

Requires **Python 3.11+**. Published to PyPI as **`metaobjects`**. For generated Pydantic models and FastAPI routes, install the runtime dependencies alongside it, in a virtual environment:

```bash
pip install "metaobjects[pydantic]" fastapi uvicorn
```

Or with `uv`:

```bash
uv add "metaobjects[pydantic]" fastapi uvicorn
```

Generated models import Pydantic 2.11 or newer (`metaobjects[pydantic]` installs that minimum). If you only run the metadata loader or CLI without generated models or FastAPI routes, `pip install metaobjects` is enough.

> **On an older default interpreter?** Many systems (e.g. Ubuntu 22.04) still
> ship `python3` = 3.10, where `pip install metaobjects` fails with a confusing
> `ERROR: No matching distribution found for metaobjects` (the wheel is
> `Requires-Python >=3.11`). Create the venv with an explicit 3.11+:
> `python3.11 -m venv .venv && . .venv/bin/activate`, then `pip install metaobjects`.

```toml
# pyproject.toml
[project]
requires-python = ">=3.11"
dependencies = [
    "metaobjects>=1.1",
]
```

> Contributing to the port itself? Work from source instead: clone the repo and
> `uv run --extra dev pytest` from `server/python/` (the in-repo dev workflow is
> `uv`-based, with `pytest` / `mypy` / `ruff` as the `dev` extra).

## Selecting the interpreter

`metaobjects` needs Python 3.11 or later to **run**. That floor is not being lowered. What
it generates has a lower one: the requirement tests it writes need only pytest and parse
under the Python 3.9 grammar, so they run on your project's own interpreter.

A project on an older interpreter therefore runs the tool with a different one, without
changing its own:

```bash
uv tool run --python 3.12 metaobjects gen
uv tool run --python 3.12 metaobjects verify
```

Or, with `pipx` (the interpreter is named by its executable):

```bash
pipx run --python python3.12 metaobjects gen
pipx run --python python3.12 metaobjects verify
```

Each fetches `metaobjects` into an environment of its own on the interpreter you name and
runs the console-script there. Your project's virtualenv, and the interpreter your tests
run on, are untouched.

## Configure

Drop metadata under `metaobjects/`:

```yaml
# metaobjects/meta.blog.yaml
metadata:
  package: acme::blog
  children:
    - object.entity:
        name: Author
        children:
          - source.rdb:
              table: authors
          - field.long:
              name: id
          - field.string:
              name: name
              required: true
              maxLength: 200
          - field.string:
              name: bio
              maxLength: 2000
          - identity.primary:
              fields: id
              generation: increment
```

### Custom providers (optional)

When the project needs a subtype or an attribute the core does not ship, declare a
`metaobjects.provider.Provider` in a module beside `metaobjects.config.yaml` and list it as
`module:symbol`:

```yaml
metadata: metaobjects
providers: ["acme_vocab:provider"]
```

The module resolves relative to the config's directory. `metaobjects gen` (with its docs
generators), every `metaobjects verify` mode and `metaobjects fmt` load that list, and
`--provider module:symbol` adds to it for one run. Code that loads the model itself passes the
full set, core first, because `providers=` is exactly what is composed:

```python
from metaobjects.core_types import core_providers
from metaobjects.loader.meta_data_loader import MetaDataLoader
from acme_vocab import provider

result = MetaDataLoader.from_directory("./metaobjects", providers=[*core_providers, provider], strict=True)
```

The provider has the same contract (an id, its dependencies, `TypeDefinition`s added with
`add`, and an `on_register` hook that `extend`s existing types) as the other ports.
Composition errors surface `ERR_PROVIDER_DUPLICATE_ID`, `ERR_PROVIDER_MISSING_DEPENDENCY` and
`ERR_PROVIDER_DEPENDENCY_CYCLE`. If another port's tools load the same metadata, that port needs its own copy of the
provider (same id, same vocabulary); a provider registered in one language is invisible to
the others. See [`../features/extending-with-providers.md`](../features/extending-with-providers.md) for the full reference with a worked
provider, and
[`../recipes/extending-metaobjects-with-providers.md`](../recipes/extending-metaobjects-with-providers.md)
for a worked example.

## Generate

The `metaobjects` console-script (installed by `pip install metaobjects`) runs
codegen and the drift gate — there is no `python -m metaobjects.codegen`
module entry point. What it generates is the list in `metaobjects.config.yaml`
(ADR-0034 Amendment 9): each target names its `outDir` and the generators that write
into it, documentation included, and nothing else is generated.

```yaml
# metaobjects.config.yaml
metadata: metaobjects
outputLayout: package
targets:
  app:
    outDir: generated
    generators: [entity, names, filter-allowlist, service, routes]
```

Run `metaobjects gen` (runs every target's generators into its `outDir`), then `metaobjects verify` (the drift gate; bare `verify` runs `--codegen`, which regenerates the same list, and `--templates`):

```bash
metaobjects gen
metaobjects verify
```

A model shared from another repository (`dependencies` in `.metaobjects/config.json`, synced by
the Node `meta deps sync`) asks one more question: has the publisher moved since you synced?
`metaobjects deps check` and `metaobjects verify --deps` re-resolve each dependency's `path`, hash
the artifact beside its `metaobjects.pkg.json` and compare with `.metaobjects/deps.lock.json`.
Each dependency is `current`, `drifted` or `unresolved` (no directory, a bad manifest, a hash that
does not match, or no lock entry yet); anything but `current` exits 1 with
`ERR_DEPENDENCY_UPSTREAM_DRIFT`, and a lock that cannot be read exits 2. `deps check` also loads
the locked snapshots together once the hashes match. Neither writes anything, `--deps` is never
part of a bare `verify`, and an `npm`, `python`, `maven` or `nuget` dependency reports `unresolved` (run the Node
`meta deps check` for those). See [Metadata dependencies](../features/metadata-dependencies.md).

`verify --codegen` regenerates exactly the list `gen` runs and compares, so the two can
never disagree about what was generated. A target whose `generators` is empty writes
nothing and says so. With no `metaobjects.config.yaml` at all, `gen` and `verify --codegen`
fail with exit 2 and write nothing: there is no list to run. `routes` needs `entity` and
`filter-allowlist` beside it (the router imports both), and `metaobjects gen` warns when one
is missing. A `packages` or `entities` limit on either one is refused when it leaves out an
object the routed objects import: for `filter-allowlist`, the routed objects; for `entity`, the
routed objects and the models they import (the abstract base each `extends`, the value objects
they reference, their M:N targets, and the concrete subtypes of a routed discriminator base). An
abstract or sourceless object that `routes` writes no router for needs neither.

The 1.0 form `metaobjects gen <metadata_dir> --out <dir> --generators <names>` is not read:
the metadata directory is `metadata` and each output directory is a target's `outDir`.
`--generators <names>` now narrows a run to the declared entries named and never adds one
(naming one no target declares is refused); `--target <name>` runs one target;
`--entities`, `--provider`, `--baseline` and `--config` work as before. The template
directory is a setting of the run, so it is a config key too: `templates` at the top level of
`metaobjects.config.yaml`, read by `gen`, `verify --codegen` and `verify --templates` alike;
`--templates` applies only where the config declares none, and one that contradicts the
config is refused. Column naming is not a Python setting at all: it is `naming` in
`.metaobjects/config.json`, which every port reads, and `--column-naming` is refused
([physical-naming.md](../features/migrations/physical-naming.md)). See [the migration section](../features/migrations/docs-are-generators.md#python)
and the [config reference](../features/cli.md).

**Select objects.** `metaobjects gen --entities Program,Week` (comma-separated short object
names) regenerates only those objects' files; a target that lists `entities` keeps only the
names in both. `metaobjects verify --codegen --entities ...` checks the same files. A narrowed
run deletes no orphaned file; run without the flag to sweep. Two refusals, both exit 2:
`--entities` naming nothing (`error: metaobjects gen: --entities names no object.`) and a
name that matches no object (`error: metaobjects gen: --entities names 'X', which matches no
object in the metadata.`). The same selection is a positional name list in TypeScript
(`meta gen Program Week`), `--entities` in C#, and `-Dmeta.entities` on the Maven plugin.
`gen` lists the files it changed and counts the rest separately
(`metaobjects gen: wrote 2 file(s) across 1 target(s). 40 file(s) left as they were.`).

**Start a project.** `metaobjects init` writes `metaobjects.config.yaml` (one `app` target
with no generators) and an empty, loadable `metaobjects/meta.app.yaml`, and reports what it
wrote. It never overwrites a file it finds; it says it kept it. `metaobjects init --with-docs`
also adds a `docs` target running `api-docs`; without the flag no documentation generator is
wired. Nothing writes docs until the config lists `api-docs`. It also writes `.metaobjects/config.json`
with the `api` block (a page size, `api.unknownFields: reject`, and `api.guard: required`), `verify.handEdits: "fail"`,
[`verify.requirements.levels: "required"`](../features/requirements.md#refusing-a-wrong-shape-levels-levelone-answered) and
`migrate.foreignKeyIndexes: true`, unless that file exists ([the `api` block](#page-size-undeclared-body-keys-and-guarded-routes-the-api-block)). It also writes the agent-context files: `.metaobjects/AGENTS.md`, the `metaobjects-*` skills and the import line in the root `AGENTS.md` and `CLAUDE.md` — an existing root file keeps its words and gains the import once; `--no-wire-root` leaves the root files alone. The "Model / metadata" link on
each api page is emitted only when `apiDocs.modelBaseUrl` is set (the Python port writes no
model page, so a relative link would be dead).

**Where routes mount.** `apiPrefix` at the top level of `metaobjects.config.yaml` (the same
key name as the TypeScript config, whose home is `metaobjects.config.ts`) sets the path the
generated FastAPI routers mount under and the api docs name. The default is `/api`, so
existing output is unchanged: `/api/authors`. `apiPrefix: /v1` gives `/v1/authors`;
`apiPrefix: ""` mounts at `/authors`. It must be `""` or start with `/`; a trailing `/` is
dropped. `gen` and `verify --codegen` read the same value.

**Strict load.** `metaobjects gen` loads leniently and warns about an unknown attribute.
`metaobjects gen --strict` uses the load `verify` uses (ADR-0023): an unknown attribute is an
error with `verify`'s message and a gen-specific hint (drop `--strict`), the exit code is non-zero, and no file is written.

**Owned copies.** When `gen` runs and an owned generator copy (`codegen/generators/`) is
identical to the shipped one, it prints one `note:` line on stderr naming it and
`metaobjects eject --undo`; the exit code is unchanged and a project with no owned copies pays
nothing. `metaobjects eject --undo` removes every owned copy whose file and companion runtime
modules are identical to the shipped ones (formatting is ignored); `--undo <name>...` removes
only those names, and a copy that differs is refused with exit 2, nothing removed, and the
`diff` command, unless `--force`. Names are validated before anything is deleted. A runtime
copy in `codegen/runtime/` goes only when it matches the package and no remaining owned
generator reads it. The config is never edited: `--undo` prints the entry to put back
(`replace codegen.generators.entity:entity_model with "entity"`). The Python port has no
`doctor` command; the `gen` notice and `metaobjects gen --list` (which marks each owned copy
`identical` or `DIFFERS`) are where stale or identical copies show.

### Reports

A concrete `object.report` whose read source is a `source.rdb` of `@kind: view` is served
like a keyless read-only projection. Four generators write one file each for a report `<R>`:
`entity` writes `<R>.py` (a Pydantic row model, one field per derived field),
`filter-allowlist` writes `<snake>_filter_allowlist.py`, `routes` writes `<snake>_router.py`
(`GET` list, `POST` answering 405, no `/{id}` route, and a repository Protocol with `list`
and `count` only, which you implement against the view), and `names` writes
`<snake>_names.py`. Every derived field with filter operators is filterable and sortable. A
row-model field that can be null is `T | None = None`; a measure with `@default`, and in a
`@spine` report a key or `@required` column of the spine entity, is the bare type
(`revenueOrZero: int` beside `revenueCents: int | None = None`). A
report with no view source generates only `<snake>_names.py`, with no view or column; an abstract
one generates nothing. The contract is in
[reporting](../features/reporting.md#how-a-report-is-served).

**Publishing a shared model.** The `shared-model` generator (FR-023) writes `<name>.metaobjects.json`
and `metaobjects.pkg.json` for a consumer's `deps sync`, byte-identical to the other ports' and gated
by `fixtures/shared-model-conformance/` (all 15 cases). Options on its `generators` entry: `name`,
`include` (required), `exclude`, `requirements`, `files` (relative to the project root; default every
metadata file of the project) and `version` (default: the nearest `pyproject.toml` or `package.json`
version, recorded as a declared input so bumping it regenerates). The engine is
`metaobjects.shared_model` (`build_shared_model`, `render_shared_model_files`); a selection that is
empty, not closed or needs non-core vocabulary raises `SharedModelError` and fails the run. See
[metadata-dependencies.md](../features/metadata-dependencies.md#publishing-a-dependency-sharedmodelfile).

**Report export.** Add the standalone `report-export` generator to a target and the served
report's list route answers `?format=csv|json|xml` ([contract](../features/api-contract.md#report-export)).
It writes one shared `report_export_writer.py` (standard library only: `csv` quoting by hand,
CRLF, the formula-injection guard, XML escaping through `xml.sax.saxutils`) holding the options
as constants (`EXPORT_MAX_ROWS`, `EXPORT_CSV_BOM`, `EXPORT_XML_NULLS`), and a `<snake>_export.py`
per report. The generator is wired by name: the `routes` generator emits the `format` branch
only when a generator named `report-export` is in the run (so an ejected copy keeps it on), and
without one the routers are unchanged. Options: `report_export_generator(max_rows=100000,
xml_nulls="empty", csv_bom=False)`. `xml_nulls` defaults to `"empty"` (an empty element), which
is what Python's own XML serializers write for `None`; `"nil"` writes `xsi:nil="true"` and
declares `xmlns:xsi` on the root. With `?format` set the export cap (`max_rows`,
`export_too_large`) governs; without it the list route's `report_max_rows` cap
(`report_too_large`) is unchanged. JSON export is the list route's body (the array, or
`{rows, total}` with `withCount=1`) through the same
`render_wire` and FastAPI encoder, so the `wire` setting applies. A column holding an array,
map or object is written as compact JSON text in CSV and XML. `routes` imports the request
helper `metaobjects.codegen.runtime.report_export` (an owned `routes` emits it under
`_runtime/` when export is wired).

### Declared operations — `service` and `service-routes`

A declared operation (`operation.command` or `operation.query` under an `api.operational`,
ADR-0066) is mounted by these two generators, the FastAPI counterpart of TypeScript's
`service-routes` and of the Java and Kotlin shells. Per metadata package with a declared
operation, `service` writes `<stem>_service.py` (`acme::notes` gives `notes_service.py`):
`NotesBodies[A]`, the `Protocol` you implement with one method per operation;
`NotesPolicy[A]` and `NOTES_PERMISSIONS`, when an operation asks a permission; and the
generated `NotesService[A]`, which asks the policy and then calls your body. `service-routes`
writes `notes_service_routes.py`, an `APIRouter` under `apiPrefix` that mounts each operation at
its `binding.rest` method and path (else GET for a query and POST for a command at the derived
path). Both need `entity` in the run, for the input and output models, and `service-routes`
needs `service`. Both are ejectable. The generated code holds the order of the checks and you
hold the bodies:

1. The route reads the input: the query string of a GET or DELETE, else the JSON body. A keyed
   operation's key comes from its path and replaces the input member that borrows it.
2. An undeclared key answers `400 {"error": "unknown_fields"}`; a failed constraint answers
   `400 {"error": "validation", "issues": [...]}`, every issue listed.
3. The service asks your policy (`allows(PermissionRequest)`) unless the operation is
   `@public`; a refusal answers `401 {"error": "unauthenticated"}` when there is no actor and
   `403 {"error": "forbidden"}` when an actor is present (ADR-0066 Amendment 1).
4. Your body runs. `ctx.refuse(code)` answers one of the operation's `@errors` as 409;
   `ctx.not_found()` answers 404. A command with no `@outputRef` answers 204.

```python
from generated.notes_service import NotesService
from generated import notes_service_routes as routes

service = NotesService(MyBodies(), MyPolicy())
app.include_router(routes.router)  # before the derived `routes` routers
app.dependency_overrides[routes.get_service] = lambda: service
app.dependency_overrides[routes.get_actor] = actor_from_request  # (request) -> actor | None
```

Include `<stem>_service_routes.router` before the derived `routes` routers: FastAPI answers with
the first route that fits, so `GET /notes/{id}` would otherwise capture an operation at
`/notes/<name>`. Inside the operations router the generator already declares a literal segment
before a path variable. An operation whose `snake_case` name is a Python keyword, equals
another operation's in its package, or equals a name the routes module defines (`router`,
`get_service`, `get_actor`) is refused at generation.

`BodyContext`, `PermissionRequest` and `ServiceRefusal` come from
`metaobjects.codegen.runtime.service_runtime`, standard library only; an owned copy emits that
module into the generated `_runtime/` package with the router's.

**What is not there yet.** The Python port has no service layer: no row loaded under a lock, no
state check, no guarded update. So a keyed body gets the key (`ctx.key`) and reads its own row,
the policy is asked before that read (a key that names no row answers 403 to an actor without
the permission, where TypeScript answers 404), and an operation with `@transitions`, or a command
answering its target's row, is refused at generation with the follow-up named. Derived CRUD stays
on `routes`. When the service layer lands it sits under `NotesService`: the bodies and policy
signatures stay, and `BodyContext` and `PermissionRequest` gain the loaded row. Under
`rules.permissions.names: require` an operation that declares no `@permission` and is not
`@public` is refused at generation, naming the permission it would derive. Gated by the
api-contract `operations/` sub-corpus in the generated lane, both output layouts
(`tests/integration/test_api_contract_operations.py`).

### The business-rules names — `rules-names`

`rules-names` is ADR-0067's layer 0 for the [business rules](../features/business-rules.md)
vocabulary. Like `names` it runs only when a target lists it, and it writes nothing for a model that
declares no lifecycle and no operation. For one that does it writes modules of `Final` constants, in
the package of the node each is about:

- `<api>_operations.py` per `api.operational`: `SHIPPING_API_FULL_NAME`, and per operation
  `SHIPPING_PRICE_CHECK_NAME`, `SHIPPING_PRICE_CHECK_PERMISSION` (absent when `@public`) and a
  `SHIPPING_BOOK_PICKUP_ERROR_ALREADY_BOOKED` per `@errors` code;
- `<entity>_rules.py` per entity with a lifecycle: the `StrEnum` classes `ShipmentStatusState` and
  `ShipmentStatusTransition`, `SHIPMENT_STATUS_FIELD`, `_INITIAL`, `_TERMINAL_STATES`, and a
  `_<TRANSITION>_PERMISSION` per transition that derives a command;
- `<package>_rule_permissions.py` per package that asks a permission: every one, declared and
  derived;
- `<package>_rule_error_codes.py` per package: the codes the enforcing shell answers on its own, and
  every `@errors` code the package declares.

`names` writes the names of each `system.software` beside the object names. `<system>_jobs.py` holds
an entry per job with a `@schedule`, and `WAREHOUSE_JOB_NIGHTLY_EXPORT_FULL_NAME`, the job's address
in the model (`acme::shipping::Warehouse.nightlyExport`). `<system>_resources.py` holds
`WAREHOUSE_RESOURCE_DROPS_NAME`, `_KIND` (the subtype, such as `objectStore`) and `_FULL_NAME` per
resource.

Rename a node, and a module that imports its constant no longer imports. Two names that fold into
one constant are refused, naming both. A module never takes the name another object or an earlier
module has: the later one is left out with a warning.

### Taking one tier and not the rest

A target lists exactly the generators it runs, from the catalog (`--list` names all of
them). This is the answer for a project that wants
one tier without adopting the others — most often a **schema-only adopter** whose
tables come from `meta migrate` and whose application code is not generated at all,
but which still has physical table and column names hard-coded across its data
layer:

```yaml
targets:
  names:
    outDir: generated
    generators: [names]
```

It emits one `<entity>_names.py` per object and nothing else. Each carries `<ENTITY>_NAME`,
`<ENTITY>_FULL_NAME` and a `<ENTITY>_<FIELD>_FIELD` per field, and for an object a table holds
`<ENTITY>_SOURCE_PRIMARY_TABLE`, a `<ENTITY>_<FIELD>_COLUMN` per field (not a derived field of a table-read entity, which is no column of that table), a
`<ENTITY>_COLUMNS_BY_FIELD` map, and `<ENTITY>_SOURCE_PRIMARY_SCHEMA` when the
source declares a `@schema`. Declaring it alone
adopts the names tier without dragging a REST surface into a repo that does not want one.

**The column names come from the project's `naming` setting in `.metaobjects/config.json`**
(ADR-0058), the one `meta migrate`, the `ObjectManager` and every other port read. It
defaults to `snake_case`, what `meta migrate` creates, so on a schema it built a plain
`metaobjects gen` emits `PROGRAM_PRICE_CENTS_COLUMN = "price_cents"`. A database whose
columns are named exactly like the fields declares `"naming": { "columns": "literal" }`.
When `verify --codegen` finds the committed output was generated with another rule, it says
so rather than telling you to regenerate. (A field carrying an explicit `@column` is
unaffected either way.)

**`fastapi` and `pydantic` are consumer-installed, not transitive deps of
`metaobjects` itself** — the entity/router files this emits `import pydantic`
and `import fastapi`, so add them before importing the generated code. The
`pydantic` extra installs the 2.11 minimum (see [Install](#install) above):

```bash
pip install "metaobjects[pydantic]" fastapi
```

The entity-model generator emits one Pydantic **`BaseModel`** per entity (not
a `@dataclass`):

```python
# generated/Author.py
from pydantic import BaseModel, Field

class Author(BaseModel):
    id: int | None = None
    name: str = Field(max_length=200)               # required, max_length=200
    bio: str | None = Field(default=None, max_length=2000)
```

The router generator emits one FastAPI `APIRouter` per writable entity
(`source.rdb` with `@kind="table"`):

```python
# generated/acme/blog/author_router.py (excerpt)
router = APIRouter(prefix="/api/authors", tags=["authors"])

class AuthorRepository(Protocol):
    def list(
        self,
        limit: int,
        offset: int,
        sort: _SortClause | None,
        filters: list[FilterPredicate],
    ) -> list[Any]: ...
    def count(self, filters: list[FilterPredicate]) -> int: ...
    def find_by_id(self, id: int) -> Any | None: ...
    def create(self, dto: Any) -> Any: ...
    def update(self, id: int, dto: Any) -> Any | None: ...
    def delete(self, id: int) -> bool: ...

def get_repository() -> AuthorRepository:
    raise NotImplementedError("Override get_repository via FastAPI dependency_overrides")

@router.get("")  # list with ?limit / ?offset / ?sort / ?withCount=1
@router.get("/{author_id}")
@router.post("", status_code=status.HTTP_201_CREATED)
@router.patch("/{author_id}")
@router.put("/{author_id}")
@router.delete("/{author_id}", status_code=status.HTTP_204_NO_CONTENT)
```

The router conforms to the cross-port API contract
([`docs/features/api-contract.md`](../features/api-contract.md)):
`?withCount=1` returns `{"rows", "total"}`; `?sort=field:asc|desc` uses
a static per-entity allowlist (HTTP 400 envelope on unknown field); 404
envelope is `{"error": "not_found"}`. Filter operators (`eq` / `ne` / …) **do** ship —
a per-entity filter allowlist is generated and the router parses `filter[field][op]`
into typed predicates. Remaining gaps are listed in
[KNOWN_GAPS.md](https://github.com/metaobjectsdev/metaobjects/blob/main/server/python/src/metaobjects/codegen/KNOWN_GAPS.md); in short: the generated
router takes its key type from a single-field `identity.primary` (`uuid.UUID`, `str` or `int`; entities and projections with a composite key mount only collection routes and omit single-id `/{id}` and `/{id}/<relation>` routes with a module-docstring note), the router's request and response types are `dict[str, Any]` rather than
per-entity Pydantic models, and there is no stored-procedure callable generator (FR-015 ships in
TypeScript, C# and Kotlin only).

Wire the guarded router into your consumer FastAPI app (with `outputLayout: package` and `api.guard: "required"`, the `metaobjects init` defaults):

```python
from fastapi import FastAPI
from generated.acme.blog import author_router

app = FastAPI()
author_router.include(app, policy=my_policy, get_actor=get_actor)
app.dependency_overrides[author_router.get_repository] = lambda: author_store
```

The generated `get_repository` raises until you override it. Any object with the six
`AuthorRepository` methods above works — see `AuthorStore` over `ObjectManagerDb` in
[Quick start](#quick-start) for a runnable SQLite example. Serve the app with
`uvicorn app:app --reload`. (If you set `outputLayout: flat`, import from
`generated.author_router` instead; only projects configured with `api.guard: "open"` mount
directly with `app.include_router(author_router.router)`.)

### Output layout and name collisions

By default every generated module lands flat in the target's `outDir`. Set `outputLayout`
at the top level of `metaobjects.config.yaml` to place each module in the directory of its
metadata package instead:

```yaml
# metaobjects.config.yaml
metadata: metaobjects
outputLayout: package   # "flat" (the default) or "package"
```

`metaobjects init` writes `outputLayout: package` into a new project. Delete the line for the
flat layout. Any other value is refused. Embedding the generators in code uses the matching
`GenConfig(output_layout="package")`.

With the package layout, `acme::blog::Author` is generated as `generated/acme/blog/Author.py`,
and an object with no package stays at the root of `outDir`. Each directory gets an
`@generated` `__init__.py` (when `emit_package_init` is on). Imports between generated modules
become relative: from `acme/blog` to `acme/beta` is `from ..beta.Note import Note`, and a
module shared by all packages, such as the generated enums, is `from ...enums import ...`. The
orphan sweep removes a subdirectory when it empties it. The flat layout is unchanged byte for
byte.

Two objects that would write one module into one directory are refused with
`ERR_NAME_COLLISION`. The message names both nodes, for example `"acme::alpha::Note" and
"acme::beta::Note" both generate "Note" in the generated package directory "."`. A value
object is never renamed to avoid the clash. The remedy is the package layout, which gives
each its own directory, or renaming one of them.

### `@provided` enums and value objects (`providedEnumPackages` / `providedEnumNamespace`)

A package-level abstract `field.enum` or concrete `object.value` marked `@provided: true` is your
own Python type: MetaObjects writes no module or class for it, and every generated reference
(entity models, arrays, maps, nested value objects, projections, prompt payloads, extractors, and
service contracts) imports your class from the module configured for its declaring metadata
package. Configure the mapping at the top level of `metaobjects.config.yaml` (or on `GenConfig`
via `provided_enum_packages` / `provided_enum_namespace`):

```yaml
# metaobjects.config.yaml
metadata: metaobjects
providedEnumPackages:
  "acme::common": my_app.domain.money
  "acme::geo": my_app.domain.address
# Fallback module when a declaring package is not listed above:
# providedEnumNamespace: my_app.domain
```

`providedEnumPackages` is checked first and `providedEnumNamespace` is the fallback. If neither
resolves a `@provided` type's declaring package, generation stops and names both the type and its
package.

**What your Python class must provide.** Export either a standard-library `@dataclass` or a plain
Pydantic `BaseModel` under the declared short name with typed attributes matching the model's
field names (keyword construction and attribute access; no `Field(...)` constraints and no
MetaObjects imports needed). Generated model classes name a field Python cannot use as an attribute
(a keyword such as `from`, or a leading underscore such as `_links`) with a trailing underscore
(`from_`, `links_`) and keep the JSON name as the wire alias. The generated `@provided` validator
reads each field under that safe attribute name first (`getattr(v, "from_")`) and falls back to
the declared name (`getattr(v, "from", None)`), so a hand-written class satisfies it under either
naming. Model validation still runs on the `@provided` value object's fields via
Pydantic `@field_validator` / `AfterValidator` helpers. See [Field types — Externally provided value objects](../features/field-types.md#externally-provided-value-objects-provided)
for the cross-language guide.

### REST collection segments and reverse finders

A route is mounted at `<apiPrefix>/<segment>`. With nothing configured the segment is the
object name in snake_case, then pluralized (`PostCategory` -> `post_categories`). Two things
change it:

- `@collectionName` on the object, for example `@collectionName: PDFBoxes` serves
  `/pdf_boxes`.
- `naming.collections` in `.metaobjects/config.json`, the name of a pluralizer: `standard`,
  `none` (keep the object name), or one registered with `register_pluralizer`.

A declared name wins over the pluralizer. Either one is snake_cased with an acronym-aware
split, so `FAQs` becomes `faqs`, not `fa_qs`. The router, the API docs, the M:N routes and the
collision check all read one function, `collection_segment`. The same name also gives the
reverse finders: `@collectionName: CaseHistory` on an object turns
`find_<plural>_by_<fk>` into `find_case_history_by_<fk>` (and `..._in`). A reference whose
`@fields` names a member of a flattened value object (`address.countryId`) takes that member's
flat key in `<fk>`, so the finder is `find_plans_by_address_country`, as TypeScript names it. A
project that sets neither keeps every route and finder name it has today. The shared cases are in
`fixtures/naming-conformance/collection-segments.json`.

### Page size, undeclared body keys and guarded routes: the `api` block

The routers read the `api` block of `.metaobjects/config.json` from the loaded root:

```json
{ "api": { "pagination": { "defaultLimit": 50, "maxLimit": 1000 }, "unknownFields": "reject", "guard": "required" } }
```

What each setting answers, and the default with no block (50 rows, ceiling 1000), are in
[api-contract](../features/api-contract.md) ([page size](../features/api-contract.md#sort--pagination), [unknown fields](../features/api-contract.md#unknown-request-fields-apiunknownfields)).
Python-specific: the unknown-key check is `unknown_body_keys` in
`metaobjects.codegen.runtime.constraint_errors`, run before validation.

### Which fields a list sorts on

By default a generated list accepts `?sort=` on every scalar field that is not a credential, marked
or not. To limit sorting to the fields the metadata marks sortable (`@sortable: true`, or
`@filterable: true` with no `@sortable`), set `sort: declared` on the `routes` generator in
`metaobjects.config.yaml` (or pass `sort="declared"` to `router_generator(...)`):

```yaml
generators:
  - entity
  - filter-allowlist
  - name: routes
    options:
      sort: declared
```

Any other field then answers `400 {"error": "invalid_sort"}`. This narrows entities, projections
and single-table hierarchies; a view-backed `object.report` continues to sort on every derived
field that has filter operators. See
[keeping-lists-small.md](../features/keeping-lists-small.md#limit-sorting-to-marked-fields).

**Guarded derived CRUD routes (`api.guard: required`).** Under `api.guard: required` (ADR-0066
Amendment 1, what `metaobjects init` writes for a new project):

- `service` emits `<Stem>Policy[A]` and `<STEM>_PERMISSIONS` for every metadata package with
  routed objects, even when that package declares no operations (combining operation and derived
  CRUD permissions when it does). `routes` requires `service` in the same run and refuses
  generation naming it otherwise.
- Every generated router exposes `include(app, *, policy, get_actor)` with both keyword
  arguments required — omitting either (or passing `None`) raises `TypeError` at import:

```python
from generated.catalog_service import CatalogPolicy
from generated import item_router

item_router.include(app, policy=my_policy, get_actor=actor_from_request)
app.dependency_overrides[item_router.get_repository] = lambda: item_repo
```

- Every derived CRUD verb asks `policy.allows(PermissionRequest(permission, actor))` with no
  row (`key=None, input=None`), answering `401 {"error": "unauthenticated"}` when `actor` is
  `None` and `403 {"error": "forbidden"}` when an actor is refused. `PUT` asks `update`, M:N
  traversals ask the target entity's `list`, projections and view-backed reports ask under their
  own names (with write verbs staying `405 {"error": "method_not_allowed"}` before any
  permission check), and TPH subtypes ask under their own concrete names.
- When `api.guard` is absent in `.metaobjects/config.json`, existing projects keep unguarded
  routes and `metaobjects verify` emits the non-failing advisory `WARN_ROUTES_UNGUARDED`
  whenever `routes` or `service-routes` is wired. Set `"api": {"guard": "open"}` to silence the
  advisory deliberately. Gated by the api-contract `guarded/` sub-corpus in both output layouts
  (`tests/integration/test_api_contract_guarded.py`).
- With `tenancy` set in `.metaobjects/config.json`, every generator that writes routes or services refuses to run: this port
  does not scope generated data access to a tenant yet ([tenant scoping](../features/tenancy.md#other-languages)).
- An `object.entity` with `@appendOnly: true` (inherited via `extends`, ADR-0074) keeps its read
  and create paths; its update model, update, delete and lifecycle transitions are left out,
  `PATCH`, `PUT` and `DELETE` answer `405 {"error": "method_not_allowed"}`, and `ObjectManager`
  refuses update and delete at runtime ([append-only objects](../features/audit.md#append-only-objects)).
  A `.metaobjects/config.json` with an `appendOnly` key is refused with an error naming `@appendOnly`.
- With `api.rowCheck: "on"` in the same file, the same generators refuse: this port does not ask the policy about
  the loaded row yet ([row check](../features/api-contract.md#one-record-at-a-time-apirowcheck-adr-0073)).

### Decimals and null members on the wire

What the generated routers write is the project setting `wire` in `.metaobjects/config.json`
([api-contract.md, "The wire setting"](../features/api-contract.md#the-wire-setting)). With no
setting, a decimal is written the way Pydantic writes a `Decimal`, `str(value)`, which keeps its
scale (`"12.50"`, `"1E-7"`). A value object is written as the runtime holds it: a member stored
as `null` is `null`, and a member the stored value lacks is absent. `"wire": { "decimals":
"string" }` writes the canonical string of ADR-0019 Amendment 1 (`"12.5"`, zero `"0"`).
`"nullMembers": "emit"` writes every declared member, `null` when unset, and `"omit"` leaves a
null member out. Both reach arrays and maps of value objects, and nested ones. A top-level null
field is always `null`. On SQLite a decimal is read back without its scale, so `native` writes
`"12.5"` there.

Input is the same in every mode. It may be a string or a number, is read exactly, and is
`400 validation` when it has more fraction digits than `@scale` or more integer digits than
`@precision - @scale` (no `@scale` beside `@precision` means 0). A filter operand compares
exactly; a bad one is `400 invalid_filter_value`. On SQLite a decimal is read at 15 significant
digits. Every port runs the shared vectors in `fixtures/decimal-wire/`.

Generated routers import `metaobjects.codegen.runtime.decimal_wire` (`parse_decimal`,
`parse_decimal_operand`, `check_decimal_range`, `render_wire`) and pass each decimal field's
declared limits. Each router writes its responses through `render_wire(value, _WIRE)`, where
`_WIRE` is the setting it was generated with. A malformed or non-object JSON body is
`400 validation`. `metaobjects verify` names the `wire` block that reproduces committed output
generated under another setting.

### Call timers: the `timers` block

Off by default. Adding `"timers": { "generate": true }` to `.metaobjects/config.json` emits call
timers into generated FastAPI routers (`routes`), declared-operation services (`service`), and
`ObjectManager` / `ObjectManagerDb` persistence calls. Absent or `false` leaves generated code
byte-identical. Nothing about timers is metadata.

```json
{
  "timers": { "generate": true }
}
```

Timers live in `metaobjects.timers` (standard library only, no new dependency, no background
thread). Each `(name, kind)` pair keeps one fixed-size, thread- and async-safe record — calls,
failures, total, fastest, slowest and 100 logarithmic buckets for `p50_ms`, `p95_ms` and `p99_ms`
— capped at 10,000 distinct names per process with a single overflow row (`__other__` / `overflow`)
for any beyond the cap. A call that passes through multiple instrumented layers (for example a
generated FastAPI route calling `ObjectManagerDb`) is timed once at the outermost layer using a
`ContextVar` scope. A failing call (including a cancelled async call) is counted and its exception
passes through unchanged (`ServiceRefusal` and `HTTPException` with status under 500 are counted as
calls, not failures, in generated services and FastAPI routes); timer internals never cause a call to
fail. Reading via `get_timer_snapshot()` never resets counters.

Hand-written sync or async code can time any step in one line, whether `timers.generate` is on or
off:

```python
from metaobjects import timed

quote = timed("acme::shipping::Shipment", "priceCheck", lambda: price_order(order))
quote = await timed("acme::shipping::Shipment", "priceCheck", lambda: fetch_price(order))
```

Pass the full model name (`package::Entity`) so the row matches generated rows.

### Reading timings: the `timers` library

Opt into `"libraries": ["timers"]` in `.metaobjects/config.json` to add the `metaobjects::timers`
read surface (`TimerQuestion`, `TimerRow`, and `GET /timers` on `api.operational` `Timers` with
permission `timers.read`). It declares no tables and no new metadata words, and is independent of
`"timers": { "generate": true }` — it works with hand-written `timed()` calls alone.

Mount the FastAPI answering route with `timers_router` (or `mount_timers_route`) from
`metaobjects.timers_endpoint` (re-exported from `metaobjects`), passing the **name** of the
environment variable that holds a declared secret of the project:

```python
from fastapi import FastAPI
from metaobjects import timers_router

app = FastAPI()
app.include_router(timers_router("TIMERS_KEY", prefix="/api"))
```

When the environment variable named by `key_env` is unset or empty, `timers_router(...)` returns
an empty `APIRouter` so the address does not exist. When it is set, callers send
`Authorization: Bearer <key>`; a missing or wrong key is compared in constant time during route
matching and falls through to FastAPI's own 404 handler (byte-for-byte identical to any unknown
address), and no key is ever logged. `metaobjects.timers_endpoint` also exposes the
framework-neutral `create_timers_guard`, `parse_timer_question_from_query`, `query_timers`,
`negotiate_timers_format`, `format_timers_text`, `format_timers_json`, `format_timers_envelope`, and `evaluate_timers_request` helpers for custom
transports.

Five optional query filters narrow the answer — `includeZero` (default `false`), `slowerThanMs`
(95th percentile strictly above the threshold), `minCalls`, `changedSince` (ISO-8601 timestamp or
UTC `HH:MM`), and `top` (default `50`, ordered by share of total time descending). An unknown
filter or invalid value answers `400` (`invalid_filter_field` / `invalid_filter_value`). Reading
never resets counters. Compact text (`text/plain; charset=utf-8`) is the default; send
`Accept: application/json` for a `TimerRow[]` JSON array, or
`Accept: application/vnd.metaobjects.timers+json` for `{ "startedAt", "copyId", "rows": [...] }`
(UTC process start to the second, process copy id, and the same rows).

### `<entity>_names.py` — the names, as constants

The `names` generator is opt-in — list `names` in a target's `generators` in
`metaobjects.config.yaml` (`metaobjects gen --list` names the whole catalog). Listing a generator is not
owning it: to change what `names` emits, `metaobjects eject names` copies its source
into `codegen/generators/` ([Own your codegen → Python](../features/own-your-codegen.md#python-metaobjects-eject)).
When listed, a project gets `<entity>_names.py`. The module
mirrors the metadata that declared it: every node it describes — the object,
each `source.rdb` child, each `identity.*` and `index.*` child — carries its
own `_TYPE`, `_SUB_TYPE` and `_NAME`, and a source's physical name sits under
the member named for **what kind of database object it is**:

```python
# generated/subscriber_names.py (excerpt)
SUBSCRIBER_TYPE: Final[str] = "object"
SUBSCRIBER_SUB_TYPE: Final[str] = "entity"
# Short name: unique inside its package; what the object manager takes.
SUBSCRIBER_NAME: Final[str] = "Subscriber"          # the OBJECT's name, not the table's
# Full name: package and name, unique in the whole model; what timers, logs and loader lookups take.
SUBSCRIBER_FULL_NAME: Final[str] = "acme::Subscriber"

SUBSCRIBER_SOURCE_PRIMARY_TYPE: Final[str] = "source"
SUBSCRIBER_SOURCE_PRIMARY_SUB_TYPE: Final[str] = "rdb"
SUBSCRIBER_SOURCE_PRIMARY_KIND: Final[str] = "table"
SUBSCRIBER_SOURCE_PRIMARY_TABLE: Final[str] = "subscribers"

SUBSCRIBER_CREATED_AT_FIELD: Final[str] = "createdAt"
SUBSCRIBER_CREATED_AT_COLUMN: Final[str] = "created_at"

SUBSCRIBER_IDENTITY_PRIMARY_TYPE: Final[str] = "identity"
SUBSCRIBER_IDENTITY_PRIMARY_SUB_TYPE: Final[str] = "primary"
SUBSCRIBER_IDENTITY_PRIMARY_NAME: Final[str] = "primary"

SUBSCRIBER_COLUMNS_BY_FIELD: Final[dict[str, str]] = {
    "createdAt": SUBSCRIBER_CREATED_AT_COLUMN,
}
```

| member | means |
|---|---|
| `<E>_TYPE` / `<E>_SUB_TYPE` | the metamodel type of the object — `object.entity`, `object.projection`, … |
| `<E>_NAME` | the **object's** metamodel name, unique inside its package |
| `<E>_FULL_NAME` | the object's package and name, unique in the whole model: what timers, logs and loader lookups take |
| `<E>_SOURCE_<ROLE>_*` | one `source.rdb` child, keyed by its `@role` (`PRIMARY` \| `REPLICA`) |
| `<E>_SOURCE_<ROLE>_KIND` | the source's `@kind` — `table`, `view`, `materializedView`, `storedProc`, `tableFunction` |
| `<E>_SOURCE_<ROLE>_TABLE` / `_VIEW` / `_PROC` / … | the physical name, under the member for that `kind` |
| `<E>_SOURCE_<ROLE>_SCHEMA` | the DB schema, emitted only when one is declared |
| `<E>_<FIELD>_FIELD` | the **logical** name — the field as your code and the wire call it |
| `<E>_<FIELD>_COLUMN` | the **physical** column — `@column` if declared, else the name through the project's `naming.columns` rule |
| `<E>_IDENTITY_<NAME>_*` / `<E>_INDEX_<NAME>_*` | one `identity.*` / `index.*` child, keyed by its metamodel name |
| `…_INDEX` | the index name — on `identity.secondary` and `index.lookup` only. It holds the declared name; on Postgres `meta migrate` creates a name over 63 bytes as its first 63 bytes ([stored names](../features/migrations-and-drift.md#schema-conventions-names-for-objects-no-code-addresses)) |

**An object with no table has names too.** A value object, and a projection or report with no
source, gets `_TYPE`, `_SUB_TYPE`, `_NAME`, `_FULL_NAME` and one `<E>_<FIELD>_FIELD` per field, and
nothing about a table or a column. An abstract object gets a module only when it has its own
table or a stored object extends it. A new file never takes a name another object's file already has: that object is skipped with
a warning naming it.
Upgrading to 1.4.1 adds files: a project that already lists the generator gets one for each
value object, and for each projection and report with no source, on its next `gen`. An ejected copy from before 1.4.1
writes none until you eject it again.

**Why the physical name is not just `<E>_NAME`.** One member cannot hold a
table, a view and a stored procedure and still mean something. In a single run
it used to:

```
LEDGER_NAME          = "TBL_LDG_ENTRY"    KIND: "table"
CUSTOMERSUMMARY_NAME = "V_CUST_ROLLUP"    KIND: "view"
PROCOUT_NAME         = "SP_CUST_ROLLUP"   KIND: "storedProc"
```

A reader had to consult `<E>_KIND` to find out what they were holding, and in
none of the three did `<E>_NAME` hold the object's own name.

**A write-through entity has two physical names, and both have a home.** It
writes to a table and reads through a replica view; keying sources by role is
what gives the view a slot:

```python
LEDGER_SOURCE_PRIMARY_KIND: Final[str] = "table"
LEDGER_SOURCE_PRIMARY_TABLE: Final[str] = "tbl_ldg_entry"
LEDGER_SOURCE_REPLICA_KIND: Final[str] = "view"
LEDGER_SOURCE_REPLICA_VIEW: Final[str] = "v_ldg_entry_ro"
```

**The type segment (`SOURCE` / `IDENTITY` / `INDEX`) is load-bearing, and
fields are the one exception.** A field's subtype does not change what
`_COLUMN` denotes, while an object's decides table-vs-view and an identity's
decides unique-vs-not (ADR-0040 put uniqueness in the type). It is also what
keeps the members apart at all: `identity.primary` defaults its name to
`primary`, so an unnamed primary key and a `@role: primary` source would both
want `<E>_PRIMARY_*` — as the excerpt above shows, that is the common case,
not a corner one.

**`READ_ONLY` is not carried.** It was a derivation over `@kind`, not something
anyone declared, and nothing in any port read it. Ask
`<E>_SOURCE_<ROLE>_KIND` — that is what the author actually wrote.

**It follows `extends`, so a constant you do not find in a module is imported
from its parent's.** Python has no static inheritance, so an artifact whose
object extends another re-exports the inherited constants by REFERENCE:

```python
# generated/coupon_auth_names.py (excerpt)
from .auth_names import (
    AUTH_ID_COLUMN, AUTH_ID_FIELD, AUTH_IDENTITY_PK_NAME,
    AUTH_SOURCE_PRIMARY_KIND, AUTH_SOURCE_PRIMARY_TABLE,
)

COUPONAUTH_NAME: Final[str] = "CouponAuth"            # its own name, always
COUPONAUTH_FULL_NAME: Final[str] = "acme::CouponAuth"
COUPONAUTH_SOURCE_PRIMARY_TABLE: Final[str] = AUTH_SOURCE_PRIMARY_TABLE  # SHARED, spelled once
COUPONAUTH_ID_COLUMN: Final[str] = AUTH_ID_COLUMN
COUPONAUTH_COUPON_AMOUNT_COLUMN: Final[str] = "coupon_cents"
```

Two forms, and which one you get is structural. An object with its OWN source
declares its own `_SOURCE_<ROLE>_*` constants; one that INHERITS its source — a
TPH subtype sharing its base's single table — takes them from the base module.
Either way each object keeps its own `_NAME`/`_FULL_NAME`/`_TYPE`/`_SUB_TYPE`, which is what
a single-table hierarchy legitimately has two of. An abstract base a persisted
entity extends gets a module of its own carrying the columns and keys it
declares and **no `_SOURCE_*` at all** — it has no table, and must never
acquire one. `_COLUMNS_BY_FIELD` stays complete in every module, inherited
entries included.

**Prefer a typed handle where one exists.** If the ORM gives you a
type-checked object for the same thing, use that. Replacing it with a string
constant trades an error the compiler catches for one the database raises at
runtime. These constants are for the places with no typed handle: raw SQL, a
migration script, a log line, an external system's column mapping.

**In Python, that limit is never live advice — there is no typed handle to
prefer, anywhere.** Python's models, create/patch shapes, router and filter
allowlists all key by `field.name`; none of them names a physical column.
Unlike TypeScript (Drizzle column objects) or C#/Kotlin (EF properties /
Exposed `Column` objects), no generated Python object has an attribute bound
to a physical column. A hand-written `ObjectManager` query, a raw SQL string,
or a non-MetaObjects persistence layer (SQLAlchemy Core, `psycopg`) has
exactly one alternative to respelling `"created_at"` as a literal: importing
`SUBSCRIBER_CREATED_AT_COLUMN`. That is precisely why this generator ships on
by default here, unlike the JVM ports where it is opt-in — it fills a gap
every other Python generated artifact leaves completely open, rather than
adding a convenience alongside an existing typed one.

The constants resolve through the **same column rule** the `ObjectManager` uses, because
both read it from the loaded metadata, which carries the project's `naming` setting: the
constant a consumer imports always names the column a row actually lands in. `metaobjects
verify --codegen` reads the same setting, so its regen resolves the same column strings `gen`
did.

### Requirement tests

Declare what the software must do as `requirement.*` nodes and `metaobjects verify` checks
them on every run: it prints the ledger summary, and an error (a dangling reference on a
live requirement, a link above the floor, a live policy applied to nothing) exits non-zero.
`--require-implementers` (or `META_REQUIRE_IMPLEMENTERS=1`) also fails the run on a live
functional requirement that nothing implements; once the ledger is clean, put it in the
project's verify script or pre-push hook. Those checks are core and are not
ejectable. A model with no requirement gets at most the absent-ledger advisory
(`WARN_REQUIREMENT_LEDGER_EMPTY`), which never fails the run. Metadata that does not load is
different: `verify` prints the load errors and exits non-zero, also when no drift gate ran and so
none loaded it.

The `requirement-tests` generator is the other half. It is a reference helper and a
recommended approach, not a contract: `metaobjects eject requirement-tests` copies it, with
its default renderer, to `codegen/generators/requirement_tests.py`, wired as
`codegen.generators.requirement_tests:requirement_tests_generator`.

```yaml
# metaobjects.config.yaml
targets:
  tests:
    outDir: tests/generated
    generators: [requirement-tests]
requirementTests:                               # every key optional
  witnessModule: tests.requirement_witnesses    # the default
  grain: concern                                # or: member
  filter: codegen.requirement_hooks:include     # module:symbol, relative to this file's directory
  renderer: codegen.requirement_hooks:render    # module:symbol
  warnUncovered: true                           # the default
```

It writes `requirements/test_<pkgKey>_requirements.py` under the target's `outDir`, one
file per metamodel package, rewritten whole on every run. Each test looks up a **witness**:
a function named by the test's witness key, in the witness module. A `live` or `partial`
requirement with no witness fails, naming the function to write; a `planned` or `retired`
one is skipped and never looks one up.

```python
# tests/requirement_witnesses.py
def req_acme_shop_Orders_Recorded__object_entity():
    order = place_order()
    assert find_order_row(order.id) is not None
```

A missing witness module is "no witness". A witness module that exists and fails to import
raises its own error. There is no compile step, so a witness whose requirement is retired
or deleted is simply never called again: nothing reports it, and you delete it by hand.

| Key | Meaning |
|---|---|
| `witnessModule` | The dotted module the witnesses live in. |
| `grain` | `concern` (default): one test per distinct `<type>.<subType>` a requirement claims. `member`: one per distinct `implementedBy` reference that resolves. Anything else is a config error. |
| `filter` | A function taking the requirement view and returning a bool. It **replaces** the default of functional requirements at L4 and L5. The view has `sub_type`, `level` (`None` when the requirement declares none), `status`, `path`, `package` and `implemented_by_types`. |
| `renderer` | A function taking a `RequirementTestArgs` and returning a `RenderedTest(imports, source)` to replace the text of one test, or `None` to keep the default. Import both types from `metaobjects.codegen.requirement_hooks`, never from an ejected copy of the generator. |
| `warnUncovered` | `true` (default): one warning naming up to five requirements the filter left out. |

With no `requirementTests` block the generator runs with its defaults. A `filter` or `renderer` whose module raises on
import is reported with the real cause. Both hooks, like a `providers` entry, are found
relative to the config file's directory, with no `PYTHONPATH=`. They differ in how they are
imported: a provider is imported with plain `importlib`, and a hook goes through the resolver
an owned generator is imported with, which loads the project's own copy of a module when
another copy is already cached and refuses a project package or module whose top-level name
is a standard-library module name (`types`, `json`): rename it. `metaobjects verify` goes
out of sync when a claim changes, because each test carries a digest of its requirement. A
package that loses its last requirement loses its file: `verify` lists it as `extra:`, and a
full `gen` deletes it (an edited one is refused by name), as for any generated file. The model and the other ports' spelling are in
[Generated requirement tests and witnesses](../features/requirements.md#generated-requirement-tests-and-witnesses).

### Declarative template-codegen (`templateSpec`)

Beyond the built-in Pydantic/FastAPI suite, `metaobjects gen` runs **declarative Mustache
template generators** from a JSON template-spec — the cross-port contract shared with the
C# port (see
[`docs/features/codegen-concepts.md`](../features/codegen-concepts.md#declarative-template-scopes)
and the neutral data dict in
[`docs/features/codegen-data-shapes.md`](../features/codegen-data-shapes.md)). The spec is
declared on the target its output belongs in, like any other entry:

```yaml
# metaobjects.config.yaml
targets:
  docs:
    outDir: generated
    generators: []                       # the spec's generators run after these
    templateSpec: template-spec.json     # relative to this file
```

```jsonc
// template-spec.json — the cross-port shape
{ "generators": [
    { "name": "entity-doc",
      "scope": "perEntity",            // perEntity | perPackage | perModel
      "outputPattern": "{package}/{Name}.md",
      "template": "entity-doc",          // resolved under --templates
      "format": "markdown" }            // optional; a registered escaper format
]}
```

Both commands read the target's `templateSpec` so the gate regenerates what `gen` wrote:

```bash
metaobjects gen --templates ./templates
metaobjects verify --codegen --prompts ./templates
```

(`gen` spells the templates dir `--templates`; on `verify` that name is the *subverb*, so
the directory flag there is `--prompts`, with `--templates-root` its deprecated alias.)

The `--template-spec` flag and the 1.0 discovery of `<projectRoot>/template-spec.json` are
not read: a spec is part of the list only where a target declares it, so `gen` and
`verify --codegen` always agree about it. A project-root `template-spec.json` that no target
declares fails both before anything is written, with a line that starts
`metaobjects gen: found 1.0 template-spec configuration (`.

Each spec entry derives the neutral template data dict for its scope and names
each file via the `outputPattern` placeholders (`{name}`, `{Name}`, `{package}`).
The named generators run after the target's `generators`, into the same `outDir`, and
`--generators <name>` narrows to them by their spec `name` like any declared entry. They
are gated byte-identical against the shared `fixtures/template-codegen-conformance/`
corpus. Output is format-agnostic (text/markdown/csv/json/xml/html), so the template-spec
pass emits no `__init__.py` into its tree. A `target` field inside the spec is rejected (the
spec's target is the one that declares it). The write path decides from the committed hash
manifest, not the `@generated` header, so the template need not emit one (see
[codegen-concepts](../features/codegen-concepts.md#7-safety-never-clobbering-hand-edits)).

### Universal browser-client hookup (React / Angular 18)

The router conforms to the same URL grammar as every other backend port,
so the universal browser client — React/TanStack today, Angular 18 once
FR-008 §2.5 lands — works against a FastAPI backend with no FastAPI-
specific client code. The same generated TanStack hooks (or Angular
services) that talk to a TS Fastify, Java Spring, Kotlin Ktor, or C#
ASP.NET backend will talk to this FastAPI router; the only consumer
wiring is the `EntityFetcher` base URL + auth.

## Use

The loader API is symmetric with the other ports in shape — `from_directory` /
`from_uris` / `from_string` factories returning a `LoadResult`, navigation
methods on its `.root` and child nodes. `MetaDataLoader` is re-exported at the
**top-level** `metaobjects` package (not `metaobjects.loader`); navigate the
tree with `.children()` and the resolving `get_meta_attr(name)` (own +
inherited via `extends` — see ADR-0039):

```python
from metaobjects import MetaDataLoader

result = MetaDataLoader.from_directory("./metaobjects")
author = result.root.children()[0]
name_field = [f for f in author.children() if f.name == "name"][0]
print(name_field.get_meta_attr("maxLength"))   # -> 200
```

To ask which package a node is in, call `effective_package()`. The `package` attribute holds
only a package the node declares itself, so it is `None` on an object that inherits its
file's root package:

```python
author.package              # -> None (declared no package of its own)
author.effective_package()  # -> "myapp::library"
author.resolution_key()     # -> "myapp::library::Author"
```

A `::`-relative package (`"package": "::parts"`) is expanded when the file is parsed, against
that file's root package, so `package` on such a node is already the full
`beta::other::parts`.

### Runtime persistence (`ObjectManagerDb`)

`metaobjects.runtime.ObjectManagerDb` runs metadata-driven CRUD against any DB-API 2
connection (`SqliteDriver` over stdlib `sqlite3`, `PostgresDriver` over `pg8000` / `psycopg`,
or `MySqlDriver` over `PyMySQL`):

```python
import sqlite3
from metaobjects import load_directory
from metaobjects.runtime import ObjectManagerDb, SqliteDriver

conn = sqlite3.connect("blog.db", check_same_thread=False)
om = ObjectManagerDb(load_directory("metaobjects").root, SqliteDriver(conn))

saved = om.create("Author", {"name": "Ada Lovelace", "bio": "First programmer"})
rows = om.find_many("Author", {"name": {"eq": "Ada Lovelace"}})
```

See [Quick start](#quick-start) for wrapping `ObjectManagerDb` behind a generated FastAPI router.

### Int-backed enums in the runtime

A `field.enum` with `@intValueMap` (own or inherited from a shared abstract enum) is stored as its
declared integers while `ObjectManager` callers pass and receive member symbols. The codec in
`metaobjects.runtime.values` (called by `ObjectManagerDb`) encodes on every write and on filter operands, and decodes on
every read. On an `isArray: true` field it does this for each element, on every engine (see
[Int-backed enum arrays](../features/field-types.md#int-backed-enum-arrays)); a null element stays
a null element. An int that has no member raises `ValueError` on read, whether it is a scalar or an
array element. On SQLite and MySQL, which have no array type, the column is `TEXT` / `JSON` holding a
JSON array (`[5,0]`). This holds for every primitive array (strings, numbers, dates, uuids): each
element is written as the JSON form of what the scalar column binds and read back through the scalar
decode.

### Run-time validation

`run_validators` checks a data mapping against an entity's metadata, with no generated
code and no database. It is the Python port of TypeScript's `runValidators`: the same
rules, the same failure structure and the same message text.

```python
from metaobjects.runtime import run_validators

account = next(c for c in result.root.children() if c.name == "Account")
outcome = run_validators(account, {"name": "", "score": 101})
outcome.ok                                # -> False
[e.to_dict() for e in outcome.errors]
# [{"field": "name", "rule": "length", "message": "'name' must be at least 1 chars (got 0)",
#   "expected": {"min": 1}, "received": 0},
#  {"field": "score", "rule": "numeric", "message": "'score' must be at most 100 (got 101)",
#   "expected": {"max": 100}, "received": 101}]
```

It never raises. Every failure on every field is collected; a `required` or `type`
failure stops further checks on that one value only. The rules, by `rule` name:

| `rule` | Fires when |
|---|---|
| `required` | a `@required` field, a field with `validator.required`, or an assigned primary key (no `@generation: increment` or `uuid`) is absent or `None` |
| `type` | the value is not the field subtype's type; an array field is not a list; a value-object field is not a mapping; a `field.enum` value is not a member of `@values`; a `field.int`, `field.long` or `field.currency` value is a fraction, `NaN` or `Infinity`; a `field.date`, `field.time` or `field.timestamp` value is not a real date, time or timestamp. The message names the field |
| `length` | a string is longer than `min(@maxLength, validator.length @max)` or shorter than `validator.length @min`. A `@required` string has a floor of 1 unless a `@min` is authored |
| `regex` | a string does not fully match `validator.regex @pattern` |
| `numeric` | a number is outside `validator.numeric @min`/`@max` (inclusive) |
| `array` | an array's element count is outside `validator.array @min`/`@max` |
| `format` | a `field.uri` is not an absolute URI, or a `field.inet` is not an IPv4/IPv6 literal. `@lenient: true` opts out |

Keyword options: `partial=True` is update mode, where an absent key is untouched and
only present keys are checked. `store_filled=[...]` names fields the store fills on
insert, which are then exempt from `required` when absent. A field with a `@default` is
also exempt when absent. A value object is validated in full, and its failures are
labelled `field.member` or `field[i].member`.

`ObjectManager.validate(entity_name, data)` returns the same result for a loaded entity.
The `ObjectManager` write methods do not call it, so validate first when the data is
untrusted.

Three details follow JavaScript so that both runners report identical failures: string
length counts UTF-16 code units, a `bool` is not accepted as a number, and a number in a
message prints as JavaScript prints it (`2.0` as `2`, `1e-07` as `1e-7`).

## FR-004 — render

`render` takes a `RenderRequest` (only `payload` + `provider` are required; `ref`
defaults to `None`, `format` to `"text"`):

The provider resolves `ref` to a Mustache file under its root, so `lobby/welcome`
reads `prompts/lobby/welcome.mustache`:

```mustache
Welcome back, {{displayName}}. You have written {{postCount}} posts.
{{#posts}}- {{title}}
{{/posts}}
```

```python
from metaobjects.render import FilesystemProvider
from metaobjects.render.renderer import render, RenderRequest

out = render(RenderRequest(
    payload={
        "displayName": "Ada",
        "postCount": 12,
        "posts": [{"title": "Hello"}],
    },
    provider=FilesystemProvider("./prompts"),
    ref="lobby/welcome",
    format="xml",
))
```

`metaobjects.render.verify` drift-checks every `template.*` against its
`@payloadRef`. The Python renderer is conformance-gated to render byte-identical
output against the shared `fixtures/render-conformance/` corpus.

### Jinja templates

A body may also be a Jinja file (ADR-0061): `prompts/lobby/welcome.jinja` (or `.j2`,
`.jinja2`) in place of `welcome.mustache`, with the same `ref`. Install the extra,
`pip install "metaobjects[jinja]"`; jinja2 is imported only when a Jinja body is rendered
or checked. `FilesystemProvider` reads `.mustache` first, then the Jinja extensions, and
`render` and `metaobjects verify` take the engine from the file it found
(`engine_of(ref)`). An explicit `RenderRequest(engine="jinja")`, `verify(..., engine="jinja")`
or `InMemoryProvider(templates, engine="jinja")` names it directly.

```jinja
Welcome back, {{ displayName }}. You have written {{ postCount }} posts.
{% for p in posts %}- {{ p.title }}
{% endfor %}
```

`metaobjects verify` and the render-helper generator check a Jinja body against the payload
exactly as they check Mustache, walking the parsed template; `ERR_TEMPLATE_NOT_STATIC` marks
a reference they cannot settle without running it, and `ERR_TEMPLATE_SYNTAX` a body that does
not parse or that uses a filter or test the engine does not know. A render helper over a
Jinja body also passes the payload field tree to `render`, so the check runs again at runtime.
The output matches the TypeScript port (nunjucks) on the shared `fixtures/jinja-render-conformance/` corpus; the findings match on
`fixtures/jinja-verify-conformance/`. The engine differences outside that corpus are listed in
`docs/features/templates-and-payloads.md`.

## FR-006 — output parsing

A template declares no payload type of its own (ADR-0056). Its request and response
types ARE the value objects' own Pydantic models, which the `entity` generator emits once
each as `<Name>.py`. So the prompt+parse story is two generators:

- `entity` emits one Pydantic v2 `BaseModel` per value object — and per sourceless
  `object.projection` — including every `@payloadRef` and `@responseRef` target and every
  value object nested in them (`field.object @objectRef`). A value object is never
  renamed. Two with the same short name need the package layout (see "Output layout and
  name collisions"): `acme::alpha::Note` and `acme::beta::Note` each emit `Note.py` into
  their own directory, and a module that uses both imports them under local aliases such as
  `Note as AcmeAlphaNote`.
- `output_parser_generator` emits one `<template_name>_response_parser.py` per
  responding `template.prompt` (one declaring `@responseRef`, ADR-0052). It imports the
  `@responseRef` value object's model from its `<Name>.py`. `template.output` gets no
  parser at all — it renders outbound.

**Own a generator.** Every generator is a reference helper you can copy and change:
`metaobjects eject <name>` copies it into `codegen/generators/`, and you wire the copy as
`module:symbol` in place of its name. A project package or module whose top-level name is a
standard-library module name (`types`, `json`) is refused there with an error naming it:
rename it. See
[Own your codegen → Python](../features/own-your-codegen.md#python-metaobjects-eject).

Every generator `metaobjects gen --list` shows is ejectable except `template`, the Mustache
primitive, which has no emit logic of its own to own. An ejected generator comes with the
emitters it writes its output through (the shared-enum and M:N writers, the prompt tier's
field mapping, extract delegate, extract schema and format-spec writers), copied into
`codegen/runtime/` and read from there, so the copy owns the code that writes the file and
not a shell around the package's. The naming and type-mapping tables, the model walks and
the generator base stay in the package as the engine. `metaobjects eject api-docs` does the
same for the api reference: the copy replaces `api-docs` in the `generators` of the target
that writes the docs, like any other owned copy.

Ejecting `routes` also hands over the helper runtime the generated routers call:
`filter_parser` and `constraint_errors` are copied into `codegen/runtime/`, and the owned
generator emits them into the generated package as `_runtime/` and imports them from
there (`from ._runtime.filter_parser import ...`). Fix a helper bug by editing
`codegen/runtime/<module>.py` and running `metaobjects gen`, with no upstream release
involved. `verify --codegen` never treats `codegen/runtime/` as drift. It does report a
`_runtime/` copy that is older than its source, as it would any stale generated file. The
core stays a package import in every output: the loader, registry, `render`, `extract`
and `ObjectManager`. A project that has not ejected `routes` keeps importing
`metaobjects.codegen.runtime`. The steps for pulling an upstream fix into your copy are in
[Own your codegen → The runtime your generated code imports comes with it](../features/own-your-codegen.md#the-runtime-your-generated-code-imports-comes-with-it).

Every template-tier generator that imports a model (`output-parser`, `extractor`,
`render-helper`) needs `entity` in the same run: `metaobjects gen --list` marks them
`(requires: entity)`, and `gen` warns when a target lists one without `entity`.

`render-helper` additionally needs an on-disk template root for its build-time drift
gate, and takes it from **`--templates <dir>`** — the same flag a target's `templateSpec`
resolves its template refs under. Pass it whenever a target lists `render-helper`:

```yaml
# metaobjects.config.yaml
targets:
  app:
    outDir: src/app/generated
    generators: [entity, render-helper]
```

```bash
metaobjects gen --templates prompts
```

Omit it and the root is `prompts/` when that directory exists, else `templates/` — the
same rule `dotnet meta` uses, and `prompts` is the name the Node CLI has always used.

Until 1.0.5 that flag did not reach the generator: the registry factory took no
arguments and hardcoded `template_root="templates"`, so the drift gate read a directory
the caller had never named and the generator could not be aimed at a project whose
bodies live anywhere else. On `verify --codegen` the directory is `--prompts`
(`--templates-root` is its deprecated alias; there `--templates` is the boolean
prompt-drift subverb), and it MUST name the same root `gen` used — otherwise verify
regenerates `render-helper` against a different directory and reports the committed
helpers as stale.

Pythonic single-API throw-only convention — Pydantic raises `ValidationError`
on bad input; callers wrap in `try/except` per their own error policy (matches
the pydantic / Instructor / FastAPI / LangChain norm; a Result-style wrapper
would be un-Pythonic).

```python
# generated/NpcReply.py — emitted by the entity generator
from enum import Enum
from typing import Literal

from pydantic import BaseModel


class NpcReplyRoleEnum(str, Enum):
    MERCHANT = "merchant"
    GUARD = "guard"
    ELDER = "elder"


class NpcReply(BaseModel):
    name: str
    level: int
    role: Literal["merchant", "guard", "elder"]
```

```python
# generated/npc_response_response_parser.py
from .NpcReply import NpcReply


def parse_npc_response(text: str) -> NpcReply:
    """Parse an LLM response into a typed ``NpcReply``.

    Raises:
        pydantic.ValidationError: when the input does not match the schema.
    """
    return NpcReply.model_validate_json(text)


__all__ = ["parse_npc_response", ...]
```

The strict `parse_*` is JSON-only (ADR-0053): an `@responseFormat: xml` reply gets the
tolerant `extract_lenient_*` and nothing strict.

Consumer wiring:

```python
from pydantic import ValidationError
from generated.npc_response_response_parser import parse_npc_response

llm_response: str = my_llm_client.complete(prompt_text)

try:
    npc = parse_npc_response(llm_response)
except ValidationError as e:
    log.warning("LLM returned malformed payload: %s", e)
    return None
```

The `@payloadRef` model types what a template RENDERS (the consumer constructs it and
passes it to the render helper, whose `payload` parameter is annotated with it); the
`@responseRef` model types what its parser RETURNS. The split is ADR-0052's: `@payloadRef`
is the request, `@responseRef` the reply, and they are usually different shapes.
`metaobjects.render.verify` walks both subtypes. The render engine reads a model payload
as readily as a `dict` (through its JSON-mode dump, so an enum renders as its value).
Cross-port design is at
[ADR-0010](../../spec/decisions/ADR-0010-template-output-parser-codegen.md) and
[ADR-0056](../../spec/decisions/ADR-0056-value-object-types-are-generated-once.md); the
feature reference is at
[`features/templates-and-payloads.md`](../features/templates-and-payloads.md#response-parsing-fr-006).

**The request model accepts unknown keywords.** The payload tier's copy used to carry
`extra="forbid"`; the value object's model keeps pydantic's default, so a mistyped keyword
argument is ignored rather than rejected. Payload bloat stays visible through `verify`'s
mustache-versus-payload check. The model does carry the value object's declared
validators (`validator.*`, `@maxLength`), so construction enforces them.

**The lenient mirror is keyed by the value object.** The response parser's tolerant tier
returns `<Vo>Extracted` (for example `NpcReplyExtracted`), declared in the parser module
itself, with one mirror per nested value object. Two parsers over the same response each
carry their own copy; a Python module scopes it.

**Consumer dependency.** Both generators emit code that imports `pydantic` (v2).
The `pydantic` extra of `metaobjects` is `pydantic[email]>=2.11`, so the documented
`pip install "metaobjects[pydantic]"` already brings it. The `[email]` extra is needed
as soon as any field carries `@stringFormat: email` — the shipped `iam` library's
`User.email` does — because the entity generator types that field `EmailStr`, which
imports `email-validator` when the class is defined. Without it the generated module
fails at import, not at `gen`.

**Note on emitted output.** Every Python generator lays its modules out with the
Python code writer (ADR-0063); no formatter runs over them, so what is written does
not depend on whether `ruff` is installed. A line that does not fit 88 columns breaks
its last bracketed list one item per line, and imports are grouped `__future__`,
absolute, then relative, each in code-point order.

## Capability snapshot

| Feature | Status |
|---|---|
| Entities + fields | Yes |
| Relationships + FK | Loader-level yes; relationship-navigation codegen is on the roadmap |
| Source kinds (table / view / storedProc) | Loader-level yes; codegen for non-`table` kinds is in progress |
| View expression functions (projection and report views) | Partial: the loader accepts the view functions and the cast node. Not yet: a dotted path in `origin.computed` `@expr`, a scalar `origin.aggregate` on a computed field, a path operand in `origin.first` `@filter`, `origin.passthrough` through a path, and a derived field on an entity with a read source. The `projection-view-vocabulary-rc21` fixture stays in the ledger |
| `field.currency` / `field.enum` / `field.object` + `@storage` | Loader-level yes; codegen for `field.object` `flattened` storage is in progress |
| Templates + render (FR-004) | Yes (`metaobjects.render`; Mustache, and Jinja with the `jinja` extra) |
| Payload-VO codegen | Yes — the `entity` generator's model for each value object IS the payload type (ADR-0056); no separate payload generator |
| Output parser codegen (FR-006) | Yes (`output_parser_generator` — Pydantic throw-only; imports the `@responseRef` value object's model) |
| Declarative template-codegen | Yes — a target's `templateSpec` in `metaobjects.config.yaml` (scope perEntity/perPackage/perModel + outputPattern; the cross-port JSON contract shared with C#) |
| Migrations | Your own tool (Alembic, say) handed `meta schema`, or the Node reference helper (ADR-0015, Amendment 2) — no Python `migrate` command; the canonical `schema.postgres.sql` is the expected schema |
| Drift verify | Yes — template / payload drift (`metaobjects verify`); `verify --codegen` regenerates the config's list and diffs each target's `outDir` |
| API reference docs | Yes — `api-docs` in a target's `generators`, options in the top-level `apiDocs` block (`apiSubDir`, `projectName`, `modelBaseUrl`); `metaobjects docs` was removed in 1.1.0 ([migration](../features/migrations/docs-are-generators.md#python)) |
| Requirements and agent pages | Yes — `requirements` (`requirements.toon`; the human `requirements.md` page is retired, the explorer replaces it) and `agent-docs` (`agent/requirements.md`, which embeds the ledger, and the model-only `agent/schema.md`: no SQL types, defaults, indexes or checks; `agent/ui.md` is TypeScript-only) in a target's `generators`, each rendered from the shared templates bundled in the package over the docs view (`build_docs_view`, including its `storage` section of tables and views named by this port's naming helpers; gated by `fixtures/docs-page-conformance/`); a same-named file under the project's templates directory overrides a page; both ejectable |
| Metamodel reference | Yes — `metamodel-docs` in a target's `generators` (`INDEX.md`, `providers.md` and `types/<family>.md` under `metamodel/`; option `subDir`), rendered from the shared templates bundled in the package over the port's own registry manifest and embedded provider definitions; reads no model objects; a same-named file under the project's templates directory overrides a page; ejectable |
| Model explorer | Yes, with no Node — `docs-site` in a target's `generators`: under `<target>/<subDir>` (default `site`) it writes the explorer app (`index.html` and `assets/`, the same bytes in every port, shipped as package data), `explorer.json` (the docs view, built from the model the run loaded by `metaobjects.docs_view.build_docs_view`; byte-identical to TypeScript's for the same inputs, gated by `fixtures/explorer-conformance/`), `explorer-model.js` and `explorer-stamp.js`. Each object lists the files generated for it (`generatedBy`, `sourceNode`): the run's own, laid over what the committed hash manifest records. The runner runs it after every other generator, so a write run and `verify --codegen` list the same files. Options: `subDir`, `title` (default: the project directory's name), `stamp` (footer text, default none), `prompts` (a directory of prompt `.mustache` sources beside the metadata and `templates/`), `verifyFile` (a `verify --format json` payload from the Node CLI, for the requirement verdicts), `routesFile` (the routes the application mounts, `[{ node, method, path }]`, `node` a resolution key). An owned theme under `codegen/docs-site/` (`assets/explorer.css`, `assets/explorer.js`, `templates/explorer-*.mustache`) wins over the packaged one. Not ejectable: the builder is engine, the theme is what you own. The page-per-screen static export and the classic site stay TypeScript's |
| Always-on pointer | Yes — `metaobjects agent-docs` inserts a section above `## Rules` in `.metaobjects/AGENTS.md` naming the agent pages (`agent/schema.md`, `agent/requirements.md`, `requirements.toon`, ...) that the project's committed `.metaobjects/.gen-state/.hashes/` record; no recorded page, no change (`fixtures/agent-pages-pointer/`) |
| Docs view endpoint | `META_DOCS_ROUTE_PATH` (`/_meta/docs`), `meta_docs_json(root, routes=None)` and `meta_docs(root, routes=None)` in `metaobjects` (like `/_meta`, a framework-free helper, not a mount): the body is the docs view of the loaded model alone, byte-identical to every other port's (`fixtures/explorer-conformance/model-alone/`); `meta_docs` builds it once with a strong `ETag` and `matches(if_none_match)` for the `304`. Contract: [metadata-api.md](../features/metadata-api.md#the-docs-view-endpoint-get-_metadocs) |
| Requirement gate + requirement tests | Yes (`metaobjects verify`, on every run; `requirement-tests` emits pytest and is ejectable) |
| Security tests | Yes (`security-tests` / `security_tests_generator`, ejectable: emits pytest `test_security.py` with zero MetaObjects imports proving 401/403/granted, `400 limit_too_large` above `maxLimit`, and FastAPI `app.routes` route inventory over `TestClient`) |
| Business-rules gate (ADR-0066, experimental) | Yes (`metaobjects verify`, on every run; see [business rules](../features/business-rules.md)) |
| Declared operations (ADR-0066, experimental) | Yes — `service` and `service-routes` (FastAPI) mount each declared command and query over a body you write; `@transitions` is refused until the Python service layer lands ([declared operations](#declared-operations--service-and-service-routes)) |
| Model-rules gate (round 2 call 16(a)) | Yes (`metaobjects verify`, on every run: each whole-model rule a provider registers with `TypeRegistry.register_model_rule`, among them the systems rules listed in cli.md; prints `metaobjects verify — model rules: N rule(s) from M provider(s).` and its findings, and exits 1 on an `error` finding; see [cli.md](../features/cli.md)) |
| Runtime metadata | Yes (`metaobjects.runtime.ObjectManagerDb` — DB-API 2 drivers: Postgres via pg8000/psycopg, `SqliteDriver` over the standard library's `sqlite3`, `MySqlDriver` over PyMySQL with the `mysql` extra) + loader API + render engine |

## Conformance status (as of 2026-05-27)

| Corpus | Result |
|---|---|
| Metamodel (`fixtures/conformance/`) | 91 / 91 |
| YAML authoring (`fixtures/yaml-conformance/`) | 13 / 13 |
| Render (`fixtures/render-conformance/`) | 14 / 14 |
| Verify (`fixtures/verify-conformance/`) | 31 / 31 |
| Persistence (`fixtures/persistence-conformance/`) | 12 / 12 (runnable via `scripts/integration-test.sh python`) |
| API contract (`fixtures/api-contract-conformance/`) | 20 / 20 |

## See also

- [`server/python/README.md`](../../server/python/README.md) — module-level overview
- [`docs/features/`](../features/) — every feature shows the Python output inline
- [Adopting existing models](../features/adopting-existing-models.md) — move Pydantic models into the model and prove they match before you switch a call site
- [`docs/superpowers/specs/2026-05-23-python-codegen-engine-entity-generator-design.md`](../superpowers/specs/2026-05-23-python-codegen-engine-entity-generator-design.md)
- [`docs/superpowers/specs/2026-05-23-python-codegen-persistence-foundation-roadmap.md`](../superpowers/specs/2026-05-23-python-codegen-persistence-foundation-roadmap.md)

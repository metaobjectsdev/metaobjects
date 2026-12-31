# Rust port

The Rust port is a full language of 1.3.0 ([ADR-0065](../../spec/decisions/ADR-0065-rust-is-the-sixth-port.md)).
It reads a project, validates it, serializes it and generates code from it, and it is held to the
same shared conformance corpora as the other five ports. Its command, `cargo meta`, runs the whole
codegen loop on a JSON or YAML model: `init`, `gen`, `verify --codegen`, `verify --templates` and `eject`. Nineteen
generators ship — from the model crate through the store, the rules, the service and its axum routes
to a typed client, its commands, prompt helpers, `requirement-tests`, the opt-in `names` constants, the opt-in `shared-model` publisher and four opt-in
docs generators — and a project chooses which of them run in
`metaobjects.config.json`. A generated service passes 149 scenarios of the shared API-contract corpus
over HTTP (see [Conformance](#conformance)); [`examples/rust-service/`](../../examples/rust-service/README.md)
is a whole app built that way. The four crates are **published on crates.io**: `metaobjects`,
`metaobjects-render`, `metaobjects-codegen` and `metaobjects-cli` (since 1.3.0; 1.4.0 is the latest). Install the
CLI with `cargo install metaobjects-cli`; it installs the `cargo-meta` binary, used as `cargo meta`. Add the
library crates with `cargo add metaobjects` (and `metaobjects-render` for the prompt tier).

This page says what runs today, what does not exist yet, and how to build and test it. For the
decisions behind the port (why Rust, the layout, the conformance rules), read the ADR.

## Quick start

Go from an empty folder to a running, guarded Axum app backed by `sqlx` and SQLite, then watch `cargo meta verify` catch a stale generated file. Requires Rust 1.80+.

### 1. Create a folder, install, and initialize

```bash
mkdir my-tasks && cd my-tasks
cargo install metaobjects-cli
cargo meta init --transport
```

`cargo meta init --transport` writes `metaobjects/meta.app.yaml`, `metaobjects.config.json` (with `service-routes` enabled), and `.metaobjects/config.json` with `api.guard: "required"` so generated routes stay protected by default.

### 2. Declare the model and generate

Create `metaobjects/meta.tasks.yaml`:

```yaml
# metaobjects/meta.tasks.yaml
metadata:
  package: app
  children:
    - object.entity:
        name: Task
        children:
          - source.rdb:       { table: tasks }
          - field.long:       { name: id }
          - field.string:     { name: title, required: true, maxLength: 120, filterable: true }
          - field.enum:       { name: status, values: [open, active, done], filterable: true }
          - field.timestamp:  { name: createdAt, required: true, autoSet: onCreate }
          - identity.primary: { fields: [id], generation: increment }
```

Run codegen:

```bash
cargo meta gen
```

### 3. Add the workspace `Cargo.toml` and `src/main.rs`

Create `Cargo.toml` at the project root so Cargo builds the generated crates alongside your app:

```toml
# Cargo.toml
[workspace]
members = [
  ".",
  "generated/app",
  "generated/app_cli",
  "generated/app_client",
  "generated/app_http",
  "generated/app_rules",
  "generated/app_service",
  "generated/app_store",
  "generated/meta_cli",
  "generated/meta_client",
  "generated/meta_http",
  "generated/meta_service",
  "generated/meta_store",
  "generated/meta_support",
]
resolver = "2"

[package]
name = "tasks-demo"
version = "0.1.0"
edition = "2021"

[dependencies]
app = { path = "generated/app" }
app_http = { path = "generated/app_http" }
app_rules = { path = "generated/app_rules" }
app_service = { path = "generated/app_service" }
meta_http = { path = "generated/meta_http" }
meta_store = { path = "generated/meta_store" }
axum = "0.8"
serde_json = "1"
sqlx = { version = "0.8", features = ["runtime-tokio", "sqlite"] }
tokio = { version = "1", features = ["macros", "rt-multi-thread", "net"] }
```

`app_store` and `app_service` already implement the SQLite persistence layer, so no hand-written repository class is needed. `src/main.rs` creates the `tasks` table once on startup (Rust has no built-in schema migration command) and implements `AppPolicy` reading an `x-user` header: `admin` can read and write, `reader` can list tasks only, and requests without `x-user` get `401`.

Create `src/main.rs`:

```rust
// src/main.rs
use app_service::{AppError, AppPolicy, AppService};
use axum::http::HeaderMap;
use sqlx::sqlite::SqlitePoolOptions;

struct Actor(String);
struct SimplePolicy;

impl<C: meta_store::Conn + ?Sized> AppPolicy<Actor, C> for SimplePolicy {
    async fn allows<'a>(
        &'a self,
        permission: app_rules::Permission,
        actor: Option<&'a Actor>,
        _row: Option<&'a serde_json::Value>,
        _input: Option<&'a serde_json::Value>,
        _conn: &'a mut C,
    ) -> Result<bool, AppError> {
        let Some(actor) = actor else {
            return Ok(false);
        };
        Ok(actor.0 == "admin"
            || (actor.0 == "reader" && permission == app_rules::Permission::AppTaskList))
    }
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect("sqlite:tasks.db?mode=rwc")
        .await?;
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS tasks (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, status TEXT, created_at TEXT NOT NULL)",
    )
    .execute(&pool)
    .await?;

    let service = AppService::new(pool, SimplePolicy);
    let actor = meta_http::ActorFn(|headers: &HeaderMap| {
        headers
            .get("x-user")
            .and_then(|v| v.to_str().ok())
            .map(|s| Actor(s.to_string()))
    });
    let app = axum::Router::new().nest("/api", app_http::router(service, actor));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:3030").await?;
    println!("Listening on http://127.0.0.1:3030");
    axum::serve(listener, app).await?;
    Ok(())
}
```

### 4. Start the app and call it over HTTP

Start the server:

```bash
cargo run
```

In another terminal, call the API without a sign-in header (expect `401`):

```bash
curl -i -X POST -H 'content-type: application/json' \
  -d '{"title":"Write Rust guide","status":"open"}' \
  http://127.0.0.1:3030/api/tasks
```

Save as `admin` (expect `201`):

```bash
curl -i -X POST -H 'x-user: admin' -H 'content-type: application/json' \
  -d '{"title":"Write Rust guide","status":"open"}' \
  http://127.0.0.1:3030/api/tasks
```

Read the list as `reader` with a filter (expect `200`):

```bash
curl -g -H 'x-user: reader' \
  'http://127.0.0.1:3030/api/tasks?filter[status][eq]=open'
```

Read one record as `reader` (expect `403`), then as `admin` (expect `200`):

```bash
curl -i -H 'x-user: reader' http://127.0.0.1:3030/api/tasks/1
curl -H 'x-user: admin' http://127.0.0.1:3030/api/tasks/1
```

### 5. Change a field and catch the stale code

Add a `priority` field to `metaobjects/meta.tasks.yaml`:

```yaml
# metaobjects/meta.tasks.yaml
metadata:
  package: app
  children:
    - object.entity:
        name: Task
        children:
          - source.rdb:       { table: tasks }
          - field.long:       { name: id }
          - field.string:     { name: title, required: true, maxLength: 120, filterable: true }
          - field.enum:       { name: status, values: [open, active, done], filterable: true }
          - field.int:        { name: priority }
          - field.timestamp:  { name: createdAt, required: true, autoSet: onCreate }
          - identity.primary: { fields: [id], generation: increment }
```

Run `cargo meta verify` to see the drift check fail on the stale generated files (exits `1`):

```bash
cargo meta verify
```

Regenerate the stale files and verify again (exits `0`, back in sync):

```bash
cargo meta gen
cargo meta verify
```

Before restarting the app after adding `priority`, delete the sample `tasks.db` (updating the `CREATE TABLE` statement in `src/main.rs`) or run `ALTER TABLE tasks ADD COLUMN priority INTEGER`.

## What works today

The loader is the `metaobjects` crate, and the workspace at `server/rust/` adds the codegen crate
(`metaobjects-codegen`, the run engine and generator), the CLI crate (`metaobjects-cli`, the
`cargo-meta` binary) and the prompt crate (`metaobjects-render`, render and the reply parser). What each area does:

| Area | What it does |
|---|---|
| Loading | Reads canonical JSON and sigil-free authoring YAML ([ADR-0006](../../spec/decisions/ADR-0006-ai-first-yaml-authoring.md)): packages, children, subtypes, attributes, `extends` and references, with a line and column on every error from a YAML file. |
| Project resolution | Reads `.metaobjects/config.json` and resolves sources the way every port does: the four source kinds, directory discovery (symlinks followed, `_pending` skipped), and the `iam`, `ai`, `audit` and `timers` library sources, which are embedded in the crate so a library resolves with no file on disk. See [Metadata sources](../features/metadata-sources.md). |
| Naming | The naming strategies, the pluralizers and the collection-name collision check ([ADR-0058](../../spec/decisions/ADR-0058-one-physical-naming-setting.md)). |
| Registry | The type registry and the built-in providers. It is strict and sealed after bootstrap, with the same `ERR_*` codes as the other ports. A project adds its own vocabulary with [a provider](#a-provider-of-your-own). |
| Validation | All 41 validation passes the TypeScript loader runs, in the same order, the business-rules pass among them (operations, permission names and lifecycles, [ADR-0066](../../spec/decisions/ADR-0066-business-rules-operations-and-lifecycles.md)). The ordered list is `PASSES` in `server/rust/metaobjects/src/validate/mod.rs`. |
| Serializer | The canonical serializer. A tree it loads serializes to the same bytes the other ports write. |
| Prompt rendering | `metaobjects_render::render` renders a `template.*` body over a JSON payload as every port does: partials expanded ahead of time, each `{{value}}` escaped for the template's format (`text`, `markdown`, `html`, `xml`, `csv`, `spreadsheet`, `json`), derived `has<Field>` and `-last` accessors, and a fail-closed `maxChars` budget. The Mustache engine is the crate's own, following the reference renderer's name lookup, truthiness and whitespace rules. |
| Reply parser | `metaobjects_render::extract::extract` reads a typed answer out of a model's reply (FR-010, FR-011): fences, prose, comments, trailing commas and cut-off values tolerated, every declared field classified (`EXTRACTED`, `DEFAULTED`, `LOST_OPTIONAL`, `LOST_REQUIRED`, `MALFORMED`) and coerced to its kind, under a `STRICT`, `NORMAL` or `LOOSE` tolerance. `metaobjects_render::prompt::render_output_format` writes the output-format fragment that asks for that answer, in the `guide`, `inline` and `exampleOnly` styles. |
| Frozen tree | The loader freezes the tree when it finishes. A frozen tree memoizes its resolved reads (effective children, attributes and array-ness), so many readers can share one. |
| Timings | Every load records how long each phase and each validation pass took (`LoadResult::timings`). |
| Report shapes | `metaobjects::report_shape::report_shape` derives an `object.report`'s fields (FR-044 Table B, with Table C's `required`): each dimension and measure, its subtype, and the `@of` field it takes its type from. It byte-matches `fixtures/persistence-conformance/report-shapes.json`, as every port does. |
| Docs view | `metaobjects::docs_view::build` builds the port-neutral docs view (`docs/features/docs-view.md`) from the loaded model, with the requirement ledger, the generated files and the routes when it is given them. It byte-matches `fixtures/explorer-conformance/`, as every port does. |
| Metadata routes | `metaobjects::meta_endpoint` holds the bodies of `GET /_meta` (`meta_json`) and `GET /_meta/docs` (`docs`, with its ETag and the `If-None-Match` check), framework-free, for the host to mount ([Metadata API](../features/metadata-api.md#rust--axum)). |
| Code generation (`cargo meta`) | The run engine, nineteen generators (`entity`, the opt-in `names`, `rules-names`, `contract-types`, `repository`, `service`, `service-routes`, `client`, `commands`, `render-helper`, `output-parser`, `output-prompt`, the opt-in `security-tests` suite — proving 401/403/granted and `limit_too_large` over `tower::ServiceExt::oneshot`, omitting route inventory because axum exposes no route table — `requirement-tests`, the opt-in `shared-model` publisher, and four opt-in docs generators: `metamodel-docs`, the metamodel reference pages rendered from the shared Mustache set, `requirements` and `agent-docs`, the requirement and agent pages read off the docs view, and `docs-site`, the model explorer), the codegen, template, rules, model-rules and requirement drift gates and `eject`. See [The command](#the-command-cargo-meta) and [What `gen` writes](#what-gen-writes) below. |

## The command: `cargo meta`

`cargo meta` is a Cargo subcommand (a `cargo-meta` binary), the way the other build-tool-hosted ports
spell theirs (`dotnet meta`, `mvn metaobjects:...`). A bare `meta` stays the Node schema CLI. Install it
from crates.io:

```bash
cargo install metaobjects-cli
```

To install from a checkout instead:

```bash
cargo install --path <repo-root>/server/rust/metaobjects-cli
```

To use a candidate or any other commit without a checkout, pin it from git
(`cargo install --git https://github.com/metaobjectsdev/metaobjects --rev <commit> metaobjects-cli`,
and the same `git` + `rev` on a `metaobjects` dependency). The candidate log
(`tools/prerelease/candidates.md`) names the commit each staged candidate was built from; see
[Pre-releases, "Rust"](../features/prerelease.md#rust).

| Command | What it does |
|---|---|
| `cargo meta init [--project <dir>] [--transport]` | Scaffolds `.metaobjects/config.json` (with `"api": { "guard": "required", ... }`), `.metaobjects/.gitignore` (which keeps `.gen-state/.hashes/` committed), a first `metaobjects/meta.app.yaml` and `metaobjects.config.json`, the list of generators to run (see [Choosing generators](#choosing-generators)). `--transport` adds the opt-in `service-routes` generator to that list. It writes only what is missing, and never adds an empty metadata file to a project that already has metadata. |
| `cargo meta gen [ENTITY...]` | Generates the crates. It skips the whole run when the model, the project config and the generators are unchanged ([ADR-0064](../../spec/decisions/ADR-0064-skip-codegen-when-nothing-changed.md)), writes only files whose bytes changed, removes a generated file nothing emits any more, and refuses to overwrite or delete a generated file that was edited by hand. It prints what it created, updated and removed, and the crates to re-check. |
| `cargo meta verify [--codegen] [--templates] [--deps] [--full]` | The codegen drift gate: renders in memory, compares with disk, writes nothing, and exits 1 on drift, naming each file. Locally it may answer from the stored skip key; `--full`, or a set `CI` variable, always renders. `--codegen` runs that gate alone; with `--detailed-exitcode` it exits 3 when the model or the generated code is wrong, so that 1 and 2 mean it could not run. `--templates` is the template drift gate: each `template.*` body (under `prompts/`, or `--prompts <dir>`) against its payload value object, and each prompt's `@responseRef` reply; a bare `verify` runs it too, and a Jinja body is refused (`ERR_TEMPLATE_ENGINE_UNSUPPORTED`). A bare `verify` also runs the requirement gate ([ADR-0057](../../spec/decisions/ADR-0057-requirement-checks-and-tests-in-every-port.md), including Amendment 2's `--requirement-results <file>`, `--require-verified`, `META_REQUIRE_VERIFIED=1`, `verify.requirements.verified: required`, `--require-implementers` and `META_REQUIRE_IMPLEMENTERS=1`); any of those flags, environment variables or config strictness settings also runs the requirement gate when `verify` is narrowed to `--codegen`, `--templates` or `--deps`. A bare `verify` also runs the business-rules gate ([ADR-0066](../../spec/decisions/ADR-0066-business-rules-operations-and-lifecycles.md)) on the loaded model, and prints nothing about it when the model declares no operation and no transition; an error-severity finding (a `rules.permissions.names` of `require`, or `verify.lifecycle.unreachable` of `error`) exits 1. A bare `verify` also runs the model-rules gate: each whole-model rule a provider registers (`TypeRegistry::register_model_rule`), among them the systems rules `apis`, `extracts` and `schedules` ([ADR-0070](../../spec/decisions/ADR-0070-systems-estates-and-apis.md) Amendment 5); it prints `cargo meta verify — model rules: N rule(s) from M provider(s).` and its findings, and an `error` finding exits 1. A bare `verify` also advises `WARN_ROUTES_UNGUARDED` when `service-routes` is wired and `api.guard` is absent in `.metaobjects/config.json` (explicit `"open"` is silent). `--deps` is the dependency check (FR-023), opt-in and never part of a bare `verify`: each declared dependency's publisher artifact (its `metaobjects.pkg.json` and the artifact beside it) is hashed and compared with `.metaobjects/deps.lock.json`, and a `drifted` or `unresolved` one exits 1 with `ERR_DEPENDENCY_UPSTREAM_DRIFT` (an unreadable config or lock, or a `--project` that is not a project, exits 2); it resolves the `path` transport only, and reports any other dependency `unresolved`, naming the Node `meta deps check`. `--db` exits 2 with the reason and where that check lives. |
| `cargo meta eject <generator>...` | Copies a shipped generator into the project to own. An existing copy is refused; `--force` replaces it with the reference, and leaves a copy that already matches untouched. `--undo` takes back copies still identical to the shipped source; `--list` shows what can be ejected and how each owned copy compares. `--provider` writes `codegen/providers.rs` instead, for the project's own metamodel vocabulary. See [Owning a generator](#owning-a-generator) and [A provider of your own](#a-provider-of-your-own). |
| `cargo meta agent-docs [--server <lang>]... [--client <fw>]... [--out <dir>] [--no-wire-root] [--end-of-turn-check on\|off]` | Writes the static agent files, `.metaobjects/AGENTS.md`, the `metaobjects-*` skills under `.claude/skills/`, the per-change conformance check (`.metaobjects/conformance-check.sh`, `.metaobjects/conformance-review.md`) and the `.metaobjects/.agent-context.json` manifest, byte for byte what every other port's `agent-docs` writes (`fixtures/agent-context-conformance/`), with no Node: the files are embedded in the crate. With no `--server` and no `--client` it reuses the stack the last run recorded, else `rust`. A re-run writes nothing for an unchanged file and puts fresh text beside a hand-edited one as `<file>.new`; it also adds the `@.metaobjects/AGENTS.md` import to the root `AGENTS.md` / `CLAUDE.md` unless `--no-wire-root`. An unknown stack exits 2. `--end-of-turn-check on` has Claude Code run `verify --codegen` each time it finishes, through a hook that calls `cargo meta agent-check` ([End-of-turn check](../features/end-of-turn-check.md)). |

`gen` and `verify` share `--project <dir>`, `--out <dir>` (default `generated`), `--generators <a,b>`,
`--strict` and `--timings`. `gen` adds `--force` and `--list`. `cargo meta --help` is the reference.

### Choosing generators

The generators a project runs are the list in `metaobjects.config.json` at the project root, the way the
other ports choose theirs (`metaobjects.config.ts`, `codegen/Generators.cs`, the pom,
`metaobjects.config.yaml`). `cargo meta init` writes every shipped generator but the opt-in
ones: the transport, `service-routes`, which `cargo meta init --transport` adds, [`names`](#names-the-names-of-every-object), the
[`shared-model`](#shared-model-publishing-a-shared-model) publisher, and the four docs
generators, `metamodel-docs`, `requirements`, `agent-docs` and `docs-site`, which you add by name. Delete a line to stop running
one, and no eject is needed:

```json
{
  "generators": ["entity", "client", "commands", "render-helper", "output-parser", "output-prompt"],
  "providedPackages": {
    "acme::common": { "crate": "acme-money", "path": "../crates/acme-money" },
    "acme::geo": { "crate": "acme_geo", "module": "addr", "workspace": true }
  }
}
```

The file takes `"generators"` and optional `"providedPackages"` (omitting `"providedPackages"`
leaves generated crates and skip keys unchanged). A layer is only a generator, so there are no layer settings. An entry is a
name, or `{"name": "<generator>", "options": {...}}` for a generator that takes options; the
generator's `configure` reads them and refuses a key it does not know (`ERR_UNKNOWN_GENERATOR_OPTION`,
naming the options it takes). Of the shipped generators only `shared-model`, `metamodel-docs`, `agent-docs` and `docs-site` take options
(`metamodel-docs` and `agent-docs` take `subDir`; `docs-site` takes the six in [its section](#docs-site-the-model-explorer);
`shared-model` the six in [its section](#shared-model-publishing-a-shared-model)), so
any other option fails the run, also a run `--generators` narrows to other generators. A project with
no such file runs every generator but `service-routes`, `names`, `shared-model` and the four docs generators, which run
only when they are listed: an HTTP server is a choice the project makes, not a default, and so are
the metamodel reference pages and the model explorer. A generator that leaves the list has its files removed
on the next `gen` (a file somebody edited is refused by name instead), and the run fails, naming the
file, for a name nothing offers, a duplicate, an unknown key, or a generator listed without one it
builds on (`client`, `render-helper` and `output-parser` need `entity`; `commands` needs `entity` and `client`; each layer needs the one beneath it, up to `service-routes`, which needs `service`). `cargo meta gen --list` shows each generator
as `[configured]` or `[not configured]`, marks the opt-in ones `[opt-in]` and the one that cannot be
ejected `[package-only]`, and `--generators` narrows one run to some of the list.

**Exit codes** are the ones every port's tool uses: 0 success, 1 the run failed (a model that does not
load, a refused file, drift), 2 a usage error. An unknown flag names the flags the command takes.
An owned generator crate that fails to build, or a generator in it that panics, is a failed run: 1,
with the compiler's or the panic's own message.

There is no `migrate`, no `verify --db` and no `fmt` in `cargo meta`. Schema migrations run in your
own migration tool (sqlx migrations, say), handed the schema `npx meta schema` prints;
`npx meta migrate` is the reference migration helper, one option, and the database check is
`npx meta verify --db` ([ADR-0015](../../spec/decisions/ADR-0015-single-shared-migrate-engine.md)).
Those three are in the Node `meta` CLI (`npm i -D @metaobjectsdev/cli`), and so is
[generating a deployment](../features/deployments.md): Node is needed on the machine that runs them,
not in your running service.

## What `gen` writes

One crate per metadata package ([ADR-0065](../../spec/decisions/ADR-0065-rust-is-the-sixth-port.md)),
per generator, plus one shared crate per generator. For a package `shop`:

```text
generated/
  shop/           entity     the model: structs, enums, create and patch bodies, validate()
  shop_names/     names      a module per object: its short and full name, its field names, its table and column names (when listed)
  shop_client/    client     a typed HTTP client and list query per served entity
  shop_cli/       commands   clap commands over the client
  shop_prompts/   render-helper   a typed render function per template (when the package has templates)
  shop_parsers/   output-parser   a strict parse and a tolerant extract per responding prompt
  shop_formats/   output-prompt   the output-format fragment per responding prompt
  shop_rules/     rules-names     lifecycles, commands, operations, permissions, business errors (when the package declares rules)
  shop_contract/  contract-types  each operation's input, output and errors (when the package declares operations)
  shop_store/     repository list, count, get, create, update, delete and the guarded update per stored entity, on sqlx
  shop_service/   service    each operation in one transaction, with the rules checks, over the store
  shop_http/      service-routes  the axum routes over the service (when listed)
  meta_security_tests/ security-tests generated HTTP security test suite over axum Router (when listed; no route inventory because axum exposes no route table)
  meta_support/   entity     exact decimals, durations, patch helpers, the validation checks
  meta_client/    client     the HTTP transport (reqwest), errors, the query builder
  meta_cli/       commands   what a command uses to build a body and a query
  meta_store/     repository the table descriptor, filters, and the Postgres and SQLite statements
  meta_service/   service    the error codes and statuses, the transaction and the guarded move
  meta_http/      service-routes  the list query parser, the body checks and the error responses
```

The generated crates depend on each other by path and on ordinary crates.io crates (`serde`,
`serde_json`, `reqwest`, `clap`, `sqlx`, `axum`). **The model, client and command crates import nothing from
MetaObjects**: the shared code is written into the `meta_*` crates as source you can read and
change. The three prompt-tier crates import `metaobjects-render`, an ordinary Apache-2.0 library (the
render engine and the reply parser), as every port's prompt tier imports its render package. It is on
crates.io, so a generated project resolves it from the registry. Add the crates you want to your
workspace as path dependencies:

```toml
[dependencies]
shop = { path = "generated/shop" }
shop_client = { path = "generated/shop_client" }
meta_client = { path = "generated/meta_client" }
```

Every file is written already formatted, and each crate carries the `rustfmt.toml` it was written
under, so `cargo fmt` over the output changes nothing.

### `entity`: the model crate

| In the model | In Rust |
|---|---|
| a concrete `object.entity` or `object.value` | a `pub struct` with every effective field (inherited ones included), `serde` derives |
| a served read: a concrete `object.projection` or `object.report` whose read source is a view | a read-only `pub struct`, with no create or patch body. A report's members are its dimensions, then its measures, each typed as FR-044 Table B derives it (a dimension and a `min`/`max` as their `@of` field, a `count` as `i64`, a ratio as `Decimal`, a `sum` of an int as `i64`) and an `Option` unless Table C says the column is never null |
| an entity | also `<Name>Create` (what a caller sends: no generated key, no read-only or derived member) and `<Name>Patch` (every member optional; a nullable member tells "set to null" from "leave alone") |
| a `field.enum` | a `pub enum` that serializes as the member symbols |
| a field that is not `@required` | `Option<T>`; an array is `Vec<T>`; a `field.map` is `BTreeMap<String, V>` |
| `field.object` | the struct its `@objectRef` names, `Box`ed when it closes a cycle; a reference into another package is a path dependency on that package's crate |
| `field.decimal` | `meta_support::wire::Decimal`, which holds the value as exact decimal text. It writes the portable decimal string and reads a string or a JSON number (a string stays exact; a fractional JSON number arrives as a float). Rust has no standard decimal type, so `wire.decimals` has nothing native to select |
| `field.duration` | `meta_support::wire::Duration`, signed ISO-8601 |
| `field.currency` | `i64` minor units |
| `field.inet` | `std::net::IpAddr` (text when the field is `@lenient`) |
| `date`, `time`, `timestamp`, `uuid`, `uri` | `String`, as on the wire; `validate()` checks the form |

A value object, a create body and a patch body each have `validate()`, which returns every rule of the
model the value breaks: lengths, bounds, item counts, patterns, text forms, the rules of a nested value
object and, on a create body, the model's rules across members (`validator.comparison`,
`requiredWhen`, `presentIff`, `atLeastOne`, `exactlyOne`). A `validator.regex` pattern is matched by a
small matcher the support crate carries, so no regex crate is needed; a pattern outside what that
matcher supports is refused when you generate, not at run time. The matcher keeps its choice points on
the heap, so a text of any length matches a repeated group such as `^(\w+\s?)*$` without overflowing
the stack. Each match has a step budget that grows with the text, and a pathological pattern that
spends it reports its own violation, `'field' pattern could not be evaluated within limits`, never
the ordinary mismatch.

The project's `wire.nullMembers` setting is honored: `omit` leaves a `None` member out of the JSON,
and the default writes `null`, which is what `serde` does on its own
([ADR-0019 Amendment 2](../../spec/decisions/ADR-0019-runtime-return-type-contract.md)). Request bodies
(`<Name>Create`, `<Name>Patch`) always leave an unset member out.

Navigation across relationships is not generated: a relationship is not a field, and the foreign-key
fields it is built on are.

#### `@provided` enums and value objects (`providedPackages`)

A package-level abstract `field.enum` or concrete `object.value` marked `@provided: true` is your
own Rust type: MetaObjects writes no `struct` or `enum` for it, adds your crate as a Cargo
dependency on every generated crate that reaches it, and references it at its external Rust path
across entities, arrays, maps, nested value objects, prompt helpers, parsers, contracts, clients,
commands, and repositories.

Bind each declaring metadata package in `metaobjects.config.json` under `"providedPackages"`. Each
entry names `"crate"` (the Cargo package name; hyphens become underscores in Rust paths), optional
`"module"` (`::`-separated module path inside the crate), and **exactly one** dependency source:
`"path": "..."` (relative to the project root, rebased from each generated crate),
`"workspace": true`, or `"version": "..."`. If a `@provided` enum or value object's declaring
package is missing from `"providedPackages"`, generation stops and names both the type and its
package.

**What your Rust type must provide.** Export a `pub struct` (for `object.value`) or `pub enum`
(for `field.enum`) at the configured crate/module path under the declared PascalCase name, with:

- public fields matching the model's `snake_case` field names and mapped Rust types (for a value
  object; an inline enum field is a `String`, which validation holds to the declared `@values`);
- serialized names that match the model's field names: generated code reads and writes the
  struct's JSON as it is, so a camelCase model needs `#[serde(rename_all = "camelCase")]` or a
  `#[serde(rename = "...")]` on each field whose name differs;
- `#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]`;
- no `validate()` method and no `meta_support` dependency — model validation still runs via
  generated crate-private validator helpers invoked by every enclosing `validate()`.
- For a `@provided` enum: also derive `Copy` if referenced in a cross-field validator rule, and
  provide `pub fn as_str(&self) -> &'static str` if used on a filterable field.

See [Field types — Externally provided value objects](../features/field-types.md#externally-provided-value-objects-provided)
for the cross-language guide.

### `client`: a typed client for the REST API the model implies

Every port's server generators serve the same routes for the same model
([the API contract](../features/api-contract.md)), so a client for them is derivable from the model
alone. For each served entity (concrete, backed by a `source.rdb`):

```rust
let api = meta_client::Client::new("https://example.test/api");
let orders = shop_client::OrderClient::new(&api);

let query = shop_client::OrderQuery::new()
    .status_eq(shop::OrderStatus::InFlight)
    .total_gte(1250)
    .sort(shop_client::OrderSort::Total, meta_client::Direction::Descending)
    .limit(20);
let rows: Vec<shop::Order> = orders.list(&query).await?;
let page = orders.page(&query).await?;          // rows and the total the filters match
let one = orders.get(7).await?;
```

- `<Name>Query` has one method per field and operator the model's `@filterable` allows, taking a value
  of the field's own type, and `sort` takes an enum of the `@sortable` fields. A request the server
  would refuse for its filter or its sort does not compile. `raw` is the escape hatch.
- `get`, `update` and `delete` exist when the entity has a single key of text or a whole number. An
  entity with a composite key is listed and created only.
- A view-backed entity gets reads only. A subtype of a single-table hierarchy is reached under its
  base, at its discriminator value (`auths/bridge`). A many-to-many relationship gets
  `<relation>_of(id, &query)`, taking a `meta_client::RelatedQuery` with optional `.limit(n)` and
  `.offset(n)` (leaving both unset sends no page query).
- An error is `meta_client::Error`: `Transport`, `Api` (the status and the contract's
  `{error, message}` body) or `Decode`.

The transport is `reqwest` with its default features plus `json` and `query`, written out as the
`meta_client` crate. A project that wants another HTTP stack or TLS backend changes that one crate,
which it owns.

Not generated yet: clients (and commands) for `object.projection` and `object.report` routes.
`service-routes` serves both (a report list pages like an entity list), but the client does not
cover them.

### `commands`: command-line commands over the client

For each served entity the generator writes a `clap` command group: `list`, `get`, `create`, `update`,
`delete` and one command per many-to-many relationship. A `<package>_cli` crate exports a
`clap::Subcommand` and an asynchronous `run`, and no `main`: the binary, its name, where the API's
address comes from and how an answer is printed are your application's.

```rust
#[derive(clap::Parser)]
struct App {
    #[command(subcommand)]
    command: shop_cli::Command,
}

let app = <App as clap::Parser>::parse();
let api = meta_client::Client::new(&std::env::var("SHOP_API")?);
let answer = shop_cli::run(app.command, &api).await?;   // a serde_json::Value to print
```

```bash
app order list --filter status=IN_FLIGHT --filter total:gte=1250 --sort total:desc --limit 20 --count
app order create --json "$(cat order.json)" --total 1250
app order update 7 --status done --total 1500
```

`list` checks `--filter` and `--sort` against the same allowlists the typed client is built from.
`create` and `update` take the body as `--json` (or `-` for standard input) and one flag per scalar
member, a flag winning over the body. The finished body is read as the model's create or patch type
and held to its `validate()` before anything is sent, and a member the model does not declare is
refused, not dropped.

**`commands` is Rust-only, by decision** (ADR-0065 Amendment 1). No other port ships it. The shared
[generator registry](../../fixtures/generator-registry-conformance/README.md) records `client` and
`commands` with `rust` as their only port, so the difference is stated in the one place every port
checks itself against, not left to be discovered.

### `render-helper`: a render function per template

For each `template.output` and `template.prompt` the generator writes a typed function in a
`<package>_prompts` crate. A document template (the default `@kind`, and every prompt) gets
`render_<name>(&payload, &provider) -> Result<String, RenderError>`, escaped for its `@format` and held
to its `@maxChars`. An email template gets one returning an `EmailDocument`: the subject and the text
body rendered as text, the HTML body as HTML. The payload is the value object's own struct from the
`entity` crate ([ADR-0056](../../spec/decisions/ADR-0056-value-object-types-are-generated-once.md)).

```rust
use metaobjects_render::FilesystemProvider;

let provider = FilesystemProvider::new("prompts");
let text = shop_prompts::render_order_summary(&summary, &provider)?;
```

**The drift gate runs when you generate.** Each body is read from the project's template directory
(`prompts/` when it exists, else `templates/`) and checked against the payload's fields, nested value
objects included. A variable the payload does not have fails `cargo meta gen` with
`ERR_VAR_NOT_ON_PAYLOAD`, naming the template, the reference and the variable. The field tree is also
written into the function, and every render checks the body again, so a body edited after generation,
or served by another provider, fails the render instead of rendering a blank. A body is an input of
the generator: editing one regenerates the crate even when the model did not change.

### `output-parser` and `output-prompt`: the reply to a prompt

A `template.prompt` with `@responseRef` names the value object its answer is read into
([ADR-0052](../../spec/decisions/ADR-0052-template-direction-outbound-vs-inbound.md)). `output-parser` writes, in a
`<package>_parsers` crate:

- `parse_<name>(text) -> Result<T, serde_json::Error>`, the strict parse: the reply must be exactly
  the JSON of a `T`. A prompt whose `@responseFormat` is `xml` has none
  ([ADR-0053](../../spec/decisions/ADR-0053-inbound-response-format.md)).
- `extract_<name>(text, &opts) -> Extracted<T>`, the tolerant read of a raw model reply. It never
  fails: `value` is the answer when the extracted fields make a complete `T`, and `outcome.report`
  classifies every field either way.
- `<name>_schema()`, the extract descriptor both read with, derived from the response object as every
  port derives it: nested value objects, numeric ranges and element counts from the field's
  validators, `@enumAlias`, `@coerceDefault`, `@default`, `@normalize` and `@xmlText`.

`output-prompt` writes, in a `<package>_formats` crate, `render_<name>_format(&overrides) -> String`:
the part of the prompt that tells the model how to shape its answer, in the reply's syntax and the
prompt's `@promptStyle` (`guide`, `inline` or `exampleOnly`), with each field's `@example`,
`@instruction` and `@enumDoc`. Its root is the response object's name, the root the parser looks for.

```rust
let fragment = shop_formats::render_judge_format(&PromptOverrides::default());
let reply = call_the_model(&format!("{prompt}\n\n{fragment}"))?;
let got = shop_parsers::extract_judge(&reply, &ExtractOptions::default());
match got.value {
    Some(verdict) => use_it(verdict),
    None => log_the_report(&got.outcome.report),
}
```

### `names`: the names of every object

`names` writes a `<package>_names` crate with no dependencies: a module per object, value objects
and reports included, of `pub const` strings. Name an object through it, and a rename of that object
in the model stops the code from compiling.

```rust
// generated/shop_names/src/lib.rs (excerpt)
pub mod order {
    pub const TYPE: &str = "object";
    pub const SUB_TYPE: &str = "entity";
    /// Short name: unique inside its package; what the object manager takes.
    pub const NAME: &str = "Order";
    /// Full name: package and name, unique in the whole model; what timers, logs and loader lookups take.
    pub const FULL_NAME: &str = "shop::Order";
    pub const TABLE: &str = "orders";

    pub mod field {
        pub const PLACED_AT: &str = "placedAt";
    }

    pub mod column {
        pub const PLACED_AT: &str = "placed_at";
    }
}
```

`TABLE` is `VIEW`, `MATERIALIZED_VIEW`, `PROC` or `FUNCTION` for a source of that `@kind`, a read
replica's is prefixed with its role (`REPLICA_VIEW`), and `SCHEMA` is there when `@schema` is. A
member of a flattened value object is a column of its owner (`column::SHIP_TO_STREET`). An object no
table holds has `NAME`, `FULL_NAME` and `field`, and nothing about a table or a column. An abstract
object gets a module only when it has its own table or a stored object extends it; in the second
case the module has its columns and no table.

It is **opt-in**: it runs only when `metaobjects.config.json` lists `names`. Two names that become
one constant, one module or one crate are refused with `ERR_NAME_COLLISION`, naming both.

### `rules-names` and `contract-types`: the rules layers

The business-rules vocabulary ([ADR-0066](../../spec/decisions/ADR-0066-business-rules-operations-and-lifecycles.md))
gets the first two layers of [ADR-0067](../../spec/decisions/ADR-0067-layering-and-the-service-seam.md).
Both write nothing for a package that declares no lifecycle and no operation, so turning them on
changes nothing for a model without rules.

`rules-names` (layer 0) writes a `<package>_rules` crate of names hand-written code can match on:

- a module per entity with a lifecycle, and in it a module per lifecycle field: `State` (the model
  crate's own enum, so a value read off a record compares directly), `FIELD`, `STATES`, `INITIAL`,
  `TERMINAL` and `Transition` (`name()`, `from()`, `to()`), plus `Command`, the commands derived
  from the transitions no operation claims, with the permission each asks about;
- `Operation` (`name()`, `api()`, `kind()`, `permission()`, `transitions()`, `errors()`), `Permission` (every
  permission the package asks about, declared or derived: `<package>.<operation>`,
  `<package>.<Entity>.<transition>`, and under `api.guard: required` every derived CRUD verb
  `<package>.<Entity>.<verb>` and M:N target `<targetPackage>.<TargetEntity>.list`), `BusinessError`
  and `ShellError` (the five codes the
  enforcing shell answers with). Each is a closed enum with `ALL`. Under `api.guard: required`,
  `rules-names` emits a rules crate for every package with a stored object even when it declares no
  lifecycle or operation;
- a `<system>_jobs` module per `system.software` that has a job with a `@schedule`, whose entries
  carry the job's full name, and a `<system>_resources` module per system with a resource
  (`warehouse_resources::DROPS_NAME`, `DROPS_KIND`, `DROPS_FULL_NAME`). A full name is the node's
  address in the model: `acme::shipping::Warehouse.drops`.

`contract-types` (layer 1) writes a `<package>_contract` crate. Its `operations` module has, per
operation, `<Op>Input` and `<Op>Output` (the model's own types, a `Vec` for `@many`),
`<Op>BusinessError` (its declared `@errors`, or `NoBusinessError`) and `<Op>Error`, the error body
whose code is a fixed one or one of its own. A projection an operation returns gets its read shape
in that crate, unless it is view-backed: then it is the model crate's, and the operation names that. The shared `meta_contract` crate holds the wire error contract: `ErrorCode` with
each code's HTTP status, `ErrorBody`, `ValidationErrorBody` and `ConstraintViolationBody`. An
entity's read, create and patch shapes, with `validate()`, are the model crate's; it carries no
persistence mapping, so it already is the contract.

```rust
let body: DecideError = serde_json::from_slice(&response)?;
match body.error {
    OperationCode::Business(DecideBusinessError::OverBudget) => ask_for_less(),
    OperationCode::Fixed(code) => fail(code.status()),
    OperationCode::Business(DecideBusinessError::AlreadyDecided) => refresh(),
}
```

### `repository`: data access on sqlx

`repository` ([ADR-0067](../../spec/decisions/ADR-0067-layering-and-the-service-seam.md) layer 3)
writes a `<package>_store` crate with a module per entity that has a source, and per served read
(a view-backed projection or report). Each module has `TABLE`, the physical mapping (table, schema, key, and each field's column and storage
kind, under the project's `naming` strategies and every `@table`/`@column`), and typed functions
over it:

- `list(c, &Query)` (a `Filter` of the nine operators, sort and paging), `count(c, Option<&Filter>)`
  and `get(c, id)`, which a report (it has no key) does not get;
- `create(c, &XCreate)`, `update(c, id, &XPatch)` (`None` when there was no row) and
  `delete(c, id)` (`false` when there was none), for an entity whose source is writable. A
  projection and a report are read only;
- per lifecycle (ADR-0066), the guarded update `transition_<field>(c, id, from, to)`: one
  `UPDATE ... WHERE key = id AND state IN (from)`, `false` when no row matched because it is gone
  or another writer moved it first. It decides nothing: which move is legal, and who may make it,
  is the service's (layer 4). Underneath it is `meta_store::transition`, which also takes a
  transition's `@condition` (a `meta_store::Condition`, the CHECK subset: the six comparisons, the
  null tests, and, or, not and coalesce) and ANDs it into the same statement; a literal compared
  with a field is written in that field's stored form, so an int-backed enum's member is its integer.

`c` is a `sqlx::PgConnection` or a `sqlx::SqliteConnection` (a transaction derefs to one), through
`meta_store::Conn`; the shared crate's `postgres` and `sqlite` features pick the engines. Rows come
back as the model crate's own types, which stay free of sqlx. A subtype in a single-table
hierarchy writes its discriminator itself and reads only its own rows. Field names in a filter or
sort are the model's, checked at run time; which fields a caller may filter on is the transport's
choice, not the store's.

```rust
use meta_store::{Filter, Query};
use shop_store::order;

let mut c = sqlx::PgConnection::connect(&url).await?;
let page = order::list(&mut c, &Query {
    filter: Some(Filter::from_json(&json!({ "status": { "eq": "NEW" } }))?),
    limit: Some(50),
    ..Query::default()
}).await?;
// When `status` has transitions, it is a lifecycle and gets its guarded update:
if !order::transition_status(&mut c, id, &[OrderStatus::New], OrderStatus::InFlight).await? {
    // someone else moved it first
}
```

A view decides its own column types (`AVG` of an integer is `NUMERIC` on Postgres), so a served
read's numbers are read through a cast to their field's type, and a report's column is its derived
field's name under the project's column strategy.

A many-to-many relationship of a keyed entity gets `<relation>_of(c, id, limit, offset)`: the
related rows, read through the junction in one statement, ordered by the target primary key
ascending and bounded by `limit` / `offset`. The junction and its two keys are the
ones the loader's pairing rule derives (`metaobjects::validate::relationships::derive_m2m_fields`),
so a relationship that loads is one the store can follow. A `@symmetric` self-join answers from
both sides of a row, and a row relating a row to itself answers that row.
A junction that pairs a two-column reference with a reference of a different column count
gets no `<relation>_of`; generation warns with the reference's name and continues.

Not stored yet: a `@storage: flattened` field is refused at generation (`ERR_UNSUPPORTED`).

The store is held to the shared persistence corpus (`fixtures/persistence-conformance`):
`tests/persistence_conformance.rs` generates the corpus model, starts a throwaway Postgres
(`docker run --rm` on a tmpfs, removed when the test ends; without docker the test says so and
passes), and runs every scenario through the generated functions, normalized as
`normalization.md` says. All of them run, `guarded-update` among them, except `update-many`, `tph-update-many-one-subtype`,
`tph-delete-many-one-subtype` and `auto-set-stamps`: the store has no filtered update or delete and `@autoSet` stamping lives in the generated service, so those scenarios are on the ledger in that file. `tests/repository.rs` runs the same
rows on SQLite in memory, and the guarded update on the rules model.

### `service`: the operations, with the rules

`service` ([ADR-0067](../../spec/decisions/ADR-0067-layering-and-the-service-seam.md) layer 4)
writes a `<package>_service` crate per package with a stored entity. Its `<Pkg>Service<D, A, P, B,
H, E>` is generic over the pool (`D`, a `sqlx::PgPool` or `SqlitePool`, through `meta_service::Db`)
and the actor type (`A`, whatever the transport resolves a caller to), and is built from what the
app writes:

- `P: <Pkg>Policy<A, C>`: `allows(permission, actor, row, input, conn)` answers whether the actor
  may run a command, a transition, an operation or (under `api.guard: required`) a derived CRUD
  verb; the permission is the rules crate's enum. Derived CRUD points pass no row and no input;
- `B: <Pkg>Bodies<A, C>`: a method per declared operation. A command's body answers the move to
  make (`<Op>Move`, one variant per `@transitions` entry, or `None`) and its output;
  `BodyError::Business` answers one of the operation's declared errors;
- `H: <Pkg>Hooks<A, C>` (default `()`): `before` and `after` each derived create, update and
  delete, told which by `<Pkg>Before` and `<Pkg>After` (`<Pkg>Before::CreateOrder(&mut input)`,
  `UpdateOrder { patch, current }`, `DeleteOrder(&row)`); a before hook may change the input or patch;
- `E: <Pkg>Events<A, C>` (default `()`): `on_write`, after every write, inside its transaction.

Each derived operation and transition command is a method: `list_<entity>` (page size 50 unless
`api.pagination` says otherwise, and the total when the query asks `with_count`), `get_<entity>`,
`<relation>_of_<entity>`, `create_`, `update_`, `delete_`, and `<transition>_<entity>`; a declared
operation is `<operation>`. A write opens one transaction, or runs inside a caller's through its
`_in` twin (`create_order_in(&mut tx, ...)`), and a refusal anywhere undoes it. The checks run in
ADR-0066 §6's order: the row (404 `not_found`), validation (400), the permission point (401
`unauthenticated` when there is no actor, 403 `forbidden` when there is one — ADR-0066 Amendment 1),
the state (409 `invalid_transition`), the body, the guarded update (409
`invalid_transition`, or `transition_condition_failed` when the row is in a legal state and the
`@condition` failed) and the event hook. Under `api.guard: required`, every derived CRUD method
(`list_`, `get_`, `<relation>_of_`, `create_`, `update_`, `delete_`) also takes `actor: Option<&A>`
and checks `<package>.<Entity>.<verb>` (and `<targetPackage>.<TargetEntity>.list` on M:N
traversals) before reading or writing, passing no row, and `<Pkg>Service::new` requires a policy at
compile time. An update that changes a lifecycle field is 409
`state_managed`, and so is a create naming a state other than the initial one (unless
`rules.create` allows any). An `@autoSet` timestamp is stamped by the service, whatever the caller
sent ([ADR-0045](../../spec/decisions/ADR-0045-generated-api-surface-owns-write-semantics.md)
Amendment 1). Every error is a `ServiceError`, whose `code()` and `status()` are the wire's.

`tests/service.rs` runs the rules corpus's scenarios (`fixtures/api-contract-conformance/rules/`)
through the generated service on SQLite, with the README's policy, bodies, hook and audit event, and
checks the settings variants in the generated text. The same scenarios run again over HTTP through
the routes below.

### `service-routes`: the service over HTTP, on axum

`service-routes` (ADR-0067 layer 5) writes a `<package>_http` crate per package with a service, and
the shared `meta_http` crate. It is the one transport generator, and it is **opt-in**: it runs only
when `metaobjects.config.json` lists it, which `cargo meta init --transport` does. Its
`router(service, actor)` returns an `axum::Router` to mount under the API root (`apiPrefix`, say
`/api`):

```rust
struct SimplePolicy;

impl<C: meta_store::Conn + ?Sized> tasks_service::TasksPolicy<Actor, C> for SimplePolicy {
    async fn allows<'a>(
        &'a self,
        permission: tasks_rules::Permission,
        actor: Option<&'a Actor>,
        _row: Option<&'a serde_json::Value>,
        _input: Option<&'a serde_json::Value>,
        _conn: &'a mut C,
    ) -> Result<bool, tasks_service::TasksError> {
        let Some(actor) = actor else {
            return Ok(false);
        };
        Ok(actor.id == "admin" || (actor.id == "reader" && permission == tasks_rules::Permission::TasksTaskList))
    }
}

let app = axum::Router::new().nest("/api", tasks_http::router(
    TasksService::new(pool, SimplePolicy),    // the generated service, with the app's policy
    meta_http::ActorFn(|headers: &HeaderMap| user(headers)),
));
```

`actor` is an `ActorSource<A>`: the app's own authentication, a function of the request's headers
(`ActorFn`), or `()`, which reads no one. The routes hand the actor to the service untouched; they
check nothing of the rules themselves. Each entity gets `GET` and `POST` on `/<plural>`. An entity with a
single key also gets `GET`, `PATCH`, `PUT` and `DELETE` on `/<plural>/{id}`, `GET /<plural>/{id}/<relation>` for each traversal,
`POST /<plural>/{id}/<transition>` for each transition command, and each declared operation its
`binding.rest` route. An entity with a composite key gets only `GET` and `POST` on `/<plural>`:
its `/{id}` routes are not mounted (see [api-contract.md](../features/api-contract.md)). An entity
that cannot be written answers its write verbs with 405 `method_not_allowed`.

The list query is the REST standard every port serves: `filter[<field>][<op>]=` with the nine
operators and `or`/`and` groups, `search=<term>` over the search fields, `sort=<field>:asc|desc[:insensitive|sensitive]`,
`limit` and `offset` (page size 50 and ceiling 1000 unless `api.pagination` says otherwise; a limit over the ceiling
is a 400 `limit_too_large`), and `withCount=true` for the total. The allowlist is the model's: a field is filterable
with `@filterable`, sortable with `@sortable` (or, with no `@sortable`, when it is filterable), and a
field with a password view is neither. Every refusal is a named 400 (`invalid_filter_field`,
`invalid_sort`, `pagination.invalid_value`, and the rest of `fixtures/list-query-conformance/`). A body is
checked before the service sees it: `invalid_json`, `unknown_fields` (unless `api.unknownFields`
is `drop`), `validation` with every issue, and `constraint_violation` for a unique or foreign key the
store refused. A delete blocked by a `RESTRICT` foreign key answers 409 `constraint_violation` with
`constraint: "foreign_key"`, on PostgreSQL (`23001`) and SQLite (`1811`, when the message is the
foreign-key one). A credential field (one with a password view) is never written or returned by a route: a body key naming it is ignored, and no response carries it.

An entity whose source has a read-only view beside its table (`source.rdb @kind: view` in the read
role) is written to the table and read back through the view, so the fields that view derives
(`origin.*`) are in every answer, a write's included.

### Call timers: the `timers` block

Off by default. Adding `"timers": { "generate": true }` to `.metaobjects/config.json` emits call
timers into generated stores (`repository` / `meta_store`), services (`service` / `meta_service`),
and axum routes (`service-routes` / `meta_http`), at the one shared place each layer already uses.
Absent or `false` leaves generated code byte-identical. Nothing about timers is metadata.

```json
{
  "timers": { "generate": true }
}
```

Timers live in `metaobjects::timers` (`TimerRegistry`, `TimerSnapshotRow`, `default_timers`,
`timed`, `try_timed`, `try_timed_with`, `timed_async`, `try_timed_async`, `try_timed_async_with`,
`time_layer` — zero new dependencies, no background thread, no `unsafe`, thread- and async-safe,
recovers from poisoned locks without panicking). Each `(name, kind)` pair keeps one fixed-size
record — calls, failures, total, fastest, slowest, and 100 logarithmic buckets for `p50_ms`,
`p95_ms`, and `p99_ms` — capped at 10,000 distinct names per process with a single overflow row
(`__other__` / `overflow`) for any beyond the cap. A call crossing multiple instrumented layers is
timed once at the outermost layer. Generated route, service, and store hooks count failing calls,
panics, and cancelled (dropped) futures as failures while passing errors through unchanged, and
skip refusals with status under 500 (including constraint violations) so they count as calls and
not failures. Reading via `default_timers().snapshot()` never resets counters.

Hand-written code can time any plain or async step in one line, whether `timers.generate` is on or
off. `try_timed` and `try_timed_async` count every `Err` as a failure; `try_timed_with` and
`try_timed_async_with` take a predicate so you can tell them which errors count as failures (for
example, skipping refusals under 500):

```rust
use metaobjects::timers::{timed, try_timed_async, try_timed_async_with};

let quote = try_timed_async("acme::shipping::Shipment", "priceCheck", price_order(&order)).await?;
let row = try_timed_async_with(
    "acme::shipping::Shipment",
    "lookup",
    |e| e.status() >= 500,
    svc.get_shipment(id),
)
.await?;
let tax = timed("acme::shipping::Shipment", "taxCalc", || compute_tax(&quote));
```

Pass the full model name (`package::Entity`) so the row matches generated rows. Projects that
ejected the `repository` generator before timers existed should run `cargo meta eject repository`
again before turning `timers.generate` on so `meta_store::is_constraint` is present and store calls
are timed.

### Reading timings: the `timers` library

Opt into `"libraries": ["timers"]` in `.metaobjects/config.json` to add the `metaobjects::timers`
read surface (`TimerQuestion`, `TimerRow`, and `GET /timers` on `api.operational` `Timers` with
permission `timers.read`). It declares no tables and no new metadata words, loads in every port,
and is independent of `"timers": { "generate": true }` — it works with hand-written `timed` /
`timed_async` calls alone.

Mount the axum answering route with `meta_http::timers_router`, passing the **name** of the
environment variable that holds a declared secret of the project (`credential.secret` or a
`@secret: true` field on `object.settings`):

```rust
let app = routes.merge(meta_http::timers_router("TIMERS_KEY", "/api"));
```

The generator writes `meta_http` with `timers_router` only when the project has generated routes
and either `"libraries"` includes `"timers"` or `"timers": { "generate": true }` is on. A project
with the `timers` library and no generated routes mounts `GET /timers` itself with
`metaobjects::timers_endpoint`.

When the environment variable named by `key_env` is unset or empty, `timers_router` returns an
empty `axum::Router` so the address does not exist. When it is set, callers send
`Authorization: Bearer <key>`; a missing or wrong key is compared in constant time (salted SHA-256
digest with `std::hint::black_box`, `#![forbid(unsafe_code)]`, zero new dependencies) and answered
with the same empty `404` as any unknown address (non-GET requests also answer `404`), and no key
is ever stored in plain text or logged. `metaobjects::timers_endpoint` also exposes the
framework-free `create_timers_guard`, `parse_query`, `query_timers`, `negotiate_timers_format`,
`wants_timers_json`, `format_timers_text`, `format_timers_json`, `format_timers_envelope`, and `evaluate_timers_request` helpers for custom
transports.

Five optional query filters narrow the answer — `includeZero` (default `false`), `slowerThanMs`
(95th percentile strictly above the threshold), `minCalls`, `changedSince` (ISO-8601 timestamp or
UTC `HH:MM`), and `top` (default `50`, ordered by share of total time descending). An unknown
filter or invalid value answers `400` (`invalid_filter_field` / `invalid_filter_value`). Reading
never resets counters. Compact text (`text/plain; charset=utf-8`) is the default; send
`Accept: application/json` for a `TimerRow[]` JSON array, or
`Accept: application/vnd.metaobjects.timers+json` for `{ "startedAt", "copyId", "rows": [...] }`
(UTC process start to the second, process copy id, and the same rows).

### `requirements` and `agent-docs`: the requirement and agent pages

`requirements` writes the requirement ledger as `requirements.toon`, for tools; `agent-docs` writes
`agent/requirements.md` (the node index and the embedded ledger) and the model-only `agent/schema.md`
(tables, views, relationships and enums, without the SQL types, defaults, indexes and checks only the
TypeScript migration engine knows; the table, view and relationships of a reference node, or of a
dependency's object that `scope.include` does not name, are left out, as not this run's to generate). Both read the docs view alone and render the shared
`templates/requirements/` and `templates/agent/` Mustache pages, so the bytes are every port's
(`fixtures/docs-page-conformance/`, run by `tests/docs_page_conformance.rs`). A same-path file under
the project's `templates/` wins. No `requirement.*` node, no requirement page; no table and no view,
no schema page. The schema page says to change the schema with `meta migrate` when
`.metaobjects/config.json` sets `migrate.dialect`. Nobody reads a human `requirements.md` any more:
the explorer shows the ledger. `agent/ui.md` stays a TypeScript page.

What is still narrower here: `cargo meta verify` runs the requirement gate and applies the ledger
(`metaobjects::requirement_check::scan_requirements`), and `requirement-tests` scaffolds tests for
ledger entries, while the `requirements` and `agent-docs` page generators still list every
requirement the docs view carries, an imported package's included, where other ports filter the
pages to the ledger. The always-on agent file comes from
`cargo meta agent-docs` (no Node), which names these pages once a `gen` has written them.

### `shared-model`: publishing a shared model

`shared-model` (FR-023) publishes a slice of your model so another repository can depend on it. It
writes two files at the root of the output directory: `<name>.metaobjects.json`, one canonical-JSON
`metadata.root` document holding the selected top-level nodes, and `metaobjects.pkg.json`, the
manifest a consumer's `meta deps sync` reads (name, version, `metamodelVersion`, the artifact's file
name and sha256, and the sorted packages and nodes). It is opt-in, and runs from its entry with
options:

```json
{ "generators": [{ "name": "shared-model", "options": { "name": "acme-common", "include": ["acme::common::**"], "exclude": ["acme::common::Secret"] } }] }
```

`name` (the dependency key a consumer syncs under) and `include` (scope patterns of the top-level
nodes to publish) are required. `exclude` applies after `include`; `requirements: true` also publishes
the selected `requirement.*` nodes; `files` names which of the project's own metadata files may
contribute, relative to the project root (default: all of them); `version` is the published version,
by default the nearest `Cargo.toml` `[package]` (or `[workspace.package]`) or `package.json` version at
or above the project root; a `[package]` that inherits its version (`version.workspace = true` or
`version = { workspace = true }`) publishes the nearest `[workspace.package]` version and nothing else. `template.*` nodes are never published. The files load on their own, as a
consumer loads the artifact, and a selection that is empty, not closed over `extends`, reference
attributes and requirement claims, or that needs vocabulary the core providers do not register is
refused with the reason (`ERR_SHARED_MODEL`, naming each `referrer -> target` pair), and nothing is
written. The bytes of the files it reads are part of the skip key, since the artifact is serialized
from what each file declares, not from the effective model. A run that infers its version is never
skipped, because the manifest it reads can lie outside the project.

The bytes are every port's: the selection, the closure check and both files come from
`metaobjects::shared_model` (`build_shared_model`, `render_shared_model_files`), held to
`fixtures/shared-model-conformance/`. `cargo meta eject shared-model` copies the generator, which
decides only which files contribute and where the version comes from; the engine stays in the crate.

### `docs-site`: the model explorer

The model explorer ([Explorer site](../features/explorer-site.md)), written with no Node: the
generator builds the docs view from the model this run loaded, and writes it with the explorer app
under `site/` in the output directory:

```text
generated/site/
  index.html, assets/          the app: the same bytes in every port (the repository's explorer-app/)
  explorer.json                the docs view, byte for byte what every port writes for the model
  explorer-model.js            the docs view, the prompt texts, the title and the footer, as one script
  explorer-stamp.js            the model's hash, which the open app polls to reload itself
```

List it with its options:

```json
{ "generators": ["entity", "client", { "name": "docs-site", "options": { "prompts": "prompts" } }] }
```

| Option | Default | What it does |
|---|---|---|
| `subDir` | `site` | The directory under the output it writes to; `""` writes at the output root |
| `title` | the project directory's name | The header and the home page title |
| `stamp` | none | Footer text, such as a version; none keeps the site a function of the model alone |
| `prompts` | none | A directory, relative to the project, of prompt `.mustache` sources outside the metadata directories and `templates/` (those two are always searched) |
| `verifyFile` | none | A `verify --format json` payload whose requirement rows the explorer shows. `cargo meta verify` has no `verifyFile` input of its own; write the payload with the port whose `verify` you run |
| `routesFile` | none | The routes the application mounts, `[{ node, method, path }]` with `node` a resolution key |

Each node's page lists the files generated for it, read from the provenance the generators record
in the hash manifest (`generatedBy` and `sourceNode` on each file written for one node; a shared
crate's files stay a plain hash): the files this run wrote, and what the
committed manifest records outside the directories the run clears. The engine runs the generator
after every other one, so `cargo meta verify` renders the same lists the write run wrote.

The site builder is engine, not a reference generator: `cargo meta eject docs-site` refuses, and
`gen --list` marks it `[package-only]`. What a project owns is the theme. Files in
`codegen/docs-site/` replace the shipped ones: `assets/explorer.css`, `assets/explorer.js`, and
`templates/explorer-*.mustache`, which the app uses in place of its own. Editing one regenerates.

To read the docs view from the running application instead, mount `GET /_meta/docs`
([Metadata API](../features/metadata-api.md#rust--axum)) and open `index.html?source=<url>`.

### Owning a generator

A generator is a reference helper
([ADR-0034](../../spec/decisions/ADR-0034-codegen-scaffold-and-own.md)): copy it and change the
copy. Rust is compiled, so an owned generator cannot be loaded from source at run time. `eject`
therefore writes a small crate the project owns:

```text
codegen/
  Cargo.toml             depends on the engine; written once, then yours
  main.rs                the generator list; written once, then yours
  generators/<name>.rs   one owned copy per ejected generator
  providers.rs           your own metamodel vocabulary, written by `eject --provider`
```

While that crate exists, `cargo meta gen` and `cargo meta verify` build and run it, so there is still
one way to generate. A copy is the shipped source byte for byte, and it imports only the engine
surface (`metaobjects_codegen::{emitted, generator, names, plan, writer}`); the shared text a generator
writes (the transport, the command helpers, the store, the service and HTTP mechanics) comes from the
engine's `emitted` module, so an owned copy that wants it different edits the function that writes that
crate (`transport_crate` in an owned `client`) or overrides that piece. Every file in `codegen/` is an input of the skip key, whether `eject` wrote it or you
added it (a module beside the generator list, say), so editing any of them regenerates. Only the
crate's build directory (`codegen/target`) and its `Cargo.lock` are left out. A crate it depends on by
`path` (a linked checkout of a pack's generators, say), in a build table or a `[patch]`, is an input
too, followed through that crate's own path dependencies and the workspace it inherits from. The
`metaobjects` and `metaobjects-codegen` engine crates are left out, because the engine's own hash
already covers their source; a path dependency on `metaobjects-render` is hashed like any other.

An owned generator need not be a copy. Each code generator that writes crates has a parts trait (`EntityParts`,
`ClientParts`, `CommandsParts`, `RenderHelperParts`, `OutputParserParts`, `OutputPromptParts`,
`RulesNamesParts`, `ContractTypesParts`, `RepositoryParts`, `ServiceParts` and `ServiceRoutesParts`)
with one default method per piece of its output (a crate's manifest, its `lib.rs`, one entity's file,
one item). A generator of your own implements it, overrides the piece it changes and returns
`self.render(ctx)` from `generate`; every other file is the shipped generator's, byte for byte. An
override can call the shipped piece, a public function of the same module and name. The traits carry
the same no-stability caveat as the rest of the engine API (ADR-0063 item 7).

`cargo meta gen --list` shows each owned copy as `identical`, or as `DIFFERS` with how many shipped
lines it lacks and how many are its own.
`cargo meta eject --undo` removes copies that are still identical (`--force` discards an edited one)
and tells you the two lines of `codegen/main.rs` to change; it never edits that file.

Nothing discovers or loads a third-party generator: the owned crate is the supported way to add
your team's own generator. Write it against `metaobjects-codegen`'s authoring surface (the
`generator`, `emitted`, `plan`, `writer` and `names` modules) and add it to the generator list. That
surface is versioned with the crate under the [compatibility policy](../compatibility-policy.md); the
rest of the crate is internal and may change in any release (ADR-0065 Amendment 5). An owned copy is
pinned to the exact engine its `Cargo.toml` names.

### A provider of your own

A type or attribute the core does not ship is declared by a provider
([Extending with providers](../features/extending-with-providers.md#rust)), and in Rust it goes
in that same owned crate. A project that owns no generator gets `codegen/{Cargo.toml,main.rs,providers.rs}` from:

```bash
cargo meta eject --provider
```

`providers.rs` holds `pub fn providers() -> Vec<Provider>`, empty of words until you add them,
and `main.rs` passes it on beside the generator list:

```rust
std::process::exit(metaobjects_cli::owned_main_with_providers(generators, providers));
```

Every load of `gen` and `verify` then composes the built-in providers plus these, so the words
load, a wrong link from one is refused, and the generated metamodel pages list them. The
generators stay the shipped ones, so the generated crates do not change. A crate whose `main.rs`
calls `owned_main(generators)` has no providers and works as before. `eject --provider` never
edits a file you already have: beside an existing `main.rs` it prints the two lines to change.
A copy of `metamodel-docs` or `shared-model` ejected before this existed reads the built-in
vocabulary only; eject it again to see yours.

### The engine the owned crate names

The owned crate's `Cargo.toml` names no machine. By default the three engine crates are the crates.io
release the tool is, pinned exactly (`metaobjects = "=<version>"`), since an owned copy is that release's
source. To build against your own changes, eject with
`--engine <directory | git-url[#rev]>`: a directory is a checkout's `server/rust` (relative to the project
root), and a git URL names a repository and an optional revision.

### Conformance

The port runs the shared corpora below. Five of them keep a ledger: a fixture that fails and is not on
the port's ledger prints a warning and does not fail the `rust` lane until ADR-0065 turns the warning off; a
fixture that passed and regresses still fails it, because each ledger records what the port passes
today — a `minPassing` count, or (the render corpus) the cases that must still differ — and may only
shrink. The others have no ledger: each case asserts its result
outright.

| Corpus | Rust today |
|---|---|
| `registry-conformance` | byte-identical manifest |
| `conformance` (the metamodel corpus) | **every case** (count in [CONFORMANCE.md](../CONFORMANCE.md)), and the ledger is empty |
| `yaml-conformance` | all 19, and the ledger is empty |
| `source-resolution-conformance` | all 30 cases |
| `provider-composition-conformance` | all 18 cases (11 error-shape, 4 compose-load, 3 attr-ownership): the provider error codes and `ERR_REGISTRY_SEALED` through `providers::compose_registry`, a consumer provider's `extend` of a core subtype surviving a strict load, and the owner `TypeRegistry::attr_owner` and `common_attr_owner` report for each attribute (ADR-0062), from the corpus's canonical named providers (`metaobjects/tests/provider_composition_conformance.rs`) |
| `reference-source-conformance` | all 6 cases: a `reference: true` source loads so references resolve against it, a node declared only in reference files is a reference node no generator emits, and a `template.*` declared only there is refused (`ERR_REFERENCE_SOURCE_TEMPLATE`) |
| `dependency-conformance` | the resolution arm, all 44 cases: a declared dependency loads from its committed snapshot (`.metaobjects/deps/<name>/`), verified against `.metaobjects/deps.lock.json` (a stale, missing or mismatched snapshot is `ERR_DEPENDENCY_SNAPSHOT_STALE`), its objects are left out of generation unless `scope.include` names their package (except reached dependency value objects and their shared enums, which are generated with the app and refused if `scope.exclude` rules one out; pinned by the 3 codegen cases in `imported_nodes.rs`), and any unmarked local top-level node declared into its package is refused before merge (`ERR_DEPENDENCY_PACKAGE_NOT_OWNED`). The rules case is asserted through `rules_check::check_rules`: a dependency's own operations and derived commands are not reported. The 7 ledger cases are asserted through `metaobjects::requirement_check::scan_requirements`, the same scan the requirement gate applies. The check arm, all 11 cases, through `dependency_check::check_dependencies`, the engine behind `verify --deps` |
| `scope-conformance` | all 10 cases, through `metaobjects::scope`, the matcher `migrate.scope` is read with |
| `shared-model-conformance` | all 15 cases (9 publish, 6 refusal), through `metaobjects::shared_model`, the engine the `shared-model` generator calls (`metaobjects/tests/shared_model_conformance.rs`) |
| `naming-conformance` | all of it |
| `codegen-skip-conformance` | every case the port can meet, on both columns (what `gen` must do and what a local `verify --codegen` may do), including an edited owned generator and a forced CI verify ([ADR-0064](../../spec/decisions/ADR-0064-skip-codegen-when-nothing-changed.md)). The one it cannot meet, about the three-way merge, is named with its reason in the runner; the template cases (a body edited, a body added) run. |
| `rules-check-conformance` | all 16 cases: the diagnostics (severity, code, node address, message text) and the summary of the `verify` business-rules gate, under each case's `rules` and `verify` settings |
| `model-rules-conformance` | all 6 cases: the diagnostics and the summary of the `verify` model-rules hook, with the README's probe rules (`metaobjects/tests/model_rules_conformance.rs`) |
| `systems-conformance` | the rules arm (each Quillhaven repository raises no model-rule finding and no business-rules-gate finding under its own settings), the 12 `"verify"` cases and the 2 `"rules"` cases (`metaobjects-codegen/tests/systems_rules_conformance.rs`); the publish, reader and packages arms and the `"load"` cases are planned (F1-rs) |
| `validation-conformance` | every case, through the generated `validate()`: each payload is read into the generated create body by a probe the real compiler builds |
| `decimal-wire`, `duration-wire` | every vector, against the code the support crate carries |
| `writer-conformance` | every `core` and `rust` case of the code writer ([ADR-0063](../../spec/decisions/ADR-0063-generators-own-layout.md)); each `rust` case is a rustfmt fixed point |
| `template-output-render-conformance` | the welcome page and email, the nested payload and the cross-package payloads, rendered through generated `render-helper` crates that a probe builds; the drift cases fail `gen`, and a body edited after generation fails the render |
| `verify-conformance` | all 45 cases, through `metaobjects_render::verify`, the check `cargo meta verify --templates` runs, with no ledgered case and no Rust expectation file |
| `generator-registry-conformance` | the shipped generators are exactly the registry's `rust` entries, with its tier and layer, and the eject contract's census, completeness and depth hold (ADR-0034 Amendment 8) |
| `render-conformance` | every case, byte-identical through `metaobjects_render::render` (the crate's own Mustache engine); the drift ledger is empty, and a case added to it must still differ |
| `response-verify-conformance` | all 7 cases: the reply check the template gate adds — `ERR_RESPONSE_UNRESOLVED`, and, for an xml prompt, `ERR_RESPONSE_TAG_UNDECLARED` |
| `extract-conformance` | all 58 cases, through `metaobjects_render::extract::extract` |
| `output-prompt-conformance` | all 17 cases in all three `@promptStyle` styles, with the extract round trip, through `metaobjects_render::prompt::render_output_format` |

Three gates have no corpus of their own:

- **The codegen-compile gate.** The small two-package model and the public fitness model are generated
  by every shipped generator, each into a scratch Cargo workspace that `cargo check` builds and
  `rustfmt --check` reads file by file. A probe then uses the generated types and drives the generated
  client and commands over HTTP against a local server that records each request. The workspace
  resolves from a committed lockfile (`metaobjects-codegen/tests/gen-check.lock`), and the gate fails
  when cargo needed a package that lockfile does not name.
- **The scale gate.** Twenty copies of the fitness model, each its own package: the output must be
  exactly twenty times one copy's files and no more than twenty times its bytes, one copy's output has
  a byte budget and a longest-file budget, and all hundred and twenty-three crates must build. The times are
  printed; their ceilings are set far above a normal run and catch a step that stopped scaling, not
  a slow machine.
- **The layout ratchet** (ADR-0063 item 6, `metaobjects-codegen/tests/layout_ratchet.rs`). It parses
  every source file under `metaobjects-codegen/src/` except the writer, which covers the generators and
  the fixed text in `emitted/`, and it fails on a line break or an indentation run typed outside the
  writer. `tests/layout_ratchet/allowlist.json` names the files that write something other than
  generated code (terminal messages, hash input, JSON), each with a reason. The list only shrinks: the
  test compares it with the copy at the branch's merge base.

The API corpora run too, with no ledger in the list-query one:

| Corpus | Rust today |
|---|---|
| `persistence-conformance` | 58 of 62 query scenarios (4 on the ledger), through the generated `repository` crates (see [`repository`](#repository-data-access-on-sqlx)) |
| `list-query-conformance` | all 126 cases, through the list parser `meta_http` ships, with the allowlist derived from the fixture's model as the generator derives it (`tests/list_query_conformance.rs`) |
| `api-contract-conformance` | the generated lane: each sub-corpus's model generated into a project, its routes served on SQLite (and real Postgres with `en-x-icu` for `text-sort-case`) and every scenario sent over HTTP (`tests/api_contract.rs`). `core` 35 scenarios, `declared-sort` 2, `request-key-filters` 6, `write-through` 2, `extended` 5, `groups` 5, `secret-fields` 3, `list-query` 31, `text-sort-case` 7, `key-types` 12, `guarded` 12, `append-only` 2, `operations` 10 of 12, `rules` 16 and one in each of its three settings variants: 151 scenarios. Its ledger lists the sub-corpora not run yet (see [What does not exist yet](#what-does-not-exist-yet)), and a sub-corpus neither run nor ledgered fails the test. There is no hand-rolled reference-server lane: the generated lane is the one that tests a generator. |

### Load benchmark

`load_bench` (a Cargo example) times loading a 20-times model built in memory from the public
conformance fitness model, per load phase and per validation pass, with the peak memory of the
process. Its invocations, the baseline options and the committed baseline are documented in
[`scripts/bench-load/README.md`](../../scripts/bench-load/README.md#rust-load_bench).

[`scripts/bench-load/`](../../scripts/bench-load/README.md) runs this same model through every port,
stage by stage (load and validate, a no-change generation run, a full generation, a one-entity-edit
regeneration, peak memory), so a port's speed can be tracked per feature next to the others.

## What does not exist yet

- **Other generators.** The documentation generators are `metamodel-docs`, `requirements`, `agent-docs` and `docs-site`: there is no
  per-entity reference page generator (`docs`, `api-docs`) and no static export of the explorer. There is no `report-export` generator (`service-routes` lists
  answer `?format=csv`; there is no XML report export). Projections and reports get routes but no
  client or commands yet, and a template over a sourceless `object.projection` payload gets no
  render function.
- **The rest of the API-contract corpus.** The transport passes `core`, `declared-sort`, `request-key-filters`, `write-through`, `extended`,
  `secret-fields`, `list-query`, `text-sort-case`, `key-types`, `guarded`, `append-only`, `operations` and `rules` with its
  settings variants. Two `operations` scenarios are on the runner's own list: an operation's input drops an
  undeclared key and stops at the first missing member, and a query bound to `GET` reads its input
  from the body, not from the query string.
  These sub-corpora are not run yet and are on the runner's ledger
  (`metaobjects-codegen/tests/api_contract.rs`): `tph` and `secret-fields/tph` (single-table
  inheritance), `m2m` (many-to-many traversal; its non-TPH limit and traversal scenarios run in a
  test of their own), `projection` and `report` (`service-routes` generates the routes for all of
  these), `jsonb` (object fields stored as JSON), `decimal`, `duration`, `api-settings`, `enum-default`, `tenant` (tenant
  scoping, which the port refuses) and `guarded/row-check` (`api.rowCheck`, which the port refuses
  too).
- **Other gates.** `verify --codegen`, `verify --templates`, `verify --deps`, the business-rules gate
  and the model-rules gate and the requirement gate are the ones it has. There is no `fmt`.
- **A three-way merge.** A hand-edited generated file is refused by name, as in every port but
  TypeScript, and `cargo meta verify --codegen` fails on it; change the model or own the generator instead.
- **A metadata-driven runtime.** No `ObjectManager` and no web adapter over it: data access is the
  generated store crates, the generated `service` crates run the rules over them, and the generated
  `service-routes` crates serve them.
- **Publication.** The four crates are published on crates.io (since 1.3.0; 1.4.0 is the latest). The lane still
  proves they package (`cargo publish --dry-run`) before each release.

**A note on the name `cargo-meta`.** The crates.io name `cargo-meta` is held by an unrelated crate, so the
CLI package is `metaobjects-cli` and installs a `cargo-meta` binary: the command you type is still
`cargo meta`.

The schema stays where it is for every port: migrations run in the project's own tool or the Node
`meta migrate` reference helper, and database checks in the Node `meta`
([ADR-0015](../../spec/decisions/ADR-0015-single-shared-migrate-engine.md);
[What differs by language](../features/language-differences.md)).

## Build and test

You need `rustup`. The workspace pins its toolchain in `server/rust/rust-toolchain.toml` (1.94.1, with
`rustfmt` and `clippy`), so `cargo` picks it up on its own. `cargo test --locked` runs the corpora,
the unit tests, and the codegen gates (which run `cargo check` on generated crates):

```bash
cd server/rust
cargo build
cargo test --locked
cargo fmt --all --check
cargo clippy --locked --all-targets -- -D warnings
```

The codegen gates build generated crates under `server/rust/target/gen-check/` and write their scratch
projects under `$DEV_SCRATCH` (the system temp directory when it is unset), removing them afterwards.
The first run downloads and builds `reqwest`, `tokio` and `clap` once per checkout; with `sccache` installed,
other checkouts reuse those compiled crates (see [CONTRIBUTING.md](../../CONTRIBUTING.md)). When the generated crates'
dependencies change, refresh the gate's lockfile deliberately. A refresh replaces the lock with
exactly the packages the tests that pin resolved, so a package nothing uses any more drops out; the
generated workspaces build against the committed lock as their pin, so no package version moves. It
must run every test that pins, since each contributes its workspace's resolution. From `server/rust`:

```bash
rm -f metaobjects-codegen/tests/gen-check.lock.new
UPDATE_GEN_LOCK=1 cargo test -p metaobjects-codegen
mv metaobjects-codegen/tests/gen-check.lock.new metaobjects-codegen/tests/gen-check.lock
```

The repository's CI script runs the same steps, plus the `load_bench` and `gen_bench` tables
(printed, never gated on a number):

```bash
scripts/ci-local.sh --only rust
```

A change under `server/rust/` selects the `rust` lane in `scripts/ci-local.sh --affected`, the PR checks
and the local CI. Raise the pinned toolchain deliberately, in its own commit.

Use the crate from a checkout, as a path dependency:

```toml
[dependencies]
metaobjects = { path = "<repo-root>/server/rust/metaobjects" }
```

With vocabulary of your own, `providers::registry_with(&[...])` takes the place of
`default_registry()`.

```rust
use metaobjects::collection::resolve_collection;
use metaobjects::loader::Loader;
use metaobjects::naming::NamingRegistry;
use metaobjects::providers::default_registry;

let registry = default_registry()?;
let collection = resolve_collection(project_dir, None, &NamingRegistry::builtin())?;
let (sources, read_errors) = collection.read_sources();
let result = Loader::new(&registry).load_sources(&sources);
assert!(read_errors.is_empty() && result.errors.is_empty());
```

The API carries no stability promise and may change; read `server/rust/metaobjects/tests/project_load.rs` for a
working call.

## A whole service: `examples/rust-service/`

[`examples/rust-service/`](../../examples/rust-service/README.md) is the port's stand-in estate: a
tasks API with a lifecycle, whose model, store, rules, service and axum routes are generated from one
YAML file, and whose hand-written part is the policy, the caller and the table. The `rust` lane
checks that its committed `generated/` crates are what `gen` writes today (`verify --full`) and runs
its HTTP test.

## A worked codegen exercise: `examples/tasks-axi-rust/`

[`examples/tasks-axi-rust/`](../../examples/tasks-axi-rust/README.md) is an experiment, not a product,
and it is not the port's generator (that is `cargo meta gen`, above; it predates the `commands` generator). It reimplements the read path of an
agent-facing task tracker as a small Rust binary and **generates the Rust for its rows, enums, error
codes, argument parser, help text and dispatcher from a MetaObjects model**, with an owned TypeScript
generator (ADR-0034). The real tool is the oracle: for every implemented command and flag the two print
the same bytes and exit with the same code.

It changes nothing in MetaObjects. Its committed generated crate is the set of golden outputs a
Rust-native generator would have to reproduce, and its README records what the model had to carry. Read
its README, not this page, for what it does and does not do.

## See also

- [ADR-0065: Rust is the sixth port](../../spec/decisions/ADR-0065-rust-is-the-sixth-port.md)
- [Conformance coverage](../CONFORMANCE.md): the corpora, and Rust's standing in them.
- [What differs by language](../features/language-differences.md)
- The other port pages: [TypeScript](typescript.md), [C#](csharp.md), [Java](java.md),
  [Kotlin](kotlin.md), [Python](python.md).

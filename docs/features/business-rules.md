# Business rules: operations, permissions and lifecycles

Declare what your application *does*, beside the entities it does it to:

- **named commands and queries**, with the shapes they take and return;
- **who may run them**, as a permission name;
- **the allowed moves** between the values of a status field.

The model never says *how* an operation works. That is code. The model says where a decision
is needed, which moves are legal, and what a command may return, so all three can be checked.

**What 1.3.0 ships.** The vocabulary, checked when it loads and by `verify`, in all six ports.
It is a provider pack, composed by default: see
[Where vocabulary lives](extending-with-providers.md#where-vocabulary-lives).
The Rust port loads the vocabulary and runs the same loader rules, and its `verify` runs the
same rules gate, held to `fixtures/rules-check-conformance/` ([Rust port](../ports/rust.md)).
A requirement can claim an operation or a transition. The flat generators generate nothing from
the vocabulary. The layer generators of ADR-0067 do, and an app adds them to its generator list as
it adds any generator. The first is `rules-names`, which writes the states, transitions,
permissions and error codes as constants: in `1.4.0` it ships in TypeScript, C# and Rust, and in
Java, Kotlin and Python in the next release (see
[The names layer](#the-names-layer-typescript) and each port's page). The second is `contract-types`: in
TypeScript it writes the shapes and errors an operation takes and returns (see
[The contract types layer](#the-contract-types-layer-typescript)), in C# each entity's create and
update records ([C# port](../ports/csharp.md)), and in Rust `<pkg>_contract` for packages that
declare rules ([Rust port](../ports/rust.md)); Java, Kotlin and Python have no `contract-types`
generator. The TypeScript runtime makes the
guarded update a transition writes, `ObjectManager.guardedUpdate`, held to the shared
persistence scenario `guarded-update.yaml`. The service layer starts in TypeScript: `service` writes
each package's derived list, get, create, update and delete, every write in one transaction with the
declared write rules, behind a thin Fastify transport (`service-routes`) or Hono transport
(`service-routes-hono`) that answers the shared API tests as the flat routes do (see
[The service layer](#the-service-layer-typescript)). The Rust `service` generator writes the same
operations and checks over its generated store, behind the opt-in axum transport `service-routes`,
which answers the same shared API tests ([Rust port](../ports/rust.md)). It also writes a command per transition and a
shell per declared command and query, and enforces at run time what this page declares: the
permission point, the state check, the guarded update, `state_managed` and the declared errors, held to the shared API tests' `rules/` corpus. Java, Kotlin, Python and C# mount value-object-returning declared
commands and queries alone: their `service` writes a bodies interface, a policy and a service that
asks it, behind a Spring, FastAPI or ASP.NET Core `service-routes` ([Java port](../ports/java.md#declared-operations--service-and-service-routes), [Python port](../ports/python.md#declared-operations--service-and-service-routes), [C# port](../ports/csharp.md#declared-operations-and-guarded-crud--service-service-routes-and-apiguard)),
held to the shared API tests' `operations/` corpus, and refuses an operation that needs the service
layer they do not have yet (`@transitions` or a command whose `@outputRef` is its target entity, `FR-024`). A lifecycle in a project that wires no service generator covering it is
named by Node `meta verify` as an advisory (rule `unenforced-lifecycle`, never an exit code); the
flat routes enforce nothing. Every flat generator writes byte-identical code for
a model with this vocabulary and the same model without it. The design is [ADR-0066](../../spec/decisions/ADR-0066-business-rules-operations-and-lifecycles.md).

**Experimental.** This vocabulary, its loader rules, its `verify` checks and its settings may
change in a MINOR, including removals and renames, until generated services run on it in an
adopter estate ([compatibility policy](../compatibility-policy.md)). A model that declares none
of it is unaffected.

## An example

```yaml
metadata:
  package: acme::purchasing
  children:
    - object.entity:
        name: PurchaseRequest
        children:
          - source.rdb: { table: purchase_requests }
          - field.long: { name: id }
          - identity.primary: { name: pk, fields: [id] }
          - field.long: { name: total }
          - field.enum:
              name: status
              values: [draft, submitted, approved, rejected]
              default: draft                       # the initial state
              children:
                - transition.action: { name: submit, from: [draft], to: submitted }
                - transition.action:
                    name: approve
                    from: [submitted]
                    to: approved
                    condition: { op: lte, left: { field: total }, right: { value: 50000 } }
                - transition.action: { name: reject, from: [submitted], to: rejected }

    - object.value:
        name: DecisionInput
        children:
          - field.long: { name: requestId, extends: PurchaseRequest.id }   # borrows the key: the target is derived

    - api.operational:
        name: Purchasing
        children:
          - operation.command:
              name: decide
              inputRef: DecisionInput
              transitions: [approve, reject]       # claims both: they derive no command of their own
              permission: purchasing.decide        # so this is the permission that guards them
              errors: [limit_exceeded]
          - operation.query:
              name: openRequests
              outputRef: PurchaseRequest
              many: true
              public: true
```

## Operations

An `api.operational` is a named, packaged surface at the top of a document. Its children are
operations:

- **`operation.command`** changes state. It takes an `object.value` as input.
- **`operation.query`** reads. It returns an entity, a projection or a value.

| Attribute | On | Meaning |
|---|---|---|
| `inputRef` | both | The input, an `object.value`. A query whose only parameter is its target's key needs none. |
| `outputRef` | both | What it returns: an `object.entity`, `object.projection` or `object.value`. |
| `many` | query | It returns a list, with the filter, sort and paging contract of a generated list. |
| `objectRef` | both | The target entity. Declare it only when it cannot be derived (below). |
| `transitions` | command | The transitions of its target that it may make. |
| `permission` | both | The permission name the policy is asked about: a dotted identifier path such as `purchasing.approve`. Several operations may share one. |
| `public` | both | `true`: no permission check. Cannot be combined with `permission`. |
| `errors` | command | The business errors its body may return, as lower snake case codes. |

**The target entity is derived** when it can be:

1. from the one entity whose whole primary key the input borrows, each key field extended by
   exactly one field of the input (`requestId extends PurchaseRequest.id` above). An input that
   borrows part of a composite key, one key field twice (`fromId` and `toId`), or the keys of
   two entities derives nothing from the input. A list of keys (`isArray: true` with
   `extends: Purchase.id`) derives the entity too, and means many rows (below);
2. else from the output: an entity is its own target, and a projection's target is its base
   entity.

Declare `objectRef` only for an operation with nothing to derive from, such as a command that
creates or imports. When you declare it and a target also derives, the two must agree.

**One row or many.** An input that borrows the key as a single field addresses one row, at
`/<collection>/{key}/<operation>`. An input that borrows it as a list addresses many rows, at
`/<collection>/<operation>`, and the keys stay in the body:

```yaml
- object.value:
    name: ArchivePurchasesInput
    children:
      - field.uuid: { name: purchaseIds, isArray: true, required: true, extends: Purchase.id }
- operation.command: { name: archivePurchases, inputRef: ArchivePurchasesInput }
```

In TypeScript and Rust the service loads and locks every row the list names before the body runs,
each key once, and the body gets them as `ctx.rows` (Rust: `rows`). It is all or nothing: one key
that is missing, or hidden by tenant scoping, answers `404` for the whole request, and one row the
policy or the lifecycle refuses refuses them all. An empty list acts on no rows and succeeds; add
`validator.array` with a `min` to refuse it. Such a command cannot return its target entity,
because there is no single row to answer with. The other languages hand the list to the body and
refuse to generate where a row check would be needed. The generated list offers the command as a
[bulk action](screens-shared-file.md).

The list field inherits what the key declares. When the key is `filterable` or `sortable`, write
`filterable: false` and `sortable: false` on the list field, because a list can be neither. When
the key declares several views, name the form's view with a `view.*` child named `form`.

**`binding.rest`** is an optional child of an operation that overrides the derived HTTP
binding:

- `method` is one of `GET`, `POST`, `PUT`, `PATCH`, `DELETE`. When absent, a query is `GET` and
  a command is `POST`.
- `path` is a path template. Its `{placeholders}` must be the target's key fields when the
  operation addresses one row by key, and must be empty when it does not. Two declared bindings
  of one API may not have the same method and path.

Most models never write a binding.

## Eventing and batch APIs

Two more API kinds sit beside `api.operational`, experimental since 1.4.0. The `api` subtype is
the interaction model and the binding is the protocol (ADR-0030). None of the operation rules
above, except O1, reads them: an event, export or import is not a command or a query, has no
target entity, claims no transition and derives no permission name. Nothing is generated from
them yet, and every port's API generators skip them.

| API | Operations | Binding |
|---|---|---|
| `api.eventing`: the provider publishes that something happened | `operation.event` (`outputRef` is the payload; `key` is the payload field whose events stay in order) | `binding.messaging` (`protocol`, optional: `kafka`, `amqp`, `mqtt`, `sqs`) |
| `api.batch`: a dataset delivered as a file on a schedule | `operation.export` (`outputRef`, `frequency`, `availableBy`), `operation.import` (`inputRef`, `frequency`) | `binding.file` |

An app names the APIs it hosts with `provides`. A `resource.stream` or `resource.queue` names the
eventing APIs that travel on it with `carries`, and a `resource.objectStore` names the batch APIs
whose files it holds; a `carries` that names the other kind is `ERR_REF_WRONG_KIND`. An `app.job`
names the entity or projection it reads its rows from with `extracts`.

### What starts a job, and holding another system's token

An `app.job` declares what starts it beside `@schedule`:

- **`@onMessages`**: a list of `resource.queue` nodes of the same system (`ERR_TRIGGER_OTHER_SYSTEM`
  if another system's queue is named).
- **`@onEvents`**: a list of `operation.event` nodes (from any system).
- **`@onFiles`**: a list of `resource.objectStore` nodes of the same system (`ERR_TRIGGER_OTHER_SYSTEM`
  if another system's store is named).

A job may declare several of these and a `@schedule` too. **A grant never starts an app**: holding
`grant.queue @access: consume` or `grant.objectStore @access: read` says the role is allowed to
read, not that new messages or files launch the job. A job with none of `@onMessages`, `@onEvents`,
`@onFiles` and no `@schedule` runs only when someone runs it.

`meta verify` checks every trigger under the `triggers` model rule (`ERR_TRIGGER_NOT_GRANTED`): the
job's `@runsAs` role (directly or through `@memberOf` groups) must hold a `grant.queue` with
`consume` on each `@onMessages` queue, a `grant.api` covering each `@onEvents` event (or a
`grant.stream` / `grant.queue` with `consume` on a same-system resource carrying the event's API),
and a `grant.objectStore` with `read`, `readWrite` or `manage` on each `@onFiles` store.

A `role.service` that presents a `role.token` issued by another system names it in **`@holds`**. The
loader refuses any token whose `@heldBy` does not name the service role's system
(`ERR_TOKEN_NOT_HELD_BY_SYSTEM`), so the owner of the token still decides who may hold it. `@heldBy`
always names an organization or system, never a role.

`frequency` is `hourly`, `daily`, `weekly` or `monthly`. `availableBy` is the UTC time each new
file is in place by, and its form follows the frequency:

| `frequency` | `availableBy` | Example |
|---|---|---|
| `hourly` | `:MM`, minutes past each hour | `:15` |
| `daily` | `HH:MM` | `03:00` |
| `weekly` | `Ddd HH:MM`, the day one of `Mon` to `Sun` | `Mon 06:00` |
| `monthly` | `D HH:MM`, the day of the month from 1 to 28 | `1 06:00` |

**The file conventions of `binding.file`.** No standard covers them, so they are pinned here:

- `transport`: `sftp` or `objectStore`. The provider always hosts the files, in the object store
  that carries the API; the transport is how the other party reaches them. `path` is the folder.
- `fileName` may hold two placeholders. `{date}` is the UTC date on which the run that writes
  the file started, `YYYY-MM-DD` (`2026-12-03`). `{timestamp}` is the UTC time that run started,
  to the second, `YYYYMMDDTHHMMSSZ` (`20261203T020000Z`). A run that writes a past day again uses
  that day's date.
- `format`: `csv`, `jsonLines` or `parquet`. A CSV file is RFC 4180: a comma between fields, CRLF
  after every line, UTF-8 with no byte order mark, and a first line of field names. A field is
  quoted only when it holds a comma, a quote, CR or LF, and a quote inside a quoted field is doubled.
  An empty string is the one exception: it is always quoted (`""`), so that it differs from null,
  which is an empty field. An object, a map and any array is its JSON text, quoted by the same
  rule. Every other value is written in the canonical form of the REST wire contract
  ([api-contract.md](api-contract.md) and
  [`normalization.md`](../../fixtures/persistence-conformance/normalization.md)), whatever the
  project's `wire` setting. Among that contract's forms: a timestamp ends in `Z` and one with
  `@localTime` has no zone suffix; a time or timestamp carries a fraction of a second only when it
  is nonzero, at millisecond resolution, truncated, with no trailing zeros; a decimal is the
  canonical string of
  [ADR-0019 Amendment 1](../../spec/decisions/ADR-0019-runtime-return-type-contract.md) (plain
  notation, no exponent, no trailing fraction zeros, zero as `0`); a currency amount is an integer
  in minor units.
  `jsonLines` is one JSON object per line, UTF-8, LF after each.
- `compression`: `none` (the default) or `gzip`.
- `completion`: how a reader knows a file is whole. `rename`: it appears under its final name
  only once complete. `marker`: an empty object named the file's name plus `.done` is put beside
  it afterwards. `none` (the default): nothing.
- `encryption`: `none` (the default) or `pgp`.

A fixed-width format is not offered: nothing can yet state a column's width, padding or
alignment.

## Lifecycles

A `transition.action` is a child of a `field.enum` on an `object.entity`. An enum field with at
least one transition **is** a lifecycle. Nothing else needs declaring, because the rest is
derived:

| Derived | From |
|---|---|
| The states | the enum's `values` |
| The initial state | the enum's `default` (required once the field has a transition) |
| The terminal states | the members no transition leaves |
| A transition's command | every transition that no declared command lists in `transitions` gets a command of its own name (setting `rules.lifecycle.commands`) |

| Attribute | Meaning |
|---|---|
| `from` | The states the move starts from: members of the enum. |
| `to` | The state it ends in. It may be one of `from`, which records an action that changes nothing. |
| `condition` | A guard over the entity's own fields, in the same grammar as a cross-field validator's `condition`. |
| `permission`, `public` | As on operations. They apply to the transition's derived command only: when a declared command claims the transition, the command's own `permission` guards it, and `verify` warns that the transition's is never read. |

A transition declared on an abstract base entity's field belongs to every entity that extends
it. It does not belong to an entity whose field merely `extends` the lifecycle field: a status
history table that borrows the enum's values has no lifecycle. An entity that extends the base
and redeclares the field must extend the base's field too, or the loader refuses it
(`ERR_LIFECYCLE_REDECLARED`). `transition.timed`, a move made by time rather than by a command, is reserved and not yet
registered.

**A lifecycle on an entity with no source is inert.** It loads and is checked for shape, but
nothing is derived from it until the entity gets a source, declared or inherited; from then on
the source must be writable. A library's core layer, which declares no source, can carry its
lifecycles this way, and its `db` layer makes them live.

**Permission names.** Every operation and every derived command asks the project's policy
about a permission name. A declared `permission` is a dotted identifier path: names of letters,
digits and `_` joined by `.`, such as `purchasing.approve`. When `permission` is absent, the name
is derived and includes its owner:

- a declared operation: `<package>.<operation>`, with its API's package. Operation names are
  unique across the APIs of a package, so two operations never share one by accident. Two
  APIs may expose the same operation by declaring it identically, and then share its name;
- a transition's derived command: `<package>.<Entity>.<transition>`, so `Order.cancel` and
  `Invoice.cancel` ask about different permissions. Above, `submit` derives
  `acme::purchasing.PurchaseRequest.submit`;
- under `api.guard: required` ([ADR-0066 Amendment 1](../../spec/decisions/ADR-0066-business-rules-operations-and-lifecycles.md#amendment-1-2026-12-19-derived-crud-permission-points-apiguard-and-the-401-rule)),
  every derived CRUD route: `<package>.<Entity>.<verb>` (`list`, `get`, `create`, `update`,
  `delete`, with `PUT` asking `update`, M:N traversals asking the target's `list`, and TPH
  subtypes, projections and reports asking under their own names). Derived CRUD points pass the
  permission name and actor (never a row, unless [`api.rowCheck`](api-contract.md#one-record-at-a-time-apirowcheck-adr-0073) is on) and are exempt from `WARN_PERMISSION_DERIVED_NAME` and
  `rules.permissions.names: require`. Across every permission point, a refusal with no actor
  answers `401 {"error": "unauthenticated"}` and a refusal with an actor answers
  `403 {"error": "forbidden"}` (pinned by `fixtures/api-contract-conformance/guarded/`; each port
  wires it in its guarded-routes PR).

A package prefix may use `::`, so a derived name can be declared as it is. A derived name
changes when the operation, transition or entity is renamed, which moves access. When the rename is
recorded with [`@renamedFrom`](migrations-and-drift.md#renames-and-populated-tables), `verify` lists
each old and new permission name (`WARN_RENAMED_FROM_PERMISSION`). The
setting `rules.permissions.names` makes `verify` warn about derived names, or fail on them.
The setting judges only what the project owns. An operation that one of the project's
[dependencies](metadata-dependencies.md) declares is the publisher's contract, which the project
cannot change, so `verify` never reports it. The same applies to the command derived from a
dependency's transition for a dependency's entity. An operation or transition that the project
adds by overlay is the project's own and is reported. So is the command derived for a project
entity that extends a dependency's entity.

## What the loader refuses

| Rule | Code | When |
|---|---|---|
| L1 | `ERR_TRANSITION_NOT_ON_ENTITY` | A transition on a field that is not a field of an `object.entity`: a document-root field, or a field of a value, projection or report. |
| L2 | `ERR_TRANSITION_NOT_ON_ENTITY` | A concrete entity has a lifecycle and a source, but no writable one. An entity with no relational source (none, or only `source.document` / `source.search`) is not refused: its lifecycle is inert. |
| L3 | `ERR_LIFECYCLE_NO_INITIAL` | An enum field with transitions has no `default`. |
| L4 | `ERR_TRANSITION_UNKNOWN_STATE` | A `from` or `to` value is not one of the enum's `values`. |
| L5, O0 | `ERR_TRANSITION_NAME_COLLISION` | A transition or an operation is named `create`, `get`, `list`, `update` or `delete`, in any case. |
| L6 | `ERR_TRANSITION_NAME_COLLISION` | Two transitions of one entity share a name, across all its lifecycles, compared without case. |
| L7 | `ERR_BAD_ATTR_VALUE` | A `condition` names a field the entity does not have, or is not boolean. |
| L8 | `ERR_BAD_ATTR_VALUE` | A transition's `from` is empty. |
| L9 | `ERR_BAD_ATTR_VALUE` | The lifecycle field is an array (`isArray: true`). |
| L10 | `ERR_LIFECYCLE_REDECLARED` | An entity redeclares an inherited lifecycle field without extending it, dropping the base's transitions. |
| P1 | `ERR_PERMISSION_PUBLIC_CONFLICT` | `public: true` together with `permission`. |
| P2 | `ERR_BAD_ATTR_VALUE` | A `permission` is not a dotted identifier path. |
| O1 | `ERR_OPERATION_SHAPE` | `inputRef` is not an `object.value`, or `outputRef` is not an entity, projection or value. |
| O2 | `ERR_OPERATION_TARGET_UNRESOLVED` | `objectRef` is not an `object.entity`, or a command lists `transitions` and has no target. |
| O3 | `ERR_OPERATION_TARGET_MISMATCH` | A declared `objectRef` disagrees with the derived target. |
| O4 | `ERR_OPERATION_UNKNOWN_TRANSITION` | A `transitions` name is not a transition of the target. |
| O5 | `ERR_BAD_ATTR_VALUE` | An `errors` code is not lower snake case, is listed twice, or is one the route answers itself: `not_found`, `forbidden`, `invalid_transition`, `transition_condition_failed`, `state_managed`, `validation`, `invalid_json`, `invalid_id`, `method_not_allowed`, `constraint_violation`, `internal`. |
| O6 | `ERR_TRANSITION_NAME_COLLISION` | Two operations of one package share a name, compared without case, in one API or across the package's APIs. One operation declared in two files merges and is not refused. Neither is one operation declared identically in two APIs (a `v1` beside a `v2`): same name, subtype and every operation attribute; only the bindings may differ. |
| P3 | `ERR_TRANSITION_NAME_COLLISION` | Two permission points ask about one permission name and at least one name is derived: an operation named `Order.open`, or one declaring `permission: p.Order.open`, beside the `open` transition of `Order` in `p`. Names are compared exactly as the policy receives them: `::` and `.` are different things in the metadata, so an `open` operation in package `p::Order` (`p::Order.open`) does not collide with that transition (`p.Order.open`). Two declared `permission` values may be equal. |
| B1 | `ERR_BINDING_PATH_MISMATCH` | A `binding.rest` `path` has the wrong placeholders. |
| B2 | `ERR_BINDING_PATH_MISMATCH` | Two declared bindings of one API have the same method (declared or derived) and the same path, ignoring placeholder names. |
| D1 | `ERR_BAD_ATTR_VALUE` | An `operation.export` `availableBy` does not have the form its `frequency` gives. |
| D2 | `ERR_BAD_ATTR_VALUE` | A `binding.file` `fileName` holds a placeholder other than `{date}` or `{timestamp}`, or an unmatched brace. |
| D3 | `ERR_BAD_ATTR_VALUE` | An `operation.event` `key` is not a field of the object its `outputRef` names (inherited fields count). |

Names are compared without case (L5 and O0, L6, O6) because each one becomes a command, a permission
constant and a file, and those collide on a case-folding target. P3 compares permission names
exactly, as the policy receives them.

Some refusals come from the registry:

- `many` on a command is `ERR_UNKNOWN_ATTR`.
- A `method` outside its set is `ERR_BAD_ATTR_VALUE`.
- An authored `operation.base` is `ERR_ABSTRACT_SUBTYPE_AUTHORED`.
- An `api.operational` anywhere but the top of a document is `ERR_CHILD_NOT_ALLOWED`.

Each case is pinned in `fixtures/conformance/` (`error-rules-*`).

## What `verify` reports

`verify` in every port runs a rules gate. When the model declares an operation or a
transition, it prints one line:

```
meta verify — rules: 2 operation(s), 1 lifecycle(s) with 3 transition(s).
```

and reports:

| Code | Severity | When |
|---|---|---|
| `WARN_LIFECYCLE_UNREACHABLE_STATE` | `verify.lifecycle.unreachable` | A state no chain of transitions reaches from the initial state. |
| `WARN_LIFECYCLE_INITIAL_TERMINAL` | warn | The initial state is terminal, so no row can ever move. |
| `WARN_TRANSITION_UNREACHABLE` | `verify.lifecycle.unreachable` | A transition whose every `from` state is unreachable. |
| `WARN_TRANSITION_PERMISSION_SHADOWED` | warn | A transition declares `permission` or `public: true` but derives no command of its own (every carrier's transition is claimed by a declared command, or `rules.lifecycle.commands` is `none`), so nothing reads it. |
| `WARN_DERIVED_COMMAND_BYPASSES_DECLARED` | warn, under `rules.lifecycle.commands: all` only | A transition a declared command claims also derives a command of its own, which makes the same transition without running the declared command's body (the business rule) and asks about the derived permission name. Use `unclaimed` (the default) unless you want both entry points. |
| `WARN_PERMISSION_DERIVED_NAME` | `rules.permissions.names` | An operation, or a transition that derives a command, relies on a derived permission name. The message names it. A transition on an entity with no source derives no command and is not reported. |

An error-severity finding fails the run. A model with no operation and no transition sees no
line and no finding. The cases are in `fixtures/rules-check-conformance/`.

## Settings

These go in `.metaobjects/config.json`, and every port reads them. When a key is absent, the
setting behaves as it does today.

| Setting | Values | When absent | Effect |
|---|---|---|---|
| `rules.permissions.names` | `derive`, `advise`, `require` | `derive` | `derive` accepts derived permission names. `advise` warns about each one. `require` fails `verify` on each one, and the TypeScript, C#, Java, Kotlin, Python and Rust service generators refuse to generate such a point, naming the permission it would derive. |
| `rules.lifecycle.commands` | `unclaimed`, `all`, `none` | `unclaimed` | Which transitions derive a command of their own, and so are permission points: those no declared command claims, every one, or none. A command claims a transition for its target entity and every entity extending it. |
| `rules.lifecycle.create` | `initial`, `any` | `initial` | Whether a create may start a row in a state other than the initial one. Under `initial` the generated service fills an omitted state with the initial one and answers a different one 409 `state_managed`; under `any` it accepts any state of the lifecycle. The TypeScript and Rust services act on it; ports without a lifecycle service layer have nothing to act on. |
| `verify.lifecycle.unreachable` | `warn`, `error`, `off` | `warn` | The severity of the two reachability checks. `off` skips them. |

```json
{
  "rules": {
    "permissions": { "names": "advise" },
    "lifecycle": { "commands": "unclaimed", "create": "initial" }
  },
  "verify": { "lifecycle": { "unreachable": "warn" } }
}
```

## The names layer (TypeScript)

`rulesNamesFile()` (stable name `rules-names`, ejectable like any reference generator) writes one
`rules.names.ts` per metadata package that declares a lifecycle or an operation, under the
package's directory (`acme/purchasing/rules.names.ts`) in either output layout. A package without
the vocabulary gets no file. With a `filter`, an entry writes the operations whose target its filter
keeps (the target derived from the operation's input, output or `@objectRef`, as the service layer
derives it). An operation with no target to derive, such as a query from one `object.value` to
another, goes with its package: a filtered entry writes it when its filter keeps an object of that
package, and when every entry is filtered and none does, `meta gen` warns and names it. An unfiltered
entry writes every operation, as before. Hand-written code (a command body, a policy, a grant table) imports
these instead of writing a state, a transition, a permission or an error code as a string, so a
rename in the model stops it compiling:

```ts
export const PurchaseRequestStatusLifecycle = {
  field: "status",
  states: ["draft", "submitted", "approved", "rejected"],
  initial: "draft",
  terminal: ["approved", "rejected"],
  transitions: {
    submit: { from: ["draft"], to: "submitted" },
    approve: { from: ["submitted"], to: "approved" },
    reject: { from: ["submitted"], to: "rejected" },
  },
} as const;
export type PurchaseRequestStatusState = (typeof PurchaseRequestStatusLifecycle.states)[number];
export type PurchaseRequestStatusTransition = keyof typeof PurchaseRequestStatusLifecycle.transitions;

export const PurchaseRequestCommands = {
  submit: { lifecycle: "status", permission: "acme::purchasing.PurchaseRequest.submit" },
} as const;

export const Operations = {
  decide: { name: "decide", api: "acme::purchasing::Purchasing", kind: "command", permission: "purchasing.decide", transitions: ["approve", "reject"], errors: ["over_budget", "already_decided"] },
  openRequests: { name: "openRequests", api: "acme::purchasing::Purchasing", kind: "query", public: true },
} as const;

export const Permissions = ["acme::purchasing.PurchaseRequest.submit", "purchasing.decide"] as const;
export type Permission = (typeof Permissions)[number];
export const BusinessErrors = ["already_decided", "over_budget"] as const;
```

The file also carries `ShellErrors`, the codes the enforcing shell answers with on its own. What
is derived (the terminal states, which transitions get a command under `rules.lifecycle.commands`,
each derived permission name) comes from the same functions `verify`'s rules gate uses, so the
constant and a `verify` message name the same thing. The file ends in `.names.ts`, so
`meta verify --codegen` treats a hand edit in it as drift, as it does for `<Entity>.names.ts`.

## The contract types layer (TypeScript)

`contractTypes()` (stable name `contract-types`, ejectable) writes the shapes a caller and a
service exchange, with no persistence mapping in them, so a transport, a client or a job can import
them without the ORM. Each module imports `zod` and nothing else. Beside where the entity generator
writes `<Name>.ts`, it writes:

- `<Entity>.contract.ts` for each entity with a `source.rdb`, or with a primary identity and no
  relational source (a keyed sourceless entity, such as a remote API resource): the read schema and type (`<Entity>Schema`,
  `<Entity>`, a row as the store returns it), the create and update schemas with their validation
  (`<Entity>InsertSchema`, `<Entity>UpdateSchema`) and the typed `<Entity>Create` and
  `<Entity>Patch`. A keyed sourceless entity has no store row, so in place of the read schema and
  type it gets the interface `<Entity>` with its primary key fields required (matching
  `plain-contracts.ts`) and no `<Entity>Schema`. A TPH subtype's read schema pins its
  discriminator, and a TPH base's read type is the union of its subtypes';
- `<Projection>.contract.ts` for each projection: its read schema and type, and nothing a caller
  sends;
- the value module of each value object those shapes or an operation reach, byte for byte the
  entity generator's, so the two collapse into one file when both run;
- `<pkg path>/operations.contract.ts` for each package that declares operations, under the
  package's directory in either layout;
- `errors.contract.ts` at the target root: the wire error bodies.

For the example's `decide` command and its queries:

```ts
/** `decide` (command). */
export const DecideInputSchema = DecisionInputInsertSchema;
export type DecideInput = z.input<typeof DecisionInputInsertSchema>;
export type DecideBusinessError = "over_budget" | "already_decided";
export type DecideError = ErrorBody<ShellErrorCode | ContractErrorCode | DecideBusinessError>;

/** `openRequests` (query). */
export type OpenRequestsOutput = readonly RequestSummary[];
export type OpenRequestsBusinessError = never;
export type OpenRequestsError = ErrorBody<ShellErrorCode | ContractErrorCode | OpenRequestsBusinessError>;
```

`errors.contract.ts` carries the shell's codes (`ShellErrorCodes`) and the API contract's
(`ContractErrorCodes`), the HTTP status of each fixed code (`ErrorStatus`), and the bodies:
`ErrorBody`, `ValidationErrorBody` with its `issues`, and `ConstraintViolationBody` with its
`constraint` kind (see [API contract](api-contract.md)). It gives no status for a business error a
command declares; that is the service shell's to answer. A key a derived command or a keyed query
takes is not here either: the service generator decides its parameters.

## Contracts with no run-time dependency (TypeScript)

`plainContracts()` (stable name `plain-contracts`, ejectable; **preview**) is for a package that uses MetaObjects
at development time only and may not add a dependency to what it ships. It writes TypeScript
interfaces and parsers, and no generated file imports a package, `zod` included:

- `<Name>.plain.ts` for each entity (with a store or without), projection, value object and
  discriminator base. Each shape gets an interface and a `parse<Name>()`: a stored entity has
  `<Entity>` (a row), `<Entity>Create` and `<Entity>Patch`; a value object has `<Name>` (as it is read)
  and `<Name>Create` (as it is sent); a discriminator base is the union of its subtypes, told apart
  by the discriminator;
- `plain-contracts.ts`, the readers the modules share, and `enums.plain.ts` when objects share an
  enum, both at the target root.

Two packages that each declare an object of the same short name need `outputLayout: "package"`, since
in the flat layout both would write one `<Name>.plain.ts`; `meta gen` refuses the run.

```ts
import { parseOrderCreate } from "./generated/acme/shop/Order.plain.js";

const order = parseOrderCreate(JSON.parse(text));
if (order.ok) save(order.value);
else for (const p of order.problems) console.error(p.path.join("."), p.message);
```

The parsers enforce the rules the Zod contracts enforce (required members, enums, lengths, patterns,
ranges, formats, nested objects, arrays, maps and cross-field rules) and list every problem with its
path. A test holds the two to the same verdict on the same inputs. A member the model does not declare
is ignored. Three things differ from the Zod contracts: a create or patch parser does not fill in
`@autoSet` members, a discriminator base's create shape names its subtype, and operations, reports and
wire error bodies are not written.

How a value object's optional member reads when it has no value follows the project's
[`wire.nullMembers`](api-contract.md#the-wire-setting), as the JSON Schema output does: absent with
`omit`, always there and nullable with `emit`, and absent or `null` by default. `<Name>Create` does not
follow the setting; it accepts what the Zod `<Name>InsertSchema` accepts, which is an absent member
and never a `null` one. An entity stored in a table with a member that is not required also gets
`<Entity>CreateWithNulls` and `parse<Entity>CreateWithNulls`, which take `null` for those members, as a
create does.

`meta init --with-plain-contracts` scaffolds a project of this kind: `plainContracts()` writing to
`src/contracts` in a target with `runtime: false`, the MetaObjects packages in `devDependencies` only,
and no ORM, zod or database driver.

### The same rules from a shell script

`meta validate <Object> [file]` (Node `meta` only; **preview**) checks a JSON document against one
object of the model. It runs the parser `plainContracts()` writes for that object, whether or not the
project generates it. With no file, or `-`, it reads stdin; `--jsonl` checks one document per line.

```bash
set -o pipefail
jq -c '.orders[]' export.json | meta validate Order --jsonl || exit 1
```

Each problem is one `<file>:<line>: <path>: <reason>` line on stderr, for example
`stdin:3: lines[1].sku: is required (a string)`. stdout carries the result as one document in the `--format` chosen
(TOON by default in a pipe, `--format json` for `jq`). The command exits 0 when every document is
valid, 1 when one is not, and 2 when nothing was checked: an unknown object, a file that cannot be
read, a model that does not load. A `--jsonl` input with no documents is valid and exits 0, so keep
`pipefail`: without it, a failed `jq` passes the check.

A stored entity is checked as a create (`<Entity>Create`), and any other object as itself. Use the full
name (`acme::shop::Order`) when two packages have an object of that name.

It checks the form the TypeScript port puts on the wire, with the project's `wire.nullMembers`
applied. Another port's default JSON can differ, a C# decimal written as a number for one. To check
JSON that another language writes or reads, generate JSON Schema instead
([contract emitters](contract-emitters.md)).

## The service layer (TypeScript)

`serviceFile()` (stable name `service`, layer `service`, ejectable) writes the layer a route, a job
or an agent tool calls (ADR-0067 layer 4): one module per metadata package, under the package's
directory in either layout.

- `<pkg path>/service/<operation>.ts`: one function per operation, `(deps, ...args, opts) =>
  OpResult`. Each concrete entity with a writable table and a single-field key gets five:
  `list<Plural>`, `get<Entity>`, `create<Entity>`, `update<Entity>` and `delete<Entity>`.
- `<pkg path>/service/index.ts`: `ServiceDeps` (the database, and the hand-written pieces below),
  the `<Pkg>Service` interface, `create<Pkg>Service(deps)` that binds the operations to it, and
  each entity's wire mapper.

By default every write runs in one transaction (Cloudflare D1 is the exception, below), in
ADR-0067's order: load the row under a row lock (`not_found` when there is none), validate the input
and stamp what the model declares (ADR-0045: `@autoSet`, write-once fields, server-owned and unknown
keys), then write it. A caller that runs several operations atomically passes its own transaction as
`opts.tx`, and each operation runs in a savepoint inside it. A refusal rolls the transaction back. A
query opens no write transaction. An operation answers an `OpResult`: the value, or a failure
carrying the code and the HTTP status the [API contract](api-contract.md) gives it, so every
transport maps it the same way.

On SQLite the service takes a sync or an async Drizzle driver, as the flat generators do. An async
one (libsql) runs Drizzle's own transaction. A sync one (bun:sqlite, better-sqlite3) cannot: its
`transaction()` commits when its callback returns, at the first `await`. So the runtime drives the
transaction with statements (`BEGIN IMMEDIATE`, `COMMIT`, `ROLLBACK`) and runs one at a time on each
database handle, since SQLite has one writer; a read waits for the transaction in flight. A job that
runs several operations atomically on any driver opens the transaction with
`withWriteTransaction(db, async (tx) => ...)` from `@metaobjectsdev/runtime-ts/service` and passes
`tx` as each operation's `opts.tx`. On a sync driver every operation inside must be passed that
`tx`: one that is not waits for the transaction it is inside, and never runs.

Cloudflare D1 holds no transaction across application code: it refuses the `BEGIN` the service
opens. Generate its service with `serviceFile({ interactiveTransactions: false })` (ADR-0067 §4).
That service opens no transaction. Each derived write is its one statement after the load and the
checks, and a transition is its guarded update, which needs no transaction to hold. There are no
`<Pkg>Hooks` and no `<Pkg>Events`, since a hook's refusal could not undo the write it followed. A
package that declares a command fails generation with `ERR_STORE_NO_INTERACTIVE_TX`, naming the
package, the command and the option; queries are generated as usual.

`serviceRoutesFile()` (stable name `service-routes`, layer `api`, Fastify) writes the thin
transport (layer 5) beside it, `<pkg path>/transport/fastify.ts`: one plugin per package,
registered with the service it calls. Each route parses the request, calls one operation and
sends what it answered; it holds no rules and no database handle. `serviceRoutesHonoFile()`
(stable name `service-routes-hono`) writes the same routes for Hono, `<pkg path>/transport/hono.ts`,
as one function per package that adds them to your app: `shopServiceHonoRoutes(app, { service })`.

```ts
import { createShopService } from "./generated/acme/shop/service/index.js";
import { shopServiceRoutes } from "./generated/acme/shop/transport/fastify.js";
import { withWriteTransaction } from "@metaobjectsdev/runtime-ts/service";

const service = createShopService({ db });
await app.register(shopServiceRoutes, { service });

// A job calls the same operations, here two in one transaction (on any driver):
await withWriteTransaction(db, async (tx) => {
  await service.createOrder({ title: "first" }, { tx });
  await service.createOrder({ title: "second" }, { tx });
});
```

A new project gets the recommended list with `meta init --with-services`: `entityFile()`,
`rulesNamesFile()`, `contractTypes()`, `serviceFile()` and `serviceRoutesFile()` (on `--d1`, the
service is `serviceFile({ interactiveTransactions: false })`), and init prints what their output
needs installed. It is a list, not a mode: swap `serviceRoutesFile()` for `serviceRoutesHonoFile()`,
or narrow `serviceFile()` with its `filter`, as with any generator. In a project that declares a
lifecycle and wires no service generator covering it, `meta verify` advises that nothing generated
enforces it (rule `unenforced-lifecycle`); the flat routes write the lifecycle field like any other.

The service generators skip an object whose entity module the run does not emit (the entity
generator's `filter` leaves it out), and warn when it would have had operations.

Both import the entity module (`entity`, for the table and the allowlists) and the contract types
(`contract-types`), written to the same target, and `@metaobjectsdev/runtime-ts`'s `service` and
`service/fastify` (or `service/hono`) entries; `meta eject service`, `meta eject service-routes` and
`meta eject service-routes-hono` copy that source into `codegen/runtime/` as they do for the routes.
The shared API tests run the service behind each transport over a subset of the corpora the flat
routes pass; the subset and its engines are listed in the
[API contract README](../../fixtures/api-contract-conformance/README.md#ts-lanes-illustrative-detail).

### Transitions, declared operations and what you write by hand

The service also writes what the rules on this page declare:

- `<pkg path>/service/<transition><Entity>.ts` for each transition that derives a command (by
  `rules.lifecycle.commands`), mounted at `POST <collection>/{id}/<transition>`.
- `<pkg path>/service/<operation>.ts` for each declared command and query, mounted at its
  `binding.rest` method and path, or at the derived path (`<collection>/{id}/<operation>` when it
  addresses a row, `<collection>/<operation>` when it does not; a query is a `GET`, a command a
  `POST`). Two routes on one method and path are refused when the transport is generated.
  An operation served on `GET` or `DELETE` reads its input from the query string. Each member that
  is not a lone string is read as its type before the input schema checks it: a number subtype as
  a number, a boolean as `true`/`false`, an array member as every occurrence of its key, and an
  object, a map or a jsonb bag as its JSON text. A value that does not read as its type reaches
  the schema as text, which refuses it with `400 validation`.

Each operation on one row runs ADR-0066 §6's checks in this order, in one transaction unless the store has none (a query in the read scope):
load the row (`not_found`), validate the input, the permission point (403 `forbidden`), the state
check (409 `invalid_transition`), the hand-written body, the guarded update (409
`invalid_transition` or `transition_condition_failed` when it matches no row), and the event hook.
The generic update refuses a different value of a lifecycle field (409 `state_managed`) and lets
the same value through. A command over a list of keys validates the input and asks the permission
point first, then loads every row and asks again and checks the state for each. Under
`rules.lifecycle.create: initial` a create starts in the initial
state, so an omitted state is filled and another is `state_managed`.

What you write is passed to `create<Pkg>Service(deps)`; there is no base class to extend.
`index.ts` types each piece:

| In `deps` | Type | What it is |
|---|---|---|
| `policy` | `<Pkg>Policy<A>` | `allows(permission, actor, row, input, tx)`: a refusal is 403 `forbidden`. Required when the package has a permission point. `<Pkg>Permission` lists every name it is asked about. |
| `bodies` | `<Pkg>Bodies<A>` | One per declared operation. A command with `@transitions` returns the move to make, or `"none"`; `ctx.refuse(code)` answers one of its `@errors` (409). Required when the package declares an operation. |
| `hooks` | `<Pkg>Hooks<A>` | Optional `before`/`after` hooks on each derived create, update and delete. A before hook may return a replacement input. |
| `events` | `<Pkg>Events<A>` | Optional `onWrite(event, ctx)`, told about every create, update, delete, transition and command, in its transaction, with the actor. An outbox or a history table is written here. For an audit log, the [`audit` library](audit.md) generates the hook. |

By default every hook, body and event runs in the write's transaction (`ctx.tx`), and any of them may refuse
with `ctx.refuse(code)`, which answers 409 with that code and rolls the whole write back. A code the
API contract reserves (`not_found`, `forbidden`, `validation`, ...) is not accepted.

The actor is a type you define, `A`. A caller passes it per call as `opts.actor`, and the service
hands it to the policy, the bodies, the hooks and the event hook without looking inside it. The
Fastify transport takes a `getActor(request)` resolver of yours, and the Hono transport a
`getActor(c)`:

```ts
const service = createPurchasingService<Actor>({
  db,
  policy: { allows: (permission, actor) => actor?.grants.includes(permission) ?? false },
  bodies: {
    decide: (input, ctx) => (input.approve ? "approve" : "reject"),
    requestTotals: async (ctx) => totalsOf(ctx.tx),
  },
  events: { onWrite: (event, ctx) => writeOutbox(ctx.tx, event) },
});
await app.register(purchasingServiceRoutes, { service, getActor: (req) => actorFromSession(req) });
// or, on Hono:
purchasingServiceHonoRoutes(app, { service, getActor: (c) => actorFromSession(c) });
```

The shared API tests' `fixtures/api-contract-conformance/rules/` corpus runs a model with a
lifecycle, a declared command and query, permission points and declared errors against the
generated service, under the default settings and under `rules.lifecycle.create: any` and
`rules.lifecycle.commands: all` and `none`. Its README specifies the hand-written pieces, so every
port's lane implements the same ones.

The service covers every object the flat routes serve, with the same answers:

- A projection and a served report get a list (and a get, when the projection is keyed). Their
  transports answer every write `405 method_not_allowed`. A report keeps its row cap
  (`serviceFile({ reportMaxRows })`, as `routesFile` takes it) and, with `report-export` wired,
  its `?format=` export.
- A write-through entity reads through its replica view, loads `ctx.row` (and `ctx.rows`) for
  keyed declared commands by locking the base-table row and reading it through that view in the
  same transaction (falling back to the locked base-table row if the view hides it) whether
  `api.rowCheck` is on or off, and answers a write by reading the row back through that view.
- A single-table (TPH) hierarchy's base gets the polymorphic list and get. Each concrete subtype
  gets the five operations at its own path, on the base table, scoped to its discriminator value.
- A many-to-many relationship gets a query, `<relation>Of<Entity>(id)`, served at
  `GET <path>/{id}/<relation>`. It is paged like any list; see
  [api-contract.md](api-contract.md#sort--pagination).

The `projection/`, `report/`, `write-through/`, `tph/`, `m2m/`, `decimal/` and `secret-fields/`
corpora run on the service lanes as well as the routes lane. An entity with a composite key gets
only the collection operations (list and create): its by-id operations are not generated, because
a single path segment cannot name every key column. See [api-contract.md](api-contract.md).

## The API client (TypeScript)

`apiClientFile()` (stable name `api-client`, layer `client`) writes a typed `fetch` client for each
`api.operational`, `<pkg path>/client/<Api>Client.ts`, from the operation model of that API. It keeps
every API, including a call-only one that this project only calls and whose routes it does not
serve. So it calls every declared operation of the API at the same method and path the API's routes
serve, `binding.rest` or derived, with `apiPrefix` in front. An operation whose
target or output is a keyed entity with no `source.rdb` (a remote API resource) gets its method too,
when the entity has a single-field primary key and a contract module. Any operation still left out
(a composite key, no primary identity, an abstract target) is reported as a codegen warning naming
the API, the operation and the reason; `contract-types` warns the same way for an output it cannot
type. It needs `contract-types` in the same target and imports nothing else: no MetaObjects package,
no framework.

`create<Api>Client(options)` answers a `<Api>Client` with one method per operation:

- A keyed operation takes the key first (`renameNote(2, { title })`), fills it into the path, and
  does not ask for the input member that holds it again.
- The input is sent where the routes read it: the query string for `GET` and `DELETE`, a JSON body
  otherwise. A `@many` query takes the list query too (`limit`, `offset`, `sort`, `filter[...]`). On a
  `GET` or `DELETE`, the input and the list query each receive their own keys, and a list-query key
  the input declares goes to both.
- Each method answers `{ ok: true, status, value }` or `{ ok: false, status, error }`. The value is
  the operation's `<Op>Output` (the entity's contract type when a command answers its target row;
  `void` for a command with no output). The error is the operation's `<Op>Error`, typed by the
  shell's and the REST contract's codes and the operation's own `@errors`. A response the contract
  does not describe (not JSON, or not an error body) throws `<Api>ClientError`.

The base URL is `options.baseUrl`, or else the API's address variable, `<API>_ADDRESS` (the API's
name in upper snake case, as the delivery pack's
[names contract](../../packs/delivery/README.md#names-and-addresses) gives it). The client sends
`options.token`, when given, as `Authorization: Bearer <key>`. Without it, and when a `grant.api`
gives a role the API, the key is read from the API's credential variable, `<API>_CREDENTIAL`, which
the same contract names. Headers every call sends (such as the caller's own session) go
in `options.headers`, and per call in the method's last argument.

```ts
import { createNotesClient } from "./generated/acme/notes/client/NotesClient.js";

const notes = createNotesClient(); // NOTES_ADDRESS, and NOTES_CREDENTIAL when the API is granted
const renamed = await notes.renameNote(2, { title: "Plan the retreat" });
if (renamed.ok) show(renamed.value);
else if (renamed.error.error === "title_unchanged") keepEditing();
```

A test generates the operations corpus's service, transport and client in one run and calls every
operation through the client against the running routes, on Fastify and on Hono
(`integration-tests/test/api-client-roundtrip.test.ts`); the service compile gate builds the client
with the rest of the tier. Only TypeScript ships `api-client` (Rust's `client` covers entity routes only).

## Requirements can claim operations and transitions

A level 5 requirement's `implementedBy` can name an operation as `<Api>.<operation>`, or a
transition as `<Entity>.<field>.<transition>`. The reference is resolved, not trusted: renaming
the operation fails the build. The generated requirement test for it has the unit
`operation.command`, `operation.query` or `transition.action`.

```yaml
- requirement.functional:
    name: Decided
    level: 5
    status: live
    statement: A reviewer decides a submitted request.
    counterexample: A request that waits forever.
    implementedBy: [Purchasing.decide]
```

See [requirements](requirements.md).

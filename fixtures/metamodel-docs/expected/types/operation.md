<!-- @generated — DO NOT EDIT.
     Metamodel reference for the `operation` type family — each subtype's composed attributes, allowed children, and cardinality.
     Regenerate with your port's gen command (the metamodel-docs generator) -->

# Metamodel — `operation` types

Each section below is one `operation.<subType>`. The **Attributes** table lists
the subtype's own + concern-contributed attributes (provider-tagged); universal
documentation attributes are omitted here (see [providers.md](../providers.md)).
**Allowed children** lists the structural child rules with their cardinality
(`min..max`, `*` = unbounded).

### operation.base

Registry anchor for operations (ADR-0054): not authorable. Each operation subtype declares its own attributes.

**Owning provider:** metaobjects-rules

**Attributes**

_No subtype-specific attributes._

**Allowed children**

_No structural children._

### operation.command

A named operation that changes state. Takes an `object.value` (ADR-0030). Its body is hand-written. The contract (ADR-0066) is that a generated shell around it loads the row, checks the permission and the current state, runs the body, and makes the guarded update in one transaction. Experimental since 1.3.0: the shape may change in a MINOR, including removals and renames (docs/compatibility-policy.md).

**Owning provider:** metaobjects-rules

**When to use:** A business action with its own name, input and rules: approve, cancel, transfer. A command that moves a lifecycle names the transitions it may make in @transitions; its body decides which one applies.

**Attributes**

| Attribute | Type | Required | Default | Allowed values | Provider | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `@confirm` | boolean | no |  |  | metaobjects-screens | Whether the UI asks the person to confirm before running this command. Absent means no confirmation prompt. Delete always asks and needs no attribute. |
| `@errors` | string[] | no |  |  | metaobjects-rules | The business failures the hand-written body may return, each a lower snake case code (`insufficient_funds`). They name the wire error, the OpenAPI document and the typed result; the shell refuses an undeclared one. A code that is not lower snake case, appears twice, or is one the route answers itself (not_found, forbidden, invalid_transition, transition_condition_failed, state_managed, validation, invalid_json, invalid_id, method_not_allowed, constraint_violation, internal) is ERR_BAD_ATTR_VALUE. |
| `@inputRef` | string | no |  |  | metaobjects-rules | The `object.value` this operation takes as its input (ADR-0030). Absent on an operation whose only parameter is the target's borrowed key. Anything other than an `object.value` is ERR_OPERATION_SHAPE. |
| `@objectRef` | string | no |  |  | metaobjects-rules | The entity this operation acts on, declared only when it cannot be derived. It is derived from the input value when its fields `extend` every primary key field of exactly one entity, each once, else from the output's base entity; an input that borrows part of a key, one key field twice, or the keys of two entities derives nothing, so declare it. Declared and derivable, the two must agree (ERR_OPERATION_TARGET_MISMATCH). It must name an `object.entity` (ERR_OPERATION_TARGET_UNRESOLVED). |
| `@opens` | string | no |  |  | metaobjects-screens | The place the person moves to after this command succeeds, when it is not where they started (a written place name or a derived place `<Object>.<group>`). |
| `@outputRef` | string | no |  |  | metaobjects-rules | The object this operation returns: an `object.projection`, `object.entity` or `object.value`. Which projection a query returns is the author's choice among several over one entity, so it cannot be computed. Anything else is ERR_OPERATION_SHAPE. |
| `@permission` | string | no |  |  | metaobjects-rules | The permission name the generated shell asks the project's policy about before anything is written. A key into grant data (who holds it is data, what the policy decides is code), so an explicit name is stable: a derived name moves when the operation is renamed. A dotted identifier path such as `purchasing.approve`; a package prefix may use `::` (ERR_BAD_ATTR_VALUE otherwise). Absent and not @public: the shell uses the derived name `<package>.<operation>`, with the package of the operation's API, and `verify` advises or requires an explicit one (setting `rules.permissions.names`). Several operations may share one. |
| `@public` | boolean | no |  |  | metaobjects-rules | The shell calls no permission check. Authentication is the transport's job and is unaffected. Absent means checked. Declaring it with @permission is ERR_PERMISSION_PUBLIC_CONFLICT. |
| `@transitions` | string[] | no |  |  | metaobjects-rules | The lifecycle moves this command may make: names of `transition.action` nodes on its target entity (ERR_OPERATION_UNKNOWN_TRANSITION otherwise). A fact of the business the model cannot compute. A transition a command lists gets no derived command of its own. Listing any requires a target (ERR_OPERATION_TARGET_UNRESOLVED). |

**Allowed children**

- `binding.rest` — 0..*

### operation.event

Something that happened, published by the provider: the payload is its `@outputRef`. A child of an `api.eventing`. Experimental since 1.4.0: the shape may change in a MINOR, including removals and renames (docs/compatibility-policy.md).

**Owning provider:** metaobjects-rules

**When to use:** Each distinct fact a consumer may react to: placed, delivered, cancelled.

**Attributes**

| Attribute | Type | Required | Default | Allowed values | Provider | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `@key` | string | no |  |  | metaobjects-rules | The field of the payload whose events must stay in order: two events with the same value of it are read in the order they were published. Absent: no order is promised. |
| `@outputRef` | string | yes |  |  | metaobjects-rules | The payload the provider emits: an `object.value`, `object.projection` or `object.entity`. Anything else is ERR_OPERATION_SHAPE. |

**Allowed children**

- `binding.messaging` — 0..*

### operation.export

A file the provider publishes on a schedule for consumers to collect: each row has the shape of its `@outputRef`, and the file appears this often (`@frequency`), by this time (`@availableBy`). That pair is the promise the consumer plans around; the cron line that keeps it belongs to the job that provides the API (`app.job @schedule`). A child of an `api.batch`. Experimental since 1.4.0: the shape may change in a MINOR, including removals and renames (docs/compatibility-policy.md).

**Owning provider:** metaobjects-rules

**When to use:** A partner collects a dataset from you at an agreed time: a nightly manifest, a weekly settlement.

**Attributes**

| Attribute | Type | Required | Default | Allowed values | Provider | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `@availableBy` | string | no |  |  | metaobjects-rules | The time, in UTC, by which each new file is in place. Its form follows @frequency: hourly `:MM` (minutes past each hour, `:15`); daily `HH:MM` (`03:00`); weekly a day and a time, `Ddd HH:MM` with the day one of Mon, Tue, Wed, Thu, Fri, Sat or Sun (`Mon 06:00`); monthly a day of the month from 1 to 28 and a time, `D HH:MM` (`1 06:00`), because every month has those days. Hours run 00 to 23 and minutes 00 to 59, each two digits. Any other form, or one that does not match @frequency, is ERR_BAD_ATTR_VALUE. Absent: no time is promised. |
| `@frequency` | string | yes |  | `hourly`, `daily`, `weekly`, `monthly` | metaobjects-rules | How often a new file appears: hourly, daily, weekly or monthly. |
| `@outputRef` | string | yes |  |  | metaobjects-rules | The shape of one row of the file the provider publishes: an `object.value`, `object.projection` or `object.entity`. Anything else is ERR_OPERATION_SHAPE. |

**Allowed children**

- `binding.file` — 0..*

### operation.import

A file the provider accepts on a schedule from consumers: each row has the shape of its `@inputRef`, and a new file is expected this often (`@frequency`). The consumer delivers; the provider collects and reads. A child of an `api.batch`. Experimental since 1.4.0: the shape may change in a MINOR, including removals and renames (docs/compatibility-policy.md).

**Owning provider:** metaobjects-rules

**When to use:** A partner delivers a dataset to you: scanner logs every hour, a retailer's daily orders.

**Attributes**

| Attribute | Type | Required | Default | Allowed values | Provider | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `@frequency` | string | yes |  | `hourly`, `daily`, `weekly`, `monthly` | metaobjects-rules | How often a new file is expected: hourly, daily, weekly or monthly. |
| `@inputRef` | string | yes |  |  | metaobjects-rules | The shape of one row of the file the provider accepts: an `object.value`. Anything else is ERR_OPERATION_SHAPE. |

**Allowed children**

- `binding.file` — 0..*

### operation.query

A named operation that reads. Returns an `object.projection` (or an entity or value). It changes nothing. Experimental since 1.3.0: the shape may change in a MINOR, including removals and renames (docs/compatibility-policy.md).

**Owning provider:** metaobjects-rules

**When to use:** A read with its own name and shape beyond derived get and list: my open requests, the dashboard summary.

**Attributes**

| Attribute | Type | Required | Default | Allowed values | Provider | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `@inputRef` | string | no |  |  | metaobjects-rules | The `object.value` this operation takes as its input (ADR-0030). Absent on an operation whose only parameter is the target's borrowed key. Anything other than an `object.value` is ERR_OPERATION_SHAPE. |
| `@many` | boolean | no |  |  | metaobjects-rules | The query returns a list and takes the filter, sort and paging contract. Not implied by the projection, so declared. Absent means one row. Legal on a query only. |
| `@objectRef` | string | no |  |  | metaobjects-rules | The entity this operation acts on, declared only when it cannot be derived. It is derived from the input value when its fields `extend` every primary key field of exactly one entity, each once, else from the output's base entity; an input that borrows part of a key, one key field twice, or the keys of two entities derives nothing, so declare it. Declared and derivable, the two must agree (ERR_OPERATION_TARGET_MISMATCH). It must name an `object.entity` (ERR_OPERATION_TARGET_UNRESOLVED). |
| `@outputRef` | string | no |  |  | metaobjects-rules | The object this operation returns: an `object.projection`, `object.entity` or `object.value`. Which projection a query returns is the author's choice among several over one entity, so it cannot be computed. Anything else is ERR_OPERATION_SHAPE. |
| `@permission` | string | no |  |  | metaobjects-rules | The permission name the generated shell asks the project's policy about before anything is written. A key into grant data (who holds it is data, what the policy decides is code), so an explicit name is stable: a derived name moves when the operation is renamed. A dotted identifier path such as `purchasing.approve`; a package prefix may use `::` (ERR_BAD_ATTR_VALUE otherwise). Absent and not @public: the shell uses the derived name `<package>.<operation>`, with the package of the operation's API, and `verify` advises or requires an explicit one (setting `rules.permissions.names`). Several operations may share one. |
| `@public` | boolean | no |  |  | metaobjects-rules | The shell calls no permission check. Authentication is the transport's job and is unaffected. Absent means checked. Declaring it with @permission is ERR_PERMISSION_PUBLIC_CONFLICT. |

**Allowed children**

- `binding.rest` — 0..*


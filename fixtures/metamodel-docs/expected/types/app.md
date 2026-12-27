<!-- @generated — DO NOT EDIT.
     Metamodel reference for the `app` type family — each subtype's composed attributes, allowed children, and cardinality.
     Regenerate with your port's gen command (the metamodel-docs generator) -->

# Metamodel — `app` types

Each section below is one `app.<subType>`. The **Attributes** table lists
the subtype's own + concern-contributed attributes (provider-tagged); universal
documentation attributes are omitted here (see [providers.md](../providers.md)).
**Allowed children** lists the structural child rules with their cardinality
(`min..max`, `*` = unbounded).

### app.base

Abstract app base: the attributes every app.* shares. Not authored directly: an `app.base` node fails to load (ERR_ABSTRACT_SUBTYPE_AUTHORED).

**Owning provider:** metaobjects-systems-core

**Attributes**

| Attribute | Type | Required | Default | Allowed values | Provider | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `@runsAs` | string | no |  |  | metaobjects-systems-core | The service role this app acts as: a `role.service`, by name. A bare name is a role of the app's own system. A name that resolves to nothing is ERR_REF_UNRESOLVED; one that names another kind of node, or a role that is not a service role, is ERR_REF_WRONG_KIND; a service role of another system is ERR_RUNSAS_OTHER_SYSTEM (an app acts only as a role of its own system). |

**Allowed children**

- `build.*` — 0..1

### app.client

Code that runs on the user's device: a single-page web app, a static site, a mobile app. It calls services; it serves nothing itself. Experimental since 1.4.0: the shape may change in a MINOR, including removals and renames (docs/compatibility-policy.md).

**Owning provider:** metaobjects-systems-core

**When to use:** A front end built and shipped as files, whatever serves them.

**Attributes**

| Attribute | Type | Required | Default | Allowed values | Provider | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `@runsAs` | string | no |  |  | metaobjects-systems-core | The service role this app acts as: a `role.service`, by name. A bare name is a role of the app's own system. A name that resolves to nothing is ERR_REF_UNRESOLVED; one that names another kind of node, or a role that is not a service role, is ERR_REF_WRONG_KIND; a service role of another system is ERR_RUNSAS_OTHER_SYSTEM (an app acts only as a role of its own system). |
| `@shell` | string | no |  |  | metaobjects-systems-core | The UI frame (a nav.shell of a UI pack) this client presents, by name. Recorded by name only: no UI pack is required, so the name is not resolved here. |

**Allowed children**

- `build.*` — 0..1

### app.job

Work that runs to completion and exits: a scheduled task, a migration, a one-off batch, or a triggered handler. It runs on a schedule (@schedule), when messages arrive (@onMessages), when events arrive (@onEvents), or when files arrive (@onFiles); a job may declare several triggers, and a schedule too. A grant never starts an app: a job with none of these and no @schedule runs only when someone runs it. Experimental since 1.4.0: the shape may change in a MINOR, including removals and renames (docs/compatibility-policy.md).

**Owning provider:** metaobjects-systems-core

**When to use:** A cron job, a nightly import, a queue consumer, an event handler, or a file-arrival processor that runs to completion.

**Attributes**

| Attribute | Type | Required | Default | Allowed values | Provider | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `@extracts` | string | no |  |  | metaobjects-systems-core | The entity or projection this job reads the rows of the files it writes from (`DailyManifestLine`), by name. A name that resolves to nothing is ERR_REF_UNRESOLVED; one that names another kind of node, or an object that is neither an entity nor a projection, is ERR_REF_WRONG_KIND. Absent: the job reads no declared object. |
| `@onEvents` | string[] | no |  |  | metaobjects-systems-core | The events whose arrival starts this job: `operation.event` nodes of any system's `api.eventing`, by name (`ShipmentEvents.shipmentPlaced`, `pkg::ShipmentEvents.shipmentPlaced`). A job may have several triggers, and a @schedule too. A grant never starts an app: the job's @runsAs role must hold a grant.api covering the event or a consuming grant.stream / grant.queue on a resource carrying its API (`meta verify` checks this). A name that resolves to nothing is ERR_REF_UNRESOLVED; one that names another kind of node, or an operation that is not an event, is ERR_REF_WRONG_KIND. |
| `@onFiles` | string[] | no |  |  | metaobjects-systems-core | The object stores of this system whose new files start this job: `resource.objectStore` nodes, by name (`documents`). A job may have several triggers, and a @schedule too. A grant never starts an app: the job's @runsAs role must also hold a reading grant.objectStore (read, readWrite or manage) on each store (`meta verify` checks this). A name that resolves to nothing is ERR_REF_UNRESOLVED; one that names another kind of node, or a resource that is not an object store, is ERR_REF_WRONG_KIND; an object store of another system is ERR_TRIGGER_OTHER_SYSTEM. |
| `@onMessages` | string[] | no |  |  | metaobjects-systems-core | The message queues of this system whose messages start this job: `resource.queue` nodes, by name (`labelJobs`). A job may have several triggers, and a @schedule too. A grant never starts an app: the job's @runsAs role must also hold a consuming grant.queue on each queue (`meta verify` checks this). A name that resolves to nothing is ERR_REF_UNRESOLVED; one that names another kind of node, or a resource that is not a queue, is ERR_REF_WRONG_KIND; a queue of another system is ERR_TRIGGER_OTHER_SYSTEM. |
| `@provides` | string[] | no |  |  | metaobjects-systems-core | The APIs this app provides, by name (`ShipmentEvents`, `pkg::ManifestFeed`): any `api` node. The provider hosts: a service answers an operational API, publishes an eventing API's events, and a job or service hosts a batch API's files. A client serves nothing, so it provides nothing. A name that resolves to nothing is ERR_REF_UNRESOLVED; one that names another kind of node is ERR_REF_WRONG_KIND. |
| `@runsAs` | string | no |  |  | metaobjects-systems-core | The service role this app acts as: a `role.service`, by name. A bare name is a role of the app's own system. A name that resolves to nothing is ERR_REF_UNRESOLVED; one that names another kind of node, or a role that is not a service role, is ERR_REF_WRONG_KIND; a service role of another system is ERR_RUNSAS_OTHER_SYSTEM (an app acts only as a role of its own system). |
| `@schedule` | string | no |  |  | metaobjects-systems-core | When the job runs, as a five-field cron expression in the zone of @timeZone, UTC when that is absent (`0 3 * * *`). Absent (with no @onMessages, @onEvents or @onFiles) means it runs only when someone runs it. |
| `@timeZone` | string | no |  |  | metaobjects-systems-core | The IANA time zone @schedule is read in (`America/New_York`), so the job keeps its local hour when the clocks change. Absent: UTC. A platform that schedules in UTC only refuses any other zone. An export's @availableBy is a UTC time and is not checked against a schedule in another zone. |

**Allowed children**

- `build.*` — 0..1

### app.service

A long-running process that stays up: a web server, an API, a socket server, or a background worker with no port. Experimental since 1.4.0: the shape may change in a MINOR, including removals and renames (docs/compatibility-policy.md).

**Owning provider:** metaobjects-systems-core

**When to use:** Anything that stays up continuously, whether it listens on a port or runs background work without one.

**Attributes**

| Attribute | Type | Required | Default | Allowed values | Provider | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `@provides` | string[] | no |  |  | metaobjects-systems-core | The APIs this app provides, by name (`ShipmentEvents`, `pkg::ManifestFeed`): any `api` node. The provider hosts: a service answers an operational API, publishes an eventing API's events, and a job or service hosts a batch API's files. A client serves nothing, so it provides nothing. A name that resolves to nothing is ERR_REF_UNRESOLVED; one that names another kind of node is ERR_REF_WRONG_KIND. |
| `@public` | boolean | no |  |  | metaobjects-systems-core | The service is meant to be reached from outside every system: from browsers or from parties holding no role in the model. Absent means it is reached only by the apps and roles the model names. |
| `@runsAs` | string | no |  |  | metaobjects-systems-core | The service role this app acts as: a `role.service`, by name. A bare name is a role of the app's own system. A name that resolves to nothing is ERR_REF_UNRESOLVED; one that names another kind of node, or a role that is not a service role, is ERR_REF_WRONG_KIND; a service role of another system is ERR_RUNSAS_OTHER_SYSTEM (an app acts only as a role of its own system). |

**Allowed children**

- `build.*` — 0..1


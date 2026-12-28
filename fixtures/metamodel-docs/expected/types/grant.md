<!-- @generated — DO NOT EDIT.
     Metamodel reference for the `grant` type family — each subtype's composed attributes, allowed children, and cardinality.
     Regenerate with your port's gen command (the metamodel-docs generator) -->

# Metamodel — `grant` types

Each section below is one `grant.<subType>`. The **Attributes** table lists
the subtype's own + concern-contributed attributes (provider-tagged); universal
documentation attributes are omitted here (see [providers.md](../providers.md)).
**Allowed children** lists the structural child rules with their cardinality
(`min..max`, `*` = unbounded).

### grant.api

The role may call an API, in any system: this is how one system reaches another's data. The access it implies on whatever carries the API is derived, never written. Experimental since 1.4.0: the shape may change in a MINOR, including removals and renames (docs/compatibility-policy.md).

**Owning provider:** metaobjects-systems-core

**When to use:** A role whose app calls another system's API, or an outside party's token that consumes one of ours.

**Attributes**

| Attribute | Type | Required | Default | Allowed values | Provider | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `@api` | string | yes |  |  | metaobjects-systems-core | The API, by name (`pkg::ShipmentApi`). A name that resolves to nothing is ERR_REF_UNRESOLVED; one that names another kind of node is ERR_REF_WRONG_KIND. |
| `@credential` | string | no |  |  | metaobjects-systems-core | The credential this grant calls the API with: a `credential` node of the role's own system, by name (`larkspurApiKey`). Written only for a key the model cannot create, such as one an outside party issued; otherwise the credential is implied, with a derived name. The name of the key in its store is a setting (`credentials`), never written here. A name that resolves to nothing is ERR_REF_UNRESOLVED; one that names another kind of node is ERR_REF_WRONG_KIND; a credential of another system is ERR_CREDENTIAL_OTHER_SYSTEM. |
| `@operations` | string[] | no |  |  | metaobjects-systems-core | The operations of the API the role may call, by name (`createShipment`): each an operation the API in @api declares. Absent: all of them. A name that is not an operation of that API is ERR_GRANT_OPERATION_UNKNOWN. |

**Allowed children**

_No structural children._

### grant.base

Abstract grant base: what a role may do to one resource of its own system, or to one API. A grant is a child of a role. Its kind is the kind of thing it is on, so a grant.rdb names a resource.rdb. Not authored directly: a `grant.base` node fails to load (ERR_ABSTRACT_SUBTYPE_AUTHORED).

**Owning provider:** metaobjects-systems-core

**Attributes**

_No subtype-specific attributes._

**Allowed children**

_No structural children._

### grant.document

Access to a document store of the role's own system (`resource.document`), optionally limited to one collection. Experimental since 1.4.0: the shape may change in a MINOR, including removals and renames (docs/compatibility-policy.md).

**Owning provider:** metaobjects-systems-core

**Rules:** @resource names a resource.document of the role's own system (ERR_GRANT_CROSSES_SYSTEM otherwise).

**When to use:** A role that reads or writes documents.

**Attributes**

| Attribute | Type | Required | Default | Allowed values | Provider | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `@access` | string | yes |  | `readWrite`, `read` | metaobjects-systems-core | readWrite: reads and writes documents. read: reads documents. |
| `@collection` | string | no |  |  | metaobjects-systems-core | The one collection the grant covers. Absent: every collection. |
| `@credential` | string | no |  |  | metaobjects-systems-core | The credential this grant opens the document store with: a `credential` node of the role's own system, by name (`trackingStoreKey`). Written only for a key the model did not create; otherwise the credential is implied, with a derived name. On a store grant this is a statement for checks and reports and does not yet change the key name an app receives. The name of the key in its store is a setting (`credentials`), never written here. A name that resolves to nothing is ERR_REF_UNRESOLVED; one that names another kind of node is ERR_REF_WRONG_KIND; a credential of another system is ERR_CREDENTIAL_OTHER_SYSTEM. |
| `@resource` | string | yes |  |  | metaobjects-systems-core | The document store this grant is on, by name. A bare name is a resource of the role's own system. A name that resolves to nothing is ERR_REF_UNRESOLVED; one that names another kind of node, or another kind of resource, is ERR_REF_WRONG_KIND; a store of another system is ERR_GRANT_CROSSES_SYSTEM (another system's data is reached through an API it provides, with grant.api). |

**Allowed children**

_No structural children._

### grant.keyValue

Access to a key-value store of the role's own system (`resource.keyValue`), optionally limited to keys with one prefix. Experimental since 1.4.0: the shape may change in a MINOR, including removals and renames (docs/compatibility-policy.md).

**Owning provider:** metaobjects-systems-core

**Rules:** @resource names a resource.keyValue of the role's own system (ERR_GRANT_CROSSES_SYSTEM otherwise).

**When to use:** A role that reads or writes a cache or a key-value store.

**Attributes**

| Attribute | Type | Required | Default | Allowed values | Provider | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `@access` | string | yes |  | `readWrite`, `read` | metaobjects-systems-core | readWrite: reads and writes values. read: reads values. |
| `@credential` | string | no |  |  | metaobjects-systems-core | The credential this grant opens the key-value store with: a `credential` node of the role's own system, by name (`cacheKey`). Written only for a key the model did not create; otherwise the credential is implied, with a derived name. On a store grant this is a statement for checks and reports and does not yet change the key name an app receives. The name of the key in its store is a setting (`credentials`), never written here. A name that resolves to nothing is ERR_REF_UNRESOLVED; one that names another kind of node is ERR_REF_WRONG_KIND; a credential of another system is ERR_CREDENTIAL_OTHER_SYSTEM. |
| `@keyPrefix` | string | no |  |  | metaobjects-systems-core | The key prefix the grant covers. Absent: every key. |
| `@resource` | string | yes |  |  | metaobjects-systems-core | The key-value store this grant is on, by name. A bare name is a resource of the role's own system. A name that resolves to nothing is ERR_REF_UNRESOLVED; one that names another kind of node, or another kind of resource, is ERR_REF_WRONG_KIND; a store of another system is ERR_GRANT_CROSSES_SYSTEM (another system's data is reached through an API it provides, with grant.api). |

**Allowed children**

_No structural children._

### grant.objectStore

Access to an object store of the role's own system (`resource.objectStore`), optionally limited to objects under one prefix. Experimental since 1.4.0: the shape may change in a MINOR, including removals and renames (docs/compatibility-policy.md).

**Owning provider:** metaobjects-systems-core

**Rules:** @resource names a resource.objectStore of the role's own system (ERR_GRANT_CROSSES_SYSTEM otherwise).

**When to use:** A role that uploads, downloads or manages files and blobs.

**Attributes**

| Attribute | Type | Required | Default | Allowed values | Provider | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `@access` | string | yes |  | `read`, `write`, `readWrite`, `manage` | metaobjects-systems-core | read: reads objects. write: writes objects and cannot read them. readWrite: both. manage: also deletes objects and changes the store's settings. |
| `@credential` | string | no |  |  | metaobjects-systems-core | The credential this grant opens the object store with: a `credential` node of the role's own system, by name (`archiveBucketKey`). Written only for a key the model did not create; otherwise the credential is implied, with a derived name. On a store grant this is a statement for checks and reports and does not yet change the key name an app receives. The name of the key in its store is a setting (`credentials`), never written here. A name that resolves to nothing is ERR_REF_UNRESOLVED; one that names another kind of node is ERR_REF_WRONG_KIND; a credential of another system is ERR_CREDENTIAL_OTHER_SYSTEM. |
| `@prefix` | string | no |  |  | metaobjects-systems-core | The object key prefix the grant covers. Absent: every object. |
| `@resource` | string | yes |  |  | metaobjects-systems-core | The object store this grant is on, by name. A bare name is a resource of the role's own system. A name that resolves to nothing is ERR_REF_UNRESOLVED; one that names another kind of node, or another kind of resource, is ERR_REF_WRONG_KIND; a store of another system is ERR_GRANT_CROSSES_SYSTEM (another system's data is reached through an API it provides, with grant.api). |

**Allowed children**

_No structural children._

### grant.queue

Access to a message queue of the role's own system (`resource.queue`). Experimental since 1.4.0: the shape may change in a MINOR, including removals and renames (docs/compatibility-policy.md).

**Owning provider:** metaobjects-systems-core

**Rules:** @resource names a resource.queue of the role's own system (ERR_GRANT_CROSSES_SYSTEM otherwise).

**When to use:** A role that sends work to a queue or takes work from it.

**Attributes**

| Attribute | Type | Required | Default | Allowed values | Provider | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `@access` | string | yes |  | `publish`, `consume` | metaobjects-systems-core | publish: sends messages. consume: receives and acknowledges them. |
| `@credential` | string | no |  |  | metaobjects-systems-core | The credential this grant opens the queue with: a `credential` node of the role's own system, by name (`labelQueueKey`). Written only for a key the model did not create; otherwise the credential is implied, with a derived name. On a store grant this is a statement for checks and reports and does not yet change the key name an app receives. The name of the key in its store is a setting (`credentials`), never written here. A name that resolves to nothing is ERR_REF_UNRESOLVED; one that names another kind of node is ERR_REF_WRONG_KIND; a credential of another system is ERR_CREDENTIAL_OTHER_SYSTEM. |
| `@resource` | string | yes |  |  | metaobjects-systems-core | The queue this grant is on, by name. A bare name is a resource of the role's own system. A name that resolves to nothing is ERR_REF_UNRESOLVED; one that names another kind of node, or another kind of resource, is ERR_REF_WRONG_KIND; a queue of another system is ERR_GRANT_CROSSES_SYSTEM (another system's data is reached through an API it provides, with grant.api). |

**Allowed children**

_No structural children._

### grant.rdb

Access to a relational database of the role's own system (`resource.rdb`), optionally limited to one schema. Experimental since 1.4.0: the shape may change in a MINOR, including removals and renames (docs/compatibility-policy.md).

**Owning provider:** metaobjects-systems-core

**Rules:** @resource names a resource.rdb of the role's own system (ERR_GRANT_CROSSES_SYSTEM otherwise).

**When to use:** A role that connects to the database: the app's service role, a reporting job, the role migrations run as (`access: owner`).

**Attributes**

| Attribute | Type | Required | Default | Allowed values | Provider | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `@access` | string | yes |  | `owner`, `readWrite`, `read` | metaobjects-systems-core | owner: creates and changes the schema's tables (the role migrations run as). readWrite: reads and writes rows. read: reads rows. |
| `@credential` | string | no |  |  | metaobjects-systems-core | The credential this grant opens the database with: a `credential` node of the role's own system, by name (`archiveDbKey`). Written only for a key the model did not create; otherwise the credential is implied, with a derived name. On a store grant this is a statement for checks and reports and does not yet change the key name an app receives. The name of the key in its store is a setting (`credentials`), never written here. A name that resolves to nothing is ERR_REF_UNRESOLVED; one that names another kind of node is ERR_REF_WRONG_KIND; a credential of another system is ERR_CREDENTIAL_OTHER_SYSTEM. |
| `@maintain` | boolean | no |  |  | metaobjects-systems-core | The role may also refresh materialized views and run maintenance on the tables it covers (PostgreSQL's MAINTAIN privilege). Absent means it may not. |
| `@resource` | string | yes |  |  | metaobjects-systems-core | The relational database this grant is on, by name. A bare name is a resource of the role's own system. A name that resolves to nothing is ERR_REF_UNRESOLVED; one that names another kind of node, or another kind of resource, is ERR_REF_WRONG_KIND; a database of another system is ERR_GRANT_CROSSES_SYSTEM (another system's data is reached through an API it provides, with grant.api). |
| `@schema` | string | no |  |  | metaobjects-systems-core | The one schema the grant covers. Absent: every schema of the database. |

**Allowed children**

_No structural children._

### grant.search

Access to a search index of the role's own system (`resource.search`), optionally limited to one index. Experimental since 1.4.0: the shape may change in a MINOR, including removals and renames (docs/compatibility-policy.md).

**Owning provider:** metaobjects-systems-core

**Rules:** @resource names a resource.search of the role's own system (ERR_GRANT_CROSSES_SYSTEM otherwise).

**When to use:** A role that queries an index or keeps it up to date.

**Attributes**

| Attribute | Type | Required | Default | Allowed values | Provider | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `@access` | string | yes |  | `read`, `write`, `manage` | metaobjects-systems-core | read: queries. write: adds, changes and removes documents. manage: also creates and drops indexes. |
| `@credential` | string | no |  |  | metaobjects-systems-core | The credential this grant opens the search index with: a `credential` node of the role's own system, by name (`searchIndexKey`). Written only for a key the model did not create; otherwise the credential is implied, with a derived name. On a store grant this is a statement for checks and reports and does not yet change the key name an app receives. The name of the key in its store is a setting (`credentials`), never written here. A name that resolves to nothing is ERR_REF_UNRESOLVED; one that names another kind of node is ERR_REF_WRONG_KIND; a credential of another system is ERR_CREDENTIAL_OTHER_SYSTEM. |
| `@index` | string | no |  |  | metaobjects-systems-core | The one index the grant covers. Absent: every index. |
| `@resource` | string | yes |  |  | metaobjects-systems-core | The search index this grant is on, by name. A bare name is a resource of the role's own system. A name that resolves to nothing is ERR_REF_UNRESOLVED; one that names another kind of node, or another kind of resource, is ERR_REF_WRONG_KIND; an index of another system is ERR_GRANT_CROSSES_SYSTEM (another system's data is reached through an API it provides, with grant.api). |

**Allowed children**

_No structural children._

### grant.stream

Access to a stream of the role's own system (`resource.stream`). Experimental since 1.4.0: the shape may change in a MINOR, including removals and renames (docs/compatibility-policy.md).

**Owning provider:** metaobjects-systems-core

**Rules:** @resource names a resource.stream of the role's own system (ERR_GRANT_CROSSES_SYSTEM otherwise).

**When to use:** A role that appends to a stream or reads it.

**Attributes**

| Attribute | Type | Required | Default | Allowed values | Provider | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `@access` | string | yes |  | `publish`, `consume` | metaobjects-systems-core | publish: appends messages. consume: reads them, in a consumer group of its own. |
| `@credential` | string | no |  |  | metaobjects-systems-core | The credential this grant opens the stream with: a `credential` node of the role's own system, by name (`eventsStreamKey`). Written only for a key the model did not create; otherwise the credential is implied, with a derived name. On a store grant this is a statement for checks and reports and does not yet change the key name an app receives. The name of the key in its store is a setting (`credentials`), never written here. A name that resolves to nothing is ERR_REF_UNRESOLVED; one that names another kind of node is ERR_REF_WRONG_KIND; a credential of another system is ERR_CREDENTIAL_OTHER_SYSTEM. |
| `@resource` | string | yes |  |  | metaobjects-systems-core | The stream this grant is on, by name. A bare name is a resource of the role's own system. A name that resolves to nothing is ERR_REF_UNRESOLVED; one that names another kind of node, or another kind of resource, is ERR_REF_WRONG_KIND; a stream of another system is ERR_GRANT_CROSSES_SYSTEM (another system's data is reached through an API it provides, with grant.api). |

**Allowed children**

_No structural children._

### grant.volume

Access to a volume of the role's own system (`resource.volume`). Every app that runs as the role has the volume mounted, and reads its path from the variable `<VOLUME>_PATH`. Experimental since 1.4.0: the shape may change in a MINOR, including removals and renames (docs/compatibility-policy.md).

**Owning provider:** metaobjects-systems-core

**Rules:** @resource names a resource.volume of the role's own system (ERR_GRANT_CROSSES_SYSTEM otherwise). The path is not in the model: each target sets it.

**When to use:** A role whose app reads or keeps files on a disk that survives a restart.

**Attributes**

| Attribute | Type | Required | Default | Allowed values | Provider | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `@access` | string | yes |  | `readWrite`, `read` | metaobjects-systems-core | readWrite: the app reads files, and creates, changes and deletes them. read: the volume is mounted read-only. |
| `@resource` | string | yes |  |  | metaobjects-systems-core | The volume this grant is on, by name. A bare name is a resource of the role's own system. A name that resolves to nothing is ERR_REF_UNRESOLVED; one that names another kind of node, or another kind of resource, is ERR_REF_WRONG_KIND; a volume of another system is ERR_GRANT_CROSSES_SYSTEM (another system's data is reached through an API it provides, with grant.api). |

**Allowed children**

_No structural children._


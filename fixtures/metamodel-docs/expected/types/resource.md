<!-- @generated — DO NOT EDIT.
     Metamodel reference for the `resource` type family — each subtype's composed attributes, allowed children, and cardinality.
     Regenerate with your port's gen command (the metamodel-docs generator) -->

# Metamodel — `resource` types

Each section below is one `resource.<subType>`. The **Attributes** table lists
the subtype's own + concern-contributed attributes (provider-tagged); universal
documentation attributes are omitted here (see [providers.md](../providers.md)).
**Allowed children** lists the structural child rules with their cardinality
(`min..max`, `*` = unbounded).

### resource.base

Abstract resource base: the attributes every resource.* shares. A resource holds state or carries messages for the system's apps, and somebody has to run it. Its kind says what it is for an app, never which product supplies it: the product is a setting. Not authored directly: a `resource.base` node fails to load (ERR_ABSTRACT_SUBTYPE_AUTHORED).

**Owning provider:** metaobjects-systems-core

**Attributes**

| Attribute | Type | Required | Default | Allowed values | Provider | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `@residency` | string | no | `free` | `free`, `confined` | metaobjects-systems-core | Where the data may be kept. confined: every copy of this data, in any one provision, stays inside one jurisdiction, and only apps running inside it may reach it directly. free (the default): no such limit. |

**Allowed children**

_No structural children._

### resource.document

A document store: records kept and fetched as whole documents. Experimental since 1.4.0: the shape may change in a MINOR, including removals and renames (docs/compatibility-policy.md).

**Owning provider:** metaobjects-systems-core

**When to use:** Records whose shape is a document rather than a row.

**Attributes**

| Attribute | Type | Required | Default | Allowed values | Provider | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `@residency` | string | no | `free` | `free`, `confined` | metaobjects-systems-core | Where the data may be kept. confined: every copy of this data, in any one provision, stays inside one jurisdiction, and only apps running inside it may reach it directly. free (the default): no such limit. |

**Allowed children**

_No structural children._

### resource.keyValue

A store of values fetched by key. Experimental since 1.4.0: the shape may change in a MINOR, including removals and renames (docs/compatibility-policy.md).

**Owning provider:** metaobjects-systems-core

**When to use:** A key-value store that is the source of its data, or a cache (@volatile).

**Attributes**

| Attribute | Type | Required | Default | Allowed values | Provider | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `@residency` | string | no | `free` | `free`, `confined` | metaobjects-systems-core | Where the data may be kept. confined: every copy of this data, in any one provision, stays inside one jurisdiction, and only apps running inside it may reach it directly. free (the default): no such limit. |
| `@volatile` | boolean | no |  |  | metaobjects-systems-core | The contents may be lost at any moment without losing data: a cache. Absent means the store is durable. |

**Allowed children**

_No structural children._

### resource.objectStore

Files and blobs addressed by key. Experimental since 1.4.0: the shape may change in a MINOR, including removals and renames (docs/compatibility-policy.md).

**Owning provider:** metaobjects-systems-core

**When to use:** Uploaded images, exports, static assets kept outside the app.

**Attributes**

| Attribute | Type | Required | Default | Allowed values | Provider | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `@carries` | string[] | no |  |  | metaobjects-systems-core | The batch APIs whose files sit in this store, by name (`ManifestFeed`). A name that resolves to nothing is ERR_REF_UNRESOLVED; one that names another kind of node, or an API that is not an `api.batch`, is ERR_REF_WRONG_KIND: an eventing API travels on a `resource.stream` or `resource.queue`. |
| `@publicRead` | boolean | no |  |  | metaobjects-systems-core | Anyone may read the objects without a credential. Absent means every read needs a grant. |
| `@residency` | string | no | `free` | `free`, `confined` | metaobjects-systems-core | Where the data may be kept. confined: every copy of this data, in any one provision, stays inside one jurisdiction, and only apps running inside it may reach it directly. free (the default): no such limit. |

**Allowed children**

_No structural children._

### resource.queue

A message queue: each message is handed to one consumer and gone once it is handled. Experimental since 1.4.0: the shape may change in a MINOR, including removals and renames (docs/compatibility-policy.md).

**Owning provider:** metaobjects-systems-core

**When to use:** Work handed from one app to another to run later.

**Attributes**

| Attribute | Type | Required | Default | Allowed values | Provider | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `@carries` | string[] | no |  |  | metaobjects-systems-core | The eventing APIs whose events travel on this queue, by name (`ShipmentEvents`). A name that resolves to nothing is ERR_REF_UNRESOLVED; one that names another kind of node, or an API that is not an `api.eventing`, is ERR_REF_WRONG_KIND: a batch API travels on a `resource.objectStore`. |
| `@deadLetter` | boolean | no |  |  | metaobjects-systems-core | A message that keeps failing is set aside rather than dropped. How many attempts come first is a setting. |
| `@ordered` | boolean | no |  |  | metaobjects-systems-core | Messages with the same key are delivered in the order they were sent. Absent means no order is promised. |
| `@residency` | string | no | `free` | `free`, `confined` | metaobjects-systems-core | Where the data may be kept. confined: every copy of this data, in any one provision, stays inside one jurisdiction, and only apps running inside it may reach it directly. free (the default): no such limit. |

**Allowed children**

_No structural children._

### resource.rdb

A relational database: tables queried with SQL, the store of record. Experimental since 1.4.0: the shape may change in a MINOR, including removals and renames (docs/compatibility-policy.md).

**Owning provider:** metaobjects-systems-core

**When to use:** Any store an app queries with SQL, whatever the product.

**Attributes**

| Attribute | Type | Required | Default | Allowed values | Provider | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `@residency` | string | no | `free` | `free`, `confined` | metaobjects-systems-core | Where the data may be kept. confined: every copy of this data, in any one provision, stays inside one jurisdiction, and only apps running inside it may reach it directly. free (the default): no such limit. |
| `@schemas` | string[] | no |  |  | metaobjects-systems-core | The schema names the database holds. Optional and usually absent: the set can be computed from the entities' source.rdb @schema. Declaring it closes the list. |

**Allowed children**

_No structural children._

### resource.search

A search index: documents found by text and filters. Experimental since 1.4.0: the shape may change in a MINOR, including removals and renames (docs/compatibility-policy.md).

**Owning provider:** metaobjects-systems-core

**When to use:** Full-text search over records kept elsewhere.

**Attributes**

| Attribute | Type | Required | Default | Allowed values | Provider | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `@residency` | string | no | `free` | `free`, `confined` | metaobjects-systems-core | Where the data may be kept. confined: every copy of this data, in any one provision, stays inside one jurisdiction, and only apps running inside it may reach it directly. free (the default): no such limit. |

**Allowed children**

_No structural children._

### resource.stream

A retained, ordered log that many consumers read, each at its own position. A message can be read again. Experimental since 1.4.0: the shape may change in a MINOR, including removals and renames (docs/compatibility-policy.md).

**Owning provider:** metaobjects-systems-core

**When to use:** Events several consumers read independently, or read again.

**Attributes**

| Attribute | Type | Required | Default | Allowed values | Provider | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `@carries` | string[] | no |  |  | metaobjects-systems-core | The eventing APIs whose events travel on this stream, by name (`ShipmentEvents`). A name that resolves to nothing is ERR_REF_UNRESOLVED; one that names another kind of node, or an API that is not an `api.eventing`, is ERR_REF_WRONG_KIND: a batch API travels on a `resource.objectStore`. |
| `@residency` | string | no | `free` | `free`, `confined` | metaobjects-systems-core | Where the data may be kept. confined: every copy of this data, in any one provision, stays inside one jurisdiction, and only apps running inside it may reach it directly. free (the default): no such limit. |

**Allowed children**

_No structural children._

### resource.volume

A disk attached to an app that survives a restart. Experimental since 1.4.0: the shape may change in a MINOR, including removals and renames (docs/compatibility-policy.md).

**Owning provider:** metaobjects-systems-core

**Rules:** An app reaches it through `grant.volume` on the role it runs as.

**When to use:** A file system path an app writes to and must keep.

**Attributes**

| Attribute | Type | Required | Default | Allowed values | Provider | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `@residency` | string | no | `free` | `free`, `confined` | metaobjects-systems-core | Where the data may be kept. confined: every copy of this data, in any one provision, stays inside one jurisdiction, and only apps running inside it may reach it directly. free (the default): no such limit. |

**Allowed children**

_No structural children._


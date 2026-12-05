<!-- @generated — DO NOT EDIT.
     Metamodel reference for the `binding` type family — each subtype's composed attributes, allowed children, and cardinality.
     Regenerate with your port's gen command (the metamodel-docs generator) -->

# Metamodel — `binding` types

Each section below is one `binding.<subType>`. The **Attributes** table lists
the subtype's own + concern-contributed attributes (provider-tagged); universal
documentation attributes are omitted here (see [providers.md](../providers.md)).
**Allowed children** lists the structural child rules with their cardinality
(`min..max`, `*` = unbounded).

### binding.base

Registry anchor for protocol bindings (ADR-0030, ADR-0054): not authorable.

**Owning provider:** metaobjects-rules

**Attributes**

_No subtype-specific attributes._

**Allowed children**

_No structural children._

### binding.file

How a file of an export or import is delivered: where it sits, what it is called, how it is written and how a reader knows it is whole. The provider always hosts the files, in the `resource.objectStore` that carries the API; `@transport` says how the other party reaches them. No standard covers these conventions, so they are pinned here. A child of an `operation.export` or `operation.import`. Experimental since 1.4.0: the shape may change in a MINOR, including removals and renames (docs/compatibility-policy.md).

**Owning provider:** metaobjects-rules

**When to use:** Every export and import whose file conventions two parties must agree on.

**Attributes**

| Attribute | Type | Required | Default | Allowed values | Provider | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `@completion` | string | no | `none` | `rename`, `marker`, `none` | metaobjects-rules | How a reader knows a file is whole. rename: the file appears under its final name only once it is complete. marker: once the file is complete, an empty object named the file's name plus `.done` (`manifest-2026-12-03.csv.done`) is put beside it. none (the default): the reader is told nothing. |
| `@compression` | string | no | `none` | `none`, `gzip` | metaobjects-rules | none (the default): the file is written as it is. gzip: the file is gzip-compressed, and @fileName is the name it has on disk. |
| `@encryption` | string | no | `none` | `none`, `pgp` | metaobjects-rules | none (the default): the file is not encrypted beyond its transport. pgp: the file is encrypted with OpenPGP to the reader's public key. |
| `@fileName` | string | yes |  |  | metaobjects-rules | The name of each file, with optional placeholders (`manifest-{date}.csv`). `{date}` is the UTC date on which the run that writes the file started, as `YYYY-MM-DD` (`2026-12-03`). `{timestamp}` is the UTC time at which that run started, to the second, as `YYYYMMDDTHHMMSSZ` (`20261203T020000Z`). A run that writes a past day again uses that day's date. Any other placeholder, or an unclosed brace, is ERR_BAD_ATTR_VALUE. |
| `@format` | string | yes |  | `csv`, `jsonLines`, `parquet` | metaobjects-rules | How the rows are written. csv: RFC 4180 with a comma between fields and CRLF after every line, in UTF-8 with no byte order mark. The first line is the field names. A field is quoted only when it holds a comma, a quote, CR or LF, and a quote inside a quoted field is doubled. An empty string is the one exception: it is always quoted (`""`), so that it differs from null, which is an empty field. An object, a map and any array is its JSON text, quoted by the same rule. Every other value is written in the canonical form of the REST wire contract (docs/features/api-contract.md and fixtures/persistence-conformance/normalization.md), whatever the project's wire setting. Among that contract's forms: a timestamp ends in `Z` and one with @localTime has no zone suffix; a time or timestamp carries a fraction of a second only when it is nonzero, at millisecond resolution, truncated, with no trailing zeros; a decimal is the canonical string of ADR-0019 Amendment 1 (plain notation, no exponent, no trailing fraction zeros, zero as `0`); a currency amount is an integer in minor units. jsonLines: one JSON object per line, UTF-8, LF after each. parquet: Apache Parquet. |
| `@path` | string | no |  |  | metaobjects-rules | The folder, within the object store, that holds the files (`manifests/`). Absent: the top of the store. |
| `@transport` | string | yes |  | `sftp`, `objectStore` | metaobjects-rules | How the other party reaches the files. sftp: over an SFTP server whose storage is the object store, with an account whose home is @path. objectStore: directly, through the interface of whatever product supplies the store (on Amazon, S3). Never a product. |

**Allowed children**

_No structural children._

### binding.messaging

How an event travels: on the stream or queue that carries its API. Unpinned, any product may carry it. A protocol is a contract and a product is not, so the binding may pin the wire protocol and never a product. A child of an `operation.event`. Experimental since 1.4.0: the shape may change in a MINOR, including removals and renames (docs/compatibility-policy.md).

**Owning provider:** metaobjects-rules

**When to use:** Pin the protocol when another organization connects to the stream and must know what it speaks. Otherwise leave it out.

**Attributes**

| Attribute | Type | Required | Default | Allowed values | Provider | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `@protocol` | string | no |  | `kafka`, `amqp`, `mqtt`, `sqs` | metaobjects-rules | The wire protocol the consumers speak. Absent: whatever protocol the product that carries the API speaks. |

**Allowed children**

_No structural children._

### binding.rest

The HTTP method and path of an operation, declared only to override the derived ones. A query is `GET`, a command `POST`; the path is `/<collection>/{id}/<operation-kebab>` for an operation with a target key and `/<collection>/<operation-kebab>` without one. Most models never write it. Experimental since 1.3.0: the shape may change in a MINOR, including removals and renames (docs/compatibility-policy.md).

**Owning provider:** metaobjects-rules

**When to use:** An operation must keep a method or path the derived one would not give it, such as an existing public URL.

**Attributes**

| Attribute | Type | Required | Default | Allowed values | Provider | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `@method` | string | no |  | `GET`, `POST`, `PUT`, `PATCH`, `DELETE` | metaobjects-rules | The HTTP method. Absent: GET for a query, POST for a command. |
| `@path` | string | no |  |  | metaobjects-rules | A path template. Its `{name}` placeholders must be exactly the target's primary key fields when the operation is keyed, and there must be none when it is not; two declared bindings of one API may not share the method and path (ERR_BINDING_PATH_MISMATCH). |

**Allowed children**

_No structural children._


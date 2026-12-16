<!-- @generated — DO NOT EDIT.
     Metamodel reference for the `system` type family — each subtype's composed attributes, allowed children, and cardinality.
     Regenerate with your port's gen command (the metamodel-docs generator) -->

# Metamodel — `system` types

Each section below is one `system.<subType>`. The **Attributes** table lists
the subtype's own + concern-contributed attributes (provider-tagged); universal
documentation attributes are omitted here (see [providers.md](../providers.md)).
**Allowed children** lists the structural child rules with their cardinality
(`min..max`, `*` = unbounded).

### system.base

Abstract system base: the attributes every system.* shares (ADR-0070, call 1). Not authored directly: a `system.base` node fails to load (ERR_ABSTRACT_SUBTYPE_AUTHORED).

**Owning provider:** metaobjects-systems-core

**Attributes**

| Attribute | Type | Required | Default | Allowed values | Provider | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `@owner` | string | no |  |  | metaobjects-systems-core | The organization, or a unit of one, that owns the system: an organization node, by name (`Quillhaven`, `quillhaven::Quillhaven.ParcelOps`). Optional. Whether this model deploys the system is never declared: it is derived from the deployment nodes in the model's own sources. |

**Allowed children**

_No structural children._

### system.software

A system: the apps it is made of, the resources they keep their state in, the roles that act in it and the credentials those roles present. The one kind of system. A file that declares one reads the same in every repository that loads it, so nothing here says whether the reader builds, runs or only calls it. Its children are addressed from outside it as `System.child` (`Parcels.db`), or `pkg::System.child` from another package. Experimental since 1.4.0: the shape may change in a MINOR, including removals and renames (docs/compatibility-policy.md).

**Owning provider:** metaobjects-systems-core

**Rules:** Lives at the document root. Names are unique per type within the system, so an app and a role may share a name: every reference names the type it wants.

**When to use:** Every product or service, including one somebody else runs that an app calls: write it down under its owner's package name.

**Attributes**

| Attribute | Type | Required | Default | Allowed values | Provider | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `@owner` | string | no |  |  | metaobjects-systems-core | The organization, or a unit of one, that owns the system: an organization node, by name (`Quillhaven`, `quillhaven::Quillhaven.ParcelOps`). Optional. Whether this model deploys the system is never declared: it is derived from the deployment nodes in the model's own sources. |

**Allowed children**

- `app.*` — 0..*
- `credential.*` — 0..*
- `resource.*` — 0..*
- `role.*` — 0..*


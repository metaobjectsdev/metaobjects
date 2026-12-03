<!-- @generated — DO NOT EDIT.
     Metamodel reference for the `role` type family — each subtype's composed attributes, allowed children, and cardinality.
     Regenerate with your port's gen command (the metamodel-docs generator) -->

# Metamodel — `role` types

Each section below is one `role.<subType>`. The **Attributes** table lists
the subtype's own + concern-contributed attributes (provider-tagged); universal
documentation attributes are omitted here (see [providers.md](../providers.md)).
**Allowed children** lists the structural child rules with their cardinality
(`min..max`, `*` = unbounded).

### role.base

Abstract role base: an identity that can act in its system. Not authored directly: a `role.base` node fails to load (ERR_ABSTRACT_SUBTYPE_AUTHORED).

**Owning provider:** metaobjects-systems-core

**Attributes**

| Attribute | Type | Required | Default | Allowed values | Provider | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `@credential` | string | no |  |  | metaobjects-systems-core | The name of an existing key this role adopts (`keys/ANTHROPIC_API_KEY`). Never a value. Written only for a key the model cannot create: a role's credential is otherwise implied, with a derived name. |
| `@memberOf` | string[] | no |  |  | metaobjects-systems-core | The groups this role belongs to: `role.group` nodes, by name. A bare name is a role of the same system. A name that resolves to nothing is ERR_REF_UNRESOLVED; one that names another kind of node, or a role that is not a group, is ERR_REF_WRONG_KIND. |

**Allowed children**

_No structural children._

### role.group

Nobody directly: a group exists to carry what its members share (@memberOf), and cannot sign in.

**Owning provider:** metaobjects-systems-core

**When to use:** Several roles that share the same access.

**Attributes**

| Attribute | Type | Required | Default | Allowed values | Provider | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `@credential` | string | no |  |  | metaobjects-systems-core | The name of an existing key this role adopts (`keys/ANTHROPIC_API_KEY`). Never a value. Written only for a key the model cannot create: a role's credential is otherwise implied, with a derived name. |
| `@memberOf` | string[] | no |  |  | metaobjects-systems-core | The groups this role belongs to: `role.group` nodes, by name. A bare name is a role of the same system. A name that resolves to nothing is ERR_REF_UNRESOLVED; one that names another kind of node, or a role that is not a group, is ERR_REF_WRONG_KIND. |

**Allowed children**

_No structural children._

### role.service

A running app or job. A generator creates a login for it and delivers the credential to the app that runs as it (@runsAs).

**Owning provider:** metaobjects-systems-core

**When to use:** Every identity an app or job of the system acts as.

**Attributes**

| Attribute | Type | Required | Default | Allowed values | Provider | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `@credential` | string | no |  |  | metaobjects-systems-core | The name of an existing key this role adopts (`keys/ANTHROPIC_API_KEY`). Never a value. Written only for a key the model cannot create: a role's credential is otherwise implied, with a derived name. |
| `@memberOf` | string[] | no |  |  | metaobjects-systems-core | The groups this role belongs to: `role.group` nodes, by name. A bare name is a role of the same system. A name that resolves to nothing is ERR_REF_UNRESOLVED; one that names another kind of node, or a role that is not a group, is ERR_REF_WRONG_KIND. |

**Allowed children**

_No structural children._

### role.token

Automation outside the system's own apps, given a scoped token: a deploy pipeline, CI, an outside consumer.

**Owning provider:** metaobjects-systems-core

**When to use:** Access handed to something that is not one of the system's apps.

**Attributes**

| Attribute | Type | Required | Default | Allowed values | Provider | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `@credential` | string | no |  |  | metaobjects-systems-core | The name of an existing key this role adopts (`keys/ANTHROPIC_API_KEY`). Never a value. Written only for a key the model cannot create: a role's credential is otherwise implied, with a derived name. |
| `@heldBy` | string | no |  |  | metaobjects-systems-core | Who was handed the token: an organization node, by name (`tidewell::Tidewell`). Optional. A name that resolves to nothing is ERR_REF_UNRESOLVED; one that names another kind of node is ERR_REF_WRONG_KIND. ADR-0070 call 9 also admits a system here; that waits on the reference facet accepting more than one target type. |
| `@memberOf` | string[] | no |  |  | metaobjects-systems-core | The groups this role belongs to: `role.group` nodes, by name. A bare name is a role of the same system. A name that resolves to nothing is ERR_REF_UNRESOLVED; one that names another kind of node, or a role that is not a group, is ERR_REF_WRONG_KIND. |

**Allowed children**

_No structural children._

### role.user

A named person, or an agent acting for one. No shared secret is generated or stored for it.

**Owning provider:** metaobjects-systems-core

**When to use:** A person who signs in to a resource directly.

**Attributes**

| Attribute | Type | Required | Default | Allowed values | Provider | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `@credential` | string | no |  |  | metaobjects-systems-core | The name of an existing key this role adopts (`keys/ANTHROPIC_API_KEY`). Never a value. Written only for a key the model cannot create: a role's credential is otherwise implied, with a derived name. |
| `@memberOf` | string[] | no |  |  | metaobjects-systems-core | The groups this role belongs to: `role.group` nodes, by name. A bare name is a role of the same system. A name that resolves to nothing is ERR_REF_UNRESOLVED; one that names another kind of node, or a role that is not a group, is ERR_REF_WRONG_KIND. |

**Allowed children**

_No structural children._


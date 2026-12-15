<!-- @generated — DO NOT EDIT.
     Metamodel reference for the `credential` type family — each subtype's composed attributes, allowed children, and cardinality.
     Regenerate with your port's gen command (the metamodel-docs generator) -->

# Metamodel — `credential` types

Each section below is one `credential.<subType>`. The **Attributes** table lists
the subtype's own + concern-contributed attributes (provider-tagged); universal
documentation attributes are omitted here (see [providers.md](../providers.md)).
**Allowed children** lists the structural child rules with their cardinality
(`min..max`, `*` = unbounded).

### credential.base

Abstract credential base: something a role presents to prove who it is, and that the model cannot derive. A credential is a child of a system. It never holds a value, in metadata or in settings: where the value is kept, and the name of the key in that store, are settings (`credentials`, keyed by the credential's fully qualified name). The names `credential.keyPair` and `credential.certificate` are reserved, not registered. Not authored directly: a `credential.base` node fails to load (ERR_ABSTRACT_SUBTYPE_AUTHORED).

**Owning provider:** metaobjects-systems-core

**Attributes**

| Attribute | Type | Required | Default | Allowed values | Provider | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `@issuer` | string | no |  |  | metaobjects-systems-core | Who issued the credential: an organization or a system node, by name (`larkspur::Larkspur`). Optional: absent, the owner of the credential's system issued it. A name that resolves to nothing, or to an organization and a system that share it, is ERR_REF_UNRESOLVED; one that names another kind of node is ERR_REF_WRONG_KIND. |
| `@maxAge` | string | no |  |  | metaobjects-systems-core | The longest the credential may live before it is replaced, as the issuer or the design requires: an ISO 8601 duration (`P365D`, `P1Y`, `PT12H`). Optional. A setting may shorten it and may not lengthen it. |

**Allowed children**

_No structural children._

### credential.secret

One shared secret: an API key, a password, a client secret, an opaque token. Whoever holds the value can use it. Experimental since 1.4.0: the shape may change in a MINOR, including removals and renames (docs/compatibility-policy.md).

**Owning provider:** metaobjects-systems-core

**When to use:** A key another party issued that a role of this system presents (an outside API's key), or an existing key the model adopts rather than creates. A credential the model creates for its own roles is implied and never declared.

**Attributes**

| Attribute | Type | Required | Default | Allowed values | Provider | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `@issuer` | string | no |  |  | metaobjects-systems-core | Who issued the credential: an organization or a system node, by name (`larkspur::Larkspur`). Optional: absent, the owner of the credential's system issued it. A name that resolves to nothing, or to an organization and a system that share it, is ERR_REF_UNRESOLVED; one that names another kind of node is ERR_REF_WRONG_KIND. |
| `@maxAge` | string | no |  |  | metaobjects-systems-core | The longest the credential may live before it is replaced, as the issuer or the design requires: an ISO 8601 duration (`P365D`, `P1Y`, `PT12H`). Optional. A setting may shorten it and may not lengthen it. |

**Allowed children**

_No structural children._


<!-- @generated — DO NOT EDIT.
     Metamodel reference for the `organization` type family — each subtype's composed attributes, allowed children, and cardinality.
     Regenerate with your port's gen command (the metamodel-docs generator) -->

# Metamodel — `organization` types

Each section below is one `organization.<subType>`. The **Attributes** table lists
the subtype's own + concern-contributed attributes (provider-tagged); universal
documentation attributes are omitted here (see [providers.md](../providers.md)).
**Allowed children** lists the structural child rules with their cardinality
(`min..max`, `*` = unbounded).

### organization.base

Abstract organization base: the shared root of organization.company and organization.unit (ADR-0070, call 2). Not authored directly: an `organization.base` node fails to load (ERR_ABSTRACT_SUBTYPE_AUTHORED).

**Owning provider:** metaobjects-systems-core

**Attributes**

_No subtype-specific attributes._

**Allowed children**

_No structural children._

### organization.company

A legal entity: it can own systems, operate environments and be handed credentials. Declared once, by the company itself, under its own package, and imported by everyone else. There is no vendor or customer kind: whether a company is one is a fact about the reader, not the company. Experimental since 1.4.0: the shape may change in a MINOR, including removals and renames (docs/compatibility-policy.md).

**Owning provider:** metaobjects-systems-core

**Rules:** Lives at the document root. Its units are its children, addressed `Company.unit` (`pkg::Company.unit` from another package).

**When to use:** Every party that owns a system or holds a token. A party that publishes no metadata is written down by whoever depends on it, under the party's own package name.

**Attributes**

_No subtype-specific attributes._

**Allowed children**

- `organization.unit` — 0..*

### organization.unit

A team or division inside a company. Units nest: a unit is a child of a company or of another unit. Experimental since 1.4.0: the shape may change in a MINOR, including removals and renames (docs/compatibility-policy.md).

**Owning provider:** metaobjects-systems-core

**When to use:** When a system's owner is a team rather than the whole company.

**Attributes**

_No subtype-specific attributes._

**Allowed children**

- `organization.unit` — 0..*


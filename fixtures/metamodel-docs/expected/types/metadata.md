<!-- @generated — DO NOT EDIT.
     Metamodel reference for the `metadata` type family — each subtype's composed attributes, allowed children, and cardinality.
     Regenerate with your port's gen command (the metamodel-docs generator) -->

# Metamodel — `metadata` types

Each section below is one `metadata.<subType>`. The **Attributes** table lists
the subtype's own + concern-contributed attributes (provider-tagged); universal
documentation attributes are omitted here (see [providers.md](../providers.md)).
**Allowed children** lists the structural child rules with their cardinality
(`min..max`, `*` = unbounded).

### metadata.root

Root metadata document

**Attributes**

_No subtype-specific attributes._

**Allowed children**

- `api.*` — 0..*
- `field.*` — 0..*
- `object.*` — 0..*
- `organization.company` — 0..*
- `place.*` — 0..*
- `requirement.*` — 0..*
- `system.software` — 0..*
- `template.*` — 0..*
- `validator.*` — 0..*


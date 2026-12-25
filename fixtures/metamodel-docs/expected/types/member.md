<!-- @generated — DO NOT EDIT.
     Metamodel reference for the `member` type family — each subtype's composed attributes, allowed children, and cardinality.
     Regenerate with your port's gen command (the metamodel-docs generator) -->

# Metamodel — `member` types

Each section below is one `member.<subType>`. The **Attributes** table lists
the subtype's own + concern-contributed attributes (provider-tagged); universal
documentation attributes are omitted here (see [providers.md](../providers.md)).
**Allowed children** lists the structural child rules with their cardinality
(`min..max`, `*` = unbounded).

### member.field

One entry of a group, naming a field of the owning object by its name.

**Owning provider:** metaobjects-screens

**Rules:** Lives only under `group.members`. Its name must match an effective field of the owning object (ERR_GROUP_MEMBER_UNRESOLVED).

**When to use:** One line per field in a group, written as `member: <fieldName>` via the default subtype, so `extends` can add to a group or replace a member in place.

**Attributes**

_No subtype-specific attributes._

**Allowed children**

_No structural children._

**Parents:** `group.members`


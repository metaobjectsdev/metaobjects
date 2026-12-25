<!-- @generated — DO NOT EDIT.
     Metamodel reference for the `group` type family — each subtype's composed attributes, allowed children, and cardinality.
     Regenerate with your port's gen command (the metamodel-docs generator) -->

# Metamodel — `group` types

Each section below is one `group.<subType>`. The **Attributes** table lists
the subtype's own + concern-contributed attributes (provider-tagged); universal
documentation attributes are omitted here (see [providers.md](../providers.md)).
**Allowed children** lists the structural child rules with their cardinality
(`min..max`, `*` = unbounded).

### group.members

A named, ordered set of an object's members for one use: the fields a form collects, the fields a record shows, or the columns of a list.

**Owning provider:** metaobjects-screens

**Rules:** Lives under any object.* (entity, value, projection, report). Written as `group` via the default subtype. Extends another group by dotted name (`Base.list`, `Client.create`); extending a non-group is ERR_GROUP_EXTENDS_NOT_GROUP and an extends cycle is ERR_GROUP_EXTENDS_CYCLE. A member naming no effective field of the owning object is ERR_GROUP_MEMBER_UNRESOLVED. A `create` or `update` group naming a field with effective `@formExclude: true` is ERR_GROUP_MEMBER_FORM_EXCLUDED.

**When to use:** When a form, a record or a list should show a chosen subset of an object's fields, or show them in a chosen order, instead of taking every field by default. Five names have generator defaults: create, update, view, list and choice; any other name is the application's own.

**Attributes**

_No subtype-specific attributes._

**Allowed children**

- `member.*` — 0..*


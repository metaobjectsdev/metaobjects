<!-- @generated — DO NOT EDIT.
     Metamodel reference for the `group` type family — each subtype's composed attributes, allowed children, and cardinality.
     Regenerate with your port's gen command (the metamodel-docs generator) -->

# Metamodel — `group` types

Each section below is one `group.<subType>`. The **Attributes** table lists
the subtype's own + concern-contributed attributes (provider-tagged); universal
documentation attributes are omitted here (see [providers.md](../providers.md)).
**Allowed children** lists the structural child rules with their cardinality
(`min..max`, `*` = unbounded).

### group.views

A named, ordered list of views for one use of an object: the columns of a list, the entries of a record, the inputs of a form, or the summary of a picker.

**Owning provider:** metaobjects-screens

**Rules:** Lives under any object.* (entity, value, projection, report). Written as `group` via the default subtype. `@views` lists entries in display order: each entry names a `field` (that field with its first declared view, else derived from its type), `field.view` (that named view on that field), a `relationship` of the object, `relationship.group` (a group of that relationship's target), another `group` of the same object (a section opened in place), an action (`transition.action` or `operation.command` of the object, or `create`, `update`, `delete`), or a written `place` (looked up only when the object has no field, relationship, group or action of that name). An entry that resolves to nothing is ERR_GROUP_VIEW_UNRESOLVED; one matching more than one target on the object is ERR_GROUP_VIEW_AMBIGUOUS; sections nested in a cycle are ERR_GROUP_NESTING_CYCLE. Extends another group by dotted name (`Base.list`, `Order.create`): `@views` is inherited whole or replaced whole, with no merge of entries. Extending a non-group is ERR_GROUP_EXTENDS_NOT_GROUP and an extends cycle is ERR_GROUP_EXTENDS_CYCLE.

**When to use:** When a list, record, form or picker should show a chosen set of views in a chosen order — including the same field twice under different views (for example, `id` as text and `id.link` as a link) — instead of taking the object's default fields. Five names are reserved with defaults: list, view, create, update and choice; any other name is a section or an application-defined group.

**Attributes**

| Attribute | Type | Required | Default | Allowed values | Provider | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `@views` | string[] | no |  |  | metaobjects-screens | Ordered list of view entries for this group (`field`, `field.view`, `relationship`, `relationship.group`, nested section `group`, action, or written `place`; inherited whole or replaced whole on `extends`). |

**Allowed children**

_No structural children._


<!-- @generated — DO NOT EDIT.
     Metamodel reference for the `place` type family — each subtype's composed attributes, allowed children, and cardinality.
     Regenerate with your port's gen command (the metamodel-docs generator) -->

# Metamodel — `place` types

Each section below is one `place.<subType>`. The **Attributes** table lists
the subtype's own + concern-contributed attributes (provider-tagged); universal
documentation attributes are omitted here (see [providers.md](../providers.md)).
**Allowed children** lists the structural child rules with their cardinality
(`min..max`, `*` = unbounded).

### place.page

A hand-written screen (a place a person can be) or a step, tab or pop-up inside another place.

**Owning provider:** metaobjects-screens

**Rules:** Lives at the document root or nested inside another `place.page` (a step). Written as `place` via the default subtype. `@title` (from `metaobjects-documentation`) is its label. `@opens` lists the places this place leads to (each a written place name or a derived place `<Object>.<group>`). Every entry in `@opens` must resolve to a written place or a derived place of a drawn (concrete, stored) object, else ERR_PLACE_UNRESOLVED. A nested `place` is a step of its parent; the parent opens its first step for free. Core keeps `page.*` free for applications.

**When to use:** To put a hand-written page, board or guided step onto the application's map of screens and state which places it opens, without describing what the page draws inside.

**Attributes**

| Attribute | Type | Required | Default | Allowed values | Provider | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `@opens` | string[] | no |  |  | metaobjects-screens | Ordered list of places this place leads to (each a written place name or a derived place `<Object>.<group>`). |

**Allowed children**

- `place.*` — 0..*


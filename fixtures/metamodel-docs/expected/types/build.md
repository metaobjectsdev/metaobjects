<!-- @generated — DO NOT EDIT.
     Metamodel reference for the `build` type family — each subtype's composed attributes, allowed children, and cardinality.
     Regenerate with your port's gen command (the metamodel-docs generator) -->

# Metamodel — `build` types

Each section below is one `build.<subType>`. The **Attributes** table lists
the subtype's own + concern-contributed attributes (provider-tagged); universal
documentation attributes are omitted here (see [providers.md](../providers.md)).
**Allowed children** lists the structural child rules with their cardinality
(`min..max`, `*` = unbounded).

### build.base

Abstract build base: how an app's deployable is made, the same in every environment. A build is a child of an app. Not authored directly: a `build.base` node fails to load (ERR_ABSTRACT_SUBTYPE_AUTHORED).

**Owning provider:** metaobjects-systems-core

**Attributes**

_No subtype-specific attributes._

**Allowed children**

_No structural children._

### build.image

The app is shipped as a prebuilt container image that its publisher keeps in a registry. The tag deployed is a setting, never an attribute here. Experimental since 1.4.0: the shape may change in a MINOR, including removals and renames (docs/compatibility-policy.md).

**Owning provider:** metaobjects-systems-core

**When to use:** An app whose image someone else builds: a product sold as images that the buyer deploys.

**Attributes**

| Attribute | Type | Required | Default | Allowed values | Provider | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `@repository` | string | yes |  |  | metaobjects-systems-core | Where the publisher keeps the image, without a tag (`registry.example.com/team/app`). |

**Allowed children**

_No structural children._


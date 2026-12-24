- **The docs view links every reference the loader resolved, whatever the attribute is called.** The view (the
  model explorer's data) linked an attribute only when its name was on a fixed list, so a reference declared
  with a reference facet showed as plain text: a system's `@owner`, an app's `@runsAs` and `@provides`, a
  grant's or a source's `@resource`. Each is now a link, with its entry in `refs` and in the target's
  `referencedBy`, in every port. The Rust loader now records what a facet reference resolved to, as the other
  ports already did. A new `quillhaven` case in `fixtures/explorer-conformance/` pins it.

  Upgrading: the docs view and docs site of a model with facet references gain links; regenerate them. Other
  models are unchanged. In Rust, `metaobjects::node::Attr` has a new public field, `resolved_targets`: code
  that builds an `Attr` literal sets it to `None`.

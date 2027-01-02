- **loaders: refuse a `view.*` child directly under `group.views` in every port.** A view declared
  directly under a view group (`group.views`) was previously refused by Java and Kotlin
  (`ERR_CHILD_NOT_ALLOWED`) and in strict mode, while non-strict (default) loads in TypeScript,
  Python, C# and Rust silently accepted and ignored it. Every loader now refuses it in both default
  and strict loads with `ERR_CHILD_NOT_ALLOWED`, naming the view, the group and the object and
  instructing the author to declare the view under its field and name it in `@views`.

  Upgrading: previously-loading models in non-strict TypeScript, Python, C# or Rust that declare a
  `view.*` directly under `group.views` now stop loading; move the view under its field and name it
  (as `field` or `field.view`) in the group's `@views` list.

- **Screens view-group entries and action confirmation (`metaobjects-screens`, ADR-0075 build 5):**
  Extended `group.views @views` in all six ports (TypeScript, C#, Java, Kotlin, Python and Rust)
  to resolve relationships (`relationship`), target-object groups (`relationship.group`), nested
  section groups (`group` of the same object), and actions (`transition.action` or
  `operation.command` of the entity, plus built-in `create`, `update`, `delete`). Added optional
  boolean `@confirm` on `operation.command` and `transition.action` (`delete` always asks and needs
  no attribute). Added `ERR_GROUP_NESTING_CYCLE` for section cycles and extended
  `ERR_GROUP_VIEW_UNRESOLVED` and `ERR_GROUP_VIEW_AMBIGUOUS` across all entry kinds. Updated
  `groupViews(object, name)` to open nested sections in place with each entry's kind and resolved
  target, and added `groupSettableFields(object, mode)` counting fields inside sections of `create`
  and `update`. To-many entries in `create` or `update` load cleanly (refusal belongs to generators).

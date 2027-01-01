- **codegen (Python, Java, Kotlin): the `@provided` value-object check reads the safe member
  name.** A hand-written class for a `@provided` value object is now read under the same escaped
  member name the generated models use (`from` → `from_` in Python, `notify` → `notify_` in Java,
  `class` → `class_` in Kotlin), falling back to the declared name so a class written under it
  keeps working; the Kotlin API-docs page prints the safe property name in the model and payload
  field tables. Generated-output change — regenerate to pick it up; three-way merge preserves
  hand edits.

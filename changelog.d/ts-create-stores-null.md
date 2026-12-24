- **TypeScript: a create stores an explicit null.** The generated routes, the generated create functions,
  the generated form's schema and the contract schemas now take `null` for a field that is not required,
  and the create stores NULL, even when the field has a `@default`. Leaving the field out still gives the
  default, a required field still refuses null, and an `@autoSet` timestamp is still stamped. The generated
  `node:sqlite` module does the same. Before this, null was a 400 on the routes and was read as "left out"
  by the SQLite module.
  **`<Entity>InsertSchema` does not change.** Code that builds on it, such as
  `.shape.status.unwrap()` to make a field required, still refuses a missing value and a null. An entity
  with a field that takes null also gets **`<Entity>InsertBodySchema`**: the insert schema plus null for
  those fields. The generated code parses a create with it; use it where your own code should take null
  too. For an entity with an `@autoSet` field, `<Entity>InsertPreservingBodySchema` is the same thing for
  `insertPreserving<Entity>`. For a subtype of a single-table hierarchy, `<Subtype>InsertBodySchema` leaves
  out the discriminator, as the one a subtype with cross-field rules already had does, and
  `<Subtype>InsertBodyBaseSchema` keeps it.
  **The create type widens** to `T | null | undefined`: code that reads a member of `<Entity>Create` may
  need to handle null. Value objects and entities with no source are unchanged. If you own an entity
  generator from an earlier release, the packaged generators keep using its `<Entity>InsertSchema`, and
  a create refuses null as before. An owned queries, routes or form generator from an earlier release
  also keeps parsing with `<Entity>InsertSchema`, so what it writes refuses null. With an owned queries
  generator, `create<Entity>` no longer type-checks a value typed `<Entity>Create`, which now allows null.
  To fix an owned copy, run `meta eject <name> --force`, which replaces your edits, or change the schema
  name in the copy.
  Generated-output change — regenerate to pick it up; three-way merge preserves hand edits.

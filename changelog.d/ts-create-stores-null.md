- **TypeScript: a create stores an explicit null.** The generated routes, create functions and service
  now take `null` for a field that is not required, and the create stores NULL, even when the field has a
  `@default`. Leaving the field out still gives the default, a required field still refuses null, and an
  `@autoSet` timestamp is still stamped. The generated `node:sqlite` module does the same. Before this,
  null was a 400 on the routes and was read as "left out" by the SQLite module.
  **What your code already imports does not change.** `<Entity>InsertSchema`, `<Entity>Create` and the
  generated form are as in 1.3.5 and take no null. A required field made with
  `<Entity>InsertSchema.shape.status.unwrap()` still refuses a missing value and a null, and a value typed
  `<Entity>Create` still goes into `create<Entity>`.
  An entity with a field that takes null also gets **`<Entity>InsertWithNullsSchema`**: the insert schema
  plus null for those fields. The generated code parses a create with it; use it where your own code should
  take null too. For an entity with an `@autoSet` field, `<Entity>InsertPreservingWithNullsSchema` is the
  same thing for `insertPreserving<Entity>`. For a subtype of a single-table hierarchy,
  `<Subtype>InsertWithNullsSchema` leaves out the discriminator and `<Subtype>InsertWithNullsBaseSchema`
  keeps it. The plain contracts and the `node:sqlite` module name the type `<Entity>CreateWithNulls`, and
  the plain contracts add `parse<Entity>CreateWithNulls`.
  An owned generator from an earlier release (`meta eject`) keeps working, and what it writes refuses null
  as in 1.3.5. If you own the entity generator, or give `entityFile()` a `writer` that overrides
  `writeValidators`, `compose`, `writeTableModule` or `writeShape`, even one that calls `super`, the
  packaged generators beside it also refuse null on a create, as in 1.3.5.
  Generated-output change — regenerate to pick it up; three-way merge preserves hand edits.

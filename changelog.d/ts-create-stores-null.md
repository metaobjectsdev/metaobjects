- **TypeScript: a create stores an explicit null.** The generated `<Entity>InsertSchema`, the create
  type and the contract schemas now take `null` for a field that is not required, and the create stores
  NULL, even when the field has a `@default`. Leaving the field out still gives the default, a required
  field still refuses null, and an `@autoSet` timestamp is still stamped. The generated `node:sqlite`
  module does the same. Before this, null was a 400 on the routes and was read as "left out" by the
  SQLite module. **The create type widens** to `T | null | undefined`: code that reads a member of
  `<Entity>Create` may need to handle null. Value objects and entities with no source are unchanged.
  Generated-output change — regenerate to pick it up; three-way merge preserves hand edits.

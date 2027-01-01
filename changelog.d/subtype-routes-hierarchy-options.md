- **codegen-ts: the routes and services of a subtype take the column options of the whole hierarchy.** In a
  single-table hierarchy a subtype's routes and services, and a many-to-many route that answers a subtype,
  now use the options of every entity of the table, as the base entity's do. **Generated-output change —
  regenerate to pick it up; three-way merge preserves hand edits.**

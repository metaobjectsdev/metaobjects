- **codegen-ts: a string field stored as `jsonb` is read as `unknown`.** The generated read schema typed a
  `field.string` with `@dbColumnType: jsonb` as `z.string()`, while the database driver answers the parsed JSON
  value. It is now `z.unknown()`. Generated-output change — regenerate to pick it up; three-way merge
  preserves hand edits.

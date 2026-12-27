- **`@renamedFrom`: one attribute records any rename, and `meta migrate` keeps the data (ADR-0076).**
  A field, object, column, table or view that changed its name says what it was called before:
  `"@renamedFrom": { "name": "acme::crm::Customer.email" }`. It is a map from a kind of name to the
  old value; several old names go in one string, separated by commas. A new bundled provider,
  `metaobjects-renames`, registers it on every item in TypeScript, C#, Java, Kotlin, Python and Rust
  under metamodel `1.4`. All six check it at load: a short or unknown name is
  `ERR_BAD_ATTR_VALUE`, an old name that is in use again is `ERR_RENAMED_FROM_IN_USE`, and an old
  name under another owner is `ERR_RENAMED_FROM_OTHER_OWNER`. `meta migrate` writes a rename of the
  column, table or schema on Postgres, SQLite and D1, only where the database still has the old name.
  `meta verify --db` says for each line whether that database still needs it.
  A forgotten rename now stops the run and prints the exact line to add to the exact item. To delete
  instead, `--allow drop-column:<schema.table.column>` or `--allow drop-table:<schema.table>` permits
  that one drop.
  An old name still used elsewhere in the model gives an error that names the new one, and the
  notice about a generated file no generator writes any more names the renamed object.
  Every port's `verify`, and `meta migrate`, list what a rename leaves to do by hand, and never fail
  a build for it: `WARN_RENAMED_FROM_NOT_APPLIED` (a topic, a collection),
  `WARN_RENAMED_FROM_STORED_JSON` and `WARN_RENAMED_FROM_PERMISSION`. `meta verify --format json`
  carries them in a new `renames` section.
  A provider marks its own attribute as a name with `"names": { "form": "topic" }`, and
  `@renamedFrom` accepts it as a key with no change to MetaObjects. `meta schema --as json` lists
  the old names of a table and a column as `formerNames`.
  `meta gen` no longer loads `kysely`.

  Upgrading: the committed schema file is now **format 5**, which records the model item each table
  and column came from. **An older `meta` cannot read a format 5 file**, so upgrade every machine and
  CI job that runs `meta migrate` together. Format 4 still loads; the next written migration, or
  `meta migrate baseline --from-db`, writes format 5. `--rename-column`, `--rename-table` and
  `--on-ambiguous` still work and print a deprecation notice: record the rename in the model instead.
  A model without `@renamedFrom` loads and serializes as before.

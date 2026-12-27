- **Two new advisories, an importable Python enum, and a filtered update on Python and Java.**
  - **cli:** `meta verify` advises when a field copies another instead of linking to it: a field on
    a template's payload or reply object with the name and type of an entity field and neither
    `extends` nor an origin (`WARN_UNLINKED_FIELD_COPY`), and one string field name on three or more
    objects with differing `@maxLength` (`WARN_FIELD_LENGTHS_DIFFER`). `meta verify` and `meta gen`
    advise when a declared table name is typed inside SQL text in your own source (`table-name`),
    naming the constant to use. None of these fails a build.
  - **python:** an enum declared on a field now generates an importable `<Entity><Field>Enum` class
    beside the field, as TypeScript does. The field keeps its `Literal[...]` type. Generated-output
    change — regenerate to pick it up. Each model with an
    inline enum gains the class and nothing else.
  - **python, java:** `ObjectManager.update_many(entity, filter, data)` and
    `ObjectManager.updateObjects(connection, metaObject, expression, values)` write every matching
    row in one statement and return how many. A guarded status change is one call, and `0` means
    another writer got there first. A read-only object and an empty filter are refused.
  - **java, fix:** a read, count or delete on a single-table (TPH) subtype with an `OR` in its
    expression could reach another subtype's rows. The expression is now grouped before the
    subtype condition is added.

- **Python runtime: refuse unknown filter and sort names before SQL.** `ObjectManagerDb.find_many`
  and `ObjectManagerDb.count` now reject any filter key (including inside nested `and`
  combinators) or sort key that is neither a declared/inherited field of the object nor the exact
  physical database column of one of its fields, raising `ValueError` before sending any SQL and
  naming the object's full name, the given name, and whether it was a filter or a sort. On a TPH
  discriminator base, the fields and columns of its concrete subtypes also match; a name that the
  subtypes map to different columns is refused. Exact physical column names keep working and now
  map to their declaring field so filter values are encoded through the field's codec. Generated
  FastAPI routes keep their 400 refusals, and `repository_rows` / `repository_count` answer 400
  when `ObjectManagerDb` refuses an unknown filter or sort name that the client sent. A refused name
  that the client did not send stays a server error, and so does an ambiguous name (a TPH subtype
  pair that maps one field name to different columns), which is raised as a plain `ValueError`.

  Upgrading: callers passing an unknown filter or sort name to `ObjectManagerDb` now get a
  `ValueError` before any SQL is sent instead of the raw name being quoted into SQL.

- **Python runtime: refuse unknown filter and sort names before SQL.** `ObjectManagerDb.find_many`
  and `ObjectManagerDb.count` now reject any filter key (including inside nested `and` / `or`
  combinators) or sort key that is neither a declared/inherited field of the object nor the exact
  physical database column of one of its fields, raising `ValueError` before sending any SQL and
  naming the object's full name, the given name, and whether it was a filter or a sort. Exact
  physical column names keep working and now map to their declaring field so filter values are
  encoded through the field's codec. Generated FastAPI routes keep their 400 refusals and translate
  any unknown filter or sort error that reaches `ObjectManagerDb` through `repository_rows` /
  `repository_count` into a 400 response instead of a 500.

  Upgrading: callers passing an unknown filter or sort name to `ObjectManagerDb` now get a
  `ValueError` before any SQL is sent instead of the raw name being quoted into SQL.

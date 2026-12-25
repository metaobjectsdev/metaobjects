- **An entity that extends a saved entity and adds only a read view now loads, migrates, reads and
  saves, in all six languages.** Before, `OrderListing extends Order` with one read-only
  `source.rdb @role: replica` was refused with `ERR_SOURCE_NO_PRIMARY` unless it repeated the
  table; then `meta migrate` refused the pair with `ERR_DUPLICATE_SQL_NAME`, and the generated C#
  answered 500 on every database request. The extending entity now inherits its base's writable
  source. `meta migrate` makes one table and one view for the pair, and no generated code declares
  the table twice: a write to either object goes to the base's table, and the extending object is
  read through its own view. A field the view adds is read-only. A model that repeats the table
  still loads and means the same. The extending entity must declare its own view, and it may declare
  an inherited field again to change how it looks (a view, a title). When it stores something
  differently, `meta migrate` still refuses the pair, and the message now names the field and the
  difference. An object with no writable source, own or inherited, is still
  refused, and so are two objects on one table when neither extends the other. Gated by three
  `fixtures/conformance/` cases and the new `extended/` API sub-corpus in every port, and by the new `fixtures/shared-table-conformance/` corpus. See "Keep
  the view on a second object" in `docs/features/source-kinds.md`.
  Generated-output change — regenerate to pick it up; three-way merge preserves hand edits. Only a
  model with such a pair changes.

# Shared table corpus

When does an entity that extends a stored entity keep its rows in the base's table? Every port
answers with one function (`sharedTableBase` in TypeScript, `SharedTable` in C# and Java,
`shared_table_base` in Python and Rust), and every port's test runs these cases.

- `meta.orders.json` is the base model: `Order`, stored in `orders`.
- `cases.json` holds the cases. `children` are the children of
  `object.entity OrderListing extends Order`, loaded beside the base model. `shares` says whether
  `OrderListing` keeps its rows in `orders`.

The rule:

- **The extending entity must declare a read-only source of its own.** An inherited view does not
  count.
- **It must store nothing the base's table does not.** A field, key, index, enforced reference or
  validator it adds, or declares again with a different column or constraint, ends the sharing.
- **A redeclaration that only changes how a node looks keeps it.** Views, titles, descriptions and
  filter flags are never compared.
- Values are compared as resolved through `extends` (ADR-0039), so leaving an attribute out of a
  redeclaration that does not `extends` the base's field is a difference.

`differences` holds the lines `meta migrate` prints under `ERR_DUPLICATE_SQL_NAME`. Only the
TypeScript tests check them, because the migration helper is TypeScript only (ADR-0015). An empty
list means the pair is refused with no line, because it has no view.

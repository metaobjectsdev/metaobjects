# `api-contract-conformance/declared-sort/`: a list sorts only on declared fields

Cross-port REST contract for a list route that sorts only on the fields the metadata marks
sortable: `@sortable: true`, or `@filterable: true` with no `@sortable`.

This sub-corpus has no model of its own. It runs over the root `meta.json` and `seed.json`, whose
`Author` has a sortable `name`, a `bio` that is filterable and says `@sortable: false`, and an
`issuedCurrency` with no mark at all.

## The contract

- **A sortable field sorts.** `?sort=name:asc` answers `200`, and the field name is matched as written.
- **A field that says `@sortable: false` is refused**, though it is filterable:
  `400 {"error": "invalid_sort", "field": "bio"}`.
- **An unmarked field is refused** the same way. An unmarked column is usually an unindexed one, and
  sorting a large table by it reads the whole table.

## Which lanes run it

| Port | How it serves declared-only sort |
|---|---|
| TypeScript | as shipped |
| Rust | as shipped |
| C# | `new RoutesGenerator { Sort = RoutesSort.Declared }`; by default a C# list sorts on every scalar field that is not a credential |
| Java | `<listSort>declared</listSort>` on `SpringControllerGenerator`; by default a Java list sorts on every scalar field that is not a credential |
| Kotlin | `<listSort>declared</listSort>` on `KotlinSpringControllerGenerator`; by default a Kotlin list sorts on every scalar field that is not a credential |
| Python | `options: { sort: declared }` on `routes` (`router_generator(sort="declared")`); by default a Python list sorts on every scalar field that is not a credential |

Generated lane only: what is under test is the sort rules a port's generator emits.

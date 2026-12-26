# `text-sort-case/` API-contract sub-corpus

Generated-lane cross-port conformance for `layout.dataGrid @textSortCase`
(`ADR-0068` Amendment 2, `docs/features/api-contract.md` "Text sort case").

## Model

Two entities in `acme::produce`:

- **`Item`** (`items` table): `id`, `name`, `aisle`, `rank` (`field.int`), `note` (nullable
  `field.string`, `@sortable: true`), `memo` (nullable `field.string`, unmarked — neither
  `@sortable` nor `@filterable`), `grade` (string-backed `field.enum` with mixed-case values
  `["Alpha", "beta", "Delta", "gamma"]`), and `tier` (int-backed `field.enum`). Declares two
  `layout.dataGrid` layouts: `default` (`@textSortCase: "insensitive"`) and `exact`
  (`@textSortCase: "sensitive"`), so its list route (generated with declared-only sort in every
  port) accepts both `:insensitive` and `:sensitive` on its marked sortable text columns (`name`,
  `aisle`, `note`, `grade`) and refuses them on non-text columns (`rank`, `tier`) and unmarked
  columns (`memo`).
- **`Label`** (`labels` table): `id`, `name`. Declares one `layout.dataGrid` (`@textSortCase:
  "insensitive"` only), so its list route accepts `:insensitive` and refuses `:sensitive` with
  `400 invalid_sort`. Its rows add `Z`/`z` and `É`, `é`, `ß`, `İ` to the plain names:
  `:insensitive` ignores the case of A to Z and other letters follow by code point.

## Collation independence

PostgreSQL runners create the text columns with a non-C collation (`COLLATE "en-x-icu"` /
`en_US.utf8`), where the database's default sort order is dictionary order (`apple, Apricot,
banana, Banana`), proving that `:sensitive` overrides it to code-point order (`Apricot, Banana,
apple, banana`). SQLite runners prove that `:insensitive` overrides SQLite's default `BINARY`
collation (and `:sensitive` overrides `COLLATE NOCASE`). MySQL 8.4 runners (in TypeScript, C#,
Java, Kotlin, and Python — the five ports that emit MySQL list routes) create columns with
`utf8mb4_0900_ai_ci` (case-insensitive default) and prove `:sensitive` and `:insensitive` with
`COLLATE utf8mb4_bin` produce the same order and keyset cursor paging (including nulls).

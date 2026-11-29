- **Python: the loader enforces the rc.21 view vocabulary.** `origin.function` signature and
  identifier rules, dotted-path references in `origin.computed` and in an `origin.first`
  `@filter`, a scalar `origin.aggregate` read from a computed field, passthrough from a `@grain`
  value object and derived-field cycle detection now load and fail as they do in TypeScript and
  C#. The two ledgered fixtures (`error-origin-function-free-sql`,
  `projection-view-vocabulary-rc21`) pass, and the Python expected-failures ledger is empty. A
  bare `@from` or base head on a projection now resolves in the file's default package. The
  `xpkg-value-object-refs` codegen corpus and the generated `key-types` api-contract lane now run
  in Python.

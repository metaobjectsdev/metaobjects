- **codegen-ts: an entity with a filterable field named `limit`, `offset` or `sort` compiles.** Its
  generated filter type declared the name twice. Filter on such a field inside `and` or `or`; at the
  top level the name is still the list option.

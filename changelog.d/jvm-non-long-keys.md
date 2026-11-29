- **Java and Kotlin: generated controllers serve uuid, string and int primary keys**, gated by the
  shared `key-types` api-contract corpus in both generated lanes. The Kotlin controller now writes
  an assigned primary key (no `@generation`, no `@default`) from the request body on create,
  where it skipped the column and the insert failed `NOT NULL`; increment and generated-uuid keys
  are unchanged. Generated-output change for assigned-key entities only.
- **Java: the entity generator qualifies same-named types from two packages.** A file referencing
  two value objects named alike in different metadata packages writes each fully qualified, where
  it refused the model with `ERR_WRITER_IMPORT_CONFLICT`. Java, Kotlin and Python now run the
  `xpkg-value-object-refs` codegen corpus. `KotlinApiDocsRenderer` moved onto `KotlinWriter`,
  with byte-identical output.

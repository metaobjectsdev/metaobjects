- **Java: the entity generator qualifies same-named types from two packages.** A file referencing
  two value objects named alike in different metadata packages writes each fully qualified, where
  it refused the model with `ERR_WRITER_IMPORT_CONFLICT`. Java, Kotlin and Python now run the
  `xpkg-value-object-refs` codegen corpus. `KotlinApiDocsRenderer` moved onto `KotlinWriter`,
  with byte-identical output.

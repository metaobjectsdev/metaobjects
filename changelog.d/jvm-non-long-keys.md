- **Java and Kotlin: generated controllers serve uuid, string and int primary keys**, gated by the
  shared `key-types` api-contract corpus in both generated lanes. The Kotlin controller now writes
  an assigned primary key (no `@generation`, no `@default`) from the request body on create,
  where it skipped the column and the insert failed `NOT NULL`, and a TPH subtype create that
  omits it is a 400 (`invalid_type` on the key); increment and generated-uuid keys are unchanged. Generated-output change for assigned-key entities only.

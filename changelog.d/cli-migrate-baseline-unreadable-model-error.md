- **TypeScript CLI: report the metadata load error instead of a database-owner error when `meta migrate` cannot read the model.**
  When `meta migrate baseline` (or any other Postgres-connecting `meta migrate` subcommand:
  `--from-db`, `--apply`, `apply-pending`, `status`, `--rollback`) failed to read the model during
  the pre-connect owner lookup, it printed `migrate: cannot tell which role owns the database`
  instead of `failed to load metadata`, sending people to look at database roles instead of the
  model. It now reports the same `failed to load metadata` error and exit code `1` as `meta gen`
  and the neighbouring commands.

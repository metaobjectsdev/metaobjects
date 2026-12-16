- **TypeScript: `meta migrate` connects as the role granted `owner` on the database (plan row
  P1b, round 2 design slice 6, part 2, ADR-0070 Amendment 6).** When the objects a run migrates
  name a `resource.rdb` through `source.rdb @resource`, and a role holds a `grant.rdb` with
  `@access: owner` on it, every subcommand that connects on Postgres (`--from-db`, `--apply`,
  `--rollback`, `baseline` and `apply-pending`) logs in as that role, so it owns every table and
  view a migration creates. The model says which role and never holds a password: the login is the
  role's derived name, `<system>_<role>`, and an address with no login takes it, with the password
  from `<SYSTEM>_<ROLE>_<RESOURCE>_PASSWORD` in the environment. An address that names another
  login, an app's role or the administrator, is refused before it connects
  (`ERR_MIGRATE_NOT_OWNER`), and so is a session the server reports as anyone else; a missing
  password variable is named (`ERR_MIGRATE_OWNER_PASSWORD_UNSET`); objects in two databases
  (`ERR_MIGRATE_RESOURCES_MIXED`) and two owning roles (`ERR_MIGRATE_OWNER_AMBIGUOUS`) are refused,
  and `migrate.scope` separates them. Objects in two databases are refused only when one of them
  has an owner. `@metaobjectsdev/migrate-ts` exports `migrationOwner`,
  `ownerConnectionUrl` and `assertConnectedAsOwner`; `@metaobjectsdev/metadata` exports the
  derivations the delivery pack already used, `roleLoginName`, `roleSecretKey`, `keyVariable` and
  `ROLE_PASSWORD_OUTPUT`, so the login the provisioning step creates and the login migrate connects
  as are one definition. The persistence corpus gains two migration scenarios,
  `owner-runs-migration` and `non-owner-role-refused`, with the `provision`, `connect-as`, `env`,
  `expect.refused` and `expect.session-user` keys. No vocabulary changes; `metamodelVersion` is
  unchanged. A model whose sources name no resource, SQLite and D1 are unchanged.

  Upgrading: a Postgres project whose model grants `owner` on the database its sources name now
  runs migrations as that role. Create the role first (the delivery pack's provisioning SQL), then
  drop the login from `--db` / `DATABASE_URL` and set the owner's password variable, or put the
  owner's login in the address. `apply-pending` and `--rollback` now load the metadata on Postgres
  to find the owner; a project with no metadata replays as before.

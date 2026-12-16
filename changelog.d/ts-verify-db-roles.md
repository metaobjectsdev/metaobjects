- **TypeScript: `meta verify --db` compares roles, grants, schema owners and `MAINTAIN` with the
  model (plan row P2, round 2 design slice 12, ADR-0070 Amendment 7).** On Postgres, when the
  verified objects name a `resource.rdb` through `source.rdb @resource` and a `grant.rdb` names it,
  the run reads the catalogs and reports each difference from what the model grants, as the delivery
  pack's provisioning SQL writes it: a missing role, a group that can log in or a login role that
  cannot, a missing `@memberOf` membership, a role that may not connect, a database or schema owned
  by anyone but the role granted `owner`, a missing schema, and a missing `USAGE`, table, sequence
  or default privilege for `read`, `readWrite` and `maintain: true` (`MAINTAIN`, PostgreSQL 17 and
  later; an older server is a finding when a grant asks for it). Privileges the model does not grant
  are reported too, on the database, its schemas and their tables and sequences, held by `PUBLIC`,
  by a role the model does not name, or by a named role beyond its grants. A role the model does not
  name is reported when it holds a privilege on the model's database, schemas, tables or sequences;
  one with no privilege there cannot affect the store and is not listed. It changes nothing: an
  extra role is reported, never dropped. Each finding is a `roles:` line in the report and in
  `--format json`'s `schemaDrift.findings`, and fails the run. The database is found exactly as
  `meta migrate` finds the one it runs as owner of; objects in two databases that both declare roles
  are refused (`ERR_VERIFY_ROLES_RESOURCES_MIXED`), and `migrate.scope` separates them. A resource no
  grant names, a model whose sources name none, SQLite and D1 are unchanged. `@metaobjectsdev/migrate-ts`
  exports `roleDriftEstate`, `expectedRoleEstate`, `checkRoleDrift` and `migratedResources`;
  `@metaobjectsdev/metadata` exports `GRANT_ACCESS_READ_WRITE` and `GRANT_ACCESS_READ`. No vocabulary
  changes; `metamodelVersion` is unchanged.

  Upgrading: a Postgres project whose model grants roles on the database its sources name now has
  them checked by `meta verify --db`. Run the provisioning step first; a privilege granted by hand
  that the model does not declare now fails the run until it is declared or revoked. The delivery
  pack's provisioning SQL now revokes `PUBLIC`'s privileges on every schema (PostgreSQL gives `PUBLIC`
  `USAGE` on `public`); a database provisioned before that has the privilege still, and `verify --db`
  reports it until the provisioning step runs again or `REVOKE ALL ON SCHEMA <schema> FROM PUBLIC` is run.

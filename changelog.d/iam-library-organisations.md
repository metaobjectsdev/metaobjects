- **`iam` library (preview): organisations, organisation roles, membership status and source, dotted
  permission keys.** A `Group` now names its organisation in a required `organisationId`, and an
  organisation's own row names itself, so two organisations can each have a group with the same key.
  A `Role` may belong to one organisation; a role with no `organisationId` is built in. A
  `GroupMember` carries a `status` (`invited`, `active`, `suspended`; default `active`) and a
  `source` (`manual`, `invitation`, `sign_in`, `provisioning`; default `manual`). Permission keys are
  documented as dotted names (`purchasing.approve`), the form `@permission` accepts. No vocabulary
  changes. See `docs/features/libraries.md`, "`iam`: organisations, memberships and permission keys".

  Upgrading: if you already use `iam/db`, change your database as follows:
  - `iam_group`: add `organisation_id`, choose or insert the organisation row (its `organisation_id`
    is its own `id`), set the column on every group, then make it `NOT NULL` and add the foreign key
    to `iam_group`. An application without tenants needs one organisation row. The generated
    migration cannot choose the value, so fill the column before you make it required.
  - `iam_group`: `uqGroupKey` is now unique on `(organisation_id, key)`; drop and recreate it.
  - `iam_role`: add a nullable `organisation_id` with a foreign key to `iam_group`. Existing roles
    stay built in. `uqRoleKey` is now unique on `(organisation_id, key)`, and `uqBuiltInRoleKey` is a
    new unique key on `key` where `organisation_id IS NULL`. MySQL has no partial indexes: see the
    docs section above.
  - `iam_group_member`: add `status` and `source`, both `NOT NULL` with defaults `active` and
    `manual`. Existing memberships take the defaults.
  - `iam_permission`: rewrite keys such as `purchasing:approve` to `purchasing.approve`, together with
    the code that checks them, if you want to use them as `@permission` values.

  Permission checks should now also require an `active` membership. A copy made with
  `meta eject iam` does not change.

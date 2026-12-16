- **A credential is a node, and `@credential` is a typed link to one, in every port (ADR-0070
  Amendment 3).** `metaobjects-systems-core` registers `credential.base` (abstract: `@issuerSystem`, a
  system, and `@issuerOrganization`, an organization, at most one of them, so no argument holds two
  kinds of name; `@maxAge`, an ISO 8601 duration that nothing enforces yet) and `credential.secret`,
  a child of a system. Both issuers set, or a `@maxAge` that is not an ISO 8601 duration, is
  `ERR_BAD_ATTR_VALUE`. `credential.keyPair` and `credential.certificate` are reserved, not registered. A
  credential node never holds a value. `@credential` on a role and on `grant.api` is no longer a
  key's name in free text: it names a credential of the role's own system, checked by the
  reference facet. A credential of another system is the new `ERR_CREDENTIAL_OTHER_SYSTEM`; a
  name that resolves to nothing, an old key name included, is `ERR_REF_UNRESOLVED`, with a
  message that says how to declare the credential; one that names another kind of node is
  `ERR_REF_WRONG_KIND`. The reference facet gains a `within` key (a value is a child of the node
  another reference attribute of the same node names), and `grant.api @operations` uses it: an
  operation the API does not declare is the new `ERR_GRANT_OPERATION_UNKNOWN`. The key's name in
  its store is a setting: `credentials` in `.metaobjects/settings.json`, keyed by the credential's
  fully qualified name, with `key` and `store`. Absent, the name is derived,
  `<SYSTEM>_<CREDENTIAL>` (`LEDGER_LARKSPUR_API_KEY`), and the store is `secrets.adopted`. A key
  for a credential the model does not declare is `ERR_SETTING_NAMES_NOTHING`, and an undeclared
  store `ERR_SETTINGS_UNKNOWN_STORE`. `names.json` keeps its shape and holds the derived name; the
  Compose, systemd and Railway packs read the setting. A role's `@credential` is now what the role
  presents to the APIs it calls; it no longer prefixes the names of the passwords generated for
  the role's logins, which take the generated names every other role's do. The systems
  vocabulary is labelled experimental: in each type's description, in
  `docs/features/stability-labels.md`, in `docs/compatibility-policy.md` and in the agent
  context. New conformance fixtures `systems-credential-link`, `error-ref-unresolved-credential`,
  `error-ref-wrong-kind-credential`, `error-credential-other-system`,
  `error-credential-two-issuers`, `error-credential-max-age-invalid` and
  `error-grant-operation-unknown`. `metamodelVersion` stays `1.4`, this release's. Generated-output
  change — regenerate to pick it up; three-way merge preserves hand edits.

  Upgrading: for each `@credential` that holds a key's name (`credential: keys/LARKSPUR_API_KEY`):
  (1) add a `credential.secret` child to the system that holds the role, with a name of its own
  and, when another party issued the key, its `issuerSystem` or `issuerOrganization`
  (`- credential.secret: { name: larkspurApiKey, issuerOrganization: larkspur::pay::Larkspur }`); (2) set `credential:` to that name
  (`credential: larkspurApiKey`); (3) to keep the key under its existing name or store, add it to
  the settings file: `"credentials": { "quillhaven::ledger::Ledger.larkspurApiKey": { "key":
  "LARKSPUR_API_KEY", "store": "partners" } }`. Without that entry the key is read under the
  derived name from `secrets.adopted`. (4) A role's `@credential` used to prefix its logins'
  password keys (`<credential>_<RESOURCE>_PASSWORD`); those keys now take the generated name
  (`<SYSTEM>_<ROLE>_<RESOURCE>_PASSWORD`): move the stored passwords, or let the provisioning step
  make new ones. (5) Check each `grant.api @operations` names operations its API declares. Then
  run `meta verify`. Rust: `ReferenceFacet` has a new field, `within`; a struct literal adds
  `within: None`.

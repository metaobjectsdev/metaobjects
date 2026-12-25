- **`iam` library (preview): optional sign-in records.** A new add-on layer declares invitations,
  sessions, API tokens, sign-in connections (one or more per organisation), verified email domains,
  and the link from a user to their id at an outside provider or a provisioning service.
  `iam/signin` adds the records and no tables; `iam/signin-db` adds six tables and brings `iam/db`.
  A project on `iam` or `iam/db` gets nothing new. Token rows hold a hash and a short prefix that is
  not secret, a connection holds the name of its client secret's key and never the secret, and
  `User` still has no credential field. `meta eject iam` copies what it did before; `meta eject`
  now also takes a layer, so `meta eject iam/signin-db` copies the library with these records. No
  vocabulary changes. See `docs/features/libraries.md`, "`iam`: the sign-in records".

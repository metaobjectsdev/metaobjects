- **codegen-ts: a generated permission policy over the `iam` library.** The new opt-in generator
  `iamPolicyFile()` (`iam-policy`) writes the `policy` that generated services and guarded routes
  ask. It allows an actor who holds the permission through a role in the current organisation. An
  organisation's own roles count the same as the built-in ones; a membership that is not active, or
  a role of another organisation, counts for nothing. It also writes the list of every permission
  the model asks about, `seedPermissions()` to add their rows to the permission table (in batches,
  so it also runs on Cloudflare D1), and
  `missingPermissions()` to tell when the table lacks one. With it in the run, `securityTests()`
  also emits `policy.test.ts`, which proves the policy on your test database. A project that does
  not list the generator gets the same output as before. No vocabulary changes. See
  `docs/features/libraries.md`, "`iam`: the generated policy".

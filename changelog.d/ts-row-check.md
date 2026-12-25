- **A policy can allow one record and refuse another: the `api.rowCheck` setting for generated
  TypeScript services (ADR-0073).** With `"api": { "guard": "required", "rowCheck": "on" }` in
  `.metaobjects/config.json`, the generated service asks your policy as before, reads the row, and
  asks the same policy again with it. That covers a read, an update, a delete, a transition and a
  declared operation that finds its target by key; a create asks again with the validated input. A
  refused row answers `403`, a missing or hidden one `404`, and a write asks inside its own
  transaction. Lists still ask once and are not narrowed. The policy `iamPolicyFile()` writes takes
  your own limit as `allowsRow`, which can only narrow what a role gives, and the security tests gain
  a refused-row case. With the setting on, a create or update body is validated before the before
  hook runs, and the flat routes refuse an object with a route for one record. Python, Java, Kotlin,
  C# and Rust refuse to generate data access while it is on. A project without it gets the same
  output as before. No vocabulary changed. See `docs/features/api-contract.md`.

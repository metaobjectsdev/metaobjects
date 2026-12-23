- **Security rules in `meta verify` (all six ports for systems rules; TypeScript for settings and hidden-field advisories).**
  - **Core systems `security` rule (all six ports: TypeScript, C#, Java, Kotlin, Python, Rust).** The
    systems provider now registers a fourth model rule, `security` (`modelRulesCounts` moves from 3 to
    4 rules from 1 provider):
    - `ERR_CLIENT_STORE_GRANT` (`error`): an `app.client` running as a role that holds (directly or
      through `@memberOf` groups) any non-API resource grant (`grant.rdb`, `.objectStore`,
      `.keyValue`, `.document`, `.search`, `.queue`, `.stream`).
    - `WARN_SERVICE_RUNS_AS_OWNER` (`warn`): an `app.service` running as a role that holds (directly
      or through `@memberOf` groups) a `grant.rdb` with `@access: owner` (`app.job` is excluded).
    - `WARN_CREDENTIAL_SHARED` (`warn`): a declared `credential.*` presented by more than one distinct
      `role.*` of its system (via `role @credential` or `grant.api @credential`).
    - `WARN_GRANT_ALL_OPERATIONS` (`warn`): a `grant.api` omitting `@operations` against an API that
      declares more than one `operation.*` child.
  - **Delivery pack settings rule (TypeScript).** `ERR_SECRET_VALUE_IN_SETTINGS` (`error`) fails
    `verify` when `.metaobjects/settings.json` supplies a plain scalar value (rather than a
    `{ "key": "..." }` reference) for a secret variable — either a `secret: true` variable from the
    app's contract or an `@secret: true` field on a non-abstract `object.settings` node.
  - **Writable hidden form field advisory (TypeScript).** `WARN_HIDDEN_FIELD_WRITABLE` (`warn`,
    advisory) flags a `view.hidden` field on a concrete writable entity that the generated API still
    accepts on write (not excluded by `@formExclude`, `@mutability: "readOnly"`, `@autoSet`, an
    auto-generated primary key, `origin.*`, a TPH discriminator pin, or a credential view).
  - No vocabulary changes; `metamodelVersion` is unchanged.

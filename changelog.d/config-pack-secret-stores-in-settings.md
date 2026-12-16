- **Config pack: secret stores come from the settings file (ADR-0070, call 13).** The independent
  `config` pack's key manifest and `.keys-axi.toml` generators read `secrets.stores` from
  `.metaobjects/settings.json` instead of `vault.infisical` nodes: one `.keys-axi.toml` table per
  `infisical` store, keyed by its Infisical environment. The settings file gains an optional
  `secrets.default` naming the store a developer's tools use when no environment is given (the
  top-level `scope` and `default_environment` of `.keys-axi.toml`); naming an undeclared store is
  `ERR_SETTINGS_UNKNOWN_STORE`, and `@metaobjectsdev/sdk` exports `resolveDefaultStore`.
  `vault.infisical` and `scope.env` are retired once the `railway` and `cloudflare` emitters read
  the settings too (see the cloudflare pack's entry). Packs are TypeScript only and unpublished
  (ADR-0069). See `packs/config/CHANGELOG.md`.

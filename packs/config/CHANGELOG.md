# Changelog — config pack (`metaobjects-config`)

This pack's own changelog (ADR-0069). Its versions are its own; they never move core's
`metamodelVersion` or package versions.

## [0.1.0] — unreleased (preview, unpublished)

First version. TypeScript only.

- **Secret stores are settings (ADR-0070, call 13; plan row D3).** `keyManifestFile()` and
  `keysAxiTomlFile()` read `secrets.stores` from the project's `.metaobjects/settings.json`
  instead of `vault.infisical` nodes, and declare that file as a generator input.
  `.keys-axi.toml` writes one `[environments.<env>]` table per `infisical` store, keyed by the
  store's `env` (absent: its name), and takes its top-level `scope` and `default_environment`
  from `secrets.default` (written only when that store is an `infisical` store, omitted otherwise). The manifest's `vaults` becomes `stores` plus
  `defaultStore`. `keysAxiTomlFile({ vault })` and `KeysAxiTomlOptions` are gone. New exports:
  `loadProjectSettings`, `readStores`, `SETTINGS_INPUT` and their types. `.env.example` is
  unchanged.
- `vault.infisical` and `scope.env` stay registered as a holdover read only by the `railway` and
  `cloudflare` emitters; W1 and CF remove them (README, "Holdover").

- `object.settings`: a settings group whose fields are the settings, scalar field subtypes only.
- `@secret`, `@envName` and `@phase` (`runtime` | `build`), optional attributes on every field
  subtype, read on settings.
- `vault.infisical`, admitted at the document root, with `scope.env` children (`@project`,
  `@env`) and an optional `@defaultScope`.
- Generators: `envExampleFile()` (`.env.example`), `keyManifestFile()` (`keys.manifest.json`)
  and `keysAxiTomlFile()` (`.keys-axi.toml`).

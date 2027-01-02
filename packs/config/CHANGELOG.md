# Changelog — config pack (`metaobjects-config`)

This pack's own changelog (ADR-0069). Its versions are its own; they never move core's
`metamodelVersion` or package versions.

## [Unreleased]

- **Fixed: `load-keys.sh` treats an Infisical 404 with `{"message": "Secret not found."}` (or without the period) as a missing key.**
  `mo_json` appends a trailing `.` to preserve trailing newlines; `mo_infisical` now strips it from `message` before matching, so an app
  with optional keys starts instead of failing with a wrong-project error while a wrong project, environment or folder and a missing
  required key still refuse.
  **Generated-output change — regenerate to pick it up; three-way merge preserves hand edits.**

## [0.2.0]

- **The pack is `stable`** ([Stability labels](../../docs/features/stability-labels.md)). Nothing else changes: no vocabulary, no generated output.
- The version moves with the other deployment packs, which require `>=0.2.0 <0.3.0`.
- **New: a start script that gets an app's own keys.** `renderStartScript()` writes `load-keys.sh` for a platform pack: it asks
  Infisical or a private file for the app's keys, stops the start when the store is silent or a required key is missing, and becomes the app's
  command. `checkedCommand()` writes the check for a platform that holds the keys itself. See [an app that gets its own keys](../../docs/features/deployments.md#an-app-that-gets-its-own-keys).
- **Two `infisical` stores may use the same environment name in two projects.** Only two stores that are one place, the same project and environment, are refused.
  `.keys-axi.toml` has one table for each name: the default store's, else the first, with a comment that names the other.

## [0.1.0] (preview)

The first version on npm: `npm install --save-dev @metaobjectsdev/pack-config`. The entries below also say what changed since the
test builds (`0.1.0-rc.N`).

First version. TypeScript only.

- **Requires core 1.4 (`>=1.4.0 <2.0.0`).** The range of the first test builds was `>=1.3.0 <2.0.0`.
  Upgrading from `0.1.0-rc.1`: that build declares `@secret`, which core 1.4 registers itself, so on core 1.4 the
  model fails to load (`attribute "secret" is already declared on "field.base"`). Move every pack you use to
  `0.1.0-rc.2` or later in the same change as core.
- **Breaking: `vault.infisical` and `scope.env` are retired (plan row CF).** Their last reader, the
  `cloudflare` emitter, reads `secrets.stores` now. A model that declares either fails to load with an
  error that names `secrets.stores` and points at `packs/cloudflare/CHANGELOG.md`. Also removed: the
  `readVaults`, `MetaVault`, `MetaVaultScope`, `isVault` and `isVaultScope` exports and the
  `metadata.root` rule that admitted a vault. Fixture `config-settings-and-vault-success` is now
  `config-settings-success`; `config-scope-missing-project-fails` and
  `config-scope-outside-vault-fails` are gone with the type.
- **Secret stores are settings (ADR-0070, call 13; plan row D3).** `keyManifestFile()` and
  `keysAxiTomlFile()` read `secrets.stores` from the project's `.metaobjects/settings.json`
  instead of `vault.infisical` nodes, and declare that file as a generator input.
  `.keys-axi.toml` writes one `[environments.<env>]` table per `infisical` store, keyed by the
  store's `env` (absent: its name), and takes its top-level `scope` and `default_environment`
  from `secrets.default` (written only when that store is an `infisical` store, omitted otherwise). The manifest's `vaults` becomes `stores` plus
  `defaultStore`. `keysAxiTomlFile({ vault })` and `KeysAxiTomlOptions` are gone. New exports:
  `loadProjectSettings`, `readStores`, `SETTINGS_INPUT` and their types. `.env.example` is
  unchanged.
- `vault.infisical` and `scope.env` stay registered as a holdover read only by the
  `cloudflare` emitter; plan row CF removed them (the first entry above). The Railway emitter reads
  `secrets.stores` (plan row W1).
- `infisicalPlace(store)` is exported: the Infisical project and environment a store names, read
  the same way by `.keys-axi.toml` and by a platform pack's secret scripts.

- `object.settings`: a settings group whose fields are the settings, scalar field subtypes only.
- `@secret`, `@envName` and `@phase` (`runtime` | `build`), optional attributes on every field
  subtype, read on settings.
- `vault.infisical`, admitted at the document root, with `scope.env` children (`@project`,
  `@env`) and an optional `@defaultScope`.
- Generators: `envExampleFile()` (`.env.example`), `keyManifestFile()` (`keys.manifest.json`)
  and `keysAxiTomlFile()` (`.keys-axi.toml`).

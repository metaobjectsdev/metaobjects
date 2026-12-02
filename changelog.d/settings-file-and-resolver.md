- **TypeScript: a settings file for platform, product, size and secret store (ADR-0070, calls 5
  and 13).** `.metaobjects/settings.json` sits beside `config.json`, and only TypeScript reads
  it, so no port's config reader changes. It carries `targets`, `platforms`,
  `resourceDefaults` (keyed by platform, then resource kind), `purposes`, `environments` and
  `secrets.stores`, and may `extends` a shared estate file (a relative path or a package),
  merged key by key with the nearer file winning. `@metaobjectsdev/sdk` adds `loadSettings` and
  a resolver (`resolveTarget`, `resolveResource`, `resolveApp`, `resolveGeneratedStore`,
  `resolveAdoptedStore`) that answers which target, product, size and store a node gets and
  which layer and file each value came from. Experimental; no generator reads it yet, and a
  project with no settings file sees no change. `metamodelVersion` does not move.
  See `docs/features/settings.md`.

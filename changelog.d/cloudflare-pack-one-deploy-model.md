- **Cloudflare pack: Cloudflare is generated from the one deploy model; `deployment.worker`,
  `deployment.pages` and `cloudflare.*` are retired (ADR-0070).** The independent `cloudflare` pack
  reads `deployment.system`, `deployment.app`, placement on a platform whose emitter is `wrangler`,
  grants and `.metaobjects/settings.json`, as the `railway`, `compose` and `systemd` packs do, so an
  app has the same variables on all four: a Worker's D1, KV, R2 and queue bindings come from its
  role's grants and the settings' products, its secrets from `secrets.stores`, and each Worker is told
  its release in the `RELEASE_` variables. The independent `systems` pack is removed, and the `config`
  pack's `vault.infisical` and `scope.env` with it. `@metaobjectsdev/metadata` names each retirement: a
  model that still has one fails with the replacement and where the migration steps are
  (`packs/cloudflare/CHANGELOG.md`). Packs are TypeScript only and unpublished (ADR-0069); core's
  vocabulary and `metamodelVersion` are unchanged.

  Upgrading: a model on `deployment.worker` or `deployment.pages` follows the steps in
  `packs/cloudflare/CHANGELOG.md` ("Moving off `deployment.worker`, `deployment.pages` and
  `cloudflare.*`"). Rate limiting bindings and `@extra` keys become hand edits in the generated
  `wrangler.jsonc`, which `meta gen` keeps.

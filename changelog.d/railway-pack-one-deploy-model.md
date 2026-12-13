- **Railway pack: Railway is generated from the one deploy model; `deployment.railway` is retired
  (ADR-0070).** The independent `railway` pack reads `deployment.system`, `deployment.app`, placement,
  grants and `.metaobjects/settings.json`, as the `compose` and `systemd` packs do, so an app has the
  same variables on all three. `@metaobjectsdev/metadata` names the retirement: a model that still has
  a `deployment.railway` fails with the replacement and where the migration steps are
  (`packs/railway/CHANGELOG.md`). Packs are TypeScript only and unpublished (ADR-0069); core's
  vocabulary and `metamodelVersion` are unchanged.

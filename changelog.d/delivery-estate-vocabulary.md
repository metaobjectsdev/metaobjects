- **Delivery pack: the estate vocabulary (ADR-0070, calls 3 to 6).** The independent `delivery`
  pack registers `location.jurisdiction` (`@countries`) with `location.region` and
  `location.zone` under it, `environment.stage` (`@owner`, `@purpose`, `@lifespan`),
  `deployment.system` and `deployment.app` (`@locations`, `@mode`) and `provision.resource`
  (`@locations`, `@replication`, `@consistency`): where systems and apps run, in the company's
  own words, with no platform, product or size. It retires `environment.standing`, `.ephemeral`
  and `.local` and the platform attributes of `deployment.base`, which the `railway` and
  `cloudflare` packs now declare on their own deployment subtypes. Packs are TypeScript only and
  unpublished (ADR-0069); core's vocabulary and `metamodelVersion` are unchanged. See
  `packs/delivery/CHANGELOG.md`.

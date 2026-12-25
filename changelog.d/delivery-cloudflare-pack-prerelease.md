- **Independent packs: `delivery` and `cloudflare` are pack-publishable like `config`.** Both
  TypeScript ports now build `src` to `dist` (`bun run build`) with a `files` list and `bun`,
  `types` and `default` exports, so a plain Node project can install the packed tarballs and run
  `meta gen` against them; the delivery pack's vocabulary is embedded from
  `packs/delivery/metamodel/delivery.json` (`bun run embed` in `packs/delivery/typescript`, held
  by a staleness test) instead of imported from a file outside the package.
  `scripts/pack-prerelease.mjs` pins a sibling-pack `workspace:*` dependency to the newest
  private `-rc.N` of that sibling, and refuses the publish when there is none, so the three
  publish in dependency order (`config`, then `delivery`, then `cloudflare`); `delivery` and
  `cloudflare` are written against metamodel 1.4, which no published core carries yet, so they
  publish with `--skip-floor-test` (docs/features/prerelease.md, section 8). No generated output,
  vocabulary or public setting changes; `publish` stays `false` for all three packs.

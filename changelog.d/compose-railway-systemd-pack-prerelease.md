- **Independent packs: `compose`, `railway` and `systemd` can be published and installed.** Their TypeScript
  ports now build `src` to `dist` (`bun run build`), with a `files` list and `bun`, `types` and `default`
  exports, like the other packs. Before, their `package.json` pointed only at TypeScript source, so
  `scripts/pack-prerelease.mjs` stopped with `Script not found "build"` and plain Node could not load them.
  No vocabulary, generated output or public setting changes; `publish` stays `false` for all three.

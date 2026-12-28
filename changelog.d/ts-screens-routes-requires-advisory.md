- **TypeScript client tier: `meta gen` only advises missing `screens-routes` companions that the generated file imports.**
  When a model declares `group.views` and wires `recordFile()`, `screens.routes.tsx` reads
  through the generated list, record, and form parts instead of importing `.grid` or `.hooks`,
  so `meta gen` no longer warns that `grid-hook` and `hooks` are missing (previously, adding
  them silenced `meta gen` only for `meta verify` to report them unused). Models that still
  import those modules — such as ungrouped entities or runs without `recordFile()` — still
  get the advisory, and `meta gen --list` and `meta eject` continue to list them as companions
  `screens-routes` can need.

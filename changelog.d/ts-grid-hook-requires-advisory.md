- **TypeScript client tier: `meta gen` only advises a missing `grid` companion for `grid-hook` when an emitted data grid declares a filter, and no longer advises `hooks` for it.**
  `<Entity>.grid.ts` imports filter preset constants from `<Entity>.columns` only when a
  `layout.dataGrid` declares `filter` and reads `<Entity>.meta` (which `grid-hook` emits
  itself) rather than `<Entity>.hooks`, so models without such a filter no longer get a false
  warning that `grid` is missing and runs without `hooks` no longer get a false `hooks` hint.
  Models with a filtered data grid still get the `grid` hint, while `meta gen --list`,
  `meta eject`, and ejected copies of `grid-hook` keep the static list.

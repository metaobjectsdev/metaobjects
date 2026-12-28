- **TypeScript client tier: `meta gen` only advises a missing `grid` companion for `grid-hook` when an emitted data grid declares a filter.**
  `<Entity>.grid.ts` imports filter preset constants from `<Entity>.columns` only when a
  `layout.dataGrid` declares `filter`, so models without such a filter no longer get a false
  warning that `grid` is missing. Models with a filtered data grid still get the hint, while
  `meta gen --list`, `meta eject`, and ejected copies of `grid-hook` keep the static list.

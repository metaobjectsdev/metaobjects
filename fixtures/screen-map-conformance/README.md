# Screen map corpus

Every port's screen map accessor (`screenMap` / `ScreenMaps.ScreenMap` / `ScreenMaps.screenMap` /
`screen_map`) loads `model.json` and returns the exact `places` and `arrows` listed in
`expected.json`, in one canonical fixed order:

- `places`: sorted by `name` (ordinal code-point order). Drawn objects are concrete
  (non-abstract) `object.entity` and `object.projection` objects carrying at least one
  effective `source.*`. Entities derive `list`, `view`, `create`, `update`, plus one place per
  extra screen group whose `extends` chain reaches one of those four; projections derive `list`
  and `view` (plus any extra screen group extending `list` or `view`). Abstract objects,
  sourceless objects, `object.value` and section groups produce no places. Written `place.page`
  nodes produce `kind: "page"` at root and `kind: "step"` when nested inside another `place`.
- `arrows`: deduplicated by `(from, to, kind)`, with no self-loops (`from !== to`), sorted by
  `(from, to, kind)` (ordinal order). Covers every free and written move of the flows design:
  list→record, list→create, record→update, create/update→record, delete→list, derived key /
  reference / passthrough link views, parent→first-step, written place `@opens`, link `@opens`
  (including short form), transition and command `@opens` (keyed on record, unkeyed on list),
  and place button entries in group `@views`.

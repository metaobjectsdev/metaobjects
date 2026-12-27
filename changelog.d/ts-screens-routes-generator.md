- **TypeScript client tier: `screens-routes` generator for model-driven places, menus, `canOpen`, typed `useOpen`, and routes.**
  Adds `screensRoutes()` (`@metaobjectsdev/codegen-ts-tanstack`, ejectable via `meta eject screens-routes`)
  backed by `screensPlacesModelOf()` / `hasScreensPlaces()` in `@metaobjectsdev/codegen-ts/engine`
  (reusing `screenMap(root)` from `@metaobjectsdev/metadata`). When a model declares written `place.page`
  nodes or an `app.client @shell` frame, it emits `screens.places.ts` (typed `Place`, `RoutePlace`,
  `StepPlace`, `PlaceOpens`, `AppPermission`, `ScreenWordKey`, `ScreensModel`, derived addresses matching
  REST routes with `pages` overrides, per-frame menus with sections, `landingPlace()`, `canOpen()`, and
  default `PLACE_WORDS`) and `screens.routes.tsx` (model-typed `useOpen` and `<ScreensApp>` over `webOpen`
  with no added router dependency, rendering bound components or generated list/record/create/update screens
  with all free arrows and `"Not allowed"` enforcement; client-side `canOpen` is a UI guard while the server
  stays the real guard). Without a written place or frame in the model, nothing is emitted. Wired into
  `examples/dynamic-grid` so its menu, `Today` hand page, permission gating, and routes come from
  `metaobjects/meta.workshop.yaml`.

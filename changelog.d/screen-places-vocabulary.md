- **Screen places (`place.page`), `@opens` moves and the cross-port screen map across all six ports.**
  The bundled `metaobjects-screens` provider (`spec/metamodel/screens.json`) now registers
  `place.page` (default subtype `place`, admitted at `metadata.root` and nested inside another
  `place` as a step, carrying `@title` and `@opens` string-list) and adds single-target `@opens`
  to `view.hotlink`, `operation.command` and `transition.action` in TypeScript, C#, Java, Kotlin,
  Python and Rust under metamodel `1.4` (`metaobjects-screens` now depends on `metaobjects-rules`).
  A place name resolves to a written `place.page` or a derived screen on a drawn concrete object
  with a store (`<Object>.list`, `<Object>.view`, `<Object>.create`, `<Object>.update` for
  entities, `list`/`view` only for projections, plus any extra screen group extending them);
  short-form screen names on `view.hotlink` target that link's object. An `@opens` that names no
  place or a place on an abstract or storeless object fails load in every port with the shared
  `ERR_PLACE_UNRESOLVED` error code and identical message text. A `group.views` `@views` entry may
  also name a written place, resolved only when the object has no field, relationship, group or
  action of that name. Every port exposes a canonical screen-map accessor (`screenMap` /
  `ScreenMaps.ScreenMap` / `ScreenMaps.screenMap` / `screen_map`) returning all places and arrows
  (free and written) in one fixed order, gated by the shared `fixtures/screen-map-conformance/`
  corpus. Existing models and application-owned `page.*` vocabularies load unchanged.

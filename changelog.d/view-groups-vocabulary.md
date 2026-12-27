- **Named view groups (`group.views`) and validators on views across all six ports (ADR-0075).**
  A new bundled provider, `metaobjects-screens` (`spec/metamodel/screens.json`), registers
  `group.views` (default subtype `group`, admitted on every `object.*`, with ordered `@views`
  entries and universal `@title` / `@description`) and admits `validator.*` under any `view.*` in
  TypeScript, C#, Java, Kotlin, Python and Rust under metamodel `1.4`. Each `@views` entry names
  `field` (its first declared view, else derived from its type) or `field.view`, so one field can
  appear twice in a group under different views (`id`, `id.link`). Group inheritance uses the
  loader's standard `extends` with whole-inherit or whole-replace on `@views` (no entry merge).
  Every port runs one post-`extends` validation pass over effective nodes with shared error codes
  `ERR_GROUP_VIEW_UNRESOLVED`, `ERR_GROUP_VIEW_AMBIGUOUS` (wired now; unreachable until follow-up
  entry kinds land), `ERR_GROUP_EXTENDS_NOT_GROUP` and `ERR_GROUP_EXTENDS_CYCLE`. TypeScript's
  `meta verify` adds two non-failing advisories (`WARN_GROUP_REPLACES_BASE` and `WARN_GROUP_EMPTY`),
  `MetaObject` gains `groups()` and `group(name)`, `MetaView` gains `validators()` /
  `ownValidators()`, and every port exposes `groupViews(object, name)` with section 3.3 defaults
  for `list`, `view`, `create`, `update` and `choice`. Validators under `view.*` are loaded,
  exported and documented today; form and route enforcement lands in follow-up builds. Models
  without groups load and serialize byte-identically to 1.3.6.

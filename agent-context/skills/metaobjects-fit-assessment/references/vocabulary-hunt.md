# Vocabulary hunt — shapes the registered vocabulary already has a name for

- money as float / hand `*100` → `field.currency` (+`view.currency @locale`); not for non-ISO
  quantities (points, game gold): those are `field.int`/`field.long`.
- string unions / `CHECK IN (...)` / int flags → `field.enum @values` (value sets only).
- UUIDs as bare strings → `field.uuid`.
- hand `COUNT/SUM` subqueries, read-model SQL → `object.projection` + `origin.*` (lead with
  passthrough: most projection fields in real spines are passthroughs, aggregates the minority);
  a soft-delete/status view → object-level `@filter`.
- a denormalized column kept in sync by app code → an entity read-view (a non-primary read-only
  `view` source on the same `object.entity`) before reaching for a projection.
- hand junction joins → `relationship @cardinality: many @through`.
- copy-pasted base-field blocks → abstract base + `extends`.
- unique keys / lookup indexes living only in DDL → `identity.secondary` / `index.lookup`
  (usually the largest invisible-structure class — count them).
- email/URL/IP regexes → `@stringFormat: email` / `field.uri` / `field.inet`.
- opaque JSON columns → `object.value` + `field.object @storage: jsonb`.
- inline prompts / payload dicts → `template.prompt` / `template.toolcall`; a hand-parsed LLM
  reply → a responding `template.prompt` (`@responseRef`), never `template.output` (outbound
  only: rendered emails, documents, exports).
- `COMMENT ON` doc comments → the common `description` attribute.
- a recurring closed variant-set as N sibling modules → a project-registered provider subtype;
  VOCAB CANDIDATE, advisory, never load-bearing for the verdict.

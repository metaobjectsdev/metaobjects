- **A declared GET or DELETE operation reads typed members from the query string (TypeScript
  service routes).** The Fastify and Hono transports of `service-routes` and `service-routes-hono`
  passed a GET or DELETE operation's query string to its input schema as text, so an input with a
  number, boolean, array or object member answered `400 validation` to every caller. Each such
  member is now read as its type first (`queryInput` in `@metaobjectsdev/runtime-ts`'s
  `service/fastify` and `service/hono` entries): a number subtype as a number, a boolean as
  `true`/`false`, an array member as every occurrence of its key, an object, map or jsonb bag as its
  JSON text. A value that does not read as its type still reaches the schema and is refused. Both
  transports now read a repeated key the same way. On a `@many` query, the input no longer receives the
  list query's keys (`limit`, `offset`, `sort`, `search`, `withCount`, `filter[...]`) unless it
  declares them, and the list query no longer receives the input's other members. Gated by a round trip through the generated API
  client on both transports. Generated-output change — regenerate to pick it up; three-way merge
  preserves hand edits.

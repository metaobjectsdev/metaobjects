# Migration — a many-to-many list caps at 1000 and accepts `limit` and `offset` (`1.4.0`)

**Check any client that reads a many-to-many list with more than 1,000 related rows.** A generated
many-to-many traversal route (`GET /<source>/{id}/<relation>`) used to return every related row in
one response with no cap, and ignored `?limit=` and `?offset=`. From 1.4.0, in all six generated API
languages (TypeScript, C#, Java, Kotlin, Python and Rust), a many-to-many list:

- with no `limit`, answers the whole related set up to `api.pagination.maxLimit` (**1,000** by
  default) and refuses any larger set with `400 limit_too_large` — it never cuts the list silently;
- accepts `limit` and `offset`, ordered stably by the target entity's primary key ascending, and
  refuses a `limit` above `maxLimit` with `400 limit_too_large` (naming the maximum, `?limit=` and
  `?offset=`, and `api.pagination.maxLimit`);
- refuses a negative or non-integer `limit` or `offset` with `400 pagination.invalid_value`, and
  treats `limit=0` as an empty page (`[]`).

Every `400 limit_too_large` response across entity, projection and many-to-many lists now also
carries a `message` field with the maximum, the paging parameters and the config key:

```json
{
  "error": "limit_too_large",
  "maxLimit": 1000,
  "message": "At most 1000 rows per response; read in pages with ?limit= and ?offset=, or raise api.pagination.maxLimit."
}
```

## What to change

| Before | After |
|---|---|
| `GET /api/posts/100/tags` with 1,001 tags returns all 1,001 rows | `400 limit_too_large`; page with `?limit=50&offset=0`, `?limit=50&offset=50`, … or raise `api.pagination.maxLimit` |
| `GET /api/posts/100/tags` with 1,000 tags | still returns all 1,000 rows, now ordered by target primary key ascending |
| `GET /api/posts/100/tags?limit=50&offset=50` ignores paging | returns the second 50 rows in target primary-key order |
| `GET /api/posts/100/tags?limit=1001` ignores `limit` | `400 limit_too_large` with `maxLimit` and `message` |
| `GET /api/posts/100/tags?limit=abc` or `?offset=-1` is ignored | `400 pagination.invalid_value` |
| `limit_too_large` body has `{ "error", "maxLimit" }` | body also carries `"message"` on entity, projection and many-to-many lists |

**Generated TanStack Query hooks (`@metaobjectsdev/codegen-ts-tanstack`).** The M:N traversal hooks
(`usePostTags(sourceId, page?, opts?)`) now take an optional second argument
`page?: { limit?: number; offset?: number }` before `opts`, and include it in the query key
(`postKeys.relation("tags", sourceId, page)`). Existing two-argument calls that passed React Query
options as the second argument (`usePostTags(id, { enabled })`) must pass `undefined` (or a page
object) for `page`: `usePostTags(id, undefined, { enabled })`. Callers that only pass `sourceId`
need no code change, provided the relation stays at or below `maxLimit`.

**Repository and service seams (Java, Python, Rust).** Generated M:N finders now take page bounds so
the store fetches at most `limit` rows (or `maxLimit + 1` when unbounded) instead of loading the
entire related set:

- **Java (`SpringRepositoryGenerator`):** `find<Relation>(sourceId, ..., int limit, int offset)`.
  Update your hand-written repository implementations to order by target PK ascending and apply
  `LIMIT` / `OFFSET`.
- **Python (`router-generator`):** `find_related_<relation>(self, [subtype,] id, [target_subtype,] limit: int, offset: int)`.
  Update your repository implementations to order by target PK ascending and slice or apply
  `LIMIT` / `OFFSET`.
- **Rust (`repository`, `service`, `client`, `commands`):**
  `<relation>_of(c, id, limit: Option<u64>, offset: Option<u64>)` on the store,
  `service.<relation>_of_<entity>([actor,] id, limit, offset)` on the service,
  `client.<relation>_of(id, &meta_client::RelatedQuery::new())` on the generated HTTP client
  (pass `.limit(n)` / `.offset(n)` to page; leaving both unset sends no query string), and
  optional `--limit` / `--offset` flags on the generated CLI M:N subcommands. Regenerate the
  store, service, http, client and cli crates together.

**Owned / ejected copies.** An owned copy of a routes, controller, router or runtime file keeps the
behaviour of the copy you took. Re-eject with `--force` or port the `maxLimit + 1` fetch and
`limit_too_large` check into your copy, then regenerate.

To allow a larger unpaged many-to-many response (or larger explicit pages), raise
`api.pagination.maxLimit` in `.metaobjects/config.json`:

```json
{ "api": { "pagination": { "defaultLimit": 50, "maxLimit": 5000 } } }
```

## Why

Two rules hold across the API contract (`docs/features/api-contract.md`): **every list has a limit**,
and **no list is cut without a sign**. Entity and projection lists gained their default page and cap
in 1.3.0; reports already returned the full set up to their cap and refused above it. Many-to-many
lists were the one remaining unbounded list route. Capping them at `api.pagination.maxLimit` (1,000
by default), fetching at most `maxLimit + 1` rows from the database, and refusing larger sets with
`400 limit_too_large` closes that hole without silently truncating callers that expect a complete
small set.

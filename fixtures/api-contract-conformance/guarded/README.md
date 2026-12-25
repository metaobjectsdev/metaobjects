# api-contract-conformance / guarded

Gates the derived CRUD permission points and the 401/403 refusal contract under
`api.guard: required` ([ADR-0066 Amendment 1](../../../spec/decisions/ADR-0066-business-rules-operations-and-lifecycles.md#amendment-1-2026-12-19-derived-crud-permission-points-apiguard-and-the-401-rule),
[ADR-0067 §7](../../../spec/decisions/ADR-0067-layering-and-the-service-seam.md#7-the-actor)).

**Generated lane only, by design.** What is under test is whether a port's generators emit
guarded routes when `.metaobjects/config.json` sets `"api": { "guard": "required" }`. A
hand-rolled reference server would answer every scenario by construction.

## Config

`.metaobjects/config.json` sets `"api": { "guard": "required" }` alongside the parent corpus's
`naming` (`columns: "literal"`) and `wire` settings, so each runner reads the guard mode the same
way an adopter's project does.

## The model

`meta.json`, package `acme::catalog`:

- **`Item`** (table `items`): `id`, `name`, `category`, `priceCents`; M:N `tags` to `Tag`
  through `ItemTag`; reporting dimension `category` and measures `items` (count) and
  `totalPriceCents` (sum).
- **`Tag`** (table `tags`) and **`ItemTag`** (table `item_tags`): target and junction of
  `Item.tags`.
- **`ItemSummary`** (`object.projection`, view `v_item_summary`): read-only projection over `Item`
  (`id`, `name`, `priceCents`) with `identity.primary` extending `Item.pk`.
- **`CategoryTotals`** (`object.report`, view `v_category_totals`): grouped report over `Item`
  (`category`, `items`, `totalPriceCents`).
- **`Asset`** (table `assets`, `@discriminator: "kind"`), **`BookAsset`** (`@discriminatorValue:
  "Book"`, `pages`) and **`VideoAsset`** (`@discriminatorValue: "Video"`, `durationSec`): a
  single-table inheritance (TPH) pair.

Views for SQL-backed lanes:

```sql
CREATE VIEW "v_item_summary" AS
  SELECT "id", "name", "priceCents" FROM "items";

CREATE VIEW "v_category_totals" AS
  SELECT "category", COUNT("id") AS "items", SUM("priceCents") AS "totalPriceCents"
  FROM "items" GROUP BY "category";
```

Routes mount under `/api`. `seed.json` seeds three `items` (1 and 2 in `hardware`, 3 in
`fastener`; only item 1 carries `item_tags`, leaving item 3 unlinked for `DELETE`), two `tags`
(`featured`, `sale`), and two `assets` (book 1 and video 2).

## Derived permission names

| Route | Permission asked |
|---|---|
| `GET /api/items` | `acme::catalog.Item.list` |
| `GET /api/items/{id}` | `acme::catalog.Item.get` |
| `POST /api/items` | `acme::catalog.Item.create` |
| `PATCH /api/items/{id}` | `acme::catalog.Item.update` |
| `PUT /api/items/{id}` | `acme::catalog.Item.update` |
| `DELETE /api/items/{id}` | `acme::catalog.Item.delete` |
| `GET /api/items/{id}/tags` | `acme::catalog.Tag.list` (the target's `list`) |
| `GET /api/item_summaries` | `acme::catalog.ItemSummary.list` |
| `GET /api/item_summaries/{id}` | `acme::catalog.ItemSummary.get` |
| `GET /api/category_totals` | `acme::catalog.CategoryTotals.list` |
| `GET /api/assets` | `acme::catalog.Asset.list` |
| `GET /api/assets/{id}` | `acme::catalog.Asset.get` |
| `GET /api/assets/book` | `acme::catalog.BookAsset.list` |
| `GET /api/assets/book/{id}` | `acme::catalog.BookAsset.get` |
| `POST /api/assets/book` | `acme::catalog.BookAsset.create` |
| `PATCH /api/assets/book/{id}` | `acme::catalog.BookAsset.update` |
| `PUT /api/assets/book/{id}` | `acme::catalog.BookAsset.update` |
| `DELETE /api/assets/book/{id}` | `acme::catalog.BookAsset.delete` |

A derived CRUD point passes the permission name and the actor to the policy, and **never a row**. The second
question, with the row, is `api.rowCheck`, gated by [`row-check/`](row-check/README.md).

## The hand-written pieces every lane implements

The same header convention as `operations/` and `rules/`:

- **Actor.** From the request headers: `x-actor` is the actor's name (absent or empty: no actor),
  `x-grants` a comma-separated list of the permission names the actor holds.
- **Policy.** Allows a permission exactly when an actor is present and holds that exact permission
  name. No actor is refused.

## What is asserted

- **No actor → `401 {"error": "unauthenticated"}`** on every guarded verb (`GET` list, `GET` by
  id, `POST`, `PATCH`, `PUT`, `DELETE`, M:N traversal, projection reads, report list, TPH base
  reads and TPH subtype verbs).
- **Actor holding another permission → `403 {"error": "forbidden"}`** on every guarded verb
  (including holding `Item.list` on `ItemSummary`, `CategoryTotals`, or `Item.tags`, and holding
  `Asset.<verb>` on `BookAsset`).
- **Actor holding the exact derived permission → normal answer** (`200`, `201`, or `204`).
- **`PUT` asks `update`** (the same permission as `PATCH`).
- **M:N traversal asks the target's `list`** (`acme::catalog.Tag.list`), not the source's.
- **Projection and report writes stay `405 {"error": "method_not_allowed"}` before any permission
  check** — even with no actor.

The corpus only sends existing row ids and valid write bodies to unauthenticated or unauthorized
callers, so it does not pin load-order or validation-order differences between ports.

## Scenarios

| File | Gates |
|---|---|
| `entity-list.yaml` | `GET /api/items` (401, 403, 200) |
| `entity-get.yaml` | `GET /api/items/1` (401, 403, 200) |
| `entity-create.yaml` | `POST /api/items` (401, 403, 201) |
| `entity-patch.yaml` | `PATCH /api/items/1` (401, 403, 200) |
| `entity-put.yaml` | `PUT /api/items/1` asks `update` (401, 403, 200) |
| `entity-delete.yaml` | `DELETE /api/items/3` (401, 403, 204) |
| `m2m-traversal.yaml` | `GET /api/items/1/tags` asks `acme::catalog.Tag.list` (401, 403, 200) |
| `projection-reads.yaml` | `ItemSummary` list and get ask `ItemSummary.list` / `ItemSummary.get` (401, 403, 200) |
| `projection-write-405-before-permission.yaml` | `POST`, `PATCH`, `PUT`, `DELETE` on `ItemSummary` with no actor answer 405 before permission |
| `report-list-and-write-405.yaml` | `CategoryTotals` list asks `CategoryTotals.list` (401, 403, 200); `POST` with no actor answers 405 |
| `tph-base-reads.yaml` | `Asset` list and get ask `Asset.list` / `Asset.get` (401, 403, 200) |
| `tph-subtype-verbs.yaml` | `BookAsset` list, get, create, PATCH, PUT and DELETE ask `BookAsset.<verb>`, refusing `Asset.<verb>` (401, 403, normal) |

## Port coverage

- **TypeScript**: wired (`api-contract-guarded.test.ts` across flat Fastify, flat Hono, service
  Fastify, and service Hono, plus the `guarded` OpenAPI contract-conformance case).
- **Rust**: wired (`server/rust/metaobjects-codegen/tests/api_contract.rs` generated lane).
- **C#**: wired (`MetaObjects.IntegrationTests/Api/ApiContractGuardedConformanceTest.cs`).
- **Java**: wired (`GuardedGeneratedApiContractConformanceTest` over the generated Spring
  controllers + `service`).
- **Kotlin**: wired (`GuardedGeneratedApiContractConformanceTest` over the generated Kotlin Spring
  controllers + Exposed + `service`).
- **Python**: wired (`server/python/tests/integration/test_api_contract_guarded.py`: the
  `service` and `routes` output over FastAPI's `TestClient`, both output layouts).

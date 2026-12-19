# Recipe: guard generated routes and declare access rules

Generated stock CRUD routes are **unauthenticated** by default. Guard the mount with your
framework's own composition — no edit to the generated file is needed — and for any rule
beyond "is the caller signed in" (including row ownership), declare an `operation.command` or
`operation.query` with `@permission`, served by `service` and `service-routes` (or
`service-routes-hono`).

This is the same recipe the generated routes file prints in its handler's JSDoc. The snippets
below are exercised against the real mount helpers and service runtime by
`server/typescript/packages/runtime-ts/test/route-auth-seam.test.ts`; the JSDoc text is
produced by `authSeamDoc` in `server/typescript/packages/codegen-ts/src/routes-expose.ts`. If
you change a recipe's shape, change that test first.

## Fastify

Register the generated handler inside a scope that carries your hook. Fastify hooks are
encapsulated per plugin and inherited by child scopes, so the hook reaches through the generated
handler's own `register(..., { prefix })`:

The paths below assume `outputLayout: "flat"`; under the default (`package`) each module sits in its metadata package's directory (`./generated/<package path>/Note.routes.js`).

```ts
import { noteRoutes } from "./generated/Note.routes.js";

app.register(async (s) => {
  s.addHook("preHandler", requireAuth);   // your hook: 401 without credentials
  await noteRoutes(s);                    // Fastify spells it `<entity>Routes`
});

app.get("/health", async () => ({ ok: true }));   // outside the scope: stays open
```

Every verb (list, get, create, update, delete) is guarded. Routes registered outside the scope
are not. Use `preHandler`, not `onRequest`, if your check needs the parsed body.

## Hono

Put middleware on the mount path **with a trailing `/*`**, before calling the generated
register function:

```ts
import { Note } from "./generated/Note.js";
import { registerNoteRoutes } from "./generated/Note.routes.hono.js";

app.use(`/api${Note.$path}/*`, requireAuth);   // `${apiPrefix}${Entity.$path}/*`
registerNoteRoutes(app, { db });
```

The wildcard is load-bearing: in Hono `"/api/notes/*"` also matches the collection path
`/api/notes` itself, so one `app.use` covers list and create as well as every `/:id` route.
Without it, `GET /api/notes` and `POST /api/notes` stay open while the recipe looks right.
Order matters: `app.use` must be registered **before** the routes it should guard.

## Narrow stock CRUD with `expose` and declare owner-scoped operations

A mount hook answers "is this caller authenticated?". It cannot answer "may this caller see
**this row**". For an entity holding per-user rows — anything a stock list endpoint would hand
to the wrong person — stock CRUD is not safe at those verbs. Narrow the generated stock routes
with `expose` (or omit the entity via `filter`) and declare an owner-scoped `operation.query`
or `operation.command` with `@permission`:

```ts
import { routesFile, routesFileHono } from "@metaobjectsdev/codegen-ts/generators";

generators: [
  routesFile({ expose: ["list", "get"] }),        // Fastify — or omit the entity with `filter`
  routesFileHono({ expose: ["list", "get"] }),    // Hono
]
```

In your metadata, declare the owner-scoped operation under an `api.operational` with
`@permission`:

```yaml
- api.operational:
    name: NoteApi
    children:
      - operation.query:
          name: myNotes
          outputRef: Note
          isArray: true
          permission: notes.readOwn
```

Wire `service` and `service-routes` (or `service-routes-hono`). The generated shell mounts the
route, validates input, asks your `Policy.allows` for `notes.readOwn` (answering 403 on
refusal), and calls your body with `ctx.actor` so the query filters by the caller's identity —
never type a permission check into a handler. Credential fields marked `view.password` are
already excluded from generated reads and writes. A non-API response (an HTML page, SSE) may
be hand-written, and asks the same policy.

`expose` takes any subset of `"list" | "get" | "create" | "update" | "delete"`, or a function
`(entity) => verbs | undefined` to choose per entity (`undefined` means all five). An unlisted verb
is not mounted at all: with `expose: ["list", "get"]` a `POST /api/notes` answers 404, whatever
the caller's credentials. A discriminated-union base and a read-only projection are already
narrower than the five verbs, and `expose` can only narrow them further, never widen. `expose`
is a generator option, not metadata, because which verbs a deployment serves is a property of
the app and not of the shared model.

## What was checked

- `runtime-ts/test/route-auth-seam.test.ts` asserts, for both Fastify and Hono, `401` on all
  five stock verbs without credentials, `200` with them, and that a sibling route outside the
  guarded scope stays open.
- It also exercises the narrowed-stock + declared-operation recipe: stock `list` omitted via
  `expose` answers `404`, and the declared owner-scoped operation answers `403` when the
  policy refuses and returns only `ctx.actor`'s own rows when allowed.

See also: [TypeScript port, Hono variant](../ports/typescript.md#hono-variant-workers--bun--edge),
[Cloudflare Workers](cloudflare-workers.md).

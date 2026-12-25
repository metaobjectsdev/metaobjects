# Recipe: guard generated routes and declare access rules

Generated stock CRUD routes are **unauthenticated** by default. Under `api.guard: "required"` (the
value `meta init` writes) each route also asks the project's policy per verb and answers `401`
without an actor, so the mount hook is a second layer, not the only one; see
[api-contract](../features/api-contract.md#guarded-crud-routes-apiguard-adr-0066-amendment-1).
Guard the mount with your
framework's own composition — no edit to the generated file is needed — and for any rule
beyond "is the caller signed in" (including row ownership), declare an `operation.command` or
`operation.query` with `@permission`, served by `service` and `service-routes` (or
`service-routes-hono`). Over the `iam` library, `iamPolicyFile()` writes the `policy` itself:
see [the generated policy](../features/libraries.md#iam-the-generated-policy).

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

## Keep owner-scoped entities off the stock routes

This section is about rows that belong to one **person**. When rows belong to one **customer** of
yours, set [`tenancy`](../features/tenancy.md) and the generated service scopes them for you.

If anyone may list the rows and only acting on one is limited (everyone reads the notes, the author
edits them), set [`api.rowCheck`](../features/api-contract.md#one-record-at-a-time-apirowcheck-adr-0073)
in TypeScript and let your policy read the row. It does not narrow a list, so for rows that must not
be listed to others, use the shape below.

A mount hook answers "is this caller authenticated?". It cannot answer "may this caller see
**this row**". `expose` does not answer it either: `list` and `get` are the verbs that return
other users' rows. For an entity holding per-user rows, mount no derived CRUD at all, and serve
it through declared operations.

The TypeScript shape that works today has two parts.

**1. Declare the operation, with an `object.value` as its output.**

```yaml
metadata.root:
  package: acme::notes
  children:
    - object.entity:
        name: Note
        children:
          - source.rdb: { table: notes }
          - field.long: { name: id }
          - field.string: { name: ownerId, required: true }
          - field.string: { name: title, required: true }
          - identity.primary: { name: pk, fields: [id], generation: increment }
    - object.value:
        name: NoteItem
        children:
          - field.long: { name: id }
          - field.string: { name: title }
    - api.operational:
        name: NoteApi
        children:
          - operation.query:
              name: myNotes
              outputRef: NoteItem
              many: true
              permission: notes.readOwn
```

**2. Filter the owned entity out of both service generators.**

```ts
import { entityFile, contractTypes, serviceFile, serviceRoutesFile } from "@metaobjectsdev/codegen-ts/generators";

const notOwned = (o: { name: string }) => o.name !== "Note";

generators: [
  entityFile(),
  contractTypes(),
  serviceFile({ filter: notOwned }),
  serviceRoutesFile({ filter: notOwned }),   // Hono: serviceRoutesFileHono
]
```

If `routesFile` or `routesFileHono` is listed, give it the same `filter`, and remove any mount
of `noteRoutes`. Never mount both route sets for one entity: Fastify refuses the second with
`FST_ERR_DUPLICATED_ROUTE`.

The generated shell mounts `GET /api/myNotes` (with `apiPrefix: "/api"`), asks your
`Policy.allows` for `notes.readOwn` (answering 403 on refusal), and calls your body with
`ctx.actor`. The body filters by the caller's identity, and never checks a permission itself:

```ts
import { eq } from "drizzle-orm";
import { notes } from "./generated/Note.js";

const bodies = {
  myNotes: (_query, ctx) =>
    ctx.tx.select({ id: notes.id, title: notes.title }).from(notes)
      .where(eq(notes.ownerId, ctx.actor.id)),
};
```

The transport sends what the body returns, so select only the value object's fields.

Why a value object: an operation with `outputRef: Note` belongs to `Note`, so the filter drops
the operation too. `objectRef: Note`, or an input field that `extends` `Note.id`, does the same.

Derived CRUD mounted by `service-routes` asks the policy per verb only under `api.guard: "required"`
(see [api-contract](../features/api-contract.md#guarded-crud-routes-apiguard-adr-0066-amendment-1));
without it, the routes are not permission-checked. That is why the owned entity is filtered out. It
also mounts derived CRUD for every entity that passes the filter, so register those routes inside
your authenticated scope.

Credential fields marked `@secret: true` (or the deprecated `view.password`) are already excluded from generated reads and writes, except a `view.password` on a value object's member, whose value is sent.
A non-API response (an HTML page, SSE) may be hand-written, and asks the same policy.

## Narrowing stock CRUD with `expose`

`expose` suits an entity whose remaining verbs are safe for every signed-in caller on every row:

```ts
import { routesFile, routesFileHono } from "@metaobjectsdev/codegen-ts/generators";

generators: [
  routesFile({ expose: ["list", "get"] }),        // Fastify: a catalogue everyone may read
  routesFileHono({ expose: ["list", "get"] }),    // Hono
]
```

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
- It also asserts that with no stock routes for the owned entity, `GET`, `PATCH` and `DELETE` on
  `/api/notes` answer `404`, and that the declared operation answers `403` when the policy
  refuses and returns only `ctx.actor`'s own rows when allowed.
- `codegen-ts/test/owner-scoped-recipe.test.ts` runs the generators above on this model and
  asserts the same against the generated Fastify transport.

See also: [TypeScript port, Hono variant](../ports/typescript.md#hono-variant-workers--bun--edge),
[Cloudflare Workers](cloudflare-workers.md).

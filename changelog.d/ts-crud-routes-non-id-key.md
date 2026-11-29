- **TypeScript: generated CRUD routes address a key not named `id`.** `mountCrudRoutes` (Fastify
  and Hono) took the primary key to be the `id` column, so an entity keyed on a natural `code`
  or an int `rank` answered every item route (`GET`/`PATCH`/`PUT`/`DELETE /:id`, and the create
  re-read on MySQL) with a 500. The mounts take an `idColumn` option, and the generated routes
  pass it when the key field has another name. Generated-output change for such entities only:
  one `idColumn: "<field>",` line in the mount call; regenerate to pick it up.

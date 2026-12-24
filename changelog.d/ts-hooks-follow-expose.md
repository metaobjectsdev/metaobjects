- **codegen-ts-tanstack: mutation hooks follow the routes generator's `expose`.** `tanstackQuery()`
  emitted create, update and delete hooks even when `routesFile({ expose })` or
  `routesFileHono({ expose })` did not mount those routes, so the hook could only fail. It now
  emits a mutation hook only for an exposed verb. With no `expose` set the output is unchanged.
  Generated-output change — regenerate to pick it
  up; three-way merge preserves hand edits.

  Upgrading: a `useCreate<Entity>`, `useUpdate<Entity>` or `useDelete<Entity>` hook for a verb
  you do not expose is gone after you regenerate. Expose the verb, or remove the call.

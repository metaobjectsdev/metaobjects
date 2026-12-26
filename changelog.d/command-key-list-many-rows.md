- **A command that borrows a list of keys acts on many rows, in all six languages.** A command whose
  input has an array field that `extends` its target's key was given a one-row address. It now gets
  the many-rows address (`POST /purchases/archivePurchases`, the keys in the body), in the routes,
  the service, the clients and the OpenAPI document. Commands that borrow a single key are
  unchanged. Generated-output change — regenerate to pick it up; three-way merge preserves hand
  edits.
  - **The generated list** offers such a command as a bulk action over the selected rows, whatever
    the field is named, and no longer warns that it left it out.
  - **Row checks** in TypeScript and Rust apply to every row the list names, all or nothing: a
    missing key, a row of another tenant or a row the policy refuses refuses the whole request. The
    body gets the loaded rows as `ctx.rows` (Rust: `rows`).

  Upgrading: the address of such a command changes from `/<collection>/{key}/<operation>` to
  `/<collection>/<operation>`. To find one, look for an `operation.*` whose `inputRef` value has a
  field with `isArray: true` that `extends` an entity's primary key. Update any client that calls
  the old address, and remove the key placeholder from its `binding.rest` `path` if it has one. A
  command that declares its target with `objectRef` keeps its address, and its body now also gets
  the loaded rows. In TypeScript and Rust such a command can no longer return its target entity.

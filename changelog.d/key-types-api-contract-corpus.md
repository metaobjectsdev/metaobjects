- **Conformance: the `key-types/` api-contract sub-corpus.** Generated CRUD for a client-assigned
  `field.uuid`, a natural `field.string` and a `field.int` primary key (list, get, 404, create,
  patch and delete), run in the generated lane of every port. It found the TypeScript `id`-only
  CRUD mounts and a C# defect: a `field.uuid` key's generated routes did not compile (no
  `using System;`), and the key type is now spelled `global::System.Guid` in the item routes and
  in the M:N traversal routes over uuid junction keys.

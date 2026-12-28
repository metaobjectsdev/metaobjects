- **codegen-ts, runtime-ts, migrate-ts: a reference over more than one column joins on every column of
  the key.** The TypeScript generators and the ObjectManager used the first column of a composite
  `identity.reference` only, so a key such as `(tenantId, studentId)` also matched the other rows of
  the tenant. Every pair is used now, in the order of `@fields` and the referenced key (the explicit
  `@references: "Entity.a,b"` fields, else the primary identity):
  - the Drizzle `relations()` of a belongs-to and of both sides of an `@through` link table,
    self-joins included;
  - the many-to-many route and service function (new `targetKey` and `sourceKey` members of
    `mountM2mRoute` and `M2mSpec`), for the target of the relation;
  - the joins of projection and report views, and the correlation of `origin.first`;
  - `relate()` and `include` of the ObjectManager;
  - the foreign key and fixed-rows references `meta migrate` expects for a bare `@references: "Entity"`, which it refused or truncated before.

  Output for one-column keys is unchanged. A project with composite references sees different generated
  relations and routes, and `meta migrate` proposes the corrected views. A reference whose `@fields` do
  not match the referenced key one for one gets no relation or many-to-many route, with a warning, and
  a view that needs it is an error. The new `keyPairs()` on a reference and `deriveM2MReferences()` in
  `@metaobjectsdev/metadata` give the pairs to your own generators.

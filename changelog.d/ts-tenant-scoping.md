- **Tenant scoping for generated TypeScript services: the `tenancy` setting (ADR-0072).** Name the
  entity that separates your customers in `.metaobjects/config.json`, and every read and write the
  `service` generator emits for a tenant's rows carries the tenant of the signed-in actor. You supply
  `tenantOf(actor)`, and leaving it out does not compile. Another tenant's row answers `404`, an actor
  with no tenant `403`. An entity with one required reference to the tenant is owned by it; an entity
  the setting does not settle stops generation. `shared` lists objects every tenant reads, and
  `sharedDefaults` objects that hold built-in rows beside a tenant's own, such as roles. The generated
  query functions take a required tenant, the flat routes refuse a tenant's objects, the security tests
  gain a cross-tenant case, and `meta verify` advises on keys that make a tenant hard to move. Python,
  Java, Kotlin, C# and Rust refuse to generate data access while the setting is present. A project
  without it gets the same output as before. No vocabulary changed. See `docs/features/tenancy.md`.

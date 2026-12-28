- **java, kotlin, csharp, python, rust: a many-to-many relation over a composite key joins on every
  column of the key.** The Java OMDB resolver (`M2MResolver`), Kotlin Exposed relations and controller
  order (`KotlinRelationsGenerator`, `KotlinSpringControllerGenerator`), C# runtime resolver, EF Core
  `UsingEntity` configuration, and minimal-API routes (`M2MResolver`, `DbContextGenerator`,
  `RoutesGenerator`), and Python runtime `ObjectManagerDb.relate()` used only the first column of a
  composite `identity.reference`, so a key such as `(tenantId, studentId)` could also match other rows
  sharing the first column. Every port now pairs each `@fields` entry by position with the referenced
  key (explicit `@references: "Entity.a,b"` fields, else the referenced entity's primary identity):
  - **Java / Kotlin**: `ReferenceIdentity.getKeyPairs()`, `M2MFields.deriveReferences(...)`,
    `M2MResolver` (OMDB), `SpringM2mSupport`, `KotlinM2mSupport`, `KotlinRelationsGenerator`, and
    `KotlinSpringControllerGenerator`.
  - **C#**: `MetaReferenceIdentity.KeyPairs()`, `M2MDerivation.DeriveM2MReferences(...)`,
    `M2MResolver`, `M2MNavigationBuilder`, `DbContextGenerator` (`UsingEntity` composite
    `HasForeignKey` / `HasPrincipalKey` and junction FK ownership), `RoutesGenerator`, and
    `ReverseFinderBuilder` (skipping composite references).
  - **Python**: `reference_key_pairs()`, `derive_m2m_references()`, `resolve_n2m_descriptor()`,
    `ObjectManagerDb.relate()` (via internal composite-tuple lookup), `m2m_codegen`, and
    `reverse_fks_for` (skipping composite references).
  - **Rust**: `reference_key_pairs()`, `composite_key_pairs()`, `derive_m2m_references()`,
    `Plan` (warning and skipping mismatched composite references), `TraversalPlan` composite key
    pairs, the `repository` generator, and `meta_store::related_composite`.

  Relations over one-column keys generate as before (the generated Rust `meta_store` crate also gains
  `related_composite`). A composite reference whose `@fields` do not match the
  referenced key one for one gets no relation or traversal route, with a warning.

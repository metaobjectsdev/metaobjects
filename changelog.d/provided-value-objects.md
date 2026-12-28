- **metamodel + codegen (all six languages): `@provided: true` on `object.value` (ADR-0026).**
  Mark an `object.value` with `@provided: true` to supply your own hand-written or library class
  instead of generating one, while keeping the fields in the model so storage (`jsonb` and
  `flattened`), API shapes, prompt template checks, and model validation still run. Codegen in
  TypeScript (`providedEnumModule`, now accepting a string or per-package map), C#
  (`PackageNamespaces` / `ProvidedEnumNamespace`), Java and Kotlin (`providedEnumPackages` /
  `providedEnumNamespace`), Python (`providedEnumPackages` / `providedEnumNamespace` in
  `metaobjects.config.yaml`), and Rust (`providedPackages` in `metaobjects.config.json`, covering
  both `@provided` value objects and `@provided` enums) omits the class/schema/file and references
  your outside type everywhere it appears, failing with the value object and package name when
  unmapped. Output for projects that do not mark a value object `@provided` is unchanged, except
  C# `AppDbContext` now emits nested `OwnsOne`/`OwnsMany` registrations for nested `field.object`
  members inside owned `ToJson` blocks, fixing an EF Core crash when persisting nested value
  objects. A project that declared its own `@provided` on `object.value` removes that declaration
  and keeps its own extra checks. In Java and Kotlin, the stock generators name an outside class by
  its configured package and declared short name, so a nested Java class (`Outer.Inner`) cannot be
  named; use a top-level class or your own generator.

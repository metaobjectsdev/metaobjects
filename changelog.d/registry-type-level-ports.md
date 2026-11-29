- **Registry manifest: a type can carry `ports`** (#549), the type-level twin of the attr-level
  marker, for vocabulary that is language-specific by nature and never pending. The 13 generic
  `view.*` controls move from `implementedIn: ["typescript"]` to `ports: ["typescript"]` (UI
  vocabulary of the TypeScript client tier, which serves every backend), and `@object` moves from
  `implementedIn: ["java"]` to `ports: ["java", "kotlin"]` (the JVM runtime). The rc.21 view
  vocabulary (`origin.function`, `@union`, `@unionAll`, `@grain`, `@grainOrdinal`) is now
  `implementedIn: ["csharp", "python", "typescript"]`, since the Python loader validates it; Java
  and Kotlin remain pending on `origin.function`'s `@args`, `@params` and `@returns`. Every port
  still registers and loads all of it strictly. The metamodel docs replace "Implemented in: … so
  far" with "Language-specific to: …" on those pages; `meta types` marks ts-scoped types
  `[ts-only]`, and the deprecated `tsOnly` field stays true for them.

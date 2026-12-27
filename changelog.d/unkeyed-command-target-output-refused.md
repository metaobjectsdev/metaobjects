- **codegen-ts, rust (service), fix: refuse an unkeyed command whose `@outputRef` is its target entity.**
  A command that addresses no row by key and names its target entity as `@outputRef` previously emitted
  code referencing an undeclared `cond` (TypeScript) or `id` and unimported store module (Rust), so the
  generated service failed to compile. Generation now refuses it with a clear message naming the command
  and saying to give it a key or answer a value object instead. Java, Kotlin, C# and Python already
  refused this shape. For an unkeyed command they now say to answer a value object instead, and no
  longer direct it to the TypeScript or Rust service.

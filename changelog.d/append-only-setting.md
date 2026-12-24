- **Append-only objects: the `appendOnly` setting (preview, ADR-0074).** List an object by full name in
  `.metaobjects/config.json` and generated TypeScript leaves out its update, its delete and its
  lifecycle transitions, in the service, the query functions, the client hooks and the forms; the routes
  answer `405`. The flat route generators refuse a listed object, because their mount cannot leave a verb
  out. Python, Java, Kotlin, C# and Rust refuse to generate data access while the list names anything.
  A project without the setting gets the same output as before. No vocabulary changed. See
  `docs/features/audit.md`.

- **Adopter guide and working recipe for linking requirements to custom concepts.**
  Added a concise "Link requirements to your own concepts" section to
  `docs/features/requirements.md`, a full worked recipe in
  `docs/recipes/link-requirements-to-your-own-concepts.md` (with TypeScript code and verified
  settings and file layouts for Python, Java, Kotlin and C#, and a Rust section that uses the
  `metaobjects` library, since `cargo meta` cannot load a custom provider yet), a pointer in the
  requirements authoring skill (`agent-context/skills/metaobjects-authoring/references/requirements.md`)
  with refreshed shipped copies, and the working `constant` provider, generator, rule model,
  and bound requirement test in `examples/small-app/` exercised end to end by
  `small-app-example.test.ts` (including passing and failing JUnit XML verification and
  load-time link refusal).

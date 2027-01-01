- **All six languages: shared real-API conformance corpus (`fixtures/real-apis-conformance/`).**
  Added seven openly licensed vendor API descriptions (Gmail, Google Calendar, Resend, OpenAI,
  Slack, GitHub, and Stripe) at pinned revisions, each split into `meta.vendor.json` (shapes and
  calls without path keys — loaded, generated, and compiled in TypeScript, Python, C#, Java,
  Kotlin, and Rust) and `calls-with-path-key.json` (verified refused by name with
  `ERR_BINDING_PATH_MISMATCH`), alongside `known-faults.json` tracking remaining generator faults
  in TypeScript (map-only shapes), Python (self-referential and cyclic shapes) and Rust (an
  unwrapped long type alias).

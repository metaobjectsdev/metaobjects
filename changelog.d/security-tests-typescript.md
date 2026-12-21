- **codegen-ts: new `security-tests` generator.** `securityTests()` (ejectable) and its cross-port
  conformance corpus (`fixtures/security-tests-conformance/`) generate a runnable HTTP security test
  file (`security/security.test.ts`, for `bun:test`, `vitest` or `jest`, with zero MetaObjects runtime
  imports) that runs against an adopter-owned harness (`createApp`, `as`, `allow`). It proves every
  guarded route answers `401` without an actor, `403` without the named permission, and neither with
  it; every paginated list refuses `limit = maxLimit + 1` with `400 limit_too_large`; and the
  framework serves no undeclared route (`onRoute` for Fastify, `app.routes` for Hono). New output
  only: nothing changes for a project that does not declare the generator.

---
area: codegen-ts
kind: feat
---
Add the `security-tests` generator (`securityTests()`, ejectable) and its cross-port conformance corpus (`fixtures/security-tests-conformance/`). From the model, it generates a runnable HTTP security test file (`security/security.test.ts`, supporting `bun:test`, `vitest`, and `jest`, with zero MetaObjects runtime imports) that runs against an adopter-owned harness (`createApp`, `as`, `allow`) and proves every guarded route answers `401` without an actor, `403` without the named permission, and non-`401`/`403` with it, every paginated list refuses `limit = maxLimit + 1` with `400 limit_too_large`, and no undeclared route is served by the framework (`onRoute` for Fastify, `app.routes` for Hono).

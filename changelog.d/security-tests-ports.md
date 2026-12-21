- **Rust, C#, Java, Kotlin, Python: new `security-tests` generator.** All five remaining ports now
  ship the ejectable `security-tests` generator gated by `fixtures/security-tests-conformance/`,
  mirroring TypeScript's HTTP security suite with zero MetaObjects runtime imports: xUnit over
  ASP.NET Core + `EndpointDataSource` (C#), JUnit Jupiter over Spring `MockMvc` +
  `RequestMappingHandlerMapping` (Java and Kotlin), pytest over FastAPI `TestClient` + `app.routes`
  (Python), and `meta_security_tests` over axum `tower::ServiceExt::oneshot` (Rust; omits route
  inventory because axum exposes no route table). New opt-in generator only: nothing changes for
  projects that do not declare it.

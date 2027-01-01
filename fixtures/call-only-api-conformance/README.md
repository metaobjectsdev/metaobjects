# Call-only API conformance corpus

Shared test cases proving that `service` and `service-routes` skip an `api.operational` **only** when
all three conditions hold:

1. The API comes from an imported dependency or library package (not the project's own sources).
2. No app in the project's own sources names the API in `@provides`.
3. An app in the project's own sources declares it calls the API (`grant.api` on the role its
   `@runsAs` resolves to, directly or through `@memberOf` groups).

When skipped, the generator prints one warning naming the API and why. Every other API keeps its
routes unchanged, including:
- a shared contract package imported by a server (`shared-contract-imported`), and
- an own-source API in a model that declares `system.software` (`own-api-with-system`).

Every port that generates declared-operation services and routes (TypeScript, Python, Java, Kotlin,
C#, Rust) runs these cases against `cases.json`.

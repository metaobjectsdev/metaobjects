- **A typed API client in TypeScript (`api-client`, experimental).** `apiClientFile()` writes
  `<pkg path>/client/<Api>Client.ts` for each `api.operational`: `create<Api>Client(options)` and
  one method per declared operation, at the method and path the generated service routes serve it
  on (`binding.rest`, or the derived path), with `apiPrefix`. A keyed operation takes its key
  first; the input goes in the query string for `GET` and `DELETE` and in a JSON body otherwise; a
  `@many` query takes the list query. Each method answers `{ ok: true, status, value }` with the
  contract types' output, or `{ ok: false, status, error }` with the operation's typed error body;
  any other response throws `<Api>ClientError`. The base URL defaults to the API's address variable
  (`<API>_ADDRESS`) and, when a `grant.api` gives a role the API, the bearer token to its credential
  variable (`<API>_CREDENTIAL`), the names the delivery pack's names contract gives them. The client
  imports only the contract types. It reads the operations from the same model as `service-routes`
  and `openapi`, whose grant and declaration walks now live beside it in the engine
  (`grantedApis`, `operationDeclarations`, `apiClientsOf`). Ejectable (`meta eject api-client`);
  TypeScript only, the other ports' clients are planned. Gated by unit tests, the service compile
  gate and a round trip against the generated Fastify and Hono routes of the operations corpus.
  Nothing changes for a project that does not wire it.

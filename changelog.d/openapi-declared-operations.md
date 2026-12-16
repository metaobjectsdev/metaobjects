- **`openApiFile` documents declared operations (TypeScript).** The commands and queries of an
  `api.operational` are in `openapi.json` at the method and path the `service-routes` generator
  mounts them on, with their input (query parameters for a `GET` or `DELETE`, else the body; a key
  the input borrows is the path parameter, and the body is `<Operation>Request` without it), their
  output (`204` for a command with none), and their refusals: `400`, `403` when a `@permission` is
  declared, `404` when keyed, and for every command a `409` whose examples are its transition codes
  and its `@errors`. When a `grant.api` gives a role the API, its operations name a `bearer` security
  scheme whose description lists the credentials the grants declare; a `securitySchemes` option of
  the same name replaces it. An operation bound to a route the document already holds stops the run
  with `ERR_CONTRACT_NAME_COLLISION`. A model with no `api.operational` gets the same bytes as
  before. New contract-conformance cases `rules`, `operations-bearer` and
  `error-operation-route-collision`, each validated against the OpenAPI 3.1 schema.

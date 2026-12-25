- **`openApiFile` documents the bearer scheme of a granted API (TypeScript).** When a `grant.api`
  gives a role an `api.operational`, its operations in `openapi.json` name a `bearer` security
  scheme whose description lists the credentials the grants declare; a `securitySchemes` option of
  the same name replaces it. A model with no `grant.api` gets the same bytes as before. The
  contract-conformance case `operations-bearer` covers it. Generated-output change — regenerate to
  pick it up; three-way merge preserves hand edits.

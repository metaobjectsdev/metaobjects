# The `tenancy` setting: unchanged without it (ADR-0072)

One model, `meta.desk.json`, and two project files. Tenant scoping is a project setting and not
vocabulary, so the two sides differ only in `.metaobjects/config.json`:

- `without/.metaobjects/config.json` has no `tenancy`.
- `with/.metaobjects/config.json` names `Org` as the tenant, `Region` as shared and `Role` as
  holding shared defaults. `Project` is owned, which its required reference to `Org` already says.

For `without/`, every generator in the TypeScript catalog writes what it writes for a project with
no project file at all, and no generated file mentions a tenant.

For `with/`, the test pins the files each generator changes:

- The input shapes of `Project` and `Role` lose the owner field: the entity module, the contract
  types, the plain contracts, the JSON Schema and the form.
- The finders, the service, its transports, the OpenAPI document and the security tests carry the
  scope. A shared object's two reads do not move.
- `routes`, `routes-hono` and `node-sqlite-queries` refuse, because each issues its own queries.
- Everything else is byte-identical, and `meta migrate` expects the same schema.

| Port | Test |
|---|---|
| TypeScript | `server/typescript/packages/cli/test/unit/tenancy-inert.test.ts` |

The other ports do not scope data access to a tenant yet. Each refuses to generate it when the
setting is present, and tests that beside its own runner.

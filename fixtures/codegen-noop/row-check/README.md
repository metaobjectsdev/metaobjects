# The `api.rowCheck` setting: unchanged without it (ADR-0073)

One model, `meta.notes.json`, and two project files. The row check is a project setting and not
vocabulary, so the two sides differ only in `.metaobjects/config.json`:

- `without/.metaobjects/config.json` guards the routes and has no `rowCheck`.
- `with/.metaobjects/config.json` sets `"rowCheck": "on"`.

For `without/`, every generator in the TypeScript catalog writes the same bytes as with
`"rowCheck": "off"`, and no generated file mentions a row check.

For `with/`, the test pins the files each generator changes:

- The service operations on one record (get, create, update, delete and the transition), and the
  service's `index.ts`, whose policy type documents the second question. The list does not move.
- The security tests, which ask for a row the policy refuses.
- `routes` and `routes-hono` refuse, because their policy takes no row.
- Everything else is byte-identical.

| Port | Test |
|---|---|
| TypeScript | `server/typescript/packages/cli/test/unit/row-check-inert.test.ts` |

The other ports do not ask the policy about a row yet. Each refuses to generate data access when the
setting is on, and tests that beside its own runner.

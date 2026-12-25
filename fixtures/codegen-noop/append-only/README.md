# The `appendOnly` setting: unchanged without it (ADR-0074)

One model, `meta.ledger.json`, and two project files. An append-only object is a project setting and
not vocabulary, so the two sides differ only in `.metaobjects/config.json`:

- `without/.metaobjects/config.json` has no `appendOnly`.
- `with/.metaobjects/config.json` lists the one object whose rows are only ever added.

For `without/`, every generator in the TypeScript catalog writes what it writes for a project with
no project file at all.

For `with/`, the test pins the files each generator changes:

- The service, its two transports, the query functions, the hooks, the form, the admin screens, the
  OpenAPI document, the contract schema and the security tests leave out the listed object's update,
  delete and state changes. The insert stays.
- `routes` and `routes-hono` refuse, because each mounts an update and a delete of its own.
- Everything else is byte-identical, and `meta migrate` expects the same schema.

| Port | Test |
|---|---|
| TypeScript | `server/typescript/packages/cli/test/unit/append-only-inert.test.ts` |

The other ports do not leave those writes out yet. Each refuses to generate data access when the
list names anything, and tests that beside its own runner.

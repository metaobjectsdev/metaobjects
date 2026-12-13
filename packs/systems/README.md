# systems pack

`metaobjects-systems`, version 0.1.0, **preview**, unpublished, **retiring**. An independent pack
([ADR-0069](../../spec/decisions/ADR-0069-independent-packs.md)).

Core registers the systems vocabulary from 1.4.0
([ADR-0070](../../spec/decisions/ADR-0070-systems-estates-and-apis.md)): `system.software` with
`@owner`, `app.service`, `.client`, `.job`, the resource kinds, roles and grants. The loader
resolves references to a system's children (`System.child`, `pkg::System.child`) through the
reference facet. What is left here is only what the
[`cloudflare`](../cloudflare/README.md) emitter still reads, and it goes when that pack moves onto core.

## What is left, and what removes it

| Node | Attributes | Replaced by | Removed by |
|---|---|---|---|
| `resource.database`, `.bucket`, `.keyvalue` | `@engine`, `@managedBy` | core's `resource.rdb`, `.objectStore`, `.keyValue`; the product from settings (`resourceDefaults`), and a resource nobody places is managed elsewhere | plan row CF (Cloudflare) |
| core's `resource.queue`, `.volume` | this pack adds `@engine`, `@managedBy` | settings | CF |
| core's `app.service`, `.client`, `.job` | this pack adds `@needs` | derived from the grants of the app's `@runsAs` role | CF |
| core's `app.service`, `.client`, `.job` | this pack adds `@settings` | the names contract for what a grant or a call gives an app, and the settings' `variables` for the rest | CF |

## Removed in 0.1.0 (plan row W1)

`resource.cache` (use core's `resource.keyValue` with `@volatile: true`) and `@version` on a resource
(use `version` under the settings' `resourceDefaults`): only the Railway emitter read them, and it
now reads core's kinds, grants and settings.

## Removed in 0.1.0 (plan row D2)

- `system.internal` and `system.external`: use core's `system.software` with `@owner`. Whether a
  model deploys a system is derived from its deployment nodes.
- `app @calls`: derived from `grant.api` on the app's role.
- The hand-written reference resolver (`resolveSystemRef`, `checkRefs`, `refList`): the loader
  resolves `System.child` itself. Code that reads a loaded model uses core's `lookupReference`
  (the delivery pack wraps it as `resolveIn`).

## References

`@needs` carries the reference facet (`targetType: resource`), so the loader resolves it: a bare
name is a resource of the app's own system, `System.resource` (or `pkg::System.resource`) one in
another. A name that resolves to nothing, or to a node that is not a resource, fails the load
with `ERR_SYSTEMS_UNRESOLVED_REF`. `@settings` (an `object.settings` of the config pack) is
recorded by name only.

## Example

```json
{ "metadata.root": { "package": "acme::shop", "children": [
  { "system.software": { "name": "Shop", "children": [
    { "app.service": { "name": "api", "@needs": ["db"], "@settings": ["Database"] } },
    { "resource.database": { "name": "db", "@engine": "postgres" } }
  ] } }
] } }
```

## Use it

TypeScript: compose `provider` from `@metaobjectsdev/pack-systems` after the default bundle
(`composeRegistry([...coreProviders, provider])`). The Cloudflare pack requires it.

## Ports

TypeScript only. In every other port the vocabulary is unknown, and a model that uses it fails
there by name (`ERR_UNKNOWN_TYPE`), per ADR-0069's port rule.

## Checks

```
bun scripts/pack-vocabulary.ts systems      # the pinned vocabulary, and that the pack leaves core alone
bun scripts/pack-conformance.ts systems     # fixtures/conformance/ through the TypeScript port
scripts/ci-local.sh --only packs
```

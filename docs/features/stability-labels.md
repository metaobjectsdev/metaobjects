# Stability labels

Three words describe how settled a piece of MetaObjects is: **stable**, **preview** and
**experimental**. This page lists which pieces carry which word today. It is a list of
facts, not a promise: it adds no support window and no fix time, and it changes nothing in
the [compatibility policy](../compatibility-policy.md), which stands as written.

## What the words mean

| Label | Meaning |
|---|---|
| **stable** | Covered by the compatibility policy. Additive within a MINOR; a break needs a MAJOR (or, for the metadata contract, a `metamodelVersion` major). |
| **preview** | Exempt from that promise. The shape may change in a MINOR, including removals and renames. Promoted on evidence: one external estate running it with the drift gate enforced. A deployment pack is promoted when a real app has been deployed from its model with the published packages, updated once and rolled back once. |
| **experimental** | New vocabulary that registers, loads and validates, and whose shape may change in a MINOR until generated code runs on it in an adopter estate with the drift gate enforced. A model that declares none of it is unaffected. |

## What carries which label today

| Piece | Label | Where it is defined |
|---|---|---|
| Metamodel, loader, canonical format, registry | stable | [Compatibility policy](../compatibility-policy.md) |
| `meta verify` and its drift gates | stable | [Compatibility policy](../compatibility-policy.md) |
| Prompt render and the reply parser | stable | [Compatibility policy](../compatibility-policy.md) |
| Generators and their generated code in TypeScript, Java, Kotlin, C#, Python and Rust (Rust crates published on crates.io since 1.3.0) | supported helpers, compiled and tested against their fixtures; their internals are not a public API | [Own your codegen](own-your-codegen.md), ADR-0034 Amendment 11 |
| Library `ai` | stable | [Libraries](libraries.md) |
| Library `iam` | preview | [Libraries](libraries.md) |
| Angular packages | source-only, on their own `0.6` line, not published | ADR-0048 |
| Business-rules vocabulary: `api.*`, `operation.*`, `binding.*`, `transition.*`, `@permission`, `@public`, and the `rules` and `verify.lifecycle` settings | experimental | [Business rules](business-rules.md), ADR-0066 |
| Systems vocabulary: `organization.*`, `system.*`, `app.*`, `build.*`, `resource.*`, `role.*`, `grant.*`, `credential.*`, `source.document`, `source.search`, `api.eventing`, `api.batch`, and the `credentials` setting | experimental | [Compatibility policy](../compatibility-policy.md), ADR-0070 |
| Deployment on Cloudflare (`@metaobjectsdev/pack-cloudflare`) | stable; apps of a downstream consumer run on it | [Generate a deployment](deployments.md) |
| Deployment with Docker Compose and systemd (`pack-compose`, `pack-systemd`) | stable; a real app was deployed, updated and rolled back with the published packages | [Generate a deployment](deployments.md#what-has-been-proven) |
| Deployment on Railway (`pack-railway`) | preview; a real app was deployed, updated and rolled back on Railway with packs built from the main branch | [Generate a deployment](deployments.md#what-has-been-proven) |
| Terraform for AWS (`pack-terraform-aws`) | preview; checked by Terraform with a mocked AWS, never run on a real account, not on npm yet | [its README](../../packs/terraform-aws/README.md), ADR-0077 |
| Packs `@metaobjectsdev/pack-delivery` and `pack-config` | stable, each with its own version; every deployment pack uses them | [`packs/`](../../packs/README.md), ADR-0069 |
| Pack `@metaobjectsdev/pack-files` | preview, with its own version | [`packs/`](../../packs/README.md), ADR-0069 |
| Reserved names (`transition.timed`, `index.fulltext`, `index.vector`, `index.spatial`, `credential.keyPair`, `credential.certificate`) | reserved: not in the registry | [Compatibility policy](../compatibility-policy.md) |

## What is not here yet

- **Helper versions.** In 1.3.0 every published package still moves with its registry's
  lockstep line. ADR-0035 Amendment 6 records the ruling that each helper package will carry its
  own version, a stable one starting at `1.x` and a new one at `0.x`, and that existing code moves
  after 1.3.0.
- **A label per generator.** `meta gen --list` prints a `stability` for each library. It does not
  yet print one for each generator, and a generated file carries no stability header.

## Where a label is written

- A library's `stability` is in its manifest and is printed by `meta gen --list`.
- The business-rules label is in the compatibility policy, the CHANGELOG entry for 1.3.0, and
  [Business rules](business-rules.md).
- An independent pack's label is `stability` in its `pack.json`, and is in its README.
- A port's status is on its page under `docs/ports/`.

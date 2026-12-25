# Architecture Decision Records (ADRs)

This directory records **significant, cross-cutting architectural decisions** for the MetaObjects standard — the durable "why" that outlives any single feature spec.

## What goes here vs. elsewhere

| Doc type | Location | Scope |
|---|---|---|
| **ADR** | `spec/decisions/` *(here)* | Durable, **cross-cutting, target-agnostic** contracts that bind multiple language ports (e.g. how metadata→native types are bound; the conformance model; persistence-engine choice). |
| Feature design (FR spec) | `docs/superpowers/specs/` | A single feature's design, language- or area-scoped. |
| Implementation plan | `docs/superpowers/plans/` | Task-by-task execution of a feature. |
| Conventions / pointers | `CLAUDE.md` | Lean, always-loaded context: durable one-liners + pointers here. |

## When to write an ADR
Write one when a decision is **cross-cutting** (affects more than one language port or more than one feature) and **durable** (future work must respect it). Examples: a metamodel binding contract, the wire-format guarantee, "migrations decoupled from the runtime." Do **not** write ADRs for feature-level or easily-reversible choices — those live in the FR spec.

## Format
[Michael Nygard's ADR format](https://github.com/joelparkerhenderson/architecture-decision-record): **Context → Decision → Consequences → Status**, plus *Alternatives considered* and *Realization status* where useful. One decision per file. Status is `Proposed` | `Accepted` | `Superseded by ADR-NNNN`. Numbered sequentially; never renumber (supersede instead).

## Index
- [ADR-0001 — Cross-language metadata→native-type binding](ADR-0001-cross-language-type-binding.md) — *Accepted*
- [ADR-0002 — Open-Closed typed nodes (subtype behavior on the class)](ADR-0002-open-closed-typed-nodes.md) — *Accepted*
- [ADR-0003 — Metamodel constants colocation](ADR-0003-metamodel-constants-colocation.md) — *Accepted*
- [ADR-0004 — Provider-based type registration & composition](ADR-0004-provider-based-type-registration.md) — *Accepted*
- [ADR-0005 — Object representation: entity/value semantics + binding-resolved representation (OO ports)](ADR-0005-object-representation-binding.md) — *Accepted*
- [ADR-0006 — AI-first YAML authoring (sigil-free YAML; JSON stays canonical)](ADR-0006-ai-first-yaml-authoring.md) — *Proposed*
- [ADR-0007 — Source metatype v2: storage-paradigm subtypes, logical names, multi-source, per-subtype physical addresses](ADR-0007-source-v2-paradigm-subtypes-multisource.md) — *Proposed*
- [ADR-0008 — Parameter-passing for generated repo helpers](ADR-0008-parameter-passing-generated-repo-helpers.md) — *Accepted*
- [ADR-0009 — Loader error envelope + source-on-node](ADR-0009-loader-error-envelope-and-source-on-node.md) — *Accepted*
- [ADR-0010 — Per-port parser-on-receipt codegen for `template.output`](ADR-0010-template-output-parser-codegen.md) — *Accepted*
- [ADR-0011 — `template.toolcall` as a core MO subtype](ADR-0011-template-toolcall-as-core-subtype.md) — *Accepted*
- [ADR-0012 — Remove the OSGi runtime variant from the Java port](ADR-0012-remove-osgi-runtime-variant-java.md) — *Accepted*
- [ADR-0013 — Logical field types vs. physical column-type attributes](ADR-0013-logical-field-types-vs-physical-column-attributes.md) — *Accepted*
- [ADR-0014 — Type-registry resolution is loader-scoped, not process-global](ADR-0014-loader-scoped-type-registry-resolution.md) — *Accepted*
- [ADR-0017 — Cross-port runtime object model (ValueObject default + MetaObjectAware + self-registering ObjectClassRegistry + newInstance factory)](ADR-0017-cross-port-runtime-object-model.md) — *Accepted*
- [ADR-0018 — Per-kind physical-name attributes within source paradigms](ADR-0018-per-kind-physical-name-attrs.md) — *Proposed*
- [ADR-0015 — One shared migration engine; codegen + loader stay per-port](ADR-0015-single-shared-migrate-engine.md) — *Accepted*
- [ADR-0016 — Build the migration apply+tracking runner (TS-native, Postgres-first)](ADR-0016-build-migration-apply-runner.md) — *Accepted*
- [ADR-0019 — Runtime return-type contract: native in-process, canonicalize at the boundary](ADR-0019-runtime-return-type-contract.md) — *Accepted*
- [ADR-0020 — Codegen tiering — native-per-port vs neutral-shared](ADR-0020-codegen-tiering-native-vs-neutral.md) — *Superseded by ADR-0022*
- [ADR-0021 — Codegen surface coherence — one front door, stable-name registry, consistent verify](ADR-0021-codegen-surface-coherence.md) — *Superseded by ADR-0022*
- [ADR-0022 — Codegen & documentation surface architecture (consolidated)](ADR-0022-codegen-and-docs-surface-architecture.md) — *Accepted*
- [ADR-0023 — Strict metadata provenance: no made-up attributes](ADR-0023-strict-metadata-provenance.md) — *Accepted*
- [ADR-0024 — AI-trace scope: the typed trace + recorder is the standard; the LLM caller is bring-your-own](ADR-0024-ai-trace-scope-and-llm-caller-boundary.md) — *Accepted*
- [ADR-0025 — Unified docs door — one command, two surfaces, one config](ADR-0025-unified-docs-door.md) — *Accepted*
- [ADR-0026 — Shared & externally-provided named types (enums + value objects)](ADR-0026-shared-and-provided-named-types.md) — *Accepted*
- [ADR-0027 — Polyglot docs composition — per-language api surfaces, model once](ADR-0027-polyglot-docs-composition.md) — *Accepted*
- [ADR-0028 — Object taxonomy: `object.projection`, value purity, and the population doctrine](ADR-0028-object-taxonomy-projection-value-purity.md) — *Accepted*
- [ADR-0029 — Universal `Entity.child` extends-resolution and the `via` inference contract](ADR-0029-entity-child-extends-and-via-inference.md) — *Accepted*
- [ADR-0030 — The declared API surface lives in core; protocol lives in bindings; the organization tier stays out](ADR-0030-declared-api-surface-and-org-tier-boundary.md) — *Accepted*
- [ADR-0052 — A template's subtype axis is DIRECTION: `template.output` renders outbound, a response is parsed inbound](ADR-0052-template-direction-outbound-vs-inbound.md) — *Accepted*
- [ADR-0053 — The reply's syntax is `@responseFormat` on `template.prompt`](ADR-0053-inbound-response-format.md) — *Accepted*
- [ADR-0054 — A `<type>.base` subtype is a registry anchor, not an authorable node](ADR-0054-base-subtypes-are-not-authorable.md) — *Accepted*
- [ADR-0055 — Overlay application is a deferred pass — plain declarations first, then overlays, each in source order](ADR-0055-deferred-overlay-application.md) — *Accepted*
- [ADR-0056 — A value object's type is generated once — the template tier references it](ADR-0056-value-object-types-are-generated-once.md) — *Accepted* (supersedes the payload-tier half of ADR-0044)
- [ADR-0057 — Requirement checks and requirement tests run in every port](ADR-0057-requirement-checks-and-tests-in-every-port.md) — *Accepted* (reverses the "Checks — TypeScript only" split recorded in `docs/CONFORMANCE.md`)
- [ADR-0058 — One physical-naming setting, read by every port](ADR-0058-one-physical-naming-setting.md) — *Accepted* (one `naming` block in `.metaobjects/config.json` replaces the per-port column-naming flags, pom args, config keys and runtime setters)
- [ADR-0059 — References resolve once, after the tree](ADR-0059-references-resolve-once-after-the-tree.md) — *Accepted* (sources keep references as written; one resolver per port binds them before freeze and the serializer writes them canonical; supersedes ADR-0032 §3–§4, amends ADR-0042)
- [ADR-0060 — Java and Kotlin codegen decide overwrites from the committed hash manifest](ADR-0060-jvm-codegen-hash-manifest.md) — *Accepted* (the JVM plugin records each file it writes in the `.metaobjects/.gen-state/` hash manifest, refuses an edited one, and deletes an untouched orphan, owned per generator and output directory; the manifest's layout is ADR-0064 Amendment 1's)
- [ADR-0061 — A template body may use a per-port engine, chosen by its file](ADR-0061-per-port-template-engines.md) — *Accepted* (Python and TypeScript render and check Jinja bodies — `.jinja` / `.j2` / `.jinja2` — against the same payload check; the metadata never names an engine; Java, Kotlin and C# refuse Jinja with `ERR_TEMPLATE_ENGINE_UNSUPPORTED`)
- [ADR-0062 — Two providers may not claim one attribute name on a node type](ADR-0062-provider-attribute-ownership.md) — *Accepted* (the registry records which provider registered each attribute and refuses a second provider's claim on the same name on the same slot, the shared root or a descendant subtype: `ERR_PROVIDER_ATTR_CONFLICT` for the same slot, new `ERR_PROVIDER_ATTR_SHADOW` for the related slots; each provider keeps its own idiomatic physical-name word, a store without a provider uses `attr.properties`, no wire-name attribute is added)
- [ADR-0063 — Generators own their layout; formatters are test oracles only](ADR-0063-generators-own-layout.md) — *Accepted* (a writer in each port lays generated text out and no formatter runs in generation; output aims for clean code, not parity with today's formatting; a syntax-tree ratchet holds generator source to it, with an allowlist that only shrinks)
- [ADR-0064 — `gen` skips rendering when the loaded model and its generators are unchanged](ADR-0064-skip-codegen-when-nothing-changed.md) — *Accepted* (every port keys a run on the loaded model and its generator inputs, and a matching key with every generated file unchanged renders and writes nothing; the manifest is written once per run; a local `verify --codegen` may answer from the key; Amendment 1: the manifest is one file per model package)
- [ADR-0065 — Rust is the sixth port](ADR-0065-rust-is-the-sixth-port.md) — *Accepted* (a Rust port under `server/rust/`, a full language of 1.3.0, crates ready to publish and not yet published; the command is `cargo meta`; no `migrate`, Jinja refused, generated code as one crate per MetaObjects package; gated by `registry-conformance` and the metamodel corpus with a shrink-only ledger. **Amendment 1**: `cargo meta init` / `gen` / `verify --codegen` / `eject`, an owned generator as a crate the project builds, the generated crate shape, and the `client` and `commands` generators, the second Rust-only by decision)
- [ADR-0066 — Business rules: operations, permission points and lifecycles](ADR-0066-business-rules-operations-and-lifecycles.md) — *Accepted* (registers `api.*`, `operation.*`, `binding.*` and `transition.*` in all five ports, experimental, with eleven loader errors and a rules gate in every `verify`; the lifecycle, its states and a transition's command are derived; `transition.timed` reserved; TypeScript's service generator enforces them; the other ports' services are later work)
- [ADR-0067 — Generated code is layered, and hand-written code attaches at the service seam](ADR-0067-layering-and-the-service-seam.md) — *Accepted* (layers 0 to 6; a service module per metadata package whose surface is its operations; hand-written bodies, policy and event handling implement generated interfaces and are passed in, in every language; a layer is a generator an app chooses, per package, with no named sets; the actor is an app-defined type; amends ADR-0045)
- [ADR-0068 — The list query is part of the cross-port REST contract](ADR-0068-list-query-cross-port-contract.md) — *Accepted* (`?search`, `filter[or]`/`filter[and]`, the nesting cap, the bare-field and leading-`%` refusals, the value-format check, the `in` cap and the invalid_json / invalid_id / pagination.invalid_value / constraint_violation responses are contract in every port; `fixtures/list-query-conformance/` and the api-contract `list-query/` sub-corpus are the authority; each port passes both before rc.4)
- [ADR-0069 — Independent packs live in `packs/`, version themselves, and core never depends on them](ADR-0069-independent-packs.md) — *Accepted* (Metamodel N.M names the default bundle only; an independent pack has its own version, may be carried by some ports and not others, and is outside `expected-registry.json`; core never depends on a pack, held by `scripts/check-pack-boundary.ts`; the provider contract is covered by core's package version; a `packs` lane that blocks for a pack's own change and is a canary on core changes; unpublished until an estate project runs it with the drift gate enforced)
- [ADR-0070 — Systems, estates and APIs](ADR-0070-systems-estates-and-apis.md) — *Accepted* (the seventeen calls for 1.4.0: one `system.software` with an `@owner`, `organization.company`/`.unit`, location, `environment.stage`, deployment and provision nodes with no platform, product or size; grants use `@resource` and stay inside their system unless the owner hands out a `role.token` whose `@heldBy` may name a system; the eventing and batch API vocabulary in core's API provider; reference restrictions as data read by every port; core carries what another repository imports and the delivery pack the estate; secret stores and every platform fact are settings; whatever is core runs in every port, Rust included; registers no vocabulary itself, and records the GOVERNANCE exception for the systems vocabulary's promotion)
- [ADR-0071 — A metadata snapshot carries its own vocabulary](ADR-0071-metadata-snapshots.md) — *Accepted* (one file with four parts: header, model, the registry manifest, named blocks of facts; the reader registers the carried definitions with `providerFromManifest`, then uses the normal strict loader; the reader's own definition wins; facts sit beside the model, never in it; no new vocabulary)
- [ADR-0072 — Tenant scoping is a project setting](ADR-0072-tenant-scoping.md) — *Accepted* (`tenancy` in `.metaobjects/config.json` names the tenant entity, the shared objects and the shared defaults; which rows belong to a tenant is derived from the declared reference; the generated service puts the tenant from the signed-in actor in every statement and never falls back to unscoped; an object nobody classified is a generator error; TypeScript first, and the other ports refuse to generate data access when the setting is present; no new vocabulary)
- [ADR-0073 — Row ownership on generated record routes](ADR-0073-row-ownership.md) — *Accepted* (gate first with no row, then the row check with the row; a filter hides with `404`, a policy refuses with `403`; one order of steps for one record and one for a list; corrects a sentence of ADR-0066 Amendment 1; `api.rowCheck` is built in TypeScript, and the other ports refuse it)
- [ADR-0074 — Append-only objects (`@appendOnly` on `object.entity`)](ADR-0074-append-only-objects.md) — *Accepted* (boolean `@appendOnly` on `object.entity`, inherited via the resolving accessor, registered in all six ports; insert stays while generated update, delete, upsert-that-updates and lifecycle transitions are left out, refused HTTP verbs answer `405`, clients/forms/grids omit edit and delete, runtime `ObjectManager`s refuse update/delete, generated database rights omit `UPDATE`/`DELETE`/`TRUNCATE` and `meta verify --db` checks them, `WARN_APPEND_ONLY_CASCADE_DELETE` advises on cascading deletes; removes the preview `appendOnly` config setting)

> **Index gap — ADR-0031 through ADR-0051 are on disk but not listed above.** The index stopped
> being maintained after ADR-0030; the files are authoritative, this list is not. Read
> `ls spec/decisions/` for the full set until the backfill lands. Recorded here rather than
> silently left, because an index that looks complete and is not is worse than one that says so.

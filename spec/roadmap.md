# MetaObjects Roadmap

> **Status, priority and target release live in GitHub, not in this file** (since 2026-10-02).
> - **Features:** issues labelled [`FR`](https://github.com/metaobjectsdev/metaobjects/issues?q=is%3Aissue+label%3AFR).
>   An issue with no milestone is untriaged.
> - **Releases:** [milestones](https://github.com/metaobjectsdev/metaobjects/milestones): `1.4.0` (in progress), `1.4.x`, `1.5`, and `1.x (later)`.
> - **The roadmap view:** the **MetaObjects Roadmap** project board (all `FR` issues, grouped by milestone).
>
> This file keeps what an issue tracker does not: the release direction, the index from FR
> numbers to issues and design specs, future themes, and the history. Process:
> [`docs/ROADMAP-PROCESS.md`](../docs/ROADMAP-PROCESS.md).

## 1.4 direction

One deploy model for every estate deployment, keys and calls — platform-neutral metadata in core
and the independent packs, with platform, product, size, key names and secret-store choices in
`.metaobjects/settings.json` ([ADR-0070](decisions/ADR-0070-systems-estates-and-apis.md)):

- **Core systems, credentials and APIs (`metamodelVersion` `1.4`, all six ports).** Declarative
  reference restrictions (`ref` facet in provider definitions, including `within`),
  `organization.*` / `system.software` / `app.*` / `resource.*` / `role.*` / `grant.*`, typed
  `credential.*` links with key-name and store resolution in settings, and `api.eventing` +
  `api.batch` beside `api.operational` (`app @provides`, `resource @carries`, `grant.api @operations`).
- **One deploy model across platform packs.** The `delivery` pack (`location.*`,
  `environment.stage`, `deployment.*`, `provision.resource`) drives platform emitters (`compose`,
  `systemd`, `railway`, `cloudflare`) from one shared contract, retiring platform-specific
  deployment subtypes; `config` reads secret stores from settings; `meta verify` runs whole-model
  rules registered by providers with settings context.
- **Shipped since 1.1 (including requirement acceptance criteria and tests).** Requirement
  acceptance criteria (`@statement` and `@counterexample`, FR-038 / FR-039) shipped in
  `0.24.0`–`0.24.2`; cross-port requirement checks in `verify` and ejectable `requirement-tests`
  generators across all five ports shipped in `1.1.0`
  ([ADR-0057](decisions/ADR-0057-requirement-checks-and-tests-in-every-port.md)), followed by
  shared-model requirement inheritance and six-port `requirements.toon` / `agent/requirements.md`
  in `1.3.0`, and default-path ledger scaffolding plus `WARN_REQUIREMENT_LEDGER_EMPTY` in `1.4.0`.
  Also shipped across `1.1.0`–`1.3.4`: core reporting (FR-044), separate-repo model sharing across
  all ports (FR-023 Phase 2), JSON Schema and OpenAPI 3.1 emitters (FR-022), declared operations
  and lifecycles ([ADR-0066](decisions/ADR-0066-business-rules-operations-and-lifecycles.md),
  [ADR-0067](decisions/ADR-0067-layering-and-the-service-seam.md)), Rust as the sixth port
  ([ADR-0065](decisions/ADR-0065-rust-is-the-sixth-port.md)), and runtime/codegen performance
  improvements.

### Earlier direction — 1.1 (history)

A solid core, and generators anyone can build on it: OpenAPI and JSON Schema emitters, reference
generators that target established libraries, a generator catalog to start from, an evaluation
of Atlas as the migrate diff backend, and continued investment in the prompt tier. Plan and the
evidence behind it: [`docs/superpowers/specs/2026-09-26-1.1-core-and-generators-plan.md`](../docs/superpowers/specs/2026-09-26-1.1-core-and-generators-plan.md).

## Feature index

FR numbers are allocated when a feature gets a design spec; unnumbered `FR` issues without a spec
yet appear with `—` until designed. The issue is where status lives; the spec is where the design
lives. FRs shipped before issues were kept have no issue.

| FR | Title | Issue | Design |
|---|---|---|---|
| FR-002 | Client/web package split | — (shipped before issues were kept) | [spec](../docs/superpowers/specs/2026-05-21-fr-002-phase-2-client-web-split-design.md) |
| FR-003 | Java RDB persistence & projections | — (shipped before issues were kept) | [spec](../docs/superpowers/specs/2026-05-22-fr-003-omdb-persistence-schema-migration-projections-design.md) |
| FR-004 | Cross-language prompt construction | [#18](https://github.com/metaobjectsdev/metaobjects/issues/18) | [spec](../docs/superpowers/specs/2026-05-22-fr-004-cross-language-prompt-construction-design.md) |
| FR-005 | Actionable loader errors (FR5 a–e) | — (shipped before issues were kept) | — |
| FR-006 | `template.output` parser-on-receipt | — (shipped before issues were kept) | — |
| FR-007 | Codegen conformance corpus | — (shipped before issues were kept) | [spec](../docs/superpowers/specs/2026-05-25-fr-007-codegen-conformance-corpus-design.md) |
| FR-008 | Universal REST API contract | — (shipped before issues were kept) | [spec](../docs/superpowers/specs/2026-05-26-fr-008-universal-react-ui-hookup.md) |
| FR-009 | Filter operators per port | — (shipped before issues were kept) | [spec](../docs/superpowers/specs/2026-05-26-fr-009-filter-operators-per-port.md) |
| FR-010 | Output-format prompt + tolerant extract | — (shipped before issues were kept) | [spec](../docs/superpowers/specs/2026-05-29-fr-010-output-format-prompt-and-tolerant-parsing-design.md) |
| FR-011 | Extract hardening (enum coercion + nesting) | — (shipped before issues were kept) | [spec](../docs/superpowers/specs/2026-05-30-fr-011-recover-hardening-design.md) |
| FR-012 | Nested-object prompt expansion | — (shipped before issues were kept) | [spec](../docs/superpowers/specs/2026-05-30-fr-012-nested-object-prompt-expansion-design.md) |
| FR-013 | Field read-only | — (shipped before issues were kept) | [spec](../docs/superpowers/specs/2026-05-28-fr-013-field-read-only-design.md) |
| FR-014 | TPH discriminator | — (shipped before issues were kept) | [spec](../docs/superpowers/specs/2026-05-28-fr-014-tph-discriminator-design.md) |
| FR-015 | Source parameter-ref | — (shipped before issues were kept) | [spec](../docs/superpowers/specs/2026-05-28-fr-015-source-parameter-ref-design.md) |
| FR-016 | `source.rdb` name/kind aliases | — (shipped before issues were kept) | [spec](../docs/superpowers/specs/2026-05-28-fr-016-source-rdb-name-and-kind-aliases-design.md) |
| FR-017 | TPH polymorphic codegen | — (shipped before issues were kept) | [spec](../docs/superpowers/specs/2026-06-02-fr-017-tph-polymorphic-codegen-design.md) |
| FR-018 | Many-to-many relationships | — (shipped before issues were kept) | [spec](../docs/superpowers/specs/2026-06-02-fr-018-many-to-many-relationship-design.md) |
| FR-019 | Shared / externally-provided enums | [#5](https://github.com/metaobjectsdev/metaobjects/issues/5) | [spec](../docs/superpowers/specs/2026-06-06-fr-019-shared-and-provided-enums-design.md) |
| FR-020 | `@inheritance` joined strategy | [#6](https://github.com/metaobjectsdev/metaobjects/issues/6) | [spec](../docs/superpowers/specs/2026-06-07-fr-020-inheritance-strategy-design.md) |
| FR-021 | api metadata + contract projections | [#7](https://github.com/metaobjectsdev/metaobjects/issues/7) | [spec](../docs/superpowers/specs/2026-06-11-fr-021-api-metadata-and-contract-projections-design.md) |
| FR-022 | Contract emitters (JSON Schema/OpenAPI/protobuf) | [#8](https://github.com/metaobjectsdev/metaobjects/issues/8) | [spec](../docs/superpowers/specs/2026-06-11-fr-022-contract-emitters-design.md) |
| FR-023 | Metadata dependencies (cross-repo sharing) | [#9](https://github.com/metaobjectsdev/metaobjects/issues/9) | [spec](../docs/superpowers/specs/2026-06-11-fr-023-metadata-packages-design.md) |
| FR-024 | Entity surfaces (projection/value + declared API) | [#10](https://github.com/metaobjectsdev/metaobjects/issues/10) | [spec](../docs/superpowers/specs/2026-06-12-fr-024-entity-surfaces-projections-design.md) |
| FR-025 | Cross-port package-binding codegen config | [#11](https://github.com/metaobjectsdev/metaobjects/issues/11) | [spec](../docs/superpowers/specs/2026-06-08-fr-025-cross-port-package-binding-config-design.md) |
| FR-026 | Forms completeness (edit forms + view parity) | [#12](https://github.com/metaobjectsdev/metaobjects/issues/12) | — |
| FR-027 | DataGrid downloads (CSV/XLSX/PDF/TXT) | [#13](https://github.com/metaobjectsdev/metaobjects/issues/13) | — |
| FR-028 | Strict serializer parity + `meta export` CLI parity | [#14](https://github.com/metaobjectsdev/metaobjects/issues/14) | — |
| FR-029 | Metadata API + runtime-driven UI | [#15](https://github.com/metaobjectsdev/metaobjects/issues/15) | [spec](../docs/superpowers/specs/2026-09-20-fr-029-metadata-api-and-browser-read-model-design.md) |
| FR-030 | Runtime serializers (SPI/XML/binary/round-trip) | [#16](https://github.com/metaobjectsdev/metaobjects/issues/16) | — |
| FR-031 | MetaData read-path caching + perf | [#17](https://github.com/metaobjectsdev/metaobjects/issues/17) | — |
| FR-032 | Canonical FQN refs (YAML-only relative paths) | [#21](https://github.com/metaobjectsdev/metaobjects/issues/21) | [spec](../docs/superpowers/specs/2026-06-13-fr-032-canonical-fqn-refs-design.md) |
| FR-033 | Provider definitions as declarative data + metamodel docs for LLMs | [#23](https://github.com/metaobjectsdev/metaobjects/issues/23) | — |
| FR-034 | Ecosystem tier — connected systems (`system`/`container`/`surface`/`environment`) | [#392](https://github.com/metaobjectsdev/metaobjects/issues/392) | [spec](../docs/superpowers/specs/2026-07-10-fr-034-ecosystem-tier-connected-systems-design.md) |
| FR-035 | Present-key PATCH tristate (mutation surface) | — (shipped before issues were kept) | [spec](../docs/superpowers/specs/2026-07-14-fr-036-constraint-validation-enforcement-and-fr-035-release-gaps.md) |
| FR-036 | Constraint-validation enforcement + semantic pins | — (shipped before issues were kept) | [spec](../docs/superpowers/specs/2026-07-14-fr-036-constraint-validation-enforcement-and-fr-035-release-gaps.md) |
| FR-037 | Projection expressiveness (`origin.rank`) + field write-access modes (`@mutability`) | [#335](https://github.com/metaobjectsdev/metaobjects/issues/335) (R1/R2, closed) · [#393](https://github.com/metaobjectsdev/metaobjects/issues/393) (R3–R5) | [spec](../docs/superpowers/specs/2026-08-10-fr-037-projection-expressiveness-and-write-once-design.md) |
| FR-038 | Requirement-derived test stubs (inverts `@verifiedBy`) | — (shipped before issues were kept) | [spec](../docs/superpowers/specs/2026-08-15-fr-038-requirement-derived-test-stubs-design.md) |
| FR-039 | Retired requirement status + restore | — (shipped) | [spec](../docs/superpowers/specs/2026-08-26-fr-039-retired-status-restore-design.md) |
| FR-040 | Framework-agnostic codegen ownership (`meta eject`) | — (shipped) | [spec](../docs/superpowers/specs/2026-08-29-fr-040-framework-agnostic-codegen-ownership-design.md) |
| FR-041 | Public A/B drift benchmark | [#394](https://github.com/metaobjectsdev/metaobjects/issues/394) | [spec](../docs/superpowers/specs/2026-09-11-fr-041-drift-ab-benchmark-design.md) |
| FR-042 | First-touch positioning — one typed model, two verbs (README, llms, sites) | — (shipped before issues were kept) | [spec](../docs/superpowers/specs/2026-09-11-fr-042-first-touch-positioning-design.md) |
| FR-043 | Libraries | — (shipped before issues were kept) | [spec](../docs/superpowers/specs/2026-09-13-fr-043-feature-and-nfr-packages-design.md) |
| FR-044 | Core reporting | [#391](https://github.com/metaobjectsdev/metaobjects/issues/391) | [spec](../docs/superpowers/specs/2026-10-02-fr-044-core-reporting-design.md) |
| — | API inventory with exposure and auth across HTTP, messaging and batch | [#772](https://github.com/metaobjectsdev/metaobjects/issues/772) | — (design pending) |
| — | Ontology export of the model (OWL/RDF, SHACL, JSON-LD) | [#773](https://github.com/metaobjectsdev/metaobjects/issues/773) | — (design pending) |
| — | Keys auto-issued and rotated from metadata | [#774](https://github.com/metaobjectsdev/metaobjects/issues/774) | — (design pending) |
| — | Volume mounts in the deploy model | [#775](https://github.com/metaobjectsdev/metaobjects/issues/775) | [ADR-0070 Amendment 10](decisions/ADR-0070-systems-estates-and-apis.md) (`grant.volume`, 1.4.0) |
| — | Rate-limiter resource for deploy packs | [#776](https://github.com/metaobjectsdev/metaobjects/issues/776) (relates to [#762](https://github.com/metaobjectsdev/metaobjects/issues/762)) | — (design pending) |
| — | Logging: log formats, deployment log destinations and generated logger setup | [#777](https://github.com/metaobjectsdev/metaobjects/issues/777) | — (design pending) |
| — | Data retention and erasure: row lifetimes and generated person-erasure across tables | [#779](https://github.com/metaobjectsdev/metaobjects/issues/779) | — (design pending) |
| — | Backups and restore as deploy metadata (per resource, per platform pack) | [#780](https://github.com/metaobjectsdev/metaobjects/issues/780) | — (design pending) |
| — | Feature flags | [#781](https://github.com/metaobjectsdev/metaobjects/issues/781) | — (design pending) |
| — | Caching rules (what is cached, TTL, and invalidation) | [#782](https://github.com/metaobjectsdev/metaobjects/issues/782) | — (design pending) |
| — | Notifications: email, SMS and push, with templates | [#783](https://github.com/metaobjectsdev/metaobjects/issues/783) | — (design pending) |
| — | Outbound webhooks | [#784](https://github.com/metaobjectsdev/metaobjects/issues/784) | — (design pending) |
| — | File uploads and storage | [#785](https://github.com/metaobjectsdev/metaobjects/issues/785) | — (design pending) |
| — | Translation and localization | [#786](https://github.com/metaobjectsdev/metaobjects/issues/786) | — (design pending) |
| — | Multi-tenancy | [#787](https://github.com/metaobjectsdev/metaobjects/issues/787) (relates to [#757](https://github.com/metaobjectsdev/metaobjects/issues/757)) | [ADR-0072](../spec/decisions/ADR-0072-tenant-scoping.md) (tenant scoping, TypeScript built), [ADR-0073](../spec/decisions/ADR-0073-row-ownership.md) (row ownership, `api.rowCheck` TypeScript built, other ports refuse) |
| — | API versioning and deprecation | [#788](https://github.com/metaobjectsdev/metaobjects/issues/788) | — (design pending) |
| — | Cost and usage quotas | [#789](https://github.com/metaobjectsdev/metaobjects/issues/789) | — (design pending) |
| — | Sign-in and identity providers (OAuth/OIDC as metadata) | [#790](https://github.com/metaobjectsdev/metaobjects/issues/790) | — (design pending) |
| — | Data classification of fields (personal, secret, financial) | [#791](https://github.com/metaobjectsdev/metaobjects/issues/791) | — (design pending) |
| — | Observability: metrics declared in metadata | [#792](https://github.com/metaobjectsdev/metaobjects/issues/792) | — (design pending) |
| — | Observability: tracing across HTTP, messaging and batch | [#793](https://github.com/metaobjectsdev/metaobjects/issues/793) | — (design pending) |
| — | Observability: health and readiness checks emitted by every deploy pack | [#794](https://github.com/metaobjectsdev/metaobjects/issues/794) | — (design pending) |
| — | Observability: alerts and service-level targets on declared operations | [#795](https://github.com/metaobjectsdev/metaobjects/issues/795) | — (design pending) |

## Future (sketched)

Candidate directions, not actively tracked — pulled up into Planned only when scheduled.

- **Database-source metadata loader** — load the metamodel itself from a database (a metaobjects-table schema + a loader that reads it) instead of JSON/YAML files, for a central / runtime-editable metadata registry. FR5e already reserves the `format: "database"` error envelope (table + id + optional jsonPath), so the error contract is in place; the loader itself is unbuilt.
- Date / case transforms.
- Materialized views, federated entities, search-index sources.

### Theme — metadata as the substrate for LLM-*authored* software

A forward-looking cluster: today the LLM is a *consumer* of metaobjects (it reads the model, proposes metadata, writes against generated code). The next inflection is the LLM as **author of the model** — it emits typed metadata (the durable spine), `verify` gates it *before* it runs, codegen produces regenerated per-language output, and escape hatches cover what metadata can't express. This sits in the seam between "the LLM writes the code" (maximally expressive, opaque, ungovernable output) and "the LLM writes config/flows" (safe but locked to a fixed node/component vocabulary). The same typed-payload + declarative-template + `verify` mechanism already describes the data model **and** prompts — extending it to the **UI** makes the model the single spine an LLM authors across all three render targets. These build on shipped primitives + the planned FRs noted; none are scheduled yet.

- **Declared LLM-operation** — a metadata node binding a complete I/O unit (input payload VO + prompt template + output VO + parse strategy) as one codegen'd, runtime-resolvable, `verify`-able unit. The pieces exist separately today (payload, template, render, output parser); this composes them. Completes the prompt pillar; relates to the MCP-exposure item above.
- **Bindable view/layout fields + UI action model** — a binding attr (literal / data-pointer path / function-call) on `view.*`/`layout.*` nodes, with pointer-resolution validated in `verify` exactly as a `{{slot}}` is validated against a prompt payload; plus a typed UI **action/event** output VO — the UI's response contract, peer to a prompt's output VO. Makes metadata-driven UI symmetric with metadata-driven prompts. Builds on FR-026/FR-029.
- **Generative-UI interop** — emit a declarative generative-UI catalog (e.g. the [A2UI](https://github.com/google/A2UI) shape: catalog + components + dynamic binding) *from* native `view`/`layout` metadata, and import external catalogs — a standards-interop codegen target alongside Drizzle / EF Core / Pydantic. Builds on FR-022 (contract emitters) machinery.
- **Portable model interchange** — a vendor-neutral, diffable export/import for a whole declared model (data VOs + prompts + UI + actions), building on the canonical serializer (FR-028/FR-030) and metadata packages (FR-023). The fragmentation evidence is real: declarative-flow/agent platforms each ship their own JSON and none interoperate. A neutral interchange for declared app/agent metadata is unclaimed ground.
- **Runtime model authoring loop** — dynamic VO instantiation from a field tree with no regen step, pluggable template providers (filesystem / database / custom) behind the `render` resolver, and `verify` promoted to a first-class *runtime* gate (validate an LLM-authored-or-mutated template/model before persisting or rendering). Overlaps FR-029's runtime mode; the authoring-gate framing is the new piece.

(Forms codegen revival has been promoted to **FR-026** in Planned.)

---

## Note on H4 ("TS-codegen Java target") — retired

An earlier version of this roadmap listed **H4 — TS codegen Java target** as a 2-3 week project to refactor `codegen-ts` into pluggable targets so a Java target could emit Spring code from TS. **That framing is obsolete and retired.**

The pattern that has actually shipped across all four language ports is: **each port has its own codegen layer in its host language**.

| Port    | Codegen module          | Emits                                                 |
|---------|-------------------------|-------------------------------------------------------|
| TS      | `codegen-ts`            | TS entities, Drizzle, Zod, Fastify routes             |
| C#      | `MetaObjects.Codegen`   | EF Core entities, `AppDbContext`, ASP.NET routes, Postgres DDL |
| Java    | `codegen-spring`        | Spring `@RestController`, DTO records, repositories, filter allowlists |
| Kotlin  | `codegen-kotlin`        | `KotlinWriter` output: Exposed tables, Spring controllers, payload VOs, output parsers, stored procs |
| Python  | `metaobjects.codegen`   | Pydantic models, FastAPI routes, output parsers       |

A polyglot codegen engine in TS would have meant forcing every Java consumer to install Node/bun just to generate Java — and the C# / Kotlin / Python ports already proved this isn't necessary. Java's `codegen-spring` is real, shipped, and emits the full cross-port surface (FR-006 / FR-008 / FR-009 / FR-010) alongside the other ports; there is no remaining per-port codegen gap.

## Archive — the file-based roadmap, frozen 2026-10-02

> Kept verbatim for design history. **Statuses below are stale and are not maintained**;
> where this section and GitHub disagree, GitHub is right. A 2026-10-02 audit found, for
> example, FR-019, FR-033, FR-038, FR-039, FR-040 and FR-043 shipped while rows here said
> otherwise.

### FR registry

Every feature request, its status, target release, and tracking issue. Shipped FRs are detailed
under **Shipped**; planned FRs under **Planned** + the **Release plan**. ✅ shipped · 🔵 active · 📋 planned.

| FR | Title | Status | Release | Issue |
|---|---|---|---|---|
| FR-002 | Client/web package split | ✅ | — | — |
| FR-003 | Java RDB persistence & projections | ✅ | — | — |
| FR-004 | Cross-language prompt construction | ✅ (MCP remains) | — | [#18](https://github.com/metaobjectsdev/metaobjects/issues/18) |
| FR-005 | Actionable loader errors (FR5 a–e) | ✅ | — | — |
| FR-006 | `template.output` parser-on-receipt | ✅ | — | — |
| FR-007 | Codegen conformance corpus | ✅ | — | — |
| FR-008 | Universal REST API contract | ✅ | — | — |
| FR-009 | Filter operators per port | ✅ | — | — |
| FR-010 | Output-format prompt + tolerant extract | ✅ | — | — |
| FR-011 | Extract hardening (enum coercion + nesting) | ✅ | — | — |
| FR-012 | Nested-object prompt expansion | ✅ | — | — |
| FR-013 | Field read-only | ✅ | — | — |
| FR-014 | TPH discriminator | ✅ | — | — |
| FR-015 | Source parameter-ref | ✅ | — | — |
| FR-016 | `source.rdb` name/kind aliases | ✅ | — | — |
| FR-017 | TPH polymorphic codegen | ✅ | — | — |
| FR-018 | Many-to-many relationships | ✅ | — | — |
| — | AI LLM-call trace persistence | 🔵 active | — | — |
| FR-019 | Shared / externally-provided enums | 📋 | 1.1 | [#5](https://github.com/metaobjectsdev/metaobjects/issues/5) |
| FR-020 | `@inheritance` joined strategy | 📋 | 1.x | [#6](https://github.com/metaobjectsdev/metaobjects/issues/6) |
| FR-021 | api metadata + contract projections | 📋 | 1.4 | [#7](https://github.com/metaobjectsdev/metaobjects/issues/7) |
| FR-022 | Contract emitters (JSON Schema/OpenAPI/protobuf) | 🔵 JSON Schema and OpenAPI 1.2.1 · protobuf 1.3 | 1.2.1 | [#8](https://github.com/metaobjectsdev/metaobjects/issues/8) |
| FR-023 | Metadata dependencies (cross-repo sharing: generated shared-model artifact, `meta deps sync`, committed snapshot + lock, default exclusion of imported metadata, consumer extend/overlay across the boundary) | 🟢 Phase 1a (TS + Python) **shipped** per DESIGN §11, Java/Kotlin consume (Phase 2 S3) — the usage-aware breaking-change classifier and the packaged transports (`npm`/`python`/`maven`/`nuget`) in the Python, Java and C# check are deferred (§11.4); C# consumer shipped in Phase 2 S6 | 1.1 | [#9](https://github.com/metaobjectsdev/metaobjects/issues/9) |
| FR-024 | Entity surfaces (projection/value + declared API) | 🟢 taxonomy + B3/B4a/B4b/B5/B6 validation parity + projection codegen **shipped 5 ports (1.0)**; declared-API surface (`api.operational`/`operation`/`binding.rest`) **registered in 1.3.0** with lifecycles (`transition.action`), loader rules and a `verify` rules gate in all five ports (ADR-0066); TypeScript's service generator enforces them (ADR-0067); the other ports' services are later 1.4 work | 1.0 · 1.4 | [#10](https://github.com/metaobjectsdev/metaobjects/issues/10) |
| FR-025 | Cross-port package-binding codegen config | 📋 | 1.1 | [#11](https://github.com/metaobjectsdev/metaobjects/issues/11) |
| FR-026 | Forms completeness (edit forms + view parity) | 🟢 edit forms + view-kind control dispatch **shipped**; renderer parity / validator wiring / `layout.form` **deferred to a later 1.x** (not in 1.1.0) | 1.x (later) | [#12](https://github.com/metaobjectsdev/metaobjects/issues/12) |
| FR-027 | DataGrid downloads (CSV/XLSX/PDF/TXT) | 📋 | 1.2 | [#13](https://github.com/metaobjectsdev/metaobjects/issues/13) |
| FR-028 | Strict serializer parity + `meta export` CLI parity | 📋 | 1.1 | [#14](https://github.com/metaobjectsdev/metaobjects/issues/14) |
| FR-029 | Metadata API + runtime-driven UI | 📋 | 1.4 | [#15](https://github.com/metaobjectsdev/metaobjects/issues/15) |
| FR-030 | Runtime serializers (SPI/XML/binary/round-trip) | 📋 | 1.1 | [#16](https://github.com/metaobjectsdev/metaobjects/issues/16) |
| FR-031 | MetaData read-path caching + perf | ✅ shipped | 1.0 | [#17](https://github.com/metaobjectsdev/metaobjects/issues/17) |
| FR-032 | Canonical FQN refs (YAML-only relative paths) | ✅ shipped (5 ports) | 1.0 | [#21](https://github.com/metaobjectsdev/metaobjects/issues/21) |
| FR-033 | Provider definitions as declarative data + metamodel docs for LLMs | 📋 designed | 1.x | [#23](https://github.com/metaobjectsdev/metaobjects/issues/23) |
| FR-034 | Ecosystem tier — connected systems (`system`/`container`/`surface`/`environment`) | 📋 designed (**draft, deferred post-1.0**) | 1.1 | — |
| FR-035 | Present-key PATCH tristate (mutation surface) | 🟢 shipped 5 ports (absent→untouched / present-null→clears / null-on-`@required`→400); coordinated **breaking** release held for FR-036 | 1.0 | — |
| FR-036 | Constraint-validation enforcement + semantic pins | 🟢 shipped 5 ports in the coordinated `0.16.0`/`7.8.0` breaking release (required-string = non-empty·accept-whitespace · `@Pattern` = full-match · strictest-wins length; HTTP-tier enforcement all 5 ports; TPH tristate) | 1.0 | — |
| FR-037 | Projection expressiveness (`origin.rank`) + field write-access modes (`@mutability`) | 🟢 R1 + R2 shipped `0.24.0`; #335 shipped `0.24.1`; R3/R4/R5 open. **R1/R2 retire registered vocabulary (`@readOnly`), so the breaking half must ride a coordinated pre-1.0 breaking MINOR** — post-1.0 a metamodel-vocabulary break moves `metamodelVersion`'s major (ADR-0035 §1 + Am. 2) and should still ride the pre-1.0 slot, where the caret rule is a real gate. `origin.rank` + the rest are additive → 1.1. **R1 and R2 SHIPPED in the coordinated `0.24.0` breaking MINOR** (`@readOnly` → `@mutability`; `origin.collection` → reserved-not-registered). **R2's designated re-entry shape — `@agg: collect` with `@of` OPTIONAL, the whole-object rollup, [#335](https://github.com/metaobjectsdev/metaobjects/issues/335) — SHIPPED in `0.24.1`** and was additive as predicted: `@of` was already `required: false` in the registry, the constraint lived in validation, and relaxing it made previously-invalid metadata valid. **R3/R4/R5 remain**, all additive → 1.1. Design: `docs/superpowers/specs/2026-08-10-fr-037-projection-expressiveness-and-write-once-design.md` | 1.0 · 1.1 | [#335](https://github.com/metaobjectsdev/metaobjects/issues/335) |
| FR-038 | Requirement-derived test stubs (inverts `@verifiedBy`) | 🟢 the vocabulary retirement shipped `0.24.0`; the stub generator remains. Generate the test from the requirement so the link is structural, not a name the author picks — an audit of one 19-name ledger found 4 names that did not verify their claim. **The `@verifiedBy` retirement was breaking and rode the SAME pre-1.0 MINOR as FR-037's R1/R2, not a second one — SHIPPED in `0.24.0`** (`@verifiedBy`, `@supersededBy`, and `@status: abandoned|superseded` all deregistered). The stub generator is additive and remains → 1.1. Design: `docs/superpowers/specs/2026-08-15-fr-038-requirement-derived-test-stubs-design.md` | 1.0 · 1.1 | — |
| FR-041 | Public A/B drift benchmark — coding agents with vs without MetaObjects, pre-registered, friction-first | 📋 **design settled 2026-09-12, unbuilt** — the "proving the value" work; it is what licenses the claims FR-042 §4 withholds. Revised after an adversarial two-reviewer design review (spec §14): the scored task set is now held out from the friction pass (the draft tuned Arm B on the tasks it would later be scored on, with no symmetric loop for the control), Arm A is derived from Arm B's generated output so the seeds differ only in the model and the gate, `n` is calibrated from a pilot instead of asserted (one identical config measured 25/51/28 turns at temperature 0 — 41% CV), H2 is time-to-**correct** rather than time-to-done, the primary is analysed intention-to-treat so an arm cannot win by not finishing, and escaped defects are reported split by whether `meta verify` already covers the invariant class (it covers four of five, so H1 is partly definitional for those). First deliverable is the Phase 0b friction log. Design: `docs/superpowers/specs/2026-09-11-fr-041-drift-ab-benchmark-design.md` | 1.x | — |
| FR-042 | First-touch positioning — one typed model, two verbs (README, llms, sites) | 🟢 shipped on the four first-touch surfaces — pitch **locked** 2026-09-12 (two verbs: Generate + Verify; requirements fold into Verify; H1 model-first), Verify clause amended 2026-09-14 to "fails or warns", six pillars carry maturity labels, do-not-say list gated in the `gates` lane. **Remaining:** the drift terminal recording for the .dev hero, and the drift-demo page its CTA should point at (spec §8). Design: `docs/superpowers/specs/2026-09-11-fr-042-first-touch-positioning-design.md` | — | — |
| FR-043 | **Libraries** — reusable declared design: model metadata + the requirements that make it checkable (+ an implied generator selection), opted into by name | 🟢 **design approved 2026-09-13, un-deferred** — proposed as a SIXTH pillar. Not greenfield: `library/ai/llm-call.yaml` already ships one (opt-in via the loader's `libraries: ["ai"]`, embedded per port under an `embedded-library drift` gate, with `trace-helper` codegen beside it). Generalises it — requirements as a component, discovery through the codegen catalog's `kind: "library"`, declared package→generator coupling replacing `trace-helper`'s hard-coded `LlmCallBase`, `overlay: true` as the adaptation door and `meta eject` for repackaging. **No new metamodel vocabulary; `metamodelVersion` does not move.** Second library `iam` (users, typed nestable groups, roles as permission bundles, global and group-scoped grants) ships `stability: preview`; its model is verified to load clean under strict. Phase 2: third-party authoring over FR-023's deferred transports. Design: `docs/superpowers/specs/2026-09-13-fr-043-feature-and-nfr-packages-design.md` | 1.1 | — |
| FR-044 | **Core reporting** — declared measures, dimensions, segments and reports (compiled to SQL views in every port), plus Cube and dbt MetricFlow exporters | 🟢 **Plans 1–4 of 5 shipped on `main` (Plan 1 2026-10-03, Plan 2 2026-10-04, Plan 3 2026-10-05; Plan 4 with the Cube exporter)** — the vocabulary (`dimension.attribute`, `dimension.time`, `measure.aggregate`, `measure.ratio`, `segment.filter`, `object.report`, plus the relative-date filter value) is registered and loader-validated in all five ports, gated by 27 new conformance fixtures and the new `codegen-noop` corpus; decisions D1–D6 are settled. `metamodelVersion` reads **`1.2`** on `main` (`startOf` on relative dates; [reporting.md](../docs/features/reporting.md#compatibility) has the history). **Plan 2 lowered the view-backed report**: a report that declares a read-only `source.rdb @kind: view` becomes that view in `meta migrate` (Postgres / SQLite / D1; MySQL through `buildReportViews` + the recipe), every port's runtime reads it (six shared persistence scenarios, columns pinned by `report-shapes.json`), C# generates a keyless EF Core row and Kotlin an Exposed table object. **Plan 3 served it**: every port's generators write a read-only list route (filter, sort and paging on the derived fields, `POST` answers 405, no `/{id}`), gated by the api-contract `report/` sub-corpus, with a docs page for each served report and, in TypeScript, the list hook. **Plan 4 added the Cube exporter**: the TypeScript reference generator `cube-model` writes the vocabulary as Cube data-model files (a cube per entity, joins, dimensions, measures, segments and a rollup per served report), gated by the 44-case `fixtures/cube-model/` corpus and a `cube` lane that loads the output into a real Cube and compares each report's Cube query with its view. **The zero-rows / measure-defaults build** (`2026-10-09-fr-044-zero-rows-and-measure-defaults.md`, #415) added `@spine` (rows from a dimension's entity) and an integer `@default` on a measure, in all five ports, and the exporter maps both: a `@spine` report is a Cube view over a scoped facts cube, a defaulted measure a `COALESCE`. **Still to come:** Plan 5, the `reporting` library; the dbt MetricFlow exporter, built on first adopter demand (D5). A query-time engine remains parked with its re-entry trigger. Feature docs: `docs/features/reporting.md`, `docs/features/cube-export.md`. Design: `docs/superpowers/specs/2026-10-02-fr-044-core-reporting-design.md` | 1.1 | [#391](https://github.com/metaobjectsdev/metaobjects/issues/391) |

_(FR-001 was the original metamodel foundation — pre-dates the FR-numbered tracking.)_
_(FR-032 was developed under the working number "FR-026" — see commit history; renumbered to avoid the FR-026=Forms collision. Design: `docs/superpowers/specs/2026-06-13-fr-032-canonical-fqn-refs-design.md`, ADR-0032.)_

### Shipped

#### 1.0 / 8.0 — the stable release (2026-09-09)

- **The cut.** npm / PyPI / NuGet to `1.0.0`, Maven Central to `8.0.0` — the decoupled-major
  scheme of ADR-0035 §2 (the JVM major is permanently npm major + 7; Maven cannot move
  backwards). `metamodelVersion` is **frozen at `1.0`**. The two axes stay separate
  (ADR-0035 Amendment 2): the package number promises the SOFTWARE surface, `metamodelVersion`
  the METADATA contract, and since `^1.0.0` accepts a MINOR, **a release that moves
  `metamodelVersion` must say so in the CHANGELOG.** Per-release detail is `CHANGELOG.md`;
  what 1.0 does and does not promise is [`docs/compatibility-policy.md`](../docs/compatibility-policy.md);
  upgrading is [`docs/features/migrations/0.x-to-1.0.md`](../docs/features/migrations/0.x-to-1.0.md).

- **How it was gated, and what that cost.** The quiet-period criterion was **RETIRED**
  (2026-09-06) because it measured a variable the maintainer sets, and it had already
  converged — `metamodelVersion` held at `0.13` across four consecutive releases before
  `0.25.0` spent the breaking slot by decision. It was replaced by G3a (scope declared),
  G3b (the compat policy's correction bar), G3c (guide + policy current at the cut) and
  **G3d — an adopter estate must run the RELEASE CANDIDATE with its drift gate ENFORCED
  before promote.** G3d is the one that paid: nine estates ran `1.0.0-rc.7`/`rc.8` under
  their own CI gates and **found five real defects**, including — twice, independently —
  `<EntityFetcherProvider value={…}>`, the prop 1.0 renamed away, shipped past both
  projects' drift gates, unit tests and builds because neither had `tsc` in its gate chain.
  That became a new `meta verify` advisory before the cut. **Do not reintroduce a waiting
  gate in any form** (ADR-0035 Amendment 3) — not a release count, not a calendar window,
  not "one more quiet cut." The checklist that tracked all of this is CLOSED:
  [`docs/1.0-readiness.md`](../docs/1.0-readiness.md), kept as history rather than a live list.

- **What the major absorbed.** G2 removed the deprecated `entityFile`/`queriesFile`/
  `routesFile`/`barrel` exports from `@metaobjectsdev/codegen-ts/generators` — scoped by
  NAME, not by path, because that subpath carries ~20 exports and only those four were
  deprecated; the owned copies written by `meta init` / `meta eject` are the path now
  (ADR-0034). (1.1 restored the four exports: import to run a generator as shipped, eject
  to change it. ADR-0034 Amendment 5.) FR-024's declared-API surface was ratified as DEFERRED rather than rushed in,
  which is what removed the last candidate for a breaking round.

- **Standing caveat on the evidence.** All nine estates are maintainer-owned, which the G3d
  ruling recorded plainly as "closer to self-validation than to independent evidence." The
  conformance corpora gate the five ports **against each other, never against use** — every
  port can agree perfectly on a contract that is wrong in practice. Independent adoption is
  the untested axis, and it is tracked below as work outside this repo.

#### Website self-updating codegen — the site publishes generated output, gated (2026-08-29 → 2026-09-09)

- **Complete and deployed** — metaobjects.dev serves 1.0.0 / 8.0.0 with no hand-maintained
  version byte. (Verified from the site repo's history and the live deploy, not from the
  plan's checkboxes: those were never maintained past task 2, so this roadmap entry is the
  record of what landed.) Every code block on the site was once hand-transcribed HTML
  that nothing checked, while the page claimed the blocks were "real `meta gen` output,
  conformance-gated". Three jobs, one transport: **B** example snippets (the one that had
  actually been wrong), **A** the version payload (31 refs hand-edited every release), **C**
  the `llms` mirrors (a manual copy). Design + plan:
  [`2026-08-29-website-self-updating-codegen-design.md`](../docs/superpowers/specs/2026-08-29-website-self-updating-codegen-design.md),
  [`…-codegen.md`](../docs/superpowers/plans/2026-08-29-website-self-updating-codegen.md).

- **What the release owes the site is now a PUSH, not an edit.** A showcase corpus generated
  by all five ports plus SQL; marker extraction and a committed-excerpt subsequence gate;
  live CLI transcript capture; the payload builder with four build gates (subsequence,
  drift-fixture-still-fails, requirements-resolve, no-home-path); `gate_site_payload` in the
  `gates` lane plus a release preflight; `data-snippet` placeholders and deploy-time
  injection; `data-registry` coordinate injection; the `llms`/`assess` mirrors copied at
  deploy rather than maintained twice; and the `/reference` restructure. Fix them in THIS
  repo — the site's copies are gitignored there.

- **The cross-repo check is deliberately ASYMMETRIC.** A placeholder with no payload entry
  hard-fails the deploy (it would ship a visibly empty block); a payload entry no page
  references only warns, because a bidirectional check at deploy would fail every unrelated
  site edit from the moment a placeholder lands until the next release. The bijection belongs
  in this repo's release preflight, which may reach the network; `ci-local.sh`'s gates lane
  stays offline-safe.

- **The deploy pin is selected by an intrinsic property, never a version prefix.** It walks
  the release tags newest-first and takes the one whose `cli/package.json` version EQUALS the
  tag — because the legacy JVM-only `v7.x` tags outrank everything under `sort -V`, and
  because the `v0.*` filter that used to encode "the npm line" silently kept serving `0.25.0`
  after the 1.0 cut with every step green. A prefix match does not fail when it goes stale;
  it selects a stale answer. The same defect was later found and fixed in
  `scripts/finish-release.mjs`, the gate that mirrors this selector.

#### Capability requirements (2026-08-12, unreleased)

- **`requirement.functional` / `requirement.architectural`** — capabilities as registered
  metamodel vocabulary in all five ports. Opt-in by declaration: a model with no
  `requirement.*` nodes gets no diagnostics and no generated output (since ADR-0057
  Amendment 1, 2026-12-05, one with writable entities gets a never-failing advisory). Loader owns the
  `@status` enum and required attrs; `meta verify` (TS CLI) owns `@implementedBy` /
  `@verifiedBy` resolution, whose severity depends on `@status` — a dangling reference is an
  error on `live` and *expected* on `abandoned`. Justified by resurrection, not duplication:
  model-only runs proposed reviving a deliberately-retired capability 24 times out of 24.
  Docs: [`docs/features/requirements.md`](../docs/features/requirements.md), full reference
  [`spec/capability-ledger.md`](capability-ledger.md).
  Related: [ADR-0050](decisions/ADR-0050-own-vs-projected-attributes.md) (own vs projected
  attributes) and [ADR-0051](decisions/ADR-0051-extension-is-registration.md) (extension is
  registration), both surfaced by building it.

#### Codegen authoring paths — SP-3 (2026-08-31, unreleased)

- **The shipped agent context taught ONE way to author a generator; there are two, and on
  two ports only one exists.** A generator can be **programmatic** (a `Generator` in the
  port's language) or **declarative** (a Mustache template plus `scope` + `outputPattern`,
  rendered against the neutral byte-gated data dict). Availability is per-port and is the
  fact that changes what an agent should plan: **TypeScript and the JVM have both**
  (TS scaffold-and-own + `meta eject`; the JVM loads a consumer class from the project
  classpath via `<classname>`), while **C# and Python have closed generator registries, so
  the declarative `--template-spec` is their only authoring path.** The old text told those
  two ports' adopters to implement a generator interface "and register it with the build
  tool" — impossible there — and then closed the search.
- **The rule was propagated, not invented.** `docs/features/codegen-concepts.md` §3 already
  carried the tradeoff (template when the output SHAPE is what you are iterating on or you
  want one output across languages; code when the logic is gnarly or the run is hot);
  nothing in `agent-context/` linked to it, and the declarative path's whole footprint
  across every shipped skill was two passing table cells.
- **The JVM `TemplateScopeGenerator`** shipped in SP-1b for Java *and* Kotlin and was
  documented in no port page — now in `docs/ports/java.md` (with a requiredness-per-arg
  table checked against the source) and `docs/ports/kotlin.md`.
- **TypeScript's invocation is the config, and there is deliberately no flag.** RULED after
  a two-arm adjudication: `templateGenerator()` in `metaobjects.config.ts`'s `generators`,
  or `templateSpecToGenerators(parseTemplateSpec(...))` to reuse a spec authored for
  C#/Python. Reasons: SP-1 §4 already made registration per-port; `verify --codegen` re-runs
  the *config's* generator list, so a flag-supplied generator's output would be convicted as
  drift (and the jurisdiction guard does not rescue it — `meta gen` recorded its hashes);
  [ADR-0035](decisions/ADR-0035-one-zero-stability-commitment-and-version-unification.md)
  freezes documented CLI flags at 1.0 while adding one later stays additive; and a TS-only
  config key would break the shipped claim that the Python config vocabulary is identical.
  The cross-port conformance runner itself drives exactly the documented path.
- **Portability is ONE-WAY** and now says so: TS additionally accepts a `target` field the
  two CLI ports reject, so a spec written on C#/Python always runs on TS, not the reverse.
- Stale pointers fixed: `codegen-data-shapes.md` and the codegen skill's TS reference both
  sent template authors at `@metaobjectsdev/codegen-ts/generators`, removed at the 1.0 cut.
- **SP-2 (native-generator registration parity for C#/Python) stays unscheduled and was
  never a prerequisite** — SP-3 exists partly to document SP-2's absence honestly. If SP-2
  lands, the C#/Python answer gains a second option rather than changing.
  Designed in `docs/superpowers/specs/2026-06-28-mustache-codegen-parity-design.md`
  (SP-1 §2, §6).

- **The gap SP-3 found is fixed, not just tracked** — `--template-spec` was wired into
  `gen` and nowhere else, so `verify --codegen` regenerated a DIFFERENT generator list and
  failed the project for the difference, with a remedy that loops. SP-1 §4 had specified
  auto-discovery (*"a conventional default the port auto-discovers and the flag
  overriding"*, read by **both** verbs) and it was never built. Both ports now resolve the
  spec through one shared helper: flag wins, else `<projectRoot>/template-spec.json`,
  anchored on the metadata dir's parent — the same anchor `.gen-state/` already uses. A
  flag on `verify` was rejected: it would need repeating at every CI call site, and one
  forgotten reproduces the bug. Python additionally compared only `*.py`, so a **deleted**
  and a **corrupted** template file both reported *"in sync"*; broadening that required
  importing the `0.24.3` jurisdiction rule (`outDir` is a directory, not a namespace we
  own) or it would have re-created the bug it fixes. Python's config mode also accepted
  `--template-spec` and silently ignored it; it now refuses with the working form.
  **Still open:** C#'s `CodegenDrift` has no jurisdiction guard, so it convicts files it
  never wrote — the pre-`0.24.3` behaviour, not introduced by this work, and a change that
  would alter `verify`'s verdict for every existing C# adopter.

#### Foundation

- **H1 — Polyglot monorepo migration** (2026-05-14)
  TS code consolidated under `server/typescript/`; package names normalized to `@metaobjectsdev/*`; CLI binary renamed to `meta`; config file `metaobjects.config.ts`; tool-state dir `.metaobjects/`.
- **H2 — Shared conformance fixtures** (2026-05-15)
  Fixtures extracted into `fixtures/conformance/`; per-port conformance runners; canonical serializer (fused-key form); format documented in `spec/conformance-tests.md`.
- **H7 — npm publish: first public release** (2026-05-23)
  All publish-candidate `@metaobjectsdev/*` packages published to npm at `0.5.0` then `0.6.0` (`latest`). The JS/TS workspace root was hoisted to the repo root so `workspace:*` resolves uniformly across the server + client package trees at publish time.
- **H8 — First TS consumer on published packages** (2026-05-23)
  A real TS consumer migrated off `link:` filesystem deps onto the published packages and builds clean end-to-end — validating the published dist, `.d.ts` types, and runtime imports through a real pnpm install.

#### Per-port ports + codegen layers

- **TypeScript** — `@metaobjectsdev/metadata` + `codegen-ts` (Vite-style plugins) + `runtime-ts` + `migrate-ts` + the universal web client packages (`runtime-web`, `react`, `tanstack`). The reference port for everything cross-language.
- **C# full-stack target** — `MetaObjects` (loader + canonical serializer + conformance) + `MetaObjects.Render` (Mustache + payload-VO codegen + `verify`) + `MetaObjects.Codegen` (EF Core entities + `AppDbContext`/owned-types via `OwnsOne` + CRUD minimal-API routes). Schema migrations are TS-owned (ADR-0015) — the C# migrate engine and its `--from-db` CLI surface were removed; the `dotnet meta` CLI is `gen`/`verify` only.
- **Java port** — `metadata` + `omdb` + `om` + `dynamic` + `core-spring` + `metadata-ktx` (Kotlin facade) + `codegen-spring` (Spring REST controllers + DTOs + repos + filter allowlists) + `codegen-plantuml` + `codegen-base` + `render` + `maven-plugin` (`metaobjects:generate` / `:verify` / `:editor`; schema migrations are owned by the TS toolchain — the Java diff-and-converge engine and the live-DB-drift mode of `verify` were removed).
- **Kotlin** — `codegen-kotlin` (laid out by `KotlinWriter`, ADR-0063, on the JVM): entity + Exposed table + Spring controller + Spring config + payload + relations + filter allowlist + validator + stored-proc + output-parser generators; `integration-tests-kotlin` runs the persistence-conformance corpus through Exposed against Testcontainers Postgres.
- **Python port** — `metaobjects` (metadata loader + canonical serializer + conformance) + `ObjectManager` runtime + render (Mustache) + codegen (Pydantic + FastAPI, output parsers). The `migrate` module was removed when schema consolidated onto the TS toolchain (ADR-0015).

#### Cross-port conformance corpora (every port runs the shared corpus)

- **Metamodel conformance** — `fixtures/conformance/` (270 fixtures + CAPABILITIES + ERROR-CODES manifests). TS / C# / Java / Python all green; Kotlin inherits via `metadata-ktx`. Per-corpus counts: `docs/CONFORMANCE.md`.
- **Render conformance** — `fixtures/render-conformance/`. TS / C# / Java / Kotlin / Python byte-identical.
- **Persistence conformance** — `fixtures/persistence-conformance/` (24 query + 6 migration scenarios). Every port runs the **query** scenarios against Testcontainers Postgres, each provisioning its test DB from the committed, TS-produced `canonical/schema.postgres.sql` (Derby was dropped for the cross-port query corpus, ADR-0015). The **migration** scenarios are TS-only, since TS owns schema.
- **API-contract conformance** — `fixtures/api-contract-conformance/` (26 core + tph/m2m/jsonb/write-through sub-corpora). All five ports run it in BOTH lanes — a hand-rolled reference server and the port's own GENERATED API artifact booted over HTTP.
- **Extract conformance** — `fixtures/extract-conformance/` (33 dirty-input cases, incl. `default-scalar-int` + `array-of-enum`). TS / C# / Java / Python all green; Kotlin reuses the shared JVM engine.
- **Output-prompt conformance** — `fixtures/output-prompt-conformance/` (12 cases × 3 `@promptStyle` styles). Pins the FR-010 output-format prompt fragment byte-identically across all 5 ports (zero-drift, no ledger) + a render→extract round-trip skew guard. Fragments expand **nested objects + arrays-of-objects + scalar arrays** (FR-012). TS pilot; C# / Java / Python reproduce the bytes natively; Kotlin drives the shared JVM engine. Backlog item R13. (Also added three `fixtures/conformance/error-enum-*` negative fixtures pinning FR-011 enum-coercion attr-validation — `@coerceDefault`/`@default` membership + `@normalize` mode — across the 4 loader ports.)
- **Object-model conformance** — `fixtures/object-model-conformance/` (7 scenarios). Pins the cross-port runtime object model: `newInstance` factory (map-backed `ValueObject` default, or a self-registered code-generated type), instance→MetaObject back-reference (`MetaObjectAware`), nested-object + array-of-objects field IO, overflow, and the codegen'd-or-not invariant. All 5 ports 7/7 (Java reference + reconcile; Kotlin over the JVM model; TS/Python/C# native, reflection-free). ADR-0017. (Phase A; metadata-driven extract + generalized `@default` build on it next.)
- **YAML / verify** corpora — green across the ports that ship those layers.

#### Key cross-language features

- **Source v2 paradigm** — `source.rdb` + `@kind: table|view|materializedView|storedProc|tableFunction`; multi-source via `@role`. ADR-0007.
- **FR-003 — Java RDB persistence & projections** (Plans 1/2/3/4a + Plan 4): port of `dynamic`/`om`/`omdb` onto current core; build-time FQN-keyed binding registry + typed jsonb value-objects + Spring-tx connection; `source.*`+`origin.*` metamodel registered in Java; OMDB engine-debt remediation (atomic mapping cache, JDBC codec registry per ADR-0002, `inTransaction` template). The diff-and-converge schema-migration engine that originally shipped under FR-003 (`SchemaMigrationEngine` + introspector + emitter + the `meta:migrate` goal) was **removed** when schema migrations consolidated onto the TS toolchain (`@metaobjectsdev/cli migrate`); the Java port retains runtime persistence only — per ADR-0015 Decision 2 the dev/test runtime auto-create path (`MetaClassDBValidatorService` + the drivers' DDL) was removed too, so OMDB is pure data-access.
- **FR5 family — actionable loader errors** (a/b/c/d/e + WARN envelope-shape). ADR-0009.
  - FR5a: source-on-node + envelope-shaped errors (`format` ∈ `json|yaml|merged|resolved|database|code`)
  - FR5b: YAML source positions on yaml-input envelopes
  - FR5c: multi-file merge attribution (`MergedSource` + `contributors[]` + `ERR_MERGE_CONFLICT` + `WARN_DUPLICATE_DECLARATION`)
  - FR5d: reference-resolution errors (`format: "resolved"` + `referrer` + `target`)
  - FR5e: database-source envelope schema reserved + per-port shape tests + design questions resolved. Real DB-source loader is a future FR.
  - WARN envelope-shape assertion finalized across all 4 ports.
- **FR-006 — `template.output` parser-on-receipt codegen.** ADR-0010. Shipped in all 5 ports (TS / C# / Java / Python / Kotlin); `meta verify` extended to cover output drift.
- **FR-010 — output-format prompt fragment + tolerant `extract` parser.** Shipped in all 5 ports. One `template.output` drives three artifacts: a comment-free output-format prompt fragment (3 styles × json/xml via `@promptStyle`), a tolerant `extractLenient()` (8-stage, never-throws, returns an all-nullable mirror of the payload) that complements FR-006's strict parser, and the `@example`/`@instruction`/`@enumAlias`/`@enumDoc` field-teaching attrs. Pinned by the shared `fixtures/extract-conformance/` corpus; tolerance is at classification + canonical value (not byte-identity). (Originally named `recover`; cross-port-renamed to `extract` pre-GA — #87.) Designed in `docs/superpowers/specs/2026-05-29-fr-010-output-format-prompt-and-tolerant-parsing-design.md`.
- **FR-011 — extract hardening (enum coercion + nested-object extraction).** Shipped in all 5 ports (TS pilot → C# / Java / Kotlin / Python). Hardens FR-010's `extractLenient()` in place: an enum coercion pipeline (exact → `@normalize` `none|collapse|strip` → `@enumAlias` → `@coerceDefault` → MALFORMED), `@default` fills an absent enum (emitting the now-live `DEFAULTED` state, which satisfies `@required`), and uniform nested/embedded-object recovery via dotted child paths (`meta.score`, `items[i].label`) across JSON + XML (the renamed `extract` engine). Normalization is ASCII-only (manual case-fold, byte-identical cross-port); `@normalize`/`@coerceDefault`/`@default` are member-validated on `field.enum` at load time, with an object-level `@normalize` default. Fuzzy matching deferred (reserved pipeline slot). Corpus expanded 10 → 20 cases. Designed in `docs/superpowers/specs/2026-05-30-fr-011-recover-hardening-design.md`.
- **FR-012 — nested-object prompt expansion.** Shipped in all 5 ports (TS pilot → Java / C# / Python; Kotlin inherits the shared JVM engine). The FR-010 output-format prompt renderer now recurses into nested `OBJECT` fields, arrays-of-objects, and scalar arrays (instead of a flat `{name}` placeholder) across all 3 styles (guide/inline/exampleOnly) × json/xml, with an identity-based cycle guard + `MAX_NEST_DEPTH`. Closes the FR-010 request/response asymmetry (`extract` already handled nesting). Output-prompt-conformance corpus 10 → 12 cases (added `json-deep-nest` + `json-array-of-objects`; `json-nested`/`xml-nested` now round-trip). Designed in `docs/superpowers/specs/2026-05-30-fr-012-nested-object-prompt-expansion-design.md`.
- **Cross-port runtime object model (Phase A).** `MetaObject.newInstance()` factory → a map-backed `ValueObject` default or a self-registered code-generated type, with an instance→MetaObject back-reference (`MetaObjectAware`), a self-registering FQN→constructor `ObjectClassRegistry`, and a field get/set-by-name SPI — all reflection-free (the ValueObject path resolves no native class; typed binding is generated self-registration, never `Class.forName`/`Type.GetType`/`reflect-metadata`/`importlib`). Brought Java's runtime object model to TS/Python/C# (Kotlin reuses the JVM model). Pinned by `object-model-conformance` (7 scenarios, all 5 ports). ADR-0017.
- **Metadata-driven extract (Phase B).** Runtime `extract(MetaObject, text) → ExtractionResult<Object>` assembles a typed object graph (nested objects + arrays-of-objects) via the Phase A model — never-throws, opt-in `orThrow()`, cycle/depth guard. Adds **array-of-enum** per-element coercion and generalizes **`@default`** to all field types (engine fill → DEFAULTED + per-type load validation in all 4 loader ports; Java legacy `setDefaultValues`/`getDefaultValue` unified). Each port's **codegen `extractLenient()` delegates** to the runtime (codegen-wrapping-runtime), closing the nested-object/array codegen gap ("Plan 2.1") while keeping a self-contained scalar/enum baked `extractLenient()` for back-compat. All 5 ports; extract-conformance byte-green. (Originally named `recover`; cross-port-renamed to `extract` pre-GA — `extract` is the industry-standard term and avoids colliding with the retry-loop sense of "recovery" — #87.) Designed in `docs/superpowers/specs/2026-05-30-recover-codegen-nested-design.md`.
- **Prompt-construction pillar — per-port building blocks complete.** Render (Mustache) + payload-VO codegen + `verify` (FR-004), the output parser (FR-006), and the output-format prompt + extract (FR-010) all ship in all 5 ports. The library-side primitives of the fourth pillar are delivered; what remains is MCP exposure (see Planned).
- **Java flavored object + extractor codegen** (shipped 2026-05-31, **Java only**). Direct (code-as-code, no templates) generation of objects that carry their `MetaObject` and extract a typed graph (nested + arrays-of-objects), in two selectable flavors via a `flavor` generator option: `pojoAware` (`extends PojoObject`) and `valueObject` (`extends ValueObject`, perf-tuned cached per-field value-holder accessors), plus a self-registering `ObjectClassBindingProvider` and a `<Name>Extractor` wrapping the Phase-B runtime extract. Reuses the legacy direct object-codegen framework byte-unchanged (extends via hooks; downstream-extensible `protected` seams + `createWriter` factory). Compile-and-run gated per flavor + Extractor + a downstream-customization proof. Other ports frozen until Java is correct; designed in `docs/superpowers/specs/2026-05-31-java-flavored-object-codegen-design.md`.
- **Cross-port `<Name>Extractor` codegen** (shipped 2026-05-31, TS / Python / C# / Kotlin — capability parity with Java). A generated `<Name>Extractor` per `template.output` adds a **strict `extract` tier** over the existing lenient tier: `extract` returns the port's **idiomatic strict typed payload** (TS inferred type, Python Pydantic model, C# `record`, Kotlin `data class`) and throws on lost-required; `extractLenient` (never-throws, all-nullable mirror) is re-exposed. It reuses each port's existing nested-capable runtime-delegating lenient extract and a generated recursive mirror→strict mapper (nested objects + arrays-of-objects, one-shot construct), with **no registry / binding / factory** (codegen knows the type graph statically) and **no new flavored object-class generation** (constructs each port's existing idiomatic types). Compile-and-run gated per port (incl. non-string scalar arrays). Surfaced + fixed a latent cross-port scalar-array extract bug (JVM `DataConverter` array conversions were dead/throwing; the JVM/C# lenient extract emitted scalar arrays as non-arrays). **Idiom divergence (intentional):** TS/Python honor `@required` optionality in the strict payload; C#/Kotlin payloads are all-`required` (no optional-absent modeling) — extract works into each port's existing payload shape. The cross-port `recover → extract` rename (#87) then swept all 5 ports together. Designed in `docs/superpowers/specs/2026-05-31-cross-port-extractor-codegen-design.md`.
- **Typed enums in payload VOs** (shipped 2026-05-31, all 5 ports). The strict `extract<Name>` payload types a `field.enum` (and enum arrays) with a **value-constrained, idiomatic** type instead of the prior inconsistent `unknown`/`str`/`object`/`String`: TS string-literal union, Python `Literal[...]`, C# nested `enum`, Kotlin `enum class`, Java generated `enum`. The extract mapper coerces the engine-validated mirror string to the typed value — identity for TS (cast `as <Union>`, gated by `tsc --strict`) / Python (`Literal`, Pydantic runtime-validated); `Enum.Parse`/`valueOf` for C#/Java/Kotlin (the call IS the bridge; gated by Roslyn/javac/kotlin-compile-testing). Reuses each port's established entity enum-type emitter + the shared `<Super>`/`<Owner><Field>` naming + dedup (two fields extending one abstract `field.enum` → one generated type, proven per port). The lenient mirror stays raw string (Java has no separate mirror — its single typed payload record is shared by parse/extract/extractLenient with null-safe `valueOf`, a documented idiomatic divergence; never-throws preserved because the engine yields a valid member or null). Engine + `fixtures/extract-conformance/` unchanged (codegen-typing only). Surfaced + fixed the enum-array "check-enum-before-isArray" lenient-mirror collapse bug in TS/Python/C#. Follow-up: super-resolution naming diverges only for 2+ level abstract-enum chains (immediate-super TS/C#/Python vs root-super JVM — pre-existing in the entity emitters, latent). Designed in `docs/superpowers/specs/2026-05-31-typed-enums-payload-design.md`.
- **`template.output` render-helper codegen** (phase 1 shipped 2026-06-01, TS + Java; C#/Python/Kotlin = phase 2). `template.output` gains `@kind` (`document` default | `email`); a new per-port generator emits a typed render helper wrapping the existing shared `render()` engine — `render<Name>(payload, provider): string` for a document (renders `@textRef` in `@format`), `render<Name>(payload, provider): EmailDocument {subject, htmlBody, textBody?}` for an email (renders `@subjectRef`/`@htmlBodyRef`/`@textBodyRef`). The **build-time mustache↔VO drift gate** is the headline: the generator resolves each referenced in-repo `.mustache` and runs the existing `verify()` at codegen, FAILING the build when a `{{field}}` isn't on the payload VO (runtime check stays too). Replaces hand-written `render({ref, payload, format, provider, verify})` boilerplate (the email-rendering hack). Reuses `render()`/`verify()`/the filesystem provider/the payload field-tree walk + `EmailDocument` — engine + render-conformance UNCHANGED (codegen + small metamodel only). Shared `fixtures/template-output-render-conformance/` (document + email + drift) pins identical TS/Java output. (The recollected `template.document` metatype never existed — this is `template.output` + codegen.) Designed in `docs/superpowers/specs/2026-06-01-template-output-render-helper-design.md`.
- **Cross-port `templateGenerator()`** (shipped 2026-05-28). TS reference + Python / C# / Java factories; 3/3 conformance fixtures byte-equivalent. Java ships lightweight types under `com.metaobjects.render.templategen` (its legacy `Generator` interface was incompatible). See `design-docs/2026-05-28-cross-port-template-generator.md`.
- **SP-1b — JVM declarative Mustache template generator** (shipped 2026-06-28, Java + Kotlin). Wires the cross-port template generator into the JVM as a Maven-wirable `TemplateScopeGenerator` (`com.metaobjects.generator.template`, in `codegen-base`) over the byte-equivalent render engine — closing the prior "Maven-plugin integration is a follow-up" gap. Implements the three named scope walks (`perEntity`/`perPackage`/`perModel`), the neutral structural data dict, and the output-pattern grammar (`{name}`/`{Name}`/`{package}`), all gated byte-identical for both Java and Kotlin against the shared `fixtures/template-codegen-conformance/` corpus (the same corpus the TS port passes). **Kotlin gains a template generator for the first time** (reuses the shared JVM engine — no KotlinPoet). Part of the SP-1 codegen authoring-parity program; designed in `docs/superpowers/specs/2026-06-28-mustache-codegen-parity-design.md`.
- **SP-1d — C# declarative Mustache template generator** (shipped 2026-06-28). The **last of the four SP-1 ports** — all changes under `server/csharp/`. Brings the declarative template generator (scope `perEntity`/`perPackage`/`perModel` + `outputPattern`, no walk code) to C# in `MetaObjects.Codegen.TemplateCodegen` (`OutputPattern.Expand`, the `TemplateData` neutral data dict, `ScopeWalk.ForScope`, `TemplateSpec.Parse`/`ToGenerators`), and exposes it via a `--template-spec <json>` (+ `--template-root <dir>`) JSON surface on `dotnet meta gen` — turning the previously no-op `templateGenerator()` registry primitive into a real consumer-usable generator. A `target` field is rejected (C# has no output-target concept, same decision as Python), and a bad template ref / wrong `--template-root` yields a clean error not a stack trace. Gated byte-identical against the SAME `fixtures/template-codegen-conformance/` corpus the TS + JVM + Python ports pass — all four ports now produce identical output. Part of the SP-1 codegen authoring-parity program; designed in `docs/superpowers/specs/2026-06-28-mustache-codegen-parity-design.md`.
- **OMDB Spring Boot 3 starter** (shipped 2026-05-30). Autoconfiguration wires a `DataSource` → `ObjectManagerDB` with Spring-tx; closes the OMDB-modernization open question (jOOQ migration ruled out as a non-goal).
- **FR-008/FR-009 — Cross-port REST API contract + 10 filter operators.** Shipped in all 5 ports.
- **FR-018 — Many-to-many relationships.** Shipped in all 5 ports. Slim vocabulary (`@through`/`@sourceRefField`/`@symmetric`, with `@joinEntity`/`@joinFields` removed; FK fields derived from the junction's `identity.reference` SSOT) + a generic runtime M:N resolver (TS / Java / Kotlin / Python / C#) + codegen (entity navigation + idiomatic ORM wiring [Drizzle m2m / EF Core `UsingEntity` / Spring repo+JPA / Exposed / Pydantic+route as the SQLAlchemy-secondary equivalent]) + REST traversal (`GET /<source-plural>/{id}/<relation>`) + Tier-2 docs. Gated by the shared api-contract m2m corpus in both lanes (reference-server + generated-artifact-over-HTTP) + persistence-conformance, across hetero / directed-self-join / symmetric modes. Remaining: a typed TanStack M:N client hook (client-ergonomics follow-up). Designed in `docs/superpowers/specs/2026-06-02-fr-018-many-to-many-relationship-design.md`.
- **SP-G — registry-conformance gate.** Shipped in all 5 ports (TS / C# / Java / Kotlin / Python, live + green). A structural enforcer of the "metamodel subtype vocabularies must be identical across languages" contract: each port emits its registry as a canonical, fully-sorted, byte-stable JSON manifest matched to the single committed `fixtures/registry-conformance/expected-registry.json`. Reconciled the Java/Kotlin registries at source (the JVM runners compose from the defined metamodel provider set so codegen/om SPI doesn't pollute the measured vocabulary). Plus an untested-vocabulary coverage report (`coverage-report.json`) surfacing every registered `(type, subType)`/attr no fixture exercises. See `fixtures/registry-conformance/README.md`.
- **SP-H — field-subtype end-to-end hardening + write-path conformance.** Shipped in all 5 ports. Every concrete `field.*` subtype now write+read round-trips through each port's runtime/ORM, gated cross-port: the persistence corpus gained an `op: roundtrip` scenario type (INSERT via the port's write codec, NOT raw SQL → read-back → assert wire-normalized value) whose `AllTypes` entity carries one field of every persistable subtype against Testcontainers PG — the structural complement to SP-G (which gated vocabulary). Cut `field.byte`/`field.short`/`field.class` as non-functional registration-only stubs; reconciled uuid/currency filter-op bands cross-port + a loader guard for `@filterable`-without-op-band; Java write-codecs (timestamp/currency/enum/native-uuid/time) + Spring `field.time` arm; TS decimal string-exact dataType; Kotlin runs the shared metamodel corpus + a mapper-`else` negative test; bare `field.object` rejected at load (ADR-0013). The write-gate surfaced + drove latent breakage "all corpora green" had masked (TS enum-CHECK, Java timestamp/native-uuid/time/jsonb writes, Kotlin LocalTime-write, C# read-back-caching, the filter-op divergences). Designed in `docs/superpowers/specs/2026-06-03-sp-h-field-subtype-hardening-design.md`.
- **Per-target output directories (TS codegen).** Each generator routes to a named output target (`{ outDir, importBase?, outputLayout?, dbImport? }`).
- **0.6.x → 0.7.0 consumer-friction batch.** Stock `promptRender()` generator; `db`-parameter generated repo helpers (ADR-0008); Cloudflare Workers deploy recipe; CHANGELOG.md backfill + camelCase ↔ snake_case docs. (Shipped; long since superseded — the current published line is npm / PyPI / NuGet `0.20.15` and Maven Central `7.20.15`.)

### Active

- **AI LLM-call trace persistence — cross-port rollout.** A metaobjects-native typed-trace store: each LLM call is persisted in the adopter's own DB with request/response as **typed value objects** (the same payload projection the prompt pillar declares + drift-checks), the one thing blob-only observability tools (Langfuse/Helicone/OTel) structurally can't do. **Scope locked by [ADR-0024](decisions/ADR-0024-ai-trace-scope-and-llm-caller-boundary.md):** MetaObjects owns the typed trace + recorder seam + the vendor-NEUTRAL call glue; the provider call + pricing are **bring-your-own** (plug the stack's LLM library — Vercel AI SDK / LiteLLM / Spring AI — behind the one-method `LlmClient`). **Shipped in TypeScript** (the reference port): shipped `library/ai/llm-call.yaml` (`LlmCallBase`) + opt-in `libraries` loader; the recorder (`recordLlmCall`, never-throws, redaction seam) + `buildLlmCallRow` whose key set is gated == `LlmCallBase`'s fields; `deriveTraceFields` (typed `voRequest`/`voResponse` jsonb columns derived from a nested `template.prompt`'s `@payloadRef`/`@responseRef`); generated `record<Entity>`/`call<Entity>` (extract + persist base + typed in one row); the `LlmClient` seam and `runLlmCall` (shipped as `@metaobjectsdev/ai-runtime` through 1.2; since 1.3.0 written into the project as `llm-call.ts` by the `trace-helper` generator, ADR-0024 Amendment 2, with `callLlm`, `CompositeRecorder` and the Langfuse/OTel recorders kept as reference source); shared-table STI (`@discriminator`/`@discriminatorValue`, reuses FR-017 TPH). **Cross-port (P3) in progress, JVM first:** the Java metamodel slice shipped (`@responseRef` on `template.prompt` + `template.*` admitted as `object.entity` children + a `TS_PILOT_VOCAB` registry-manifest exclusion; `ai-trace-prompt-nested` + `ai-trace-sti` un-ledgered in Java). Remaining: the Java recording half (OMDB recorder + the `deriveTraceFields` loader pre-pass + `record<Entity>` Spring codegen + a persistence round-trip), then Python → C# → Kotlin, then the **atomic carve-out close** (register `@responseRef` in every port + remove `TsPilotVocab` from all ports + add it to `expected-registry.json`). Phased plan: `docs/superpowers/plans/2026-06-06-ai-trace-descope-and-cross-port.md`.

### Planned

- **#195 follow-ups — projection read-model origins.** The four capabilities (`origin.aggregate @agg:any|all|collect`, `origin.computed @expr`, `origin.first`) shipped (validate + type in all 5 ports; TS `meta migrate` view synthesis; see `CHANGELOG.md` [Unreleased] + `docs/superpowers/specs/2026-07-15-issue-195-projection-readmodel-origins-design.md`). Remaining as fast-follows: (a) the **"not-migrate-managed" escape valve** — now tracked as **#208** in the projection/view-materialization epic below (an `@sqlView`-style attribute carrying hand-written view DDL PLUS a distinct "managed elsewhere" marker, generalizing to **any** DB object, so a genuinely-irreducible view no longer aborts the whole `meta migrate` run); (b) a **`collect` native-array persistence roundtrip** gate (Postgres `text[]` vs SQLite `json_group_array` → same wire) in `fixtures/persistence-conformance/`. The TS-side real-engine value gate now EXISTS (`integration-tests/test/view-lifecycle-{pg,sqlite}.test.ts` value-probe all four #195 origin kinds — any/all/collect/computed/first — incl. the empty-set pins `any=false`/`all=true`/`collect=[]`/`first=null` on real PG *and* real SQLite). The remaining work is the CROSS-PORT persistence-conformance scenario (a projection with a `collect` array column read by all 5 ports' runtimes), which is blocked on per-port native-array read support: **TS + Python already read a `text[]` → JSON array** (native driver decode + a list branch in each normalizer); **C#** needs an array/`IEnumerable` case in `MetaObjects.Conformance` `Normalization.NormalizeValue` (emit a `JsonArray`) + a generated/mapped `ProgramInsights` EF entity; **Java** needs an OMDB JDBC array-read codec (`java.sql.Array` → `List`) for `field.string @isArray` (its `Normalization` already has a `List` branch, but `JdbcCodecs` never produces a `List`); **Kotlin** needs a `ProgramInsightsView` Exposed table with a native-array column type registered in `QueryScenarioRunner.tableFor` (+ its `DEFERRED_SCENARIOS` skip valve in the interim). Note the ports pure-glob-discover `queries/*.yaml` (Java/Python/C# have no skip mechanism), so the scenario cannot land until C#/Java array reads exist. `normalization.md` will gain the "SQL array → JSON array (empty `{}`→`[]`, NULL→`null`)" contract when it lands. (c) **#204 — SHIPPED** (`codegen-ts` `projection-decl` now carries a projection field's `isArray`/`storage:jsonb` through `extends` into both the Drizzle view column and the Zod read schema, so `collect → T[]` types correctly; TS-only, pending the next npm release). `origin.computed`'s expression grammar is designed so **#159**'s arithmetic / `case` / `@via`-joined refs slot in as additive node kinds.
- **Projection / view-materialization epic (#206–212).** Follow-ons from #195 + adopter feedback on migrating legacy SQL-view-heavy schemas. Grouped by effort × 1.0-timing; **Group A is TS-`meta migrate`-owned (schema is TS-only per ADR-0015 → single-port, no 5-port fan-out).**
  - **Group A — concrete, 1.0-shippable (TS migrate/codegen):**
    - **#206** — Docs on-ramp: surface **entity read-views** (FR-024 §7) as the first answer for legacy `SELECT A.*, extras` views + an entity-vs-projection decision table. Docs-only, no metamodel change. Shipped. **#213 — SHIPPED** (schema/write half): `meta migrate` now excludes derived (`origin.*`) fields from the write table DDL (new `MetaField.isDerived()`) AND emits the replica read-view (`isWriteThrough` wired into `buildProjectionViews`, entity-host mode in `extractViewSpec` — "one emitter, two hosts"); the TS write codecs (Drizzle table + Insert/Update Zod schemas) exclude them too. Gated by a real-Postgres round-trip (emit → apply → introspect → re-diff EMPTY) in `view-lifecycle-pg`. Was a real correctness bug (silent wrong-table + missing view). **#214 — SHIPPED (unreleased)**: the FR-024 §7 codegen **READ half** across all five ports — generated reads route to the replica view, the entity read type carries the derived fields via a by-PK re-read (read-your-writes), writes target the table and exclude derived fields. (Flattened `field.object` on a write-through entity is a tracked sub-limitation.) **A shared cross-port #214 gate SHIPPED (unreleased) — and found+fixed a real TS bug.** Building it surfaced that the TS reference port's generated REST **routes** for a write-through entity were never wired to the view: `routes-file.ts` mounted vanilla `mountCrudRoutes(table)` (no view concept), so the deployed HTTP surface returned GET/POST responses OMITTING the derived field — the read-half had shipped in `queries.ts` + the view but the routes layer was left behind. Fixed: `mountCrudRoutes` gained an optional `readView` (list/get + post-write re-read route through the view; writes stay on the table), and `routes-file.ts` passes it for write-through entities. The shared gate lives in **`fixtures/api-contract-conformance/write-through/`** (a Customer + write-through Order corpus: POST create returns the derived `customerName`, GET reads it through the replica view) and runs on **TS / C# / Kotlin** — the ports whose GENERATED artifact re-reads through the view (TS `readView`, C# EF `.ToView` read-model, Kotlin inline Exposed `OrderView`). **Java and Python are intentionally excluded** (weak signal): their generated controller delegates read-your-writes to the runtime (Python `ObjectManager`) or the consumer persistence seam (Java), which the api-contract in-memory-repo lane bypasses — so a gate there would test a hand-written seam repo, not the generated re-read. A `persistence-conformance` `op: roundtrip` gate was ruled out as the route because that corpus exercises the runtime read path, where write-through view-routing exists only in Python's `ObjectManager` (TS `runtime-ts`, Java OMDB, C# EF `FindAsync`, Kotlin/Exposed all read the write table).
    - **#209 — SHIPPED** (released in `0.17.0`): derive **INNER vs LEFT OUTER** join from reference optionality — a NOT-NULL belongs-to FK renders `INNER JOIN` (matching the hand-written view + keeping `verify --db` fingerprints aligned), a nullable belongs-to or any has-many hop stays `LEFT OUTER`, with nested-chain demotion (an INNER hop under a LEFT ancestor demotes to LEFT to avoid dropping base rows). `extract-view-spec.ts` + `view-ddl-emit.ts`, gated by `join-type-derivation.test.ts`. The optional explicit `@join: inner|left` override is not needed (the optionality-derived default is correct); defer until an adopter wants to force it.
    - **#207 — SHIPPED (unreleased)**: **View-level `@filter`** (row-scope WHERE) reusing the 5-port `attr.filter` AST, lowered to an outer `WHERE` in `emitViewDdl`. Closed the single largest functional gap for filtered views (soft-delete / status / type views). Semantic (field + op), never raw SQL. Cross-port validation (dangling + aggregate-derived); op-band / malformed-shape checks are TS-only.
    - **#208 — SHIPPED** (unreleased): **DDL-ownership escape valves** — `source.rdb` **`@sql`** (a hand-written view body migrate registers + fingerprints + drift-checks but never authors/parses, adopted via `migrate --allow adopt-view`) **+ `@unmanaged`** (skip create/drop/drift for a Flyway/hand-migration-owned view **or table**). The load-bearing piece is the **suppression rule** (classify DDL-ownership *before* `viewIsDerived`), which closes a silent-wrong-synthesis hole. Registration + 6 loader-validation rules cross-port (5 ports); migrate/verify lowering TS-only (ADR-0015). See [ADR-0043](decisions/ADR-0043-ddl-ownership-escape-valves.md) + `docs/superpowers/specs/2026-07-17-issue-208-ddl-ownership-escape-valves-design.md`. **Deferred follow-ups:** (a) **`@dependsOn` for `@sql` views** — an opaque body's `dependsOn` is derived from `extends`-anchors only, so a JOINed-but-unanchored table is not tracked for auto-recreate around a column `ALTER` (add the explicit attr when an adopter hits it); (b) the **matview managed path** (`@sql` on `@kind: materializedView` — needs `pg_matviews` introspection + COMMENT-on-matview + REFRESH); (c) **opaque-body column-name verification** (`verify` cross-checks an `@sql` view's `information_schema.columns` against the declared field set).
  - **Group B — 1.0-freeze-window vocab decision (needs an owner ruling before the freeze):**
    - **#210 — SHIPPED (unreleased, closed)** — landed 2026-08-06 in all four loaders + the codegen resolvers of all five ports, gated by seven new conformance fixtures (`error-value-origin-{aggregate,computed,collection,first}`, `template-payload-ref-sourceless-projection`, `error-template-payload-ref-sourced-projection`, `error-payload-nested-object-ref-entity`) + the `object.value`/`object.projection` `rules` strings in `expected-registry.json`; ADR-0028 amended; migration guide at `docs/features/migrations/value-assembly-origins-and-source-role-shrink.md`. Nested payload `field.object @objectRef` targets stay value-only (now loader-enforced, closing the #270-adjudicated gap). **[RULED 2026-08-05: DO IT, batched into the pre-1.0 consolidation, scope narrowed]** Retire the **assembly** origins (`aggregate`/`computed`/`collection`/`first`) on `object.value`, and widen `@payloadRef`/`@responseRef` to accept a **sourceless** `object.projection`. `origin.passthrough` **stays** — FR-015 parameter VOs are out of scope, because the loader already draws that line (FR-024 B5 in `validateOriginPaths`: a value's passthrough is *parameter lineage*, not an assembly path), and retiring it would silently drop the `ERR_PASSTHROUGH_TYPE_MISMATCH` check on proc args. The "total value purity" framing is dropped — ADR-0046's `@enforce: false` reference already made value rules conditional; the durable rule is **"passthrough on a value is lineage; assembly origins live on projections."** No new vocabulary (`origin.collection` is registered; a sourceless projection already loads), but `expected-registry.json` **does** change — `object.value`'s `rules` string said "by assembly" — so all five ports sync in lockstep. Timing: **not** during the Phase-1 window (the churn is in the payload tier, this repo's recent cross-port bug hotspot, and it would churn the very pillar the launch showcases); it rides the single ADR-0035 §3 breaking batch while 1.0 stays unscheduled. Blocked on two non-breaking preludes: **#270 — SHIPPED** (payload typing is declared-type-authoritative: the Kotlin, Python **and Java** payload emitters all derived a field's type, nullability, or nested-payload closure from its `origin.*` child — Java's `SpringPayloadGenerator` carried the identical origin dispatch, surfaced in review after the initial ruling named only Kotlin/Python — and all three now type exactly as if the origin child were absent, converging on the genuinely origin-blind TS/C# reference emitters; the `origin.collection` `@via` closure edge is deleted from the ADR-0044 name map in all three ports (gated positive + negative per port; the declared edge's target-subtype question — no loader constrains a nested `@objectRef` target's subtype today, TS/C#/Python don't filter, Kotlin/Java keep their pre-existing codegen filter as status quo — is adjudicated to #210's loader-validation ruling), and the stale CLAUDE.md open-questions pointer to the codegen-spring `KNOWN_GAPS` entry — an entry that had disappeared because Java *implemented* origin resolution, not because it was moot — is closed) and **#271 — SHIPPED** (landed in `efe12d43`: sourceless projections pinned cross-port — every fan-out proven to no-op on one — retiring #210's falsifier; #248's persistability-from-source contract now holds in all five ports). Reversal triggers: real adopters authoring assembly origins on payload VOs; #271 finding a port that needs new vocabulary for sourceless projections (ADR-0023 cost class ⇒ reopen); or 1.0 being scheduled imminently (then ship it and document the rule-of-thumb instead).
  - **Group C — post-1.0 backend generalization (design-now, build-later):**
    - **#212 — SHIPPED (unreleased, closed)** — the actionable content (the `@role` shrink to `primary | replica`) landed in all five ports + `expected-registry.json` + a new `error-source-role-reserved` conformance fixture; the ADR-0007/0028/FR-024 doc amendments landed with the ruling. **[RULED 2026-08-05: RATIFIED with three amendments]** Events emit projections: resolve the **ADR-0007 vs ADR-0028 contradiction** (a stream is a channel, not a source). Drop `source.event`; model emission at the surface as `api.eventing`/`operation.event`/`binding.messaging` with a payload→projection ref; keep the "a stream becomes a source exactly when it is treated as addressable state" escape clause. Lands the CQRS+events symmetry: queries return projections, commands take values, events emit projections. **Amendment 1 — the doctrine's test is single-prong.** The proposed two-prong AND (addressable *and* drift-inspectable) fails in both directions: it would KEEP a schema-registry-backed Kafka topic and KILL `source.memory`, and it wrongly maims `document`/`keyValue`/`objectStore`/`timeSeries`/`graph`. Ratified wording: a `source.*` binds an object to **addressable state at rest** — readable on demand by a declared key or address, not merely observed in flight; **drift-inspectability is a per-paradigm `verify` capability, never an admission criterion**. Only `event`'s flow kinds (topic/stream) fall; `eventStore`/`changelog` are the escape clause; `vector` and `search` survive (both have fetch-by-id). **Amendment 2 — removing `@role: publish` is NOT docs-only**: it is live registered vocabulary (`expected-registry.json`, `spec/metamodel/db.json`, five ports' embedded definitions), so it rides the #210 consolidation batch. **Amendment 3** — FR-024 §7's channel row references a **projection**, not a value. **Sub-decision — [RULED 2026-08-05: option A + doctrine]** Shrink `@role` to `primary | replica`; document `index`/`cache`/`publish`/`mirror` as **reserved-not-registered** (the ADR-0040 treatment), and write the re-entry bar into the ADR-0007 amendment: *a role member enters the registry only when a shipping consumer dispatches on it.* Cross-port verification closed the gate — every read of `@role` in all five ports is an equality test against `primary` (Java OMDB has **zero** role usage; Kotlin `KotlinGenUtil` and Python `_read_source_name` are explicitly documented "role-agnostic", finding the replica by `@kind`), so the consumed information content is one bit and the four unused members are indistinguishable from `replica` to every consumer. A `@primary: boolean` was **rejected**: `@role` defaults to `primary` when omitted and the one-primary invariant rejects two primaries, so a *second* source must carry an explicit non-primary role — `replica` is the registered opt-out that makes multi-source declarable at all, and the enum cannot shrink below two without redesigning the default. `@role` survives ADR-0037 narrowly at step 3 (primacy is a tie-breaking *designation*, not derivable: `table(primary)` + `table(replica)` is legal and becomes inexpressible under any "the writable one is primary" derivation). Decided by the freeze asymmetry — removing a registered member post-1.0 is a **2.0 event**, re-adding a reserved one is **additive**, so pruning now is the reversible move — and by the template argument: `@role` is registered on `source.rdb` specifically, so the shrunk registration is what every future paradigm in this catalog copies. Recorded finding, not acted on: `@role` today is a **designation** mechanism, not a routing one — ADR-0007's "consumers route by `@role`" prose describes a dispatch no port ever built. **Adopter scan re-run before landing (2026-08-06):** ADR-0036's scan + the public reference app + downstream consumer models — zero uses of the four retired members. Splits: the ADR-0007/0028/FR-024 doc amendments **landed** with the ruling (ADR-0035 §1 excludes reserved-but-unregistered from the compat surface, so no quiet-clock reset); the `@role` registry shrink **shipped** with the #210 consolidation batch (loaders reject a retired member via the generic `allowedValues` check → `ERR_BAD_ATTR_VALUE`); the eventing surface rides FR-024 to 1.1 (`api.*`/`operation.*`/`binding.*` are all unregistered today, so it is additive by construction).
    - **#211** — **Backend-agnostic projection materialization** (one derivation spec, N lowerings): generalize `SelectSpec` from RDB-only to document/search/… with an origin × (paradigm, `@kind`) capability matrix + load-time errors. Large FR; its foundation is Group A landing with the "semantic, not RDB-specific" lens (#207/#208/#209 become the first lowerings). Post-1.0; composes with FR-034 (ecosystem tier).
- **FR-019 — Shared + externally-provided enums.** Stop redeclaring a `field.enum` inline in every consuming entity: a package-level abstract `field.enum` materializes ONE standalone enum type per port (the existing D6 `extends` reuse vocabulary), and **`@provided: true`** — a provenance flag on the named-type *declaration* (not the field), shared cross-type with value objects — references an existing hand-written type instead of emitting one (per-port namespace via codegen config, never a metadata FQN — retires the C#-only `@csEnumType`). Decision in [ADR-0026](decisions/ADR-0026-shared-and-provided-named-types.md); implementation spec `docs/superpowers/specs/2026-06-06-fr-019-shared-and-provided-enums-design.md`. (Generators are now subclass-extensible across all 5 ports, so this lands on open seams.)
- **FR-020 — `@inheritance` persistence strategy (single-table vs joined).** TPH (one physical table, nullable subtype columns) is the single implicit strategy today (FR-014/FR-017). FR-020 adds an `@inheritance` attr to choose **joined** (a base table + per-subtype tables, joined on read) as an alternative — **additive, default stays TPH** (no breaking change). Status: design (proposed, sequenced after FR-017, which shipped). Design: `docs/superpowers/specs/2026-06-07-fr-020-inheritance-strategy-design.md`. *(Was not previously surfaced in this roadmap.)*
- **FR-025 — Cross-port package-binding codegen config.** Config for how a metadata FQN/package maps to each port's native namespace/package at codegen time (the ADR-0001 build-time binding), so cross-package references (and metadata shared across projects, FR-023) emit correct imports per language. Status: design (ready for implementation). Design: `docs/superpowers/specs/2026-06-08-fr-025-cross-port-package-binding-config-design.md`. *(Was not previously surfaced in this roadmap.)*
- **MCP exposure of declared prompts/tools** — the remaining library-side piece of the prompt-construction pillar. Surface a `template.output` / tool declaration over the Model Context Protocol (model-agnostic) so an LLM host can discover + register it, built on the shipped render / payload / verify / FR-006 / FR-010 primitives. Designed in `docs/superpowers/specs/2026-05-22-fr-004-cross-language-prompt-construction-design.md`.
- **FR-024 — Entity surfaces: `object.projection`, universal field-`extends`, and the declared API.** A third object subtype (derived, read-only, borrowed identity via `extends`; the declared field set IS the exposure — fail-closed), universal `Entity.child` extends-resolution (load-time drift gate on every contract shape), `@via` single-hop-unique inference, multi-source entity view behavior, and the `api.operational` / `operation.query|command` / `binding.rest` surface — across all 5 ports, conformance-gated; the two pre-taxonomy spellings (entity-`extends`-entity views, proc-results-as-entities) are removed outright (hard cutover, pre-GA). Decisions: [ADR-0028](decisions/ADR-0028-object-taxonomy-projection-value-purity.md) / [ADR-0029](decisions/ADR-0029-entity-child-extends-and-via-inference.md) / [ADR-0030](decisions/ADR-0030-declared-api-surface-and-org-tier-boundary.md). Design: `docs/superpowers/specs/2026-06-12-fr-024-entity-surfaces-projections-design.md`; program plan: `docs/superpowers/plans/2026-06-12-fr-024-entity-surfaces-program.md`. Supersedes the shape-vocabulary half of the FR-021 sketch (its `api`/`wireId` direction stands, retyped onto projection/value).
- **FR-021 — `api` metadata type + contract projections.** Declared API surfaces (operations + per-protocol bindings) over the derived-CRUD default; operation payloads are declared contract shapes (post-#210: an `object.value` carries `origin.passthrough` lineage only — assembly origins live on `object.projection`, the same machinery as prompts and views); wire-stable `wireId` numbering lives on the contract projection (never the entity) so domain evolution can't break wire compat. Design sketch: `docs/superpowers/specs/2026-06-11-fr-021-api-metadata-and-contract-projections-design.md`. **Revised by FR-024:** contract shapes are `object.projection` (query outputs) / `object.value` (command inputs); subtype vocabulary `api.base`/`api.operational`; see ADR-0030.
- **FR-034 — Ecosystem tier: connecting meta-modeled systems over a network.** A semantic topology layer that models the *ecosystem* — many meta-modeled systems and how they call each other — rather than a single system's shapes. C4-style two-level nesting: `system` (logical software system) → `container.service|client` (the deployable network participants), each carrying `surface.provided|consumed` edges whose `@apiRef` resolves (FQN, ADR-0041) to an `api.*` node in the same or a dependency package; plus `environment.deployment` (the named instantiation that keys a generated per-environment address-config matrix). URLs are **not** metadata (a generated, fail-closed *address contract* keyed per environment carries them); the logical topology moves **into** core (superseding ADR-0030 §5) while the physical tier stays permanently out. Reuses FR-023 (metadata-package transport), ADR-0041 (resolution), and ADR-0029 (the load-time drift gate, now spanning repos → cross-system drift detection = pillar 3, one tier up). Depends on the FR-024 declared-API surface. Owner rulings (2026-07-10): C4-nesting, topology-into-core, names-only environments, defer third-party. **Draft, deferred post-1.0.** Design: `docs/superpowers/specs/2026-07-10-fr-034-ecosystem-tier-connected-systems-design.md`. Downstream convergence evidence (a consumer independently re-deriving the consumed-edge address contract + protocol-off-the-type-axis): `spec/design-docs/2026-07-11-downstream-convergence-outbound-adapters.md`.
- **FR-022 — Contract emitters (Tier-2): JSON Schema 2020-12 (canonical + strict structured-output profile) → OpenAPI 3.1 → protobuf.** One shared neutral engine per ADR-0022; strict profile targets the cross-provider structured-output intersection (also MCP input schemas). The JSON Schema and OpenAPI phases target 1.2.1. Proto emission stays under 1.3 with binary protocols: it maps types per the locked table (Decimal/minor-units/uuid-string/optional/UNSPECIFIED-enum-zero) and inherits wire-compat regression detection via `buf breaking` on the emitted artifacts. Design: `docs/superpowers/specs/2026-06-11-fr-022-contract-emitters-design.md`.
- **FR-023 — Metadata dependencies: cross-repo distribution + reuse.** **Phase 1a
  shipped** (TS + Python, per DESIGN §11's "B+" ruling — thin dependencies plus
  default exclusion of imported metadata): a publisher's `sharedModelFile()`
  generator emits one flattened canonical-JSON artifact + manifest
  (`metaobjects.pkg.json`), a consumer declares `dependencies: [{ name, path }]` in
  `.metaobjects/config.json`, `meta deps sync` copies the artifact into a committed
  snapshot + `.metaobjects/deps.lock.json`, and TypeScript's and Python's collection
  resolvers — the two ports that consume dependencies in Phase 1a — load the
  snapshot at every rung of their own source ladder (Java and Kotlin followed in
  Phase 2 slice S3; C# in slice S6; Rust's loader since, without the upstream check
  yet). Imported metadata is load-only by default —
  excluded from codegen, schema, and the requirements ledger unless the consumer's
  own `scope.include` / `migrate.scope` names the package — with a loud refusal
  (`ERR_DEPENDENCY_PACKAGE_NOT_OWNED`) rather than a silent drop when a consumer
  declares a node into a package it does not own without `overlay: true`. Overlay/`extends`
  across the boundary is expected and documented. **Superseded from the v2 design**
  (§11.3): per-dependency `mode: reference | own`, the usage-aware breaking-change
  classifier + `--accept-breaking`, and node-level (rather than package-level)
  ownership. **Still deferred:** the list is in
  [`metadata-dependencies.md`](../docs/features/metadata-dependencies.md#deferred).
  Design: `docs/superpowers/specs/2026-09-11-fr-023-metadata-dependencies-design.md`
  (supersedes the 2026-06-11 sketch). Docs: `docs/features/metadata-dependencies.md`.
  Corpus: `fixtures/dependency-conformance/` (per-port arms: `docs/CONFORMANCE.md`).

- **FR-026 — Forms completeness: edit forms, view-render parity, validator wiring (TS web client).** Builds on what ships today — create forms (`@emitForm` → `formFile` → `useEntityForm` + Zod `InsertSchema`), field display via `view.*` cell renderers (~10 of 13 subtypes), and client form rules (`required`/`length`/`regex`). **Edit forms shipped in `0.19.2` (#227)** — the generated `<Entity>Form` switches its resolver from `InsertSchema` to `UpdateSchema` when `defaultValues` are present, so the one form is both create and edit (previously it validated every submit against `InsertSchema`, whose optionals reject `null`, which blocked editing any row holding a NULL optional column). **View-kind form-control dispatch shipped in `0.18.0`** (enum→`<select>`, `view.textarea`, `view.checkbox`, `view.radio`, plus `@formExclude` registered cross-port) and **`view.image` in `0.19.0`**. Gaps remaining, all **1.1**: (1) **view-render parity** — register `datetime` as a `view.*` subtype (its renderer exists but no metadata path selects it) and add renderers for `hotlink` / `month`; (2) **validator wiring** — `validator.numeric` / `validator.array` are emitted to Zod but NOT to the client form rules (only field attrs are); (3) **view attrs** — `@locale` and the `ui-web` provider's presentation attrs are schema'd; `@placeholder` / `@helpText` / `@step` / `@pattern` are currently ad-hoc; (4) optional `layout.form` (field grouping / sections / conditional visibility). TS-web-only by architecture (the browser is the TS-native UI surface). **Supersedes the Future "Forms codegen revival" note.** Status map from the 2026-06-13 audit, corrected 2026-08-05.

- **FR-027 — DataGrid data export + grid completeness (TS web client).** _Progress 2026-10-27: the first set shipped for **report list routes** in all five ports: `GET /<segment>?format=csv|json|xml`, the standalone `report-export` catalog generator, the `invalid_format` / `export_too_large` / `export_with_count` envelopes, a row cap with no truncation, and the CSV formula-injection guard (design: ADR-0031 Amendment 1; contract: `docs/features/api-contract.md` "Report export"; corpus: `report/scenarios/export-*.yaml`). Entity and projection list export (`?format=csv`, no streaming) shipped in 1.4.0. Still open: streaming for list export, the grid-driven download UI, `xlsx` (name reserved, `report-export-xlsx` later), PDF stays out._ `layout.dataGrid` + the TanStack grid codegen (columns + grid hook) + runtime (server-driven sort / paginate / filter / free-text search, 9 filter ops, `withCount` envelope, extensible cell renderers, React + Angular variants) ship solid. **Headline gap: data export / download does not exist anywhere.** Add **CSV / XLSX / PDF / TXT** export driven by the grid's current columns + filter/sort state: client-side for the loaded page, plus an optional **server-side bulk-export endpoint** (`GET /<entity>/export?format=…`, pagination off, streamed) for full-dataset export; reuse the existing render `escapers.ts` CSV formula-injection guard. Optional `@exportFormats` attr on `layout.dataGrid`. Secondary grid gaps: column width / visibility / reorder / resize metadata (`meta.width` is reserved but never populated; no `@hidden`/`@columnWidth`), row (multi-)selection, and making server-side `search` behavior consistent cross-port. Status map from the 2026-06-13 audit.

- **FR-028 — Strict object serializers (cross-port parity) + `meta export` CLI parity.** *(Baseline for FR-030.)* The **metadata** canonical serializer (loaded metadata → canonical JSON, raw + `effective`) already ships in **all 5 ports**, and the `meta export` CLI ships in **TS**. The **object-graph** strict serializers are uneven: **object → JSON** strict (with symmetric read) ships only in **TS** (`objectToJson`/`jsonToObject`) and **Java** (`JsonObjectWriter`/`JsonObjectReader`) — **missing in Python / C# / Kotlin**; **object → XML** strict **write** is **missing in every port** (only the tolerant `extract` XML *read* side exists). Backlog: (1) port object→JSON strict to Python / C# / Kotlin (conformance-gated alongside the existing `op: roundtrip` gate); (2) add `meta export` to the Java / Python / C# / Kotlin CLIs. Status map from the 2026-06-13 audit.

- **FR-029 — Metadata API + runtime-metadata-driven UI (backend-agnostic).** The web UI is TS (browser-native) but must be drivable by metadata fetched from **any** backend over APIs, so the same grid/forms work regardless of server language. Two delivery modes, both supported + demoed: today's **codegen** UI, and a new **runtime** mode that fetches the model and builds the UI dynamically. Gaps: a **metadata API endpoint** per backend (serve canonical metadata as JSON over HTTP), a **browser runtime metadata loader** (`runtime-web` → in-browser MetaData read-model), a **runtime-driven dataGrid** + **runtime-driven create/edit forms**, a both-ways reference app, and a backend-agnostic guarantee (the TS UI verified against all 5 backends serving the metadata + data APIs). Detail: §"Theme 1" of `docs/superpowers/specs/2026-06-13-metadata-runtime-ui-and-serializers-gaps.md`.

- **FR-030 — Runtime metadata-driven serializers: protocols, round-trip, field-subset.** Serialize/deserialize an object graph **driven by the MetaData itself** (honoring `normalization.md`), on **Pojo or ValueObject** instances, resolving the `MetaObject` via `MetaObjectAware` (fast path) or the `ObjectClassRegistry`. A pluggable **serializer SPI** so new protocols slot in uniformly: JSON + **XML write** (revive the legacy `metaobjects-core`/`dynamic` JSON+XML), plus a **binary** protocol (protobuf — reuse FR-022's `wireId`/type mapping — and/or MessagePack/CBOR) "to show how standardized it is." Per port: a thin **adapter** over the native serializer (Jackson / System.Text.Json / Pydantic / kotlinx) where one fits, fully custom otherwise. A **field-subset/projection** serialization parameter (reuses FR-024 projections; shared with grid JSON/XML downloads). **Round-trip integrity conformance** — `json → xml → binary → json`, assert no data loss, cross-port. Open ADR: keep bidirectional serialization separate from one-way (lossy) data download, sharing JSON/XML via the field-subset param. Detail: §"Theme 3" of the gap doc.

- **FR-031 — MetaData read-path caching (general; serialization is the example).** Repeatedly walking the MetaData tree for field/attr/validator/view/children lookups is a hot path for **every** consumer — codegen, runtime, the UI, and (as the headline example) serializing 100k+ large objects re-queries the tree per object. The MetaData read-model is **immutable after load**, so memoize these lookups on the MetaData class once. Deliberately **not** serialization-specific: it's a general read-path cache that any processing benefits from, validated by a throughput **benchmark gate** (process 100k+ objects, cached-vs-uncached delta) per port, using serialization as the example workload. Low effort, high leverage. *(The serialization-specific perf — a per-MetaObject compiled plan + streaming large sets — rides with FR-030, building on this cache.)* Detail: §"Theme 4" of the gap doc.

#### Tracked outside this library repo (not roadmap work here)

These are exercised in adopter projects on top of the shipped per-port primitives, and are deliberately **not** tracked as open items in this repo:

- **Consumer-adoption validation** — downstream consumers migrating onto metaobjects-emitted code across the language paths (the former H5 / H9 / H10). The library surface they exercise (`codegen-spring`, `MetaObjects.Codegen`, the web-client packages, etc.) already ships.
- **Application-level prompt-pillar consolidation** — the end-to-end declared-prompt orchestration and prompt eval harness that sit on top of the per-port primitives (the former H6, **minus** MCP exposure, which remains a library item above).

### Release plan (1.0 → 1.x)

Grouping of the Planned work into releases. Multiple items per release is fine.

**1.0 shipped 2026-09-09, so the constraint this section was written under is discharged.**
It read: before 1.0 keep it lean — consistency fixes + cheap, broadly-leveraged foundations
— and let the big themes (serializers, downloads, runtime-driven UI) land post-GA where they
can be built properly rather than holding the GA. That is now simply the 1.1+ plan below.
What replaces the old constraint is the compatibility promise: the covered surface is
[`docs/compatibility-policy.md`](../docs/compatibility-policy.md), breaking it costs a major,
and a change to the metadata contract moves `metamodelVersion` and must say so in the
CHANGELOG (ADR-0035 Amendment 2). The `### Before 1.0` heading below is kept as the dated
adjudication record it was, not as pending work.

#### Before 1.0 — adjudicated 2026-08-05: nothing here blocks the promotion

- **[SHIPPED] FR-031 — MetaData read-path caching** + throughput benchmark. Low effort, high
  leverage, benefits everything; serialization is the example, not the only consumer.
- **[RESOLVED 2026-08-05 — moved to 1.1] FR-026 — forms completeness.** The create/edit symmetry
  that made this a GA bar **already ships**: since `0.19.2` the generated `<Entity>Form` switches
  its resolver to `UpdateSchema` when `defaultValues` are present, so the one form IS the edit
  form; `0.18.0`/`0.19.0` added view-kind control dispatch (select / textarea / checkbox / radio)
  and `view.image`. What is left — renderer parity for the remaining `view.*` subtypes, validator
  wiring, and the optional `layout.form` — is polish, not a GA bar. **Slips to 1.1.**
- **[RESOLVED 2026-08-05 — moved to 1.1] `meta export` CLI parity** (Java/Python/C#/Kotlin).
  Cross-port CLI consistency, but nothing in an adopter's first week needs it, so it rides 1.1
  with the rest of FR-028.
- **[SATISFIED 2026-08-05] GA mechanics** — a coordinated re-cut across all four registries (so
  `meta docs` / `verify --codegen/--db` / the SDK-docs parity are installable from the published
  packages) -> external-install smoke -> promote to the 1.0 line. The `0.20.13` cut is that
  coordinated all-four-registries release and a cold external install passes; only the
  renumbering itself remains.
- **[RESOLVED 2026-07-10] FR-024 — entity surfaces (projection/value taxonomy + declared API).**
  The breaking half — the projection/value taxonomy + B3–B6 validation parity + projection
  codegen — **shipped in the 1.0 line across all 5 ports** (the pre-GA hard cutover is done, and
  the serializer/download **field-subset** (SER-7) can build on the now-shipped `object.projection`).
  The **declared-API surface** (`api.operational`/`operation`/`binding.rest`) is confirmed **not a
  1.0 gate** and **slips to 1.1**, where it becomes the foundation for FR-034 (ecosystem tier).
  Rationale: it is greenfield additive vocabulary (nothing registered yet), so deferring costs no
  compatibility and keeps the 1.0 line lean.
- **[OPTIONAL] FR-019 — shared/provided enums** (small, already designed) — slot here or 1.1.
- **[OPTIONAL] FR-025 — cross-port package-binding codegen config** (ready for implementation) — pulls into 1.0 *if* FR-024's cross-package generated imports need it; otherwise 1.1.
- **[OPTIONAL] MCP exposure** — completes the prompt pillar's library side; pull to 1.0 only if
  "4 complete pillars" is a GA marketing bar, else 1.1.
- **Reference-app coordination (wizardsofodd).** A live adopter reference —
  [wizardsofodd.com](https://wizardsofodd.com), source at
  [metaobjectsdev/wizardsofodd](https://github.com/metaobjectsdev/wizardsofodd) — is public: one metadata spine
  drives its Cloudflare D1 schema, API types, LLM prompts, and SSE protocol, drift-gated in CI. As
  part of the 1.0 launch: (1) **bump the reference to the 1.0 packages via a public, drift-gated PR**
  — a green gate publicly demonstrates upgrade safety (the Dependabot `@metaobjectsdev/*` group PR
  does this); (2) link it from **metaobjects.dev** as the "see it in production" proof (play it live /
  read the source / watch the drift gate catch a rename); (3) keep it ≤ one published line behind —
  fold "bump the reference app" into the release checklist so it never lags.

#### The coordinated pre-1.0 breaking MINOR — SHIPPED as `0.24.0` (2026-08-21)

**STATUS: LANDED.** All four chartered retirements are in `0.24.0` / Maven `7.24.0`
(unreleased at time of writing; the cut was held for this batch). `metamodelVersion` moved
`0.9` → `0.10` — once, covering all four — and the gate
(`scripts/check-metamodel-version.mjs`) confirms the move satisfies the classification.

| unit | retires | state |
|---|---|---|
| ADR-0052 / ADR-0053 | `@promptStyle` on `template.output`; inbound tier moves to `template.prompt` | ✅ shipped |
| FR-038 | `@verifiedBy`, `@supersededBy`, `@status: abandoned\|superseded` | ✅ shipped |
| FR-037 R1 | `@readOnly` → `@mutability` enum | ✅ shipped |
| FR-037 R2 | `origin.collection` → reserved-not-registered | ✅ shipped |

**The ruling that ordered it (2026-08-21): the batch ships BEFORE the 1.0 renumbering, and
all of it rides ONE minor.** That resolves the open tension named at the end of this section,
which is left in place below as the record of what was decided and why.

**What it cost, recorded rather than discovered *(the clock named here was retired
2026-09-06 — ADR-0035 Amendment 3)*:** the §G3 quiet-period clock in
`docs/1.0-readiness.md` **reset to `0.24.0`**, so 1.0 then needed at least one coordinated
release after this one with no metamodel-breaking change. That was adjudicated as the price
of converting four adopter migrations into one — under ADR-0023's sealed strict registry a
retirement has no deprecation shim, so each breaking MINOR is a migration somebody must
perform.

Still open from FR-037: **R3/R4/R5** and the FR-038 **requirement-test stub generator**
remain 1.1 work, and all of them are additive — none needs a breaking slot.
[#335](https://github.com/metaobjectsdev/metaobjects/issues/335) (`@agg: collect` with `@of`
optional) was the designated re-entry shape for the capability `origin.collection` named, and
**shipped in `0.24.1`** — see the section below.

#### `0.24.1` (2026-08-24) — the re-entry shape lands, and a G3 question opens

Coordinated PATCH across all four registries (npm / PyPI / NuGet `0.24.1`, Maven `7.24.1`).
Headline is **[#335](https://github.com/metaobjectsdev/metaobjects/issues/335), the whole-object
rollup** — `@of` becomes OPTIONAL on `@agg: collect`, closing the one coverage gap
`origin.collection`'s retirement had to state rather than close. Additive, as FR-037 predicted.

**But the release also moved `metamodelVersion` `0.11` → `0.12` and made two previously-LOADING
forms fail to load** — an index key carrying both `@fields` and `@expr`
([#342](https://github.com/metaobjectsdev/metaobjects/issues/342)), and `@filterable`/`@sortable`
on an `isArray` field (#335 Half B). Both were cut as PATCH on the previously-wrong-acceptance
doctrine this project has now applied four times (the `0.19.1` `@min` clamp, the `0.21.6` `like`
case-sensitivity fix, and both of these): each corrects acceptance that was always wrong rather
than changing a contract, and in both cases the adopter fix is deleting an attribute that was
doing nothing.

**That opened a question §G3 had to answer — ANSWERED 2026-09-06, and the gate that asked it is
retired.** The quiet-period criterion is gone (`docs/1.0-readiness.md` §G3; ADR-0035 Amendment 3),
so "does a previously-wrong-acceptance correction reset the clock?" no longer has to be decided.
What replaced it answers the underlying question directly: `docs/compatibility-policy.md` now
carries the **correction bar** — the three-part test under which a form that never had a valid
meaning may stop loading in a PATCH, explicitly NOT covering the retirement of vocabulary that
worked. Both `0.24.1` corrections (#342, #335) meet that bar, and both are written up in
[`0.x-to-1.0.md`](../docs/features/migrations/0.x-to-1.0.md) §9.

#### What the window carried, and why it precedes GA

`0.21.0` was **a** pre-1.0 breaking slot, not **the** one: ADR-0035 §3 charters "the next one or
two releases as the window to land every breaking change we still want, then freeze", and
`docs/RELEASING.md:167` states the mechanism — while the project is 0.x, a **MINOR is how a
breaking change ships**, because `^0.20.x` does not resolve `0.21.0` and so the break is adopted
deliberately rather than on a routine `npm update`.

**This is a rule, not a preference.** After the renumbering, a breaking change to the metamodel
vocabulary requires a **major** (ADR-0035 §1 + Amendment 1, Consequences). So a breaking metamodel
change cannot be targeted at `1.1` — that target is unreachable for the breaking half of any FR
that retires registered vocabulary. Chartered to ride the next such MINOR:

- **ADR-0052 / ADR-0053** — `@promptStyle` moves to `template.prompt`; `@responseFormat` is added
  (ADR-0053, a *separate* ADR — counting the batch from ADR-0052 alone under-counts it by one).
  A `@promptStyle` left on a `template.output` now fails the load.
- **FR-037 R2 — ✅ SHIPPED** — `origin.collection` retired to reserved-not-registered. It costs adopters
  nothing functional: nothing ever dispatched on it (zero references in `codegen-ts/src`,
  `migrate-ts/src`, `runtime-ts/src`; no `collection` view column kind), and its last real
  consumer was deleted in 0.20.16 (#270) for being wrong. The capability it *named* —
  whole-object rollup — is filed as **[#335](https://github.com/metaobjectsdev/metaobjects/issues/335)**
  and is additive, so it can land in any later release.
- **FR-037 R1 — ✅ SHIPPED** — `@readOnly` retired in favour of `@mutability`. Its design records
  the cost of missing the window: the project would carry both spellings plus the conflict rule
  *permanently*. Adopter cost measured at **zero** across three estates (14,860 `field.*` nodes,
  two independent counting methods), so the migration was almost entirely this repository's own
  corpus — which also makes the corpus the only thing exercising the three modes, and is why
  `writeOnce` fixtures were added rather than assumed.
- **FR-038 — ✅ SHIPPED** — the requirement-vocabulary retirement, explicitly "the same
  coordinated pre-1.0 breaking slot as FR-037's `@mutability`, not a second one". Scope grew
  from `@verifiedBy` alone to all four items (`@verifiedBy`, `@supersededBy`, and the two
  retired `@status` members) on the 2026-08-20 ruling.

**Why not carry the break in the `1.0` cut itself?** `1.0.0` is a MAJOR under semver, so a
break landing *in* the renumbering is neither a pre-1.0 MINOR nor a 2.0 event — it looks like a
free slot. It is not — a 1.0 that carries a break freezes the vocabulary in the same breath as
breaking it, and the adopter absorbs a migration and a stability promise together.

*(This paragraph originally rested on §G3's quiet-period requirement, which is **retired** —
ADR-0035 Amendment 3. The conclusion is unchanged and no longer depends on it: the reason not
to carry a break in the cut is that the cut is where the promise starts, not that a counter
needs to reach one.)*

**Cost, stated plainly *(as assessed at the time — the clock referred to here is retired;
ADR-0035 Amendment 3)*:** landing any of these resets the §G3 quiet-period clock in
`docs/1.0-readiness.md`, pushing the 1.0 renumbering out by at least one coordinated release.
That trade was already adjudicated for the analogous #210 case (see the
Group-B entry above: it rides the breaking batch "while 1.0 stays unscheduled", with "1.0 being
scheduled imminently" listed as the reversal trigger). Note that ADR-0035's own §C3 text still
names `0.15.1` as the last breaking move — stale; `0.21.0` superseded it.

**What ADR-0035 Amendment 2 changes here, and what it does not.** Amendment 2 (2026-08-20)
severs "a metamodel break forces a PACKAGE major": post-1.0 such a break moves
**`metamodelVersion`'s** major, and the package rides a MINOR. That removes the "`1.1` is
unreachable" arithmetic above — but it does **not** make the pre-1.0 slot unnecessary, and the
batch should still ride it. Pre-1.0, `^0.x` gives adopters a real, mechanical gate; post-1.0
`^1.0.0` accepts `1.1.0`, so the same break arrives on a routine update with only a changelog
line to announce it. Landing this batch before the cut is landing it with the stronger mechanism
still available. See
[`docs/superpowers/specs/2026-08-20-two-contracts-versioning-design.md`](../docs/superpowers/specs/2026-08-20-two-contracts-versioning-design.md).

**The open tension — RESOLVED 2026-08-21.** `CLAUDE.md` and the "Before 1.0" section above
both said GA was the next release move and that nothing outstanding blocked the promotion;
this section said a breaking MINOR came first. They were reconcilable only by deciding which
goes first, and **the ruling is: the breaking batch first, then 1.0.** So `0.24.0` carries all
four retirements and GA follows. *(It originally read "GA follows the §G3 quiet period"; that
gate is retired — ADR-0035 Amendment 3. The ordering ruling stands on its own.)*

The alternative #210's reversal trigger offered — ship the break as
documentation-and-rule-of-thumb and let the vocabulary changes become 2.0 work — was NOT
taken, because 1.0 was not in fact scheduled imminently and deferring would have made every
one of these a major-version event. What was never available, and still is not, is targeting
the breaking half at `1.1`.

#### 1.1 — Serialization foundation + connected-systems tier

- **FR-024 declared-API surface** — the deferred half of FR-024: `api.base`/`api.operational`,
  `operation.query|command`, `binding.rest`, `inputRef`/`outputRef`/`many`; loader ref-resolution +
  path-template↔identity validation; per-port route-shell codegen (typed handler seam, verb bodies
  hand-written); `meta verify` + `meta docs`; atomic `expected-registry.json` flip across 5 ports.
  The foundation FR-034 references. **[RULED 2026-09-12 — this is the answer to
  [#367](https://github.com/metaobjectsdev/metaobjects/issues/367), and the competing shape is
  closed.]** #367 is the first measured case where generated routes are unmountable: given an
  OpenAPI spec with credentials and user-owned rows, an agent consumed every other generator,
  extended two of them, and deleted `routesFile()` because zero of five stock verbs were safe on
  either entity — so the whole route tier dropped out of the model's coverage and `meta verify
  --codegen` stayed green *because* nothing was generated. The issue named a second candidate,
  "make the tier composable rather than all-or-nothing"; that is **already shipped** as
  `routesFile({ expose })` (#348, `v1.0.0`+) and narrows to the empty set in exactly this case, so
  it is not the fix and the route generator takes no further knob for it. What ships before 1.1 is
  only what needs no vocabulary: the corrected sidecar line, the framework auth seam printed in the
  generated handler's JSDoc (executed by `runtime-ts/test/route-auth-seam.test.ts`), and
  `routeOptions` parity on `mountReadOnlyCrudRoutes`.
- **FR-034 — ecosystem tier (connected systems).** Semantic topology for connecting meta-modeled
  systems over a network: `system` (logical) → `container.service|client` (deployable participants)
  → `surface.provided|consumed` (the API edge, `@apiRef` → an `api.*` node) + `environment.deployment`
  (named instantiation, names-only in v1). URLs stay out of the metamodel (a generated address
  contract, keyed per environment); supersedes ADR-0030 §5 for the logical tier. Reuses FR-023
  (transport) + ADR-0041 (resolution) + ADR-0029 (cross-repo drift gate) — additive vocabulary, no
  new machinery. Design: `docs/superpowers/specs/2026-07-10-fr-034-ecosystem-tier-connected-systems-design.md`.
- **FR-026 remainder** (moved down from 1.0, 2026-08-05) — view-render parity for the remaining
  `view.*` subtypes, client-side validator wiring, and the optional `layout.form`. Edit forms and
  view-kind control dispatch already ship; what is left is polish. TS web only.
- **FR-028 finish** — object↔JSON strict parity (Python / C# / Kotlin) + **`meta export` CLI
  parity** (Java / Python / C# / Kotlin; moved down from 1.0, 2026-08-05).
- **FR-030 core** — serializer SPI; **XML write** (revive the legacy core/dynamic JSON+XML);
  field-subset via FR-024 projections; Pojo/ValueObject/MetaObjectAware support; **json↔xml
  round-trip** conformance. Realizes ADR-0031.
- **FR-030 serialization perf** — per-MetaObject compiled plan + streaming (on FR-031's cache).

#### 1.2 — DataGrid downloads

- **FR-027** — client export (CSV/XLSX/PDF/TXT) + server bulk-export endpoint (all backends) +
  JSON/XML download via the 1.1 serializer & field-subset + export conformance + the secondary
  grid gaps (column width/visibility/selection, consistent server `search`).

#### 1.2.1 — Contract emitters

- **FR-022 — JSON Schema and OpenAPI emitters**, with the oasdiff recipe that checks a change
  against the last release.

#### 1.3 — Binary protocols

- **FR-030 binary** — protobuf / MessagePack / CBOR over the SPI → completes the
  **json → xml → binary → json** no-data-loss round-trip gate.
- **FR-022 — protobuf emitter** — overlaps the protobuf serializer (shared `wireId`/type
  mapping); do together.

#### 1.4 — Deploys and APIs first, then the metadata API + runtime-driven UI

The 1.4.0 work runs in this order: the deploy packs (the estate vocabulary, then the Compose,
systemd, Railway and Cloudflare packs that read it, ADR-0070) and the API metadata first; the UI slice
after them. The API metadata is FR-021 (api metadata + contract projections) together with
FR-024's declared-API port work: the V3 API vocabulary (shipped, PR #713) plus the H1/H2 API
rules.

- **FR-029 (UI slice, after the deploy and API work)** — metadata API endpoint (all backends) → browser runtime metadata loader →
  runtime-driven dataGrid + create/edit forms → both-ways (codegen vs runtime) demo →
  backend-agnostic verification (the TS UI against all 5 backends).

#### 1.x / later

- **FR-023 — metadata dependencies, remaining phases** (Phase 1a — TS + Python —
  shipped, Java/Kotlin consume (Phase 2 S3); Phase 1b bindings/docs-badge, and the rest of Phase 2 — per-port sync
  remains; the `maven`/`nuget` transports in Node `meta deps` are unreleased).
- **FR-020 — `@inheritance` joined strategy** (additive; pairs with a persistence release).
- **MCP exposure** (if not pulled earlier — see below).
- **Database-source metadata loader** (currently Future).

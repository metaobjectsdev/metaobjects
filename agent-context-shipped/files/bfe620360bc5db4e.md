# Calibration — port gaps and non-defects (do NOT flag these as adopter fault)

## Contents
- Port gaps
- Never in any port
- Non-defects: version-number skew, stale upstream prose, include-only templates, owned
  generator copies with lines of their own, enum-member literals at a checked position

## Port gaps

Generated from the shared capability list (`agent-context/shared/capabilities.yaml`): each
row's ports are read from every port's real generator list or from the conformance corpus that
proves the behaviour. A capability a port lacks is never the adopter's fault there; its absence is
what the last column says to do. A capability absent from this table ships in every port: flag a
hand-written copy of it anywhere (hand-rolled filter parsing beside generated routes, a hand
parser for a responding `template.prompt`).

<!-- shared:start port-gaps — generated from agent-context/shared/capabilities.yaml; edit that, not this block -->
| Capability | In | Not in | When it is missing |
|---|---|---|---|
| The cut field stubs | none | TypeScript, C#, Java, Kotlin, Python, Rust |  |
| Stored procedures and table functions | TypeScript, C#, Kotlin | Java, Python, Rust | A hand-written call wrapper in a port with no callable generator is expected; the declaration still drives the names artifact and `verify`. |
| Document-store and search-index sources | none | TypeScript, C#, Java, Kotlin, Python, Rust | No generator writes from these sources yet; a hand-written adapter is expected. |
| Function-call derived fields | TypeScript, C#, Python | Java, Kotlin, Rust | The subtype is registered only in the ports that implement it; a model using it does not load elsewhere, so a hand-written column there is expected. |
| Web form widgets | TypeScript | C#, Java, Kotlin, Python, Rust | Audit the other widgets only where the web client consumes them. |
| Data grids from a layout | TypeScript | C#, Java, Kotlin, Python, Rust | The declaration is valid metadata everywhere; nothing generates a server-rendered grid from it, so a hand-built grid outside the web client is expected. |
| Jinja template bodies | TypeScript, Python | C#, Java, Kotlin, Rust | The other ports render Mustache and refuse a Jinja-only body with `ERR_TEMPLATE_ENGINE_UNSUPPORTED`. |
| Typed LLM call trace helpers | TypeScript, Java, Python | C#, Kotlin, Rust |  |
| Business rules enforced in a generated service layer | TypeScript, Rust | C#, Java, Kotlin, Python | The vocabulary still loads and `verify` still checks it; a hand-written service is expected in a port with no service generator, and is not an adopter defect. Do NOT audit for the generated shape there. |
| Business-rule names and persistence-free contract types | TypeScript, C#, Rust | Java, Kotlin, Python |  |
| Eventing and batch APIs | none | TypeScript, C#, Java, Kotlin, Python, Rust | They load and verify; nothing is generated from them yet. |
| CSV, JSON and XML report export | TypeScript, C#, Java, Kotlin, Python | Rust |  |
| Cube data model export | TypeScript | C#, Java, Kotlin, Python, Rust | A project on another port can still run the Node `meta` CLI's generator over the same model. |
| The requirement gate in `verify` | TypeScript, C#, Java, Kotlin, Python | Rust | Rust's `verify` gives only the empty-ledger advisory; its gate is planned (RS-V2). A Rust project's ledger is still checked when a TypeScript `meta verify` reads the same model. |
| One generated test per requirement claim | TypeScript, C#, Java, Kotlin, Python | Rust | A port without the generator has its claims' witnesses written by hand. |
| The requirement authoring lint | TypeScript | C#, Java, Kotlin, Python, Rust | Its findings are advisories that never fail a build; another port simply does not print them. |
| Systems, apps, resources, roles and grants | none | TypeScript, C#, Java, Kotlin, Python, Rust | The vocabulary loads and verifies; the core generates no code from it. |
| Generated-code API reference | TypeScript, C#, Java, Kotlin, Python | Rust |  |
| Web forms, grids and data hooks | TypeScript | C#, Java, Kotlin, Python, Rust | The web client generators run from the Node `meta` CLI for a project on any backend. |
| Record-admin screens through a UI component map | TypeScript | C#, Java, Kotlin, Python, Rust |  |
| Physical-name constants | TypeScript, C#, Java, Kotlin, Python | Rust | Without the generator a physical-name literal has no constant to point at; score it, but route the fix to the port's typed ORM handle. |
| Generated constants for every metadata-derived value | TypeScript, C#, Java, Kotlin, Python | Rust |  |
| Generated REST routes with the filter, sort and paging grammar | TypeScript, C#, Java, Kotlin, Python | Rust | A port with no routes generator serves no REST surface of its own; hand-written routes there are expected. |
| The richer list surface (`?search=`, `filter[or]` / `filter[and]`, leading-wildcard gating) | TypeScript, C#, Rust | Java, Kotlin, Python | Pending in that port until its 1.3.0 REST-standard work lands; do NOT flag its absence. |
| ORM tables and data-access wiring | TypeScript, C#, Java, Kotlin, Rust | Python | Python generates no ORM layer: the `routes` generator emits an `APIRouter` and a repository `Protocol`, and the consumer writes the repository implementation and mounts the router. Those are intentional seams, not defects. |
| OpenAPI 3.1 and JSON Schema contract documents | TypeScript | C#, Java, Kotlin, Python, Rust | A project on any port runs them through the Node `meta` CLI. |
| A metadata-driven runtime data-access tier (ObjectManager) | TypeScript, Java, Kotlin, Python | C#, Rust | C#'s runtime is EF Core over the generated `AppDbContext`; hand services over it are expected. Rust reads and writes through its generated store crates. |
| Hand-edit-preserving regeneration by three-way merge | TypeScript | C#, Java, Kotlin, Python, Rust | Every port decides whether `gen` may overwrite a file by the committed hash manifest; only TypeScript also merges a hand edit into the regenerated file. Elsewhere edit through an owned generator. |
| Schema migrations and live-database drift (`meta migrate`, `verify --db`) | TypeScript | C#, Java, Kotlin, Python, Rust | The Node `meta` CLI is the reference migration helper for every port (Postgres, SQLite, D1); no other port has a migrate command, and the project's own migration tool is equally first-class (ADR-0015 Amendment 2). `meta migrate` is correct in a non-TypeScript estate. |
| MySQL as a codegen dialect | TypeScript | C#, Java, Kotlin, Python, Rust | `meta migrate` does not own a MySQL schema in any port; the project keeps the DDL. |
| MySQL in the runtime data-access tier | TypeScript, Java, Python | C#, Kotlin, Rust |  |
| Cloudflare D1 as a migration target | TypeScript | C#, Java, Kotlin, Python, Rust | Codegen's `dialect` is `sqlite` for D1 (`d1` is refused there); `migrate.dialect: "d1"` targets it. Do NOT recommend porting D1 support to other languages. |
<!-- shared:end port-gaps -->

## Never in any port

- `index.fulltext` / `index.vector` / `index.spatial` are reserved names, not registered
  (the cut field stubs are in the table above); MCP exposure of declared prompts and tools is planned and not in the registry. Never claim one
  of these chartered names for a project-local type.

## Non-defects

- **Cross-port version-NUMBER skew is by design** — the Maven line is always the npm major plus 7
  (npm, PyPI and NuGet at `1.x` beside Maven at `8.x`); never flag the *number lines* differing.
  But that is exactly why you can't eyeball cross-language drift: compare **`metamodelVersion`**
  (Phase 0 cross-language consistency item), not the package numbers. A `metamodelVersion`
  MISMATCH across ports *is* a finding; so is a port lagging its ecosystem's latest release. A
  MATCH does not prove parity: added vocabulary does not move `metamodelVersion`, so ports on one
  metamodel version can still disagree on which attributes they know. Also flag *intra-port* drift
  (mixed versions within one port, or a runtime package in `devDependencies`).
- **Stale upstream prose** — "hand-write the Spring controller" (Java/Kotlin) is out of date; trust `meta gen --list`, not stale prose.
- **Include-only templates are not duplicates.** A prompt template whose body is only `{{> partial }}` includes is already the shared-partial fix the template-duplication check recommends. Identical stubs are the shape to want, never a byte-identical cluster to report (`references/prompt-anti-patterns.md`, template-text duplication).
- **An owned generator copy with lines of its own is not thereby customized.** The listing prints `DIFFERS` for a deliberate customization and for a copy stale by version, and counts lines the reference later removed as "of your own". Check the copy's history before calling either (Phase 0, owned-generators check).
- **An enum-member literal at a position the type checker verifies is not drift.** A value narrowed by the generated union or enum type breaks the build when the member is renamed. Signature 13 scores only a literal in a position nothing checks: a string-typed parameter, raw SQL, a JSON payload, an event name (`references/drift-signatures.md`).
